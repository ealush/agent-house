#if !SWIFT_PACKAGE && canImport(UIKit)
import Foundation
import Testing
import UIKit
@testable import AgentHubNative

// An answer is felt as a press when it's pressed, and as success or failure once, when the host has
// replied: never as "it worked" first. What's asked of the phone is written down (`Haptics.heard`);
// nothing can be felt in a simulator.

/// A host that keeps an answer until it's told what to say to it.
private final class SlowHost: HTTPTransport, @unchecked Sendable {
    enum Reply: String, CaseIterable, Sendable { case yes, changed, over, offline }

    private let lock = NSLock()
    private var reply: Reply?
    private var sent = 0
    var answers: Int { lock.withLock { sent } }
    func says(_ reply: Reply) { lock.withLock { self.reply = reply } }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        func respond(_ status: Int, _ json: String) -> (Data, HTTPURLResponse) {
            (Data(json.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
        }
        guard ["/answer", "/choose", "/questions"].contains(where: (request.url?.path ?? "").hasSuffix) else { return respond(404, #"{"error":"not found"}"#) }
        lock.withLock { sent += 1 }
        while true {
            switch lock.withLock({ reply }) {
            case nil: try await Task.sleep(for: .milliseconds(5))
            case .yes: return respond(200, #"{"ok":true,"label":"Yes"}"#)
            case .changed: return respond(409, #"{"error":"it is asking something else now","code":"prompt_changed"}"#)
            case .over: return respond(409, #"{"error":"it is not waiting","code":"not_waiting"}"#)
            case .offline: throw URLError(.notConnectedToInternet)
            }
        }
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.unsupportedURL) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

private enum Pressed: String, CaseIterable, Sendable {
    case approve, deny, row, form
    /// What the press itself is felt as.
    var press: String { ["approve": "tap", "deny": "threshold", "row": "selection", "form": "tap"][rawValue]! }
}

private func state(asking: Bool) throws -> HubStateDTO {
    let ask = asking ? #","askId":"a1","answerable":true,"ask":{"kind":"command","text":"./keys/rotate.sh","options":[{"key":"1","label":"Yes"},{"key":"2","label":"No"}]}"# : ""
    let json = #"{"api":28,"hostname":"box","windows":[{"id":"@1","uid":"s","name":"s","title":"Rotate API keys","statusSource":"hook","project":"app","projectPath":"~/app","status":"\#(asking ? "waiting" : "busy")","activity":1,"agent":"claude","feed":"claude","branch":"main"\#(ask)}],"history":[],"presets":[],"features":{}}"#
    return try JSONDecoder().decode(HubStateDTO.self, from: Data(json.utf8))
}

@MainActor
private func waitFor(_ what: String, _ met: () -> Bool) async throws {
    for _ in 0..<1000 where !met() { try await Task.sleep(for: .milliseconds(10)) }
    #expect(met(), "\(what)")
}

@MainActor
private func press(_ what: Pressed, _ target: AskTarget, _ form: QuestionFormModel) {
    switch what {
    case .approve: ApproveDenyView.answer(true, cursor: RowCursor(), target: target)
    case .deny: ApproveDenyView.answer(false, cursor: RowCursor(), target: target)
    case .row: ScreenChoicesView.pick(target.row.dto.ask!.options![0], cursor: RowCursor(), target: target)
    case .form: form.tapAnswer()
    }
}

@MainActor
@Test(arguments: Pressed.allCases, SlowHost.Reply.allCases)
private func anAnswerIsFeltAsAPressThenOnceAsWhatBecameOfIt(_ what: Pressed, _ reply: SlowHost.Reply) async throws {
    let host = SlowHost()
    let hub = HubStore(api: APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: DeviceDescriptor.newClientID())))
    let waiting = try state(asking: true), working = try state(asking: false)
    hub.useCache(HubStore.StateCache(load: { waiting }, store: { _ in }))
    var said: [String] = []
    let target = AskTarget(row: try #require(hub.row("s")), hub: hub) { text, _ in said.append(text) }.through(.open)
    let form = QuestionFormModel(form: twoRows()) { await target.answerQuestions($0) }
    let heard = Haptics.Heard()
    Haptics.$heard.withValue(heard) { press(what, target, form) }
    #expect(heard.felt == [what.press])
    try await waitFor("it's on its way") { host.answers == 1 }
    // The card can go before the reply is in. That isn't the host's word on this answer.
    hub.useCache(HubStore.StateCache(load: { working }, store: { _ in }))
    try await Task.sleep(for: .milliseconds(100))
    #expect(heard.felt == [what.press], "nobody knows yet whether it worked")
    host.says(reply)
    try await waitFor("it's told") { heard.felt.count > 1 }
    try await Task.sleep(for: .milliseconds(100))
    #expect(heard.felt == [what.press, reply == .yes ? "success" : "failure"])
    #expect(said.count == (reply == .yes ? 0 : 1), "and a refusal is said, once")
}

/// The second tap of two on a card whose request has just become the next one. Nothing lies over the answers here: the
/// press gets to the button, as it did on an iPad, and it's the card's door that sends nothing.
@MainActor
@Test(arguments: [Pressed.approve, .deny, .row], [-0.1, 0.05, 0.3])
private func aPressForTheRequestBeforeAnswersNothing(_ what: Pressed, _ after: Double) async throws {
    let host = SlowHost(), presses = PressesDown()
    let hub = HubStore(api: APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: DeviceDescriptor.newClientID())))
    let waiting = try state(asking: true)
    hub.useCache(HubStore.StateCache(load: { waiting }, store: { _ in }))
    let door = AnswerDoor(presses: presses)
    let target = AskTarget(row: try #require(hub.row("s")), hub: hub) { _, _ in }.through(door)
    let now = ProcessInfo.processInfo.systemUptime, cursor = RowCursor()
    // The next request is on screen; the finger came down `after` that and has just lifted.
    _ = door.asks(target.asked)
    door.drawn(at: now - 0.31)
    presses.finger(1, at: now - 0.31 + after)
    presses.lifted(1, at: now)
    let heard = Haptics.Heard()
    func answer() {
        if what == .row {
            ScreenChoicesView.pick(target.row.dto.ask!.options![0], cursor: cursor, target: target)
        } else {
            ApproveDenyView.answer(what == .approve, cursor: cursor, target: target)
        }
    }
    Haptics.$heard.withValue(heard) { answer() }
    try await Task.sleep(for: .milliseconds(150))
    #expect(host.answers == 0 && heard.felt.isEmpty)
    #expect(cursor.sent == nil, "and no spinner is left on it")
    // Once it has been read, one tap answers it.
    presses.finger(2, at: now + 0.4)
    presses.lifted(2, at: now + 0.45)
    Haptics.$heard.withValue(heard) { answer() }
    try await waitFor("it's on its way") { host.answers == 1 }
    host.says(.yes)
}

/// The same request pressed again while its answer is on its way: one answer, told once.
@MainActor
@Test func aSecondPressTellsNothingOfItsOwn() async throws {
    let host = SlowHost()
    let hub = HubStore(api: APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: DeviceDescriptor.newClientID())))
    let waiting = try state(asking: true)
    hub.useCache(HubStore.StateCache(load: { waiting }, store: { _ in }))
    let target = AskTarget(row: try #require(hub.row("s")), hub: hub) { _, _ in }.through(.open)
    let heard = Haptics.Heard()
    Haptics.$heard.withValue(heard) { ApproveDenyView.answer(true, cursor: RowCursor(), target: target) }
    try await waitFor("it's on its way") { host.answers == 1 }
    // The same session's card in another place.
    Haptics.$heard.withValue(heard) { ApproveDenyView.answer(true, cursor: RowCursor(), target: target) }
    try await Task.sleep(for: .milliseconds(100))
    host.says(.yes)
    try await waitFor("it's told") { heard.felt.contains("success") }
    try await Task.sleep(for: .milliseconds(100))
    #expect(heard.felt == ["tap", "tap", "success"])
    #expect(host.answers == 1)
}
#endif
