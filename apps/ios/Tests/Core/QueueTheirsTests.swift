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

/// A host that lists what another session sent (`from`) where it came in the queue.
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
@Test func whatAnotherSessionSentKeepsItsPlaceInTheQueueNotAsYours() async throws {
    let api = APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: TheirsTransport(), credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c"))
    let queue = QueueModel(api: api, outbox: Outbox(), uid: "u1", key: "u1")
    await queue.load()
    // In the order they go in, theirs in its place; one whose `from` this app can't read is shown as yours.
    #expect(queue.items.map(\.id) == ["a", "e", "x"])
    #expect(queue.items.map { $0.from != nil } == [false, true, false])
    #expect(queue.items[1].from?.peek(queue.items[1].text) == "Latest reply: PR is up.")
    #expect(!queue.onlyTheirs)
    #expect(!queue.isEmpty)
    #expect(queue.steerFirst())
}
