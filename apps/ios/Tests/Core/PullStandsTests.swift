import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

/// A host and its clock, looked at each `PullStands.step` as a conversation on screen does.
@MainActor
private final class World {
    enum Answer { case stands(PullStand.State, PullStand.Checks?, at: Double?), none, silent }
    enum Host { case up, down, hangs }

    static let start = 1_000.0
    var asked: [String] = []
    /// When, in seconds from the start.
    var times: [Int] = []
    var host = Host.up
    var answers: (_ repo: String, _ number: Int) -> Answer
    private(set) var at = World.start
    private var hanging: [CheckedContinuation<Void, Never>] = []
    private(set) var stands = PullStands()

    init(_ answers: @escaping (_ repo: String, _ number: Int) -> Answer) {
        self.answers = answers
        stands = PullStands(read: { [unowned self] in try await read($0, $1) }, now: { [unowned self] in Date(timeIntervalSince1970: at) })
    }

    private func read(_ repo: String, _ numbers: [Int]) async throws -> PullStandsDTO {
        asked.append("\(repo) \(numbers.map(String.init).joined(separator: ","))")
        times.append(Int(at - Self.start))
        if host == .down { throw URLError(.notConnectedToInternet) }
        if host == .hangs { await withCheckedContinuation { hanging.append($0) }; throw URLError(.timedOut) }
        var pulls: [PullStand] = [], none: [Int] = []
        for number in numbers {
            switch answers(repo, number) {
            case .stands(let state, let checks, let old): pulls.append(PullStand(number: number, title: "T\(number)", url: "", state: state, checks: checks, at: old ?? at, current: old == nil))
            case .none: none.append(number)
            case .silent: break
            }
        }
        return PullStandsDTO(repo: repo, pulls: pulls, none: none)
    }

    /// All that's under way on this actor gets its turn.
    func settle() async { for _ in 0..<40 { await Task.yield() } }

    func later(_ seconds: Double) async {
        await stands.ask()
        let end = at + seconds
        while at < end {
            at = min(end, at + 1)
            if Int(at - Self.start) % Int(PullStands.step) == 0 { stands.tick(); await settle() }
        }
    }

    /// Only the clock, and a look each `step`.
    func pass(_ seconds: Double) async {
        at += seconds
        stands.tick()
        await settle()
    }

    /// Let go of the questions left hanging, so nothing waits after a test.
    func done() async { for one in hanging { one.resume() }; hanging = []; await settle() }

    func says(_ number: Int) -> String? { stands[pull(number)]?.words { "+\(Int(($0 - Self.start).rounded()))s" } }
}

private func pull(_ number: Int, _ repo: String = "Orbit/web") -> PullRef { PullRef(repo: repo, number: number) }

/// The web's test/pullStands.test.ts has the same.
@MainActor
struct PullStandsTests {
    @Test func thoseOnScreenAreAskedForTogetherAndAgainInTheirTime() async {
        var checks = PullStand.Checks.pending
        let w = World { _, n in n == 3 ? .stands(.merged, nil, at: nil) : n == 9 ? .none : .stands(.open, checks, at: nil) }
        for n in [1, 2, 3, 9, 1] { w.stands.show(pull(n)) }
        w.stands.show(pull(1, "orbit/docs"))
        await w.later(1)
        #expect(w.asked == ["orbit/docs 1", "orbit/web 1,2,3,9"], "one request a repository, a name twice asked once")
        #expect(w.says(1) == "Checks are running")
        #expect(w.says(9) == "No pull request by this number")

        await w.later(54)
        #expect(w.asked.count == 2, "not before its minute")
        checks = .pass
        await w.later(10)
        #expect(Array(w.asked.dropFirst(2)) == ["orbit/docs 1", "orbit/web 1,2"], "not the merged one, nor what is none")
        #expect(w.says(1) == "Checks passed")

        w.stands.hide(pull(1))
        await w.later(60)
        #expect(w.asked.last == "orbit/web 1,2", "still in one place")
        w.stands.hide(pull(1))
        await w.later(60)
        #expect(w.asked.last == "orbit/web 2", "off the screen")
    }

    @Test func noWordFromGitHubIsntNoPullRequestAndIsAskedAgainSoon() async {
        var up = false
        let w = World { _, n in n == 9 ? .none : up ? .stands(.open, .pass, at: nil) : .silent }
        w.stands.show(pull(1))
        w.stands.show(pull(9))
        await w.later(1)
        #expect([w.says(1), w.says(9)] == ["No word from GitHub yet", "No pull request by this number"])
        await w.later(200)
        #expect(w.times == [0, 5, 15, 35, 70, 130, 190], "after 5, 10, 20 and 35 seconds, then each minute")
        #expect(w.asked.dropFirst().allSatisfy { $0 == "orbit/web 1" }, "the one that is none isn't")
        up = true
        await w.later(60)
        #expect(w.says(1) == "Checks passed")
    }

    @Test(arguments: [false, true])
    func withoutTheHostWhatWasKnownStandsForThreeMinutesAndThenSaysItIsOld(hangs: Bool) async {
        let w = World { _, n in .stands(n == 3 ? .merged : .open, .pass, at: nil) }
        w.stands.show(pull(1))
        w.stands.show(pull(3))
        await w.later(65)
        w.host = hangs ? .hangs : .down
        await w.later(100)
        #expect(w.says(1) == "Checks passed", "one look or two that failed change nothing")
        await w.later(100)
        #expect(w.says(1) == "Checks had passed at +60s. No word from GitHub since")
        await w.later(20 * 60)
        #expect([w.says(1), w.says(3)] == ["Checks had passed at +60s. No word from GitHub since", "Merged"])
        w.host = .up
        await w.later(61)
        #expect(w.says(1) == "Checks passed")
        await w.done()
    }

    /// A conversation opened again after an hour: what stood then isn't said as today's while the host is asked, however long that takes.
    @Test func whatComesBackOnScreenAfterAWhileIsOldTillTheHostAnswers() async {
        let w = World { _, n in .stands(n == 3 ? .merged : n == 4 ? .closed : .open, .pass, at: nil) }
        for n in [1, 3, 4] { w.stands.show(pull(n)) }
        await w.later(1)
        for n in [1, 3, 4] { w.stands.hide(pull(n)) }
        await w.pass(100)
        #expect(w.says(1) == "Checks passed", "not long ago")
        await w.pass(60 * 60)
        #expect([w.says(1), w.says(3), w.says(4)] == ["Checks had passed at +0s. No word from GitHub since", "Merged", "Closed at +0s. No word from GitHub since"], "from its first frame on")
        w.host = .hangs
        for n in [1, 3, 4] { w.stands.show(pull(n)) }
        #expect(w.says(1) == "Checks had passed at +0s. No word from GitHub since")
        await w.pass(4)
        #expect(w.times.count == 2, "asked at once")
        #expect(w.says(1) == "Checks had passed at +0s. No word from GitHub since")
        w.host = .up
        await w.done()
        await w.later(61)
        #expect([w.says(1), w.says(3), w.says(4)] == ["Checks passed", "Merged", "Closed"])
    }

    /// One opened again after four minutes, sooner than a closed one would be asked for on screen.
    @Test func aClosedOneThatComesBackIsAskedForAtOnce() async {
        let w = World { _, _ in .stands(.closed, nil, at: nil) }
        w.stands.show(pull(1))
        await w.later(1)
        w.stands.hide(pull(1))
        await w.pass(4 * 60)
        w.stands.show(pull(1))
        #expect(w.says(1) == "Closed at +0s. No word from GitHub since")
        await w.later(1)
        #expect(w.asked.count == 2)
        #expect(w.says(1) == "Closed")
    }

    /// The app was in the background for an hour with the conversation open: nothing was asked, and no time passed for it.
    @Test func whatStaysOnScreenWhileTheAppIsAwayIsOldOnceItsBack() async {
        let w = World { _, _ in .stands(.open, .pass, at: nil) }
        w.stands.show(pull(1))
        await w.later(1)
        w.host = .hangs
        await w.pass(60 * 60)
        #expect(w.says(1) == "Checks had passed at +0s. No word from GitHub since")
        #expect(w.asked.count == 2)
        await w.done()
    }

    @Test func aFirstQuestionThatHangsSaysSoAfterTenSeconds() async {
        let w = World { _, _ in .stands(.open, .pass, at: nil) }
        w.host = .hangs
        w.stands.show(pull(1))
        w.stands.tick()
        await w.settle()
        #expect(w.asked == ["orbit/web 1"])
        #expect(w.says(1) == nil, "still asking")
        // `later` would wait for the answer: only the clock moves here.
        await w.pass(9)
        #expect(w.says(1) == nil)
        await w.pass(1)
        #expect(w.says(1) == "No word from GitHub yet")
        await w.done()
    }

    @Test func theHostsLastKnownIsOldAtOnceWhenItsNewsHereAndNotWhenItSaysTheSame() async {
        var old: Double?, checks = PullStand.Checks.pass
        let w = World { _, _ in .stands(.open, checks, at: old) }
        w.stands.show(pull(1))
        await w.later(1)
        old = World.start + 10
        await w.later(60)
        #expect(w.says(1) == "Checks passed")
        checks = .fail
        await w.later(20)
        #expect(w.says(1) == "Checks had failed at +10s. No word from GitHub since")
    }

    @Test func thoseFirstSeenAtDifferentTimesAreSoonAskedForTogether() async {
        for host in [World.Host.up, .down] {
            let w = World { _, _ in .stands(.open, .pass, at: nil) }
            for n in 1...4 {
                w.stands.show(pull(n))
                await w.later(11)
            }
            w.host = host
            await w.later(120)
            let from = w.asked.count
            await w.later(600)
            #expect(w.asked.count - from <= 11, "\(host)")
            #expect(w.asked.last == "orbit/web 1,2,3,4")
        }
    }

    @Test func itsCardOpensAndItsAskedAgainUnlessItJustWas() async {
        var state = PullStand.State.closed
        let w = World { _, _ in .stands(state, .pass, at: nil) }
        w.stands.show(pull(1))
        await w.later(10)
        w.stands.look(pull(1))
        await w.later(0)
        #expect(w.asked.count == 1, "just asked")
        state = .open
        await w.later(30)
        #expect(w.asked.count == 1, "a closed one isn't asked for each minute")
        w.stands.look(pull(1))
        await w.later(0)
        #expect(w.asked.count == 2)
        #expect(w.says(1) == "Checks passed", "reopened")
    }

    @Test func moreThanOneRequestMayNameAreAskedForInParts() async {
        let w = World { _, _ in .stands(.open, .pass, at: nil) }
        for n in 1...120 { w.stands.show(pull(n)) }
        await w.later(0)
        #expect(w.asked.map { $0.split(separator: ",").count } == [50, 50, 20])
    }

    @Test func anOlderHostIsNeverAskedAndNothingIsKnown() async {
        let stands = PullStands()
        stands.show(pull(2))
        stands.tick()
        await stands.ask()
        #expect(stands[pull(2)] == nil)
        #expect(stands.known.isEmpty)
    }

    @Test func aHostThatUpdatesIsAskedAboutWhatIsOnScreenAndOneThatGoesBackShowsNothing() async {
        var asked: [[Int]] = []
        let stands = PullStands()
        stands.show(pull(2))
        stands.serve { repo, numbers in
            asked.append(numbers)
            return PullStandsDTO(repo: repo, pulls: [], none: numbers)
        }
        await stands.ask()
        #expect(asked == [[2]])
        #expect(stands[pull(2)] == .missing)
        stands.serve(nil)
        await stands.ask()
        #expect(stands[pull(2)] == nil)
        #expect(asked.count == 1)
    }
}

/// Which "#<n>" are names: the web's barePulls.ts asks the same.
@MainActor
struct BarePullsTests {
    @MainActor private final class Host {
        var asked: [[Int]] = []
        var up = false
        var older = false
        var waits: [TimeInterval] = []
        var resume: [CheckedContinuation<Void, Never>] = []
        func next() async {
            for _ in 0..<40 { await Task.yield() }
            if !resume.isEmpty { resume.removeFirst().resume() }
            for _ in 0..<40 { await Task.yield() }
        }
    }

    private func pulls(_ host: Host) -> BarePulls {
        BarePulls(now: { Date(timeIntervalSince1970: 1_000) }, pause: { seconds in
            host.waits.append(seconds)
            await withCheckedContinuation { host.resume.append($0) }
        }, read: { repo, numbers in
            host.asked.append(numbers)
            return KnownPulls(repo: repo, pulls: host.up ? numbers.filter { $0 < 9 } : [], none: host.older ? nil : numbers.filter { $0 >= 9 })
        })
    }

    @Test func thoseThereWasNoWordOnAreAskedAboutAgainByWhoeverStillDrawsThem() async {
        let host = Host(), pulls = pulls(host)
        #expect(pulls.known([1, 2, 9], in: "Orbit/web").isEmpty)
        for wait in [5, 10, 20] as [TimeInterval] {
            await host.next()
            #expect(host.waits.last == wait)
            #expect(pulls.known([1, 2, 9], in: "Orbit/web").isEmpty)
        }
        // The last of those questions is on its way.
        host.up = true
        await host.next()
        #expect(pulls.known([1, 2, 9], in: "orbit/web") == [1, 2])
        #expect(host.asked.first == [1, 2, 9])
        #expect(host.asked.dropFirst().allSatisfy { $0 == [1, 2] }, "the one that is none isn't")
        #expect(host.resume.isEmpty, "nothing waits any more")
    }

    @Test func anOlderHostsSilenceIsItsAnswer() async {
        let host = Host(), pulls = pulls(host)
        host.older = true
        #expect(pulls.known([9], in: "orbit/web").isEmpty)
        await host.next()
        #expect(host.waits.isEmpty)
        #expect(pulls.known([9], in: "orbit/web").isEmpty)
        #expect(host.asked.count == 1)
    }
}
