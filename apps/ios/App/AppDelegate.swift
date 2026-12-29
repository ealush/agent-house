import OSLog
import UIKit
import UserNotifications

/// The process: shared storage, Keychain, the device key store and transport; every host
/// account; the menu bar's commands; APNs registration, notification actions and the badge.
/// Each window's navigation belongs to its `SceneDelegate`.
@main
@MainActor
final class AppDelegate: UIResponder, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    private(set) var app: AppModel!
    /// Set when the database can't open (disk full, protected data before first unlock).
    private(set) var startupError: String?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        ClientLog.shared.event("app", [
            "phase": .string("launched"),
            "version": .string(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""),
            "build": .string(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""),
        ])
        AhType.applyToBars()
        // Dictation listens with the real microphone and this device's own speech.
        DictationModel.makeCapture = { VoiceCapture() }
        DictationModel.sweep()
        DictationModel.thisDeviceName = DeviceSpeech.thisDevice
        do {
            let ephemeral = Self.ephemeral
            #if targetEnvironment(macCatalyst)
            // The Mac app has no alerts through the relay, and no Keychain group for them.
            let alertSecrets: any SecretStore = MemorySecretStore()
            #else
            let alertSecrets: any SecretStore = ephemeral ? MemorySecretStore() : KeychainSecretStore.alerts()
            #endif
            let services = AppServices(
                database: try AppDatabase(directory: ephemeral ? FileManager.default.temporaryDirectory.appendingPathComponent("ah-ephemeral-\(UUID().uuidString)") : nil),
                vault: CredentialVault(store: ephemeral ? MemorySecretStore() : KeychainSecretStore()),
                keys: ephemeral ? MemoryDeviceKeyStore() : SecureEnclaveKeyStore(),
                transport: URLSessionTransport(),
                device: DeviceDescriptor(name: Self.deviceName, client: DeviceDescriptor.newClientID()),
                allowLoopback: Self.allowLoopback,
                alertSecrets: alertSecrets)
            app = AppModel(services: services)
            SealedAlerts.install(services.alertSecrets)
            // What alerts said while the app was closed, until each host's own list is in.
            if !PushTicket.RelayKey.builtIn.isEmpty { badges = BadgeLedger(services.pushCounts.all()) }
            let model: AppModel = app
            DictationModel.wordsAsYouSpeak = { [weak model] in model?.preferences.wordsAsYouSpeak ?? true }
        } catch {
            startupError = error.localizedDescription
            return true
        }
        app.activateAll()
        #if DEBUG
        DebugHooks.install(app: app)
        #endif
        let push = PushRegistrar.shared
        UNUserNotificationCenter.current().delegate = self
        push.installCategories()
        Task { await push.registerIfAuthorized() }
        push.watchRelays(app)
        observeBadge()
        #if targetEnvironment(macCatalyst)
        observeTextSize()
        #endif
        LocalAlerts.watch(app)
        Sending.install(app)
        SessionActivities.install(app)
        #if targetEnvironment(macCatalyst)
        app.openFolder = { MacFolders.open($0, in: $1) }
        app.installedFolderApps = { MacFolders.installed() }
        app.clickModifiers = { MacModifiers.held }
        MacBridgeClient.shared.install(app: app)
        MacSpotlightIndexer.shared.install(app: app)
        #endif
        app.didShowSessions = { [weak app] keys in
            guard let app else { return }
            Task { await AlertJanitor.sweep(app, seen: keys) }
        }
        // Signed in again (Face ID) or newly paired: that host gets this device's push again.
        app.didSignIn = { [weak app] account in
            guard let app else { return }
            Task { await PushRegistrar.shared.sync(app) }
            SessionActivities.signedIn(account)
        }
        return true
    }

    private static var deviceName: String {
        #if targetEnvironment(macCatalyst)
        return DeviceDescriptor.thisMacName
        #else
        return DeviceDescriptor.sanitizedName(UIDevice.current.model)
        #endif
    }

    /// Debug builds started with `AH_EPHEMERAL=1` keep everything for this run only: secrets
    /// and device keys in memory, a throwaway database. That's how a Mac build signed to run
    /// locally (no keychain entitlement) runs at all; a signed build uses the Keychain.
    private static var ephemeral: Bool {
        #if DEBUG
        return ProcessInfo.processInfo.environment["AH_EPHEMERAL"] == "1"
        #else
        return false
        #endif
    }

    /// Loopback hosts (`http://127.0.0.1:<port>` / `http://localhost:<port>`): allowed on the
    /// Mac desktop app so it can connect to a local `ah` server on the same machine, and in
    /// simulator Debug builds. iPhone and iPad Release builds allow HTTPS `.ts.net` only.
    private static var allowLoopback: Bool {
        #if targetEnvironment(macCatalyst) || (DEBUG && targetEnvironment(simulator))
        return true
        #else
        return false
        #endif
    }

    // MARK: Scenes

    func application(_ application: UIApplication, configurationForConnecting connectingSceneSession: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        #if targetEnvironment(macCatalyst)
        // The Mac's Settings window, asked for or put back at launch, is a scene of its own.
        if options.userActivities.contains(where: SettingsWindow.isSettings) || SettingsWindow.isSettings(connectingSceneSession.stateRestorationActivity)
            || connectingSceneSession.configuration.delegateClass == SettingsSceneDelegate.self {
            let configuration = UISceneConfiguration(name: SettingsWindow.configurationName, sessionRole: connectingSceneSession.role)
            configuration.delegateClass = SettingsSceneDelegate.self
            return configuration
        }
        #endif
        let configuration = UISceneConfiguration(name: "Default Configuration", sessionRole: connectingSceneSession.role)
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }

    func application(_ application: UIApplication, didDiscardSceneSessions sceneSessions: Set<UISceneSession>) {
        guard let app else { return }
        for session in sceneSessions { try? app.services.scenes.remove(sceneID: session.persistentIdentifier) }
    }

    // MARK: Menu bar and ⌘-hold overlay

    #if targetEnvironment(macCatalyst)
    /// ⌘W where no window of sessions takes it (Settings): that window closes, as the system's
    /// Close does.
    @objc func closePaneOrWindow(_ sender: Any?) {
        MacWindows.closeKeyWindow()
    }
    #endif

    override func buildMenu(with builder: any UIMenuBuilder) {
        super.buildMenu(with: builder)
        guard builder.system == .main, let app else { return }
        builder.remove(menu: .format)
        builder.remove(menu: .toolbar)
        #if targetEnvironment(macCatalyst)
        // The Mac's own items that answer nothing here: File's Duplicate, Move, Rename… and
        // Export As… (a document app's) and Edit ▸ Find (no text to find in; ⌘F is Search).
        builder.remove(menu: .document)
        builder.remove(menu: .find)
        // Help: the app's guide on GitHub (there's no help book) and the shortcut table.
        builder.replaceChildren(ofMenu: .help) { _ in [MenuCommands.help()] }
        #endif
        builder.insertChild(MenuCommands.palette(bindings: app.keyBindings), atStartOfMenu: .application)
        if builder.menu(for: .newScene) != nil {
            builder.replace(menu: .newScene, with: MenuCommands.newWindow())
        }
        #if targetEnvironment(macCatalyst)
        // ⌘W closes the focused pane first, as an agent app's tab does, then the window.
        if builder.menu(for: .close) != nil {
            builder.replace(menu: .close, with: MenuCommands.close())
        }
        #endif
        // ⌘, opens the app's own Settings, not the system Settings app's page for it.
        if builder.menu(for: .preferences) != nil {
            builder.replace(menu: .preferences, with: MenuCommands.settings())
        } else {
            builder.insertChild(MenuCommands.settings(), atStartOfMenu: .application)
        }
        builder.insertChild(MenuCommands.chordStarts(bindings: app.keyBindings), atEndOfMenu: .application)
        // The system's View ▸ Show Sidebar (⌃⌘S) is Toggle Sidebar where it's there: the split
        // view tells the window when it shows or hides its sidebar.
        let leaving: Set<CommandID> = builder.menu(for: .sidebar) != nil ? ["toggle-sidebar"] : []
        #if targetEnvironment(macCatalyst)
        // First in, so last of the app's menus: Go, Session, Workspace, Review.
        builder.insertSibling(MenuCommands.review(), afterMenu: .view)
        #endif
        // The app's own menus each after View, last first, so a menu UIKit refuses can't take
        // the ones after it along; the Mac's File, View and Help get theirs at the top.
        for (home, menu) in MenuCommands.menus(bindings: app.keyBindings, taken: MenuCommands.systemChords(builder), leaving: leaving, folderOpeners: { [weak app] in app?.folderOpeners ?? [] }).reversed() {
            switch home {
            case .own: builder.insertSibling(menu, afterMenu: .view)
            case .system(.help): builder.insertChild(menu, atEndOfMenu: .help)
            case .system(let parent): builder.insertChild(menu, atStartOfMenu: parent)
            }
            if builder.menu(for: menu.identifier) == nil {
                Logger(subsystem: "dev.ealush.ah.native", category: "keyboard").error("the menu bar refused the \(menu.title, privacy: .public) menu")
            }
        }
    }

    @objc func newWindow(_ sender: Any?) {
        UIApplication.shared.requestSceneSessionActivation(nil, userActivity: nil, options: nil) { @Sendable _ in }
    }

    @objc func openHelp(_ sender: Any?) {
        UIApplication.shared.open(MenuCommands.helpURL)
    }

    // MARK: APNs

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        guard let app else { return }
        PushRegistrar.shared.didRegister(deviceToken, app: app)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: any Error) {
        PushRegistrar.shared.didFail(error)
    }

    /// While the app runs (`AlertRules`): nothing for the session you're looking at, Notification
    /// Center only while the app is in front (its own nudge says it), a banner otherwise.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        let payload = SealedAlerts.payload(notification.request)
        let id = notification.request.identifier
        return await MainActor.run {
            // An alert can land already answered (here or elsewhere): look again once it's in.
            if let app = self.app {
                Task {
                    try? await Task.sleep(for: .seconds(1))
                    await AlertJanitor.sweep(app)
                }
            }
            let options = self.presentation(of: payload)
            if options == [.list] { AlertJanitor.arrivedQuietly(id) }
            return options
        }
    }

    private func presentation(of payload: PushPayload?) -> UNNotificationPresentationOptions {
        let key = payload.flatMap { p in app.flatMap { AlertJanitor.session(p.link, in: $0)?.key } }
        let active = UIApplication.shared.connectedScenes.contains { $0.activationState == .foregroundActive }
        let onScreen = key.map { key in
            UIApplication.shared.connectedScenes.contains { scene in
                scene.activationState == .foregroundActive && ((scene.delegate as? SceneDelegate)?.model?.shows(key) ?? false)
            }
        } ?? false
        let decided = AlertRules.presentation(key: key, onScreen: onScreen, appActive: active)
        alertLog.debug("an alert arrived in front: \(String(describing: decided), privacy: .public)")
        switch decided {
        case .banner: return [.banner, .list, .sound]
        case .listOnly: return [.list]
        case .nothing: return []
        }
    }

    /// A tap opens the session or review layer in the most recent window; Approve, Deny and
    /// Reply answer from the notification itself (all require the device unlocked), against
    /// the host the alert came from and nowhere else (`NotificationResponses.plan`).
    /// UIKit finishes handling a response on the main thread (it refreshes the window's
    /// snapshot); the `async` form of this method completes on another thread and aborts.
    /// The handler is called once the answer has reached the host (or failed, with a note
    /// saying so): called at once, a suspended or just-launched app could be stopped before
    /// its request went out.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping @Sendable () -> Void) {
        let payload = SealedAlerts.payload(response.notification.request)
        let action = response.actionIdentifier
        let reply = (response as? UNTextInputNotificationResponse)?.userText
        let id = NotificationClaims.id(response), question = PushPayload.question(alert: response.notification.request.identifier)
        let shown = response.notification.request.content.body
        Task { @MainActor in
            if let payload, NotificationClaims.claim(id) { await self.respond(payload, action: action, reply: reply, shown: shown, question: question) }
            completionHandler()
        }
    }

    private func respond(_ payload: PushPayload, action: String, reply: String?, shown: String, question: String?) async {
        guard let app else { return }
        let signedIn = app.accounts.filter { $0.status == .signedIn }
        var plan = NotificationResponses.plan(payload, action: action, reply: reply, accounts: signedIn.map { NotifiedAccount(origin: $0.origin, hostname: $0.hostname, peers: $0.hub.hosts.map(\.name)) }, relayed: SealedAlerts.relayed)
        let account = { (origin: String) in signedIn.first { $0.origin == origin } }
        // An answer from the Lock Screen outlives the moment iOS gives a background app.
        let task = UIApplication.shared.beginBackgroundTask(withName: "Answering from a notification")
        defer { if task != .invalid { UIApplication.shared.endBackgroundTask(task) } }
        // An Approve goes only where the alert said all of what a yes would do: this device's row of the
        // session says, or its host, asked first when the app was just launched for this.
        if case .answer(let origin, let key, true, let prompt) = plan, let account = account(origin) {
            do {
                plan = NotificationResponses.checked(plan, shown: shown, asks: try await account.hub.asked(key, prompt: prompt), link: payload.link)
            } catch {
                if let failure = NotificationResponses.failure(plan, error: APIError.wrap(error), hostname: account.hostname) { NotificationNotes.post(failure, about: payload) }
                return
            }
        }
        switch plan {
        case .nothing:
            return
        case .open(let link, let origin):
            SceneDelegate.open(link, origin: origin, question: question)
            if let draft = payload.draft, let key = origin.flatMap(account).flatMap({ link.sessionKey(localHost: $0.hostname) }) {
                SceneDelegate.draft(draft, into: key)
            }
        case .openInstead(let link, let origin, _):
            // An action doesn't bring the app to the front: a note says why, and opens it.
            if UIApplication.shared.applicationState == .active { SceneDelegate.open(link, origin: origin) }
            if let note = NotificationResponses.failure(plan, error: nil, hostname: account(origin)?.hostname) { NotificationNotes.post(note, about: payload, draft: reply) }
        case .notSignedIn:
            if let note = NotificationResponses.failure(plan, error: nil, hostname: nil) { NotificationNotes.post(note, about: payload, draft: reply) }
        case .answer(let origin, let key, let approve, let prompt):
            guard let account = account(origin) else { return }
            do {
                let outcome = await account.hub.answer(key, approve ? "approve" : "deny", prompt: prompt) {
                    try await account.hub.client(forKey: key).answer(SessionKey(key)?.uid ?? key, approve: approve, prompt: prompt)
                }
                if let error = outcome.error { throw error }
                alertLog.debug("answered from a notification")
            } catch {
                let failure = NotificationResponses.failure(plan, error: APIError.wrap(error), hostname: account.hostname)
                alertLog.debug("answer from a notification failed: \(APIError.wrap(error).message, privacy: .public)")
                if let failure { NotificationNotes.post(failure, about: payload) }
            }
        case .reply(let origin, let key, let text, let prompt):
            guard let account = account(origin) else { return }
            // "2" is an answer to what it asks now, and to nothing it asks later.
            let keeps = account.hub.row(key)?.dto.ask?.picks(text) != true
            do {
                _ = try await app.outbox.send(text, key: key, uid: SessionKey(key)?.uid ?? key, api: account.hub.client(forKey: key), keeps: keeps, prompt: account.hub.named(prompt, for: key))
                SessionActivities.began(key: key, app: app)
            } catch {
                // Not delivered (ended, signed out, unreachable): a note that opens it, where the words
                // wait (`Outbox.send`). Opening a window from the background isn't possible.
                if let failure = NotificationResponses.failure(plan, error: APIError.wrap(error), hostname: account.hostname, keeps: keeps) {
                    NotificationNotes.post(failure, about: payload)
                }
                if UIApplication.shared.applicationState == .active { SceneDelegate.open(payload.link, origin: account.origin) }
            }
        }
    }

    /// A host's quiet push (`QuietPush`): a session that alerted "needs you" no longer waits
    /// (answered on another device, moved on, ended). Its alert comes down, and the badge is
    /// counted again with the host's own number. Through the relay it may be the number alone.
    /// (The completion-handler form, called on the main thread, as for responses above.)
    func application(_ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any], fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void) {
        guard let app else { return completionHandler(.noData) }
        let signedIn = app.accounts.filter { $0.status == .signedIn }
        let accounts = signedIn.map { NotifiedAccount(origin: $0.origin, hostname: $0.hostname, peers: $0.hub.hosts.map(\.name)) }
        let sealed = SealedAlert.box(userInfo) != nil
        guard let push = QuietPush(userInfo, signIns: SealedAlerts.signIns, accounts: accounts) else { return completionHandler(.noData) }
        // What alerts have said since, with the app closed.
        if sealed { for (origin, count) in app.services.pushCounts.all() { badges.set(count, for: origin) } }
        if let origin = push.origin, let waiting = push.waiting { badges.set(waiting, for: origin) }
        guard sealed || push.resolved != nil else { return completionHandler(.noData) }
        Task { @MainActor in
            if let link = push.resolved { await AlertJanitor.resolve(link) }
            self.updateBadge()
            completionHandler(.newData)
        }
    }

    // MARK: Badge

    /// Each signed-in host's count of sessions waiting on you: from its live list while the
    /// app follows it, else the last its push said.
    private var badges = BadgeLedger()

    private func updateBadge() {
        guard let app else { return }
        let signedIn = app.accounts.filter { $0.status == .signedIn }
        badges.keep(Set(signedIn.map(\.origin)))
        for account in signedIn where account.hub.phase == .live { badges.set(account.hub.inbox(narrow: false).badge, for: account.origin) }
        PushRegistrar.shared.updateBadge(badges.total)
        // For the alerts that come while the app is closed, each from a host that knows only its own.
        if !PushTicket.RelayKey.builtIn.isEmpty { try? app.services.pushCounts.save(badges.counts) }
    }

    /// The icon badge follows sessions waiting on you across hosts, live.
    #if targetEnvironment(macCatalyst)
    /// The whole app's text size follows the preference (⌘+ ⌘− ⌘0), in every window.
    private func observeTextSize() {
        guard let app else { return }
        withObservationTracking {
            let step = app.preferences.appTextSize
            if AppTextScale.shared.step != step { AppTextScale.shared.step = step }
        } onChange: {
            Task { @MainActor [weak self] in self?.observeTextSize() }
        }
    }
    #endif

    private func observeBadge() {
        guard let app else { return }
        withObservationTracking {
            let count = app.badgeCount
            _ = app.accounts.map { $0.hub.phase }
            updateBadge()
            QuickActions.update(needsYou: max(count, badges.total), signedIn: app.accounts.contains { $0.status == .signedIn })
            // Fewer waiting: some "needs you" alert may be answered (here or elsewhere).
            Task { await AlertJanitor.sweep(app) }
        } onChange: {
            Task { @MainActor [weak self] in self?.observeBadge() }
        }
    }
}
