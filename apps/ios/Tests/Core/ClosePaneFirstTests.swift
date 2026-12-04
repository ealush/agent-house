import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// Decision B: ⌘W closes the focused pane first, then the window; ⇧⌘T reopens.

@MainActor
private func window() throws -> SceneModel {
    let services = AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(),
        transport: URLSessionTransport(), device: DeviceDescriptor(name: "Mac", client: DeviceDescriptor.newClientID()), allowLoopback: true
    )
    return SceneModel(sceneID: "close", app: AppModel(services: services))
}

@MainActor
@Test func aSplitClosesItsFocusedPaneAndReopensIt() throws {
    let s = try window()
    s.open("a")
    s.run(.openAsPane("b"))
    #expect(s.workspace.splitOpen)
    #expect(s.closeFocusedPane())
    #expect(!s.workspace.splitOpen && s.workspace.focusedKey == "a")
    #expect(s.isAvailable("reopen-closed") || s.canReopenClosed)
    s.reopenClosed()
    #expect(s.workspace.splitOpen && s.workspace.layout?.leaves().compactMap(\.sessionKey).contains("b") == true)
}

@MainActor
@Test func oneSessionIsNoPaneToClose() throws {
    let s = try window()
    s.open("a")
    #expect(!s.closeFocusedPane(), "the window closes instead")
    #expect(s.workspace.focusedKey == "a")
}

@MainActor
@Test func aClosedWindowsSessionComesBackHere() throws {
    let s = try window()
    s.app.noteClosedWindow(showing: "z")
    #expect(s.canReopenClosed)
    s.reopenClosed()
    #expect(s.workspace.focusedKey == "z", "no hub to open a window with: it opens here")
    #expect(!s.canReopenClosed)
}
