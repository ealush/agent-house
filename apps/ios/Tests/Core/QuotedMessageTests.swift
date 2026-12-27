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
    #expect(shown(message, caret) == "¶\n|\n¶\nBelow" && message.quotes == ["second", "first"], "before a quote, over it, a line between them")

    (message, caret) = box("¶|\nBelow", "first")
    caret = message.insert("second", at: caret)
    #expect(shown(message, caret) == "¶\n\n¶\n|\nBelow" && message.quotes == ["first", "second"], "behind it, under it")
}

@Test func aQuoteTakesTheEmptyLinesRightAboveIt() {
    var (message, caret) = box("One\n\n\nTwo\n\n \n|")
    caret = message.insert("q", at: caret)
    #expect(shown(message, caret) == "One\n\n\nTwo\n¶\n|", "those between words stay")

    (message, caret) = box("One\n\n\n|Two")
    caret = message.insert("q", at: caret)
    #expect(shown(message, caret) == "One\n¶\n|\nTwo", "over a line as well")

    (message, caret) = box("¶\n\n\n|", "first")
    caret = message.insert("second", at: caret)
    #expect(shown(message, caret) == "¶\n\n¶\n|" && message.quotes == ["first", "second"], "one stays between two quotes")

    (message, caret) = box("\n\n|")
    caret = message.insert("q", at: caret)
    #expect(shown(message, caret) == "¶\n|")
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

@Test func aQuoteTakenOutLeavesTheWordsALineApart() throws {
    func without(_ index: Int, _ drawing: String, _ quotes: String...) throws -> String {
        var message = QuotedMessage(text: drawing.replacingOccurrences(of: "¶", with: String(QuotedMessage.mark)), quotes: quotes)
        // Outside the macro, which calls it on a copy it can't change.
        let left = message.remove(index)
        let caret = try #require(left)
        return ([shown(message, caret)] + message.quotes).joined(separator: " ")
    }
    #expect(try without(0, "¶\n", "q") == "|")
    #expect(try without(0, "One\n¶", "q") == "One|")
    #expect(try without(0, "¶\n\n¶\nx", "a", "b") == "|¶\nx b")
    #expect(try without(1, "¶\n\n¶\nx", "a", "b") == "¶\n|x a")
    #expect(try without(0, "a\n¶\n\n¶\nx", "a", "b") == "a|\n¶\nx b")
    var none = QuotedMessage(text: "words")
    let left = none.remove(0)
    #expect(left == nil && none.text == "words")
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
    // Words that only look like one don't keep a quote from being one.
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

// MARK: The list both clients are held to

/// `packages/protocol/quotes-in-place-cases.json`: the web's box and this one, step by step.
struct QuotedMessageCases: Decodable {
    enum Piece: Decodable, Equatable {
        case words(String), quote(String)
        private enum Keys: String, CodingKey { case quote }
        init(from decoder: any Decoder) throws {
            if let words = try? decoder.singleValueContainer().decode(String.self) { self = .words(words) } else { self = .quote(try decoder.container(keyedBy: Keys.self).decode(String.self, forKey: .quote)) }
        }
    }
    struct Step: Decodable {
        var quote: String?, type: String?, caret: [Int]?, noCaret: Bool?, backspace: Bool?, remove: Int?, undo: Bool?
    }
    struct Case: Decodable { let name: String; let start: [Piece]; let steps: [Step]; let message: [Piece]; let caret: [Int]; let marked: Int?; let text: String }
    struct Text: Decodable { let name: String; let text: String; let message: [Piece] }
    /// The chips in front and the message, and what the host keeps of them.
    struct Kept: Decodable { let name: String; let chips: [DraftPart]; let message: [Piece]; let text: String; let parts: [DraftPart]? }
    let cases: [Case], texts: [Text], drafts: [Kept], oldDrafts: [Kept]

    static func read() throws -> QuotedMessageCases {
        let root = (0..<5).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }
        return try JSONDecoder().decode(QuotedMessageCases.self, from: Data(contentsOf: root.appendingPathComponent("packages/protocol/quotes-in-place-cases.json")))
    }

    /// The pieces as the box has them: each on lines of its own, nothing for no words at the top.
    static func box(_ pieces: [Piece]) -> QuotedMessage {
        var lines: [String] = [], quotes: [String] = []
        for (i, piece) in pieces.enumerated() {
            switch piece {
            case .words(let words): if i > 0 || !words.isEmpty || pieces.count == 1 { lines.append(words) }
            case .quote(let quote):
                lines.append(String(QuotedMessage.mark))
                quotes.append(quote)
            }
        }
        return QuotedMessage(text: lines.joined(separator: "\n"), quotes: quotes)
    }

    /// A caret of the list's ([piece, offset in its words]) in the box's text.
    static func offset(_ caret: [Int], in box: QuotedMessage) -> Int {
        guard caret[0] > 0, let mark = box.place(of: caret[0] / 2 - 1) else { return caret[1] }
        return mark + 2 + caret[1]
    }
}

@Test func theBoxDoesWhatTheSharedListSays() throws {
    let cases = try QuotedMessageCases.read().cases
    #expect(cases.count >= 29)
    for one in cases {
        var box = QuotedMessageCases.box(one.start)
        var caret = box.text.utf16.count
        var marked: Int?
        var undo: [(QuotedMessage, Int)] = []
        for step in one.steps {
            let before = (box, caret)
            let held = marked
            marked = nil
            if let quote = step.quote { caret = box.insert(quote, at: caret) }
            if let words = step.type {
                let units = Array(box.text.utf16)
                box = QuotedMessage(text: String(decoding: units[..<caret] + Array(words.utf16) + units[caret...], as: UTF16.self), quotes: box.quotes)
                caret += words.utf16.count
            }
            if let to = step.caret { caret = QuotedMessageCases.offset(to, in: box) }
            if step.noCaret == true { caret = box.text.utf16.count }
            if step.backspace == true {
                if let quote = box.quote(endingAt: caret) {
                    if held == quote {
                        let left = box.remove(quote)
                        caret = try #require(left)
                    } else {
                        marked = quote
                    }
                } else if caret > 0 {
                    var units = Array(box.text.utf16)
                    units.remove(at: caret - 1)
                    box = QuotedMessage(text: String(decoding: units, as: UTF16.self), quotes: box.quotes)
                    caret -= 1
                }
            }
            if let piece = step.remove {
                let left = box.remove(piece / 2)
                caret = try #require(left)
            }
            if step.undo == true {
                let last = undo.popLast()
                (box, caret) = try #require(last)
            } else if box != before.0 {
                undo.append(before)
            }
        }
        let wanted = QuotedMessageCases.box(one.message)
        #expect(box == wanted, "\(one.name)")
        #expect(caret == QuotedMessageCases.offset(one.caret, in: wanted), "\(one.name): the caret")
        #expect(marked.map { $0 * 2 + 1 } == one.marked, "\(one.name): the quote marked")
        #expect(box.message == one.text, "\(one.name): what's sent")
    }
}

@Test func aDraftsTextIsReadAsTheSharedListSays() throws {
    let texts = try QuotedMessageCases.read().texts
    #expect(texts.count >= 17)
    for one in texts {
        let read = QuotedMessage(reading: one.text)
        #expect(read == QuotedMessageCases.box(one.message), "\(one.name)")
        #expect(read.message == one.text, "\(one.name): sent again")
    }
}

@Test func whatAnEarlierVersionKeptOpensAsTheSharedListSays() throws {
    let list = try QuotedMessageCases.read()
    for one in list.oldDrafts + list.drafts {
        let read = ComposerModel.chips(one.parts, in: one.text)
        let wanted = QuotedMessageCases.box(one.message)
        #expect(read.words == wanted.text, "\(one.name)")
        #expect(read.chips.filter { $0.kind != "quote" } == one.chips, "\(one.name): the chips over it")
        #expect(read.chips.filter { $0.kind == "quote" }.map(\.body) == wanted.quotes, "\(one.name): its quotes")
    }
}
