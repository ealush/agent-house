#if !SWIFT_PACKAGE && canImport(UIKit)
import Foundation
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

// What a session asks you itself (`ask_user`) stands at the foot of its conversation, and nothing that comes
// or goes there moves what you may be about to answer.

/// A host with one session, what it asks, and the request its terminal has up.
private final class AskingHost: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var questions: [(run: String, by: String, title: String)] = []
    private var asking = false
    private var feeds: [AsyncThrowingStream<Data, any Error>.Continuation] = []

    func lists(_ questions: [(run: String, by: String, title: String)], asking: Bool = false) {
        let feeds = lock.withLock { self.questions = questions; self.asking = asking; return self.feeds }
        for feed in feeds { feed.yield(state) }
    }

    private var state: Data {
        let (questions, asking) = lock.withLock { (self.questions, self.asking) }
        let status = asking ? #""status":"waiting","askId":"a1","answerable":true,"ask":{"kind":"command","text":"Bash command\nls\nDo you want to proceed?","options":[{"key":"1","label":"Yes"},{"key":"2","label":"No"}]}"# : #""status":"idle","answerable":false"#
        let window = #"{"id":"@1","uid":"s","name":"s","title":"Build","statusSource":"hook","project":"app","projectPath":"~/app","activity":1,"agent":"claude","feed":"claude","branch":"main",\#(status)}"#
        let waiting = questions.enumerated().map { at, asked in
            #"{"id":"jb-\#(asked.run)","name":"n","runId":"\#(asked.run)","title":"\#(asked.title)","body":"","options":["Postgres","SQLite"],"freeText":true,"askedAt":\#(at + 1),"from":{"uid":"\#(asked.by)","title":"Build","agent":"claude"}}"#
        }
        return Data(#"event: state\#ndata: {"api":28,"hostname":"box","windows":[\#(window)],"history":[],"presets":[],"features":{"jobs":3,"askUser":1},"jobs":{"next":[],"running":[],"waiting":[\#(waiting.joined(separator: ","))],"uncertain":[]}}\#n\#n"#.utf8)
    }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        // A question off the list was taken back.
        let run = request.url?.lastPathComponent ?? ""
        let body = run.hasPrefix("jr-") ? #"{"id":"\#(run)","state":"cancelled","outcome":{}}"# : "{}"
        return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) {
        guard request.url?.path == "/api/events" else { throw URLError(.unsupportedURL) }
        let first = state
        return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, AsyncThrowingStream { feed in
            lock.withLock { feeds.append(feed) }
            feed.yield(first)
        })
    }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

@MainActor
private struct Conversation {
    let host = AskingHost()
    let hub: HubStore
    let session: SessionModel
    let scene: SceneModel
    let window: UIWindow

    init() throws {
        let device = DeviceDescriptor(name: "iPad", client: "c")
        hub = HubStore(api: APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: device))
        hub.start()
        session = SessionModel(key: "s", hub: hub, outbox: Outbox(), surface: .gui)
        scene = SceneModel(sceneID: "asked", app: AppModel(services: AppServices(
            database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
            vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(), transport: host, device: device, allowLoopback: true
        )))
        let place = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        window = place.map { UIWindow(windowScene: $0) } ?? UIWindow()
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 800)
        window.rootViewController = UIHostingController(rootView: TranscriptCollection(session: session, scene: scene, scroll: TranscriptScroll()))
        window.isHidden = false
    }

    func close() {
        window.isHidden = true
        hub.stop()
    }

    var list: UICollectionView? {
        func find(_ view: UIView) -> UICollectionView? { (view as? UICollectionView) ?? view.subviews.lazy.compactMap(find).first }
        return find(window)
    }
    var rows: Int { list.map { $0.numberOfSections == 0 ? 0 : $0.numberOfItems(inSection: 0) } ?? 0 }

    func settle() async throws {
        for _ in 0..<12 {
            window.layoutIfNeeded()
            try await Task.sleep(for: .milliseconds(50))
        }
    }

    /// Where a row is in the window.
    func place(_ row: Int) throws -> CGRect {
        let list = try #require(list)
        return try #require(list.layoutAttributesForItem(at: IndexPath(item: row, section: 0))).frame.offsetBy(dx: 0, dy: -list.contentOffset.y)
    }
}

/// Written with what the app had before questions stood in a conversation, so it can fail there.
@MainActor
@Test func whatASessionAsksYouStandsInItsConversation() async throws {
    let chat = try Conversation()
    defer { chat.close() }
    chat.host.lists([("jr-9", "other", "Another session's?")])
    try await chat.settle()
    #expect(chat.rows == 0, "another session's question isn't here")
    chat.host.lists([("jr-9", "other", "Another session's?"), ("jr-1", "s", "Which database?")])
    try await chat.settle()
    #expect(chat.rows == 1, "it asks something, and its conversation shows \(chat.rows) rows")
    if chat.rows == 1 { #expect(try chat.place(0).height > 150, "the card, with its answers") }
    // The terminal's own request too: both are there.
    chat.host.lists([("jr-1", "s", "Which database?")], asking: true)
    try await chat.settle()
    #expect(chat.rows == 2)
}

/// The terminal's request stays where it is as questions come and go over it.
@MainActor
@Test func aQuestionNeverMovesTheTerminalsRequest() async throws {
    let chat = try Conversation()
    defer { chat.close() }
    chat.host.lists([], asking: true)
    try await chat.settle()
    let was = try chat.place(0)
    chat.host.lists([("jr-1", "s", "Which database?")], asking: true)
    try await chat.settle()
    #expect(chat.rows == 2)
    let now = try chat.place(1)
    #expect(abs(now.minY - was.minY) < 1 && abs(now.height - was.height) < 1, "from \(was) to \(now)")
    #expect(try chat.place(0).maxY <= now.minY, "the question is over it")
    chat.host.lists([], asking: true)
    try await chat.settle()
    // Taken back: it says so where it was, and the request is the last still.
    let after = try chat.place(chat.rows - 1)
    #expect(abs(after.minY - was.minY) < 1, "from \(was) to \(after)")
}

/// The next question goes under the one that's up, which stays under the finger.
@MainActor
@Test func anotherQuestionDoesNotPushTheFirstUp() async throws {
    let chat = try Conversation()
    defer { chat.close() }
    // Three fill the page, so a fourth has no room without moving them.
    let three = [("jr-1", "s", "First?"), ("jr-2", "s", "Second?"), ("jr-3", "s", "Third?")]
    chat.host.lists(three)
    try await chat.settle()
    try #require(chat.rows == 3)
    let last = try chat.place(2)
    chat.host.lists(three + [("jr-4", "s", "Fourth?")])
    try await chat.settle()
    #expect(chat.rows == 4)
    let now = try chat.place(2)
    #expect(abs(now.minY - last.minY) < 1, "from \(last) to \(now)")
}
#endif
