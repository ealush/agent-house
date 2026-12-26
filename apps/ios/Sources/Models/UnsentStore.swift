import Foundation
import Observation

/// Every unsent word on this device (`UnsentWords`), for all windows: in memory, and on disk as soon as it changes. A box
/// writes through it on each keystroke, off the main thread; changes that come while one is written go in together.
@MainActor
@Observable
final class UnsentStore {
    /// Shown over a box: messages that couldn't go and words set aside, oldest first. The rest changes at typing speed,
    /// and nothing draws it.
    private(set) var shown: [UnsentWords] = []

    @ObservationIgnored private var all: [String: UnsentWords] = [:]
    /// Who has each now: a box, or this app's outbox for a message on its way. One with nobody was left by an app that
    /// ended, or a box that's gone.
    @ObservationIgnored private var owners: [String: Owner] = [:]
    private struct Owner { weak var object: AnyObject? }
    /// Hosts this device no longer has: a box still open there writes nothing back.
    @ObservationIgnored private var gone: Set<String> = []
    @ObservationIgnored private let disk: Disk?
    /// False once something couldn't be written (no room left): what's typed is in memory only until it can.
    private(set) var isKept = true

    /// Without a repository it's in memory only (tests, and boxes that keep nothing).
    init(_ repository: UnsentRepository? = nil) {
        guard let repository else {
            disk = nil
            return
        }
        let disk = Disk(repository)
        self.disk = disk
        disk.wrote = { [weak self] kept in Task { @MainActor in if self?.isKept != kept { self?.isKept = kept } } }
        guard let kept = try? repository.all() else { return }
        all = Dictionary(kept.words.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
        shown = kept.words.filter(Self.shows)
        if !kept.unread { disk.sweep(keeping: copies) }
    }

    private static func shows(_ words: UnsentWords) -> Bool { words.kind == .failed || words.kind == .aside }
    private var copies: Set<String> { Set(all.values.flatMap { $0.files.compactMap(\.copy) }) }

    subscript(_ id: String) -> UnsentWords? { all[id] }

    func shown(_ kind: UnsentWords.Kind, origin: String, key: String) -> [UnsentWords] {
        shown.filter { $0.kind == kind && Self.same($0.key, key) && $0.origin == origin }
    }

    /// The same session: moved to another machine, its uid is the same behind another's name.
    private static func same(_ a: String, _ b: String) -> Bool {
        if a == b { return true }
        guard let a = SessionKey(a), let b = SessionKey(b) else { return false }
        return a.uid == b.uid
    }

    /// Those nobody has, newest first.
    func left(_ kind: UnsentWords.Kind, origin: String, key: String) -> [UnsentWords] {
        all.values.filter { $0.kind == kind && Self.same($0.key, key) && $0.origin == origin && owners[$0.id]?.object == nil }.sorted { $0.at > $1.at }
    }

    /// How many messages would go with a host (one that couldn't go and is back in its box is one; a box emptied and its
    /// host not told yet is none).
    func count(origin: String) -> Int {
        everything(origin: origin).count
    }

    /// Everything a host doesn't have, wherever its session is now, newest first; each message once.
    func everything(origin: String) -> [UnsentWords] {
        var seen: Set<[String]> = []
        // The message before the box it's back in: it says why it's here.
        return all.values.filter { $0.origin == origin && !$0.isEmpty && !$0.answered }
            .sorted { ($0.kind == .box ? 1 : 0, -$0.at, $0.id) < ($1.kind == .box ? 1 : 0, -$1.at, $1.id) }
            .filter { seen.insert(Self.said($0)).inserted }
            .sorted { ($0.at, $0.id) > ($1.at, $1.id) }
    }

    private static func said(_ words: UnsentWords) -> [String] { [words.key, words.text.isEmpty ? words.words : words.text] }

    /// Deleted from that list: a box open with them is emptied too.
    func delete(_ words: UnsentWords) {
        let same = all.values.filter { $0.origin == words.origin && Self.said($0) == Self.said(words) }
        let open = same.compactMap { $0.kind == .box ? owners[$0.id]?.object as? ComposerModel : nil }
        remove(same.map(\.id))
        for box in open { box.empty() }
    }

    var isEmpty: Bool { all.isEmpty }

    /// Messages the host answered for that haven't been seen there yet.
    func answered(origin: String, key: String) -> [UnsentWords] {
        all.values.filter { $0.answered && Self.same($0.key, key) && $0.origin == origin }
    }

    func put(_ words: UnsentWords, owner: AnyObject? = nil) { change([words.id: words], owner: owner) }
    /// What's over a session's box goes with the session to its new id. A message on its way is the outbox's still.
    func move(origin: String, from: String, to: String) {
        change(Dictionary(uniqueKeysWithValues: shown.filter { $0.origin == origin && Self.same($0.key, from) }.map { words in
            var words = words
            words.key = to
            // Its conversation may be another file there.
            words.after = nil
            return (words.id, words)
        }), owner: nil)
    }

    /// Deleted at a press that can be taken back (`put` again): the copies of its files stay a minute for that.
    func discard(_ words: UnsentWords) {
        let files = Set(words.files.compactMap(\.copy))
        held.formUnion(files)
        remove([words.id])
        guard !files.isEmpty else { return }
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(60))
            self?.release(files)
        }
    }
    @ObservationIgnored private var held: Set<String> = []
    private func release(_ files: Set<String>) {
        held.subtract(files)
        disk?.write([:], unused: files.subtracting(copies))
    }

    func remove(_ ids: [String]) { change(Dictionary(ids.map { ($0, nil) }, uniquingKeysWith: { a, _ in a }), owner: nil) }

    private func change(_ changes: [String: UnsentWords?], owner: AnyObject?) {
        var real: [String: UnsentWords?] = [:]
        let before = copies
        for (id, words) in changes {
            if let words {
                guard !gone.contains(words.origin) else { continue }
                if let owner { owners[id] = Owner(object: owner) }
                guard all[id] != words else { continue }
                all[id] = words
            } else {
                guard all.removeValue(forKey: id) != nil else { continue }
                owners[id] = nil
            }
            real.updateValue(words, forKey: id)
        }
        guard !real.isEmpty else { return }
        let next = all.values.filter(Self.shows).sorted { ($0.at, $0.id) < ($1.at, $1.id) }
        if next != shown { shown = next }
        let unneeded = before.subtracting(copies).subtracting(held)
        waiting.merge(real) { _, last in last }
        unused.formUnion(unneeded)
        if together == 0 { hand() }
    }

    @ObservationIgnored private var together = 0
    @ObservationIgnored private var waiting: [String: UnsentWords?] = [:]
    @ObservationIgnored private var unused: Set<String> = []

    /// What's changed inside is written as one: a message out of its box and on its way.
    func asOne(_ changes: () -> Void) {
        together += 1
        changes()
        together -= 1
        if together == 0 { hand() }
    }

    private func hand() {
        guard !waiting.isEmpty else { return }
        // A copy another box has taken up since is in use again.
        disk?.write(waiting, unused: unused.subtracting(copies))
        waiting = [:]
        unused = []
    }

    /// What's changed so far is on disk when this returns.
    func written() async { await disk?.written() }
    /// The same, for an app on its way out.
    func flush() { disk?.flush() }

    /// A copy of something attached, for as long as its host hasn't got it.
    func keep(_ content: UploadBody, as name: String) async { await disk?.keep(content, as: name) }
    func copy(_ name: String) -> URL? { disk?.repository.file(name) }

    #if DEBUG
    func empty() { remove(Array(all.keys)) }
    #endif

    /// Signed out of a host for good: its words go too.
    func forget(origin: String) {
        remove(all.values.filter { $0.origin == origin }.map(\.id))
        gone.insert(origin)
        release(held)
    }

    /// Paired (again): it's kept for from now on.
    func welcome(origin: String) { gone.remove(origin) }

    /// The writing, one after another and off the main thread.
    private final class Disk: @unchecked Sendable {
        let repository: UnsentRepository
        private let queue = DispatchQueue(label: "dev.ealush.ah.native.unsent", qos: .userInitiated)
        private let lock = NSLock()
        private var changes: [String: UnsentWords?] = [:]
        private var unused: Set<String> = []
        /// Told after each write whether it's on disk. Set once, before the first.
        var wrote: @Sendable (Bool) -> Void = { _ in }

        init(_ repository: UnsentRepository) { self.repository = repository }

        func write(_ next: [String: UnsentWords?], unused gone: Set<String>) {
            lock.withLock {
                changes.merge(next) { _, last in last }
                unused.formUnion(gone)
            }
            queue.async { self.drain() }
        }

        private func drain() {
            let (next, files) = lock.withLock {
                defer { changes = [:]; unused = [] }
                return (changes, unused)
            }
            guard !next.isEmpty || !files.isEmpty else { return }
            do {
                if !next.isEmpty { try repository.write(next) }
                repository.remove(files: files)
                wrote(true)
            } catch {
                wrote(false)
                // Not on disk (it's full): with the next change, unless that one is newer.
                lock.withLock {
                    changes.merge(next) { newer, _ in newer }
                    unused.formUnion(files)
                }
            }
        }

        func flush() { queue.sync { drain() } }
        func written() async { await withCheckedContinuation { done in queue.async { self.drain(); done.resume() } } }

        func keep(_ content: UploadBody, as name: String) async {
            await withCheckedContinuation { done in
                queue.async {
                    // No room for it: it still goes up from memory, and only an app that ends first loses it.
                    try? self.repository.keep(content, as: name)
                    done.resume()
                }
            }
        }

        func sweep(keeping names: Set<String>) { queue.async { self.repository.sweep(keeping: names) } }
    }
}
