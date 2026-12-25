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

/// A host that can't be reached until it's `up`, and then has nothing.
private final class LostHost: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var isUp = false
    var up: Bool {
        get { lock.withLock { isUp } }
        set { lock.withLock { isUp = newValue } }
    }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        guard up else { throw URLError(.cannotConnectToHost) }
        let path = request.url!.path
        let body = path.hasSuffix("/state") ? #"{"api":28,"hostname":"desk","windows":[]}"# : "[]"
        return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) {
        guard up else { throw URLError(.cannotConnectToHost) }
        let (stream, out) = AsyncThrowingStream<Data, any Error>.makeStream()
        out.yield(Data("event: state\ndata: {\"api\":28,\"hostname\":\"desk\",\"windows\":[]}\n\n".utf8))
        return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "text/event-stream"])!, stream)
    }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

@MainActor private func client(_ host: LostHost) -> APIClient {
    APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPad", client: "c"))
}

@MainActor private func eventually(_ what: String, _ done: () -> Bool) async throws {
    for _ in 0..<500 where !done() { try await Task.sleep(for: .milliseconds(10)) }
    #expect(done(), "\(what)")
}

@MainActor
@Test func aHostThatCantBeAskedIsNotAnEmptyOne() async throws {
    let host = LostHost(), hub = HubStore(api: client(host))
    #expect(hub.awaitingState && !hub.unreached, "not asked yet")
    hub.start()
    defer { hub.stop() }
    try await eventually("the host is lost") { hub.phase.isLost }
    #expect(hub.unreached && !hub.awaitingState && hub.rows.isEmpty)

    // It answers, with no sessions: now there are none.
    host.up = true
    hub.resync()
    try await eventually("the host answers") { hub.hostname != nil }
    #expect(!hub.unreached && !hub.awaitingState && hub.rows.isEmpty)
}

@MainActor
@Test func aListKeptFromLastTimeIsShownWhileTheHostIsLost() async throws {
    let host = LostHost(), hub = HubStore(api: client(host))
    let kept = try JSONDecoder().decode(HubStateDTO.self, from: Data(#"{"api":28,"hostname":"desk","windows":[]}"#.utf8))
    hub.useCache(HubStore.StateCache(load: { kept }, store: { _ in }))
    hub.start()
    defer { hub.stop() }
    try await eventually("the host is lost") { hub.phase.isLost }
    #expect(!hub.unreached)
}

@MainActor
@Test func reviewAndASpacesTasksAreEmptyOnlyOnceRead() async throws {
    let host = LostHost(), api = client(host)
    let review = ReviewModel(api: api), space = SpacePortalModel()
    await review.loadList()
    await space.loadTasks(api: api, space: "Harbor")
    #expect(review.stacks.isEmpty && !review.listRead && review.error != nil)
    #expect(space.tasks.isEmpty && !space.tasksRead && space.taskError != nil)
    space.reset()
    #expect(!space.tasksRead)
}
