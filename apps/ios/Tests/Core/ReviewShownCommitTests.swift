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

/// A layer's revision `n`: its commit, and what it does to the one file.
private func rev(_ n: Int, base: String = "base", patch: String? = nil) -> RevView {
    RevView(id: n, baseSha: base, headSha: "head\(n)", patchId: patch ?? "patch\(n)", files: 1, additions: n, deletions: 0, summary: "s", verdict: nil)
}

private func layer(_ current: RevView, status: LayerStatus = .unreviewed, approved: Bool = false, reviewed: RevView? = nil, state: String = "open") -> Layer {
    Layer(pr: 7, role: "", position: 1, title: "PR 7", url: "", author: "a", state: state, draft: false, headRef: "b7", baseRef: "main", headSha: current.headSha, mergeable: "MERGEABLE", checks: Checks(pass: 1, fail: 0, pending: 0, failing: []), needs: "", status: status, approved: approved, samePatch: reviewed.map { $0.patchId == current.patchId } ?? true, rebased: false, current: current, reviewed: reviewed, open: 0, followups: 0, blocking: 0, dispatch: nil, gates: [], ownerUid: nil, ghStack: nil, ghPos: nil)
}

/// A host with one layer that can be pushed to at any time. It serves the diff of its newest commit,
/// and, as one with `reviewShownCommit`, of any commit it's named. It keeps every decision it was sent.
private final class PushedHost: HTTPTransport, @unchecked Sendable {
    struct Sent: Equatable { let what: String; let head: String?; let base: String? }
    var now: Layer
    /// Every revision there has been, for a diff asked for by name.
    var known: [RevView]
    let names: Bool
    var sent: [Sent] = []
    var diffs: [String] = []
    /// A push that lands as this diff is asked for: after the page has read the stack.
    var pushesOnDiff: RevView?
    var failsDiffs = false
    /// It takes no comment; it can't be read.
    var failsComments = false, failsReads = false

    init(_ now: Layer, names: Bool) {
        self.now = now
        self.names = names
        known = [now.current!]
    }

    func push(_ next: RevView, status: LayerStatus = .unreviewed, approved: Bool? = nil) {
        known.append(next)
        now = layer(next, status: status, approved: approved ?? now.approved, reviewed: now.reviewed)
    }

    private var stack: ReviewStack {
        ReviewStack(id: "s1", title: "S", repo: "o/r", repoRoot: "/r", trunk: "main", mergeMethod: "merge", methods: ["merge"], source: "tree", ghStack: nil, origin: nil, link: nil, planPath: nil, state: "open", syncedAt: 0, syncError: nil, syncing: false, owner: nil, layers: [now], next: 7, decisions: [])
    }

    /// The next answer to one of these ("stack", "sync", "diff", "approve") is made at once and kept back till `release`.
    private let lock = NSLock()
    private var holding: Set<String> = []
    private var kept: [String: CheckedContinuation<Void, Never>] = [:]
    func hold(_ what: String) { lock.withLock { _ = holding.insert(what) } }
    func release(_ what: String) { lock.withLock { kept.removeValue(forKey: what) }?.resume() }
    /// Once that answer is made and waits.
    func isKept(_ what: String) async { while lock.withLock({ kept[what] == nil }) { try? await Task.sleep(for: .milliseconds(1)) } }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let answer = try await respond(to: request)
        let last = request.url!.lastPathComponent, what = last == "s1" ? "stack" : last
        if lock.withLock({ holding.remove(what) != nil }) {
            await withCheckedContinuation { waiting in lock.withLock { kept[what] = waiting } }
        }
        return answer
    }

    private func respond(to request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let url = request.url!, path = url.path
        func answer(_ status: Int, _ body: Data) -> (Data, HTTPURLResponse) { (body, HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!) }
        func ok(_ value: some Encodable) throws -> (Data, HTTPURLResponse) { answer(200, try JSONEncoder().encode(value)) }
        let body = request.httpBody.flatMap { try? JSONDecoder().decode([String: JSONValue].self, from: $0) } ?? [:]
        let head = body["head"]?.string, base = body["base"]?.string
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func q(_ name: String) -> String? { query.first { $0.name == name }?.value }
        let post = request.httpMethod == "POST"
        /// What a host with `reviewShownCommit` says of a commit that isn't the newest.
        let movedOn = answer(409, Data(##"{"error":"#7 moved on (\##(now.headSha.prefix(7))) — refresh and review it first","code":"layer_moved_on","head":"\##(now.headSha)"}"##.utf8))
        if failsComments, post, path.hasSuffix("/findings") || path.hasSuffix("/dispatch") { return answer(500, Data(#"{"error":"git is away"}"#.utf8)) }
        if failsReads, !post { return answer(500, Data(#"{"error":"git is away"}"#.utf8)) }
        switch path {
        case "/api/review/stacks/s1", "/api/review/stacks/s1/sync": return try ok(stack)
        case "/api/review/stacks/s1/findings":
            if post {
                sent.append(Sent(what: "finding: \(body["body"]?.string ?? "")", head: head, base: base))
                return try ok(Finding(id: 1, ownerPr: 7, foundOnPr: 7, title: "t", body: "", severity: .should, state: .open, source: "you", path: nil, lineStart: nil, lineEnd: nil, ghUrl: nil, ghThread: false, note: nil, createdAt: 0))
            }
            return answer(200, Data("[]".utf8))
        case "/api/review/stacks/s1/chat": return answer(200, Data(#"{"messages":[],"findings":[],"subscriptionId":null}"#.utf8))
        case "/api/review/stacks/s1/layers/7/description": return try ok(PRDescription(body: "", url: ""))
        case "/api/review/stacks/s1/layers/7/diff":
            diffs.append([q("mode") ?? "", q("head") ?? "", q("from") ?? ""].joined(separator: " "))
            if failsDiffs { return answer(500, Data(#"{"error":"git is away"}"#.utf8)) }
            if let next = pushesOnDiff { pushesOnDiff = nil; push(next) }
            let at = (names ? known.last { $0.headSha == q("head") } : nil) ?? now.current!
            return try ok(DiffOut(kind: "patch", text: "diff --git a/f.txt b/f.txt\n@@ -1 +1 @@\n-old\n+\(q("mode") ?? "") at \(at.headSha)\n", truncated: false, from: q("mode") == "push" ? "head\(q("from") ?? "")" : at.baseSha, to: at.headSha))
        case "/api/review/stacks/s1/layers/7/approve":
            sent.append(Sent(what: body["approved"]?.bool == false ? "withdraw" : "approve", head: head, base: base))
            if body["approved"]?.bool != false, head != nil, head != now.headSha { return movedOn }
            now = layer(now.current!, status: .approved, approved: body["approved"]?.bool != false, reviewed: now.current)
            return try ok(stack)
        case "/api/review/stacks/s1/layers/7/accept":
            sent.append(Sent(what: "accept", head: head, base: base))
            // One from before `reviewShownCommit` takes it without a word about the commit.
            if names, head != nil, head != now.headSha { return movedOn }
            now = layer(now.current!, status: .approved, approved: true, reviewed: now.current)
            return try ok(stack)
        default: return answer(404, Data(#"{"error":"unexpected route"}"#.utf8))
        }
    }

    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { fatalError("not used") }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

@MainActor
private func opened(_ host: PushedHost) async -> ReviewModel {
    let api = APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c"))
    let model = ReviewModel(api: api, hostTakesShown: { host.names })
    await model.open(ReviewRoute(stack: "s1", pr: 7))
    return model
}

/// The line of code on screen.
@MainActor private func code(_ model: ReviewModel) -> String { model.diffFiles.first?.lines.last { $0.text.contains(" at ") }?.text ?? "none" }

@MainActor
@Test(arguments: [true, false]) func aPushWhileYouReadLeavesTheLayerAsYouOpenedIt(names: Bool) async {
    let host = PushedHost(layer(rev(1)), names: names), model = await opened(host)
    #expect(code(model).contains("this at head1"))
    host.push(rev(2), status: .rereview)
    await model.refresh()
    #expect(code(model).contains("this at head1"))
    #expect(model.layer?.current?.additions == 1, "its counts are the ones of the code on screen")
    #expect(model.layer?.status == .unreviewed)
    #expect(model.pushed?.current?.headSha == "head2", "and it says there's a push")
    // Another scope doesn't swap it either.
    await model.loadDiff(.cumulative)
    #expect(code(model).contains("at head1"))
    #expect(model.diffScope == (names ? .cumulative : .this) && model.canPickScope == names, "an older host has no other diff of that commit")
}

@MainActor
@Test(arguments: [true, false]) func markReviewedNeverSpeaksForACommitYouWerentShown(names: Bool) async {
    let host = PushedHost(layer(rev(1)), names: names), model = await opened(host)
    host.push(rev(2))
    await model.refresh()
    await model.markReviewed()
    #expect(!host.sent.contains { $0.what == "approve" && $0.head == "head2" })
    #expect(!host.now.approved)
    #expect(model.error == ReviewModel.pushedFirst && !model.canDecide)
}

@MainActor
@Test(arguments: [true, false]) func aPushThePageHadntHeardOfIsRefusedAndThenSaid(names: Bool) async {
    let host = PushedHost(layer(rev(1)), names: names), model = await opened(host)
    host.push(rev(2))
    #expect(model.pushed == nil)
    await model.markReviewed()
    #expect(host.sent == (names ? [.init(what: "approve", head: "head1", base: "base")] : []), "an older host is asked first, and not told")
    #expect(!host.now.approved && model.pushed?.current?.headSha == "head2" && code(model).contains("at head1"))
    #expect(model.error == ReviewModel.pushedFirst && !model.canDecide)
    // Never sent again for the newer one by itself.
    await model.refresh()
    #expect(host.sent.count == (names ? 1 : 0))
}

@MainActor
@Test(arguments: [true, false]) func acceptFixesNeverSpeaksForACommitYouWerentShown(names: Bool) async {
    let host = PushedHost(layer(rev(1), status: .rereview), names: names), model = await opened(host)
    // Pushed, and this page hasn't heard.
    host.push(rev(2), status: .rereview)
    await model.acceptFixes()
    #expect(!host.now.approved)
    #expect(host.sent == (names ? [.init(what: "accept", head: "head1", base: "base")] : []))
    #expect(model.pushed != nil && model.error == ReviewModel.pushedFirst)
}

@MainActor
@Test func theDiffsOwnCommitIsTheOneReviewedWhenThePushLandedBeforeIt() async {
    // The stack was read at head1; the push came before the diff was, and an old host serves the newest.
    let host = PushedHost(layer(rev(1)), names: false)
    host.pushesOnDiff = rev(2)
    let model = await opened(host)
    #expect(code(model).contains("at head2"))
    #expect(model.layer?.current?.headSha == "head2", "the page is about the code it shows")
    await model.markReviewed()
    #expect(host.sent.last?.head == "head2" && host.now.approved)
}

@MainActor
@Test func showingAPushGoesToWhatItChangedAndTheDecisionIsThenAboutIt() async {
    let host = PushedHost(layer(rev(1)), names: true), model = await opened(host)
    host.push(rev(2))
    await model.refresh()
    #expect(model.pushWords == "New push")
    await model.meetPush()
    #expect(model.pushWords == "New push: +1 −1")
    #expect(code(model).contains("at head1"), "counting it shows none of it")
    await model.showPush()
    #expect(host.diffs.last == "push head2 1" && code(model).contains("push at head2"))
    #expect(model.pushed == nil && model.canDecide && model.layer?.current?.headSha == "head2")
    #expect(model.diffScope == .push && model.scopes == [.push, .this, .since, .cumulative])
    await model.loadDiff(.this)
    await model.markReviewed()
    #expect(host.sent == [.init(what: "approve", head: "head2", base: "base")] && host.now.approved && model.error == nil)
    #expect(model.layer?.approved == true)
}

@MainActor
@Test func anOlderHostsPushIsShownWhole() async {
    let host = PushedHost(layer(rev(1)), names: false), model = await opened(host)
    host.push(rev(2))
    await model.refresh()
    await model.meetPush()
    #expect(model.pushWords == "New push" && host.diffs == ["this  "], "it can't say what a push changed")
    await model.showPush()
    #expect(code(model).contains("this at head2") && model.pushed == nil && model.scopes == DiffScope.always)
    await model.markReviewed()
    #expect(host.sent.map(\.head) == ["head2"] && host.now.approved)
}

@MainActor
@Test(arguments: [true, false]) func aPushThatCantBeReadLeavesThePageAsItWas(names: Bool) async {
    let host = PushedHost(layer(rev(1)), names: names), model = await opened(host)
    host.push(rev(2))
    await model.refresh()
    host.failsDiffs = true
    await model.showPush()
    #expect(code(model).contains("this at head1") && model.pushed != nil && model.diffScope == .this)
    #expect(model.error == "git is away" && !model.loading.contains("push") && !model.loading.contains("diff"))
    host.failsDiffs = false
    await model.showPush()
    #expect(code(model).contains("at head2") && model.error == nil)
}

@MainActor
@Test func nothingIsDecidedBeforeTheCodeIsOnScreen() async {
    let host = PushedHost(layer(rev(1), status: .rereview), names: true)
    host.failsDiffs = true
    let model = await opened(host)
    #expect(model.diff == nil && !model.canDecide)
    await model.markReviewed()
    await model.acceptFixes()
    #expect(host.sent.isEmpty && model.error == "The code of #7 isn’t on screen yet.")
    host.failsDiffs = false
    await model.loadDiff(.this)
    #expect(model.canDecide)
}

@MainActor
@Test func aCleanRebaseIsGoneAlongWith() async {
    let host = PushedHost(layer(rev(1)), names: true), model = await opened(host)
    model.setViewed("f.txt", true)
    host.push(rev(2, base: "base2", patch: "patch1"))
    await model.refresh()
    #expect(model.pushed == nil && model.canDecide && code(model).contains("at head1"), "nothing is held for it")
    await model.meetPush()
    #expect(model.canDecide && code(model).contains("at head2") && model.viewed == ["f.txt"])
    await model.markReviewed()
    #expect(host.sent == [.init(what: "approve", head: "head2", base: "base2")] && host.now.approved)
}

@MainActor
@Test func aCleanRebaseThatCantBeReadIsOfferedLikeAPush() async {
    let host = PushedHost(layer(rev(1)), names: true), model = await opened(host)
    host.push(rev(2, base: "base2", patch: "patch1"))
    await model.refresh()
    host.failsDiffs = true
    await model.meetPush()
    #expect(model.pushed != nil && code(model).contains("at head1"), "said, not waited on for good")
}

@MainActor
@Test func thePageHearsOfAPushByItselfAndShowsNoneOfIt() async {
    let host = PushedHost(layer(rev(1)), names: true), model = await opened(host)
    host.push(rev(2), status: .rereview)
    await model.listen()
    #expect(model.pushed?.current?.headSha == "head2" && !model.canDecide)
    #expect(code(model).contains("at head1") && model.layer?.status == .unreviewed && model.loading.isEmpty && model.error == nil)
}

/// Its patch id passes over spaces: `delete(x)` moved out of its `if` has the same one.
@MainActor
@Test func anOlderHostsWordForACleanRebaseIsntTaken() async {
    let host = PushedHost(layer(rev(1)), names: false), model = await opened(host)
    host.push(rev(2, patch: "patch1"))
    await model.refresh()
    await model.meetPush()
    #expect(model.pushed != nil && code(model).contains("at head1"))
}

@MainActor
@Test func aPushThatLandsAsAnOlderHostIsAskedForAnotherScopeKeepsTheOneShown() async {
    let host = PushedHost(layer(rev(1)), names: false), model = await opened(host)
    host.pushesOnDiff = rev(2)
    await model.loadDiff(.cumulative)
    #expect(code(model).contains("this at head1") && model.diffScope == .this)
    #expect(model.pushed != nil && model.diffError == nil && !model.loading.contains("diff"))
}

@MainActor
@Test func whatYouTickedAndWhatYouMergeAreTheShownCommits() async {
    let host = PushedHost(layer(rev(1)), names: true), model = await opened(host)
    model.setViewed("f.txt", true)
    host.push(rev(2))
    await model.refresh()
    #expect(model.viewed == ["f.txt"], "the ticks stay with the code they're about")
    #expect(model.stackAsShown?.landing(with: 7).map(\.landing) == [MergeLanding(pr: 7, head: "head1")], "Approve & Merge asks for the commit you read")
    await model.showPush()
    #expect(model.viewed.isEmpty)
}

@MainActor
@Test func aDecisionPressedAsACleanRebaseComesWaitsForItsDiff() async {
    let host = PushedHost(layer(rev(1)), names: true), model = await opened(host)
    host.push(rev(2, base: "base2", patch: "patch1"))
    await model.refresh()
    await model.markReviewed()
    #expect(host.sent == [.init(what: "approve", head: "head2", base: "base2")] && code(model).contains("at head2"))
}

@MainActor
@Test(arguments: [true, false]) func aCommentIsAboutTheCommitItsLinesAreOf(names: Bool) async {
    let host = PushedHost(layer(rev(1)), names: names), model = await opened(host)
    func comment() async -> PushedHost.Sent? {
        await model.addFinding(title: "t", body: "Name it", severity: .should, path: "f.txt", lines: 1...1)
        return host.sent.last
    }
    // An older host isn't sent what it doesn't take: once the code isn't the newest, the words say it.
    #expect(await comment() == .init(what: "finding: Name it", head: names ? "head1" : nil, base: names ? "base" : nil))
    host.push(rev(2))
    await model.refresh()
    #expect(await comment() == .init(what: names ? "finding: Name it" : "finding: Name it\n\n(About head1, from before the newest push.)", head: names ? "head1" : nil, base: names ? "base" : nil))
}

@MainActor
@Test func aLayerMergedMeanwhileSaysSoOverTheCodeYouRead() async {
    let host = PushedHost(layer(rev(1)), names: true), model = await opened(host)
    host.push(rev(2))
    host.now = layer(rev(2), status: .merged, state: "merged")
    await model.refresh()
    #expect(model.layer?.state == "merged" && model.layer?.status == .merged && model.layer?.current?.headSha == "head1")
}

@MainActor
@Test func takingBackYourReviewWorksWhateverHasBeenPushed() async {
    let host = PushedHost(layer(rev(1), status: .approved, approved: true, reviewed: rev(1)), names: true), model = await opened(host)
    host.push(rev(2), status: .rereview)
    await model.refresh()
    #expect(model.confidence?.review == .current)
    await model.markReviewed(false)
    #expect(host.sent.last?.what == "withdraw" && model.confidence?.review == .notReviewed && model.error == nil)
}

// MARK: Left and opened again

/// Judge G's road: a push, the page left, Sync, the page opened again, and an answer from before the push
/// arriving after all of it. Whatever comes late, nothing can be decided beside code the host has moved on from.
@MainActor
@Test(arguments: [true, false]) func anOldStackArrivingLastDoesntHideThePush(names: Bool) async {
    let host = PushedHost(layer(rev(1)), names: names), model = await opened(host)
    host.hold("stack")
    let left = Task { await model.open(ReviewRoute(stack: "s1", pr: 7)) }
    await host.isKept("stack")
    host.push(rev(2), status: .rereview)
    await model.refresh()
    await model.open(ReviewRoute(stack: "s1", pr: 7))
    host.release("stack")
    await left.value
    #expect(model.stack?.layers.first?.current?.headSha == "head2", "the host's newest word stands")
    #expect(model.shown?.head == "head2" && code(model).contains("at head2") && model.pushed == nil && model.canDecide)
}

/// The same late answer under a page that stands open: the push stays known, and nothing is decided over it.
@MainActor
@Test(arguments: [true, false]) func anOldStackArrivingLastUnderAStandingPageDoesntHideThePush(names: Bool) async {
    let host = PushedHost(layer(rev(1)), names: names), model = await opened(host)
    host.hold("stack")
    let look = Task { await model.listen() }
    await host.isKept("stack")
    host.push(rev(2), status: .rereview)
    await model.refresh()
    host.release("stack")
    await look.value
    #expect(model.shown?.head == "head1" && code(model).contains("at head1") && model.pushed?.current?.headSha == "head2" && !model.canDecide)
    await model.markReviewed()
    await model.acceptFixes()
    #expect(host.sent.isEmpty, "\(host.sent)")
}

@MainActor
@Test(arguments: [true, false]) func anOldDiffArrivingLastIsntPutUp(names: Bool) async {
    let host = PushedHost(layer(rev(1)), names: names)
    let api = APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c"))
    let model = ReviewModel(api: api, hostTakesShown: { names })
    host.hold("diff")
    let left = Task { await model.open(ReviewRoute(stack: "s1", pr: 7)) }
    await host.isKept("diff")
    host.push(rev(2), status: .rereview)
    await model.refresh()
    await model.open(ReviewRoute(stack: "s1", pr: 7))
    host.release("diff")
    await left.value
    #expect(model.shown?.head == "head2" && code(model).contains("at head2") && model.canDecide)
}

/// The page is up again from what it had; what the host has now isn't known until it answers.
@MainActor
@Test(arguments: [true, false]) func nothingIsDecidedOnAPageOpenedAgainBeforeTheHostAnswers(names: Bool) async {
    let host = PushedHost(layer(rev(1)), names: names), model = await opened(host)
    #expect(model.canDecide)
    host.push(rev(2), status: .rereview)
    host.hold("stack")
    let again = Task { await model.open(ReviewRoute(stack: "s1", pr: 7)) }
    await host.isKept("stack")
    #expect(code(model).contains("at head1") && !model.canDecide)
    host.release("stack")
    await again.value
    #expect(model.shown?.head == "head2" && code(model).contains("at head2") && model.canDecide, "it starts on the newest")
}

/// Sync's answer has the push; a look at the stack asked for after it and answered before it doesn't undo that.
@MainActor
@Test func aSyncThatTakesLongerThanALookStillTellsOfThePush() async {
    let host = PushedHost(layer(rev(1)), names: true), model = await opened(host)
    host.hold("sync")
    let sync = Task { await model.refresh() }
    await host.isKept("sync")
    await model.open(ReviewRoute(stack: "s1", pr: 7))
    host.push(rev(2), status: .rereview)
    host.release("sync")
    await sync.value
    #expect(model.pushed?.current?.headSha == "head2" && !model.canDecide)
}

/// Your review stands though a look from before it is answered after it.
@MainActor
@Test func aLookFromBeforeYourReviewDoesntTakeItBack() async {
    let host = PushedHost(layer(rev(1)), names: true), model = await opened(host)
    host.hold("stack")
    let look = Task { await model.open(ReviewRoute(stack: "s1", pr: 7)) }
    await host.isKept("stack")
    await model.markReviewed()
    host.release("stack")
    await look.value
    #expect(model.layer?.approved == true && host.sent.count == 1)
}

/// Who comes back wants what's there now; "New push · Show" is for a page that stood open meanwhile.
@MainActor
@Test(arguments: [true, false]) func aPageOpenedAgainStartsOnTheNewestCode(names: Bool) async {
    let host = PushedHost(layer(rev(1)), names: names), model = await opened(host)
    host.push(rev(2))
    await model.open(ReviewRoute(stack: "s1", pr: 7))
    #expect(code(model).contains("this at head2") && model.shown?.head == "head2" && model.pushed == nil && model.canDecide)
    #expect(model.turned == 1, "and at its top")
}

/// A window on the review of layer 7, wide (the stack's list beside the layer), as the host first had it.
@MainActor private func window(_ host: PushedHost, at route: ReviewRoute) async throws -> (SceneModel, ReviewModel) {
    let services = AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(), transport: URLSessionTransport(),
        device: DeviceDescriptor(name: "iPad", client: DeviceDescriptor.newClientID()), allowLoopback: true
    )
    let scene = SceneModel(sceneID: "review", app: AppModel(services: services))
    let model = scene.review(for: HubStore(api: APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPad", client: "c"))))
    scene.route = .review(route)
    await model.open(route)
    return (scene, model)
}

/// What the window's other layout does as it appears: it opens where the window is.
@MainActor private func appears(_ scene: SceneModel, _ model: ReviewModel) async {
    guard case .review(let target) = scene.route else { return }
    await model.open(target, selecting: !scene.narrow || target.pr != nil)
}

/// A window made half as wide (or a large phone turned) builds the layer's page anew in its other layout. You didn't open it:
/// the commit you were shown stays, and nothing can be decided until you ask for the push.
@MainActor
@Test func theWindowsOtherLayoutStaysOnTheCommitYouWereShown() async throws {
    let host = PushedHost(layer(rev(1)), names: true), (scene, model) = try await window(host, at: ReviewRoute(stack: "s1", pr: 7))
    host.push(rev(2), status: .rereview)
    await model.refresh()
    for narrow in [true, false] {
        scene.narrow = narrow
        await appears(scene, model)
        #expect(code(model).contains("this at head1") && model.shown?.head == "head1" && model.pushed != nil && !model.canDecide)
        #expect(model.turned == 0, "and where it was")
        await model.markReviewed()
        #expect(host.sent.isEmpty)
    }
    await model.showPush()
    #expect(model.shown?.head == "head2" && model.canDecide)
}

/// It says so of a push the page hears of only as the layout changes, too.
@MainActor
@Test func aPushHeardOfAsTheLayoutChangesWaitsToBeShown() async throws {
    let host = PushedHost(layer(rev(1)), names: true), (scene, model) = try await window(host, at: ReviewRoute(stack: "s1", pr: 7))
    host.push(rev(2))
    scene.narrow = true
    await appears(scene, model)
    #expect(code(model).contains("this at head1") && model.pushed != nil && !model.canDecide)
    // Coming back to it afterwards is opening it again: on the newest code, as ever.
    await model.open(ReviewRoute(stack: "s1", pr: 7))
    #expect(code(model).contains("at head2") && model.canDecide)
}

/// Beside the stack's list a layer is picked without the window's place naming it; the narrow layout opens on that one.
@MainActor
@Test func theNarrowLayoutOpensOnTheLayerInFront() async throws {
    let host = PushedHost(layer(rev(1)), names: true), (scene, model) = try await window(host, at: ReviewRoute(stack: "s1"))
    #expect(model.selectedPR == 7)
    host.push(rev(2))
    scene.narrow = true
    #expect(scene.reviewPath == [ReviewRoute(stack: "s1"), ReviewRoute(stack: "s1", pr: 7)])
    await appears(scene, model)
    #expect(code(model).contains("this at head1") && !model.canDecide)
    // On the stack's own page no layer is in front: made wide there, it opens as ever.
    scene.reviewPath = [ReviewRoute(stack: "s1")]
    scene.narrow = false
    await appears(scene, model)
    #expect(code(model).contains("at head2") && model.canDecide)
}

/// A push that puts back code you've reviewed is reviewed to the host at once; the code on screen isn't. Nothing on the page
/// says otherwise, its place in the stack (the strip at the top) included.
@MainActor
@Test(arguments: [true, false]) func thePageSaysOneThingOfTheCodeOnScreen(names: Bool) async {
    let host = PushedHost(layer(rev(2), status: .rereview, approved: true, reviewed: rev(1)), names: names), model = await opened(host)
    host.push(rev(3, patch: "patch1"), status: .approved)
    await model.listen()
    #expect(model.stack?.layers.first?.status == .approved && model.shown?.head == "head2")
    #expect(model.page?.layer.status == .rereview && model.page?.stack.layers.first == model.page?.layer)
    #expect(model.page?.confidence.review == .changedSinceReview && !model.canDecide)
    await model.showPush()
    #expect(model.page?.layer.status == .approved && model.page?.stack.layers.first == model.page?.layer)
}

/// On an iPhone the stack's list picks the layer as the page for it opens: that starts over all the same.
@MainActor
@Test func aLayerPickedInTheListAsItsPageOpensStartsOver() async {
    let host = PushedHost(layer(rev(1)), names: true), model = await opened(host)
    await model.markReviewed()
    host.push(rev(2), status: .rereview)
    host.hold("diff")
    let picked = Task { await model.select(7) }
    await host.isKept("diff")
    await model.open(ReviewRoute(stack: "s1", pr: 7))
    host.release("diff")
    await picked.value
    #expect(model.turned == 1 && model.diffScope == .since && code(model).contains("since at head2") && model.canDecide)
}

/// Pushed since your review, it opens on what changed since: whether you marked it reviewed, or asked for fixes,
/// which takes that mark off.
@MainActor
@Test(arguments: [true, false], [true, false]) func aLayerYouReviewedOpensAgainOnWhatChangedSince(names: Bool, marked: Bool) async {
    let host = PushedHost(layer(rev(1)), names: names), model = await opened(host)
    await model.markReviewed()
    #expect(model.layer?.approved == true)
    host.push(rev(2), status: .rereview, approved: marked)
    await model.listen()
    #expect(model.pushed != nil && model.diffScope == .this)
    await model.open(ReviewRoute(stack: "s1", pr: 7))
    #expect(model.diffScope == .since && code(model).contains("since at head2") && model.canDecide)
}

@MainActor
@Test(arguments: [true, false]) func theSameCommitOpensAgainWhereYouLeftIt(names: Bool) async {
    let host = PushedHost(layer(rev(1)), names: names), model = await opened(host)
    await model.loadDiff(.cumulative)
    model.keepPlace { $0.section = "Changes"; $0.folded = ["a.txt"]; $0.file = "f.txt"; $0.down = 0.4 }
    model.setViewed("f.txt", true)
    let left = model.place
    await model.open(ReviewRoute(stack: "s1", pr: 7))
    #expect(model.place == left && model.diffScope == .cumulative && code(model).contains("cumulative at head1") && model.turned == 0)
    // By way of another layer too: its own page starts over, this one doesn't.
    await model.select(8)
    #expect(model.place == nil)
    await model.select(7)
    #expect(model.place == left && model.diffScope == .cumulative && model.viewed == ["f.txt"])
    // A new commit has no place of yours yet.
    host.push(rev(2))
    await model.open(ReviewRoute(stack: "s1", pr: 7))
    #expect(model.place?.file == nil && model.place?.section == nil && model.diffScope == .this && model.viewed.isEmpty)
}

private let twelve = DiffLine(kind: .add, text: "limit", number: 12), eighty = DiffLine(kind: .add, text: "retry()", number: 80)

/// What closing its sheet with these words in it does.
@MainActor private func leave(_ words: String, on line: DiffLine?, _ model: ReviewModel) {
    var comment = model.begin(path: line == nil ? nil : "src/c.ts", lines: line.map { [$0] } ?? [], sends: false)
    comment.title = words
    model.leave(comment, on: model.begunKey)
}

@MainActor
@Test(arguments: [true, false]) func aCommentBegunOnTheOldCodeStaysWithItsCommit(names: Bool) async {
    let host = PushedHost(layer(rev(1)), names: names), model = await opened(host)
    let key = model.begunKey
    leave("Name the limit", on: twelve, model)
    #expect(model.unfinishedWords == "Unfinished comment · c.ts:12", "its commit goes unsaid while it's the one on screen")
    host.push(rev(2))
    await model.open(ReviewRoute(stack: "s1", pr: 7))
    let left = model.unfinished[0]
    #expect(model.shown?.head == "head2" && left.title == "Name the limit" && left.lines == [twelve] && left.commit?.head == "head1")
    #expect(model.unfinishedWords == "Unfinished comment · c.ts:12 · on head1")
    // It's that layer's, wherever the page has gone when its sheet closes.
    await model.select(8)
    model.leave(left, on: key)
    #expect(model.unfinished.isEmpty)
    await model.select(7)
    #expect(model.unfinished == [left])
    // Sent now, it's about the code it was written on, never the one on screen.
    #expect(await model.queue(left, on: key))
    #expect(host.sent.last == (names ? .init(what: "finding: ", head: "head1", base: "base") : .init(what: "finding: (About head1, from before the newest push.)", head: nil, base: nil)))
    #expect(model.unfinished.isEmpty && model.unfinishedWords == nil)
}

/// Words never change their line: other lines start empty, and so do the same ones of a newer commit.
@MainActor
@Test func aCommentLeftUnfinishedStaysOnItsLines() async {
    let host = PushedHost(layer(rev(1)), names: true), model = await opened(host)
    leave("Name the limit", on: twelve, model)
    let other = model.begin(path: "src/c.ts", lines: [eighty], sends: true)
    #expect(other.isEmpty && other.lines == [eighty])
    // Closed with nothing written, there's still the first, where it was.
    model.leave(other, on: model.begunKey)
    #expect(model.unfinished.map(\.title) == ["Name the limit"] && model.unfinished[0].lines == [twelve])
    leave("Back off first", on: eighty, model)
    #expect(model.unfinished.map(\.at) == ["c.ts:12", "c.ts:80"] && model.unfinishedWords == "2 unfinished comments")
    // Its own lines, picked again, go on with it; emptied there, it's gone.
    #expect(model.begin(path: "src/c.ts", lines: [twelve], sends: true).title == "Name the limit")
    leave(" ", on: eighty, model)
    #expect(model.unfinishedWords == "Unfinished comment · c.ts:12")
    host.push(rev(2))
    await model.open(ReviewRoute(stack: "s1", pr: 7))
    #expect(model.begin(path: "src/c.ts", lines: [twelve], sends: false).isEmpty)
    #expect(model.unfinished.map(\.commit?.head) == ["head1"])
}

/// Its sheet closed while it's on its way: offered again, it could go twice.
@MainActor
@Test func aCommentOnItsWayIsntUnfinished() async {
    let host = PushedHost(layer(rev(1)), names: true), model = await opened(host), key = model.begunKey
    leave("Name the limit", on: twelve, model)
    let comment = model.unfinished[0]
    host.hold("findings")
    let going = Task { await model.queue(comment, on: key) }
    await host.isKept("findings")
    model.leave(comment, on: key)
    #expect(model.unfinished.isEmpty)
    host.release("findings")
    #expect(await going.value && host.sent.count == 1)
    model.leave(comment, on: key)
    #expect(model.unfinished.isEmpty, "nor once it went")
}

@MainActor
@Test(arguments: [true, false]) func aCommentThatDidntGoIsUnfinishedAgain(sends: Bool) async {
    let host = PushedHost(layer(rev(1)), names: true), model = await opened(host), key = model.begunKey
    var comment = model.begin(path: "src/c.ts", lines: [twelve], sends: sends)
    comment.title = "Name the limit"
    let last = sends ? "dispatch" : "findings"
    host.failsComments = true
    host.hold(last)
    let going = Task { sends ? await model.send(comment, on: key) != nil : await model.queue(comment, on: key) }
    await host.isKept(last)
    model.leave(comment, on: key)
    #expect(model.unfinished.isEmpty)
    host.release(last)
    #expect(await !going.value && model.unfinished == [comment] && model.error != nil)
}

/// The host took it; that the page couldn't be read again after is no reason to offer it once more.
@MainActor
@Test func aCommentThatWentStaysGoneWhenThePageCantBeReadAgain() async {
    let host = PushedHost(layer(rev(1)), names: true), model = await opened(host)
    leave("Name the limit", on: twelve, model)
    host.failsReads = true
    #expect(await model.queue(model.unfinished[0], on: model.begunKey))
    #expect(host.sent.count == 1 && model.unfinished.isEmpty && model.error != nil)
}
