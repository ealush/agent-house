import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

@Test func aReplyReadAloudSaysItsWordsWithoutTheMarks() {
    let source = """
    ## Plan

    Fixed **the jump** in `apps/ios/Sources/Features/Session/ComposerView.swift`, see [the PR](https://github.com/a/b/pull/12) or https://www.example.com/x.

    - [x] read the code
    - [ ] write the fix
    1. first
    2. second

    > quoted *thought*

    ```swift
    let x = 1
      indented
    ```

    ```mermaid
    graph TD; A-->B
    ```

    ```diff
    -a
    +b
    ```

    | Check | Result |
    |---|---|
    | tests | passed |

    ---

    Was ~~wrong~~ right. `npm test` runs it. ![the inbox](shot.png)
    """
    #expect(Spoken.passages(source) == [
        "Plan",
        "Fixed the jump in ComposerView.swift, see the PR or example.com.",
        "Done: read the code",
        "To do: write the fix",
        "1. first",
        "2. second",
        "quoted thought",
        "Swift code, 2 lines.",
        "A diagram.",
        "A diff, 2 lines.",
        "Check, Result",
        "tests, passed",
        "Was right. npm test runs it. a picture of the inbox",
    ])
}

@Test func aLongTableReadAloudIsOnlyNamed() {
    let rows = (1...(Spoken.tableRows + 1)).map { "| \($0) | x |" }.joined(separator: "\n")
    #expect(Spoken.passages("| n | v |\n|---|---|\n" + rows) == ["A table of \(Spoken.tableRows + 1) rows."])
}

@Test func aReplyOfNothingSayableReadsAsNothing() {
    #expect(Spoken.passages("---\n\n<br>\n\n   ").isEmpty)
    #expect(Spoken.passages("```\nls\n```") == ["Code, 1 line."])
}

@Test func anAgentsWidgetsAreReadWhereTheyAreAndItsStepsArent() throws {
    func widget(_ json: String) throws -> FeedPart { .widget(try JSONDecoder().decode(Widget.self, from: Data(json.utf8))) }
    let block = FeedBlock.agent(key: "a", seq: 1, at: 0, items: [
        .part(key: "1", part: .reasoning("thinking it over")),
        .tools(key: "2", calls: [ToolCall(id: "c1", name: "Bash", args: ["command": .string("git log")])]),
        .part(key: "3", part: .text("Two findings worth fixing first:")),
        .part(key: "4", part: try widget(#"{"type":"table","title":"Findings","columns":["Severity","File"],"rows":[["High","ledger.ts:88"]]}"#)),
        .part(key: "5", part: try widget(#"{"type":"card","title":"Ready after one fix","body":"Record the **refund** there.","actions":[{"label":"Fix it","reply":"fix"}]}"#)),
        .part(key: "6", part: try widget(#"{"type":"checklist","items":[{"text":"a","done":true},{"text":"b","done":"in_progress"},"c"]}"#)),
        .part(key: "7", part: try widget(#"{"type":"progress","label":"Tests","value":3,"max":4}"#)),
    ])
    #expect(Spoken.hasWords(block))
    #expect(Spoken.passages(of: block) == [
        "Two findings worth fixing first:",
        "Findings", "Severity, File", "High, ledger.ts:88",
        "Ready after one fix", "Record the refund there.",
        "Done: a", "In progress: b", "To do: c",
        "Tests: 75 percent.",
    ])
    #expect(!Spoken.hasWords(.agent(key: "b", seq: 2, at: 0, items: [.part(key: "1", part: .reasoning("hm"))])))
    #expect(!Spoken.hasWords(.user(key: "c", seq: 3, at: 0, parts: [.text("hi")])), "only the agent's messages are read")
}

@Test func readAloudPreferencesKeepTheirValuesAndDefaultInOlderRows() throws {
    let older = try JSONDecoder().decode(DevicePreferences.self, from: Data(#"{"wordsAsYouSpeak":false}"#.utf8))
    #expect(older.readAloud == DevicePreferences.ReadAloud() && !older.wordsAsYouSpeak)

    var prefs = DevicePreferences()
    prefs.readAloud.speed = .faster
    prefs.readAloud.voices["he"] = "com.apple.voice.premium.he-IL.Carmit"
    let back = try JSONDecoder().decode(DevicePreferences.self, from: JSONEncoder().encode(prefs))
    #expect(back.readAloud == prefs.readAloud)

    // A speed a later version adds reads as Normal here, and keeps the voices.
    let later = try JSONDecoder().decode(DevicePreferences.ReadAloud.self, from: Data(#"{"speed":"warp","voices":{"en":"x"}}"#.utf8))
    #expect(later.speed == .normal && later.voices == ["en": "x"])
}

@Test func aPassageIsCutAtSentencesForAReaderThatTakesLittleAtATime() {
    let passage = "The tests pass on the Mac. The pill goes by itself when it’s done! Version 3.5 is out (see the notes.) Then we ship."
    let pieces = Spoken.pieces(passage, max: 70)
    #expect(pieces == ["The tests pass on the Mac. The pill goes by itself when it’s done!", "Version 3.5 is out (see the notes.) Then we ship."])
    #expect(pieces.allSatisfy { $0.count <= 70 })
    #expect(Spoken.pieces("Short.", max: 200) == ["Short."])
    #expect(Spoken.pieces("  ", max: 200).isEmpty)
}

@Test func aLongSentenceIsCutAtItsCommasThenItsSpacesNeverMidWord() {
    let sentence = "First the composer, then the transcript, then the overlay window that only takes touches on the targets it registered, and last of all the settings page."
    let pieces = Spoken.pieces(sentence, max: 60)
    #expect(pieces.allSatisfy { $0.count <= 60 }, "\(pieces)")
    #expect(pieces.first == "First the composer, then the transcript,")
    #expect(pieces.joined(separator: " ") == sentence, "nothing lost or reordered")
    let words = Set(sentence.split(separator: " ").map(String.init))
    #expect(pieces.flatMap { $0.split(separator: " ").map(String.init) }.allSatisfy(words.contains), "no word cut in half")
    // Only a word longer than the limit is cut.
    #expect(Spoken.pieces(String(repeating: "x", count: 25), max: 10) == ["xxxxxxxxxx", "xxxxxxxxxx", "xxxxx"])
    // The host counts UTF-16 units: an emoji is two, and is never split.
    let rockets = Spoken.pieces("Shipped 🚀🚀🚀 today, all green ✅ and merged 🎉🎉.", max: 20)
    #expect(rockets.allSatisfy { $0.utf16.count <= 20 }, "\(rockets)")
    #expect(rockets.joined(separator: " ") == "Shipped 🚀🚀🚀 today, all green ✅ and merged 🎉🎉.")
    #expect(Spoken.pieces(String(repeating: "🚀", count: 7), max: 5) == ["🚀🚀", "🚀🚀", "🚀🚀", "🚀"])
}

@Test func passagesGoTogetherAsSentencesForAReaderThatTakesAFewAtATime() {
    let passages = ["Findings", "Severity, File, Finding", "Two findings worth fixing first:", "High, ledger.ts:88, Refund is recorded early", "Ready after one fix", "Done!", "He said “stop.”"]
    let text = Spoken.joined(passages)
    #expect(text == "Findings. Severity, File, Finding. Two findings worth fixing first: High, ledger.ts:88, Refund is recorded early. Ready after one fix. Done! He said “stop.”")
    let pieces = Spoken.pieces(text, max: 200)
    #expect(pieces.count == 1, "one request, not seven")
    #expect(Spoken.pieces(text, max: 60) == ["Findings. Severity, File, Finding.", "Two findings worth fixing first: High, ledger.ts:88,", "Refund is recorded early. Ready after one fix. Done!", "He said “stop.”"])
    #expect(Spoken.joined([]).isEmpty && Spoken.joined(["  "]).isEmpty)
}
