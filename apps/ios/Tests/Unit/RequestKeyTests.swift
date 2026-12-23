#if !SWIFT_PACKAGE && canImport(UIKit)
import Foundation
import Testing
import UIKit
@testable import AgentHubNative

// A key pressed as an agent's request appears must not answer it: what the message box and the
// approve command send the host, with nothing of the rule itself (`AnswerGate`) named here.

/// A host that takes answers and remembers them.
private final class AskingHost: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var taken: [String] = []
    private var ids: [String?] = []
    var answers: [String] { lock.withLock { taken } }
    /// The request each answer said it was for.
    var prompts: [String?] { lock.withLock { ids } }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let path = request.url?.path ?? ""
        if path.hasSuffix("/answer") || path.hasSuffix("/choose") {
            let prompt = request.httpBody.flatMap { try? JSONDecoder().decode([String: String].self, from: $0) }?["prompt"]
            lock.withLock { taken.append(path); ids.append(prompt) }
        }
        return (Data("{}".utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.unsupportedURL) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

private func state(waiting: Bool, id: String = "a1") throws -> HubStateDTO {
    let ask = #","askId":"\#(id)","answerable":true,"ask":{"kind":"command","text":"./keys/rotate.sh","options":[{"key":"1","label":"Yes"},{"key":"2","label":"No"}]}"#
    let json = #"{"api":28,"hostname":"box","windows":[{"id":"@1","uid":"s","name":"s","title":"Rotate API keys","statusSource":"hook","project":"app","projectPath":"~/app","status":"\#(waiting ? "waiting" : "busy")","activity":1,"agent":"claude","feed":"claude","branch":"main"\#(waiting ? ask : "")}],"history":[],"presets":[],"features":{}}"#
    return try JSONDecoder().decode(HubStateDTO.self, from: Data(json.utf8))
}

/// A session whose agent has just asked to run a command, its message box empty (what it said has
/// just been sent).
@MainActor
private func justAsked(_ host: AskingHost) throws -> (SessionModel, ComposerTextField.Coordinator) {
    let api = APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPad", client: "c"))
    let hub = HubStore(api: api)
    let working = try state(waiting: false), waiting = try state(waiting: true)
    hub.useCache(HubStore.StateCache(load: { working }, store: { _ in }))
    let session = SessionModel(key: "s", hub: hub, outbox: Outbox(), surface: .gui)
    let services = AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(),
        transport: host, device: DeviceDescriptor(name: "iPad", client: DeviceDescriptor.newClientID()), allowLoopback: true
    )
    let scene = SceneModel(sceneID: "asked", app: AppModel(services: services))
    let box = ComposerTextField(composer: session.composer, role: .session(session), scene: scene)
    hub.useCache(HubStore.StateCache(load: { waiting }, store: { _ in }))
    return (session, ComposerTextField.Coordinator(parent: box))
}

private let enter = KeyPress(hidUsage: 0x28, characters: "\r", modifiers: [])
private let one = KeyPress(hidUsage: 0x1E, characters: "1", modifiers: [])

@MainActor
@Test(arguments: [enter, one])
func aKeyInAnEmptyBoxDoesNotAnswerARequestThatJustAppeared(_ key: KeyPress) async throws {
    let host = AskingHost()
    let (session, box) = try justAsked(host)
    #expect(session.row?.dto.status == .waiting)
    #expect(session.composer.isEmpty)
    // The Return that sent the message, held or pressed twice, comes again as the card appears.
    for _ in 0..<3 { _ = box.handle(key, in: ComposerTextView()) }
    try await Task.sleep(for: .milliseconds(200))
    #expect(host.answers.isEmpty, "answered before anyone could read it")
}

/// The next request arrives after the key went down and before its answer is on its way: the answer
/// says it's for the one that was on screen.
@MainActor
@Test(arguments: [enter, one])
func aKeysAnswerNamesTheRequestThatWasOnScreen(_ key: KeyPress) async throws {
    let host = AskingHost()
    let (session, box) = try justAsked(host)
    try await Task.sleep(for: .milliseconds(700))
    _ = box.handle(key, in: ComposerTextView())
    let next = try state(waiting: true, id: "a2")
    session.hub.useCache(HubStore.StateCache(load: { next }, store: { _ in }))
    #expect(session.row?.dto.askId == "a2")
    try await Task.sleep(for: .milliseconds(200))
    #expect(host.prompts == ["a1"])
}

/// The other half: once it has been up for a moment, a key still answers it.
@MainActor
@Test func aKeyPressedAfterReadingStillAnswers() async throws {
    let host = AskingHost()
    let (_, box) = try justAsked(host)
    _ = box.handle(enter, in: ComposerTextView())
    try await Task.sleep(for: .milliseconds(700))
    let before = host.answers.count
    _ = box.handle(enter, in: ComposerTextView())
    try await Task.sleep(for: .milliseconds(200))
    #expect(host.answers.count == before + 1)
}
#endif
