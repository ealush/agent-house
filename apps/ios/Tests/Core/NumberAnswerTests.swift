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

// "2" and Send answers the request it was written for, by its name, and no other.

private actor Heard {
    private(set) var sent: [[String: String]] = []
    func take(_ body: [String: String]) { sent.append(body) }
}

private struct NamingHost: HTTPTransport {
    let heard: Heard

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let ok = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
        guard request.url!.path.hasSuffix("/send") else { return (Data(#"{"draft":null}"#.utf8), ok) }
        let body = try JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: Any] ?? [:]
        await heard.take(body.compactMapValues { $0 as? String })
        return (Data(#"{"outcome":"delivered","windowId":"@1","resumed":false,"queued":0}"#.utf8), ok)
    }

    func upload(for request: URLRequest, body: UploadBody, progress: @escaping @Sendable (Double) -> Void) async throws -> (Data, HTTPURLResponse) { fatalError("not used") }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { fatalError("not used") }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

@MainActor
private func box(_ heard: Heard) -> ComposerModel {
    let api = APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: NamingHost(heard: heard), credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c"))
    let box = ComposerModel(api: api, outbox: Outbox(), key: "u1", uid: "u1", isShell: false, draftDebounce: .seconds(3600))
    box.choosing = { $0 == "1" || $0 == "2" }
    return box
}

@MainActor
@Test func aNumberNamesTheRequestItWasWrittenFor() async {
    let heard = Heard(), box = box(heard)
    box.request = { "a1" }
    box.text = "2"
    #expect(box.submit(working: false))
    await box.settle()
    #expect(await heard.sent.map { $0["prompt"] } == ["a1"])
}

@MainActor
@Test func aNumberWrittenForTheRequestBeforeStaysInTheBox() async {
    let heard = Heard(), box = box(heard)
    var asks = "a1"
    box.request = { asks }
    box.text = "1"
    asks = "a2"
    #expect(!box.submit(working: false) && box.text == "1")
    // Read by now, and sent again: it's for the one that's there.
    #expect(box.submit(working: false))
    await box.settle()
    #expect(await heard.sent.map { $0["prompt"] } == ["a2"])
}

@MainActor
@Test func aNumberDoesntAnswerWhatIsOutOfSight() async {
    let heard = Heard(), box = box(heard)
    box.request = { "a1" }
    box.mayChoose = { _ in false }
    box.text = "1"
    #expect(!box.submit(working: false) && box.text == "1")
    // Words are a message: they wait for the picker.
    box.text = "and run the tests"
    #expect(box.submit(working: false))
    await box.settle()
    #expect(await heard.sent.map { $0["text"] } == ["and run the tests"])
}
