#if !SWIFT_PACKAGE && canImport(UIKit)
import Foundation
import Testing
@testable import AgentHubNative

/// A host that lets the code in, knows the folder, and keeps whoever starts a session waiting until it says no.
private actor SlowHost: HTTPTransport {
    private var waiting: [CheckedContinuation<Void, Never>] = []
    private var refused = false
    private(set) var asked = 0
    func refuse() {
        refused = true
        waiting.forEach { $0.resume() }
        waiting = []
    }
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let path = request.url?.path ?? ""
        if path == "/api/windows", request.httpMethod == "POST" {
            asked += 1
            if !refused { await withCheckedContinuation { waiting.append($0) } }
            return answer(#"{"error":"No room for another session"}"#, 409, request)
        }
        let answers = [
            "/api/hello": #"{"ah":true,"hostname":"box","auth":true}"#,
            "/api/auth/native/enroll/options": #"{"challengeId":"c1","challenge":"abc","host":"\#(request.url?.host ?? "")"}"#,
            "/api/auth/native/enroll/verify": #"{"token":"t","sessionId":"s1","deviceId":"d1","expiresAt":4000000000,"idleHours":24}"#,
            "/api/dir": #"{"state":"dir","root":"~","git":true,"hasHead":true}"#,
        ]
        return answer(answers[path] ?? "{}", answers[path] == nil ? 404 : 200, request)
    }
    private func answer(_ body: String, _ status: Int, _ request: URLRequest) -> (Data, HTTPURLResponse) {
        (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.cannotConnectToHost) }
    nonisolated func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

/// A first message on its way, the next New Session begun behind it, and then the first doesn't start: both keep their words.
@Test @MainActor
func aNewSessionBegunWhileAnotherStartsHasABoxOfItsOwn() async throws {
    let host = SlowHost()
    let scene = SceneModel(sceneID: "new", app: AppModel(services: AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(), transport: host,
        device: DeviceDescriptor(name: "iPhone", client: DeviceDescriptor.newClientID()), allowLoopback: true
    )))
    try await scene.app.pair(address: "https://box.example.ts.net", code: "ABCDE-FGHIJ", label: "iPhone", moved: { scene.useAccount($0.origin) }, later: {})
    let hub = try #require(scene.hub)
    let state = try JSONDecoder().decode(HubStateDTO.self, from: Data(
        #"{"api":28,"hostname":"box","windows":[],"history":[],"sessions":[],"defaultSession":"main","presets":[{"id":"claude","name":"Claude","command":"claude","available":true}],"features":{}}"#.utf8))
    hub.useCache(HubStore.StateCache(load: { state }, store: { _ in }))

    let first = NewSessionDraft(scene: scene, context: SceneModel.NewSessionContext(cwd: "~/app"))
    await first.load()
    // Known from a live host only.
    first.newTmux = "main"
    first.text = "Fix the login page"
    try #require(first.canStart, "\(String(describing: first.preset)) \(first.cwd) \(first.dirProblem ?? "")")
    let starting = Task { await first.start(animated: false) }
    for _ in 0..<300 where await host.asked == 0 { try await Task.sleep(for: .milliseconds(10)) }
    try #require(await host.asked == 1)

    let next = NewSessionDraft(scene: scene, context: SceneModel.NewSessionContext(cwd: "~/app"))
    await next.load()
    #expect(next.text.isEmpty)
    #expect(next.box !== first.box)
    next.text = "And the footer"
    await host.refuse()
    await starting.value
    #expect(first.text == "Fix the login page")
    #expect(next.text == "And the footer")
}
#endif
