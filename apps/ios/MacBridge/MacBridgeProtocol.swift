#if targetEnvironment(macCatalyst) || os(macOS)
import Foundation

/// Cross-bundle Objective-C contract between the Mac Catalyst app (`AgentHubNative`)
/// and its native AppKit plugin bundle (`AgentHubMacBridge.bundle`).
/// Uses Foundation property-list types only so the two targets share zero Swift module ABI.
@objc(AHMacBridgePlugin)
@MainActor
public protocol MacBridgePlugin: NSObjectProtocol {
    /// Installs the AppKit Dock menu hook and registers the action handler back into Catalyst.
    /// Actions delivered via `onAction(action, payload)`:
    /// - `"open-session"`, payload `"<origin>\u{1F}<peerHost>\u{1F}<uid>"`
    /// - `"new-session"`, payload `nil`
    /// - `"new-window"`, payload `nil`
    /// - `"open-app"`, payload `nil`
    /// - `"open-settings"`, payload `nil`
    /// - `"hide-menubar"`, payload `nil`
    @objc func install(onAction: @escaping @Sendable (String, String?) -> Void)

    /// Updates the live session snapshot shown in the Dock menu and menu-bar status item.
    @objc func updateSessions(_ items: [[String: Any]], waitingCount: Int, activeCount: Int)

    /// Shows or removes the opt-in macOS menu-bar status item.
    @objc func setMenuBarItemEnabled(_ enabled: Bool)

    /// Registers or unregisters the opt-in system-wide ⌥Space hotkey (no Accessibility permission needed).
    @objc func setGlobalHotkeyEnabled(_ enabled: Bool)
}
#endif
