import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// A session clicked with ⌘ or ⌥ held (`SceneModel.openClicked`, the Mac).

@MainActor
private func scene(holding held: AppModel.ClickModifiers) throws -> SceneModel {
    let services = AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(),
        transport: URLSessionTransport(), device: DeviceDescriptor(name: "Mac", client: DeviceDescriptor.newClientID()), allowLoopback: true
    )
    let app = AppModel(services: services)
    app.clickModifiers = { held }
    return SceneModel(sceneID: "click", app: app)
}

@MainActor
@Test func aPlainClickOpensTheSessionHere() throws {
    let s = try scene(holding: [])
    s.openClicked("u1")
    #expect(s.workspace.focusedKey == "u1")
    #expect(s.workspace.layout == nil)
}

@MainActor
@Test func anOptionClickOpensItBesideAsAPane() throws {
    let s = try scene(holding: .option)
    s.openClicked("u1")
    s.openClicked("u2")
    #expect(s.workspace.layout?.leaves().count == 2, "u2 beside u1")
}

@MainActor
@Test func aCommandClickWithNoWayToOpenAWindowOpensHere() throws {
    let s = try scene(holding: .command)
    s.openWindow = nil
    s.openClicked("u1")
    #expect(s.workspace.focusedKey == "u1")
}
