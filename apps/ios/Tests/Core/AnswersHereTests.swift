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

// A request answered here is over here at once, though the host goes on saying "waiting" for a
// while: its card goes, nothing is sent twice, and nobody is told off for it.

/// A host that shows what it's told to, whatever has been answered.
private final class StaleHost: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var asking: String? = "a1"
    private var refusal: (Int, String)?
    private var holding = false
    private var sent = 0

    /// The request it shows; nil: it works.
    func shows(_ id: String?) { lock.withLock { asking = id } }
    /// What the next answers get instead of a yes.
    func refuses(_ status: Int, _ code: String) { lock.withLock { refusal = (status, code) } }
    func takes() { lock.withLock { refusal = nil } }
    /// Answers stay on their way until it lets go.
    func holds(_ on: Bool) { lock.withLock { holding = on } }
    var answers: Int { lock.withLock { sent } }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let path = request.url?.path ?? ""
        guard ["/answer", "/choose", "/questions"].contains(where: path.hasSuffix) else { return respond(request, 404, #"{"error":"not found"}"#) }
        lock.withLock { sent += 1 }
        while lock.withLock({ holding }) { try await Task.sleep(for: .milliseconds(5)) }
        guard let (status, code) = lock.withLock({ refusal }) else { return respond(request, 200, #"{"ok":true,"label":"Yes"}"#) }
        return respond(request, status, #"{"error":"that prompt was just answered","code":"\#(code)"}"#)
    }

    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) {
        guard request.url?.path == "/api/events" else { throw URLError(.unsupportedURL) }
        let ask = lock.withLock { asking }.map { id in
            #""status":"waiting","askId":"\#(id)","answerable":true,"ask":{"kind":"command","text":"ls","options":[{"key":"1","label":"Yes"},{"key":"2","label":"No"}]}"#
        }
        let window = #"{"id":"@1","uid":"s","name":"s","title":"Build","statusSource":"hook","project":"app","projectPath":"~/app","activity":1,"agent":"claude","feed":"claude","branch":"main",\#(ask ?? #""status":"busy","answerable":false"#)}"#
        let state = #"{"api":28,"hostname":"box","windows":[\#(window)],"history":[],"presets":[],"features":{}}"#
        return (respond(request, 200, "").1, AsyncThrowingStream { $0.yield(Data("event: state\ndata: \(state)\n\n".utf8)) })
    }

    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
    private func respond(_ request: URLRequest, _ status: Int, _ body: String) -> (Data, HTTPURLResponse) {
        (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }
}

@MainActor
private func soon(_ what: Comment, _ met: () -> Bool) async throws {
    for _ in 0..<200 where !met() { try await Task.sleep(for: .milliseconds(20)) }
    #expect(met(), what)
}

@MainActor
private func watching(_ host: StaleHost, patience: Duration = .seconds(60)) async throws -> (HubStore, SessionModel) {
    let api = APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPad", client: "c"))
    let hub = HubStore(api: api)
    hub.answerPatience = patience
    hub.start()
    let session = SessionModel(key: "s", hub: hub, outbox: Outbox(), surface: .gui)
    try await soon("the request shows") { session.row?.dto.askId == "a1" }
    return (hub, session)
}

/// The three ways to answer from a session.
private enum How: CaseIterable, Sendable { case approve, deny, one }

@MainActor
private func answer(_ how: How, _ session: SessionModel) async throws {
    switch how {
    case .approve: await session.answer(approve: true, prompt: "a1")
    case .deny: await session.answer(approve: false, prompt: "a1")
    case .one: await session.choose(.init(key: "1", label: "Yes"), prompt: "a1")
    }
}

@MainActor
private func waits(_ hub: HubStore) -> Bool {
    hub.needsYou > 0 || !InboxSections(rows: hub.rows, reviews: [], hostsOnline: 1, hostsTotal: 1, narrow: true).waiting.isEmpty
}

@MainActor
@Test(arguments: How.allCases)
private func anAnsweredRequestIsOverHereWhateverTheHostStillSays(_ how: How) async throws {
    let host = StaleHost()
    let (hub, session) = try await watching(host)
    defer { hub.stop() }
    #expect(waits(hub))

    try await answer(how, session)
    #expect(!waits(hub), "its card and the badge are gone")
    #expect(!session.waiting, "and the conversation's")
    #expect(session.row?.dto.ask == nil)

    // The host says "waiting" once more, as its stream does a moment after an answer.
    let seen = hub.lastUpdated
    hub.resync()
    try await soon("the host has said it again") { hub.lastUpdated != seen }
    #expect(!waits(hub))
    #expect(session.notices.allSatisfy { $0.tone == .info })
}

@MainActor
@Test func aRequestTheHostStillShowsWellAfterComesBack() async throws {
    let host = StaleHost()
    let (hub, session) = try await watching(host, patience: .milliseconds(300))
    defer { hub.stop() }
    await session.answer(approve: true, prompt: "a1")
    #expect(!waits(hub))
    try await soon("the answer didn't take: it can be given again") { waits(hub) }
    await session.answer(approve: true, prompt: "a1")
    #expect(host.answers == 2)
    #expect(!waits(hub))
}

@MainActor
@Test func theNextRequestShowsAtOnce() async throws {
    let host = StaleHost()
    let (hub, session) = try await watching(host)
    defer { hub.stop() }
    await session.answer(approve: true, prompt: "a1")
    host.shows("a2")
    hub.resync()
    try await soon("another request") { session.row?.dto.askId == "a2" }

    // The same words again, once it has worked in between, are another request too.
    await session.answer(approve: true, prompt: "a2")
    host.shows(nil)
    hub.resync()
    try await soon("the host saw it work") { hub.answers.isEmpty }
    host.shows("a2")
    hub.resync()
    try await soon("asked again") { session.row?.dto.askId == "a2" }
}

/// The agent asked the same thing again before the first answer's yes had come back.
@MainActor
@Test func aRequestAskedAgainWhileTheAnswerWasOnItsWayIsntTakenForTheOldOne() async throws {
    let host = StaleHost()
    let (hub, session) = try await watching(host)
    defer { hub.stop() }
    host.holds(true)
    let first = Task { await session.answer(approve: true, prompt: "a1") }
    try await soon("it's on its way") { host.answers == 1 }
    host.shows(nil)
    hub.resync()
    try await soon("the agent works") { session.row?.dto.status == .busy }
    host.shows("a1")
    hub.resync()
    try await soon("and asks again") { session.row?.dto.askId == "a1" }
    host.holds(false)
    await first.value
    #expect(session.row?.dto.askId == "a1", "nobody has answered this one")
}

@MainActor
@Test func aSecondTapWhileTheFirstIsOnItsWaySendsNothing() async throws {
    let host = StaleHost()
    let (hub, session) = try await watching(host)
    defer { hub.stop() }
    host.holds(true)
    let first = Task { await session.answer(approve: true, prompt: "a1") }
    try await soon("it's on its way") { host.answers == 1 }
    #expect(hub.answering(try #require(session.row)) == "approve", "the button says so")
    #expect(waits(hub), "not over before the host took it")
    let more = [
        Task { await session.answer(approve: false, prompt: "a1") },
        Task { await session.choose(.init(key: "2", label: "No"), prompt: "a1") },
    ]
    try await Task.sleep(for: .milliseconds(100))
    #expect(host.answers == 1)
    host.holds(false)
    await first.value
    for one in more { await one.value }
    await session.answer(approve: true, prompt: "a1")
    await session.choose(.init(key: "2", label: "No"), prompt: "a1")
    #expect(host.answers == 1)
    #expect(session.notices.isEmpty)
}

@MainActor
@Test(arguments: ["already_answered", "not_waiting"])
func aRefusalForARequestAnsweredHereIsntToldToAnyone(_ code: String) async throws {
    let host = StaleHost()
    let (hub, session) = try await watching(host, patience: .milliseconds(200))
    defer { hub.stop() }
    await session.answer(approve: true, prompt: "a1")
    try await soon("the host still shows it") { waits(hub) }
    host.refuses(409, code)
    hub.answerPatience = .seconds(60)
    await session.answer(approve: true, prompt: "a1")
    #expect(session.notices.isEmpty)
    #expect(!waits(hub), "the host has said it's over")
}

@MainActor
@Test(arguments: ["already_answered", "not_waiting"])
func aRequestAnsweredElsewhereGoesWithOneQuietLine(_ code: String) async throws {
    let host = StaleHost()
    let (hub, session) = try await watching(host)
    defer { hub.stop() }
    host.refuses(409, code)
    await session.answer(approve: true, prompt: "a1")
    await session.answer(approve: true, prompt: "a1")
    #expect(session.notices.map(\.text) == [AnswerOutcome.overWords])
    #expect(session.notices.allSatisfy { $0.tone == .info }, "it's news, not a failure")
    #expect(!waits(hub))
}

/// What the finger is told of an answer: that it worked only when the host took it, and nothing for
/// a press whose answer is on its way already.
@MainActor
@Test func onlyAnAnswerTheHostTookHasWorked() async throws {
    for (status, code, worked) in [(200, "", true), (409, "prompt_changed", false), (409, "not_waiting", false), (500, "", false)] {
        let host = StaleHost()
        let (hub, session) = try await watching(host)
        defer { hub.stop() }
        if status != 200 { host.refuses(status, code) }
        host.holds(true)
        let first = Task { await hub.answer("s", "approve", prompt: "a1") { try await session.api.answer("s", approve: true, prompt: "a1") } }
        try await soon("on its way") { host.answers == 1 }
        #expect(await hub.answer("s", "approve", prompt: "a1") {}.worked == nil)
        host.holds(false)
        #expect(await first.value.worked == worked, "\(status) \(code)")
    }
}

@MainActor
@Test func anAnswerThatDidntGoThroughLeavesTheRequestToBeAnsweredAgain() async throws {
    let host = StaleHost()
    let (hub, session) = try await watching(host)
    defer { hub.stop() }
    host.refuses(500, "")
    await session.answer(approve: true, prompt: "a1")
    #expect(waits(hub))
    #expect(session.notices.map(\.tone) == [.error])
    host.takes()
    await session.answer(approve: true, prompt: "a1")
    #expect(!waits(hub))
}

/// A dialog asked a question at a time: the next one isn't hidden by the answer to the last.
@Test func aDialogsNextQuestionIsAnotherRequest() {
    let first = AskedRequest(id: "a1", step: 0)
    #expect(first.matches(AskedRequest(id: "a1", step: 0)))
    #expect(!first.matches(AskedRequest(id: "a1", step: 1)))
    #expect(first.matches(AskedRequest(id: "a1")), "a notification doesn't say which")
    #expect(!first.matches(AskedRequest(id: "a2", step: 0)))
}

@MainActor
@Test func theSameWordsDontStack() async throws {
    let services = AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()),
        keys: MemoryDeviceKeyStore(),
        transport: URLSessionTransport(),
        device: DeviceDescriptor(name: "iPhone", client: DeviceDescriptor.newClientID()),
        allowLoopback: true
    )
    let scene = SceneModel(sceneID: "stack", app: AppModel(services: services))
    for _ in 0..<3 { scene.toast("Couldn’t approve", error: true) }
    #expect(scene.toasts.map(\.text) == ["Couldn’t approve"])
    #expect(scene.toasts.first?.again == 2, "its time starts over")
    scene.toast("Couldn’t approve")
    #expect(scene.toasts.count == 2, "a failure and news aren't the same")
    for _ in 0..<2 { scene.toast("Archived", undo: {}) }
    #expect(scene.toasts.count == 4, "each has its own to undo")

    let (hub, session) = try await watching(StaleHost())
    defer { hub.stop() }
    for _ in 0..<3 { session.notify("Couldn’t approve", tone: .error) }
    #expect(session.notices.count == 1)
    #expect(session.notices.first?.again == 2)
}
