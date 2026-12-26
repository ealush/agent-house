#if targetEnvironment(macCatalyst)
import Foundation
import OSLog
import UIKit

private let log = Logger(subsystem: "dev.ealush.ah.native", category: "macbridge")

/// Loads the embedded native macOS AppKit plugin (`AgentHubMacBridge.bundle`) and keeps it in
/// sync with `AppModel`'s live sessions across all signed-in accounts.
@MainActor
final class MacBridgeClient {
    static let shared = MacBridgeClient()

    private var plugin: (any MacBridgePlugin)?
    private weak var app: AppModel?
    private var lastSnapshot: MacStatusSnapshot?
    private var lastMenuBarEnabled: Bool?
    private var lastGlobalHotkeyEnabled: Bool?

    private init() {}

    /// Loads the plugin bundle once and begins observing live session state.
    func install(app: AppModel) {
        self.app = app
        if plugin == nil {
            plugin = loadPlugin()
            plugin?.install { action, payload in
                Task { @MainActor in
                    MacBridgeClient.shared.handle(action: action, payload: payload)
                }
            }
        }
        observeSessions()
    }

    private func loadPlugin() -> (any MacBridgePlugin)? {
        guard let url = Bundle.main.builtInPlugInsURL?.appendingPathComponent("AgentHubMacBridge.bundle") else {
            log.error("builtInPlugInsURL unavailable; MacBridge not loaded")
            return nil
        }
        guard let bundle = Bundle(url: url) else {
            log.error("AgentHubMacBridge.bundle missing at \(url.path, privacy: .public)")
            return nil
        }
        do {
            try bundle.loadAndReturnError()
        } catch {
            log.error("AgentHubMacBridge.bundle failed to load: \(error.localizedDescription, privacy: .public)")
            return nil
        }
        guard let principalType = bundle.principalClass as? NSObject.Type else {
            log.error("AgentHubMacBridge.bundle principalClass missing")
            return nil
        }
        let instance = principalType.init()
        guard let bridged = instance as? any MacBridgePlugin else {
            log.error("AgentHubMacBridge principal does not conform to AHMacBridgePlugin")
            return nil
        }
        log.info("Loaded AgentHubMacBridge.bundle")
        return bridged
    }

    private func observeSessions() {
        guard let app else { return }
        withObservationTracking {
            let menuBarEnabled = app.preferences.macMenuBarItem
            if menuBarEnabled != lastMenuBarEnabled {
                lastMenuBarEnabled = menuBarEnabled
                plugin?.setMenuBarItemEnabled(menuBarEnabled)
            }
            let hotkeyEnabled = app.preferences.macGlobalHotkey
            if hotkeyEnabled != lastGlobalHotkeyEnabled {
                lastGlobalHotkeyEnabled = hotkeyEnabled
                plugin?.setGlobalHotkeyEnabled(hotkeyEnabled)
            }
            let snapshot = buildSnapshot(from: app)
            if snapshot != lastSnapshot {
                lastSnapshot = snapshot
                plugin?.updateSessions(
                    snapshot.bridgePayload(),
                    waitingCount: snapshot.totalWaiting,
                    activeCount: snapshot.totalActive
                )
            }
        } onChange: { [weak self] in
            Task { @MainActor in self?.observeSessions() }
        }
    }

    private func buildSnapshot(from app: AppModel) -> MacStatusSnapshot {
        var summaries: [MacSessionSummary] = []
        let multiAccount = app.accounts.count > 1
        for account in app.accounts where account.status == .signedIn {
            let hub = account.hub
            for row in hub.rows {
                var parts: [String] = []
                if let space = row.spaceName, !space.isEmpty {
                    parts.append(space)
                } else if !row.dto.project.isEmpty {
                    parts.append(row.dto.project)
                }
                if multiAccount {
                    parts.append(account.hostname)
                } else if !row.isLocal {
                    parts.append(row.host)
                }
                summaries.append(MacSessionSummary(
                    origin: account.origin,
                    peerHost: row.isLocal ? nil : row.host,
                    uid: row.uid,
                    title: row.title,
                    subtitle: parts.joined(separator: " · "),
                    waiting: row.dto.status == .waiting,
                    working: row.dto.status == .busy,
                    lastActive: row.lastActive
                ))
            }
        }
        return MacStatusSnapshot.build(from: summaries)
    }

    private func handle(action: String, payload: String?) {
        switch action {
        case "open-session":
            guard let payload, let parsed = MacSessionSummary.decodeIdentifier(payload) else { return }
            let link = DeepLink.session(host: parsed.peerHost, uid: parsed.uid)
            bringFrontWindowAndRun {
                SceneDelegate.open(link, origin: parsed.origin)
            }
        case "new-session", "global-new-session":
            bringFrontWindowAndRun {
                if let front = SceneDelegate.front, let model = front.model {
                    model.perform("new-session")
                } else {
                    SceneDelegate.newWindow(nil, origin: self.app?.accounts.first?.origin)
                }
            }
        case "new-window":
            SceneDelegate.newWindow(nil, origin: SceneDelegate.front?.model?.account?.origin ?? app?.accounts.first?.origin)
        case "open-app":
            bringFrontWindowAndRun {
                if SceneDelegate.front == nil {
                    SceneDelegate.newWindow(nil, origin: self.app?.accounts.first?.origin)
                }
            }
        case "open-settings":
            SettingsWindow.open(section: nil, origin: SceneDelegate.front?.model?.account?.origin ?? app?.accounts.first?.origin)
        case "hide-menubar":
            app?.preferences.macMenuBarItem = false
        default:
            break
        }
    }

    private func bringFrontWindowAndRun(_ body: @escaping @MainActor () -> Void) {
        if let front = SceneDelegate.front, let session = front.window?.windowScene?.session {
            UIApplication.shared.requestSceneSessionActivation(session, userActivity: nil, options: nil) { @Sendable _ in }
        }
        body()
    }
}
#endif
