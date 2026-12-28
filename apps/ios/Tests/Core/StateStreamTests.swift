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

/// A host without a live stream, which answers each poll when the test says so and with what it says.
private final class SlowHost: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var polls: [CheckedContinuation<Data, any Error>?] = []
    var asked: Int { lock.withLock { polls.count } }
    func answer(_ poll: Int, _ uids: [String]) {
        let windows = uids.map { #"{"id":"@\#($0)","uid":"\#($0)","name":"\#($0)","title":"\#($0)","statusSource":"hook","project":"app","projectPath":"~/code/app","status":"idle","activity":1,"agent":"claude"}"# }
        take(poll)?.resume(returning: Data(#"{"api":28,"hostname":"box","windows":[\#(windows.joined(separator: ","))],"history":[]}"#.utf8))
    }
    func lose(_ poll: Int) { take(poll)?.resume(throwing: URLError(.networkConnectionLost)) }
    private func take(_ poll: Int) -> CheckedContinuation<Data, any Error>? { lock.withLock { let waiting = polls[poll]; polls[poll] = nil; return waiting } }
    func end() { for poll in 0..<asked { lose(poll) } }

    // The answer comes though nobody waits for it any more, as one does that was there before the cancel.
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let data = try await withCheckedThrowingContinuation { waiting in lock.withLock { polls.append(waiting) } }
        return (data, HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
    func upload(for request: URLRequest, body: UploadBody, progress: @escaping @Sendable (Double) -> Void) async throws -> (Data, HTTPURLResponse) { try await data(for: request) }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.cannotConnectToHost) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

// Asked again (pulled to refresh, back in the foreground) while an earlier poll was out: its answer came last and was shown over the
// newer one, until the next poll. No later poll is answered here, so nothing puts it right.
@Test(arguments: [false, true])
func anEarlierPollsAnswerIsNotShownOverALaterOnes(lost: Bool) async throws {
    let host = SlowHost()
    let stream = StateStream(api: APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c")))
    func soon(_ what: Comment, _ done: () async -> Bool) async {
        for _ in 0..<1000 { if await done() { return }; try? await Task.sleep(for: .milliseconds(10)) }
        Issue.record(what)
    }
    func shown() async -> [String]? { await stream.current.state?.windows.map(\.uid) }
    await stream.start()
    await soon("asked") { host.asked == 1 }
    await stream.resync()
    await soon("asked again") { host.asked == 2 }
    host.answer(1, ["a", "new"])
    await soon("the newer one is shown") { await shown() == ["a", "new"] }

    if lost { host.lose(0) } else { host.answer(0, ["a"]) }
    for _ in 0..<50 {
        try await Task.sleep(for: .milliseconds(10))
        guard await shown() == ["a", "new"], case .polling = await stream.current.phase else { break }
    }
    #expect(await shown() == ["a", "new"])
    if case .polling = await stream.current.phase {} else { Issue.record("said to be \(await stream.current.phase)") }
    await stream.stop()
    host.end()
}

/// A host whose stream says what the test says, each connection its own.
private final class SpokenStream: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var streams: [AsyncThrowingStream<Data, any Error>.Continuation] = []
    var connections: Int { lock.withLock { streams.count } }
    func say(_ connection: Int, _ event: String, _ data: String) { _ = lock.withLock { streams[connection] }.yield(Data("event: \(event)\ndata: \(data)\n\n".utf8)) }
    func drop(_ connection: Int) { lock.withLock { streams[connection] }.finish(throwing: URLError(.networkConnectionLost)) }
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) { throw URLError(.cannotConnectToHost) }
    func upload(for request: URLRequest, body: UploadBody, progress: @escaping @Sendable (Double) -> Void) async throws -> (Data, HTTPURLResponse) { try await data(for: request) }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) {
        let (stream, continuation) = AsyncThrowingStream<Data, any Error>.makeStream()
        lock.withLock { streams.append(continuation) }
        return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, stream)
    }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

// Back in the foreground the last state stays on screen while the stream is taken up again, and still says "live".
@MainActor
@Test func aStateIsCurrentOnlyOnceTheStreamItCameOnHasSaidIt() async throws {
    let host = SpokenStream()
    let api = APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c"))
    let clock = HeldClock(), began = ContinuousClock.now
    let hub = HubStore(api: api, source: { StateStream(api: $0, clock: { began + clock.now.offset }) })
    let state = #"{"api":28,"hostname":"box","windows":[{"id":"@a","uid":"a","name":"a","title":"a","statusSource":"hook","project":"app","projectPath":"~/code/app","status":"busy","activity":1,"agent":"claude"}],"history":[]}"#
    #expect(!hub.isCurrent(host: nil), "just opened")
    hub.start()
    defer { hub.stop() }
    try await comes("a stream") { host.connections == 1 }
    host.say(0, "state", state)
    try await comes("its state") { hub.isCurrent(host: nil) }

    let answered = hub.lastUpdated
    hub.resync()
    try await comes("taken up again") { !hub.isCurrent(host: nil) && host.connections == 2 }
    #expect(hub.lastUpdated == answered, "the host hasn't said a thing yet: pulled to refresh, it still turns")
    #expect(hub.row("a")?.dto.status == .busy && hub.phase == .live, "on screen it stays as it was")
    host.say(1, "state", state)
    try await comes("said again, the same") { hub.isCurrent(host: nil) }

    clock.advance(by: .seconds(19))
    #expect(hub.isCurrent(host: nil), "its ping may still come")
    clock.advance(by: .seconds(2))
    #expect(!hub.isCurrent(host: nil), "quiet past its ping")
    host.say(1, "ping", #"{"every":15000}"#)
    try await comes("only quiet") { hub.isCurrent(host: nil) }

    // Away for a moment: doubtful from the going on, though the old stream says more, until one asked for since has said it.
    hub.rest()
    try await comes("put away") { !hub.isCurrent(host: nil) }
    host.say(1, "state", state.replacingOccurrences(of: "busy", with: "idle"))
    try await comes("what it still says is shown") { hub.row("a")?.dto.status == .idle }
    #expect(!hub.isCurrent(host: nil))
    hub.wake()
    try await comes("a stream asked for since") { host.connections == 3 }
    #expect(!hub.isCurrent(host: nil))
    host.say(2, "state", state)
    try await comes("back") { hub.isCurrent(host: nil) }

    host.drop(2)
    try await comes("lost") { !hub.isCurrent(host: nil) }
}

// Each comes to the stream in a task of its own, the going sometimes after the coming back: doubtful from then on.
@MainActor
@Test func aGoingAwayHeardOfAfterTheComingBackChangesNothing() async throws {
    let host = SpokenStream()
    // Held, its stream counts as just asked for: past 3 seconds, coming back takes up another, and is doubtful rightly.
    let clock = HeldClock(), began = ContinuousClock.now
    let stream = StateStream(api: APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c")), clock: { began + clock.now.offset })
    func say(_ name: String) async throws {
        host.say(host.connections - 1, "state", #"{"api":28,"hostname":"\#(name)","windows":[],"history":[]}"#)
        try await comes(name) { await stream.current.state?.hostname == name }
    }
    await stream.start()
    try await comes("a stream") { host.connections == 1 }
    try await say("before")
    #expect(await !stream.current.isDoubtful)

    await stream.wake(2)
    await stream.rest(1)
    #expect(await !stream.current.isDoubtful, "it's in front")
    try await say("after")
    #expect(await !stream.current.isDoubtful)

    // The same the other way: away for the second time, and the first coming back only now.
    await stream.rest(5)
    await stream.wake(4)
    #expect(await stream.current.isDoubtful, "it's away")
    try await say("away")
    #expect(await stream.current.isDoubtful)
    await stream.stop()
}
