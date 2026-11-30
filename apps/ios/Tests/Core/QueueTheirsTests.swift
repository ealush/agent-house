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

/// A host that lists what another session sent (`from`) behind yours, as it queues them.
private struct TheirsTransport: HTTPTransport {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let url = request.url!
        let ok = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
        if url.path.hasSuffix("/queue"), request.httpMethod == "GET" {
            return (Data("""
            [{"id":"a","text":"Then merge it","enter":true,"at":1},
             {"id":"e","text":"Finished its turn.\\nLatest reply: PR is up.","enter":true,"at":2,
              "from":{"kind":"event","event":"idle","session":"w1","title":"Chips padding","agent":"claude"}},
             {"id":"x","text":"unreadable","enter":true,"at":3,"from":{"kind":7}}]
            """.utf8), ok)
        }
        return (Data(#"{"ok":true}"#.utf8), ok)
    }

    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { fatalError("not used") }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

@MainActor
@Test func whatAnotherSessionSentWaitsInItsOwnLaneNotAsYours() async throws {
    let api = APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: TheirsTransport(), credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c"))
    let queue = QueueModel(api: api, outbox: Outbox(), uid: "u1", key: "u1")
    await queue.load()
    // Yours (and one whose `from` this app can't read, shown as before) are Up next; theirs apart.
    #expect(queue.items.map(\.id) == ["a", "x"])
    #expect(queue.theirs.map(\.id) == ["e"])
    #expect(queue.theirs.first?.from?.peek(queue.theirs[0].text) == "Latest reply: PR is up.")
    #expect(!queue.isEmpty)
    // Empty Enter steers yours, never theirs.
    #expect(queue.steerFirst())
}
