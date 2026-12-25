#if !SWIFT_PACKAGE && canImport(UIKit)
import Testing
import UIKit
@testable import AgentHubNative

private struct NoHost: HTTPTransport {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) { throw URLError(.notConnectedToInternet) }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.notConnectedToInternet) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

/// Opened, closed while it's still arriving and asked for again, a sheet or the palette is there: the second
/// stood on the first, and went with it.
@MainActor
@Test(arguments: [[120, 200], [120, 200, 120, 200], [60, 60], [300, 60], [900, 120]])
func whatsAskedForLastIsWhatsUp(gaps: [Int]) async throws {
    let origin = "https://box.example.ts.net"
    let database = try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString))
    let vault = CredentialVault(store: MemorySecretStore())
    try AccountRepository(database: database).save(Account(origin: origin, hostname: "box", deviceId: "d", label: "phone", enrolledAt: 0, lastUsedAt: 0))
    try vault.save(NativeCredential(token: "t", sessionId: "s", deviceId: "d", expiresAt: 4_000_000_000_000, idleHours: 720), origin: origin)
    let scene = SceneModel(sceneID: "sheets", app: AppModel(services: AppServices(
        database: database, vault: vault, keys: MemoryDeviceKeyStore(), transport: NoHost(), device: DeviceDescriptor(name: "phone", client: "c"), allowLoopback: true
    )))
    scene.useAccount(origin)
    let root = SceneRootController(scene: scene)
    let window = UIWindow(windowScene: try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first))
    window.rootViewController = root
    window.makeKeyAndVisible()
    defer { window.isHidden = true }

    func wait(_ done: () -> Bool) async throws {
        for _ in 0..<60 where !done() { try await Task.sleep(for: .milliseconds(50)) }
    }
    for palette in [true, false] {
        let what = "\(palette ? "the palette" : "a sheet"), \(gaps)"
        func ask(_ open: Bool) {
            if palette { scene.palette = open ? SceneModel.PaletteState() : nil } else { scene.sheet = open ? .jobs : nil }
        }
        ask(true)
        for (turn, gap) in gaps.enumerated() {
            try await Task.sleep(for: .milliseconds(gap))
            ask(turn % 2 == 1)
        }
        // Long after every move is over.
        try await Task.sleep(for: .seconds(2))
        #expect(palette ? scene.palette != nil : scene.sheet == .jobs, "\(what): still wanted")
        #expect(root.presentedViewController?.isBeingDismissed == false, "\(what): on screen")
        #expect(root.presentedViewController?.presentedViewController == nil, "\(what): one only")
        ask(false)
        try await wait { root.presentedViewController == nil }
        #expect(root.presentedViewController == nil, "\(what): closed again")
    }
}
#endif
