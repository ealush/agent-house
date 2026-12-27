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

// You answer; the same session's next request comes up on the same spot; the second press of an impatient finger, half a
// second to a second after the first, gave it a yes nobody had read (`YourAnswers`).

/// A card with its door, the presses its window saw, and what was answered so far.
@MainActor
private final class Card {
    let presses = PressesDown()
    let yours: YourAnswers
    let door: AnswerDoor
    private(set) var ask = SessionAsk(session: "s", name: "")
    private(set) var asked = ""

    init(_ yours: YourAnswers = YourAnswers(), usual: TimeInterval = 0.4) {
        self.yours = yours
        door = AnswerDoor(moment: usual, presses: presses)
    }

    private var shown: AskOnCard { AskOnCard(ask: ask, yours: yours) }

    /// On screen at once. `among`: what it stands among.
    func shows(_ ask: SessionAsk, among: String = "", at now: TimeInterval) {
        (self.ask, asked) = (ask, ask.name + among)
        if door.asks(asked, of: shown, now: now) { door.drawn(at: now) }
    }

    func shows(_ name: String, of session: String = "s", at now: TimeInterval) { shows(SessionAsk(session: session, name: name), at: now) }

    func tap(at now: TimeInterval) -> Bool {
        presses.finger(1, at: now)
        presses.lifted(1, at: now + 0.05)
        return door.takes(asked, of: shown, now: now + 0.05)
    }

    func key(at now: TimeInterval) -> Bool {
        presses.key(40, at: now)
        defer { presses.keyUp(40, at: now) }
        return door.takes(asked, of: shown, now: now)
    }

    /// Answered with a tap: what it asks counts as answered then.
    func answers(at now: TimeInterval) {
        #expect(tap(at: now), "it has stood")
        yours.answered(ask, at: now)
    }
}

@MainActor
@Test(arguments: [0.4, 0.6], [true, false])
func whatASessionAsksNextAfterYourAnswerRestsASecond(_ usual: TimeInterval, _ byKey: Bool) {
    let card = Card(usual: usual)
    card.shows("one", at: 0)
    card.answers(at: 10)
    card.shows("two", at: 10.1)
    let press = { byKey ? card.key(at: $0) : card.tap(at: $0) }
    for late in [0.1, 0.45, 0.65, 0.95] { #expect(!press(10.1 + late), "\(late) s after it came") }
    #expect(press(11.15), "read, it's answered at once")
    // Nothing answered since: what comes after that is held as ever, once it isn't right after your answer.
    card.shows("three", at: 20)
    #expect(!press(20 + usual - 0.05))
    #expect(press(20 + usual + 0.05))
}

@MainActor
@Test func theCardMayHaveGoneInBetween() {
    for (came, rests) in [(10.3, true), (14.9, true), (15.1, false), (60, false)] {
        let yours = YourAnswers(), first = Card(yours), next = Card(yours)
        first.shows("one", at: 0)
        first.answers(at: 10)
        next.shows("two", at: came)
        #expect(next.tap(at: came + 0.6) == !rests, "a card of its own, \(came - 10) s after the answer")
        #expect(next.tap(at: came + 1.05))
    }
    // On a slow line the one you answered stood there all along.
    let card = Card()
    card.shows("one", at: 0)
    card.answers(at: 10)
    card.shows("two", at: 60)
    #expect(!card.tap(at: 60.9))
    #expect(card.tap(at: 61.05))
}

/// Refused or lost on its way, the answer was none: the request it was for takes the next press.
@MainActor
@Test func theRequestYouAnsweredIsFreeAgain() {
    let yours = YourAnswers(), card = Card(yours)
    card.shows("one", at: 0)
    card.answers(at: 10)
    #expect(card.tap(at: 10.3), "it never left")
    // Gone as the host took it, and back as the host still asks it.
    let back = Card(yours)
    back.shows("one", at: 11)
    #expect(back.tap(at: 11.45))
    // The next one was there for a moment, and it's this one after all.
    card.shows("two", at: 12)
    card.shows("one", at: 12.2)
    #expect(card.tap(at: 12.65))
}

@MainActor
@Test func whatIsNotTheNextAfterYourAnswerWaitsAsEver() {
    let yours = YourAnswers(), card = Card(yours)
    card.shows("one", at: 0)
    card.shows("two", at: 10)
    #expect(card.tap(at: 10.45), "you answered nothing")
    card.answers(at: 11)
    let other = Card(yours)
    other.shows("three", of: "t", at: 11.1)
    #expect(other.tap(at: 11.55), "another session's")
}

@MainActor
@Test func theNextPartOfYourQuestionIsNoNextRequest() {
    func part(_ answered: Int, of total: Int = 3, turn: Double? = 5) -> SessionAsk { SessionAsk(session: "s", name: "part \(answered)", part: .init(turn: turn, total: total, answered: answered)) }
    for (next, rests) in [(part(1), false), (part(2), true), (part(1, of: 4), true), (part(1, turn: 6), true), (part(1, turn: nil), true), (SessionAsk(session: "s", name: "look back"), true)] {
        let card = Card()
        card.shows(part(0), at: 0)
        card.answers(at: 10)
        card.shows(next, at: 10.1)
        #expect(card.tap(at: 10.7) == !rests, "\(next)")
    }
}

/// A card beside it that comes or goes holds it for its own moment, and never makes the second shorter or a new one.
@MainActor
@Test func theSecondIsTheRequestsWhateverMovesRoundIt() {
    let card = Card(), two = SessionAsk(session: "s", name: "two")
    card.shows("one", at: 0)
    card.answers(at: 10)
    card.shows(two, among: " a", at: 10.1)
    card.shows(two, at: 10.3)
    #expect(!card.tap(at: 10.95))
    #expect(card.tap(at: 11.15))
    card.shows(two, among: " b", at: 12)
    #expect(!card.tap(at: 12.3))
    #expect(card.tap(at: 12.45))
}

/// Its button has the next one before the card says so.
@MainActor
@Test func aPressAheadOfTheCardStartsTheSecondAndNothingLocksForGood() {
    let card = Card(), two = AskOnCard(ask: SessionAsk(session: "s", name: "two"), yours: card.yours)
    card.shows("one", at: 0)
    card.answers(at: 10)
    #expect(!card.door.takes("two", of: two, now: 10.1))
    #expect(!card.door.takes("two", of: two, now: 10.8))
    #expect(card.door.takes("two", of: two, now: 11.15), "though the card never said it")
    // It says so at last: from then on, as it's drawn.
    card.shows("three", at: 20)
    card.answers(at: 21)
    let four = AskOnCard(ask: SessionAsk(session: "s", name: "four"), yours: card.yours)
    #expect(!card.door.takes("four", of: four, now: 21.1))
    card.shows("four", at: 21.4)
    #expect(!card.tap(at: 22.3))
    #expect(card.tap(at: 22.45))
}

// MARK: Every way an answer goes

/// A host that asks what it's told to, a request or a question of the agent's own, and answers as it's told.
private final class Host: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var asking: String? = "a1"
    private var questions: [String] = []
    private var refusal: (Int, String)?

    func shows(_ id: String?, questions: [String] = []) { lock.withLock { (asking, self.questions) = (id, questions) } }
    func refuses(_ status: Int, _ code: String) { lock.withLock { refusal = (status, code) } }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let path = request.url?.path ?? ""
        if let (status, code) = lock.withLock({ refusal }) { return respond(request, status, #"{"error":"no","code":"\#(code)"}"#) }
        if ["/answer", "/choose"].contains(where: path.hasSuffix) { return respond(request, 200, #"{"ok":true,"label":"Yes"}"#) }
        return respond(request, 404, #"{"error":"not found"}"#)
    }

    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) {
        guard request.url?.path == "/api/events" else { throw URLError(.unsupportedURL) }
        let (id, runs) = lock.withLock { (asking, questions) }
        let ask = id.map { #""status":"waiting","askId":"\#($0)","answerable":true,"ask":{"kind":"command","text":"ls","options":[{"key":"1","label":"Yes"},{"key":"2","label":"No"}]}"# }
        let window = #"{"id":"@1","uid":"s","name":"s","title":"Build","statusSource":"hook","project":"app","projectPath":"~/app","activity":1,"agent":"claude","feed":"claude","branch":"main",\#(ask ?? #""status":"busy","answerable":false"#)}"#
        let waiting = runs.map { #"{"id":"jb-\#($0)","name":"Build","runId":"\#($0)","title":"Which?","body":"","options":["A","B"],"askedAt":10,"from":{"uid":"s","title":"Build"}}"# }.joined(separator: ",")
        let state = #"{"api":28,"hostname":"box","windows":[\#(window)],"history":[],"presets":[],"features":{"jobs":3,"askUser":1},"jobs":{"next":[],"running":[],"waiting":[\#(waiting)],"uncertain":[]}}"#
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
    try #require(met(), what)
}

private enum Way: CaseIterable, Sendable { case card, chord, row, number, question, lost, refused }

@MainActor
@Test(arguments: Way.allCases)
private func everyAnswerCounts(_ way: Way) async throws {
    let host = Host()
    if way == .question { host.shows(nil, questions: ["jr-1"]) }
    let api = APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPad", client: "c"))
    let hub = HubStore(api: api)
    hub.start()
    defer { hub.stop() }
    let session = SessionModel(key: "s", hub: hub, outbox: Outbox(), surface: .gui)
    try await soon("it asks") { way == .question ? session.questions.count == 1 : session.row?.dto.askId == "a1" }

    switch way {
    case .card: #expect(await hub.answer("s", "approve", prompt: "a1") {} == .taken)
    case .chord: await session.answer(approve: true, prompt: "a1")
    case .row: await session.choose(.init(key: "1", label: "Yes"), prompt: "a1")
    case .number:
        let row = try #require(session.row), long = ProcessInfo.processInfo.systemUptime - 60
        let door = AnswerDoor(presses: PressesDown())
        _ = door.asks(row.asked, now: long)
        door.drawn(at: long)
        session.sight.stands(.init(request: row.asked, door: door, yes: true, begins: { true }), of: ObjectIdentifier(host))
        #expect(session.composer.mayChoose("1"))
    case .question: _ = await hub.decisions.decide(run: "jr-1", .choice("A"))
    case .lost:
        host.refuses(500, "")
        await session.answer(approve: true, prompt: "a1")
        #expect(session.waiting, "it can be answered again")
    case .refused:
        host.refuses(409, "prompt_changed")
        await session.answer(approve: true, prompt: "a1")
    }
    let now = ProcessInfo.processInfo.systemUptime
    if way != .question {
        let same = AnswerDoor(moment: 0.4, presses: PressesDown())
        let one = SessionAsk(session: "s", name: "a1")
        _ = same.asks("a1", of: AskOnCard(ask: one, yours: hub.yours), now: now)
        same.drawn(at: now)
        #expect(same.takes(at: now + 0.45), "the one answered is held no longer than any")
    }

    // Its next request, and its next question to you.
    if way == .question { host.shows(nil, questions: ["jr-2"]) } else { host.shows("a2", questions: ["jr-2"]) }
    hub.resync()
    try await soon("the next one shows") { session.questions.map(\.runId) == ["jr-2"] && (way == .question || session.row?.dto.askId == "a2") }
    let asks = [session.row?.sessionAsk, session.questions.first?.sessionAsk].compactMap { $0 }
    #expect(asks.map(\.name) == (way == .question ? ["jr-2"] : ["a2", "jr-2"]))
    for ask in asks {
        let door = AnswerDoor(moment: 0.4, presses: PressesDown())
        _ = door.asks(ask.name, of: AskOnCard(ask: ask, yours: hub.yours), now: now + 0.2)
        door.drawn(at: now + 0.2)
        #expect(!door.takes(at: now + 0.9), "\(ask.name)")
        #expect(door.takes(at: now + 1.25))
    }
}

/// The approve and deny keys, the menu and a key in the empty box go through the card's own door.
@MainActor
@Test func aKeyFromElsewhereWaitsTheSecondToo() {
    let presses = PressesDown(), yours = YourAnswers(), owner = NSObject()
    let sight = AskSight(presses: presses), door = AnswerDoor(moment: 0.4, presses: presses)
    func shows(_ name: String, at now: TimeInterval) {
        if door.asks(name, of: AskOnCard(ask: SessionAsk(session: "s", name: name), yours: yours), now: now) { door.drawn(at: now) }
        sight.stands(.init(request: name, door: door, yes: true, begins: { true }), of: ObjectIdentifier(owner))
    }
    func key(_ name: String, at now: TimeInterval) -> AskSight.Verdict {
        presses.key(40, at: now)
        defer { presses.keyUp(40, at: now) }
        return sight.verdict(for: name, yes: true, now: now)
    }
    shows("one", at: 0)
    #expect(key("one", at: 10) == .answers)
    yours.answered(SessionAsk(session: "s", name: "one"), at: 10)
    shows("two", at: 10.1)
    #expect(key("two", at: 10.7) == .waits)
    #expect(key("two", at: 11.15) == .answers)
}

/// Its name stays while the words round a sign-in's link and code move; an older host's request goes by all it says.
@Test func aRequestIsKnownByItsName() throws {
    func name(_ more: String) throws -> String? {
        let json = #"{"id":"@1","uid":"s","name":"s","title":"Build","statusSource":"hook","project":"app","projectPath":"~/app","activity":1,"agent":"claude","branch":"main","answerable":true,"status":"waiting",\#(more)}"#
        return SessionRow(key: "s", host: "box", isLocal: true, dto: try JSONDecoder().decode(SessionDTO.self, from: Data(json.utf8))).sessionAsk?.name
    }
    func signIn(_ id: String, _ code: String, _ words: String) -> String { #""askId":"\#(id)","ask":{"kind":"screen","text":"\#(words)","gate":{"kind":"signin","code":"\#(code)"}}"# }
    #expect(try name(signIn("a1", "AB12", "Waiting.")) == name(signIn("a2", "AB12", "Waiting..")))
    #expect(try name(signIn("a1", "AB12", "Waiting.")) != name(signIn("a1", "CD34", "Waiting.")))
    func older(_ row: String) -> String { #""ask":{"kind":"command","text":"Run it?","options":[{"key":"1","label":"\#(row)"}]}"# }
    #expect(try name(older("Yes")) != name(older("Yes, always")))
    #expect(try name(#""askId":"a1","ask":{"kind":"command","text":"ls"}"#) == "a1")
}
