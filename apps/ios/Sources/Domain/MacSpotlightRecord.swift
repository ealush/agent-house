import Foundation

/// Privacy-scoped Spotlight index record for a live session on macOS: contains ONLY the
/// session title and its folder/space name (never transcript messages, prompts, or code).
struct MacSpotlightRecord: Equatable, Sendable {
    let identifier: String
    let title: String
    let folder: String
    let keywords: [String]

    static func make(
        origin: String,
        peerHost: String?,
        uid: String,
        title: String,
        space: String?,
        project: String,
        cwd: String?
    ) -> MacSpotlightRecord {
        let id = MacSessionSummary.encodeIdentifier(origin: origin, peerHost: peerHost, uid: uid)
        let cleanTitle = MacStatusSnapshot.sanitize(title, fallback: "Session", maxLength: 120)
        let folder = displayFolder(space: space, project: project, cwd: cwd)
        var words: [String] = []
        if !folder.isEmpty { words.append(folder) }
        if let space, !space.isEmpty, space != folder { words.append(space) }
        if !project.isEmpty, project != folder, !words.contains(project) { words.append(project) }
        return MacSpotlightRecord(
            identifier: id,
            title: cleanTitle,
            folder: folder,
            keywords: words
        )
    }

    static func displayFolder(space: String?, project: String, cwd: String?) -> String {
        if let space, !space.isEmpty {
            return MacStatusSnapshot.sanitize(space, fallback: "", maxLength: 80)
        }
        if !project.isEmpty {
            return MacStatusSnapshot.sanitize(project, fallback: "", maxLength: 80)
        }
        if let cwd, !cwd.isEmpty {
            let trimmed = cwd.hasSuffix("/") && cwd.count > 1 ? String(cwd.dropLast()) : cwd
            let last = (trimmed as NSString).lastPathComponent
            return MacStatusSnapshot.sanitize(last, fallback: "", maxLength: 80)
        }
        return ""
    }
}

/// Incremental diff between two Spotlight index snapshots so unchanged sessions aren't re-indexed
/// and removed/deleted sessions are deleted from Core Spotlight immediately.
struct MacSpotlightDiff: Equatable, Sendable {
    let upsert: [MacSpotlightRecord]
    let remove: [String]

    var isEmpty: Bool { upsert.isEmpty && remove.isEmpty }

    static func between(
        previous: [String: MacSpotlightRecord],
        next: [String: MacSpotlightRecord]
    ) -> MacSpotlightDiff {
        var upsert: [MacSpotlightRecord] = []
        for (id, record) in next {
            if previous[id] != record {
                upsert.append(record)
            }
        }
        upsert.sort { $0.identifier < $1.identifier }

        let remove = previous.keys
            .filter { next[$0] == nil }
            .sorted()

        return MacSpotlightDiff(upsert: upsert, remove: remove)
    }
}
