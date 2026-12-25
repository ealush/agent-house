#if !SWIFT_PACKAGE && canImport(UIKit) && !targetEnvironment(macCatalyst)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

private struct NoHost: HTTPTransport {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) { throw URLError(.cannotConnectToHost) }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.cannotConnectToHost) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

/// What a page says to be read out.
@MainActor private func words(_ item: NSObject, depth: Int = 0) -> [String] {
    guard depth < 60 else { return [] }
    if let view = item as? UIView, view.isHidden { return [] }
    var inner = (item.accessibilityElements ?? []).compactMap { $0 as? NSObject }
    if inner.isEmpty, item.accessibilityElementCount() > 0, item.accessibilityElementCount() < 500 {
        inner = (0..<item.accessibilityElementCount()).compactMap { item.accessibilityElement(at: $0) as? NSObject }
    }
    if let view = item as? UIView { inner += view.subviews }
    return [item.accessibilityLabel].compactMap { $0 } + inner.flatMap { words($0, depth: depth + 1) }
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
        window.isHidden = false
        defer { window.isHidden = true }
        try await Task.sleep(for: .milliseconds(900))
        let said = words(window)
        #expect(said.contains { $0.contains("Can’t reach your host") }, "\(page) says \(said)")
        #expect(!said.contains { $0.hasPrefix("No Sessions") }, "\(page) says \(said)")
        if page == "inbox" { #expect(said.contains { $0.contains("Not Connected") }, "\(page) says \(said)") }
    }
}
#endif
