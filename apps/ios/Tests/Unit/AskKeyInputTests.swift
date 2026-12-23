#if !SWIFT_PACKAGE && canImport(UIKit)
import Testing
@testable import AgentHubNative

/// The card's keys: what would answer is dropped until it was pressed for the request on show
/// (`AnswerGate`); looking around and leaving always work.
@MainActor
@Test func aCardDropsAnAnswerPressedTooSoonAndKeepsTheRest() {
    let keys = AskKeyInput()
    var got: [AskKey] = []
    keys.handle = { got.append($0); return true }
    keys.takes = { false }
    for key: AskKey in [.choose, .submit, .digit(1), .letter("y"), .down, .up, .leave] { keys.press(key) }
    #expect(got == [.down, .up, .leave])
    got = []
    keys.takes = { true }
    for key: AskKey in [.choose, .submit, .digit(1), .letter("y")] { keys.press(key) }
    #expect(got == [.choose, .submit, .digit(1), .letter("y")])
}
#endif
