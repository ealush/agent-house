import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// A Mac's one search field: typing opens the search, Esc clears the words, then goes back.

@MainActor
private func window() throws -> SceneModel {
    let services = AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(),
        transport: URLSessionTransport(), device: DeviceDescriptor(name: "Mac", client: DeviceDescriptor.newClientID()), allowLoopback: true
    )
    return SceneModel(sceneID: "search", app: AppModel(services: services))
}

@MainActor
@Test func typingOpensTheSearchAndEscClearsThenLeaves() throws {
    let s = try window()
    s.show(.inbox)
    #expect(!s.searchShown && s.searchWords.isEmpty)
    s.searchWords = "refund"
    #expect(s.searchShown && s.searchWords == "refund" && s.search?.q == "refund")
    s.leaveSearch()
    #expect(s.searchShown && s.searchWords.isEmpty, "the words first")
    s.leaveSearch()
    #expect(!s.searchShown && s.route == .inbox)
}

@MainActor
@Test func theSearchGoesBackToTheSessionItWasAskedFrom() throws {
    let s = try window()
    s.restore(copyingNewest: false)
    s.open("a")
    s.openSearch()
    #expect(s.searchShown)
    s.searchWords = "refund"
    s.open("b")
    #expect(!s.searchShown && s.searchWords.isEmpty, "a session opened from it: the field is empty, the search still there to go back to")
    s.goBack()
    #expect(s.searchShown && s.searchWords == "refund")
    s.leaveSearch()
    s.leaveSearch()
    #expect(s.route == .session("a"))
}

@MainActor
@Test func backFindsTheInboxAsYouLeftIt() throws {
    let s = try window()
    s.restore(copyingNewest: false)
    s.show(.inbox)
    s.inboxShowsNotes = true
    s.open("a")
    s.goBack()
    #expect(s.route == .inbox && s.inboxShowsNotes)
    s.go(Place(.inbox))
    #expect(!s.inboxShowsNotes, "something that needs you, from an alert or a link: nothing may leave it out")
}

@MainActor
@Test func theKeyboardMovesOverWhatTheSearchFound() throws {
    let api = APIClient(origin: URL(string: "https://box.tail.ts.net")!, transport: URLSessionTransport(), credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "Mac", client: "c"))
    let model = SearchModel(api: api)
    model.order = ["a", "b", "hit:0"]
    #expect(model.pick == nil, "nothing typed, nothing picked")
    model.query.q = "refund"
    #expect(model.pick == "a")
    model.move(by: 1)
    #expect(model.pick == "b")
    model.order = ["a", "hit:0"]
    #expect(model.pick == "a", "a row that left gives its place to the first")
    model.move(by: 1)
    model.move(by: 1)
    #expect(model.pick == "hit:0" && model.hit("hit:0") == nil, "it stops at the last; no answer yet, no hit")
    model.query.role = "user"
    model.statuses = [.idle]
    #expect(model.filtered)
    model.clearFilters()
    #expect(!model.filtered && model.query.q == "refund")
}
