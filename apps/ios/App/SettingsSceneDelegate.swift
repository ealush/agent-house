#if targetEnvironment(macCatalyst)
import UIKit

/// The Mac's Settings window (`SettingsWindow`): a scene with a `SceneModel` of its own, on the
/// host of the window that opened it. It keeps no journal (it's never restored as a window of
/// sessions); when the Mac puts windows back at launch, it comes back at its first section.
@MainActor
final class SettingsSceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var controller: SettingsWindowController?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene, let app = (UIApplication.shared.delegate as? AppDelegate)?.app else { return }
        windowScene.title = "Settings"
        windowScene.sizeRestrictions?.minimumSize = CGSize(width: 680, height: 460)
        windowScene.sizeRestrictions?.maximumSize = CGSize(width: 1200, height: 1400)
        if let titlebar = windowScene.titlebar {
            // A Mac window's own bar: its title, and the split view's column titles in it.
            titlebar.titleVisibility = .visible
            titlebar.toolbar = NSToolbar(identifier: "settings")
            titlebar.toolbarStyle = .unified
            titlebar.separatorStyle = .automatic
        }
        let info = SettingsWindow.connecting((options.userActivities.first { SettingsWindow.isSettings($0) } ?? session.stateRestorationActivity)?.userInfo)
        let model = SceneModel(sceneID: session.persistentIdentifier, app: app)
        if let origin = info?["origin"] as? String { model.useAccount(origin) }
        model.clipboard = { UIPasteboard.general.string = $0 }
        model.pasteboard = { UIPasteboard.general.string }
        model.openWindow = { link, origin in SceneDelegate.newWindow(link, origin: origin) }
        let controller = SettingsWindowController(scene: model, section: info?["section"] as? String)
        self.controller = controller
        let window = UIWindow(windowScene: windowScene)
        model.share = { [weak window] url in SceneDelegate.share(url, from: window) }
        window.rootViewController = controller
        self.window = window
        window.makeKeyAndVisible()
        if session.stateRestorationActivity == nil {
            // A Settings window's size, centered, instead of Mac Catalyst's 1024×768.
            Task { @MainActor [weak windowScene] in
                guard let windowScene else { return }
                let screen = windowScene.screen.bounds
                let size = CGSize(width: min(860, screen.width - 80), height: min(640, screen.height - 80))
                let origin = CGPoint(x: screen.midX - size.width / 2, y: screen.midY - size.height / 2 - 40)
                windowScene.requestGeometryUpdate(.Mac(systemFrame: CGRect(origin: origin, size: size))) { @Sendable _ in }
            }
        }
    }

    func show(section: String?, origin: String?) {
        controller?.show(section: section, origin: origin)
    }

    func stateRestorationActivity(for scene: UIScene) -> NSUserActivity? {
        let activity = NSUserActivity(activityType: SettingsWindow.activityType)
        activity.userInfo = SettingsWindow.info(section: nil, origin: controller?.scene.account?.origin)
        return activity
    }
}
#endif
