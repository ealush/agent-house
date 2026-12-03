import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// Decision L (`PlainAnswer`): with the message box empty, Return approves the waiting prompt,
// Esc denies it and a digit picks its numbered choice.

private func ask(_ json: String) throws -> AskDTO { try JSONDecoder().decode(AskDTO.self, from: Data(json.utf8)) }

private let permission = #"{"kind":"screen","text":"Do you want to proceed?","options":[{"key":"1","label":"Yes"},{"key":"2","label":"Yes, and don't ask again"},{"key":"3","label":"No"}]}"#

@Test func anEmptyBoxAnswersAPermissionPrompt() throws {
    let prompt = try ask(permission)
    #expect(PlainAnswer(key: "Enter", modifiers: [], ask: prompt, answerable: true, boxEmpty: true) == .approve)
    #expect(PlainAnswer(key: "Escape", modifiers: [], ask: prompt, answerable: true, boxEmpty: true) == .deny)
    #expect(PlainAnswer(key: "2", modifiers: [], ask: prompt, answerable: true, boxEmpty: true) == .choose(prompt.options![1]))
    #expect(PlainAnswer(key: "7", modifiers: [], ask: prompt, answerable: true, boxEmpty: true) == nil, "no such choice")
}

@Test func wordsInTheBoxKeepEveryKey() throws {
    let prompt = try ask(permission)
    #expect(PlainAnswer(key: "Enter", modifiers: [], ask: prompt, answerable: true, boxEmpty: false) == nil, "Return sends what's typed")
    #expect(PlainAnswer(key: "1", modifiers: [], ask: prompt, answerable: true, boxEmpty: false) == nil)
}

@Test func modifiedKeysAndOtherPromptsAreNoAnswer() throws {
    let prompt = try ask(permission)
    #expect(PlainAnswer(key: "Enter", modifiers: [.shift], ask: prompt, answerable: true, boxEmpty: true) == nil)
    #expect(PlainAnswer(key: "Enter", modifiers: [], ask: nil, answerable: true, boxEmpty: true) == nil)
    #expect(PlainAnswer(key: "Enter", modifiers: [], ask: prompt, answerable: false, boxEmpty: true) == nil, "nothing the host can approve")
    let questions = try ask(#"{"kind":"choice","text":"Pick","questions":[{"question":"Which?","multiSelect":false,"options":[{"label":"A"}]}]}"#)
    #expect(PlainAnswer(key: "Enter", modifiers: [], ask: questions, answerable: true, boxEmpty: true) == nil, "a question form keeps its own keys")
}
