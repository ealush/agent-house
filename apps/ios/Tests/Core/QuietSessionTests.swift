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

// Lists don't say "idle", and rows don't carry source control: both are still found where they're asked for.

private struct Offline: HTTPTransport {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) { throw URLError(.notConnectedToInternet) }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.notConnectedToInternet) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

private func window(_ uid: String, _ title: String, status: String, more: String = "") -> String {
    #"{"id":"@\#(uid)","uid":"\#(uid)","name":"\#(uid)","title":"\#(title)","statusSource":"hook","project":"app","projectPath":"~/app","status":"\#(status)","activity":1,"agent":"claude","feed":"claude","branch":"main"\#(more)}"#
}

private func state(_ windows: String...) throws -> HubStateDTO {
    try JSONDecoder().decode(HubStateDTO.self, from: Data(#"{"api":28,"hostname":"box","windows":[\#(windows.joined(separator: ","))],"history":[],"presets":[],"features":{"review":1}}"#.utf8))
}

@MainActor
@Test func aSessionAtRestIsStillFoundAndSpokenInThePalette() throws {
    let origin = "https://box.example.ts.net"
    let services = AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(),
        transport: Offline(), device: DeviceDescriptor(name: "iPad", client: DeviceDescriptor.newClientID()), allowLoopback: true)
    try services.accounts.save(Account(origin: origin, hostname: "box", deviceId: "d", label: "iPad", enrolledAt: 1, lastUsedAt: 1))
    try services.vault.save(NativeCredential(token: "t", sessionId: "s", deviceId: "d", expiresAt: 4e12, idleHours: 24), origin: origin)
    let scene = SceneModel(sceneID: "palette", app: AppModel(services: services))
    let there = try state(window("a", "Welcome flow", status: "idle"), window("b", "Payments", status: "busy"))
    try #require(scene.hub).useCache(HubStore.StateCache(load: { there }, store: { _ in }))

    for provider in [PaletteProvider.sessions, .tiles] {
        let rows = scene.provide(provider)
        #expect(rows.count == 2)
        #expect(rows.filter(\.atRest).map(\.label) == ["Welcome flow"], "what VoiceOver says of it")
        #expect(rows.allSatisfy { $0.detail?.contains("idle") != true }, "and no row shows")
        let tree = PaletteNode(key: "root", label: "Commands", children: rows)
        #expect(PaletteTree.search(tree, "idle").map(\.node.label) == ["Welcome flow"])
        #expect(PaletteTree.search(tree, "working").map(\.node.label) == ["Payments"])
    }
}

@MainActor
@Test func filesChangedBeforeTheFirstCommitHaveAnEntry() throws {
    let api = APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: Offline(), credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPad", client: "c"))
    let hub = HubStore(api: api)
    let there = try state(window("clean", "Clean", status: "idle", more: #","scm":{"dirty":0}"#), window("dirty", "Dirty", status: "idle", more: #","scm":{"dirty":3}"#))
    hub.useCache(HubStore.StateCache(load: { there }, store: { _ in }))
    #expect(!SessionModel(key: "clean", hub: hub, outbox: Outbox(), surface: .gui).hasCommitsEntry)
    #expect(SessionModel(key: "dirty", hub: hub, outbox: Outbox(), surface: .gui).hasCommitsEntry)
}
