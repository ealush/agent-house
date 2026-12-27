#if !SWIFT_PACKAGE && canImport(UIKit)
import Foundation
import Testing
import UIKit
@testable import AgentHubNative

// A key pressed as an agent's request appears must not answer it: what the message box and the
// approve command send the host, with nothing of the rule itself (`AnswerGate`) named here.

/// A host that takes answers and remembers them.
private final class AskingHost: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var taken: [String] = []
    private var ids: [String?] = []
    var answers: [String] { lock.withLock { taken } }
    /// Refuses them, as a host does whose agent has moved on.
    let refuses: Bool
    init(refuses: Bool = false) { self.refuses = refuses }
    /// The request each answer said it was for.
    var prompts: [String?] { lock.withLock { ids } }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let path = request.url?.path ?? ""
        if ["/answer", "/choose", "/questions"].contains(where: path.hasSuffix) {
            let prompt = (request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any])?["prompt"] as? String
            lock.withLock { taken.append(path); ids.append(prompt) }
            if refuses { return (Data(#"{"error":"it is asking something else now","code":"prompt_changed"}"#.utf8), HTTPURLResponse(url: request.url!, statusCode: 409, httpVersion: nil, headerFields: nil)!) }
        }
        // A message it takes: one it seemed to have lost would come back into the box.
        let answer = path.hasSuffix("/send") ? #"{"outcome":"delivered","windowId":"@1","resumed":false,"queued":0}"# : "{}"
        return (Data(answer.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.unsupportedURL) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

private func state(waiting: Bool, id: String = "a1") throws -> HubStateDTO {
    let ask = #","askId":"\#(id)","answerable":true,"ask":{"kind":"command","text":"./keys/rotate.sh","options":[{"key":"1","label":"Yes"},{"key":"2","label":"No"}]}"#
    let json = #"{"api":28,"hostname":"box","windows":[{"id":"@1","uid":"s","name":"s","title":"Rotate API keys","statusSource":"hook","project":"app","projectPath":"~/app","status":"\#(waiting ? "waiting" : "busy")","activity":1,"agent":"claude","feed":"claude","branch":"main"\#(waiting ? ask : "")}],"history":[],"presets":[],"features":{}}"#
    return try JSONDecoder().decode(HubStateDTO.self, from: Data(json.utf8))
}

/// Where the request's card stands on screen.
@MainActor
private final class Place {
    var inSight = true
}

/// A session whose agent has just asked to run a command, its message box empty (what it said has
/// just been sent), and the card in sight: a key answers no other (`AskSight`).
@MainActor
private func justAsked(_ host: AskingHost, at place: Place = Place()) throws -> (SessionModel, ComposerTextField.Coordinator) {
    let api = APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPad", client: "c"))
    let hub = HubStore(api: api)
    let working = try state(waiting: false), waiting = try state(waiting: true)
    hub.useCache(HubStore.StateCache(load: { working }, store: { _ in }))
    let session = SessionModel(key: "s", hub: hub, outbox: Outbox(), surface: .gui)
    let services = AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(),
        transport: host, device: DeviceDescriptor(name: "iPad", client: DeviceDescriptor.newClientID()), allowLoopback: true
    )
    let scene = SceneModel(sceneID: "asked", app: AppModel(services: services))
    let box = ComposerTextField(composer: session.composer, role: .session(session), scene: scene)
    hub.useCache(HubStore.StateCache(load: { waiting }, store: { _ in }))
    let row = try #require(session.row)
    session.sight.stands(.init(request: row.asked, door: .open, yes: true, begins: { place.inSight }), of: ObjectIdentifier(session))
    return (session, ComposerTextField.Coordinator(parent: box))
}

/// The key with the card scrolled away: it calls for the card, and answers nothing. Then the card is back, and has stood for a moment.
@MainActor
private func pressOutOfSight(_ key: KeyPress, _ box: ComposerTextField.Coordinator, _ session: SessionModel, _ host: AskingHost, _ place: Place) async throws {
    let (before, calls) = (host.answers.count, session.sight.calls)
    place.inSight = false
    #expect(box.handle(key, in: ComposerTextView()))
    try await Task.sleep(for: .milliseconds(200))
    #expect(host.answers.count == before, "answered out of sight")
    #expect(session.sight.calls == calls + 1)
    place.inSight = true
    try await Task.sleep(for: .milliseconds(700))
}

private let enter = KeyPress(hidUsage: 0x28, characters: "\r", modifiers: [])
private let one = KeyPress(hidUsage: 0x1E, characters: "1", modifiers: [])

@MainActor
@Test(arguments: [enter, one])
func aKeyInAnEmptyBoxDoesNotAnswerARequestThatJustAppeared(_ key: KeyPress) async throws {
    let host = AskingHost()
    let (session, box) = try justAsked(host)
    #expect(session.row?.dto.status == .waiting)
    #expect(session.composer.isEmpty)
    // The Return that sent the message, held or pressed twice, comes again as the card appears.
    for _ in 0..<3 { _ = box.handle(key, in: ComposerTextView()) }
    try await Task.sleep(for: .milliseconds(200))
    #expect(host.answers.isEmpty, "answered before anyone could read it")
}

/// The pointer passed into the pane and brought the caret: a digit is written, Return does nothing.
@MainActor
@Test func aKeyWhereOnlyThePointerBroughtTheCaretAnswersNothing() async throws {
    let host = AskingHost(), place = Place()
    let (session, box) = try justAsked(host, at: place)
    try await Task.sleep(for: .milliseconds(700))
    box.parent.scene.passed = ("s", "a1")
    #expect(!box.handle(one, in: ComposerTextView()), "the box's own, to write")
    #expect(box.handle(enter, in: ComposerTextView()))
    try await Task.sleep(for: .milliseconds(200))
    #expect(host.answers.isEmpty)
    // Words written there go with Return at once, no click first.
    session.composer.text = "Only the staging keys"
    #expect(box.handle(enter, in: ComposerTextView()))
    #expect(session.composer.isEmpty, "sent")
    try await Task.sleep(for: .milliseconds(200))
    #expect(host.answers.isEmpty)
    // Clicked: as ever.
    box.parent.scene.passed = nil
    try await pressOutOfSight(one, box, session, host, place)
    #expect(box.handle(one, in: ComposerTextView()))
    try await Task.sleep(for: .milliseconds(200))
    #expect(host.prompts == ["a1"])
    _ = session
}

/// The next request arrives after the key went down and before its answer is on its way: the answer
/// says it's for the one that was on screen.
@MainActor
@Test(arguments: [enter, one])
func aKeysAnswerNamesTheRequestThatWasOnScreen(_ key: KeyPress) async throws {
    let host = AskingHost(), place = Place()
    let (session, box) = try justAsked(host, at: place)
    try await Task.sleep(for: .milliseconds(700))
    try await pressOutOfSight(key, box, session, host, place)
    _ = box.handle(key, in: ComposerTextView())
    let next = try state(waiting: true, id: "a2")
    session.hub.useCache(HubStore.StateCache(load: { next }, store: { _ in }))
    #expect(session.row?.dto.askId == "a2")
    try await Task.sleep(for: .milliseconds(200))
    #expect(host.prompts == ["a1"])
}

/// A question's answers are row numbers, so a card's say which request it was drawn from.
@MainActor
@Test(arguments: 0..<3)
func aCardsAnswerNamesTheRequestItWasDrawnFrom(_ shape: Int) async throws {
    let host = AskingHost()
    let (session, _) = try justAsked(host)
    let card = AskTarget(session: session)
    let next = try state(waiting: true, id: "a2")
    session.hub.useCache(HubStore.StateCache(load: { next }, store: { _ in }))
    let picked = QuestionAnswer(picked: [0])
    let taken = switch shape {
    case 0: await card.answerQuestions([picked])
    case 1: await card.answerDialog(question: "Which?", answer: picked)
    default: await card.chatAbout(question: nil)
    }
    #expect(taken)
    #expect(host.prompts == ["a1"])
}

/// An answer the host refused isn't "sent": its form can still be answered.
@MainActor
@Test func aRefusedAnswerLeavesItsFormToAnswer() async throws {
    let (session, _) = try justAsked(AskingHost(refuses: true))
    let card = AskTarget(session: session)
    let form = QuestionFormModel(form: twoRows()) { await card.answerQuestions($0) }
    await form.send()
    #expect(form.phase == .idle)
    #expect(session.notices.map(\.text) == [SessionModel.askChanged])
}

/// The same question with other rows is another form: "2" there is another answer.
@MainActor
@Test func aFormIsItsRequestAndItsRows() {
    let first = AskPanelView.form("a1", [("Which?", ["Keep", "Delete"])])
    #expect(first == AskPanelView.form("a1", [("Which?", ["Keep", "Delete"])]))
    #expect(first != AskPanelView.form("a1", [("Which?", ["Delete", "Keep"])]))
    #expect(first != AskPanelView.form("a2", [("Which?", ["Keep", "Delete"])]))
}

/// Several can be picked, so it takes the Answer button; one is picked already.
@MainActor
func twoRows() -> QuestionForm {
    QuestionForm(questions: [AskDTO.Question(question: "Which?", header: nil, multiSelect: true, options: [AskDTO.Option(label: "One", description: nil, checked: nil), AskDTO.Option(label: "Two", description: nil, checked: nil)])], initial: [[0]])
}

/// Answer's key is held back until the request has been read; a tap on it never is.
@MainActor
@Test func aTapOnAnswerIsNeverHeldBack() async throws {
    let keys = AskKeyInput()
    keys.takes = { false }
    var sent = 0
    let form = QuestionFormModel(form: twoRows()) { _ in sent += 1; return true }
    keys.handle = { form.key($0) {} }
    keys.press(.submit)
    try await Task.sleep(for: .milliseconds(50))
    #expect(sent == 0)
    form.tapAnswer()
    try await Task.sleep(for: .milliseconds(50))
    #expect(sent == 1)
}

/// The other half: once it has been up for a moment, a key still answers it.
@MainActor
@Test func aKeyPressedAfterReadingStillAnswers() async throws {
    let host = AskingHost(), place = Place()
    let (session, box) = try justAsked(host, at: place)
    _ = box.handle(enter, in: ComposerTextView())
    try await Task.sleep(for: .milliseconds(700))
    #expect(host.answers.isEmpty)
    try await pressOutOfSight(enter, box, session, host, place)
    _ = box.handle(enter, in: ComposerTextView())
    try await Task.sleep(for: .milliseconds(200))
    #expect(host.prompts == ["a1"])
}
#endif
