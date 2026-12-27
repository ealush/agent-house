#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

/// A host that takes every request, or none.
private struct Answers: HTTPTransport {
    let takes: Bool
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        guard takes, let url = request.url, let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "application/json"]) else { throw URLError(.notConnectedToInternet) }
        return (Data("{}".utf8), response)
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.notConnectedToInternet) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

@MainActor
private func window(takes: Bool = false) throws -> SceneModel {
    let origin = "https://studio.example.ts.net"
    let database = try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString))
    let vault = CredentialVault(store: MemorySecretStore())
    try AccountRepository(database: database).save(Account(origin: origin, hostname: "studio", deviceId: "d", label: "phone", enrolledAt: 0, lastUsedAt: 0))
    try vault.save(NativeCredential(token: "t", sessionId: "s", deviceId: "d", expiresAt: 4_000_000_000_000, idleHours: 720), origin: origin)
    let scene = SceneModel(sceneID: "nudges", app: AppModel(services: AppServices(
        database: database, vault: vault, keys: MemoryDeviceKeyStore(), transport: Answers(takes: takes), device: DeviceDescriptor(name: "phone", client: "c"), allowLoopback: true
    )))
    scene.useAccount(origin)
    return scene
}

private func rows(_ status: String, _ keys: [String] = ["a", "b", "c"]) throws -> [SessionRow] {
    try keys.map { key in
        let object: [String: Any] = ["id": "%\(key)", "uid": key, "name": "Users latency", "title": "Users latency", "statusSource": "hook", "project": "orbit", "projectPath": "/p/orbit", "status": status, "command": "node", "agent": "claude"]
        return SessionRow(key: key, host: "studio", isLocal: true, dto: try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: object)))
    }
}

/// The notices as the app shows them, and the room they take of the screen: where a touch is theirs.
@MainActor
private struct Shown {
    let scene: SceneModel, targets = OverlayTargets(), window: UIWindow

    init(_ scene: SceneModel) throws {
        self.scene = scene
        scene.narrow = true
        window = UIWindow(windowScene: try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first))
        window.rootViewController = UIHostingController(rootView: NudgeStack(scene: scene, targets: targets).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top))
        window.isHidden = false
    }

    var height: Int { (0..<Int(window.bounds.height)).count { targets.contains(CGPoint(x: window.bounds.midX, y: CGFloat($0))) } }
    func still() async throws { try await Task.sleep(for: .milliseconds(900)) }
}

/// Three that finish at once cover no more of the page than one does, but for the edges under it.
@Test @MainActor
func threeNoticesTakeOneCardsRoom() async throws {
    let one = try Shown(window())
    defer { one.window.isHidden = true }
    one.scene.notice(try rows("busy", ["a"]))
    one.scene.notice(try rows("waiting", ["a"]))
    try await one.still()
    let three = try Shown(window())
    defer { three.window.isHidden = true }
    three.scene.notice(try rows("busy"))
    three.scene.notice(try rows("waiting"))
    try await three.still()
    #expect(three.scene.nudges.count == 3)
    #expect(one.height > 40, "it was seen: \(one.height)")
    #expect(three.height > one.height && three.height <= one.height + 20, "one takes \(one.height), three \(three.height)")
}

/// Three that finish after it don't push out the one that needs you.
@Test @MainActor
func whatFinishedNeverPushesOutWhatNeedsYou() throws {
    let scene = try window(), start = Date()
    let asks = try rows("waiting", ["a"]), done = ["b", "c", "d"]
    scene.notice(try rows("busy", ["a"] + done), at: start)
    scene.notice(asks + (try rows("attention", done)), at: start.addingTimeInterval(1))
    scene.notice(asks + (try rows("attention", done)), at: start.addingTimeInterval(32))
    #expect(scene.nudges.count >= 3 && scene.nudges.prefix(3).contains { $0.key == "a" }, "\(scene.nudges.map(\.key))")
}

/// Fanned out, a touch beside the cards is the overlay's: it folds them, and what's under it (an answer,
/// maybe) hears nothing. Folded, every touch beside the card goes through to the page.
@Test @MainActor
func onlyWhileFannedIsATouchElsewhereTheNoticesOwn() async throws {
    let scene = try window()
    scene.show(.review(ReviewRoute()))
    let screen = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let before = Set(screen.windows.map(ObjectIdentifier.init))
    let page = UIWindow(windowScene: screen)
    page.rootViewController = SceneRootController(scene: scene)
    page.makeKeyAndVisible()
    defer { page.isHidden = true }
    try await Task.sleep(for: .seconds(1))
    scene.notice(try rows("busy"))
    scene.notice(try rows("waiting"))
    try await Task.sleep(for: .milliseconds(1200))
    #expect(scene.nudges.count == 3)
    #expect(!scene.narrow || scene.tabBarTop != nil, "a list too long for the screen ends above the tabs")
    let overlays = screen.windows.filter { !before.contains(ObjectIdentifier($0)) && String(describing: type(of: $0)) == "OverlayWindow" }
    let overlay = try #require(overlays.first, "\(screen.windows.map { type(of: $0) })")
    let elsewhere = CGPoint(x: page.bounds.midX, y: page.bounds.height * 0.6)
    let card = (0..<300).contains { overlay.hitTest(CGPoint(x: page.bounds.maxX - 200, y: CGFloat($0)), with: nil) != nil }
    #expect(card, "the card's own; hidden: \(overlay.isHidden), \(overlay.frame)")
    #expect(overlay.hitTest(elsewhere, with: nil) == nil, "folded: the page's")
    scene.fanNudges()
    try await Task.sleep(for: .milliseconds(700))
    #expect(overlay.hitTest(elsewhere, with: nil) != nil, "fanned: the notices'")
    scene.foldNudges()
    #expect(overlay.hitTest(elsewhere, with: nil) == nil, "folded again: the page's at once, not once they've moved")
}

/// The screen beside the cards is theirs for as long as they're fanned, whatever is still fading.
@Test @MainActor
func theScreenIsTheNoticesOnlyWhileTheyAreFanned() async throws {
    let shown = try Shown(window()), scene = shown.scene
    defer { shown.window.isHidden = true }
    let elsewhere = CGPoint(x: shown.window.bounds.midX, y: shown.window.bounds.height * 0.8)
    var isTheirs: Bool { shown.targets.contains(elsewhere) }
    scene.notice(try rows("busy"))
    scene.notice(try rows("waiting"))
    try await shown.still()
    #expect(!isTheirs)
    scene.fanNudges()
    try await shown.still()
    #expect(isTheirs)
    // Fanned again while the last time still fades: what goes then takes nothing from this one.
    scene.foldNudges()
    #expect(!isTheirs)
    try await Task.sleep(for: .milliseconds(100))
    scene.fanNudges()
    try await shown.still()
    #expect(isTheirs, "fanned again within the fade")
    // One is left, with nothing to fan out.
    for nudge in scene.nudges.dropFirst() { scene.dismissNudge(nudge) }
    #expect(scene.nudges.count == 1 && !scene.pile.isFanned)
    #expect(!isTheirs, "the others went while they were fanned")
}

/// Escape as the window hears it, before anything that would act on it.
private final class EscapeKey: UIKey {
    override var keyCode: UIKeyboardHIDUsage { .keyboardEscape }
    override var modifierFlags: UIKeyModifierFlags { [] }
}
private final class EscapePress: UIPress {
    var at = UIPress.Phase.began
    override var phase: UIPress.Phase { at }
    var escape: UIKey?
    override var key: UIKey? { escape }
}
private final class EscapeEvent: UIPressesEvent {
    var presses: Set<UIPress> = []
    override var allPresses: Set<UIPress> { presses }
}

/// Takes what's asked of it, and counts how often an agent was stopped.
private final class Stops: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var taken = 0
    var count: Int { lock.withLock { taken } }
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        if request.url?.path.hasSuffix("/interrupt") == true { lock.withLock { taken += 1 } }
        return (Data("{}".utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.unsupportedURL) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

/// In a working session's empty box Escape stops the agent. While the notices are fanned it folds them and
/// goes no further, nor does its second press right after it (`SpentKey`); pressed again later, it's the box's.
@Test @MainActor
func escapeFoldsTheNoticesAndDoesNotStopTheAgent() async throws {
    let scene = try window(), root = SceneRootController(scene: scene), stops = Stops()
    let hub = HubStore(api: APIClient(origin: URL(string: "https://studio.example.ts.net")!, transport: stops, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "phone", client: "c")))
    let state = #"{"api":28,"hostname":"studio","windows":[{"id":"@1","uid":"s","name":"s","title":"Search page","statusSource":"hook","project":"orbit","projectPath":"~/orbit","status":"busy","activity":1,"agent":"claude","feed":"claude","branch":"main"}],"history":[],"presets":[],"features":{}}"#
    let working = try JSONDecoder().decode(HubStateDTO.self, from: Data(state.utf8))
    hub.useCache(HubStore.StateCache(load: { working }, store: { _ in }))
    let session = SessionModel(key: "s", hub: hub, outbox: Outbox(), surface: .gui)
    let box = ComposerTextField.Coordinator(parent: ComposerTextField(composer: session.composer, role: .session(session), scene: scene))
    let keys = SpentKey()
    box.spent = keys
    #expect(session.working)
    scene.notice(try rows("busy"))
    scene.notice(try rows("waiting"))
    scene.fanNudges()
    #expect(scene.nudges.count == 3 && scene.pile.isFanned)
    func escape(at: ContinuousClock.Instant) async throws {
        let event = EscapeEvent(), press = EscapePress()
        press.escape = EscapeKey()
        event.presses = [press]
        if !root.foldsNudges(event, spent: keys) {
            // What the window tells of a key that isn't the notices'.
            keys.down(0x29, at: at)
            _ = box.handle(KeyPress(hidUsage: 0x29, characters: "", modifiers: []), in: ComposerTextView())
            keys.up(0x29)
        }
        press.at = .ended
        _ = root.foldsNudges(event, spent: keys)
        try await Task.sleep(for: .milliseconds(200))
    }
    let folding = ContinuousClock.now
    try await escape(at: folding)
    #expect(!scene.pile.isFanned, "Escape folds them")
    #expect(stops.count == 0, "the Escape that folds them stopped the agent")
    try await escape(at: folding + .milliseconds(100))
    #expect(stops.count == 0, "its second press stopped the agent")
    try await escape(at: .now + .seconds(1))
    #expect(stops.count == 1, "folded, Escape is the agent's")
}

/// The row shows that it's pinned; only that it couldn't be is said.
@Test(arguments: [true, false]) @MainActor
func pinningSaysOnlyWhatFailed(takes: Bool) async throws {
    let scene = try window(takes: takes)
    let hub = try #require(scene.hub)
    SessionPin.toggle(try rows("idle", ["a"])[0], scene: scene, hub: hub)
    for _ in 0..<40 where scene.toasts.isEmpty { try await Task.sleep(for: .milliseconds(50)) }
    #expect(scene.toasts.map(\.isError) == (takes ? [] : [true]), "\(scene.toasts.map(\.text))")
}
#endif
