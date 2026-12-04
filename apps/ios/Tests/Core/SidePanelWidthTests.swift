import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// The side panel's width (`SidePanel`, `WorkspaceModel.panelWidth`): dragged by its edge on the
// Mac or nudged from the keyboard, within its bounds, and kept with the window.

@Test func aPanelStaysBetweenItsNarrowestAndWidest() {
    #expect(SidePanel.clamped(100) == SidePanel.narrowest)
    #expect(SidePanel.clamped(5000) == SidePanel.widest)
    #expect(SidePanel.clamped(452) == 452)
}

@MainActor
@Test func aWindowsPanelWidthComesBackWithIt() throws {
    let snapshot = SceneSnapshot(sceneID: "w", hostOrigin: nil, panelWidth: 520)
    let decoded = try JSONDecoder().decode(SceneSnapshot.self, from: JSONEncoder().encode(snapshot))
    #expect(decoded.panelWidth == 520)
    let workspace = WorkspaceModel()
    workspace.restore(decoded)
    #expect(workspace.panelWidth == 520)
}

@MainActor
@Test func aJournalFromBeforeOpensTheStandardWidth() throws {
    var object = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(SceneSnapshot(sceneID: "w", hostOrigin: nil))) as? [String: Any])
    object.removeValue(forKey: "panelWidth")
    let older = try JSONDecoder().decode(SceneSnapshot.self, from: JSONSerialization.data(withJSONObject: object))
    let workspace = WorkspaceModel()
    workspace.panelWidth = 600
    workspace.restore(older)
    #expect(workspace.panelWidth == SidePanel.standard)
}
