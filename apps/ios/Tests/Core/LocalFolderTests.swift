import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// Show in Finder and Open in Terminal (`LocalFolder.swift`): only for a host on this device.

@Test func onlyALoopbackHostIsThisDevice() {
    #expect(SceneModel.isThisDevice("http://127.0.0.1:7681"))
    #expect(SceneModel.isThisDevice("http://localhost:7681"))
    #expect(!SceneModel.isThisDevice("https://box.tail79516f.ts.net"))
    #expect(!SceneModel.isThisDevice("not a host"))
}

@MainActor
@Test func withNoSessionOrNoWayToOpenFoldersThereIsNoFolder() throws {
    let services = AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(),
        transport: URLSessionTransport(), device: DeviceDescriptor(name: "Mac", client: DeviceDescriptor.newClientID()), allowLoopback: true
    )
    let scene = SceneModel(sceneID: "folders", app: AppModel(services: services))
    #expect(scene.localFolder == nil)
    #expect(!scene.isAvailable("reveal-in-finder") && !scene.isAvailable("open-in-terminal"))
    scene.app.openFolder = { _, _ in }
    #expect(scene.localFolder == nil, "still no session in front")
}

@MainActor
@Test func aRowsMenuOpensNoFolderForASessionNotOnThisDevice() throws {
    let services = AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(),
        transport: URLSessionTransport(), device: DeviceDescriptor(name: "Mac", client: DeviceDescriptor.newClientID()), allowLoopback: true
    )
    let scene = SceneModel(sceneID: "folders", app: AppModel(services: services))
    var opened: [String] = []
    scene.app.openFolder = { folder, _ in opened.append(folder) }
    let object: [String: Any] = ["id": "%u1", "uid": "u1", "name": "u1", "title": "u1", "statusSource": "hook", "project": "app", "projectPath": "/Users/me/app", "cwd": "/Users/me/app", "status": "idle", "command": "node", "agent": "claude"]
    let row = SessionRow(key: "u1", host: "mac", isLocal: true, dto: try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: object)))
    // No host on this device (no account at all here): its menu has no folder, and opening one does nothing.
    #expect(scene.localFolder(for: row) == nil)
    scene.open(folderOf: row, in: .finder)
    #expect(opened.isEmpty)
}
