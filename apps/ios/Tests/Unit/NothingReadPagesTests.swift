#if !SWIFT_PACKAGE && canImport(UIKit) && !targetEnvironment(macCatalyst)
import SwiftUI
import Testing
import UIKit
import Vision
@testable import AgentHubNative

private struct NoHost: HTTPTransport {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) { throw URLError(.cannotConnectToHost) }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.cannotConnectToHost) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

/// The words on the screen, line by line.
@MainActor private func words(_ window: UIWindow) throws -> [String] {
    let picture = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
    let request = VNRecognizeTextRequest()
    try VNImageRequestHandler(cgImage: #require(picture.cgImage)).perform([request])
    return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
}

/// With nothing read yet and a host that can't be reached, a page says so: it can't know that there are no sessions.
@Suite(.serialized, .enabled(if: !MacCheck.on)) @MainActor struct NothingReadPagesTests {
    @Test(arguments: ["inbox", "sidebar"]) func aPageSaysTheConnectionIsMissing(page: String) async throws {
        let device = DeviceDescriptor(name: "phone", client: "c"), host = NoHost()
        let api = APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: device)
        let hub = HubStore(api: api)
        let scene = SceneModel(sceneID: "unread", app: AppModel(services: AppServices(
            database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
            vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(), transport: host, device: device, allowLoopback: true)))
        scene.narrow = page != "sidebar"
        hub.start()
        defer { hub.stop() }
        for _ in 0..<300 where !hub.phase.isLost { try await Task.sleep(for: .milliseconds(10)) }
        try #require(hub.unreached)

        let windows = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: windows)
        window.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        let view = page == "sidebar" ? AnyView(SessionListView(scene: scene, hub: hub)) : AnyView(InboxView(scene: scene, hub: hub, search: SearchModel(api: api)))
        window.rootViewController = UIHostingController(rootView: NavigationStack { view })
        window.backgroundColor = .white
        window.isHidden = false
        defer { window.isHidden = true }
        try await Task.sleep(for: .milliseconds(900))
        let said = try words(window)
        #expect(said.contains { $0.contains("reach your host") }, "\(page) says \(said)")
        #expect(!said.contains { $0.hasPrefix("No Sessions") }, "\(page) says \(said)")
        if page == "inbox" { #expect(said.contains { $0.contains("Not Connected") }, "\(page) says \(said)") }
    }
}
#endif
