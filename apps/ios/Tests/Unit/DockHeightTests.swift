#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

private struct NoHost: HTTPTransport {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) { throw URLError(.notConnectedToInternet) }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.notConnectedToInternet) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

/// The bar under a conversation is as tall as the box in it from the first, and as the box changes: what floats
/// over it (the settings chips, the / and @ suggestions) stands on its edge.
@MainActor
@Test(.enabled(if: !MacCheck.on), arguments: [CGFloat(390), 820])
func theBarIsAsTallAsItsBox(width: CGFloat) async throws {
    let device = DeviceDescriptor(name: "pad", client: "c")
    let scene = SceneModel(sceneID: "dock", app: AppModel(services: AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(), transport: NoHost(), device: device, allowLoopback: true
    )))
    let hub = HubStore(api: APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: NoHost(), credentials: AccountCredentials(token: "t", onRejected: {}), device: device))
    let session = SessionModel(key: "s", hub: hub, outbox: Outbox(), surface: .gui)
    let controller = ConversationController(session: session, scene: scene) { _ in }
    // As SwiftUI makes it: laid out before it's on screen, with no width yet.
    controller.view.frame = .zero
    for _ in 0..<4 {
        controller.view.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(30))
    }
    let window = UIWindow(windowScene: try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first))
    window.frame = CGRect(x: 0, y: 0, width: width, height: 800)
    window.rootViewController = controller
    window.makeKeyAndVisible()
    defer { window.isHidden = true }

    func words(in view: UIView) -> ComposerTextView? { (view as? ComposerTextView) ?? view.subviews.lazy.compactMap(words).first }
    func over(_ when: String) async throws {
        for _ in 0..<16 {
            window.layoutIfNeeded()
            try await Task.sleep(for: .milliseconds(50))
        }
        let text = try #require(words(in: controller.view))
        let dock = try #require(controller.view.subviews.first { text.isDescendant(of: $0) })
        // The box's own inset over its words, and no more.
        let room = text.convert(text.bounds, to: controller.view).minY - dock.frame.minY
        #expect(room >= 0 && room <= 14, "\(when), \(width) pt wide: \(room) pt over the words")
    }
    try await over("opened")
    session.composer.text = "One\ntwo\nthree\nfour"
    try await over("four lines")
    session.composer.text = ""
    try await over("empty again")
}
#endif
