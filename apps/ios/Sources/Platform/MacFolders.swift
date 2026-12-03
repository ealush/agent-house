#if targetEnvironment(macCatalyst)
import Foundation
import OSLog

private let log = Logger(subsystem: "dev.ealush.ah.native", category: "folders")

/// A session's folder, when its host is this Mac: shown in Finder or opened in Terminal, as
/// `open -R` and `open -a Terminal` do (Mac Catalyst has no NSWorkspace or Process; the app
/// isn't sandboxed, so `/usr/bin/open` is there to ask).
enum MacFolders {
    static func open(_ path: String, in app: AppModel.FolderApp) {
        switch app {
        case .finder: spawn(["-R", path])
        case .terminal: spawn(["-a", "Terminal", path])
        }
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
#endif
