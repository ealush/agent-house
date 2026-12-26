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
    private var decided: [String] = []
    private var feeds: [AsyncThrowingStream<Data, any Error>.Continuation] = []

    init(_ listed: [String]) { self.listed = listed }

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

    private var state: Data {
        let window = #"{"id":"@1","uid":"s","name":"s","title":"Build","statusSource":"hook","project":"app","projectPath":"~/app","activity":1,"agent":"claude","feed":"claude","branch":"main","status":"busy","answerable":false}"#
        let state = #"{"api":28,"hostname":"box","windows":[\#(window)],"history":[],"presets":[],"features":{"jobs":3,"askUser":1},"jobs":{"next":[],"running":[],"waiting":[\#(lock.withLock { listed }.joined(separator: ","))],"uncertain":[]}}"#
        return Data("event: state\ndata: \(state)\n\n".utf8)
    }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let parts = (request.url?.path ?? "").split(separator: "/").map(String.init)
        guard parts.starts(with: ["api", "jobs", "runs"]), parts.count > 3 else { return respond(request, 200, #"{"jobs":[]}"#) }
        let run = parts[3]
        if parts.last == "decide" {
            let said = String(decoding: request.httpBody ?? Data(), as: UTF8.self)
            lock.withLock { decided.append("\(run) \(said)") }
            if let (status, code, words) = lock.withLock({ refusal }) { return respond(request, status, #"{"error":"\#(words)","code":"\#(code)"}"#) }
        }
        guard let body = lock.withLock({ runs[run] }) else { return respond(request, 404, #"{"error":"no such run","code":"not_found"}"#) }
        return respond(request, 200, body)
    }

    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) {
        guard request.url?.path == "/api/events" else { throw URLError(.unsupportedURL) }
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
    async let first = hub.decisions.decide(run: "jr-1", .choice("Postgres"))
    async let second = hub.decisions.decide(run: "jr-1", .choice("SQLite"))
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
    ("eligible", #"{"decision":"answered","answer":"Neither, a file","note":"small one"}"#, "You answered", "Neither, a file\n\nNote: small one", false),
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
    try await soon("the answer that counted") { session.questionsOver.first?.text == "SQLite" }
}

@Test func theHostsOwnWordTakesThePlaceOfTheApps() throws {
    let asked = JobsStateDTO.Waiting(id: "jb-1", name: "n", runId: "jr-1", title: "Which\n database?", body: "", freeText: true)
    let run = JobRunDTO(id: "jr-1", jobId: "jb-1", state: "running", outcome: .init(decision: "answered", answer: "Postgres"))
    let over = try #require(QuestionOver(asked, run: run, session: "s", newest: 7))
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
