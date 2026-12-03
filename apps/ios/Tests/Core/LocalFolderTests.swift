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

// Open In: the editors and terminals on this Mac, the last one chosen first.

@Test func openInListsOnlyTheInstalledAppsEditorsFirst() {
    let shown = FolderOpener.shown(installed: ["Terminal", "Ghostty", "Visual Studio Code", "Unrelated"], last: nil)
    #expect(shown.map(\.title) == ["VS Code", "Ghostty", "Terminal"])
    #expect(FolderOpener.shown(installed: [], last: "Zed").isEmpty)
}

@Test func openInPutsTheLastChoiceFirstWhileItsStillInstalled() {
    let installed: Set<String> = ["Terminal", "Ghostty", "Visual Studio Code"]
    #expect(FolderOpener.shown(installed: installed, last: "Ghostty").map(\.title) == ["Ghostty", "VS Code", "Terminal"])
    #expect(FolderOpener.shown(installed: installed, last: "Cursor").map(\.title) == ["VS Code", "Ghostty", "Terminal"], "uninstalled since")
}

@MainActor
@Test func openInHasNoAppsWhereFoldersDontOpenAndRemembersTheLastChoice() throws {
    let services = AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(),
        transport: URLSessionTransport(), device: DeviceDescriptor(name: "Mac", client: DeviceDescriptor.newClientID()), allowLoopback: true
    )
    let app = AppModel(services: services)
    app.installedFolderApps = { ["Terminal", "Zed"] }
    #expect(app.folderOpeners.isEmpty, "no way to open a folder: iPhone, iPad")
    app.openFolder = { _, _ in }
    #expect(app.folderOpeners.map(\.title) == ["Zed", "Terminal"])
    app.preferences.lastFolderApp = "Terminal"
    #expect(app.folderOpeners.map(\.title) == ["Terminal", "Zed"])
    #expect(services.preferences.device().lastFolderApp == "Terminal", "kept on this device")
}

@MainActor
@Test func aDroppedFolderStartsNothingWithoutAHostOnThisDevice() throws {
    let services = AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(),
        transport: URLSessionTransport(), device: DeviceDescriptor(name: "Mac", client: DeviceDescriptor.newClientID()), allowLoopback: true
    )
    let scene = SceneModel(sceneID: "folders", app: AppModel(services: services))
    let folder = FileManager.default.temporaryDirectory
    #expect(scene.startingFolder(dropped: folder) == nil, "no way to open folders here")
    scene.app.openFolder = { _, _ in }
    #expect(scene.startingFolder(dropped: folder) == nil, "no host on this device")
    scene.beginNewSession(dropped: folder)
    #expect(scene.newSession == nil, "New Session didn't open")
}
