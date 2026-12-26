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

// A session opened from somewhere that names it by its uid (a review's Fixes chip, a job, a mention)
// is the one that runs, and a page that knows nothing of its session yet doesn't say it ended.

private struct Offline: HTTPTransport {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) { throw URLError(.notConnectedToInternet) }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.notConnectedToInternet) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

private func state() throws -> HubStateDTO {
    let window = #"{"id":"@1","uid":"u1","name":"fix","title":"Fix #101","statusSource":"hook","project":"app","projectPath":"~/app","status":"busy","activity":1,"agent":"claude","harnessId":"c0de","feed":"claude","branch":"main"}"#
    let past = #"{"ref":"old","kind":"ended","harness":"codex","title":"Old work","cwd":"~/app","project":"app"}"#
    return try JSONDecoder().decode(HubStateDTO.self, from: Data(#"{"api":28,"hostname":"box","windows":[\#(window)],"history":[\#(past)],"presets":[],"features":{"review":1}}"#.utf8))
}

@MainActor
private func scene() throws -> SceneModel {
    let origin = "https://box.example.ts.net"
    let services = AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(),
        transport: Offline(), device: DeviceDescriptor(name: "iPad", client: DeviceDescriptor.newClientID()), allowLoopback: true)
    try services.accounts.save(Account(origin: origin, hostname: "box", deviceId: "d", label: "iPad", enrolledAt: 1, lastUsedAt: 1))
    try services.vault.save(NativeCredential(token: "t", sessionId: "s", deviceId: "d", expiresAt: 4e12, idleHours: 24), origin: origin)
    let scene = SceneModel(sceneID: "owner", app: AppModel(services: services))
    let there = try state()
    try #require(scene.hub).useCache(HubStore.StateCache(load: { there }, store: { _ in }))
    return scene
}

/// As the host sends it: `key` is the conversation's (`harness:id`), which no session is opened by.
private func owner(_ uid: String, _ key: String) -> StackOwner {
    StackOwner(uid: uid, key: key, title: "Fix #101", agent: "claude", status: "busy", live: true, branch: "main")
}

@MainActor
@Test func aReviewsFixesChipOpensTheAgentThatRuns() throws {
    let scene = try scene()
    scene.open(owner("u1", "claude:c0de"))
    #expect(scene.route == .session("u1"))
    let session = try #require(scene.session("u1"))
    #expect(session.isLive && session.title == "Fix #101")
    scene.open(owner("old", "codex:x"))
    #expect(scene.route == .session("old") && scene.session("old")?.isKnown == true && scene.session("old")?.isLive == false)
}

@MainActor
@Test func aPageThatKnowsNothingOfItsSessionDoesntSayItEnded() throws {
    let scene = try scene(), hub = try #require(scene.hub)
    let unknown = SessionModel(key: "just-started", hub: hub, outbox: Outbox(), surface: .gui)
    #expect(!unknown.isKnown && !unknown.hasEnded && unknown.shownTitle.isEmpty)
    let live = SessionModel(key: "u1", hub: hub, outbox: Outbox(), surface: .gui)
    #expect(live.isKnown && !live.hasEnded && live.shownTitle == "Fix #101")
    let old = SessionModel(key: "old", hub: hub, outbox: Outbox(), surface: .gui)
    #expect(old.isKnown && old.hasEnded && old.shownTitle == "Old work")
}

@MainActor
@Test func aSessionNamedByItsUidIsFoundOnWhicheverHostRunsIt() throws {
    let hub = try #require(try scene().hub)
    #expect(hub.sessionKey(uid: "u1") == "u1")
    #expect(hub.sessionKey(uid: "u1", near: "studio") == "u1", "named from a session on another host, it runs here")
    #expect(hub.sessionKey(uid: "old", near: "studio") == "old")
    // One nobody has heard of yet is where whoever named it is.
    #expect(hub.sessionKey(uid: "new", near: "studio") == "studio/new")
    #expect(hub.sessionKey(uid: "new") == "new")
}
