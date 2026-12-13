import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

@Test func wordsReadTheWayTheirFirstStrongLetterDoes() {
    #expect(Bidi.firstStrong("שלום עולם") == .rightToLeft)
    #expect(Bidi.firstStrong("مرحبا بالعالم") == .rightToLeft)
    #expect(Bidi.firstStrong("Hello world") == .leftToRight)
    // Mixed: the first strong letter decides, whatever follows.
    #expect(Bidi.firstStrong("שלום, hello") == .rightToLeft)
    #expect(Bidi.firstStrong("hello, שלום") == .leftToRight)
    // Digits, punctuation, spaces, emoji and symbols read either way: they're passed over.
    #expect(Bidi.firstStrong("2026-12-13 — 42% 🙂 שלום") == .rightToLeft)
    #expect(Bidi.firstStrong("٣٤ ٥ (12) مرحبا") == .rightToLeft) // Arabic-Indic digits are weak
    #expect(Bidi.firstStrong("12:30 → 🎉") == nil)
    #expect(Bidi.firstStrong("") == nil)
    // Other scripts written from the left are left-to-right; Persian, Urdu, Syriac, Thaana from the right.
    #expect(Bidi.firstStrong("Привет") == .leftToRight)
    #expect(Bidi.firstStrong("こんにちは") == .leftToRight)
    #expect(Bidi.firstStrong("नमस्ते") == .leftToRight)
    #expect(Bidi.firstStrong("سلام دنیا") == .rightToLeft)
    #expect(Bidi.firstStrong("ܫܠܡܐ") == .rightToLeft)
    #expect(Bidi.firstStrong("ދިވެހި") == .rightToLeft)
    // Hebrew points and Arabic harakat are combining marks: the letter after decides, not the mark.
    #expect(Bidi.firstStrong("\u{05B0}abc") == .leftToRight)
    #expect(Bidi.firstStrong("\u{064E}abc") == .leftToRight)
    // The marks themselves.
    #expect(Bidi.firstStrong("\u{200F}123 abc") == .rightToLeft)
    #expect(Bidi.firstStrong("\u{200E}שלום") == .leftToRight)
}

@Test func anIsolateIsPassedOverAndAParagraphEndStopsTheLook() {
    #expect(Bidi.firstStrong("\u{2066}npm install\u{2069} ואז") == .rightToLeft)
    #expect(Bidi.firstStrong("\u{2068}שלום\u{2069} world") == .leftToRight)
    #expect(Bidi.firstStrong("123\nשלום") == nil)
}

@Test func aBoxsParagraphsEachReadTheirOwnWay() {
    let text = "שלום עולם\nHello\n\n123\r\nمرحبا @src/app.ts"
    let paragraphs = Bidi.paragraphs(text)
    let ns = text as NSString
    #expect(paragraphs.map { ns.substring(with: $0.range) } == ["שלום עולם", "Hello", "", "123", "مرحبا @src/app.ts"])
    #expect(paragraphs.map(\.direction) == [.rightToLeft, .leftToRight, nil, nil, .rightToLeft])
    // A chip reads by itself: the words after it decide.
    let mention = "@src/app.ts הוא הקובץ"
    #expect(Bidi.paragraphs(mention).first?.direction == .leftToRight)
    #expect(Bidi.paragraphs(mention, skipping: [NSRange(location: 0, length: 11)]).first?.direction == .rightToLeft)
    #expect(Bidi.paragraphs("").map(\.direction) == [nil])
    #expect(Bidi.paragraphs("a\n").map(\.range) == [NSRange(location: 0, length: 1), NSRange(location: 2, length: 0)])
}

@Test func aMarkdownBlockReadsByItsWordsNotItsCodeOrChips() {
    func block(_ md: String) -> MarkdownBlock { Markdown.parse(md)[0] }
    #expect(Bidi.direction(block("# כותרת")) == .rightToLeft)
    #expect(Bidi.direction(block("**שלום** world")) == .rightToLeft)
    #expect(Bidi.direction(block("_hello_ שלום")) == .leftToRight)
    // Code and chips are each read by themselves: the words after them decide.
    #expect(Bidi.direction(block("`npm install` ואז הרץ")) == .rightToLeft)
    #expect(Bidi.direction(.paragraph([.link(text: [.text("@src/a.ts")], url: Mentions.scheme + "src/a.ts"), .text(" هو الملف")])) == .rightToLeft)
    // A link is a run of its own too, as on the web (bidi.ts); all code or links, theirs.
    #expect(Bidi.direction(block("[docs](https://example.com) שלום")) == .rightToLeft)
    #expect(Bidi.direction(block("[שלום](https://example.com) means hello")) == .leftToRight)
    #expect(Bidi.direction(block("[מדריך](https://example.com)")) == .rightToLeft)
    #expect(Bidi.direction(block("`npm test`")) == .leftToRight)
    #expect(Bidi.direction(block("123 — 🙂")) == nil)
    #expect(Bidi.direction(.rule) == nil)
}

@Test func aListAQuoteAndATableTakeTheirFirstWordsWay() {
    let list = Markdown.parse("- 1\n- שלום\n- hello")[0]
    #expect(Bidi.direction(list) == .rightToLeft)
    if case .list(_, _, let items) = list {
        #expect(items.map(Bidi.direction) == [nil, .rightToLeft, .leftToRight])
    } else {
        Issue.record("not a list")
    }
    #expect(Bidi.direction(Markdown.parse("> ```\n> code\n> ```\n> ציטוט")[0]) == .rightToLeft)
    #expect(Bidi.direction(Markdown.parse("| א | ב |\n|---|---|\n| 1 | 2 |")[0]) == .rightToLeft)
    #expect(Bidi.direction(Markdown.parse("| 1 | 2 |\n|---|---|\n| x | ש |")[0]) == .leftToRight)
}

@Test func codeReadsLeftToRightUnlessItsWordsInARightToLeftScript() {
    #expect(Bidi.codeDirection(language: "swift", text: "// שלום\nlet a = \"שלום\"") == .leftToRight)
    #expect(Bidi.codeDirection(language: "python", text: "שלום = 1") == .leftToRight)
    #expect(Bidi.codeDirection(language: nil, text: "שלום עולם\nשורה שנייה") == .rightToLeft)
    #expect(Bidi.codeDirection(language: "text", text: "\n  مرحبا") == .rightToLeft)
    #expect(Bidi.codeDirection(language: "", text: "ls -la\nשלום") == .leftToRight)
    #expect(Bidi.codeDirection(language: nil, text: "123") == .leftToRight)
    #expect(Bidi.direction(Markdown.parse("```\nשלום\n```")[0]) == .rightToLeft)
}
