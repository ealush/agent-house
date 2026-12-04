#if targetEnvironment(macCatalyst)
import Foundation
import UIKit
import OSLog

private let log = Logger(subsystem: "dev.ealush.ah.native", category: "folders")

/// A session's folder, when its host is this Mac: shown in Finder or opened in an editor or a
/// terminal, as `open -R` and `open -a <app>` do (Mac Catalyst has no NSWorkspace or Process;
/// the app isn't sandboxed, so `/usr/bin/open` is there to ask).
enum MacFolders {
    static func open(_ path: String, in app: AppModel.FolderApp) {
        switch app {
        case .finder: spawn(["-R", path])
        case .app(let name): spawn(["-a", name, path])
        }
    }

    /// Which of Open In's apps (`FolderOpener.known`) are installed where apps go: the
    /// Applications folders, and the system's own for Terminal.
    static func installed() -> Set<String> {
        let folders = ["/Applications", NSHomeDirectory() + "/Applications", "/System/Applications/Utilities"]
        return Set(FolderOpener.known.map(\.name).filter { name in
            folders.contains { FileManager.default.fileExists(atPath: "\($0)/\(name).app") }
        })
    }

    private static func spawn(_ arguments: [String]) {
        let argv = (["/usr/bin/open"] + arguments).map { strdup($0) } + [nil]
        defer { for p in argv { free(p) } }
        var pid: pid_t = 0
        let spawned = posix_spawn(&pid, "/usr/bin/open", nil, nil, argv, environ)
        guard spawned == 0 else {
            log.error("open \(arguments, privacy: .private) didn't start (errno \(spawned, privacy: .public))")
            return
        }
        // Reaped off the main thread: `open` hands the folder over and exits at once.
        DispatchQueue.global(qos: .utility).async {
            var status: Int32 = 0
            waitpid(pid, &status, 0)
            log.info("open \(arguments.first ?? "", privacy: .public) exited \(status, privacy: .public)")
        }
    }
}

/// The modifier keys held right now, as AppKit's `NSEvent.modifierFlags` has them (Mac Catalyst
/// has no event to ask for a list row's click).
@MainActor
enum MacModifiers {
    static var held: AppModel.ClickModifiers {
        let flags = (NSClassFromString("NSEvent") as? NSObject.Type)?.value(forKey: "modifierFlags") as? UInt ?? 0
        var held: AppModel.ClickModifiers = []
        if flags & (1 << 20) != 0 { held.insert(.command) }
        if flags & (1 << 19) != 0 { held.insert(.option) }
        return held
    }
}

/// AppKit's windows, reached by name (Mac Catalyst has no NSWindow of its own).
@MainActor
enum MacWindows {
    /// The NSWindow showing `window`, closed as its close button does.
    static func close(_ window: UIWindow?) {
        guard let window, let ns = nsWindow(for: window) else { return }
        ns.perform(NSSelectorFromString("performClose:"), with: nil)
    }

    static func closeKeyWindow() {
        let key = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).first(where: \.isKeyWindow)
        close(key)
    }

    private static func nsWindow(for window: UIWindow) -> NSObject? {
        guard let application = (NSClassFromString("NSApplication") as? NSObject.Type)?.value(forKey: "sharedApplication") as? NSObject,
              let windows = application.value(forKey: "windows") as? [NSObject] else { return nil }
        // Each NSWindow lists the UIKit windows it hosts (`uiWindows`); the key window otherwise.
        return windows.first { (($0.value(forKey: "uiWindows") as? [UIWindow]) ?? []).contains(window) }
            ?? windows.first { ($0.value(forKey: "isKeyWindow") as? Bool) == true }
    }
}
#endif
