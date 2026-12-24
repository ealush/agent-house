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

// An answer says which request it's for: one that has changed on the host, before this
// device heard of it, isn't answered, and the new one shows.

/// A host whose agent moves on to another request without this device hearing of it. As the real
/// one: an answer naming another request than the one on screen is refused, one naming none isn't.
private final class MovingOnHost: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var asking = "a1"
    private var typedInto: [String] = []
    private var sent: [String?] = []
    private var up = true
    /// The request each answer said it was for.
    var prompts: [String?] { lock.withLock { sent } }
    func show(_ on: Bool) { lock.withLock { up = on } }
    /// The requests an answer was typed into.
    var answered: [String] { lock.withLock { typedInto } }
    func moveOn() { lock.withLock { asking = "a2" } }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let path = request.url?.path ?? ""
        guard ["/answer", "/choose", "/questions"].contains(where: path.hasSuffix) else { return respond(request, 404, #"{"error":"not found"}"#) }
        let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
        let prompt = body?["prompt"] as? String
        return lock.withLock {
            sent.append(prompt)
            if let prompt, prompt != asking { return respond(request, 409, #"{"error":"it is asking something else now","code":"prompt_changed"}"#) }
            typedInto.append(asking)
            return respond(request, 200, #"{"ok":true,"label":"Yes"}"#)
        }
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) {
        guard request.url?.path == "/api/events" else { throw URLError(.unsupportedURL) }
        let (id, up) = lock.withLock { (asking, self.up) }
        let command = id == "a1" ? "ls" : "rm -rf build"
        let window = #"{"id":"@1","uid":"s","name":"s","title":"Build","statusSource":"hook","project":"app","projectPath":"~/app","status":"waiting","activity":1,"agent":"claude","feed":"claude","branch":"main","askId":"\#(id)","answerable":true,"ask":{"kind":"command","text":"\#(command)","options":[{"key":"1","label":"Yes"},{"key":"2","label":"No"}]}}"#
        let state = #"{"api":28,"hostname":"box","windows":[\#(up ? window : "")],"history":[],"presets":[],"features":{}}"#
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

/// The three ways to answer from a session.
enum Answered: CaseIterable, Sendable { case approve, deny, one }

@MainActor
private func answer(_ how: Answered, _ session: SessionModel, prompt: String?) async throws {
    switch how {
    case .approve: await session.answer(approve: true, prompt: prompt)
    case .deny: await session.answer(approve: false, prompt: prompt)
    case .one: await session.choose(try #require(session.row?.dto.ask?.options?.first), prompt: prompt)
    }
}

@MainActor
private func watching(_ host: MovingOnHost) async throws -> (HubStore, SessionModel) {
    let api = APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPad", client: "c"))
    let hub = HubStore(api: api)
    hub.start()
    let session = SessionModel(key: "s", hub: hub, outbox: Outbox(), surface: .gui)
    try await soon("the first request shows") { session.row?.dto.askId == "a1" }
    return (hub, session)
}

@MainActor
@Test(arguments: Answered.allCases)
func anAnswerToARequestThatHasChangedIsNotSentAndTheNewOneShows(_ how: Answered) async throws {
    let host = MovingOnHost()
    let (hub, session) = try await watching(host)
    defer { hub.stop() }

    host.moveOn()
    #expect(session.row?.dto.ask?.text == "ls", "this device hasn't heard")
    try await answer(how, session, prompt: session.row?.dto.askId)
    #expect(host.answered.isEmpty, "nothing was typed into the request nobody here has read")
    try await soon("the new request takes its place") { session.row?.dto.askId == "a2" }
    #expect(session.row?.dto.ask?.text == "rm -rf build")
    #expect(session.notices.map(\.text) == [SessionModel.askChanged])
    #expect(session.notices.allSatisfy { $0.tone != .error }, "it's news, not a failure")

    // Read and answered, it goes through.
    try await answer(how, session, prompt: session.row?.dto.askId)
    #expect(host.answered == ["a2"])
}

/// The new request arrives between the press and the call: the answer is still for the first.
@MainActor
@Test(arguments: Answered.allCases)
func anAnswerIsForTheRequestThatWasOnScreenWhenItWasPressed(_ how: Answered) async throws {
    let host = MovingOnHost()
    let (hub, session) = try await watching(host)
    defer { hub.stop() }
    let pressed = session.row?.dto.askId
    host.moveOn()
    hub.resync()
    try await soon("the app has the new one already") { session.row?.dto.askId == "a2" }
    try await answer(how, session, prompt: pressed)
    #expect(host.answered.isEmpty)
}

/// A question's answers are row numbers: every shape of them says which request it's for.
@MainActor
@Test(arguments: 0..<3)
func aQuestionsAnswerSaysWhichRequestItIsFor(_ shape: Int) async throws {
    let host = MovingOnHost()
    let (hub, _) = try await watching(host)
    defer { hub.stop() }
    let picked = QuestionAnswer(picked: [0])
    func send(_ prompt: String) async throws {
        switch shape {
        case 0: try await hub.api.answerQuestions("s", [picked], prompt: prompt)
        case 1: try await hub.api.answerQuestion("s", question: "Which?", answer: picked, prompt: prompt)
        default: try await hub.api.chatAboutQuestions("s", question: nil, prompt: prompt)
        }
    }
    try await send("a1")
    #expect(host.answered == ["a1"])
    host.moveOn()
    await #expect(throws: APIError.promptChanged("it is asking something else now")) { try await send("a1") }
    #expect(host.prompts == ["a1", "a1"])
    #expect(host.answered == ["a1"])
}

/// The session drops off the list and is back, asking the same: nobody has read it since.
@MainActor
@Test func aRequestThatComesBackWithItsSessionTakesAMomentAgain() async throws {
    let host = MovingOnHost()
    let (hub, session) = try await watching(host)
    defer { hub.stop() }
    // Waited for, not timed: the moment starts when the session hears of the request, and with every
    // test on the main actor that can be long after its row is there.
    try await soon("up for a moment, it takes a key") { session.keyAnswers() }
    host.show(false)
    hub.resync()
    // Only with no request at all would it have taken one a minute ago.
    try await soon("the session heard that it's gone") { session.row == nil && session.answerGate.takes(at: .now - .seconds(60)) }
    let gone = ContinuousClock.now
    host.show(true)
    hub.resync()
    try await soon("it's back") { session.row != nil }
    _ = session.keyAnswers()
    #expect(!session.answerGate.takes(at: gone + AnswerGate.settle), "its moment starts when it's back")
    try await soon("then it takes a key again") { session.keyAnswers() }
}

/// Asked again in the same words, a question starts with nothing picked and nothing sent.
@MainActor
@Test func aRequestThatIsOverTakesItsFormWithIt() async throws {
    final class Form {}
    let store = AskFormStore()
    let first = store.model("a") { Form() }
    #expect(store.model("a") { Form() } === first, "drawn again, it's the same one")
    store.forget()
    #expect(store.model("a") { Form() } !== first)
}
