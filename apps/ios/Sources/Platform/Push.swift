import OSLog
import UIKit
import UserNotifications

/// This device's APNs token and notification permission, and registering them with every
/// signed-in host (each sign-in owns its own registration; signing out drops it host-side).
@MainActor
@Observable
final class PushRegistrar {
    static let shared = PushRegistrar()

    private(set) var token: Data?
    /// The hosts (account origins) that took this device's registration: they push its
    /// alerts. A host without an APNs key refuses it (409), and the app alerts for that one
    /// itself (`LocalAlerts`), so each host alerts once.
    private(set) var registered: Set<String> = []
    /// How each host that alerts through the relay stands, by account origin.
    private(set) var relays: [String: RelayAlerts.State] = [:]
    /// The hosts Apple refused this device's token for, since iOS was asked for it again.
    private var askedAgain: Set<String> = []
    private(set) var authorization: UNAuthorizationStatus = .notDetermined
    private(set) var lastError: String?

    /// Which of Apple's services this build's token is for: the host calls them "sandbox" and
    /// "production" (`server/apns.ts`), and "development" was refused. By how the build is signed.
    nonisolated static let environment: String = {
        #if targetEnvironment(simulator)
        return "sandbox"
        #else
        #if targetEnvironment(macCatalyst)
        let file = Bundle.main.bundleURL.appendingPathComponent("Contents/embedded.provisionprofile")
        #else
        let file = Bundle.main.bundleURL.appendingPathComponent("embedded.mobileprovision")
        #endif
        guard FileManager.default.fileExists(atPath: file.path) else { return PushSigning.environment(profile: nil) }
        return PushSigning.environment(profile: (try? Data(contentsOf: file)) ?? Data())
        #endif
    }()

    /// The approval category: Approve and Deny straight from the notification. Approve asks
    /// for the device to be unlocked (`.authenticationRequired`); neither opens the app.
    static let approvalCategory = "AH_APPROVAL"
    static let approveAction = NotificationResponses.approveAction
    static let denyAction = NotificationResponses.denyAction
    /// A finished session: Reply sends a follow-up without opening the app.
    static let replyCategory = "AH_REPLY"
    static let replyAction = NotificationResponses.replyAction

    func installCategories() {
        let approve = UNNotificationAction(identifier: Self.approveAction, title: "Approve", options: [.authenticationRequired], icon: UNNotificationActionIcon(systemImageName: "checkmark"))
        let deny = UNNotificationAction(identifier: Self.denyAction, title: "Deny", options: [.destructive, .authenticationRequired], icon: UNNotificationActionIcon(systemImageName: "xmark"))
        // Alerts group by session (`thread-id`); a stack of them says how many more there are.
        // With iOS hiding previews, the placeholder stands in for the title too: a title
        // names the session ("Fix login needs you").
        let approval = UNNotificationCategory(identifier: Self.approvalCategory, actions: [approve, deny], intentIdentifiers: [], hiddenPreviewsBodyPlaceholder: "An agent needs you", categorySummaryFormat: "%u more from this session", options: [])
        let reply = UNTextInputNotificationAction(identifier: Self.replyAction, title: "Reply", options: [.authenticationRequired], icon: UNNotificationActionIcon(systemImageName: "arrowshape.turn.up.left"),
                                                  textInputButtonTitle: "Send", textInputPlaceholder: "Tell the agent what’s next")
        let finished = UNNotificationCategory(identifier: Self.replyCategory, actions: [reply], intentIdentifiers: [], hiddenPreviewsBodyPlaceholder: "A session finished", categorySummaryFormat: "%u more from this session", options: [])
        UNUserNotificationCenter.current().setNotificationCategories([approval, finished])
    }

    func refreshAuthorization() async {
        authorization = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    }

    /// Asks once; a refusal is respected and pointed at Settings from then on.
    func enable() async -> Bool {
        do {
            let granted = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge, .sound, .timeSensitive])
            await refreshAuthorization()
            if granted { UIApplication.shared.registerForRemoteNotifications() }
            return granted
        } catch {
            lastError = error.localizedDescription
            return false
        }
    }

    func registerIfAuthorized() async {
        await refreshAuthorization()
        if authorization == .authorized || authorization == .provisional || authorization == .ephemeral {
            UIApplication.shared.registerForRemoteNotifications()
        }
    }

    func didRegister(_ token: Data, app: AppModel) {
        self.token = token
        lastError = nil
        Task { await sync(app) }
    }

    func didFail(_ error: any Error) {
        // A build signed without the Push Notifications capability (a free Personal Team
        // can't have it) is refused a device token: that's how this build is, not an error.
        if error.localizedDescription.contains("aps-environment") {
            pushUnavailable = true
        } else {
            lastError = error.localizedDescription
        }
    }

    /// This build can't receive the hosts' push; the app alerts on its own (`LocalAlerts`).
    private(set) var pushUnavailable = false

    static let unavailableNote = "This build can’t receive your hosts’ push notifications: it’s signed without the Push Notifications capability. Agent House notifies you itself while it’s running: on a Mac in the background, on an iPad beside another app, and for a short while after you leave it with a session at work."

    /// A host that couldn't be reached is tried again this long after (once per sync).
    private var retry: Task<Void, Never>?

    /// Sends this device's token and opt-ins to every signed-in host (or withdraws them, from
    /// a host muted on this device). A host that didn't answer is tried again in a minute.
    func sync(_ app: AppModel) async {
        guard let token else { return }
        let preferences = app.preferences.notifications
        let environment = Self.environment
        // Every host at once: one slow or unreachable host doesn't hold up the others.
        let registering = app.accounts.filter { $0.status == .signedIn }.map { account in
            Task { @MainActor in
                var host = preferences
                if preferences.mutedHosts.contains(account.origin) { host.enabled = false }
                let alerts = HostAlerts(relay: RelayAlerts(api: account.api, origin: account.origin, signIns: app.services.pushSignIns))
                let outcome = await alerts.register(token: token, environment: environment, preferences: host, announced: account.hub.supportsPushRelay, askedAgain: self.askedAgain.contains(account.origin))
                return (account.origin, outcome)
            }
        }
        var registered: Set<String> = []
        var relays: [String: RelayAlerts.State] = [:]
        var unreachable = false
        for registration in registering {
            let (origin, outcome) = await registration.value
            if outcome.delivers { registered.insert(origin) }
            relays[origin] = outcome.relay
            unreachable = unreachable || outcome.unreachable
        }
        self.registered = registered
        self.relays = relays
        // Asked once each time; what iOS answers comes back here (`didRegister`).
        askedAgain.subtract(relays.filter { $0.value == .on }.keys)
        let gone = Set(relays.filter { $0.value == .tokenGone }.keys)
        if !gone.isEmpty {
            askedAgain.formUnion(gone)
            UIApplication.shared.registerForRemoteNotifications()
        }
        retry?.cancel()
        retry = nil
        if unreachable {
            retry = Task { [weak app] in
                try? await Task.sleep(for: .seconds(60))
                guard !Task.isCancelled, let app else { return }
                await PushRegistrar.shared.sync(app)
            }
        }
    }

    /// A host's state says whether it can alert through a relay, and comes in after the launch's own
    /// round: registered again then. Nothing to watch for in a build without the relay's keys.
    func watchRelays(_ app: AppModel) {
        guard !PushTicket.RelayKey.builtIn.isEmpty else { return }
        let can = { Set(app.accounts.filter { $0.status == .signedIn && $0.hub.supportsPushRelay }.map(\.origin)) }
        let before = withObservationTracking { can() } onChange: {
            Task { @MainActor in PushRegistrar.shared.watchRelays(app) }
        }
        let new = !before.subtracting(announced).isEmpty
        announced = before
        if new { Task { await sync(app) } }
    }

    private var announced: Set<String> = []

    /// The host at `origin` pushes this device's alerts, so the app doesn't post them too.
    func delivers(for origin: String) -> Bool { token != nil && registered.contains(origin) }

    /// The icon badge: sessions waiting on you, across hosts (never the unread count).
    func updateBadge(_ count: Int) {
        UNUserNotificationCenter.current().setBadgeCount(count) { _ in }
    }
}

/// The alerts in Notification Center, read with this device's sign-ins where one came through the relay.
enum SealedAlerts {
    private static let secrets = OSAllocatedUnfairLock<(any SecretStore)?>(initialState: nil)

    static func install(_ store: any SecretStore) { secrets.withLock { $0 = store } }

    static func payload(_ request: UNNotificationRequest) -> PushPayload? {
        // By iOS's own word for how it came: everything written in it, its id too, is the sender's.
        PushPayload(request.content.userInfo, pushed: request.trigger is UNPushNotificationTrigger) { signIns }
    }

    static var signIns: [String: PushSignIn] { (try? read()) ?? [:] }

    /// This account's alerts come through the relay. Not to be told means yes: then nothing is answered unproven.
    static func areSealed(_ origin: String) -> Bool {
        guard let all = try? read() else { return true }
        return all[origin]?.sealed != nil
    }

    private static func read() throws -> [String: PushSignIn] {
        guard let store = secrets.withLock({ $0 }) else { return [:] }
        return try PushSignIns(store: store).all()
    }
}

let alertLog = Logger(subsystem: "dev.ealush.ah.native", category: "alerts")

/// Keeps Notification Center honest while the app runs (`AlertRules`): "needs you" alerts for
/// sessions that stopped waiting, and alerts for sessions you've opened, are taken out.
@MainActor
enum AlertJanitor {
    /// The signed-in host an alert came from, and the session key it means there.
    static func session(_ link: DeepLink, in app: AppModel) -> (account: AccountSession, key: String)? {
        guard case .session = link else { return nil }
        let signedIn = app.accounts.filter { $0.status == .signedIn }
        let host = { () -> String? in if case .session(let host, _) = link { return host } else { return nil } }()
        guard let account = signedIn.first(where: { $0.hostname == host || $0.hub.hosts.contains { $0.name == host } }) ?? (signedIn.count == 1 ? signedIn.first : nil),
              let key = link.sessionKey(localHost: account.hostname) else { return nil }
        return (account, key)
    }

    /// A host said the session no longer waits (its quiet `resolved` push): its "needs you"
    /// alerts come down, whatever the app's own lists say yet.
    static func resolve(_ link: DeepLink) async {
        let center = UNUserNotificationCenter.current()
        let ids = await center.deliveredNotifications().compactMap { note -> String? in
            guard let payload = SealedAlerts.payload(note.request), payload.event == "waiting", payload.link == link else { return nil }
            return note.request.identifier
        }
        alertLog.debug("resolved: \(ids.count, privacy: .public) alerts taken down")
        if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
    }

    /// Alerts that arrived with the app in front and went to Notification Center quietly: they
    /// told nobody, so a window's held nudge still has to.
    private static var quiet: [String] = []

    static func arrivedQuietly(_ id: String) {
        quiet.append(id)
        if quiet.count > 50 { quiet.removeFirst() }
    }

    /// The sessions (keys on the account at `origin`) the system alerted about since `since`:
    /// a window's nudge for them would say it twice.
    static func told(since: Date, origin: String?, in app: AppModel) async -> Set<String> {
        var keys: Set<String> = []
        for note in await UNUserNotificationCenter.current().deliveredNotifications() where note.date >= since && !quiet.contains(note.request.identifier) {
            guard let payload = SealedAlerts.payload(note.request), payload.event == "waiting" || payload.event == "done",
                  let found = session(payload.link, in: app), found.account.origin == origin else { continue }
            keys.insert(found.key)
        }
        return keys
    }

    /// Takes stale alerts out. `seen`: sessions a window just showed.
    static func sweep(_ app: AppModel, seen: Set<String> = []) async {
        let center = UNUserNotificationCenter.current()
        var delivered: [AlertRules.Delivered] = []
        for note in await center.deliveredNotifications() {
            guard let payload = SealedAlerts.payload(note.request) else { continue }
            let found = session(payload.link, in: app)
            delivered.append(.init(id: note.request.identifier, key: found?.key, event: payload.event, live: found?.account.hub.phase == .live))
        }
        guard !delivered.isEmpty else { return }
        var waiting: Set<String> = []
        for account in app.accounts where account.status == .signedIn {
            for row in account.hub.rows where row.dto.status == .waiting { waiting.insert(row.key) }
        }
        let stale = AlertRules.stale(delivered, waiting: waiting, seen: seen)
        alertLog.debug("\(delivered.count, privacy: .public) delivered, \(stale.count, privacy: .public) no longer apply")
        if !stale.isEmpty { center.removeDeliveredNotifications(withIdentifiers: stale) }
    }
}

/// Alerts the app posts itself (`AlertWatcher`), shaped exactly like the host's push so taps,
/// Approve / Deny, Reply, grouping and clean-up treat them the same. Only while no window is
/// in front (a Mac app in the background, an iPad beside another app, the moments after
/// leaving) and only when this device gets no push from the hosts: never both.
@MainActor
enum LocalAlerts {
    private static var watcher = AlertWatcher()
    private static var background: UIBackgroundTaskIdentifier = .invalid
    /// A look again when a finish still waiting could be due, though no list has changed.
    private static var finishCheck: Task<Void, Never>?

    /// Follows every signed-in host's session list for as long as the app runs.
    static func watch(_ app: AppModel) {
        let lists = withObservationTracking { live(app) } onChange: {
            Task { @MainActor in watch(app) }
        }
        look(lists, app: app)
    }

    private static func live(_ app: AppModel) -> [(AccountSession, [SessionRow])] {
        app.accounts.filter { $0.status == .signedIn && $0.hub.phase == .live }.map { ($0, $0.hub.rows) }
    }

    private static func look(_ lists: [(AccountSession, [SessionRow])], app: AppModel) {
        finishCheck?.cancel()
        for (account, rows) in lists {
            let hub = account.hub
            let alerts = watcher.observe(origin: account.origin, rows: rows) { id in hub.presets(host: nil).first { $0.id == id }?.name ?? id }
            for alert in alerts {
                alertLog.debug("session \(alert.event.rawValue, privacy: .public): \(alert.id, privacy: .private)")
                post(alert, origin: account.origin, app: app)
            }
        }
        if let next = watcher.next {
            finishCheck = Task { @MainActor in
                try? await Task.sleep(for: .seconds(max(0, next.timeIntervalSinceNow) + 0.1))
                guard !Task.isCancelled else { return }
                look(live(app), app: app)
            }
        }
        // Back in the background with nothing working or about to be told: no reason to keep the app awake.
        if background != .invalid, watcher.next == nil, !lists.contains(where: { $0.1.contains { $0.dto.status == .busy } }) { endBackground() }
    }

    private static func post(_ alert: AlertWatcher.Alert, origin: String, app: AppModel) {
        let prefs = app.preferences.notifications
        guard prefs.enabled, !prefs.mutedHosts.contains(origin), alert.event == .waiting ? prefs.needsYou : prefs.finished else { return }
        // The host's push carries it already.
        guard !PushRegistrar.shared.delivers(for: origin) else { return }
        guard !UIApplication.shared.connectedScenes.contains(where: { $0.activationState == .foregroundActive }) else {
            alertLog.debug("not posted: a window is in front")
            return
        }
        alertLog.debug("posting it")
        let content = UNMutableNotificationContent()
        if prefs.privatePreview {
            content.title = alert.event == .waiting ? "A session needs you" : "A session finished"
        } else {
            content.title = alert.title
            content.body = alert.body
        }
        content.sound = .default
        content.threadIdentifier = alert.uid
        content.categoryIdentifier = alert.event == .waiting ? (alert.answerable ? PushRegistrar.approvalCategory : "") : PushRegistrar.replyCategory
        content.userInfo = PushPayload.userInfo(host: alert.host, route: alert.uid, event: alert.event.rawValue, prompt: alert.prompt)
        // One per session, the newest replacing the last (the host's apns-collapse-id).
        let request = UNNotificationRequest(identifier: "ah.local.\(alert.id)", content: content, trigger: nil)
        UNUserNotificationCenter.current().add(request) { _ in }
    }

    /// Leaving the app with a session at work: ask for the time iOS allows, so its reply
    /// can still be told. Ends when nothing works any more, or when the time is up.
    static func keepWatching(_ app: AppModel) {
        alertLog.debug("left the app: pushed by \(PushRegistrar.shared.registered.count, privacy: .public) hosts, enabled \(app.preferences.notifications.enabled, privacy: .public)")
        guard background == .invalid, app.preferences.notifications.enabled else { return }
        // Only hosts that don't push this device need the app awake to tell their replies.
        let working = app.accounts.contains { $0.status == .signedIn && !PushRegistrar.shared.delivers(for: $0.origin) && $0.hub.rows.contains { $0.dto.status == .busy } }
        guard working else { return }
        background = UIApplication.shared.beginBackgroundTask(withName: "Watching sessions at work") { endBackground() }
        alertLog.debug("keeping watch in the background")
    }

    static func endBackground() {
        guard background != .invalid else { return }
        UIApplication.shared.endBackgroundTask(background)
        background = .invalid
    }
}

/// Notes the app posts about an action taken from a notification that didn't go through
/// (`NotificationResponses.failure`): nothing is left looking done when it isn't.
@MainActor
enum NotificationNotes {
    static func post(_ failure: NotificationResponses.Failure, about payload: PushPayload, draft: String? = nil) {
        let content = UNMutableNotificationContent()
        content.title = failure.title
        content.body = failure.body
        content.sound = .default
        content.interruptionLevel = .active
        // Tapping it opens the session (with the words, for a reply).
        let route: String = {
            switch payload.link {
            case .session(_, let uid): return uid
            case .review(_, let route): return route.fragment
            case .inbox: return ""
            }
        }()
        content.userInfo = PushPayload.userInfo(host: payload.link.host, route: route, event: "failed", draft: draft)
        if case .session(_, let uid) = payload.link { content.threadIdentifier = uid }
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "ah.note.\(UUID().uuidString)", content: content, trigger: nil)) { _ in }
    }
}

/// A notification response handled once: a tap that launches the app reaches both the new
/// window (its connection options) and the app delegate, and opening it twice pushed the
/// session twice on a phone.
@MainActor
enum NotificationClaims {
    private static var claimed: [String] = []

    nonisolated static func id(_ response: UNNotificationResponse) -> String {
        "\(response.notification.request.identifier)@\(response.notification.date.timeIntervalSince1970)#\(response.actionIdentifier)"
    }

    /// True the first time `id` is claimed.
    static func claim(_ id: String) -> Bool {
        guard !claimed.contains(id) else { return false }
        claimed.append(id)
        if claimed.count > 20 { claimed.removeFirst() }
        return true
    }
}
