import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// What the Mac's menu bar says about a window (`MenuState.swift`).

@MainActor
private func scene(_ name: String) throws -> SceneModel {
    let services = AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(),
        transport: URLSessionTransport(), device: DeviceDescriptor(name: "Mac", client: DeviceDescriptor.newClientID()), allowLoopback: true
    )
    return SceneModel(sceneID: name, app: AppModel(services: services))
}

@MainActor
@Test func aToggleSaysWhatChoosingItWillDo() throws {
    let scene = try scene("titles")
    scene.app.preferences.stepsHidden = false
    #expect(scene.menuTitle("toggle-steps") == "Hide Steps")
    scene.app.preferences.stepsHidden = true
    #expect(scene.menuTitle("toggle-steps") == "Show Steps")
    // No session open: the side panel shows nothing, and Pin stays Pin.
    #expect(scene.menuTitle("toggle-panel") == "Show Side Panel")
    #expect(scene.menuTitle("pin") == "Pin")
    // A command that isn't a toggle keeps its own title.
    #expect(scene.menuTitle("new-session") == nil)
}

@MainActor
@Test func aSettingThatsOnCarriesACheckmark() throws {
    let scene = try scene("checks")
    scene.app.preferences.focusFollowsPointer = true
    #expect(scene.menuChecked("focus-follows-pointer"))
    scene.app.preferences.focusFollowsPointer = false
    #expect(!scene.menuChecked("focus-follows-pointer"))
    #expect(!scene.menuChecked("panel-diff"), "no session, no panel open")
}

@MainActor
@Test func numberedSessionsNeedSessionsToOpen() throws {
    let scene = try scene("numbered")
    #expect(scene.numberedSessions.isEmpty)
    scene.openNumberedSession(1)
    #expect(scene.workspace.selected == nil && scene.route == .inbox)
}

@MainActor
@Test func theReviewMenuIsDimmedWithNoStackToActOn() throws {
    let scene = try scene("review")
    #expect(ReviewMenuItem.allCases.filter(scene.allows).isEmpty, "no host, nothing to review")
    scene.perform(.merge)
    #expect(scene.reviewAsked == nil)
}
