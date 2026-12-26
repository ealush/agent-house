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
