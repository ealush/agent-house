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

// The Changes panel while you write a comment on one of its lines, and the agent goes on editing the file above it.

/// A checkout with `lines` in one new file. A read or a send can be kept waiting.
private final class Checkout: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var lines = ["let a = 1", "let b = 2"], reads = 0, refuses = false
    private var gates: [String: CheckedContinuation<Void, Never>] = [:], kept: Set<String> = []

    func write(above line: String) { lock.withLock { lines.insert(line, at: 0) } }
    func refuse() { lock.withLock { refuses = true } }
    var read: Int { lock.withLock { reads } }
    /// The next answer to this (`changes`, `send`) waits for `let`.
    func keep(_ what: String) { lock.withLock { _ = kept.insert(what) } }
    func waits(_ what: String) -> Bool { lock.withLock { gates[what] != nil } }
    func `let`(_ what: String) { lock.withLock { gates.removeValue(forKey: what) }?.resume() }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let what = request.url!.lastPathComponent
        // As it is when it's asked, however late the answer.
        let (now, no) = lock.withLock { if what == "changes" { reads += 1 }; return (lines, refuses) }
        if lock.withLock({ kept.remove(what) != nil }) {
            await withCheckedContinuation { go in lock.withLock { gates[what] = go } }
        }
        func answer(_ status: Int, _ body: Data) -> (Data, HTTPURLResponse) {
            (body, HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!)
        }
        guard what == "changes" else {
            return no ? answer(409, Data(#"{"error":"the session ended"}"#.utf8)) : answer(200, Data(#"{"outcome":"delivered"}"#.utf8))
        }
        let patch = "diff --git a/x.ts b/x.ts\nnew file mode 100644\n--- /dev/null\n+++ b/x.ts\n@@ -0,0 +1,\(now.count) @@\n" + now.map { "+\($0)\n" }.joined()
        return answer(200, try JSONEncoder().encode(Changes(root: "/w", branch: "main", files: [.init(code: "A", path: "x.ts")], stat: "", patch: patch, truncated: false)))
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.notConnectedToInternet) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

@MainActor private func panel(_ checkout: Checkout) -> DiffModel {
    DiffModel(api: APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: checkout, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPad", client: "c")), uid: "s1")
}

@MainActor private func eventually(_ what: String, _ done: () -> Bool) async throws {
    for _ in 0..<500 where !done() { try await Task.sleep(for: .milliseconds(10)) }
    #expect(done(), "\(what)")
}

@MainActor private func text(_ model: DiffModel, _ line: Int) -> String? {
    guard let lines = model.files.first?.lines, lines.indices.contains(line) else { return nil }
    return lines[line].text
}

@MainActor
@Test func theChangesStandStillWhileYouComment() async throws {
    let checkout = Checkout(), model = panel(checkout)
    model.watch()
    defer { model.stop() }
    try await eventually("the changes are read") { !model.files.isEmpty }
    let at = try #require(model.files[0].lines.firstIndex { $0.text == "let b = 2" })

    model.commenting = true
    checkout.write(above: "import x")
    await model.load()
    #expect(text(model, at) == "let b = 2", "the lit line is another one now")

    model.commenting = false
    try await eventually("read again once it's closed") { text(model, at) == "let a = 1" }
}

@MainActor
@Test func aReadUnderWayWhenYouOpenALineIsDropped() async throws {
    let checkout = Checkout(), model = panel(checkout)
    await model.load()
    let at = try #require(model.files[0].lines.firstIndex { $0.text == "let b = 2" })

    checkout.write(above: "import x")
    checkout.keep("changes")
    let late = Task { await model.load() }
    try await eventually("a read is under way") { checkout.waits("changes") }
    model.commenting = true
    checkout.let("changes")
    await late.value
    #expect(text(model, at) == "let b = 2", "the read from before moved it")
}

@MainActor
@Test func aCommentThatDoesntGoComesBackToItsLine() async throws {
    let checkout = Checkout(), model = panel(checkout)
    model.watch()
    defer { model.stop() }
    try await eventually("the changes are read") { !model.files.isEmpty }
    let at = try #require(model.files[0].lines.firstIndex { $0.text == "let b = 2" }), line = model.files[0].lines[at]

    // Sent: its box closes at once, and it's on its way.
    model.commenting = true
    checkout.write(above: "import x")
    checkout.refuse()
    checkout.keep("send")
    model.commenting = false
    let sending = Task {
        let sent = await model.send(comment: "why two?", file: "x.ts", line: line)
        // The panel opens the box again on the same place.
        if sent == nil { model.commenting = true }
        return sent == nil
    }
    try await eventually("it's on its way") { checkout.waits("send") }
    await model.load()
    #expect(text(model, at) == "let b = 2", "read again while it's on its way")
    checkout.let("send")
    #expect(await sending.value, "it's refused")
    await model.load()
    #expect(text(model, at) == "let b = 2", "back on another line")
}

// A comment left half-written: back on its line when the panel opens again.

private func files(_ lines: [String]) -> [FileDiff] {
    FileDiff.files(in: "diff --git a/x.ts b/x.ts\nnew file mode 100644\n--- /dev/null\n+++ b/x.ts\n@@ -0,0 +1,\(lines.count) @@\n" + lines.map { "+\($0)\n" }.joined())
}

@Test func aHalfWrittenCommentIsBackOnItsLine() throws {
    let before = files(["let a = 1", "}", "let b = 2", "}"])
    func left(on text: String, last: Bool = false) throws -> UnsentComment {
        let lines = before[0].lines
        let at = try #require(last ? lines.lastIndex { $0.text == text } : lines.firstIndex { $0.text == text })
        return UnsentComment(text: "why two?", file: "x.ts", index: at, line: lines[at])
    }
    func words(_ comment: UnsentComment, _ now: [FileDiff]) -> String? { comment.place(in: now).map { now[$0.file].lines[$0.line].text } }

    let b = try left(on: "let b = 2")
    #expect(words(b, before) == "let b = 2")
    #expect(words(b, files(["import x", "let a = 1", "}", "let b = 2", "}"])) == "let b = 2", "moved down by a new line")
    #expect(words(b, files(["let a = 1", "}", "let b = 3", "}"])) == nil, "it says something else now")
    #expect(words(b, []) == nil, "its file isn't among the changes any more")

    // Two lines read the same: right only while nothing moved, else it can't be told which.
    let brace = try left(on: "}", last: true)
    #expect(brace.place(in: before)?.line == brace.index)
    #expect(brace.place(in: files(["import x", "let a = 1", "}", "let b = 2", "}"])) == nil)
}
