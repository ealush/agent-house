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
