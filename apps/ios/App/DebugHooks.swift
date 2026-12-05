#if DEBUG
import UIKit

/// Debug builds only: ways to run the app unattended where UI tests can't drive it (a Mac
/// build signed to run locally can't load a test bundle).
///
/// - `AH_DEBUG_PAIR="<origin>|<setup code>"` pairs with that host at launch when there's
///   no host yet (a demo host from `scripts/demo/host.mjs`).
/// - `AH_SNAPSHOT_DIR=<folder>`: each `notifyutil -p dev.ealush.ah.native.snapshot` writes
///   every window, as the app draws it, to `<folder>/window-N.png`, and its topmost sheet to
///   `window-N-sheet.png` (no screen recording permission involved). On the Mac it also writes
///   the app menu's items to `debug.log` ("About Agent House", "Quit Agent House").
/// - `AH_DEBUG_OPEN=<agenthub: link>` follows that link in the window a few seconds after
///   launch (once a pairing has had time to land), without asking LaunchServices: another
///   copy of the app (an installed one) would get the link.
/// - `notifyutil -p dev.ealush.ah.native.route` (with `AH_SNAPSHOT_DIR` set) follows the
///   `agenthub:` link written in `<folder>/route`, in the first window, at any time.
/// - `cmd:review-tab:<overview|changes|conversation|history>` opens a tab of the layer on screen; `cmd:appearance:<light|dark|system>` sets the look; `cmd:<id>` in that file runs a command instead (`cmd:go-jobs`, `cmd:new-note`, `cmd:switcher`).
/// - `AH_DEBUG_SETUP=remote` opens Setup on Another Host instead of This Mac (Mac).
@MainActor
enum DebugHooks {
    static func install(app: AppModel) {
        let environment = ProcessInfo.processInfo.environment
        trace("install: \(app.accounts.count) hosts, pair \(environment["AH_DEBUG_PAIR"] ?? "-")")
        if let pair = environment["AH_DEBUG_PAIR"], app.accounts.isEmpty {
            let parts = pair.split(whereSeparator: { $0 == "|" || $0 == " " }).map(String.init)
            if parts.count == 2 {
                Task {
                    trace("enrolling at \(parts[0])")
                    do {
                        _ = try await app.enroll(address: parts[0], code: parts[1], label: "Mac (debug)")
                        trace("paired")
                    } catch {
                        trace("pairing failed: \(APIError.wrap(error).message)")
                    }
                }
            }
        }
        if let link = environment["AH_DEBUG_OPEN"].flatMap(URL.init(string:)).flatMap(AppLink.init(url:)) {
            Task {
                try? await Task.sleep(for: .seconds(4))
                let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
                let model = scenes.lazy.compactMap { ($0.delegate as? SceneDelegate)?.model }.first
                trace("opening \(environment["AH_DEBUG_OPEN"] ?? "-"): \(model?.follow(link) ?? false)")
            }
        }
        if let folder = environment["AH_SNAPSHOT_DIR"] {
            snapshotFolder = URL(fileURLWithPath: folder)
            let center = CFNotificationCenterGetDarwinNotifyCenter()
            CFNotificationCenterAddObserver(center, nil, { _, _, _, _, _ in
                Task { @MainActor in DebugHooks.snapshot() }
            }, "dev.ealush.ah.native.snapshot" as CFString, nil, .deliverImmediately)
            CFNotificationCenterAddObserver(center, nil, { _, _, _, _, _ in
                Task { @MainActor in DebugHooks.route() }
            }, "dev.ealush.ah.native.route" as CFString, nil, .deliverImmediately)
        }
    }

    private static var snapshotFolder: URL?

    /// Notes for whoever runs it unattended, beside the snapshots (`debug.log`).
    static func trace(_ line: String) {
        guard let folder = ProcessInfo.processInfo.environment["AH_SNAPSHOT_DIR"] else { return }
        let url = URL(fileURLWithPath: folder).appendingPathComponent("debug.log")
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let text = "\(Date()) \(line)\n"
        if let handle = try? FileHandle(forWritingTo: url) {
            handle.seekToEndOfFile()
            handle.write(Data(text.utf8))
            try? handle.close()
        } else {
            try? Data(text.utf8).write(to: url)
        }
    }

    static func route() {
        if let folder = snapshotFolder,
           let raw = try? String(contentsOf: folder.appendingPathComponent("route"), encoding: .utf8),
           raw.hasPrefix("cmd:") {
            // `cmd:<command id>` runs a command (go-jobs, new-note, switcher…) as its menu item does.
            let id = raw.dropFirst(4).trimmingCharacters(in: .whitespacesAndNewlines)
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            #if targetEnvironment(macCatalyst)
            // `cmd:resize:<w>x<h>` sizes the first window (its minimum still applies): the 860 pt case.
            if id.hasPrefix("resize:") {
                let parts = id.dropFirst(7).split(separator: "x").compactMap { Double($0) }
                if parts.count == 2, let scene = scenes.first {
                    scene.requestGeometryUpdate(.Mac(systemFrame: CGRect(x: 60, y: 60, width: parts[0], height: parts[1]))) { trace("resize failed: \($0)") }
                    trace("route resize \(parts[0])x\(parts[1])")
                }
                return
            }
            #endif
            let model = scenes.lazy.compactMap { ($0.delegate as? SceneDelegate)?.model }.first
            // `cmd:inbox-key:down|up` moves the Inbox's keyboard highlight as the arrow keys do.
            if id.hasPrefix("inbox-key:") {
                NotificationCenter.default.post(name: Notification.Name("dev.ealush.ah.debug.inboxKey"), object: String(id.dropFirst(10)))
                trace("route inbox key \(id.dropFirst(10))")
                return
            }
            // `cmd:review-tab:changes` opens that tab of the layer on screen (after a review/<stack>/<pr> route).
            if id.hasPrefix("review-tab:") {
                NotificationCenter.default.post(name: Notification.Name("dev.ealush.ah.debug.reviewTab"), object: String(id.dropFirst(11)))
                trace("route review tab \(id.dropFirst(11))")
                return
            }
            // `cmd:appearance:light` (or dark, system, omarchy, palette:<id>) sets the device's look: the light-mode pass.
            if id.hasPrefix("appearance:"), let look = DevicePreferences.Appearance(key: String(id.dropFirst(11))) {
                model?.app.preferences.appearance = look
                trace("route appearance \(look.key): \(model != nil)")
                return
            }
            model?.perform(CommandID(rawValue: id))
            trace("route cmd:\(id): \(model != nil)")
            return
        }
        guard let folder = snapshotFolder,
              let text = try? String(contentsOf: folder.appendingPathComponent("route"), encoding: .utf8),
              let link = URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap(AppLink.init(url:)) else {
            trace("route: no link in \(snapshotFolder?.path ?? "-")/route")
            return
        }
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let model = scenes.lazy.compactMap { ($0.delegate as? SceneDelegate)?.model }.first
        trace("route \(text.trimmingCharacters(in: .whitespacesAndNewlines)): \(model?.follow(link) ?? false)")
    }

    static func snapshot() {
        guard let folder = snapshotFolder else { return }
        #if targetEnvironment(macCatalyst)
        // The menu bar's app menu, as words: the menu bar itself can't be captured unattended.
        if let application = (NSClassFromString("NSApplication") as? NSObject.Type)?.value(forKey: "sharedApplication") as? NSObject,
           let items = application.value(forKeyPath: "mainMenu.itemArray") as? [NSObject], let appMenu = items.first {
            let titles = (appMenu.value(forKeyPath: "submenu.itemArray.title") as? [String] ?? []).filter { !$0.isEmpty }
            trace("app menu \(appMenu.value(forKey: "title") ?? "-"): \(titles.joined(separator: " | "))")
        }
        #endif
        #if targetEnvironment(macCatalyst)
        // What the title bar says (it can't be captured unattended): each window's title and subtitle.
        for (index, scene) in UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).enumerated() {
            trace("window-\(index + 1) title '\(scene.title ?? "")' subtitle '\(scene.subtitle)' titlebar toolbar \(scene.titlebar?.toolbar != nil) style \(scene.titlebar?.toolbarStyle.rawValue ?? -1) titleVisibility \(scene.titlebar?.titleVisibility.rawValue ?? -1)")
        }
        #endif
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let windows = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow ?? ($0 as? UIWindowScene)?.windows.first }
        for (index, window) in windows.enumerated() {
            let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
                window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
            }
            try? image.pngData()?.write(to: folder.appendingPathComponent("window-\(index + 1).png"))
            // A sheet (Settings, Add a Host) is its own window on a Mac: the topmost one too.
            var top = window.rootViewController
            while let next = top?.presentedViewController { top = next }
            if let sheet = top?.view, top !== window.rootViewController, sheet.bounds.width > 0 {
                let image = UIGraphicsImageRenderer(bounds: sheet.bounds).image { _ in
                    sheet.drawHierarchy(in: sheet.bounds, afterScreenUpdates: true)
                }
                try? image.pngData()?.write(to: folder.appendingPathComponent("window-\(index + 1)-sheet.png"))
            }
        }
    }
}
#endif
