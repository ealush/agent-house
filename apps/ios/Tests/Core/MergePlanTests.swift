import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

private func layer(_ pr: Int, head: String? = nil, approved: Bool = true, state: String = "open", gh: Int? = nil, pos: Int? = nil) -> Layer {
    let sha = head ?? "h\(pr)"
    let rev = RevView(id: 1, baseSha: "b", headSha: sha, patchId: "p", files: 1, additions: 1, deletions: 0, summary: nil, verdict: nil)
    let gates = [MergeGate(key: "reviewed", ok: approved, label: "Reviewed revision is current", detail: nil)]
    return Layer(pr: pr, role: "", position: pr, title: "PR \(pr)", url: "", author: "a", state: state, draft: false, headRef: "b\(pr)", baseRef: "main", headSha: sha, mergeable: "MERGEABLE", checks: Checks(pass: 1, fail: 0, pending: 0, failing: []), needs: "", status: approved ? .approved : .unreviewed, approved: approved, samePatch: true, rebased: false, current: rev, reviewed: approved ? rev : nil, open: 0, followups: 0, blocking: 0, dispatch: nil, gates: gates, ownerUid: nil, ghStack: gh, ghPos: pos)
}

private func stack(_ layers: [Layer]) -> ReviewStack {
    ReviewStack(id: "s1", title: "S", repo: "o/r", repoRoot: "/r", trunk: "main", mergeMethod: "merge", methods: ["merge"], source: "tree", ghStack: nil, origin: nil, link: nil, planPath: nil, state: "open", syncedAt: 0, syncError: nil, syncing: false, owner: nil, layers: layers, next: layers.first?.pr, decisions: [])
}

/// A host with one stack that can change at any time; it keeps every merge it was asked for.
private final class StackHost: HTTPTransport, @unchecked Sendable {
    struct Asked: Equatable { let path: String; let upTo: Int?; let expectedHead: String?; let plan: [MergeLanding] }
    var now: ReviewStack
    /// Reads `plan`, as a host with `reviewMergePlan` does; an older one lands whatever is there.
    var holdsPlan = true
    var asked: [Asked] = []
    var stopped: StackMergeResult.Stopped?
    /// The stack can't be read any more.
    var unreadable = false
    init(_ now: ReviewStack) { self.now = now }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let path = request.url!.path
        func answer(_ status: Int, _ body: Data) -> (Data, HTTPURLResponse) { (body, HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!) }
        if path.hasSuffix("/merge") {
            struct Body: Decodable { let upTo: Int?; let expectedHead: String?; let plan: [MergeLanding]? }
            let body = try JSONDecoder().decode(Body.self, from: request.httpBody ?? Data())
            asked.append(Asked(path: path, upTo: body.upTo, expectedHead: body.expectedHead, plan: body.plan ?? []))
            let whole = path == "/api/review/stacks/s1/merge"
            let top = whole ? body.upTo ?? 0 : Int(path.split(separator: "/")[5]) ?? 0
            let lands = whole ? StackMergePlan(stack: now, method: "merge").upTo(top).lands : now.landing(with: top)
            let landing: [MergeLanding] = lands.map(\.landing)
            if holdsPlan, landing != body.plan ?? [] { return answer(409, Data(##"{"error":"the stack changed since you confirmed: #9 would land too","code":"stack_changed"}"##.utf8)) }
            let stop = stopped?.pr ?? .max
            let merged = lands.map(\.pr).filter { (pr: Int) in pr < stop || stopped == nil }
            if whole { return answer(200, try JSONEncoder().encode(StackMergeResult(merged: merged, restack: [], waiting: nil, stopped: stopped, next: nil))) }
            return answer(200, try JSONEncoder().encode(LayerMergeResult(next: nil, restack: [], merged: merged, waiting: nil)))
        }
        if path == "/api/review/stacks" { return answer(200, Data("[]".utf8)) }
        if path == "/api/review/stacks/s1" || path == "/api/review/stacks/s1/sync" {
            return unreadable ? answer(500, Data(#"{"error":"GitHub is away"}"#.utf8)) : answer(200, try JSONEncoder().encode(now))
        }
        return answer(404, Data(#"{"error":"unexpected route"}"#.utf8))
    }

    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { fatalError("not used") }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

@MainActor
private func model(_ host: StackHost) -> ReviewModel {
    ReviewModel(api: APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c")))
}

@MainActor
@Test func aStackThatChangesUnderItsDialogIsAskedForAsItWasShown() async {
    let shown = stack([layer(1), layer(2)]), host = StackHost(shown), model = model(host)
    let dialog = MergeDialog(.stack, stack: shown, settle: .zero, door: .open)
    // Reordered, with one more in it, while the dialog is open; the page has read it already.
    host.now = stack([layer(1), layer(9), layer(2)])
    await model.open(ReviewRoute(stack: "s1", pr: nil), selecting: false)
    #expect(model.stack?.layers.map(\.pr) == [1, 9, 2])

    await dialog.merge(with: model, hostHoldsPlan: true)
    let first = [MergeLanding(pr: 1, head: "h1"), MergeLanding(pr: 2, head: "h2")]
    #expect(host.asked == [.init(path: "/api/review/stacks/s1/merge", upTo: 2, expectedHead: nil, plan: first)], "what the dialog listed, once")

    // The host refused: the new list is shown with its reason, and nothing went by itself.
    #expect(dialog.changed == "#9 would land too.")
    #expect(dialog.lands.map(\.pr) == [1, 9, 2] && dialog.result == nil && dialog.failure == nil)

    // Asked again, it's the new list that goes.
    while dialog.settling { await Task.yield() }
    await dialog.merge(with: model, hostHoldsPlan: true)
    #expect(host.asked.count == 2 && host.asked.last?.plan.map(\.pr) == [1, 9, 2])
    #expect(dialog.result?.merged == [1, 9, 2] && dialog.changed == nil)
}

@MainActor
@Test func aListThatJustChangedCantBeConfirmedByTheTapBefore() async {
    let shown = stack([layer(1), layer(2)]), host = StackHost(shown)
    let dialog = MergeDialog(.stack, stack: shown, settle: .seconds(60), door: .open)
    host.now = stack([layer(1), layer(2, head: "new")])
    await dialog.merge(with: model(host), hostHoldsPlan: true)
    #expect(dialog.changed != nil && !dialog.canMerge)
    await dialog.merge(with: model(host), hostHoldsPlan: true)
    #expect(host.asked.count == 1)
}

/// The button can be reached with the list still new to you: what counts is when the press came down.
@MainActor
@Test func aPressThatCameBeforeItsListMergesNothing() async {
    let shown = stack([layer(1), layer(2)]), host = StackHost(shown), now = ProcessInfo.processInfo.systemUptime
    let dialog = MergeDialog(.stack, stack: shown)
    _ = dialog.door.asks("0")
    await dialog.merge(with: model(host), hostHoldsPlan: true)
    #expect(host.asked.isEmpty, "not on screen yet")
    dialog.door.drawn(at: now)
    await dialog.merge(with: model(host), hostHoldsPlan: true)
    #expect(host.asked.isEmpty, "nor for a moment")
    // One whose list never said a word is as shut.
    let mute = MergeDialog(.stack, stack: shown)
    await mute.merge(with: model(host), hostHoldsPlan: true)
    #expect(host.asked.isEmpty)
    // Read.
    let read = MergeDialog(.stack, stack: shown)
    _ = read.door.asks("0")
    read.door.drawn(at: now - 5)
    await read.merge(with: model(host), hostHoldsPlan: true)
    #expect(host.asked.count == 1)
}

@MainActor
@Test func oneLayerIsAskedForWithWhatGitHubLandsUnderIt() async {
    // GitHub's order isn't the review's: #3 lies under #2 there.
    let shown = stack([layer(2, gh: 5, pos: 2), layer(3, gh: 5, pos: 1), layer(4, gh: 5, pos: 3), layer(1, state: "merged", gh: 5, pos: 0)])
    #expect(shown.landing(with: 2).map(\.pr) == [3, 2])
    #expect(shown.landing(with: 1).isEmpty, "merged already")
    let host = StackHost(shown)
    let outcome = await MergeDialog(.layer(2, approving: false), stack: shown, door: .open).merge(with: model(host), hostHoldsPlan: true)
    #expect(host.asked == [.init(path: "/api/review/stacks/s1/layers/2/merge", upTo: nil, expectedHead: nil, plan: [MergeLanding(pr: 3, head: "h3"), MergeLanding(pr: 2, head: "h2")])])
    #expect(outcome?.toast(pr: 2) == "Merged #3, #2")
}

@MainActor
@Test func aLayersDialogAsksAgainOnlyForAHeadYouHaveSeen() async {
    let shown = stack([layer(2, gh: 5, pos: 2)]), host = StackHost(shown)
    host.now = stack([layer(2, gh: 5, pos: 2), layer(3, gh: 5, pos: 1)])
    let other = MergeDialog(.layer(2, approving: false), stack: shown, settle: .zero, door: .open)
    _ = await other.merge(with: model(host), hostHoldsPlan: true)
    while other.settling { await Task.yield() }
    #expect(other.changed != nil && other.lands.map(\.pr) == [3, 2] && other.canMerge, "the same head, with another under it")

    host.now = stack([layer(2, head: "new", approved: false, gh: 5, pos: 2)])
    let own = MergeDialog(.layer(2, approving: true), stack: shown, settle: .zero, door: .open)
    _ = await own.merge(with: model(host), hostHoldsPlan: true)
    while own.settling { await Task.yield() }
    #expect(own.changed != nil && own.stuck && !own.canMerge, "never approves a commit you haven't seen")
}

@MainActor
@Test func anOlderHostStillMergesAndTheAppComparesForIt() async {
    let shown = stack([layer(1), layer(2)]), host = StackHost(shown)
    host.holdsPlan = false
    let dialog = MergeDialog(.stack, stack: shown, settle: .zero, door: .open)
    // It would land whatever is there up to #2: compared here first, nothing is sent.
    host.now = stack([layer(1), layer(9), layer(2)])
    await dialog.merge(with: model(host), hostHoldsPlan: false)
    #expect(host.asked.isEmpty && dialog.changed == "#9 would land too now.")
    while dialog.settling { await Task.yield() }
    await dialog.merge(with: model(host), hostHoldsPlan: false)
    #expect(host.asked.map(\.upTo) == [2] && dialog.result?.merged == [1, 9, 2])

    let one = MergeDialog(.layer(1, approving: false), stack: shown, settle: .zero, door: .open)
    let outcome = await one.merge(with: model(host), hostHoldsPlan: false)
    #expect(outcome == .merged(next: nil, restack: [], waiting: nil))
    #expect(host.asked.last?.expectedHead == "h1", "all it holds a layer to")
}

@MainActor
@Test func approvingNamesTheHeadItApproves() async {
    let shown = stack([layer(1, approved: false)]), host = StackHost(shown)
    _ = await MergeDialog(.layer(1, approving: true), stack: shown, door: .open).merge(with: model(host), hostHoldsPlan: true)
    #expect(host.asked.map(\.expectedHead) == ["h1"])
}

@MainActor
@Test func aMergeThatStopsPartwaySaysWhatLandedAndWhy() async {
    let shown = stack([layer(1), layer(2)]), host = StackHost(shown)
    host.stopped = .init(pr: 2, why: "#2 would merge with #3 now, and wasn't in what you confirmed")
    let dialog = MergeDialog(.stack, stack: shown, door: .open)
    await dialog.merge(with: model(host), hostHoldsPlan: true)
    #expect(dialog.result?.merged == [1] && dialog.result?.stopped == host.stopped)
    #expect(!dialog.canMerge)
}

@MainActor
@Test func aRefusalIsSaidInTheDialog() async {
    let shown = stack([layer(1)]), host = StackHost(shown)
    host.now = stack([layer(1, head: "new")])
    host.unreadable = true
    let dialog = MergeDialog(.stack, stack: shown, door: .open)
    await dialog.merge(with: model(host), hostHoldsPlan: true)
    #expect(dialog.failure == "#9 would land too. The new list couldn’t be read: GitHub is away")
    #expect(dialog.changed == nil && dialog.lands.map(\.shownHead) == ["h1"])
}

@Test func whatIsDifferentIsSaidInWords() {
    #expect(ReviewModel.whatChanged("the stack changed since you confirmed: #5 would land too; #2 comes later now") == "#5 would land too; #2 comes later now.")
    #expect(ReviewModel.whatChanged("GitHub's stack changed just now: it would merge #1, #5 — look at it again") == "GitHub's stack changed just now: it would merge #1, #5 — look at it again.")
    let a = MergeLanding(pr: 1, head: "aaaaaaaaaa"), b = MergeLanding(pr: 2, head: "bbbbbbbbbb")
    #expect([a, b].changed(to: [a, b]) == nil)
    #expect([a].changed(to: [a, b]) == "#2 would land too now.")
    #expect([a, b].changed(to: [b]) == "#1 wouldn’t land any more.")
    #expect([a, b].changed(to: [b, a]) == "They’d land in another order now.")
    #expect([a].changed(to: [MergeLanding(pr: 1, head: "cccccccccc")]) == "#1 has a new commit (ccccccc).")
}
