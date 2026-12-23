#if !SWIFT_PACKAGE && canImport(UIKit)
import Foundation
import Testing
@testable import AgentHubNative

// The Mac's session menu: about ten entries at the first level, what's used most first, Terminate
// last, and everything else one step further by name (`SessionAction.Step`).

/// A session with everything a menu can offer: a branch, a conversation, forks, messages waiting,
/// and another machine to move to.
@MainActor
private func busiest() throws -> (SessionModel, SceneModel) {
    let window = #"{"id":"@1","uid":"u1","name":"u1","title":"u1","statusSource":"hook","project":"app","projectPath":"~/code/app","status":"idle","activity":1,"agent":"claude","feed":"claude","branch":"main","space":"App","queued":2,"fork":{"parentUid":"u0","parentTitle":"First","rootUid":"u0","forks":2}}"#
    let machines = #"[{"id":"h-box","name":"box","kind":"local","online":true},{"id":"h-mac","name":"mac","kind":"runner","online":true,"agents":["claude"],"roots":["~/code"]}]"#
    let features = #"{"multiHostExecution":7,"attachedTerminal":1,"jobs":1,"sessionUsage":1,"continueIn":1,"spaces":2}"#
    let json = #"{"api":28,"hostname":"box","windows":[\#(window)],"history":[],"presets":[{"id":"claude","name":"Claude Code","command":"claude","available":true}],"features":\#(features),"executionHosts":\#(machines)}"#
    let state = try JSONDecoder().decode(HubStateDTO.self, from: Data(json.utf8))
    let services = AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(),
        transport: URLSessionTransport(), device: DeviceDescriptor(name: "Mac", client: DeviceDescriptor.newClientID()), allowLoopback: true
    )
    let hub = HubStore(api: APIClient(
        origin: URL(string: "https://box.example.ts.net")!, transport: URLSessionTransport(),
        credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "Mac", client: DeviceDescriptor.newClientID())
    ))
    hub.useCache(HubStore.StateCache(load: { state }, store: { _ in }))
    return (SessionModel(key: "u1", hub: hub, outbox: Outbox(), surface: .gui), SceneModel(sceneID: "menu", app: AppModel(services: services)))
}

@MainActor
@Test func aSessionsMenuHasAboutTenEntriesAtItsFirstLevel() throws {
    let (session, scene) = try busiest()
    let actions = Array(SessionAction.sections(session, scene).joined())
    #expect(actions.count > 12, "enough to need a second level: \(actions.map(\.title))")
    let first = actions.filter { $0.step == nil }
    let folders = Set(actions.compactMap(\.step))
    // Split is the one folder that isn't the session's own.
    #expect(first.count + folders.count + 1 <= 11, "\(first.map(\.title)) and \(folders.map(\.rawValue))")
    #expect(first.last?.title == "Terminate…" && first.last?.destructive == true)
    #expect(first.prefix(2).map(\.title) == ["Rename…", "Pin"])
    #expect(actions.filter(\.destructive).count == 1)
}

@MainActor
@Test func aFolderInTheSessionsMenuHasSomethingUnderItsName() throws {
    let (session, scene) = try busiest()
    let actions = SessionAction.sections(session, scene).joined()
    func titles(_ step: SessionAction.Step) -> [String] { actions.filter { $0.step == step }.map(\.title) }
    #expect(titles(.next).contains("Continue in Another Agent…"))
    #expect(titles(.copy).contains("Copy Last Reply") && titles(.copy).contains("Copy Link"))
    #expect(titles(.more).last == "All Commands…")
    for step in SessionAction.Step.allCases { #expect(titles(step).count <= 10) }
}
#endif
