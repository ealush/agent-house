#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

/// A host that lets the code in, and can't look at a folder for a while. A request that's called off ends there, as over the network.
private actor TroubledHost: HTTPTransport {
    private var trouble = false
    /// Its state doesn't come: this device has just begun to ask.
    private var silent: Bool
    /// A project's setup as it stands there.
    private let stands: String
    init(silent: Bool = false, stands: String = #""state":"none","proposal":null"#) { (self.silent, self.stands) = (silent, stands) }
    private(set) var (looks, started) = (0, 0)
    /// The tmux session the last start asked for.
    private(set) var session: String?
    func speak() { silent = false }
    func trouble(_ now: Bool) { trouble = now }
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        try Task.checkCancellation()
        switch request.url?.path ?? "" {
        case "/api/hello": return answer(#"{"ah":true,"hostname":"box","auth":true}"#, 200, request)
        case "/api/auth/native/enroll/options": return answer(#"{"challengeId":"c1","challenge":"abc","host":"\#(request.url?.host ?? "")"}"#, 200, request)
        case "/api/auth/native/enroll/verify": return answer(#"{"token":"t","sessionId":"s1","deviceId":"d1","expiresAt":4000000000,"idleHours":24}"#, 200, request)
        case "/api/windows" where request.httpMethod == "POST":
            started += 1
            session = (request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any])?["session"] as? String
            return answer(#"{"error":"No room for another session"}"#, 409, request)
        case "/api/dir":
            looks += 1
            return trouble ? answer(#"{"error":"git took too long"}"#, 500, request) : answer(#"{"state":"dir","root":"~","git":true,"hasHead":true}"#, 200, request)
        case "/api/checkouts/setup":
            return answer(#"{"project":{"name":"harbor","path":"/code/harbor"},"trusted":true,"another":false,\#(stands),"command":null,"files":[],"at":null,"by":null,"was":null,"env":null,"wasEnv":null,"suggestion":null,"offered":[]}"#, 200, request)
        default: return answer("{}", 404, request)
        }
    }
    private func answer(_ body: String, _ status: Int, _ request: URLRequest) -> (Data, HTTPURLResponse) {
        (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }
    /// What it can do comes with its state.
    static let state = #"{"api":28,"hostname":"box","windows":[],"history":[],"sessions":[],"defaultSession":"main","presets":[{"id":"claude","name":"Claude","command":"claude","available":true},{"id":"shell","name":"Shell","command":"","available":true}],"features":{"checkouts":1,"checkoutSetup":2}}"#
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) {
        guard request.url?.path == "/api/events", !silent else { throw URLError(.cannotConnectToHost) }
        return (answer("", 200, request).1, AsyncThrowingStream { $0.yield(Data("event: state\ndata: \(Self.state)\n\n".utf8)) })
    }
    nonisolated func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

@MainActor
private func paired(_ host: TroubledHost) async throws -> (scene: SceneModel, hub: HubStore) {
    let scene = SceneModel(sceneID: "unread", app: AppModel(services: AppServices(
        database: try AppDatabase(directory: testFolder.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(), transport: host,
        device: DeviceDescriptor(name: "iPhone", client: DeviceDescriptor.newClientID()), allowLoopback: true
    )))
    try await scene.app.pair(address: "https://box.example.ts.net", code: "ABCDE-FGHIJ", label: "iPhone", moved: { scene.useAccount($0.origin) }, later: {})
    return (scene, try #require(scene.hub))
}

/// Opened right after the app, New Session took its host for one without setups: nothing was asked, and nothing said.
@Test @MainActor
func whatAProjectAsksIsSaidBeforeItsHostsStateIsHere() async throws {
    let host = TroubledHost(silent: true, stands: #""state":"ask","proposal":{"id":"p1","line":"make deps","drawn":[{"text":"make deps"}],"secret":false}"#)
    let (scene, hub) = try await paired(host)
    let kept = try JSONDecoder().decode(HubStateDTO.self, from: Data(TroubledHost.state.utf8))
    hub.useCache(HubStore.StateCache(load: { kept }, store: { _ in }))
    let draft = NewSessionDraft(scene: scene, context: SceneModel.NewSessionContext(cwd: "~/harbor"))
    await draft.load()
    draft.newTmux = "main"
    draft.text = "Fix the login page"
    #expect(hub.hub.state == nil && draft.setupHere?.state == .ask)
    // Send pressed at once in another project: it stops there for the question, as it does later.
    draft.choose(folder: "~/tide")
    await draft.start(animated: false)
    #expect(await host.started == 0)
    #expect(draft.sendSays == "Start Without Setup" && draft.text == "Fix the login page")
}

/// Opened before its host's state was here, New Session had no tmux session to start in, and Send stayed off for good.
@Test @MainActor
func sendComesOnOnceItsHostsStateIsHere() async throws {
    let host = TroubledHost(silent: true)
    let (scene, hub) = try await paired(host)
    let kept = try JSONDecoder().decode(HubStateDTO.self, from: Data(TroubledHost.state.utf8))
    hub.useCache(HubStore.StateCache(load: { kept }, store: { _ in }))
    let draft = NewSessionDraft(scene: scene, context: SceneModel.NewSessionContext(cwd: "~/harbor"))
    await draft.load()
    draft.text = "Fix the login page"
    try #require(hub.hub.state == nil && !draft.canStart)
    await host.speak()
    for _ in 0..<3000 where hub.hub.state == nil { try await Task.sleep(for: .milliseconds(10)) }
    try #require(hub.hub.state != nil)
    #expect(draft.canStart)
    await draft.start(animated: false)
    #expect(await host.started == 1)
    #expect(await host.session == "main")
}

/// The same in the sheet that a pane beside another opens: Start stayed off.
@Test @MainActor
func startComesOnInTheSheetOnceItsHostsStateIsHere() async throws {
    let host = TroubledHost(silent: true)
    let (scene, hub) = try await paired(host)
    let kept = try JSONDecoder().decode(HubStateDTO.self, from: Data(TroubledHost.state.utf8))
    hub.useCache(HubStore.StateCache(load: { kept }, store: { _ in }))
    let window = UIWindow(windowScene: try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first))
    window.rootViewController = UIHostingController(rootView: NewSessionSheet(scene: scene, context: SceneModel.NewSessionContext(cwd: "~/harbor")))
    window.makeKeyAndVisible()
    defer { window.isHidden = true }
    func start(_ page: UIViewController) -> UIBarButtonItem? {
        (page as? UINavigationController)?.topViewController?.navigationItem.trailingItemGroups.flatMap(\.barButtonItems).last ?? page.children.lazy.compactMap(start).first
    }
    let root = try #require(window.rootViewController)
    // Its folder is looked at: all there is to know without the state.
    for _ in 0..<1000 where await host.looks == 0 || start(root) == nil { try await Task.sleep(for: .milliseconds(10)) }
    try #require(hub.hub.state == nil && start(root)?.isEnabled == false)
    await host.speak()
    for _ in 0..<3000 where hub.hub.state == nil { try await Task.sleep(for: .milliseconds(10)) }
    try #require(hub.hub.state != nil)
    for _ in 0..<500 where start(root)?.isEnabled != true { try await Task.sleep(for: .milliseconds(10)) }
    #expect(start(root)?.isEnabled == true)
}

/// New Session showed nothing about the project's setup when the look at its folder failed, which reads as "it has none".
@Test @MainActor
func aFolderNewSessionCannotLookAtIsSaidWithTryAgain() async throws {
    let host = TroubledHost()
    let (scene, hub) = try await paired(host)
    for _ in 0..<500 where hub.hub.state == nil { try await Task.sleep(for: .milliseconds(10)) }
    try #require(hub.setsUp(host: nil, machine: nil))
    let unread = "This folder couldn’t be looked at just now, so its project’s setup isn’t known."

    await host.trouble(true)
    let draft = NewSessionDraft(scene: scene, context: SceneModel.NewSessionContext(cwd: "~/harbor"))
    await draft.load()
    draft.newTmux = "main"
    draft.text = "Fix the login page"
    #expect(draft.setupUnread == unread && draft.setupHere == nil && draft.sendSays == nil)
    // Only where a new session gets a checkout of its own.
    draft.worktree = false
    #expect(draft.setupUnread == nil)
    draft.worktree = true
    // Try Again, which fails anew; then by itself, and with it what its setup is.
    let before = await host.looks
    await draft.readSetupAgain()
    #expect(await host.looks == before + 1)
    #expect(draft.setupUnread == unread)
    await host.trouble(false)
    // The folder's warning clears before the separate setup request returns. Wait for both answers.
    for _ in 0..<900 where draft.setupUnread != nil || draft.setupHere?.state != CheckoutSetupDTO.Stand.none { try await Task.sleep(for: .milliseconds(10)) }
    #expect(draft.setupUnread == nil && draft.setupHere?.state == CheckoutSetupDTO.Stand.none)

    // Send pressed before that line stood there: said once, nothing started, the words stay; the next press goes.
    await host.trouble(true)
    draft.choose(folder: "~/tide")
    try #require(draft.canStart, "\(draft.dirProblem ?? "")")
    #expect(draft.setupUnread == nil)
    await draft.start(animated: false)
    #expect(await host.started == 0)
    #expect(draft.sendSays == "Start Anyway" && draft.setupUnread == unread && draft.text == "Fix the login page")
    // The second of two quick taps was for what Send said before.
    await draft.start(animated: false)
    #expect(await host.started == 0)
    try await Task.sleep(for: .seconds(1.1))
    await draft.start(animated: false)
    #expect(await host.started == 1)

    // It's answered after all: that nothing began is still said, nothing starts by itself, and the next press goes.
    draft.choose(folder: "~/quay")
    await draft.start(animated: false)
    #expect(draft.sendSays == "Start Anyway" && draft.notStarted)
    await host.trouble(false)
    for _ in 0..<900 where draft.setupHere == nil { try await Task.sleep(for: .milliseconds(10)) }
    #expect(draft.setupHere?.state == CheckoutSetupDTO.Stand.none && draft.sendSays == nil && draft.notStarted)
    // One that came just as Send changed was for what it said before.
    await draft.start(animated: false)
    #expect(await host.started == 1)
    #expect(draft.notStarted)
    try await Task.sleep(for: .seconds(1.1))
    await draft.start(animated: false)
    #expect(await host.started == 2)
    #expect(!draft.notStarted)
    await host.trouble(true)

    // With the line in sight already, the first press goes.
    draft.choose(folder: "~/lamps")
    for _ in 0..<300 where draft.setupUnread == nil { try await Task.sleep(for: .milliseconds(10)) }
    #expect(draft.sendSays == nil)
    await draft.start(animated: false)
    #expect(await host.started == 3)

    // Where the setup's page was a moment ago, a tap was for its Save.
    draft.setupPageWent()
    await draft.start(animated: false)
    #expect(await host.started == 3)
    try await Task.sleep(for: .seconds(1.1))
    await draft.start(animated: false)
    #expect(await host.started == 4)
}
#endif
