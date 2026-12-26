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

// A question a session asks you itself stands in its conversation as in the Inbox: answered in one, it's
// over in both, and how it ended is said there until the conversation says it.

/// A host with the questions it's told to list, and how each ended.
private final class AskingHost: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var listed: [String]
    private var runs: [String: String] = [:]
    private var refusal: (Int, String, String)?
    private var over: [String]?
    private var read = 0
    private var transcript: Data?
    private var decided: [String] = []
    private var draft: String
    private let chat: Bool
    private var feeds: [AsyncThrowingStream<Data, any Error>.Continuation] = []

    /// `draft`: what the host keeps for the session's box. `chat`: it has a conversation.
    init(_ listed: [String], draft: String = "", chat: Bool = true) {
        self.listed = listed
        self.draft = draft
        self.chat = chat
    }
    var kept: String { lock.withLock { draft } }

    static func question(_ run: String, by uid: String?, at: Int, title: String = "Which database?", options: String = #"["Postgres","SQLite"]"#) -> String {
        let from = uid.map { #","from":{"uid":"\#($0)","title":"Build","agent":"claude"}"# } ?? ""
        return #"{"id":"jb-\#(run)","name":"\#(title)","runId":"\#(run)","title":"\#(title)","body":"","options":\#(options),"freeText":true,"askedAt":\#(at)\#(from)}"#
    }

    /// The list it sends from now on, to those listening too.
    func lists(_ questions: [String]) {
        let feeds = lock.withLock { listed = questions; return self.feeds }
        for feed in feeds { feed.yield(state) }
    }
    func ends(_ run: String, _ state: String, _ outcome: String) { lock.withLock { runs[run] = #"{"id":"\#(run)","state":"\#(state)","outcome":\#(outcome)}"# } }
    func refuses(_ status: Int, _ code: String, _ words: String) { lock.withLock { refusal = (status, code, words) } }
    var answers: [String] { lock.withLock { decided } }
    /// How many runs were asked for.
    var runsRead: Int { lock.withLock { read } }
    /// A host that says how questions ended (`askUser` 2).
    func says(_ over: [String]) { lock.withLock { self.over = over } }
    /// What was said in the session, each entry whole.
    func hasSaid(_ entries: [String]) {
        lock.withLock { transcript = Data("event: snapshot\ndata: {\"type\":\"snapshot\",\"reason\":\"initial\",\"harness\":\"claude\",\"entries\":[\(entries.joined(separator: ","))],\"floor\":0,\"head\":99,\"hasOlder\":false}\n\n".utf8) }
    }
    static func entry(_ seq: Int, at: Double, from: String? = nil) -> String {
        #"{"seq":\#(seq),"id":"e\#(seq)","role":"user","step":"","at":\#(at * 1000),"parts":[{"type":"text","text":"m\#(seq)"}]\#(from.map { #","from":\#($0)"# } ?? "")}"#
    }
    static func ended(_ run: String, by uid: String = "s", at: Double, from: String, text: String) -> String {
        #"{"runId":"\#(run)","uid":"\#(uid)","at":\#(at),"from":{"session":"\#(uid)","title":"Agent House","by":"ah","question":"Which database?","run":"\#(run)",\#(from)},"text":"\#(text)"}"#
    }

    private var state: Data {
        let over = lock.withLock { self.over }
        let window = #"{"id":"@1","uid":"s","name":"s","title":"Build","statusSource":"hook","project":"app","projectPath":"~/app","activity":1,"agent":"claude",\#(chat ? #""feed":"claude","# : "")"branch":"main","status":"busy","answerable":false}"#
        let state = #"{"api":28,"hostname":"box","windows":[\#(window)],"history":[],"presets":[],"features":{"jobs":3,"askUser":\#(over == nil ? 1 : 2)},"jobs":{"next":[],"running":[],"waiting":[\#(lock.withLock { listed }.joined(separator: ","))],"uncertain":[]\#(over.map { #","over":[\#($0.joined(separator: ","))]"# } ?? "")}}"#
        return Data("event: state\ndata: \(state)\n\n".utf8)
    }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let parts = (request.url?.path ?? "").split(separator: "/").map(String.init)
        if parts.last == "draft" {
            if request.httpMethod == "PUT", let said = try? JSONDecoder().decode([String: JSONValue].self, from: request.httpBody ?? Data())["text"]?.string { lock.withLock { draft = said } }
            let text = lock.withLock { draft }
            return respond(request, 200, text.isEmpty ? #"{"draft":null}"# : #"{"draft":{"text":"\#(text)","at":1,"device":"Mac","client":"m"}}"#)
        }
        guard parts.starts(with: ["api", "jobs", "runs"]), parts.count > 3 else { return respond(request, 200, #"{"jobs":[]}"#) }
        let run = parts[3]
        if parts.last == "decide" {
            let said = String(decoding: request.httpBody ?? Data(), as: UTF8.self)
            lock.withLock { decided.append("\(run) \(said)") }
            if let (status, code, words) = lock.withLock({ refusal }) { return respond(request, status, #"{"error":"\#(words)","code":"\#(code)"}"#) }
        } else {
            lock.withLock { read += 1 }
        }
        guard let body = lock.withLock({ runs[run] }) else { return respond(request, 404, #"{"error":"no such run","code":"not_found"}"#) }
        return respond(request, 200, body)
    }

    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) {
        guard request.url?.path == "/api/events" else {
            guard let page = lock.withLock({ transcript }) else { throw URLError(.unsupportedURL) }
            return (respond(request, 200, "").1, AsyncThrowingStream { $0.yield(page) })
        }
        let first = state
        return (respond(request, 200, "").1, AsyncThrowingStream { feed in
            lock.withLock { feeds.append(feed) }
            feed.yield(first)
        })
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
private func watching(_ host: AskingHost, asks: Int = 1) async throws -> (HubStore, SessionModel) {
    let api = APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPad", client: "c"))
    let hub = HubStore(api: api)
    hub.start()
    let session = SessionModel(key: "s", hub: hub, outbox: Outbox(), surface: .gui)
    try await soon("its questions show") { session.questions.count == asks }
    return (hub, session)
}

/// Opens its transcript once it knows it has one. It hears of its row a moment after the hub has it, and so after
/// its questions show; its screen opens the transcript when it does.
@MainActor
private func read(_ session: SessionModel) async throws {
    try await soon("it has a conversation") { session.hasGUI }
    session.stateChanged()
}

@MainActor
@Test func aSessionsQuestionsAreItsOwnTheOldestFirst() async throws {
    let host = AskingHost([
        AskingHost.question("jr-2", by: "s", at: 20, title: "Second?"),
        AskingHost.question("jr-9", by: "other", at: 5, title: "Another session's?"),
        AskingHost.question("jr-8", by: nil, at: 1, title: "A job's?"),
        AskingHost.question("jr-1", by: "s", at: 10, title: "First?"),
    ])
    let (hub, session) = try await watching(host, asks: 2)
    defer { hub.stop() }
    #expect(session.questions.map(\.title) == ["First?", "Second?"])
    #expect(hub.jobDecisions.count == 4, "the Inbox has them all")
    // It isn't stopped by them: its box writes to it, as ever.
    #expect(!session.waiting && session.ask == nil && session.gate == nil)
    #expect(session.questionsOver.isEmpty)
}

@MainActor
@Test func anAnswerIsOverInTheInboxAndTheConversationAtOnce() async throws {
    let host = AskingHost([AskingHost.question("jr-1", by: "s", at: 10)])
    host.ends("jr-1", "eligible", #"{"decision":"answered","choice":"Postgres","answer":"Postgres","person":true}"#)
    let (hub, session) = try await watching(host)
    defer { hub.stop() }
    hub.decisions.drafts["jr-1"] = "neither"
    // The same one twice: which of the two gets there first isn't given.
    async let first = hub.decisions.decide(run: "jr-1", .choice("Postgres"))
    async let second = hub.decisions.decide(run: "jr-1", .choice("Postgres"))
    let took = await [first, second]
    #expect(took.filter { $0 }.count == 1, "the second tap of two sends nothing")
    #expect(await hub.decisions.decide(run: "jr-1", .choice("SQLite")) == false)
    #expect(host.answers == [#"jr-1 {"choice":"Postgres"}"#])
    // The host lists it still.
    #expect(hub.jobs?.waiting.count == 1 && hub.jobDecisions.isEmpty && session.questions.isEmpty && hub.needsYou == 0)
    #expect(hub.decisions.drafts.isEmpty)
    try await soon("what was answered is said") { session.questionsOver.count == 1 }
    let over = try #require(session.questionsOver.first)
    #expect(over.from.ahLabel == "You answered" && over.from.question == "Which database?" && over.text == "Postgres")
    #expect(over.after == nil, "at the foot, until ah's own message is in")
}

/// How one ended somewhere else, as its conversation says it here.
@MainActor
@Test(arguments: [
    ("eligible", #"{"decision":"answered","answer":"Neither, a file","note":"small one"}"#, "Answered", "Neither, a file\n\nNote: small one", false),
    ("eligible", #"{"decision":"declined"}"#, "You closed a question", "You closed it without an answer.", false),
    ("eligible", #"{"decision":"expired"}"#, "Question expired", "It got no answer in the time it had.", false),
    // Told to nobody: it stays where the conversation was.
    ("cancelled", #"{"skippedBecause":"withdrawn by the session that asked"}"#, "Question withdrawn", "It was taken back: it needs no answer any more.", true),
    ("cancelled", #"{"decision":"expired"}"#, "Question expired", "It got no answer in the time it had.", true),
])
func aQuestionEndedElsewhereSaysHow(state: String, outcome: String, label: String, words: String, stays: Bool) async throws {
    let host = AskingHost([AskingHost.question("jr-1", by: "s", at: 10)])
    host.ends("jr-1", state, outcome)
    let (hub, session) = try await watching(host)
    defer { hub.stop() }
    host.lists([])
    try await soon("it says how it ended") { session.questionsOver.count == 1 }
    let over = try #require(session.questionsOver.first)
    #expect(session.questions.isEmpty && over.from.ahLabel == label && over.text == words && over.from.question == "Which database?")
    #expect((over.after != nil) == stays)
    #expect(host.answers.isEmpty)
}

/// A host that says it in its state is believed, and not asked again: one taken back is there when the
/// conversation is opened anew too.
@MainActor
@Test func theHostSaysHowAQuestionEnded() async throws {
    let host = AskingHost([AskingHost.question("jr-1", by: "s", at: 10)])
    host.says([])
    host.hasSaid([AskingHost.entry(1, at: 5), AskingHost.entry(2, at: 20)])
    let (hub, session) = try await watching(host)
    defer { hub.stop() }
    try await read(session)
    try await soon("the conversation is in") { session.feed.entries.count == 2 }
    host.says([
        AskingHost.ended("jr-1", at: 30, from: #""kind":"event","event":"withdrawn""#, text: "Taken back."),
        AskingHost.ended("jr-7", by: "other", at: 30, from: #""kind":"answer""#, text: "Another session's"),
    ])
    host.lists([])
    try await soon("it says how it ended") { session.questionsOver.count == 1 }
    let over = try #require(session.questionsOver.first)
    #expect(over.id == "jr-1" && over.from.ahLabel == "Question withdrawn" && over.text == "Taken back." && over.after == 2)
    let again = SessionModel(key: "s", hub: hub, outbox: Outbox(), surface: .gui)
    #expect(again.questionsOver.isEmpty, "not before its conversation is in: which came before it isn't known")
    try await read(again)
    try await soon("opened anew") { again.questionsOver == session.questionsOver }
    #expect(host.runsRead == 0)
}

/// Answered here, it's said at once, and once: the host's own takes its place.
@MainActor
@Test func anAnswerGivenHereIsSaidOnceThoughTheHostSaysItToo() async throws {
    let host = AskingHost([AskingHost.question("jr-1", by: "s", at: 10)])
    host.says([])
    host.hasSaid([AskingHost.entry(1, at: 5)])
    host.ends("jr-1", "eligible", #"{"decision":"answered","choice":"Postgres","answer":"Postgres"}"#)
    let (hub, session) = try await watching(host)
    defer { hub.stop() }
    try await read(session)
    try await soon("the conversation is in") { session.feed.entries.count == 1 }
    #expect(await hub.decisions.decide(run: "jr-1", .choice("Postgres")))
    try await soon("said at once") { session.questionsOver.map(\.text) == ["Postgres"] }
    host.says([AskingHost.ended("jr-1", at: 30, from: #""kind":"answer""#, text: "Postgres, says the host")])
    host.lists([])
    try await soon("the host's") { session.questionsOver.map(\.text) == ["Postgres, says the host"] }
}

/// The host lists every one of the last day. Each stands at its own time; one with a message here, and one from
/// before what's shown, doesn't.
@Test func whatTheHostListsStandsAtItsOwnTime() throws {
    func entry(_ seq: Int, at: Double, run: String? = nil) throws -> FeedEntry {
        let from = run.map { #"{"kind":"answer","by":"ah","session":"s","question":"Which?","run":"\#($0)"}"# }
        return try JSONDecoder().decode(FeedEntry.self, from: Data(AskingHost.entry(seq, at: at, from: from).utf8))
    }
    func over(_ run: String, _ kind: String, _ event: String? = nil, at: Double) -> JobsStateDTO.Over {
        .init(runId: run, uid: "s", at: at, from: MessageFrom(kind: kind, session: "s", event: event, by: "ah", question: "Which?", run: run), text: "")
    }
    let entries = try [entry(4, at: 10), entry(5, at: 20), entry(6, at: 30, run: "jr-told"), entry(7, at: 40)]
    let said = QuestionOver.said([
        over("jr-new", "answer", at: 45),
        over("jr-told", "answer", at: 25),
        over("jr-same-words", "answer", at: 25),
        over("jr-before", "event", "withdrawn", at: 9),
        over("jr-back", "event", "withdrawn", at: 12),
    ], in: entries)
    #expect(said.map(\.id) == ["jr-back", "jr-same-words", "jr-new"], "by time, the same words with another run too")
    #expect(said.map(\.after) == [4, 5, 7])
    #expect(QuestionOver.said([over("jr-new", "answer", at: 45)], in: []).isEmpty)
}

/// A host that has just started lists none for a moment: nothing has ended.
@MainActor
@Test func aQuestionOffTheListThatStillWaitsHasNotEnded() async throws {
    let asked = AskingHost.question("jr-1", by: "s", at: 10), host = AskingHost([asked])
    host.ends("jr-1", "waiting", "{}")
    let (hub, session) = try await watching(host)
    defer { hub.stop() }
    host.lists([])
    try await soon("off the list") { session.questions.isEmpty }
    try await Task.sleep(for: .milliseconds(200))
    #expect(session.questionsOver.isEmpty)
    host.lists([asked])
    try await soon("back") { session.questions.count == 1 }
}

@MainActor
@Test func aRefusedAnswerSaysWhyAndKeepsTheQuestionAndTheWords() async throws {
    let host = AskingHost([AskingHost.question("jr-1", by: "s", at: 10)])
    host.refuses(400, "invalid_decision", "an answer is at most 4000 characters")
    let (hub, session) = try await watching(host)
    defer { hub.stop() }
    hub.decisions.drafts["jr-1"] = "a long one"
    #expect(await hub.decisions.decide(run: "jr-1", .text("a long one")) == false)
    #expect(hub.decisions.refused["jr-1"] == "an answer is at most 4000 characters")
    #expect(session.questions.count == 1 && hub.decisions.drafts["jr-1"] == "a long one" && session.questionsOver.isEmpty)
}

/// Answered on another device a moment before: over here too, with that answer, and no failure.
@MainActor
@Test func anAnswerThatComesSecondShowsTheFirst() async throws {
    let host = AskingHost([AskingHost.question("jr-1", by: "s", at: 10)])
    host.refuses(409, "not_waiting", "it is eligible")
    host.ends("jr-1", "eligible", #"{"decision":"answered","choice":"SQLite","answer":"SQLite"}"#)
    let (hub, session) = try await watching(host)
    defer { hub.stop() }
    #expect(await hub.decisions.decide(run: "jr-1", .choice("Postgres")) == false)
    #expect(hub.decisions.refused.isEmpty && hub.decisions.error == nil && session.questions.isEmpty)
    let late = try #require(hub.decisions.late["jr-1"])
    #expect(late.words == "Postgres" && late.kind == .option && late.inBox == false && late.counted == "SQLite" && hub.jobDecisions.count == 1)
    hub.decisions.letGo("jr-1")
    try await soon("the answer that counted") { session.questionsOver.first?.text == "SQLite" }
}

/// Your own words, and somebody else was first: they go on in the session's box, and the card says what counted,
/// in the conversation and in the Inbox, until you put it away.
@MainActor
@Test func wordsThatComeSecondGoIntoTheEmptyBox() async throws {
    let host = AskingHost([AskingHost.question("jr-1", by: "s", at: 10)])
    host.refuses(409, "not_waiting", "it is eligible")
    host.ends("jr-1", "eligible", #"{"decision":"answered","choice":"SQLite","answer":"SQLite"}"#)
    let (hub, session) = try await watching(host)
    defer { hub.stop() }
    hub.decisions.drafts["jr-1"] = "Neither, a file"
    #expect(await hub.decisions.decide(run: "jr-1", .text("Neither, a file")) == false)
    let late = try #require(hub.decisions.late["jr-1"], "what you wrote is still somewhere")
    #expect(late.words == "Neither, a file" && late.first == "It was answered first:" && late.kind == .answer && late.counted == "SQLite")
    #expect(session.questions.isEmpty && session.questionCards.map(\.runId) == ["jr-1"] && hub.jobDecisions.map(\.runId) == ["jr-1"])
    try await soon("in the box, not sent") { session.composer.text == "Neither, a file" && hub.decisions.late["jr-1"]?.inBox == true }
    #expect(host.kept == "Neither, a file")
    // Off the host's list, the card is still there.
    host.lists([])
    try await soon("off the list") { hub.jobs?.waiting.isEmpty == true }
    #expect(session.questionCards.count == 1 && hub.jobDecisions.count == 1 && hub.openDecisions.isEmpty && hub.needsYou == 0 && session.questionsOver.isEmpty)
    hub.decisions.letGo("jr-1")
    #expect(session.questionCards.isEmpty && hub.jobDecisions.isEmpty)
    try await soon("then the line in the conversation") { session.questionsOver.map(\.text) == ["SQLite"] }
}

/// Who was first, where the host says: you, on another device, or somebody it can't name.
@MainActor
@Test(arguments: [(#""kind":"answer""#, "You answered it first, somewhere else:"), (#""kind":"event","event":"answered""#, "It was answered first, not by you:")])
func theCardSaysWhoWasFirst(from: String, first: String) async throws {
    let host = AskingHost([AskingHost.question("jr-1", by: "s", at: 10)])
    host.says([])
    host.ends("jr-1", "eligible", #"{"decision":"answered","answer":"SQLite"}"#)
    let (hub, _) = try await watching(host)
    defer { hub.stop() }
    hub.decisions.drafts["jr-1"] = "Neither"
    host.says([AskingHost.ended("jr-1", at: 30, from: from, text: "SQLite")])
    host.lists([])
    try await soon("the card stays") { hub.decisions.late["jr-1"] != nil }
    let late = try #require(hub.decisions.late["jr-1"])
    #expect(hub.decisions.first(late) == first && late.words == "Neither" && late.counted == "SQLite")
}

/// The box has something, here or as the host keeps it: that stays, and the words stay on the card.
@MainActor
@Test(arguments: [("typed here", "", true), ("", "from the Mac", true), ("", "", false)])
func wordsThatComeSecondNeverTakeTheBoxesPlace(here: String, there: String, chat: Bool) async throws {
    let host = AskingHost([AskingHost.question("jr-1", by: "s", at: 10)], draft: there, chat: chat)
    host.refuses(409, "not_waiting", "it is eligible")
    host.ends("jr-1", "eligible", #"{"decision":"declined"}"#)
    let (hub, session) = try await watching(host)
    defer { hub.stop() }
    if !here.isEmpty { session.composer.text = here }
    hub.decisions.drafts["jr-1"] = "Neither, a file"
    #expect(await hub.decisions.decide(run: "jr-1", .text("Neither, a file")) == false)
    try await soon("known") { hub.decisions.late["jr-1"]?.inBox != nil }
    let late = try #require(hub.decisions.late["jr-1"])
    #expect(late.inBox == false && late.words == "Neither, a file" && late.first == "It was dismissed first, without an answer." && late.counted == nil)
    #expect(session.composer.text == here && !host.kept.contains("Neither"))
}

/// No window has the session open: the words wait for it on the host.
@MainActor
@Test func wordsThatComeSecondWaitOnTheHostForASessionThatIsNotOpen() async throws {
    let host = AskingHost([AskingHost.question("jr-1", by: "s", at: 10)])
    host.refuses(409, "not_waiting", "it is eligible")
    host.ends("jr-1", "eligible", #"{"decision":"expired"}"#)
    let hub = HubStore(api: APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPad", client: "c")))
    hub.start()
    defer { hub.stop() }
    try await soon("listed") { hub.jobDecisions.count == 1 }
    hub.decisions.drafts["jr-1"] = "Neither, a file"
    #expect(await hub.decisions.decide(run: "jr-1", .text("Neither, a file")) == false)
    try await soon("kept") { host.kept == "Neither, a file" && hub.decisions.late["jr-1"]?.inBox == true }
}

/// The Inbox narrowed to a Space leaves out another Space's question; its session's conversation has it whatever
/// the Inbox shows. Answered, it's in neither.
@MainActor
@Test func aQuestionIsInItsSpaceAndItsConversationAndAnsweredInNeither() async throws {
    let host = AskingHost([AskingHost.question("jr-1", by: "s", at: 10), AskingHost.question("jr-2", by: "s", at: 20)])
    host.ends("jr-1", "eligible", #"{"decision":"answered","choice":"Postgres","answer":"Postgres"}"#)
    host.ends("jr-2", "eligible", #"{"decision":"declined"}"#)
    let (hub, session) = try await watching(host, asks: 2)
    defer { hub.stop() }
    let row = try #require(hub.row("s"))
    let own = try #require(SpaceNeeds.place(row)), another = InboxProject(host: "box", name: "orbit")
    func inbox(_ space: InboxProject?) -> [String] { hub.needs.narrowed(to: space).decisions.map(\.runId) }
    #expect(inbox(own) == ["jr-1", "jr-2"] && inbox(another).isEmpty && session.questions.map(\.runId) == ["jr-1", "jr-2"])
    #expect(await hub.decisions.decide(run: "jr-1", .choice("Postgres")))
    #expect(inbox(own) == ["jr-2"] && inbox(nil) == ["jr-2"] && session.questions.map(\.runId) == ["jr-2"])
    // One that came second keeps its card in the same places, and asks for nothing.
    host.refuses(409, "not_waiting", "it is eligible")
    #expect(await hub.decisions.decide(run: "jr-2", .text("Neither")) == false)
    #expect(inbox(own) == ["jr-2"] && inbox(another).isEmpty && session.questionCards.map(\.runId) == ["jr-2"])
    #expect(hub.needs.count == 0 && hub.needsYou == 0 && hub.needs.counts.isEmpty && hub.needs.placed == 0)
}

/// Not pressed yet: a question that ends while you write keeps its card, as it is until the host says how.
@MainActor
@Test func aQuestionThatEndsWhileYouWriteKeepsYourWords() async throws {
    let host = AskingHost([AskingHost.question("jr-1", by: "s", at: 10), AskingHost.question("jr-2", by: "s", at: 20)])
    host.ends("jr-1", "waiting", "{}")
    let (hub, session) = try await watching(host, asks: 2)
    defer { hub.stop() }
    hub.decisions.drafts["jr-1"] = "Neither"
    host.lists([AskingHost.question("jr-2", by: "s", at: 20)])
    try await soon("off the list") { hub.jobs?.waiting.count == 1 }
    #expect(session.questions.map(\.runId) == ["jr-1", "jr-2"] && hub.jobDecisions.map(\.runId) == ["jr-1", "jr-2"], "where it stood")
    #expect(hub.decisions.drafts["jr-1"] == "Neither" && hub.decisions.late.isEmpty)
    host.ends("jr-1", "cancelled", #"{"skippedBecause":"withdrawn by the session that asked"}"#)
    try await soon("how it ended") { hub.decisions.late["jr-1"]?.first == "The question was taken back first." }
    #expect(hub.decisions.late["jr-1"]?.words == "Neither" && hub.decisions.late["jr-1"]?.kind == .begun && session.composer.isEmpty && session.questions.map(\.runId) == ["jr-2"])
}

/// The host took the words, and the connection went before it said so: they're the answer.
@MainActor
@Test func wordsThatCountedAreNotLate() async throws {
    let host = AskingHost([AskingHost.question("jr-1", by: "s", at: 10)])
    host.refuses(500, "internal", "gone")
    host.ends("jr-1", "eligible", #"{"decision":"answered","answer":"Neither"}"#)
    let (hub, session) = try await watching(host)
    defer { hub.stop() }
    hub.decisions.drafts["jr-1"] = "Neither"
    #expect(await hub.decisions.decide(run: "jr-1", .text("Neither")) == false)
    host.lists([])
    try await soon("said") { session.questionsOver.first?.from.ahLabel == "You answered" }
    #expect(hub.decisions.late.isEmpty && session.questionCards.isEmpty && hub.jobDecisions.isEmpty && session.composer.isEmpty)
}

@Test func aKeptCardStaysBetweenItsNeighbours() {
    func asked(_ run: String) -> JobsStateDTO.Waiting { .init(id: run, name: "n", runId: run, title: run, body: "") }
    func placed(_ kept: [String], _ waiting: [String], _ order: [String]) -> [String] { JobsModel.placed(kept.map(asked), in: waiting.map(asked), as: order).map(\.runId) }
    #expect(placed(["b"], ["a", "c"], ["a", "b", "c"]) == ["a", "b", "c"])
    #expect(placed(["c", "b"], ["a", "d"], ["a", "b", "c", "d"]) == ["a", "b", "c", "d"])
    #expect(placed(["b"], ["c"], ["a", "b", "c"]) == ["b", "c"], "the one over it went")
    #expect(placed([], ["a"], ["b", "a"]) == ["a"])
}

/// "It asks you something", and it was answered before the conversation was there: the next question, hours
/// later, doesn't take you away from what you read.
@MainActor
@Test func aJumpToAQuestionIsNotKeptForTheNext() async throws {
    let host = AskingHost([AskingHost.question("jr-1", by: "s", at: 10)])
    host.ends("jr-1", "eligible", #"{"decision":"answered","answer":"SQLite"}"#)
    let (hub, session) = try await watching(host)
    defer { hub.stop() }
    session.goesToQuestion = true
    #expect(session.takeJumpToQuestion() && !session.takeJumpToQuestion(), "once")
    session.goesToQuestion = true
    host.lists([])
    try await soon("over") { session.questions.isEmpty }
    #expect(!session.takeJumpToQuestion())
    host.lists([AskingHost.question("jr-2", by: "s", at: 20)])
    try await soon("the next") { session.questions.count == 1 }
    #expect(!session.takeJumpToQuestion() && !session.goesToQuestion)
}

/// From the terminal of a session with no conversation: the Inbox may show one Space, its notes or its search.
@MainActor
@Test func theInboxOpensAtAQuestionWithEverySpaceShown() throws {
    let scene = SceneModel(sceneID: "asked", app: AppModel(services: AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(), transport: AskingHost([]),
        device: DeviceDescriptor(name: "iPad", client: "c"), allowLoopback: true
    )))
    scene.inboxProject = .outside
    scene.inboxShowsNotes = true
    scene.searchOpen = true
    scene.showInbox(at: "jr-1")
    #expect(scene.inboxProject == nil && !scene.inboxShowsNotes && !scene.searchOpen && scene.route == .inbox && scene.inboxGoesTo == "jr-1")
}

@Test func theHostsOwnWordTakesThePlaceOfTheApps() throws {
    let asked = JobsStateDTO.Waiting(id: "jb-1", name: "n", runId: "jr-1", title: "Which\n database?", body: "", freeText: true)
    let run = JobRunDTO(id: "jr-1", jobId: "jb-1", state: "running", outcome: .init(decision: "answered", answer: "Postgres"))
    let over = try #require(QuestionOver(asked, run: run, session: "s", newest: 7))
    #expect(over.from.ahLabel == "Answered", "nobody said it was you")
    #expect(over.from.question == "Which database?", "on one line, as the host has it")
    func entry(_ from: String?) throws -> FeedEntry {
        let from = from.map { #","from":\#($0)"# } ?? ""
        return try JSONDecoder().decode(FeedEntry.self, from: Data(#"{"seq":9,"id":"e","role":"user","step":"","at":0,"parts":[{"type":"text","text":"Postgres"}]\#(from)}"#.utf8))
    }
    #expect(try !over.isTold(in: [entry(nil)]), "your own words are no answer")
    #expect(try !over.isTold(in: [entry(#"{"kind":"answer","by":"ah","session":"s","question":"Which database?","run":"jr-2"}"#)]), "the same question, asked again")
    #expect(try !over.isTold(in: [entry(#"{"kind":"message","session":"x","question":"Which database?","run":"jr-1"}"#)]), "only ah's own")
    #expect(try over.isTold(in: [entry(#"{"kind":"answer","by":"ah","session":"s","question":"Which database?","run":"jr-1"}"#)]))
    #expect(try over.isTold(in: [entry(#"{"kind":"answer","by":"ah","session":"s","question":"Which database?"}"#)]), "an older host names no run")
}

@Test func whatStaysInTheConversationStaysWhereItWas() throws {
    let asked = JobsStateDTO.Waiting(id: "jb-1", name: "n", runId: "jr-1", title: "Which?", body: "", freeText: true)
    func over(_ newest: Int, _ state: String = "cancelled") throws -> QuestionOver { try #require(QuestionOver(asked, run: JobRunDTO(id: "jr-1", jobId: "jb-1", state: state, outcome: .init(decision: state == "cancelled" ? nil : "declined")), session: "s", newest: newest)) }
    // Blocks that start at 3, 10 and 20.
    for (newest, after) in [(-1, -1), (3, 0), (9, 0), (10, 1), (19, 1), (20, 2), (99, 2)] {
        #expect(try QuestionRows.places([over(newest)], starts: [3, 10, 20]).keys.sorted() == [after], "ended at \(newest)")
    }
    #expect(try QuestionRows.places([over(5)], starts: []).keys.sorted() == [-1])
    #expect(try QuestionRows.places([over(5, "eligible")], starts: [3]).isEmpty, "that one waits at the foot")
}
