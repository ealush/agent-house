import SwiftUI
import UIKit

extension EnvironmentValues {
    /// Settings is a window of its own (the Mac's), not a sheet: it has no Close button.
    @Entry var settingsWindow = false
}

#if targetEnvironment(macCatalyst)
/// The Mac's Settings window: one for the app, opened by ⌘, (and every "Open Settings"),
/// brought to the front when it's open already, showing the host of the window that asked.
@MainActor
enum SettingsWindow {
    static let activityType = "dev.ealush.ah.native.settings"
    static let configurationName = "Settings"

    static func isSettings(_ activity: NSUserActivity?) -> Bool { activity?.activityType == activityType }

    /// Asked for and not connected yet. A second ask meanwhile (⌘, twice, a link as it opens)
    /// changes what it opens at: asked for again, the Mac opened a window of sessions too.
    private static var pending: [String: Any]?
    private static var asking = 0

    /// Opens it at `section` (or where it is), on `origin`'s host.
    static func open(section: String?, origin: String?) {
        let open = UIApplication.shared.connectedScenes.first { $0.delegate is SettingsSceneDelegate }
        if let open, let delegate = open.delegate as? SettingsSceneDelegate {
            delegate.show(section: section, origin: origin)
            UIApplication.shared.requestSceneSessionActivation(open.session, userActivity: nil, options: nil) { @Sendable _ in }
            return
        }
        let asked = info(section: section, origin: origin)
        if let waiting = pending {
            pending = waiting.merging(asked) { _, new in new }
            return
        }
        pending = asked
        asking += 1
        let ask = asking
        let activity = NSUserActivity(activityType: activityType)
        activity.userInfo = asked
        let options = UIWindowScene.ActivationRequestOptions()
        options.preferredPresentationStyle = .standard
        UIApplication.shared.requestSceneSessionActivation(nil, userActivity: activity, options: options) { @Sendable _ in
            Task { @MainActor in if asking == ask { pending = nil } }
        }
        // One that never connects doesn't hold the next ask forever.
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(5))
            if asking == ask { pending = nil }
        }
    }

    /// What the window opening now was asked to show, last ask first.
    static func connecting(_ activity: [AnyHashable: Any]?) -> [AnyHashable: Any]? {
        defer { pending = nil }
        guard let pending else { return activity }
        return (activity ?? [:]).merging(pending.reduce(into: [AnyHashable: Any]()) { $0[$1.key] = $1.value }) { _, new in new }
    }

    static func info(section: String?, origin: String?) -> [String: Any] {
        var info: [String: Any] = [:]
        if let section { info["section"] = section }
        if let origin { info["origin"] = origin }
        return info
    }
}

/// The Settings window's root: `SettingsView` with the window's theme, its toasts, and the
/// sheets it asks for (Add a Host). The menu bar's commands it doesn't answer go to the
/// window that showed sessions last, so ⌘N or ⌘K from Settings works as from that window.
@MainActor
final class SettingsWindowController: UIViewController, UIAdaptivePresentationControllerDelegate {
    let scene: SceneModel
    private let theme = ThemeModel()
    private let targets = OverlayTargets()
    private var section: String?
    /// A new one each time a section is asked for: `SettingsView` starts again there.
    private var opening = 0
    private var hosting: UIHostingController<Themed<SettingsWindowRoot>>?
    private var sheetShown: SceneModel.Sheet?
    private var appliedTheme: Theme?

    init(scene: SceneModel, section: String?) {
        self.scene = scene
        self.section = section
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func viewDidLoad() {
        super.viewDidLoad()
        let hosting = UIHostingController(rootView: root())
        addChild(hosting)
        hosting.view.frame = view.bounds
        hosting.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(hosting.view)
        hosting.didMove(toParent: self)
        self.hosting = hosting
    }

    private func root() -> Themed<SettingsWindowRoot> {
        Themed(app: scene.app, theme: theme) {
            SettingsWindowRoot(scene: scene, section: section, opening: opening, targets: targets) { [weak self] section in
                self?.view.window?.windowScene?.title = section?.title ?? "Settings"
            }
        }
    }

    /// At `section`, if one is asked for; on `origin`'s host.
    func show(section: String?, origin: String?) {
        if let origin { scene.useAccount(origin) }
        guard let section else { return }
        self.section = section
        opening += 1
        hosting?.rootView = root()
    }

    // MARK: State → UIKit

    override func updateProperties() {
        super.updateProperties()
        let appearance = scene.app.preferences.appearance
        theme.follow(scene.hub, appearance: appearance)
        let current = theme.theme(appearance)
        if current != appliedTheme, let window = view.window {
            appliedTheme = current
            window.overrideUserInterfaceStyle = current.interfaceStyle
            window.tintColor = current.uiAccent
            view.backgroundColor = current.uiBackground
        }
        syncSheet()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        setNeedsUpdateProperties()
    }

    /// A section asked for from inside (a link to one) is shown here; any other sheet (Add a
    /// Host) is presented over Settings, and goes when the scene lets it go.
    private func syncSheet() {
        if case .settings(let section) = scene.sheet {
            scene.sheet = nil
            show(section: section, origin: nil)
            return
        }
        let wanted = scene.sheet
        guard wanted != sheetShown else { return }
        let showing = presentedViewController
        sheetShown = wanted
        let present = { [weak self] in
            guard let self, let wanted, self.sheetShown == wanted, self.view.window != nil else { return }
            let controller = UIHostingController(rootView: Themed(app: self.scene.app, theme: self.theme) { SceneSheet(sheet: wanted, scene: self.scene) })
            controller.modalPresentationStyle = .formSheet
            controller.presentationController?.delegate = self
            self.present(controller, animated: true)
        }
        if let showing, !showing.isBeingDismissed {
            showing.dismiss(animated: true, completion: present)
        } else {
            present()
        }
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        sheetShown = nil
        scene.sheet = nil
    }

    // MARK: The menu bar

    override func target(forAction action: Selector, withSender sender: Any?) -> Any? {
        if action == MenuCommands.action || action == MenuCommands.chordAction || action == MenuCommands.numberedAction,
           let root = SceneDelegate.front?.root {
            return root.target(forAction: action, withSender: sender)
        }
        return super.target(forAction: action, withSender: sender)
    }
}

struct SettingsWindowRoot: View {
    let scene: SceneModel
    let section: String?
    let opening: Int
    let targets: OverlayTargets
    let named: (SettingsSection?) -> Void

    var body: some View {
        SettingsView(scene: scene, section: section.flatMap(SettingsSection.init(rawValue:)), named: named)
            .id(opening)
            .environment(\.settingsWindow, true)
            .overlay(alignment: .bottom) { ToastStack(scene: scene, targets: targets) }
    }
}
#endif
