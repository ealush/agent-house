import AppKit
import Foundation
import ObjectiveC.runtime

/// Native AppKit principal class loaded from `AgentHubMacBridge.bundle` by the Mac Catalyst host.
/// Provides AppKit-only desktop integrations unavailable in the Mac Catalyst SDK (starting with
/// the right-click Dock menu via `NSApplicationDelegate.applicationDockMenu(_:)`).
@objc(AHMacBridgePrincipal)
@MainActor
public final class MacBridgePrincipal: NSObject, MacBridgePlugin {
    private struct SessionEntry {
        let id: String
        let title: String
        let subtitle: String
        let waiting: Bool
        let working: Bool
    }

    nonisolated(unsafe) private static var activeInstance: MacBridgePrincipal?

    private var onAction: (@Sendable (String, String?) -> Void)?
    private var entries: [SessionEntry] = []
    private var waitingCount = 0
    private var activeCount = 0
    private var dockHookInstalled = false

    public override init() {
        super.init()
        Self.activeInstance = self
    }

    public func install(onAction: @escaping @Sendable (String, String?) -> Void) {
        self.onAction = onAction
        installDockMenuHookIfPossible()
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(appDidFinishLaunching),
            name: NSApplication.didFinishLaunchingNotification,
            object: nil
        )
    }

    public func updateSessions(_ items: [[String: Any]], waitingCount: Int, activeCount: Int) {
        self.waitingCount = waitingCount
        self.activeCount = activeCount
        self.entries = items.compactMap { dict in
            guard let id = dict["id"] as? String,
                  let title = dict["title"] as? String else { return nil }
            return SessionEntry(
                id: id,
                title: title,
                subtitle: dict["subtitle"] as? String ?? "",
                waiting: dict["waiting"] as? Bool ?? false,
                working: dict["working"] as? Bool ?? false
            )
        }
    }

    @objc private func appDidFinishLaunching() {
        installDockMenuHookIfPossible()
    }

    /// Attaches `applicationDockMenu:` to `NSApp.delegate`'s class (`UINSApplicationDelegate` in
    /// Mac Catalyst) so right-clicking the Dock icon returns our live session menu.
    private func installDockMenuHookIfPossible() {
        guard !dockHookInstalled, let delegate = NSApp?.delegate, let cls: AnyClass = object_getClass(delegate) else {
            return
        }
        let selector = #selector(NSApplicationDelegate.applicationDockMenu(_:))
        let block: @convention(block) (AnyObject, NSApplication) -> NSMenu? = { _, _ in
            nonisolated(unsafe) var result: NSMenu?
            MainActor.assumeIsolated {
                result = MacBridgePrincipal.activeInstance?.buildDockMenu()
            }
            return result
        }
        let imp = imp_implementationWithBlock(block)
        let types = "@@:@"
        if !class_addMethod(cls, selector, imp, types) {
            if let method = class_getInstanceMethod(cls, selector) {
                method_setImplementation(method, imp)
            }
        }
        dockHookInstalled = true
    }

    private func buildDockMenu() -> NSMenu {
        let menu = NSMenu(title: "Agent House")
        menu.autoenablesItems = false

        let waiting = entries.filter(\.waiting)
        let active = entries.filter { !$0.waiting }

        if !waiting.isEmpty {
            let header = NSMenuItem(title: "Needs You (\(waitingCount))", action: nil, keyEquivalent: "")
            header.isEnabled = false
            menu.addItem(header)
            for entry in waiting {
                menu.addItem(sessionMenuItem(entry))
            }
            menu.addItem(.separator())
        }

        if !active.isEmpty {
            let header = NSMenuItem(title: "Sessions", action: nil, keyEquivalent: "")
            header.isEnabled = false
            menu.addItem(header)
            for entry in active {
                menu.addItem(sessionMenuItem(entry))
            }
            menu.addItem(.separator())
        }

        let newSession = NSMenuItem(title: "New Session", action: #selector(triggerNewSession), keyEquivalent: "")
        newSession.target = self
        menu.addItem(newSession)

        let newWindow = NSMenuItem(title: "New Window", action: #selector(triggerNewWindow), keyEquivalent: "")
        newWindow.target = self
        menu.addItem(newWindow)

        return menu
    }

    private func sessionMenuItem(_ entry: SessionEntry) -> NSMenuItem {
        let label = entry.subtitle.isEmpty ? entry.title : "\(entry.title) — \(entry.subtitle)"
        let item = NSMenuItem(title: label, action: #selector(triggerOpenSession(_:)), keyEquivalent: "")
        item.target = self
        item.representedObject = entry.id
        if entry.waiting {
            item.image = NSImage(systemSymbolName: "exclamationmark.circle.fill", accessibilityDescription: "Needs you")
        } else if entry.working {
            item.image = NSImage(systemSymbolName: "circle.fill", accessibilityDescription: "Working")
        }
        return item
    }

    @objc private func triggerOpenSession(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? String else { return }
        NSApp?.activate(ignoringOtherApps: true)
        onAction?("open-session", id)
    }

    @objc private func triggerNewSession() {
        NSApp?.activate(ignoringOtherApps: true)
        onAction?("new-session", nil)
    }

    @objc private func triggerNewWindow() {
        NSApp?.activate(ignoringOtherApps: true)
        onAction?("new-window", nil)
    }
}
