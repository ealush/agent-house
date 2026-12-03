#if targetEnvironment(macCatalyst)
import Foundation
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
#endif
