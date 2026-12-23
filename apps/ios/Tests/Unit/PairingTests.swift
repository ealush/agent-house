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

// Pairing moves the window to the new host at once. It used to wait until the system had answered
// about notifications, and moving then closed the session opened in the meantime.

/// A host that lets any code in, and says nothing else.
private final class OpenHost: HTTPTransport, @unchecked Sendable {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let answers = [
            "/api/hello": #"{"ah":true,"hostname":"box","auth":true}"#,
            "/api/auth/native/enroll/options": #"{"challengeId":"c1","challenge":"abc","host":"\#(request.url?.host ?? "")"}"#,
            "/api/auth/native/enroll/verify": #"{"token":"t","sessionId":"s1","deviceId":"d1","expiresAt":4000000000,"idleHours":24}"#,
        ]
        let answer = answers[request.url?.path ?? ""]
        return (Data((answer ?? "{}").utf8), HTTPURLResponse(url: request.url!, statusCode: answer == nil ? 404 : 200, httpVersion: nil, headerFields: nil)!)
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.unsupportedURL) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

@MainActor
private func newWindow() throws -> SceneModel {
    SceneModel(sceneID: "pairing", app: AppModel(services: AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(),
        transport: OpenHost(), device: DeviceDescriptor(name: "iPhone", client: DeviceDescriptor.newClientID()), allowLoopback: true
    )))
}

@MainActor
private func waited(for what: () -> Bool) async throws -> Bool {
    for _ in 0..<250 where !what() { try await Task.sleep(for: .milliseconds(20)) }
    return what()
}

@MainActor
private func pair(_ scene: SceneModel, later: @escaping @MainActor () async -> Void) async throws {
    try await scene.app.pair(address: "https://box.example.ts.net", code: "ABCDE-FGHIJ", label: "iPhone", moved: { scene.useAccount($0.origin) }, later: later)
}

@Test @MainActor
func aSessionOpenedRightAfterPairingStaysOpen() async throws {
    let scene = try newWindow()
    // The system's answer about notifications, which doesn't come until told to.
    let (waiting, answer) = AsyncStream<Void>.makeStream()
    defer { answer.finish() }
    var paired = false, answered = false
    let pairing = Task {
        try await pair(scene) {
            for await _ in waiting {}
            answered = true
        }
        paired = true
    }
    // The window shows its first host as soon as it's signed in: a session can be opened from here.
    #expect(try await waited(for: { scene.account != nil }))
    scene.open("s")
    #expect(try await waited(for: { paired }), "pairing waits for the answer about notifications")
    #expect(scene.accountOrigin == "https://box.example.ts.net")
    #expect(scene.route == .session("s"), "pairing closed the session")
    answer.finish()
    #expect(try await waited(for: { answered }))
    #expect(scene.route == .session("s"), "the late answer closed the session")
    pairing.cancel()
}

@Test @MainActor
func notificationsAreSetUpThoughSetupIsGone() async throws {
    let scene = try newWindow()
    var asked = false, cancelled = true, pairing: Task<Void, any Error>?
    pairing = Task {
        try await scene.app.pair(address: "https://box.example.ts.net", code: "ABCDE-FGHIJ", label: "iPhone", moved: {
            scene.useAccount($0.origin)
            // Moving the window takes Setup off the screen, and its task may go with it.
            pairing?.cancel()
        }, later: {
            cancelled = Task.isCancelled
            asked = true
        })
    }
    #expect(try await waited(for: { asked }), "notifications were never set up")
    #expect(!cancelled)
}

// The window's side of it: only a move from one host to another closes what's open.

private let box = "https://box.example.ts.net", mini = "https://mini.example.ts.net"

@MainActor @discardableResult
private func enroll(_ scene: SceneModel, _ origin: String) async throws -> AccountSession {
    try await scene.app.enroll(address: origin, code: "ABCDE-FGHIJ", label: "iPhone")
}

@Test @MainActor
func aWindowToldWhichHostItShowsClosesNothing() async throws {
    let scene = try newWindow()
    try await enroll(scene, box)
    scene.open("s")
    let session = try #require(scene.session("s"))
    scene.useAccount(box)
    #expect(scene.accountOrigin == box)
    #expect(scene.route == .session("s"))
    #expect(scene.session("s") === session)
}

@Test @MainActor
func aWindowMovedToAnotherHostClosesItsSessions() async throws {
    let scene = try newWindow()
    try await enroll(scene, box)
    scene.useAccount(box)
    scene.open("s")
    let session = try #require(scene.session("s"))
    try await enroll(scene, mini)
    #expect(scene.route == .session("s"), "a second host closed the first one's session")
    scene.useAccount(mini)
    #expect(scene.accountOrigin == mini && scene.route == .inbox)
    #expect(scene.session("s") !== session)
}

@Test @MainActor
func aWindowWhoseHostIsRemovedClosesItsSessionsForTheOneLeft() async throws {
    let scene = try newWindow()
    try await enroll(scene, box)
    let removed = try await enroll(scene, mini)
    scene.useAccount(mini)
    scene.open("s")
    let session = try #require(scene.session("s"))
    await scene.app.removeLocally(removed)
    // The window shows the one left by itself, and is then told.
    #expect(scene.account?.origin == box)
    scene.useAccount(box)
    #expect(scene.accountOrigin == box && scene.route == .inbox)
    #expect(scene.session("s") !== session)
}

@Test @MainActor
func aWindowNeverToldItsHostStillLeavesItForANewerOne() async throws {
    let scene = try newWindow()
    try await enroll(scene, box)
    scene.open("s")
    let session = try #require(scene.session("s"))
    // The newest host is the first in the list, so the window shows that one now.
    try await enroll(scene, mini)
    scene.useAccount(mini)
    #expect(scene.accountOrigin == mini && scene.route == .inbox)
    #expect(scene.session("s") !== session)
}
