import Foundation
import Observation

/// How the pull requests a conversation names stand now (`GET /api/review/pulls/states`): asked for a whole
/// message at a time, and again while it's on screen. ah's web/pullStands.ts `pullStore` is the same.
@MainActor @Observable
final class PullStands {
    typealias Read = @MainActor (_ repo: String, _ numbers: [Int]) async throws -> PullStandsDTO

    /// What one request may name.
    static let most = 50
    /// One on screen is asked for again after this: checks move, a closed one may be opened again, a merged
    /// one stays so.
    static func again(_ word: PullWord) -> TimeInterval {
        switch word.stand?.state {
        case .open, .draft: 60
        case .closed: 5 * 60
        case .merged, nil: 10 * 60
        }
    }
    /// Without a word: sooner, and then each minute.
    static let silent: [TimeInterval] = [5, 10, 20, 35, 60]
    /// Whose time comes this soon goes along with one whose time has come: one question, not one for each.
    static let along: TimeInterval = 30
    /// How often it's looked whose time has come.
    static let step: TimeInterval = 5
    /// A question out this long has had no answer (a host that looks its repositories up again takes seconds).
    static let slow: TimeInterval = 10
    /// Without news for this long, what was known is old.
    static let aged: TimeInterval = 3 * 60
    /// The host's own answer holds this long: a card opened sooner would only hear it again.
    static let fresh: TimeInterval = 30

    private struct Kept {
        /// When the last news of it came, and the time that news gave.
        var heard = Date.distantPast
        var at = 0.0
        /// When it was last asked for, and when it is again.
        var asked = Date.distantPast
        var next = Date.distantPast
        /// How often in a row there was no word.
        var silent = 0
    }

    /// What was heard last, by `key`.
    private(set) var known: [String: PullWord] = [:]
    /// Whether the host can say. One that can't is never asked, and nothing is drawn but the plain bullet.
    private(set) var serves: Bool
    @ObservationIgnored private var read: Read?
    @ObservationIgnored private var kept: [String: Kept] = [:]
    @ObservationIgnored private var shown: [String: (pull: PullRef, by: Int)] = [:]
    /// Questions without an answer yet.
    @ObservationIgnored private var out: [Int: (keys: [String], since: Date)] = [:]
    @ObservationIgnored private var questions = 0
    @ObservationIgnored private var waiting: Task<Void, Never>?
    @ObservationIgnored private let now: () -> Date

    init(read: Read? = nil, now: @escaping () -> Date = Date.init) {
        self.read = read
        self.serves = read != nil
        self.now = now
    }

    /// Follows the host as it connects, updates or goes back a version. Called on every change of its state.
    func serve(_ read: Read?) {
        guard (read != nil) != serves else { return }
        self.read = read
        serves = read != nil
        if serves { askSoon() }
    }

    nonisolated static func key(_ pull: PullRef) -> String { "\(pull.repo.lowercased())#\(pull.number)" }

    /// What's known of it; nil: nothing yet. One that comes back on screen after a while is old from its first
    /// frame on, till the host answers.
    subscript(_ pull: PullRef) -> PullWord? {
        guard serves else { return nil }
        let key = Self.key(pull)
        return (shown[key] == nil ? aged(key) : nil) ?? known[key]
    }

    /// On screen, until as many `hide`s.
    func show(_ pull: PullRef) {
        let key = Self.key(pull)
        if shown[key] == nil, let old = aged(key) {
            say(key, old)
            kept[key]?.next = .distantPast
        }
        shown[key] = (pull, (shown[key]?.by ?? 0) + 1)
        if isDue(key) { askSoon() }
    }

    func hide(_ pull: PullRef) {
        let key = Self.key(pull)
        guard let was = shown[key] else { return }
        shown[key] = was.by > 1 ? (was.pull, was.by - 1) : nil
    }

    /// Looked at by itself (its card opens): asked for again now, unless it just was.
    func look(_ pull: PullRef) {
        let key = Self.key(pull)
        guard now().timeIntervalSince(kept[key]?.asked ?? .distantPast) >= Self.fresh else { return }
        kept[key, default: Kept()].next = .distantPast
        askSoon()
    }

    /// Those on screen whose time has come. Called each `step` while a conversation is open; never waits.
    func tick() {
        for question in out.values where now().timeIntervalSince(question.since) >= Self.slow { question.keys.forEach(quiet) }
        // The app was away: longer ago than any of them is asked for again.
        for key in shown.keys {
            guard let word = known[key], let one = kept[key] else { continue }
            if now().timeIntervalSince(one.heard) >= max(Self.aged, Self.again(word) + Self.slow) { quiet(key) }
        }
        guard shown.keys.contains(where: { isDue($0) }) else { return }
        Task { await ask() }
    }

    /// One request for all a screen draws at once.
    private func askSoon() {
        guard serves, waiting == nil, !shown.isEmpty else { return }
        waiting = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(30))
            await self?.ask()
        }
    }

    private func isDue(_ key: String, in wait: TimeInterval = 0) -> Bool { (kept[key]?.next ?? .distantPast) <= now().addingTimeInterval(wait) }

    /// Asks for those whose time has come, and waits for the answers.
    func ask() async {
        waiting = nil
        guard let read, shown.keys.contains(where: { isDue($0) }) else { return }
        var byRepo: [String: [Int]] = [:]
        for (key, one) in shown where isDue(key, in: Self.along) {
            kept[key, default: Kept()].asked = now()
            // Till it's answered.
            wait(key, Self.silent.last!)
            byRepo[one.pull.repo.lowercased(), default: []].append(one.pull.number)
        }
        // Each on its own, not the message's that asked: that one may leave the screen before the answer.
        var asked: [Task<Void, Never>] = []
        for (repo, all) in byRepo.sorted(by: { $0.key < $1.key }) {
            let numbers = all.sorted()
            for from in stride(from: 0, to: numbers.count, by: Self.most) {
                let batch = Array(numbers[from..<min(from + Self.most, numbers.count)])
                asked.append(Task { await self.ask(batch, in: repo, read) })
            }
        }
        for one in asked { await one.value }
    }

    private func ask(_ numbers: [Int], in repo: String, _ read: Read) async {
        let keys = numbers.map { Self.key(PullRef(repo: repo, number: $0)) }
        questions += 1
        let question = questions
        out[question] = (keys, now())
        let said = try? await read(repo, numbers)
        out[question] = nil
        guard let said else { return keys.forEach(nothing) }
        let stands = Dictionary(said.pulls.map { ($0.number, $0) }, uniquingKeysWith: { $1 }), none = Set(said.none)
        for (number, key) in zip(numbers, keys) {
            if let stand = stands[number] {
                if stand.current { news(key, .stands(stand)) } else { old(key, stand) }
            } else if none.contains(number) {
                news(key, .missing)
            } else {
                nothing(key)
            }
        }
    }

    /// When it's asked again: a second before that, or its step is missed by a hair.
    private func wait(_ key: String, _ time: TimeInterval) {
        var one = kept[key] ?? Kept()
        one.next = one.asked.addingTimeInterval(time - 1)
        kept[key] = one
    }

    private func news(_ key: String, _ word: PullWord) {
        kept[key, default: Kept()].silent = 0
        kept[key]?.heard = now()
        if let stand = word.stand { kept[key]?.at = stand.at }
        wait(key, Self.again(word))
        say(key, word)
    }

    /// The host's last known, which GitHub gave it no newer word on.
    private func old(_ key: String, _ stand: PullStand) {
        // Heard here not long ago, and the same: one look that failed changes nothing.
        if let was = known[key]?.stand, was.current, was.state == stand.state, was.checks == stand.checks {} else { say(key, .stands(stand)) }
        nothing(key)
    }

    private func nothing(_ key: String) {
        let times = kept[key]?.silent ?? 0
        kept[key, default: Kept()].silent = times + 1
        wait(key, Self.silent[min(times, Self.silent.count - 1)])
        quiet(key)
    }

    /// No word: what was known stands for a while, and then says that it's old.
    private func quiet(_ key: String) {
        guard known[key] != nil else { return say(key, .silent) }
        if let old = aged(key) { say(key, old) }
    }

    /// What was known, as the old news it is after `Self.aged` without any; nil: it isn't.
    private func aged(_ key: String) -> PullWord? {
        guard let was = known[key]?.stand, was.state != .merged, was.current, let one = kept[key], now().timeIntervalSince(one.heard) >= Self.aged else { return nil }
        return .stands(PullStand(number: was.number, title: was.title, url: was.url, state: was.state, checks: was.checks, at: one.at, current: false))
    }

    /// Only what changes what's drawn: whoever reads `known` draws again.
    private func say(_ key: String, _ word: PullWord) {
        if let new = word.stand, new.shows(sameAs: known[key]?.stand) { return }
        if known[key] != word { known[key] = word }
    }
}

extension PullStand {
    /// Whether nothing drawn would change: `at` moves with each answer, and is only said of an old one.
    func shows(sameAs other: PullStand?) -> Bool {
        guard let other else { return false }
        return state == other.state && checks == other.checks && title == other.title && current == other.current && (current || at == other.at)
    }
}
