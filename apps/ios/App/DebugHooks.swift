#if DEBUG
import SwiftTerm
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
/// - `cmd:stand-in-voice` dictates with no microphone from then on, for pictures.
/// - `cmd:review-tab:<overview|changes|conversation|history>` opens a tab of the layer on screen; `cmd:appearance:<light|dark|system>` sets the look; `cmd:<id>` in that file runs a command instead (`cmd:go-jobs`, `cmd:new-note`, `cmd:switcher`).
/// - `cmd:close` puts away whatever sheet, palette or switcher is up.
/// - `AH_STILL=1`: no animations. A window nobody can see (a locked Mac) gets no display ticks, so a
///   transition never ends and a snapshot catches the page before it.
/// - On the Mac a snapshot has the window's title bar and toolbar too, as AppKit draws them. `cmd:toolbar`
///   lists the toolbar's items in `debug.log`, and `cmd:press:<label>` presses one.
/// - `AH_DEBUG_TOOLS=<folder>` (Mac): Setup as on a Mac with nothing on it (`LocalHostManager.emptyMac`);
///   `cmd:set-up` does what its main button does, `cmd:cancel` its Cancel, `cmd:type:<text>` types a line in its terminal.
/// - `AH_DEBUG_SETUP=remote` opens Setup on Another Host instead of This Mac (Mac).
@MainActor
enum DebugHooks {
    static func install(app: AppModel) {
        let environment = ProcessInfo.processInfo.environment
        trace("install: \(app.accounts.count) hosts, pair \(environment["AH_DEBUG_PAIR"] ?? "-")")
        // A UI test starts from nothing: not from the words the one before it was ended with.
        if ProcessInfo.processInfo.arguments.contains("-AHFreshWindow") { app.outbox.unsent.empty() }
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
        if still { UIView.setAnimationsEnabled(false) }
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

    #if targetEnvironment(macCatalyst)
    private static func setupTerminals() -> [TerminalView] {
        func terminals(in view: UIView) -> [TerminalView] { (view as? TerminalView).map { [$0] } ?? view.subviews.flatMap(terminals) }
        return UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.flatMap(terminals)
            .filter { $0.accessibilityIdentifier == "serverSetupTerminal" }
    }
    #endif

    private static var snapshotFolder: URL?
    static let still = ProcessInfo.processInfo.environment["AH_STILL"] == "1"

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
            if id == "toolbar" { return toolbar(press: nil) }
            if LocalHostManager.emptyMac != nil {
                let manager = LocalHostManager.shared
                if id == "set-up" {
                    Task { trace("set up: \(await manager.setupAndStart(installHooks: false, installTools: true)) \(manager.error ?? "-")") }
                    return
                }
                if id == "cancel" { return manager.cancelActiveCommand() }
                if id.hasPrefix("type:") {
                    // Through the view, as keys go.
                    let view = setupTerminals().first
                    view?.insertText(String(id.dropFirst(5)))
                    view?.insertText("\n")
                    return trace("typed: \(view != nil)")
                }
            }
            if id == "stand-in-voice" { DictationModel.makeCapture = { StandInVoice() }; return trace("route stand-in voice") }
            if id.hasPrefix("press:") { return toolbar(press: String(id.dropFirst(6))) }
            #endif
            let model = scenes.lazy.compactMap { ($0.delegate as? SceneDelegate)?.model }.first
            if id == "close" {
                model?.sheet = nil
                model?.palette = nil
                model?.switcher = nil
                model?.showingShortcuts = false
                trace("route close")
                return
            }
            // `cmd:open:<key>` opens what a sidebar row does; a note has no link of its own.
            if id.hasPrefix("open:") {
                model?.open(String(id.dropFirst(5)))
                return trace("route open")
            }
            // `cmd:remember:<agent>,<mode>,<model>,<effort>` (- for the default): what the next New Session starts from.
            if id.hasPrefix("remember:") {
                let parts = id.dropFirst(9).split(separator: ",").map { $0 == "-" ? nil : String($0) }
                if parts.count == 4, let agent = parts[0] {
                    model?.app.preferences.launchMemory[agent] = .init(mode: parts[1], model: parts[2], effort: parts[3])
                    trace("route remember \(agent)")
                }
                return
            }
            // `cmd:inbox-key:down|up` moves the Inbox's keyboard highlight as the arrow keys do.
            if id.hasPrefix("inbox-key:") {
                NotificationCenter.default.post(name: Notification.Name("dev.ealush.ah.debug.inboxKey"), object: String(id.dropFirst(10)))
                trace("route inbox key \(id.dropFirst(10))")
                return
            }
            // `cmd:ask-key:down|up` moves the open question's cursor as the arrow keys do.
            if id.hasPrefix("ask-key:") {
                NotificationCenter.default.post(name: Notification.Name("dev.ealush.ah.debug.askKey"), object: String(id.dropFirst(8)))
                trace("route ask key \(id.dropFirst(8))")
                return
            }
            // `cmd:search:<words>` types in the search field, `cmd:search-key:focus|down|up|return|esc` puts the keyboard there or presses a key,
            // `cmd:search-filter:<status>` ticks one of its statuses.
            if id.hasPrefix("search:"), let model {
                model.searchWords = String(id.dropFirst(7))
                return trace("route search '\(model.searchWords)': \(model.searchShown)")
            }
            if id.hasPrefix("search-filter:"), let status = SessionStatusFilter(rawValue: String(id.dropFirst(14))) {
                model?.searchModel?.statuses.insert(status)
                return trace("route search filter \(status.rawValue)")
            }
            if id.hasPrefix("search-key:"), let model {
                switch id.dropFirst(11) {
                case "focus": model.requestFocus(.search)
                case "down": model.searchModel?.move(by: 1)
                case "up": model.searchModel?.move(by: -1)
                case "return": if let key = model.searchModel?.pick { model.openPicked(key) }
                default: model.leaveSearch()
                }
                return trace("route search key: pick \(model.searchModel?.pick ?? "-"), shown \(model.searchShown), at \(model.windowTitle)")
            }
            // `cmd:group:project|status` groups the Inbox, as its menu does.
            if id.hasPrefix("group:"), let grouping = DevicePreferences.InboxGrouping(rawValue: String(id.dropFirst(6))) {
                model?.app.preferences.inboxGrouping = grouping
                trace("route group \(grouping.rawValue): \(model != nil)")
                return
            }
            // `cmd:review-about` shows the stack's details, as the rail's first row does.
            if id == "review-about" { model?.reviewAbout = true; return trace("route review about") }
            // `cmd:review-item:next` picks that item of the Review menu, if it isn't dimmed.
            if id.hasPrefix("review-item:"), let item = ReviewMenuItem(rawValue: String(id.dropFirst(12))), let model {
                trace("route review item \(item.rawValue): \(model.allows(item)); now \(ReviewMenuItem.allCases.filter(model.allows).map(\.rawValue).joined(separator: " "))")
                model.perform(item)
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
            trace("menu bar \(items.compactMap { $0.value(forKey: "title") as? String }.joined(separator: " | "))")
            for menu in items where ["Review", "File"].contains(menu.value(forKey: "title") as? String) {
                let own = menu.value(forKeyPath: "submenu.itemArray.title") as? [String] ?? []
                trace("\((menu.value(forKey: "title") as? String ?? "").lowercased()) menu \(own.map { $0.isEmpty ? "—" : $0 }.joined(separator: " | "))")
            }
        }
        #endif
        #if targetEnvironment(macCatalyst)
        // What the title bar says (it can't be captured unattended): each window's title and subtitle.
        for (index, scene) in UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).enumerated() {
            trace("window-\(index + 1) title '\(scene.title ?? "")' subtitle '\(scene.subtitle)' titlebar toolbar \(scene.titlebar?.toolbar != nil) style \(scene.titlebar?.toolbarStyle.rawValue ?? -1) titleVisibility \(scene.titlebar?.titleVisibility.rawValue ?? -1)")
        }
        #endif
        #if targetEnvironment(macCatalyst)
        // A window nobody can see gets no display ticks, so its terminal isn't drawn: what it holds, as words.
        for view in setupTerminals() {
            let screen = view.terminalStateSnapshot()
            trace("setup terminal \(screen.dimensions.cols)x\(screen.dimensions.rows) keyboard \(view.isFirstResponder): \(screen.visibleRows.map(\.text).filter { !$0.allSatisfy(\.isWhitespace) }.joined(separator: " | "))")
        }
        #endif
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let windows = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow ?? ($0 as? UIWindowScene)?.windows.first }
        for (index, window) in windows.enumerated() {
            let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
                window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
                #if targetEnvironment(macCatalyst)
                if let title = window.windowScene?.title { titlebar(titled: title)?.draw(at: .zero) }
                #endif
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

    #if targetEnvironment(macCatalyst)
    /// The app's windows that show sessions or settings, as AppKit has them.
    private static var hostWindows: [NSObject] {
        guard let application = (NSClassFromString("NSApplication") as? NSObject.Type)?.value(forKey: "sharedApplication") as? NSObject,
              let windows = application.value(forKey: "windows") as? [NSObject] else { return [] }
        return windows.filter { $0.value(forKey: "visible") as? Bool == true }
    }

    /// The title bar over a window's top edge (its buttons and toolbar), drawn by AppKit on nothing.
    private static func titlebar(titled title: String) -> UIImage? {
        guard let window = hostWindows.first(where: { $0.value(forKey: "title") as? String == title && $0.value(forKey: "toolbar") != nil }) else { return nil }
        let button = NSSelectorFromString("standardWindowButton:")
        typealias Button = @convention(c) (NSObject, Selector, UInt) -> NSObject?
        guard let bar = unsafeBitCast(window.method(for: button), to: Button.self)(window, button, 0)?.value(forKeyPath: "superview.superview") as? NSObject,
              let bounds = (bar.value(forKey: "bounds") as? NSValue)?.cgRectValue else { return nil }
        let make = NSSelectorFromString("bitmapImageRepForCachingDisplayInRect:")
        let cache = NSSelectorFromString("cacheDisplayInRect:toBitmapImageRep:")
        let png = NSSelectorFromString("representationUsingType:properties:")
        typealias Make = @convention(c) (NSObject, Selector, CGRect) -> NSObject?
        typealias Cache = @convention(c) (NSObject, Selector, CGRect, NSObject) -> Void
        typealias Png = @convention(c) (NSObject, Selector, UInt, NSDictionary) -> NSData?
        guard let rep = unsafeBitCast(bar.method(for: make), to: Make.self)(bar, make, bounds) else { return nil }
        unsafeBitCast(bar.method(for: cache), to: Cache.self)(bar, cache, bounds, rep)
        // 4: PNG.
        guard let data = unsafeBitCast(rep.method(for: png), to: Png.self)(rep, png, 4, NSDictionary()) else { return nil }
        return UIImage(data: data as Data).map { UIImage(cgImage: $0.cgImage!, scale: CGFloat($0.cgImage!.width) / bounds.width, orientation: .up) }
    }

    /// `cmd:toolbar`: what the first window's toolbar holds; `cmd:press:<label>`: that item's action.
    private static func toolbar(press label: String?) {
        guard let toolbar = UIApplication.shared.connectedScenes.lazy.compactMap({ $0.delegate is SceneDelegate ? ($0 as? UIWindowScene)?.titlebar?.toolbar : nil }).first else { return trace("toolbar: none") }
        for item in toolbar.items {
            if let label {
                guard item.label == label else { continue }
                guard item.isEnabled, let action = item.action else { return trace("press \(label): enabled \(item.isEnabled), no action") }
                trace("press \(label): \(UIApplication.shared.sendAction(action, to: item.target, from: item, for: nil))")
                return
            }
            trace("toolbar item '\(item.label)' enabled \(item.isEnabled) tip '\(item.toolTip ?? "")'")
            if let menu = (item as? NSMenuToolbarItem)?.itemMenu {
                func words(_ menu: UIMenu) -> String {
                    menu.children.map { child in
                        guard let inner = child as? UIMenu else { return child.title }
                        return inner.options.contains(.displayInline) ? words(inner) + " —" : "\(inner.title) ▸ (\(words(inner)))"
                    }.joined(separator: " | ")
                }
                trace("toolbar menu '\(item.label)': \(words(menu))")
            }
        }
        if let label { trace("press \(label): not in the toolbar") }
    }
    #endif
}

/// A dictation with no microphone, for pictures of one (`cmd:stand-in-voice`): waves, and
/// nothing heard.
@MainActor
private final class StandInVoice: DictationCapture {
    private var meter: Task<Void, Never>?

    func start(transcribing locale: Locale?, events: @escaping @MainActor (CaptureEvent) -> Void) async throws {
        meter = Task {
            var step = 0.0
            while !Task.isCancelled {
                step += 1
                events(.level(Float(0.35 + 0.3 * sin(step / 2) * cos(step / 5))))
                try? await Task.sleep(for: .milliseconds(80))
            }
        }
    }

    func finish() async throws -> CaptureResult {
        meter?.cancel()
        throw CocoaError(.featureUnsupported)
    }

    func cancel() async { meter?.cancel() }
    func transcribe(_ file: URL, locale: Locale) async throws -> String { "" }
}
#endif
