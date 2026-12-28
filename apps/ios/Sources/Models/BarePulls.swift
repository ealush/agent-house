import Foundation
import Observation

/// Which "#<n>" in a session's words are pull requests in its repository (`GET /api/review/pulls/known`,
/// `features.reviewKnownPulls`): only those are chips. Kept while the app runs; ah's web/barePulls.ts is the same.
@MainActor @Observable
final class BarePulls {
    typealias Read = @MainActor (_ repo: String, _ numbers: [Int]) async throws -> KnownPulls

    /// One that isn't a pull request is asked about again after this.
    static let again: TimeInterval = 600

    /// What the host said are pull requests, per repository (lowercased "owner/name").
    private var yes: [String: Set<Int>] = [:]
    /// Moves when those there was no word on may be asked about again: whoever still draws one asks.
    private var round = 0
    @ObservationIgnored private var asked: [String: [Int: Date]] = [:]
    /// Those there was no word on, as how one stands is waited for (`PullStands.silent`).
    @ObservationIgnored private var silent: [String: Set<Int>] = [:]
    @ObservationIgnored private var silentFor = 0
    @ObservationIgnored private var waiting = false
    @ObservationIgnored private let read: Read
    @ObservationIgnored private let now: () -> Date
    @ObservationIgnored private let pause: @MainActor (TimeInterval) async -> Void

    init(now: @escaping () -> Date = Date.init, pause: (@MainActor (TimeInterval) async -> Void)? = nil, read: @escaping Read) {
        self.read = read
        self.now = now
        self.pause = pause ?? { try? await Task.sleep(for: .seconds($0)) }
    }

    /// Those of `numbers` that are pull requests in `repo`, asking about the rest (drawn again once it answers).
    func known(_ numbers: Set<Int>, in repo: String) -> Set<Int> {
        _ = round
        let key = repo.lowercased(), yes = yes[key] ?? [], now = now()
        let ask = numbers.subtracting(yes).filter { n in asked[key]?[n].map { now.timeIntervalSince($0) > Self.again } ?? true }.sorted()
        for n in ask { asked[key, default: [:]][n] = now }
        for from in stride(from: 0, to: ask.count, by: PullStands.most) {
            let batch = Array(ask[from..<min(from + PullStands.most, ask.count)])
            Task { await self.ask(batch, in: repo) }
        }
        return yes.intersection(numbers)
    }

    private func ask(_ batch: [Int], in repo: String) async {
        let key = repo.lowercased()
        do {
            let said = try await read(repo, batch)
            if !said.pulls.isEmpty { yes[key, default: []].formUnion(said.pulls) }
            unsaid(said.none.map { Set(batch).subtracting(said.pulls).subtracting($0) } ?? [], in: key)
        } catch {
            // Unanswered: asked again the next time it draws, and that comes by itself.
            for n in batch { asked[key]?[n] = nil }
            unsaid(Set(batch), in: key)
        }
    }

    private func unsaid(_ numbers: Set<Int>, in key: String) {
        guard !numbers.isEmpty else {
            if silent.isEmpty { silentFor = 0 }
            return
        }
        silent[key, default: []].formUnion(numbers)
        guard !waiting else { return }
        waiting = true
        let wait = PullStands.silent[min(silentFor, PullStands.silent.count - 1)]
        silentFor += 1
        Task { [weak self, pause] in
            await pause(wait)
            self?.tryAgain()
        }
    }

    private func tryAgain() {
        waiting = false
        for (key, numbers) in silent { for n in numbers { asked[key]?[n] = nil } }
        silent = [:]
        round += 1
    }
}
