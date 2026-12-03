#if targetEnvironment(macCatalyst)
import AppKit
import UIKit

/// Native macOS unified titlebar toolbar for each workspace window: integrates traffic lights
/// with the sidebar column via `primarySidebarTrackingSeparatorItemIdentifier`, adds the native
/// sidebar toggle, and puts Search, New Session, Split, and Side Panel actions cleanly into the
/// window bar. Detached while unsigned-in so Setup and Sign-In stay uncluttered.
@MainActor
final class MacWindowToolbar: NSObject, NSToolbarDelegate {
    private static let toolbarID = NSToolbar.Identifier("dev.ealush.ah.native.window.toolbar")
    private static let sidebarToggleID = NSToolbarItem.Identifier("dev.ealush.ah.native.toolbar.sidebar")
    private static let switcherID = NSToolbarItem.Identifier("dev.ealush.ah.native.toolbar.switcher")
    private static let newSessionID = NSToolbarItem.Identifier("dev.ealush.ah.native.toolbar.newSession")
    private static let splitID = NSToolbarItem.Identifier("dev.ealush.ah.native.toolbar.split")
    private static let panelID = NSToolbarItem.Identifier("dev.ealush.ah.native.toolbar.panel")

    private weak var scene: SceneModel?
    private weak var windowScene: UIWindowScene?
    let toolbar: NSToolbar

    private var splitItem: NSToolbarItem?
    private var panelItem: NSToolbarItem?

    init(windowScene: UIWindowScene, scene: SceneModel) {
        self.windowScene = windowScene
        self.scene = scene
        self.toolbar = NSToolbar(identifier: Self.toolbarID)
        super.init()
        toolbar.delegate = self
        toolbar.displayMode = .iconOnly
        toolbar.allowsUserCustomization = false
        toolbar.autosavesConfiguration = false
        if let titlebar = windowScene.titlebar {
            // Keep the title hidden in the bar (the panes draw their own rich headers, while
            // windowScene.title still names the window in Mission Control and the Window menu).
            titlebar.titleVisibility = .hidden
            titlebar.toolbarStyle = .unifiedCompact
            titlebar.separatorStyle = .none
        }
        observeState()
    }

    /// Attaches the toolbar while signed in and keeps session-only buttons in sync.
    private func observeState() {
        guard let scene else { return }
        withObservationTracking {
            let signedIn = scene.account?.status == .signedIn
            if let titlebar = windowScene?.titlebar {
                let wanted: NSToolbar? = signedIn ? toolbar : nil
                if titlebar.toolbar !== wanted { titlebar.toolbar = wanted }
            }
            splitItem?.isEnabled = signedIn && scene.isAvailable("split-right")
            panelItem?.isEnabled = signedIn && scene.isAvailable("toggle-panel")
        } onChange: { [weak self] in
            Task { @MainActor in self?.observeState() }
        }
    }

    // MARK: NSToolbarDelegate

    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        [
            Self.sidebarToggleID,
            .primarySidebarTrackingSeparatorItemIdentifier,
            .flexibleSpace,
            Self.switcherID,
            Self.newSessionID,
            Self.splitID,
            Self.panelID,
        ]
    }

    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        toolbarDefaultItemIdentifiers(toolbar)
    }

    func toolbar(
        _ toolbar: NSToolbar,
        itemForItemIdentifier itemIdentifier: NSToolbarItem.Identifier,
        willBeInsertedIntoToolbar flag: Bool
    ) -> NSToolbarItem? {
        switch itemIdentifier {
        case Self.sidebarToggleID:
            return makeItem(
                id: itemIdentifier,
                label: "Sidebar",
                tooltip: "Toggle Sidebar (⌃⌘S)",
                symbol: "sidebar.left",
                action: #selector(toggleSidebar),
                navigational: true
            )
        case Self.switcherID:
            return makeItem(
                id: itemIdentifier,
                label: "Search",
                tooltip: "Search or Jump (⌘K)",
                symbol: "magnifyingglass",
                action: #selector(openSwitcher)
            )
        case Self.newSessionID:
            return makeItem(
                id: itemIdentifier,
                label: "New Session",
                tooltip: "New Session (⌘N)",
                symbol: "plus",
                action: #selector(newSession)
            )
        case Self.splitID:
            let item = makeItem(
                id: itemIdentifier,
                label: "Split",
                tooltip: "Split Right (⌘D)",
                symbol: "rectangle.split.2x1",
                action: #selector(splitRight)
            )
            splitItem = item
            item.isEnabled = scene?.isAvailable("split-right") == true
            return item
        case Self.panelID:
            let item = makeItem(
                id: itemIdentifier,
                label: "Side Panel",
                tooltip: "Toggle Side Panel (⌥⌘I)",
                symbol: "sidebar.right",
                action: #selector(togglePanel)
            )
            panelItem = item
            item.isEnabled = scene?.isAvailable("toggle-panel") == true
            return item
        default:
            return nil
        }
    }

    private func makeItem(
        id: NSToolbarItem.Identifier,
        label: String,
        tooltip: String,
        symbol: String,
        action: Selector,
        navigational: Bool = false
    ) -> NSToolbarItem {
        let item = NSToolbarItem(itemIdentifier: id)
        item.label = label
        item.toolTip = tooltip
        item.image = UIImage(systemName: symbol)
        item.target = self
        item.action = action
        item.isNavigational = navigational
        return item
    }

    // MARK: Actions

    @objc private func toggleSidebar() {
        scene?.perform("toggle-sidebar")
    }

    @objc private func openSwitcher() {
        scene?.perform("switcher")
    }

    @objc private func newSession() {
        scene?.perform("new-session")
    }

    @objc private func splitRight() {
        scene?.perform("split-right")
    }

    @objc private func togglePanel() {
        scene?.perform("toggle-panel")
    }
}
#endif
