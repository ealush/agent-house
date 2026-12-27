#if targetEnvironment(macCatalyst)
import CoreSpotlight
#endif
import UIKit

/// One window: its `SceneModel` (navigation, panes, presentation, keyboard), restored from
/// the GRDB journal by the scene's persistent identifier and reconciled with the hosts once
/// they answer; deep links and notification taps land here.
@MainActor
final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    static let activityType = "dev.ealush.ah.native.scene"

    var window: UIWindow?
    private(set) var model: SceneModel?
    private(set) var root: SceneRootController?
    #if targetEnvironment(macCatalyst)
    private var macToolbar: MacWindowToolbar?
    #endif
    /// The window that showed sessions in front last: still the one a command means while
    /// the Mac's Settings window is in front of it.
    private static weak var lastActive: SceneDelegate?

    /// The window to act in: the one in front, else the last one that was, else any. Only
    /// windows that show sessions: the Mac's Settings window is a scene of its own.
    static var front: SceneDelegate? {
        let windows = UIApplication.shared.connectedScenes.filter { $0.delegate is SceneDelegate }
        let active = windows.first { $0.activationState == .foregroundActive }?.delegate as? SceneDelegate
        return active ?? lastActive.flatMap { last in windows.contains { $0.delegate === last } ? last : nil } ?? windows.first?.delegate as? SceneDelegate
    }

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene, let delegate = UIApplication.shared.delegate as? AppDelegate else { return }
        #if targetEnvironment(macCatalyst)
        // A Mac window: content up into the title bar, and never so small the panes give up.
        windowScene.sizeRestrictions?.minimumSize = CGSize(width: 860, height: 560)
        if let titlebar = windowScene.titlebar {
            titlebar.titleVisibility = .hidden
            titlebar.toolbar = nil
            // One surface from the window's top edge down: no line under the title bar.
            titlebar.separatorStyle = .none
        }
        #endif
        let window = KeyboardSensingWindow(windowScene: windowScene)
        self.window = window
        guard let app = delegate.app else {
            window.rootViewController = StartupFailureController(message: delegate.startupError ?? "Agent House couldn’t open its data.")
            window.makeKeyAndVisible()
            return
        }
        // The journal is keyed by the system's scene identifier; the activity only names it.
        let model = SceneModel(sceneID: session.persistentIdentifier, app: app)
        if let origin = (session.stateRestorationActivity ?? options.userActivities.first)?.userInfo?["origin"] as? String {
            model.useAccount(origin)
        }
        // Opened on a place ("Open in New Window"): that place, not a copy of the window it came
        // from, whose journal is the newest one there is.
        model.restore(copyingNewest: options.userActivities.first?.userInfo?["newWindow"] == nil)
        model.clipboard = { UIPasteboard.general.string = $0 }
        model.pasteboard = { UIPasteboard.general.string }
        model.share = { [weak window] url in Self.share(url, from: window) }
        if UIApplication.shared.supportsMultipleScenes {
            model.openWindow = { link, origin in Self.newWindow(link, origin: origin) }
        }
        #if targetEnvironment(macCatalyst)
        model.openSettings = { [weak model] section in SettingsWindow.open(section: section, origin: model?.account?.origin) }
        #endif
        self.model = model
        let root = SceneRootController(scene: model)
        self.root = root
        window.rootViewController = root
        window.onHardwareKey = { [weak model, weak root] event in
            if model?.hardwareKeyboard == false { model?.hardwareKeyboard = true }
            if root?.foldsNudges(event) == true { return true }
            root?.takeKeys()
            root?.sawKeys(event)
            return false
        }
        window.onTouch = { [weak root] in root?.touched() }
        window.makeKeyAndVisible()
        #if targetEnvironment(macCatalyst)
        macToolbar = MacWindowToolbar(windowScene: windowScene, root: root)
        if session.stateRestorationActivity == nil {
            // Once the window is on screen, size a fresh Mac window to desktop proportions instead
            // of Mac Catalyst's 1024×768 iPad default.
            Task { @MainActor [weak windowScene] in
                guard let windowScene else { return }
                let screen = windowScene.screen.bounds
                let size = CGSize(width: min(1360, max(860, screen.width - 120)), height: min(880, max(560, screen.height - 120)))
                let origin = CGPoint(x: screen.midX - size.width / 2, y: screen.midY - size.height / 2)
                windowScene.requestGeometryUpdate(.Mac(systemFrame: CGRect(origin: origin, size: size))) { @Sendable _ in }
            }
        }
        #endif
        followTitle(windowScene)

        for context in options.urlContexts { handle(context.url) }
        if let activity = options.userActivities.first(where: { $0.activityType == Handoff.activityType }), let handoff = Handoff(userInfo: activity.userInfo ?? [:]) {
            model.continueHandoff(handoff)
        }
        #if targetEnvironment(macCatalyst)
        for activity in options.userActivities where handleSpotlight(activity) { break }
        #endif
        if let link = (options.userActivities.first?.userInfo?["link"] as? String).flatMap(URL.init(string:)) {
            model.askedAbout = options.userActivities.first?.userInfo?["question"] as? String
            handle(link)
        }
        // A tap that opened the app (an action never opens a window); the app delegate hears
        // the same response and leaves it to this window.
        if let response = options.notificationResponse, response.actionIdentifier == NotificationResponses.defaultAction,
           let payload = SealedAlerts.payload(response.notification.request), NotificationClaims.claim(NotificationClaims.id(response)) {
            open(payload.link, origin: payload.origin, question: PushPayload.question(alert: response.notification.request.identifier))
            if let draft = payload.draft, let key = payload.link.sessionKey(localHost: model.account?.hostname) { Self.draft(draft, into: key) }
        }
        if let item = options.shortcutItem { _ = perform(item) }
    }

    /// A Home Screen quick action, chosen while the app was running or as it launched.
    func windowScene(_ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem) async -> Bool {
        perform(shortcutItem)
    }

    private func perform(_ item: UIApplicationShortcutItem) -> Bool {
        guard let action = QuickAction(rawValue: item.type), let model else { return false }
        // It says how many need you: all of them, not one Space's.
        if action == .inbox { model.go(Place(.inbox)) } else { model.perform(action.command) }
        return true
    }

    /// Keeps the window named after what it shows.
    private func followTitle(_ windowScene: UIWindowScene) {
        guard let model else { return }
        withObservationTracking {
            windowScene.title = model.windowTitle
            #if targetEnvironment(macCatalyst)
            windowScene.subtitle = model.windowSubtitle
            #endif
        } onChange: {
            Task { @MainActor [weak self, weak windowScene] in
                guard let windowScene else { return }
                self?.followTitle(windowScene)
            }
        }
    }

    func sceneDidDisconnect(_ scene: UIScene) {
        // ⇧⌘T can bring back what it showed.
        if let model { model.app.noteClosedWindow(showing: model.workspace.focusedKey ?? model.workspace.selected) }
        model?.notes.flush()
        model?.scheduleSave(now: true)
    }

    func sceneWillEnterForeground(_ scene: UIScene) {
        model?.willEnterForeground()
        LocalAlerts.endBackground()
        if let app = model?.app {
            app.wakeAll()
            Task { await PushRegistrar.shared.registerIfAuthorized() }
        }
    }

    /// Away from the front, the system's notifications tell what changes, not the window's nudges.
    func sceneWillResignActive(_ scene: UIScene) {
        model?.leftFront()
    }

    /// Back in front: nudges held meanwhile show, unless a notification already told them;
    /// alerts for the sessions on screen are read, and "needs you" alerts answered meanwhile
    /// (on another device) go.
    func sceneDidBecomeActive(_ scene: UIScene) {
        Self.lastActive = self
        ClientLog.shared.event("app", ["phase": .string("active")])
        // A key let go while another app was in front never said so.
        KeysDown.shared.forget()
        PressesDown.shared.forget()
        SpentKey.shared.forget()
        guard let model else { return }
        var shown = Set(model.workspace.visibleKeys)
        if case .session(let key) = model.route { shown.insert(key) }
        let away = model.awaySince
        Task {
            if let away {
                let told = await AlertJanitor.told(since: away, origin: model.account?.origin, in: model.app)
                model.backInFront(since: away, told: told)
            }
            await AlertJanitor.sweep(model.app, seen: shown)
        }
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        ClientLog.shared.event("app", ["phase": .string("background")])
        if UIApplication.shared.connectedScenes.allSatisfy({ $0.activationState == .background }) { model?.app.restAll() }
        if let leaving = model?.didEnterBackground() {
            // The time to finish: a draft typed just before leaving is saved to the host, not
            // cut off when the app is suspended mid-request.
            let held = Held()
            held.task = UIApplication.shared.beginBackgroundTask(withName: "Saving drafts") { held.end() }
            Task { @MainActor in
                await leaving.value
                held.end()
            }
        }
        if let app = model?.app { LocalAlerts.keepWatching(app) }
    }

    /// One stretch of background time, given back once.
    private final class Held: @unchecked Sendable {
        var task = UIBackgroundTaskIdentifier.invalid

        @MainActor func end() {
            guard task != .invalid else { return }
            UIApplication.shared.endBackgroundTask(task)
            task = .invalid
        }
    }

    /// The system keeps this with the scene session; GRDB holds the window's real state.
    func stateRestorationActivity(for scene: UIScene) -> NSUserActivity? {
        let activity = NSUserActivity(activityType: Self.activityType)
        var info: [String: Any] = ["sceneID": scene.session.persistentIdentifier]
        if let origin = model?.account?.origin { info["origin"] = origin }
        activity.userInfo = info
        return activity
    }

    /// Handoff from another of your devices into this window, or a macOS Spotlight result.
    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        #if targetEnvironment(macCatalyst)
        if handleSpotlight(userActivity) { return }
        #endif
        guard userActivity.activityType == Handoff.activityType, let handoff = Handoff(userInfo: userActivity.userInfo ?? [:]) else { return }
        model?.continueHandoff(handoff)
    }

    #if targetEnvironment(macCatalyst)
    @discardableResult
    private func handleSpotlight(_ activity: NSUserActivity) -> Bool {
        guard activity.activityType == CSSearchableItemActionType,
              let identifier = activity.userInfo?[CSSearchableItemActivityIdentifier] as? String,
              let parsed = MacSessionSummary.decodeIdentifier(identifier) else {
            return false
        }
        open(DeepLink.session(host: parsed.peerHost, uid: parsed.uid), origin: parsed.origin)
        return true
    }
    #endif

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        for context in URLContexts { handle(context.url) }
    }

    /// An `agenthub:` link (the web app's "Open in Agent House", another window's, a shortcut's)
    /// or one of your hosts' web links.
    private func handle(_ url: URL) {
        guard let link = AppLink(url: url) else { return }
        model?.follow(link)
    }

    /// Goes to a link in this window: picks the account that serves its host, then the place.
    /// `question`: the job whose question it's about, for the Inbox to open.
    func open(_ link: DeepLink, origin: String?, question: String? = nil) {
        guard let model else { return }
        model.askedAbout = question
        let app = model.app
        if let origin { model.useAccount(origin) }
        else if let host = link.host, let account = app.accounts.first(where: { $0.hostname == host || $0.hub.hosts.contains { $0.name == host } }) {
            model.useAccount(account.origin)
        }
        // Through `go`: a notification that launched the app waits for the window's own state.
        // The account's name for its host, which it keeps: the hub's is only known once its
        // state has come, and a notification that launched the app came before it, so its own
        // sessions read as "host/uid", a session on no host (ended, nothing to answer).
        switch link {
        case .session:
            if let key = link.sessionKey(localHost: model.account?.hostname) { model.go(Place(.session(key))) }
        case .review(_, let route):
            model.go(Place(.review(route)))
        case .inbox:
            model.go(Place(.inbox))
        }
    }

    /// Words that couldn't be sent from a notification, waiting in the session's composer.
    static func draft(_ text: String, into key: String) {
        guard let session = front?.model?.session(key), session.composer.text.isEmpty else { return }
        session.composer.text = text
    }

    /// The share sheet for a link, over whatever this window shows (a popover from its top
    /// edge on an iPad).
    static func share(_ url: URL, from window: UIWindow?) {
        guard var top = window?.rootViewController else { return }
        while let presented = top.presentedViewController, !presented.isBeingDismissed { top = presented }
        let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        if let popover = sheet.popoverPresentationController {
            popover.sourceView = top.view
            popover.sourceRect = CGRect(x: top.view.bounds.maxX - 60, y: top.view.safeAreaInsets.top + 8, width: 1, height: 1)
            popover.permittedArrowDirections = .up
        }
        top.present(sheet, animated: true)
    }

    /// Another window, opening at `link` (or wherever a new window starts) on `origin`'s host.
    static func newWindow(_ link: DeepLink?, origin: String?) {
        let activity = NSUserActivity(activityType: activityType)
        var info: [String: Any] = ["newWindow": true]
        if let link { info["link"] = link.url.absoluteString }
        if let origin { info["origin"] = origin }
        activity.userInfo = info
        let options = UIWindowScene.ActivationRequestOptions()
        options.preferredPresentationStyle = .standard
        UIApplication.shared.requestSceneSessionActivation(nil, userActivity: activity, options: options) { @Sendable _ in }
    }

    /// From the app delegate (a notification tap): the foreground window, else the most recent.
    static func open(_ link: DeepLink, origin: String?, question: String? = nil) {
        if let delegate = front {
            delegate.open(link, origin: origin, question: question)
        } else {
            // No window yet: ask for one; it opens the link once connected.
            let activity = NSUserActivity(activityType: activityType)
            var info: [String: Any] = ["link": link.url.absoluteString]
            if let origin { info["origin"] = origin }
            if let question { info["question"] = question }
            activity.userInfo = info
            UIApplication.shared.requestSceneSessionActivation(nil, userActivity: activity, options: nil) { @Sendable _ in }
        }
    }
}

/// Shown only when local storage can't open: what happened, and that hosts are untouched.
private final class StartupFailureController: UIViewController {
    let message: String
    init(message: String) {
        self.message = message
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        var config = UIContentUnavailableConfiguration.empty()
        config.image = UIImage(systemName: "externaldrive.badge.exclamationmark")
        config.text = "Agent House couldn’t start"
        config.secondaryText = "\(message)\n\nYour hosts and their sessions are unaffected. Try again after unlocking the device, or free some storage."
        contentUnavailableConfiguration = config
    }
}

/// Notices a hardware keyboard by its first key press, and shows the root every key event
/// (which-key needs the releases a focused terminal or text field keeps). `GCKeyboard` can report one late, or
/// not at all for a keyboard the system forwards (a Mac's, in the Simulator), and the window
/// should move keyboard focus with navigation from the first key on.
final class KeyboardSensingWindow: UIWindow {
    /// Every event carrying a hardware key, before any responder sees it; true, and none does.
    var onHardwareKey: ((UIPressesEvent) -> Bool)?
    /// A finger coming down on the screen (not a pointer's click), before anything sees it.
    var onTouch: (() -> Void)?

    override func sendEvent(_ event: UIEvent) {
        PressesDown.shared.saw(event, in: self)
        if let presses = event as? UIPressesEvent, presses.allPresses.contains(where: { $0.key != nil }) {
            if onHardwareKey?(presses) == true { return }
        } else if event.type == .touches, event.allTouches?.contains(where: { $0.phase == .began && $0.type == .direct }) == true {
            onTouch?()
        }
        super.sendEvent(event)
    }
}
