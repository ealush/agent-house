#if !SWIFT_PACKAGE && canImport(UIKit)
import Foundation
import Testing
@testable import AgentHubNative

/// A host whose git gives no answer for a while: a session that would get a checkout of its own isn't started there.
private actor QuietGitHost: HTTPTransport {
    private var quiet = true
    /// What each start asked about its worktree: "-" where it left that to the host.
    private(set) var asked: [String] = []
    func answers() { quiet = false }
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        switch request.url?.path ?? "" {
        case "/api/hello": return answer(#"{"ah":true,"hostname":"box","auth":true}"#, 200, request)
        case "/api/auth/native/enroll/options": return answer(#"{"challengeId":"c1","challenge":"abc","host":"\#(request.url?.host ?? "")"}"#, 200, request)
        case "/api/auth/native/enroll/verify": return answer(#"{"token":"t","sessionId":"s1","deviceId":"d1","expiresAt":4000000000,"idleHours":24}"#, 200, request)
        case "/api/dir": return answer(#"{"state":"dir","root":"~","git":true,"hasHead":true}"#, 200, request)
        case "/api/windows" where request.httpMethod == "POST":
            let body = (request.httpBody).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
            let own = body["worktree"] as? Bool
            asked.append(own.map { "\($0)" } ?? "-")
            if quiet, own != false { return answer(#"{"error":"Git didn’t answer","code":"git_unanswered"}"#, 503, request) }
            return answer(#"{"error":"No room for another session"}"#, 409, request)
        default: return answer("{}", 404, request)
        }
    }
    private func answer(_ body: String, _ status: Int, _ request: URLRequest) -> (Data, HTTPURLResponse) {
        (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.cannotConnectToHost) }
    nonisolated func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

/// The words stay, it's said under the folder, and the project's own folder is your own press.
@Test @MainActor
func aStartGitDoesNotAnswerForOffersBothWaysOn() async throws {
    let host = QuietGitHost()
    let scene = SceneModel(sceneID: "quiet", app: AppModel(services: AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(), transport: host,
        device: DeviceDescriptor(name: "iPhone", client: DeviceDescriptor.newClientID()), allowLoopback: true
    )))
    try await scene.app.pair(address: "https://box.example.ts.net", code: "ABCDE-FGHIJ", label: "iPhone", moved: { scene.useAccount($0.origin) }, later: {})
    let hub = try #require(scene.hub)
    let state = try JSONDecoder().decode(HubStateDTO.self, from: Data(
        #"{"api":28,"hostname":"box","windows":[],"history":[],"sessions":[],"defaultSession":"main","presets":[{"id":"claude","name":"Claude","command":"claude","available":true}],"features":{"checkouts":1}}"#.utf8))
    hub.useCache(HubStore.StateCache(load: { state }, store: { _ in }))
    let draft = NewSessionDraft(scene: scene, context: SceneModel.NewSessionContext(cwd: "~/harbor"))
    await draft.load()
    draft.newTmux = "main"
    draft.text = "Fix the login page"
    let before = scene.toasts.count
    // Only what was kept of the host is here yet, and it says enough.
    #expect(hub.hub.state == nil && draft.worktree)

    await draft.start(animated: false)
    #expect(draft.gitUnanswered && draft.text == "Fix the login page" && scene.toasts.count == before, "said there, not twice")
    // Another folder: nothing of the former one's.
    draft.choose(folder: "~/tide")
    #expect(!draft.gitUnanswered)
    draft.choose(folder: "~/harbor")
    // Try Again asks for the same; it answers by now, and what's refused then is another matter.
    await host.answers()
    await draft.start(animated: false)
    #expect(!draft.gitUnanswered && scene.toasts.count > before)
    await draft.startInTheFolder(animated: false)
    #expect(await host.asked == ["-", "-", "false"])
}
#endif
