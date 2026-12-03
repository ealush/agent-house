import Foundation

// A session's folder on this device's own disk: the Mac, when its host is the Mac itself
// (Setup ▸ This Mac), shows it in Finder or opens Terminal there.

extension SceneModel {
    /// The focused session's folder, when it's on this device's disk.
    var localFolder: String? { focusedSession?.row.flatMap(localFolder(for:)) }

    /// `row`'s folder when it's on this device's disk: this window's host is this machine (a
    /// loopback host) and the session is the host's own, not a peer's. Nil otherwise, and
    /// wherever the platform opens no folders (`AppModel.openFolder`).
    func localFolder(for row: SessionRow) -> String? {
        guard app.openFolder != nil, row.isLocal, let origin = account?.origin, Self.isThisDevice(origin), !row.dto.cwd.isEmpty else { return nil }
        return row.dto.cwd
    }

    /// Shows `row`'s folder in Finder or opens Terminal there, from its right-click menu: what
    /// the Session menu's commands do for the session in front.
    func open(folderOf row: SessionRow, in folderApp: AppModel.FolderApp) {
        guard let folder = localFolder(for: row) else { return }
        app.openFolder?(folder, folderApp)
    }

    /// A host reached over loopback runs on this very device.
    nonisolated static func isThisDevice(_ origin: String) -> Bool {
        (try? HostEndpoint(origin, allowLoopback: true))?.isLoopback == true
    }
}
