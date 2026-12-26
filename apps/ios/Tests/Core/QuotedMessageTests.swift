import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

/// The box with `¶` for each quote and `|` for the caret, to read and to compare.
private func shown(_ box: QuotedMessage, _ caret: Int) -> String {
    let units = Array(box.text.utf16)
    let text = String(decoding: units[..<caret], as: UTF16.self) + "|" + String(decoding: units[caret...], as: UTF16.self)
    return text.replacingOccurrences(of: String(QuotedMessage.mark), with: "¶")
}

/// A box from the same drawing.
private func box(_ drawing: String, _ quotes: String...) -> (QuotedMessage, Int) {
    let text = drawing.replacingOccurrences(of: "¶", with: String(QuotedMessage.mark))
    let caret = text.range(of: "|").map { text[..<$0.lowerBound].utf16.count } ?? text.utf16.count
    return (QuotedMessage(text: text.replacingOccurrences(of: "|", with: ""), quotes: quotes), caret)
}

@Test func eachQuoteGoesUnderWhatWasWrittenBeforeIt() {
    // Drag to reply, write, drag again, write.
    var message = QuotedMessage()
    var caret = message.insert("The cache misses.", at: 0)
    #expect(shown(message, caret) == "¶\n|")
    message = QuotedMessage(text: message.text + "Why?", quotes: message.quotes)
    caret = message.insert("It is rebuilt at night.", at: message.text.utf16.count)
    #expect(shown(message, caret) == "¶\nWhy?\n¶\n|")
    message = QuotedMessage(text: message.text + "Make it hourly.", quotes: message.quotes)
    #expect(message.message == "> The cache misses.\n\nWhy?\n\n> It is rebuilt at night.\n\nMake it hourly.")
}

@Test func aQuoteNeverGoesThroughALine() {
    var (message, caret) = box("First thou|ght\nSecond")
    caret = message.insert("q", at: caret)
    #expect(shown(message, caret) == "First thought\n¶\n|\nSecond")
    #expect(message.message == "First thought\n\n> q\n\nSecond")

    (message, caret) = box("One\n|\nTwo")
    caret = message.insert("q", at: caret)
    #expect(shown(message, caret) == "One\n¶\n|\nTwo", "an empty line is the quote's")

    (message, caret) = box("|¶\nBelow", "first")
    caret = message.insert("second", at: caret)
    #expect(shown(message, caret) == "¶\n¶\n|\nBelow" && message.quotes == ["first", "second"], "on a quote, under it")
}

@Test func aQuoteGoesInAtTheRightLetterPastEmojiAndHebrew() {
    var (message, caret) = box("👩‍👩‍👧 שלום|\nעוד")
    caret = message.insert("q", at: caret)
    #expect(shown(message, caret) == "👩‍👩‍👧 שלום\n¶\n|\nעוד")
}

@Test func theSameQuoteTwiceInARowIsOne() {
    var (message, caret) = box("¶\n|", "q")
    caret = message.insert(" q\n", at: caret)
    #expect(shown(message, caret) == "¶\n|" && message.quotes == ["q"])
    (message, caret) = box("¶\nWhy?|", "q")
    caret = message.insert("q", at: caret)
    #expect(shown(message, caret) == "¶\nWhy?\n¶\n|" && message.quotes == ["q", "q"], "further down it may stand again")
    (message, caret) = box("|\n¶\nWhy?", "q")
    caret = message.insert("q", at: caret)
    #expect(message.quotes == ["q"] && shown(message, caret) == "\n¶\n|\nWhy?", "right above itself as well")
}

@Test func aQuoteTakenOutLeavesTheWordsALineApart() {
    var (message, caret) = box("One\n¶\nTwo|", "q")
    caret = message.remove(0, caret: caret)
    #expect(shown(message, caret) == "One\nTwo|" && message.quotes.isEmpty)
    (message, caret) = box("One\n¶|", "q")
    caret = message.remove(0, caret: caret)
    #expect(shown(message, caret) == "One|")
    (message, caret) = box("¶\n|", "q")
    caret = message.remove(0, caret: caret)
    #expect(shown(message, caret) == "|")
    (message, caret) = box("¶\nOne\n¶\n|Two", "a", "b")
    caret = message.remove(0, caret: caret)
    #expect(shown(message, caret) == "One\n¶\n|Two" && message.quotes == ["b"])
}

@Test func backspaceIsAboutTheQuoteRightBeforeTheCaret() {
    let (message, _) = box("¶\nOne\n¶\n", "a", "b")
    #expect(message.quote(endingAt: 2) == 0 && message.quote(endingAt: 1) == 0)
    #expect(message.quote(endingAt: message.text.utf16.count) == 1)
    #expect(message.quote(endingAt: 3) == nil && message.quote(endingAt: 0) == nil)
}

@Test func aDraftComesBackAsItWas() {
    for text in [
        "> a\n> b\n\nWhy?\n\n> c\n\nHourly.",
        "Before\n\n> a\n>\n> b",
        "> a\n\n> b",
        "> a",
        "Two\n\nparagraphs\n\n> a\n\n  indented\n\nmore \n",
        "> > nested\n\nyes",
        "plain words",
        "",
    ] {
        let read = QuotedMessage(reading: text)
        #expect(read.message == text)
        #expect(!read.text.contains("> "), "each quote is a quote: \(text)")
    }
    #expect(QuotedMessage(reading: "> a\n\nWhy?\n\n> b") == QuotedMessage(text: "\u{FFFC}\nWhy?\n\u{FFFC}\n", quotes: ["a", "b"]))
}

@Test func whatWouldChangeByBeingReadStaysWords() {
    for text in ["> a\nright under it", "right over it\n> a", "> a\n\n\ntwo empty lines", "> \n\nempty", ">no space", "> a\n\n", "> a \n\ntrailing space"] {
        let read = QuotedMessage(reading: text)
        #expect(read.quotes.isEmpty && read.text == text && read.message == text)
    }
    // One of them doesn't keep the others from being quotes.
    let mixed = "> a\nright under it\n\n> b\n\nYes"
    #expect(QuotedMessage(reading: mixed).quotes == ["b"] && QuotedMessage(reading: mixed).message == mixed)
}

@Test func aCopiedStretchTakesItsQuotesAlong() {
    let (message, _) = box("¶\nOne\n¶\nTwo", "a", "b")
    let end = message.text.utf16.count
    #expect(message.part(0..<end).message == message.message)
    #expect(message.part(2..<7).message == "One\n\n> b")
    #expect(message.part(2..<5).message == "One")
}

@Test func marksAndQuotesAreAlwaysAsMany() {
    #expect(QuotedMessage(text: "a\u{FFFC}b", quotes: []) == QuotedMessage(text: "ab"))
    #expect(QuotedMessage(text: "\u{FFFC}\n\u{FFFC}x", quotes: ["q"]) == QuotedMessage(text: "\u{FFFC}\nx", quotes: ["q"]))
    #expect(QuotedMessage(text: "x", quotes: ["q"]).quotes.isEmpty)
    #expect(QuotedMessage(text: "\u{FFFC}\u{200D}x", quotes: ["q"]).message.hasPrefix("> q\n\n"), "a joiner right after it hides no quote")
}
