import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

@Test func oneBlockSelectedIsItsOwnWords() {
    #expect(SelectionText.joined([.prose("•\tcache keys: one per user")]) == "- cache keys: one per user")
    #expect(SelectionText.joined([.code("SELECT id\nFROM users", language: "sql")]) == "SELECT id\nFROM users", "code alone has no fence")
    #expect(SelectionText.joined([.cell(table: 1, row: 2, column: 0, text: "k_2026")]) == "k_2026", "a cell alone has no bars")
}

@Test func proseAndCodeAcrossBlocksAreMarkdown() {
    let text = SelectionText.joined([
        .prose("query, as the log has it:\n"),
        .code("SELECT users.id\nFROM users;\n", language: "sql"),
        .prose("It reads every team"),
    ])
    #expect(text == "query, as the log has it:\n\n```sql\nSELECT users.id\nFROM users;\n```\n\nIt reads every team")
}

@Test func tableCellsAreATablesRows() {
    let text = SelectionText.joined([
        .prose("Rotated."),
        .cell(table: 7, row: 0, column: 0, text: "Key"),
        .cell(table: 7, row: 0, column: 1, text: "State"),
        .cell(table: 7, row: 1, column: 0, text: "k_1"),
        .cell(table: 7, row: 1, column: 1, text: "a|b"),
        .cell(table: 8, row: 2, column: 1, text: "next"),
    ])
    #expect(text == "Rotated.\n\n| Key | State |\n| --- | --- |\n| k_1 | a\\|b |\n\n| next |")
}

@Test func emptyProseBetweenBlocksLeavesNoGap() {
    #expect(SelectionText.joined([.code("a", language: nil), .prose("\n"), .code("b", language: nil)]) == "```\na\n```\n\n```\nb\n```")
}

@Test func aWordRunsOverLettersDigitsAndUnderscores() {
    let text = "Blocking: users_cache2 is slow."
    let ns = text as NSString
    #expect(ns.substring(with: SelectionText.word(in: text, at: 12)) == "users_cache2")
    #expect(ns.substring(with: SelectionText.word(in: text, at: 10)) == "users_cache2", "its first letter")
    #expect(ns.substring(with: SelectionText.word(in: text, at: 8)) == "Blocking", "just after a word: that word")
    #expect(ns.substring(with: SelectionText.word(in: text, at: 9)) == " ", "a space between words is itself")
    #expect(ns.substring(with: SelectionText.word(in: text, at: 99)) == "slow", "past the end: the last word")
    #expect(SelectionText.word(in: "", at: 0).length == 0)
    let emoji = "ok 👍 go"
    #expect((emoji as NSString).substring(with: SelectionText.word(in: emoji, at: 3)) == "👍")
}

@Test func codeKeepsItsBlankFirstLinesAndALongerFence() {
    let text = SelectionText.joined([
        .prose("Before:"),
        .code("\nlet fence = \"```\"\n", language: "swift"),
    ])
    #expect(text == "Before:\n\n````swift\n\nlet fence = \"```\"\n````")
}

@Test func aTableSelectedPartWayKeepsItsColumns() {
    let text = SelectionText.joined([
        .cell(table: 3, row: 0, column: 1, text: "State"),
        .cell(table: 3, row: 1, column: 0, text: "k1"),
        .cell(table: 3, row: 1, column: 1, text: "ready"),
    ])
    #expect(text == "|  | State |\n| --- | --- |\n| k1 | ready |")
}

@Test func plainIsTheWordsWithoutMarkdown() {
    let text = SelectionText.plain([
        .prose("Run:"),
        .code("make test\n", language: "sh"),
        .cell(table: 1, row: 1, column: 0, text: "p95"),
        .cell(table: 1, row: 1, column: 1, text: "95 ms"),
    ])
    #expect(text == "Run:\nmake test\np95\t95 ms")
}

@Test func theCaretAfterAnEmojiPicksAllOfIt() {
    #expect(SelectionText.word(in: "👍", at: 2) == NSRange(location: 0, length: 2))
    #expect(SelectionText.word(in: "👍", at: 0) == NSRange(location: 0, length: 2))
    #expect(SelectionText.word(in: "ok 👍", at: 5) == NSRange(location: 3, length: 2))
}
