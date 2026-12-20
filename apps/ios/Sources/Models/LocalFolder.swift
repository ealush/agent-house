import Foundation

// A session's folder on this device's own disk: the Mac, when its host is the Mac itself
// (Setup ▸ This Mac), shows it in Finder or opens it in an editor or a terminal (Open In).

/// An app beside Finder that a session's folder opens in from Open In: an editor or a
/// terminal, as Codex's and T3 Code's Open menus list them. Only the ones on this Mac show.
struct FolderOpener: Hashable, Sendable, Identifiable {
    /// The app's name, as its bundle has it and `open -a` takes it ("Visual Studio Code").
    let name: String
    let title: String
    let terminal: Bool
    var id: String { name }
    var symbol: String { terminal ? "apple.terminal" : "chevron.left.forwardslash.chevron.right" }

    /// Editors first, then terminals, Terminal (on every Mac) last.
    static let known: [FolderOpener] = [
        FolderOpener(name: "Cursor", title: "Cursor", terminal: false),
        FolderOpener(name: "Visual Studio Code", title: "VS Code", terminal: false),
        FolderOpener(name: "Zed", title: "Zed", terminal: false),
        FolderOpener(name: "Ghostty", title: "Ghostty", terminal: true),
        FolderOpener(name: "iTerm", title: "iTerm", terminal: true),
        FolderOpener(name: "Terminal", title: "Terminal", terminal: true),
    ]

    /// `known`, as far as `installed` has them, `last` (the one chosen last) first.
    static func shown(installed: Set<String>, last: String?) -> [FolderOpener] {
        let apps = known.filter { installed.contains($0.name) }
        guard let last, let i = apps.firstIndex(where: { $0.name == last }) else { return apps }
        return [apps[i]] + apps.filter { $0.name != last }
    }
}

extension AppModel {
    /// Open In's apps on this device, the last one chosen first; none where folders don't open.
    var folderOpeners: [FolderOpener] {
        guard openFolder != nil, let installed = installedFolderApps?() else { return [] }
        return FolderOpener.shown(installed: installed, last: preferences.lastFolderApp)
    }
}

extension SceneModel {
    /// The focused session's folder, when it's on this device's disk.
    var localFolder: String? { focusedSession?.row.flatMap(localFolder(for:)) }

    /// `row`'s folder when it's on this device's disk: this window's host is this machine (a
    /// loopback host) and the session is the host's own, not a peer's or a joined machine's. Nil
    /// otherwise, and wherever the platform opens no folders (`AppModel.openFolder`).
    func localFolder(for row: SessionRow) -> String? {
        guard app.openFolder != nil, row.isLocal, row.dto.host == nil, let origin = account?.origin, Self.isThisDevice(origin), !row.dto.cwd.isEmpty else { return nil }
        return row.dto.cwd
    }

    /// Shows `row`'s folder in Finder or opens Terminal there, from its right-click menu: what
    /// the Session menu's commands do for the session in front.
    func open(folderOf row: SessionRow, in folderApp: AppModel.FolderApp) {
        guard let folder = localFolder(for: row) else { return }
        app.openFolder?(folder, folderApp)
    }

    /// Opens `row`'s folder (the focused session's, without one) in an app from Open In, which
    /// lists it first from then on.
    func open(folderOf row: SessionRow? = nil, in opener: FolderOpener) {
        guard let folder = row == nil ? localFolder : row.flatMap(localFolder(for:)) else { return }
        if app.preferences.lastFolderApp != opener.name { app.preferences.lastFolderApp = opener.name }
        app.openFolder?(folder, .app(opener.name))
    }

    /// A folder dropped from this device's disk (Finder), as the folder a new session on this
    /// window's host starts in: only when that host is this device, where the path means the
    /// same folder, and only a folder.
    func startingFolder(dropped url: URL) -> String? {
        guard app.openFolder != nil, let origin = account?.origin, Self.isThisDevice(origin), url.isFileURL else { return nil }
        var directory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: url.path, isDirectory: &directory), directory.boolValue else { return nil }
        return url.standardizedFileURL.path
    }

    /// A folder dropped on the sidebar: New Session, set to start there.
    func beginNewSession(dropped url: URL) {
        guard let folder = startingFolder(dropped: url) else {
            toast("Drop a folder on this Mac to start a session there")
            return
        }
        beginNewSession(NewSessionContext(cwd: folder))
    }

    /// A host reached over loopback runs on this very device.
    nonisolated static func isThisDevice(_ origin: String) -> Bool {
        (try? HostEndpoint(origin, allowLoopback: true))?.isLoopback == true
    }
}
