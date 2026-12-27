import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// A key never answers a request it was pressed before (`AnswerGate`): each of these typed "yes"
// into a live agent, or could have.

private let enter = 0x28, two = 0x1F
private let start = ContinuousClock.now
private func at(_ seconds: Double) -> ContinuousClock.Instant { start + .seconds(seconds) }

@MainActor
@Test func aHeldKeyNeverAnswersTheRequestThatLandsUnderIt() {
    let keys = KeysDown(), gate = AnswerGate(keys: keys)
    // Return sends the message and stays down; the agent asks at once.
    keys.down(enter, at: at(0))
    gate.asks("a", at: at(0.1))
    for repeats in stride(from: 0.2, to: 5, by: 0.1) {
        keys.down(enter, at: at(repeats))
        #expect(!gate.takes(at: at(repeats)), "held from before, \(repeats) s on")
    }
    // Let go and pressed again, it's an answer.
    keys.up(enter)
    keys.down(enter, at: at(5.2))
    #expect(gate.takes(at: at(5.2)))
}

@MainActor
@Test func aSecondPressRightAfterARequestAppearsIsNotAnAnswer() {
    let keys = KeysDown(), gate = AnswerGate(keys: keys)
    gate.asks("a", at: at(0))
    keys.down(two, at: at(0.2))
    #expect(!gate.takes(at: at(0.2)), "nobody has read it yet")
    // Nor once the moment is over, while it's the same press.
    #expect(!gate.takes(at: at(0.9)))
    keys.up(two)
    keys.down(two, at: at(1))
    #expect(gate.takes(at: at(1)))
}

@MainActor
@Test func theKeyThatAnsweredOneRequestDoesNotAnswerTheNext() {
    let keys = KeysDown(), gate = AnswerGate(keys: keys)
    gate.asks("a", at: at(0))
    keys.down(enter, at: at(2))
    #expect(gate.takes(at: at(2)))
    // The next one replaces it, word for word the same, with the key still down.
    gate.asks("b", at: at(2.3))
    keys.down(enter, at: at(3.5))
    #expect(!gate.takes(at: at(3.5)))
    // The same request told again is no new one.
    keys.up(enter)
    gate.asks("b", at: at(9))
    keys.down(enter, at: at(9.1))
    #expect(gate.takes(at: at(9.1)))
}

@MainActor
@Test func theSamePromptTwiceTakesTwoPresses() {
    let keys = KeysDown(), gate = AnswerGate(keys: keys)
    gate.asks("a", at: at(0))
    keys.down(enter, at: at(2))
    #expect(gate.takes(at: at(2)))
    gate.answered(at: at(2))
    // The host's fingerprint is the prompt's words, so it comes back with the same one.
    gate.asks("a", at: at(2.2))
    keys.down(enter, at: at(3))
    #expect(!gate.takes(at: at(3)), "still held from the first")
    keys.up(enter)
    keys.down(enter, at: at(4))
    #expect(gate.takes(at: at(4)))
}

@MainActor
@Test func openingASessionWithReturnDoesNotAnswerIt() {
    let keys = KeysDown(), gate = AnswerGate(keys: keys)
    // It has waited for a while; Return on its row opens it.
    gate.asks("a", at: at(0))
    keys.down(enter, at: at(60))
    gate.shown(at: at(60.1))
    #expect(!gate.takes(at: at(61)))
    keys.forget()
    #expect(gate.takes(at: at(61)), "a tap, or an on-screen key: no hardware key is down")
}

/// The host keeps a request's name while it finds more of it in sight, or less, and its Approve comes or goes with that.
@MainActor
@Test func anApproveThatComesBackIsAsNewToAKeyAsAnotherRequest() throws {
    func row(cut: Bool) throws -> SessionRow {
        let object: [String: Any] = [
            "id": "%1", "uid": "u1", "name": "u1", "title": "u1", "agent": "claude", "statusSource": "hook", "project": "orbit",
            "projectPath": "/p/orbit", "status": "waiting", "command": "node", "queued": 0, "askId": "a",
            "ask": ["kind": "command", "text": "Bash command\n  git push\nDo you want to proceed?", "cut": cut],
        ]
        let dto = try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: object))
        return SessionRow(key: "u1", host: "studio", isLocal: true, dto: dto)
    }
    let keys = KeysDown(), gate = AnswerGate(keys: keys)
    gate.asks(try row(cut: true).asking, at: at(0))
    gate.asks(try row(cut: false).asking, at: at(3))
    keys.down(enter, at: at(3.1))
    #expect(!gate.takes(at: at(3.1)), "it came up under the key")
    keys.up(enter)
    keys.down(enter, at: at(4))
    #expect(gate.takes(at: at(4)))
}

/// A busy app hears of a key late: Return went down 0.1 s after the request came up, and is heard of 0.6 s later.
@MainActor
@Test func aKeyIsJudgedByWhenItWentDownHoweverLateThatsHeard() {
    let keys = KeysDown(), gate = AnswerGate(keys: keys)
    gate.asks("a", at: at(0))
    keys.down(enter, at: PressTime.instant(100.1, uptime: 100.7, now: at(0.7)))
    #expect(!gate.takes(at: at(0.7)), "nobody had read it")
    keys.up(enter)
    keys.down(enter, at: PressTime.instant(100.6, uptime: 103, now: at(3)))
    #expect(gate.takes(at: at(3)), "read, and only heard of late")
}

/// Command-Return sends, and macOS never says that Return came up again: the next Return is a press of its own.
@MainActor
@Test func aKeyWhoseReleaseWasLostIsPressedAnew() {
    let keys = KeysDown(), gate = AnswerGate(keys: keys)
    keys.down(enter, at: at(0))
    gate.asks("a", at: at(1))
    keys.down(enter, at: at(5))
    #expect(gate.takes(at: at(5)))
}

@MainActor
@Test func commandGoingUpLetsGoOfEveryKey() {
    let keys = KeysDown(), gate = AnswerGate(keys: keys)
    keys.down(enter, at: at(0))
    gate.asks("a", at: at(1))
    #expect(!gate.takes(at: at(5)))
    keys.commandUp()
    #expect(gate.takes(at: at(5)), "a tap, with no key down")
}
