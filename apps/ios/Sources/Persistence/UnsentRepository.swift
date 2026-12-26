import Foundation
import GRDB

/// Words written on this device that their host doesn't have: a box's, a message on its way or one that couldn't go,
/// and words set aside when the box took newer ones. Kept until the host has them or you let them go.
struct UnsentWords: Codable, Equatable, Sendable, Identifiable {
    enum Kind: String, Codable, Sendable {
        /// What's in a box now.
        case box
        /// Sent from here, the host's answer not here yet.
        case sending
        /// It couldn't go, and says so over the box until it does or is dismissed.
        case failed
        /// Another draft of the same session, written here or on another device: over the box, to take up or let go.
        case aside
        /// New session's sheet (a pane's, a project's), which has a field of its own.
        case sheet
    }

    /// Something attached: the host's path once it's up, until then the name of this device's copy.
    struct File: Codable, Equatable, Sendable {
        var name: String
        var image: Bool
        var path: String?
        var token: String?
        var copy: String?
    }

    /// A message's is the id it's sent under: asked again with it, the host answers and never types it twice (`sendId`).
    var id: String
    var origin: String
    var key: String
    var kind: Kind
    var words = ""
    var snippets: [DraftPart] = []
    var files: [File] = []
    /// The message as it goes, or went (`ComposerModel.message` with its files' paths).
    var text = ""
    /// The queued message it goes back before (`ComposerModel.requeueBefore`).
    var before: String?
    /// A box: the draft its host had when they last agreed, and one that set out since with no answer. Found there,
    /// either is this box's own, older.
    var synced: String?
    var tried: String?
    /// A message: the host was asked to take it, so it may have.
    var asked = false
    /// A message: the host said it has it, and it hasn't been seen in its queue or conversation yet (a host that ends
    /// just after may not have written it down).
    var answered = false
    /// A message: the last there was in its conversation when it first set out (`FeedEntry.seq`), where that was known.
    /// The order is the host's own, whatever the clocks say: nothing up to there is this one.
    var after: Int?
    /// A message: the same words went to its session just before it, or waited in its queue.
    var twin: Bool?
    /// A message: why it didn't go.
    var reason: String?
    /// Words set aside: the device they were written on, when it's another one.
    var device: String?
    /// The peer its session is on, where its files are; nil: the host itself.
    var place: String?
    /// Seconds since the epoch.
    var at: Double = Date().timeIntervalSince1970

    /// The hour it was written, and the day before it when that isn't today.
    var written: String {
        let date = Date(timeIntervalSince1970: at)
        return date.formatted(date: Calendar.current.isDateInToday(date) ? .omitted : .abbreviated, time: .shortened)
    }

    var isEmpty: Bool { words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && snippets.isEmpty && files.isEmpty }
}

/// The unsent words in the app's database, as notes are and for the same reason: the person's own writing, there with no
/// sign-in and no network. So with its protection (until the first unlock) and out of backups. What's attached lies beside
/// it as files, under names that say nothing.
struct UnsentRepository: Sendable {
    let database: AppDatabase
    private var folder: URL { database.directory.appendingPathComponent("unsent", isDirectory: true) }

    /// `unread`: some couldn't be read (a newer build's), and are left where they are.
    func all() throws -> (words: [UnsentWords], unread: Bool) {
        let rows = try database.pool.read { db in try Data.fetchAll(db, sql: "SELECT payload FROM unsentWords ORDER BY at") }
        let words = rows.compactMap { try? JSONDecoder().decode(UnsentWords.self, from: $0) }
        return (words, words.count < rows.count)
    }

    /// Every change at once: a message leaving its box is never in both, nor in neither.
    func write(_ changes: [String: UnsentWords?]) throws {
        let encoder = JSONEncoder()
        let saved = try changes.compactMapValues { $0 }.mapValues { ($0, try encoder.encode($0)) }
        try database.pool.write { db in
            for (id, words) in changes where words == nil { try db.execute(sql: "DELETE FROM unsentWords WHERE id = ?", arguments: [id]) }
            for (id, (words, payload)) in saved {
                try db.execute(
                    sql: "INSERT INTO unsentWords (id, origin, payload, at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, at = excluded.at",
                    arguments: [id, words.origin, payload, words.at]
                )
            }
        }
    }

    func file(_ name: String) -> URL { folder.appendingPathComponent(name) }

    func keep(_ content: UploadBody, as name: String) throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        switch content {
        case .data(let data):
            #if os(iOS)
            try data.write(to: file(name), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            #else
            try data.write(to: file(name), options: .atomic)
            #endif
        case .file(let url):
            try FileManager.default.copyItem(at: url, to: file(name))
            #if os(iOS)
            try FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: file(name).path)
            #endif
        }
    }

    func remove(files names: Set<String>) {
        for name in names { try? FileManager.default.removeItem(at: file(name)) }
    }

    /// The copies no words name (the app ended between a copy and the words it's for).
    func sweep(keeping names: Set<String>) {
        let there = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
        remove(files: Set(there).subtracting(names))
    }
}
