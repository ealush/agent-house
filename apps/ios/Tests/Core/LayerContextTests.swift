import Foundation
import Testing
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

@Test func layerContextAcceptsPartialAnswersAndSkipsFutureEvents() throws {
    let decoder = JSONDecoder()
    let empty = try decoder.decode(LayerContext.self, from: Data("{}".utf8))
    #expect(empty.github == nil && empty.events == nil)
    let partial = try decoder.decode(LayerContext.self, from: Data(#"{"github":{"author":{},"labels":[{}],"refs":[{}],"threads":{},"reviews":[{}],"discussions":[{"comments":[{}]}]},"events":[{"kind":"future-event","at":123,"ref":[]},{"kind":"commit"},{"kind":"force-push","at":"2026-11-29T07:58:28Z","text":"force-pushed e73bf7b → f35a9cc"}]}"#.utf8))
    #expect(partial.events?.map(\.kind) == ["commit", "force-push"])
    #expect(partial.github?.author?.login == nil)
    #expect(partial.github?.discussions?.first?.comments?.first?.body == nil)
    let noGitHub = try decoder.decode(LayerContext.self, from: Data(#"{"github":null,"events":[{"kind":"revision","source":"review"}]}"#.utf8))
    #expect(noGitHub.github == nil && noGitHub.events?.count == 1)
}

@Test func conversationKeepsPeopleBeforeBotsAndOpenThreadsFirst() throws {
    let data = Data(#"{"github":{"discussions":[{"id":"closed","resolved":true},{"id":"open","resolved":false}]},"events":[{"kind":"comment","source":"github","who":"bot1","bot":true},{"kind":"comment","source":"github","who":"person1"},{"kind":"commit","source":"github"},{"kind":"review","source":"github","who":"empty","state":"COMMENTED","body":" "},{"kind":"review","source":"github","who":"person2","state":"APPROVED"},{"kind":"comment","source":"github","who":"bot2","bot":true},{"kind":"finding","source":"review"}]}"#.utf8)
    let context = try JSONDecoder().decode(LayerContext.self, from: data)
    #expect(context.conversation.map(\.who) == ["person1", "person2", "bot1", "bot2"])
    #expect(context.discussions.map(\.id) == ["open", "closed"])
}

private func contextLayer(_ pr: Int, base: Int? = nil, lines: Int = 0) -> Layer {
    let revision = RevView(id: pr, baseSha: "b", headSha: "h", patchId: "p", files: 1, additions: lines, deletions: 0, summary: nil, verdict: nil)
    return Layer(pr: pr, role: "F\(pr)", position: pr, title: "Layer \(pr)", url: "", author: "a", state: "open", draft: false, headRef: "branch-\(pr)", baseRef: base.map { "branch-\($0)" } ?? "main", headSha: "h", mergeable: nil, checks: Checks(pass: 0, fail: 0, pending: 0, failing: []), needs: "", status: .unreviewed, approved: false, samePatch: false, rebased: false, current: revision, reviewed: nil, open: 0, followups: 0, blocking: 0, dispatch: nil, gates: [], ownerUid: nil, ghStack: nil, ghPos: nil)
}

@Test func stackPositionFollowsBranchesAndTerminatesOnCycles() {
    let layers = [contextLayer(1), contextLayer(2, base: 1), contextLayer(3, base: 1), contextLayer(4, base: 2), contextLayer(5, base: 4)]
    let fork = LayerStackPosition(layer: layers[0], layers: layers)
    #expect(fork.below.isEmpty)
    #expect(fork.above.map(\.pr) == [2, 3])
    #expect(fork.later.map(\.pr) == [4, 5])
    let high = LayerStackPosition(layer: layers[4], layers: layers)
    #expect(high.below.map(\.pr) == [4, 2, 1])
    #expect(high.above.isEmpty)
    let cycle = [contextLayer(1, base: 2), contextLayer(2, base: 1)]
    let position = LayerStackPosition(layer: cycle[0], layers: cycle)
    #expect(position.below.map(\.pr) == [2])
    #expect(position.later.isEmpty)
    let empty = contextLayer(6)
    let big = contextLayer(7, lines: 900)
    let middle = contextLayer(8, lines: 100)
    #expect(LayerStackPosition.weight(empty, among: [empty, big, middle]) == 3)
    #expect(LayerStackPosition.weight(big, among: [empty, big, middle]) == 12)
    #expect(LayerStackPosition.weight(middle, among: [empty, big, middle]) == 6)
}

@Test func contextNamesDatesAndBotPreviewAreReadable() throws {
    let now = try #require(ReviewContextText.date("2026-11-29T12:00:00.000Z"))
    #expect(ReviewContextText.age("2026-10-03T09:48:06Z", now: now) == "8 weeks ago")
    #expect(ReviewContextText.date("not a date") == nil)
    #expect(ReviewContextText.age(nil, now: now) == nil)
    #expect(ReviewContextText.name("chatgpt-codex-connector[bot]") == "Codex")
    #expect(ReviewContextText.name("coderabbitai") == "CodeRabbit")
    #expect(ReviewContextText.botPreview("<!-- metadata -->\n**Build passed**") == "Build passed")
}

private actor ContextHost: HTTPTransport {
    var calls = 0
    let fails: Bool
    /// What it answers instead of a fresh read, when set.
    let answer: String?
    /// The first read waits for `answerFirst()`: a late answer that cancelling doesn't hurry,
    /// held for exactly as long as the test needs, never for a guessed time (a 100 ms sleep
    /// here let a loaded machine answer before the test could cancel).
    let holdsFirst: Bool
    private var held: CheckedContinuation<Void, Never>?
    private var released = false
    init(fails: Bool = false, answer: String? = nil, holdsFirst: Bool = false) {
        self.fails = fails
        self.answer = answer
        self.holdsFirst = holdsFirst
    }
    /// Lets the held first read answer.
    func answerFirst() {
        released = true
        held?.resume()
        held = nil
    }
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        calls += 1
        let call = calls
        #expect(request.url?.path == "/api/review/stacks/stack/layers/1351/context")
        // A late, non-cooperative answer exercises the store's request guard and cancellation.
        if call == 1, holdsFirst, !released { await withCheckedContinuation { held = $0 } }
        let body = fails ? #"{"error":"gh unavailable"}"# : answer ?? "{\"pr\":1351,\"github\":{\"body\":\"read \(call)\"}}"
        return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: fails ? 503 : 200, httpVersion: nil, headerFields: nil)!)
    }
    nonisolated func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { fatalError("unused") }
    nonisolated func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("unused") }
}

@MainActor private func contextStore(_ host: ContextHost) -> LayerContextStore {
    let api = APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPad", client: "context-test"))
    return LayerContextStore(review: ReviewAPI(api: api))
}

@MainActor @Test func contextDoesNotCallOlderHostsAndKeepsTheLatestRead() async {
    let host = ContextHost(holdsFirst: true)
    let store = contextStore(host)
    await store.load(stack: "stack", pr: 1351, head: "h", supported: false)
    #expect(await host.calls == 0)
    let first = Task { await store.load(stack: "stack", pr: 1351, head: "h", supported: true) }
    while await host.calls == 0 { await Task.yield() }
    await store.load(stack: "stack", pr: 1351, head: "new", supported: true)
    // The older read answers last: it mustn't replace the newer one.
    await host.answerFirst()
    await first.value
    #expect(store.entry(stack: "stack", pr: 1351)?.value?.github?.body == "read 2")
    #expect(store.entry(stack: "stack", pr: 1351)?.loading == false)
    await store.load(stack: "stack", pr: 1351, head: "new", supported: true)
    #expect(await host.calls == 2, "unchanged successful reads are shared by overview and layer")
}

@MainActor @Test func contextFailureAndCancellationStayInTheContextStore() async {
    let failed = contextStore(ContextHost(fails: true))
    await failed.load(stack: "stack", pr: 1351, head: "h", supported: true)
    #expect(failed.entry(stack: "stack", pr: 1351)?.error != nil)
    #expect(failed.entry(stack: "stack", pr: 1351)?.loading == false)
    let host = ContextHost(holdsFirst: true)
    let store = contextStore(host)
    let task = Task { await store.load(stack: "stack", pr: 1351, head: "h", supported: true) }
    while await host.calls == 0 { await Task.yield() }
    task.cancel()
    // Its answer comes after the cancel: it isn't kept.
    await host.answerFirst()
    await task.value
    #expect(store.entry(stack: "stack", pr: 1351)?.value == nil)
    #expect(store.entry(stack: "stack", pr: 1351)?.error == nil)
    #expect(store.entry(stack: "stack", pr: 1351)?.loading == false)
}

@MainActor @Test func aNewContextReaderCanReplaceACancelledReaderStillUnwinding() async {
    let host = ContextHost(holdsFirst: true)
    let store = contextStore(host)
    let first = Task { await store.load(stack: "stack", pr: 1351, head: "h", supported: true) }
    while await host.calls == 0 { await Task.yield() }
    first.cancel()
    await store.load(stack: "stack", pr: 1351, head: "h", supported: true)
    // The cancelled reader unwinds only now, after the new one has answered.
    await host.answerFirst()
    await first.value
    #expect(store.entry(stack: "stack", pr: 1351)?.value?.github?.body == "read 2")
    #expect(store.entry(stack: "stack", pr: 1351)?.loading == false)
}

@MainActor @Test func githubMetadataIsHiddenWhileHTMLCodeExamplesStayIntact() {
    let source = "<!-- machine metadata -->\n\n<details>\n<summary><strong>Summary</strong></summary>\n\nUseful words.\n\n</details>\n\n```html\n<!-- keep this -->\n<details>example</details>\n```"
    let blocks = ReviewContextText.markdown(source)
    #expect(!blocks.contains { if case .html(let text) = $0 { text.contains("machine metadata") } else { false } })
    #expect(blocks.contains(.code(language: "html", text: "<!-- keep this -->\n<details>example</details>")))
    #expect(blocks.contains { if case .paragraph(let text) = $0 { text == [.text("Useful words.")] } else { false } })
}

@MainActor @Test func gitHubFailingBehindTheHostIsSaidWithTheLastAnswer() async throws {
    // A host with githubError: GitHub didn't answer it, and it sent the last answer it had.
    let said = #"{"pr":1351,"github":{"body":"read before"},"githubError":"GitHub had trouble answering (HTTP 502)","events":[{"kind":"revision","source":"review"}]}"#
    let decoded = try JSONDecoder().decode(LayerContext.self, from: Data(said.utf8))
    #expect(decoded.githubError == "GitHub had trouble answering (HTTP 502)")
    let store = contextStore(ContextHost(answer: said))
    await store.load(stack: "stack", pr: 1351, head: "h", supported: true)
    let entry = try #require(store.entry(stack: "stack", pr: 1351))
    #expect(entry.error == "GitHub had trouble answering (HTTP 502)", "said as a failed read, with Try Again")
    #expect(entry.value?.github?.body == "read before", "the last answer stays on show")
    #expect(entry.loading == false)
    // An older host never sends it: a plain answer is no error.
    let older = contextStore(ContextHost())
    await older.load(stack: "stack", pr: 1351, head: "h", supported: true)
    #expect(older.entry(stack: "stack", pr: 1351)?.error == nil)
}
