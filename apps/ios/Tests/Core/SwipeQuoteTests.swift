import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

@MainActor
private func makeComposer() -> ComposerModel {
    let api = APIClient(
        origin: URL(string: "https://desk.example.ts.net")!,
        transport: URLSessionTransport(),
        credentials: AccountCredentials(token: "t", onRejected: {}),
        device: DeviceDescriptor(name: "iPhone", client: "c1")
    )
    return ComposerModel(api: api, outbox: Outbox(), key: "s1", uid: "s1", isShell: false, draftDebounce: .seconds(3600))
}

@MainActor
@Test func aQuoteGoesUnderTheWordsAndIsSentThere() {
    let composer = makeComposer()
    composer.text = "Please simplify this part"

    let quote = composer.addSnippet(kind: .quote, body: "Line one\nLine two")
    #expect(quote != nil)
    // Under what was typed, one mark in the text and no raw `>` arrows.
    #expect(composer.text == "Please simplify this part\n\u{FFFC}\n" && composer.caret == composer.text.utf16.count)
    #expect(composer.snippets.count == 1)
    #expect(composer.draftText == "Please simplify this part\n\n> Line one\n> Line two")

    // Editing a chip updates its body; clearing it removes the chip.
    composer.updateSnippet(quote!.id, body: "Trimmed excerpt")
    #expect(composer.snippets.first?.body == "Trimmed excerpt")
    #expect(composer.draftText == "Please simplify this part\n\n> Trimmed excerpt")

    composer.updateSnippet(quote!.id, body: "   \n  ")
    #expect(composer.snippets.isEmpty)
    #expect(composer.draftText == "Please simplify this part")
}

@MainActor
@Test func aBlockQuotedTwiceInARowIsOneQuote() {
    let composer = makeComposer()
    let first = composer.addSnippet(kind: .quote, body: "- Point 3 of the list")
    let again = composer.addSnippet(kind: .quote, body: "- Point 3 of the list\n")
    #expect(again?.id == first?.id)
    #expect(composer.snippets.count == 1)
    // Another block is another quote; the same words pasted are a paste.
    composer.addSnippet(kind: .quote, body: "- Point 4 of the list")
    composer.addSnippet(kind: .paste, body: "- Point 3 of the list")
    #expect(composer.snippets.map(\.kind) == [.paste, .quote, .quote])
}

@Test func aQuotesCardShowsItsLinesWithoutTheFence() {
    let code = ComposerModel.Snippet(id: 1, kind: .quote, body: "```sql\nSELECT id\n  FROM users\n```")
    #expect(code.quoted == "SELECT id\nFROM users")
    let long = ComposerModel.Snippet(id: 2, kind: .quote, body: (1...9).map { "line \($0)" }.joined(separator: "\n\n"))
    #expect(long.quoted == (1...6).map { "line \($0)" }.joined(separator: "\n"))
    let marked = ComposerModel.Snippet(id: 3, kind: .quote, body: "### After step 10\n> said before\n#hashtag stays\n- Point 1")
    #expect(marked.quoted == "After step 10\nsaid before\n#hashtag stays\n• Point 1")
    let list = ComposerModel.Snippet(id: 4, kind: .quote, body: "* one\n+ two\n- [ ] three\n2. four\n-1 stays")
    #expect(list.quoted == "• one\n• two\n• three\n2. four\n-1 stays")
}

@MainActor
@Test func snippetOnlyComposerIsSendableWithoutTypedWords() {
    let composer = makeComposer()
    #expect(composer.isEmpty)
    #expect(!composer.canSend)

    let paste = composer.addSnippet(kind: .paste, body: String(repeating: "a", count: 350))
    #expect(paste != nil)
    #expect(!composer.isEmpty)
    #expect(composer.canSend)
    #expect(composer.text.isEmpty)
    #expect(composer.draftText.count == 350)

    composer.removeSnippet(paste!.id)
    #expect(composer.isEmpty)
}

@Test func largePasteThresholdChipsBigTextWhileKeepingShortPasteInline() {
    let short = "Pasted words that run on long enough to wrap onto a second line in the box."
    #expect(!ComposerModel.shouldChipPaste(short))

    let longByChars = String(repeating: "word ", count: 70) // 350 chars
    #expect(ComposerModel.shouldChipPaste(longByChars))

    let longByLines = (1...9).map { "line \($0)" }.joined(separator: "\n")
    #expect(ComposerModel.shouldChipPaste(longByLines))

    #expect(!ComposerModel.shouldChipPaste("   \n\n  "))
}

@MainActor
@Test func aBoxsMessageIsItsChipsThenItsWordsAndQuotesAsTheyStand() {
    let composer = makeComposer()
    #expect(composer.message == "")
    composer.addSnippet(kind: .paste, body: "line one\nline two")
    #expect(composer.message == "line one\nline two")
    composer.text = "What does this say?"
    composer.addSnippet(kind: .quote, body: "Quoted")
    // What New session starts with and Review sends: the chips' text first, then the words.
    #expect(composer.message == "line one\nline two\n\nWhat does this say?\n\n> Quoted")
}

/// Typed at the caret, as the box tells it.
@MainActor
private func type(_ words: String, in composer: ComposerModel) {
    composer.insert(words)
}

@MainActor
@Test func aReplyToEachParagraphStandsUnderItsQuote() {
    let composer = makeComposer()
    let first = composer.addSnippet(kind: .quote, body: "The cache misses.", source: "Claude")
    #expect(composer.text == "\u{FFFC}\n" && composer.placeCaret == 2)
    type("Why?", in: composer)
    composer.addSnippet(kind: .quote, body: "It is rebuilt at night.")
    type("Make it hourly.", in: composer)
    #expect(composer.message == "> The cache misses.\n\nWhy?\n\n> It is rebuilt at night.\n\nMake it hourly.")

    // Between two: at the caret, not at the end.
    composer.caret = 4
    composer.addSnippet(kind: .quote, body: "Between")
    #expect(composer.snippets.map(\.body) == ["The cache misses.", "Between", "It is rebuilt at night."])
    #expect(composer.message == "> The cache misses.\n\nWhy?\n\n> Between\n\n> It is rebuilt at night.\n\nMake it hourly.")

    // One taken out leaves the words of both sides.
    composer.removeSnippet(first!.id)
    #expect(composer.message == "Why?\n\n> Between\n\n> It is rebuilt at night.\n\nMake it hourly.")
    // The text set from elsewhere takes the quotes with it.
    composer.text = "Something else"
    #expect(composer.snippets.isEmpty && composer.message == "Something else")
}

@MainActor
@Test func wordsPutAsideComeBackWithTheirQuotesInPlace() {
    let composer = makeComposer()
    composer.addSnippet(kind: .reuse, body: "Do it again")
    composer.text = "Before"
    composer.addSnippet(kind: .quote, body: "Quoted", source: "Claude")
    type("After", in: composer)
    let held = composer.words
    #expect(held == "Before\n\n> Quoted\n\nAfter")
    composer.words = held
    #expect(composer.snippets.map(\.kind) == [.reuse, .quote] && composer.snippets.last?.source == "Claude")
    #expect(composer.message == "Do it again\n\nBefore\n\n> Quoted\n\nAfter")

    let other = makeComposer()
    other.take(composer)
    #expect(other.message == composer.message && other.text == composer.text)
}

/// Earlier words: a swipe right on your own message quotes it, never bare ahead of
/// the new words; a picture's marker goes, pictures alone quote as "Picture".
@MainActor
@Test func aSwipeOnYourOwnMessageQuotesItNeverBare() {
    let composer = makeComposer()
    composer.text = "new words"
    let quote = composer.quoteOwn("old words [Image #1415]\nsecond line")
    #expect(quote?.kind == .quote && quote?.source == "You")
    #expect(composer.message == "new words\n\n> old words\n> second line")
    let code = makeComposer()
    code.quoteOwn("[Image #7] Run this:\n\n    if ok {\n        go()\n    }")
    #expect(code.message == "> Run this:\n>\n>     if ok {\n>         go()\n>     }")
    let pictures = makeComposer()
    pictures.quoteOwn("[Image #1415]")
    #expect(pictures.message == "> Picture")
    #expect(pictures.snippets.first?.source == "You")
}

/// A swipe that turns into a scroll lets go, up or down; one that wavers, or comes back, doesn't.
@Test func aSwipeThatTurnsIntoAScrollLetsGo() {
    #expect(SwipeTravel.isScroll(sideways: 70, upDown: 90))
    #expect(SwipeTravel.isScroll(sideways: 70, upDown: -90))
    #expect(!SwipeTravel.isScroll(sideways: 70, upDown: 50))
    #expect(!SwipeTravel.isScroll(sideways: 5, upDown: 9))
    #expect(!SwipeTravel.isScroll(sideways: 0, upDown: 20))
}
