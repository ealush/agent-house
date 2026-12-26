#if !SWIFT_PACKAGE && canImport(UIKit)
import Foundation
import Testing
import UIKit
@testable import AgentHubNative

// What the message box sends the host when a key that just did something is pressed again, in the
// empty box, while the agent works (`SpentKey`).

/// A host with one message queued, that remembers what would end the turn.
private final class WorkingHost: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var taken: [String] = []
    var stops: [String] { lock.withLock { taken } }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let path = request.url?.path ?? ""
        if let stop = ["interrupt", "send-now"].first(where: path.hasSuffix) { lock.withLock { taken.append(stop) } }
        let body = path.hasSuffix("/queue") && request.httpMethod == "GET" ? #"[{"id":"a","text":"Then the headings","enter":true,"at":1}]"# : #"{"ok":true}"#
        return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.unsupportedURL) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

/// A session whose agent works, with an empty message box.
@MainActor
private func atWork(_ host: WorkingHost) async throws -> (SessionModel, ComposerTextField.Coordinator) {
    let api = APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPad", client: DeviceDescriptor.newClientID()))
    let hub = HubStore(api: api)
    let json = #"{"api":28,"hostname":"box","windows":[{"id":"@1","uid":"s","name":"s","title":"Orbit notes","statusSource":"hook","project":"app","projectPath":"~/app","status":"busy","activity":1,"agent":"claude","feed":"claude","branch":"main"}],"history":[],"presets":[],"features":{}}"#
    let working = try JSONDecoder().decode(HubStateDTO.self, from: Data(json.utf8))
    hub.useCache(HubStore.StateCache(load: { working }, store: { _ in }))
    let session = SessionModel(key: "s", hub: hub, outbox: Outbox(), surface: .gui)
    await session.queue.load()
    let services = AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(),
        transport: host, device: DeviceDescriptor(name: "iPad", client: DeviceDescriptor.newClientID()), allowLoopback: true
    )
    let scene = SceneModel(sceneID: "working", app: AppModel(services: services))
    let box = ComposerTextField(composer: session.composer, role: .session(session), scene: scene)
    return (session, ComposerTextField.Coordinator(parent: box))
}

private let enter = KeyPress(hidUsage: 0x28, characters: "\r", modifiers: [])
private let escape = KeyPress(hidUsage: 0x29, characters: "", modifiers: [])

@MainActor
@Test(arguments: [(enter, "send-now"), (escape, "interrupt")])
func aKeyThatJustDidSomethingStopsNothingFromTheEmptyBox(_ key: KeyPress, _ stop: String) async throws {
    let host = WorkingHost()
    let (session, box) = try await atWork(host)
    #expect(session.working && !session.composer.isShell && session.composer.isEmpty && !session.queue.isEmpty)
    // The window hears each press before the box does (`SceneRootController.sawKeys`).
    let keys = SpentKey(), view = ComposerTextView(), start = ContinuousClock.now
    box.spent = keys
    func press(at seconds: Double) {
        keys.down(key.hidUsage, at: start + .seconds(seconds))
        _ = box.handle(key, in: view)
    }
    // It sent, or closed a sheet, then came again: held, then pressed twice.
    keys.down(key.hidUsage, at: start)
    for repeats in [0.4, 0.5, 0.9] { press(at: repeats) }
    keys.up(key.hidUsage)
    press(at: 1.2)
    keys.up(key.hidUsage)
    try await Task.sleep(for: .milliseconds(200))
    #expect(host.stops.isEmpty, "stopped by the key that had just done something else")
    // On purpose, later.
    keys.down(key.hidUsage, at: start + .seconds(20))
    _ = box.handle(key, in: view)
    keys.up(key.hidUsage)
    try await Task.sleep(for: .milliseconds(200))
    #expect(host.stops == [stop])
}
#endif
