import Foundation

/// Which way a stretch of words reads. Words take their direction from their first strong
/// letter (Unicode's rules P2 and P3, the web's `dir="auto"`), block by block, as WhatsApp,
/// Telegram and GitHub do: a Hebrew or Arabic paragraph reads from the right in an English app,
/// an English one after it from the left. The app's own chrome keeps the app's direction.
enum TextDirection: Hashable, Sendable {
    case leftToRight
    case rightToLeft
}

enum Bidi {
    /// LEFT-TO-RIGHT ISOLATE, FIRST STRONG ISOLATE and POP DIRECTIONAL ISOLATE: a run between
    /// them is laid out by itself, its neighbours reading round it as round one picture.
    static let leftToRightIsolate = "\u{2066}"
    static let firstStrongIsolate = "\u{2068}"
    static let popIsolate = "\u{2069}"

    /// A letter's own direction; nil for what reads either way (digits, punctuation, spaces,
    /// symbols, emoji, combining marks). Hebrew, Arabic, Syriac, Thaana, N'Ko and the other
    /// right-to-left scripts read from the right; every other letter from the left. Unicode's
    /// bidi classes aren't in the standard library: a letter's general category and its block
    /// stand in for classes L, R and AL.
    static func strong(_ scalar: Unicode.Scalar) -> TextDirection? {
        switch scalar.value {
        case 0x200E: return .leftToRight // LEFT-TO-RIGHT MARK
        case 0x200F, 0x061C: return .rightToLeft // RIGHT-TO-LEFT MARK, ARABIC LETTER MARK
        default: break
        }
        switch scalar.properties.generalCategory {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter:
            return rightToLeftBlock(scalar.value) ? .rightToLeft : .leftToRight
        case .spacingMark, .letterNumber:
            // Devanagari's vowel signs, Roman numerals: L.
            return rightToLeftBlock(scalar.value) ? nil : .leftToRight
        default:
            return nil
        }
    }

    /// The blocks of the scripts written from the right.
    private static func rightToLeftBlock(_ v: UInt32) -> Bool {
        switch v {
        case 0x0590...0x08FF, // Hebrew, Arabic, Syriac, Arabic Supplement, Thaana, N'Ko, Samaritan, Mandaic, Arabic Extended
             0xFB1D...0xFDFF, // Hebrew and Arabic presentation forms A
             0xFE70...0xFEFF, // Arabic presentation forms B
             0x10800...0x10FFF, // Cypriot, Phoenician, Kharoshthi, Avestan, Hanifi Rohingya, Yezidi…
             0x1E800...0x1EFFF: // Mende Kikakui, Adlam, Arabic mathematical letters
            return true
        default:
            return false
        }
    }

    /// The direction of the first strong letter, skipping what an isolate (LRI, RLI, FSI … PDI)
    /// holds, as P2 does. nil: none (only digits, punctuation, emoji…).
    static func firstStrong<S: StringProtocol>(_ text: S) -> TextDirection? {
        var isolates = 0
        for scalar in text.unicodeScalars {
            switch scalar.value {
            case 0x2066, 0x2067, 0x2068: isolates += 1
            case 0x2069: isolates = max(0, isolates - 1)
            case 0x2029, 0x0A, 0x0D: return nil // a paragraph's end: P2 looks no further
            default:
                if isolates == 0, let d = strong(scalar) { return d }
            }
        }
        return nil
    }

    /// The first strong letter's direction outside `skipping` (UTF-16 ranges: chips, which read
    /// by themselves).
    static func firstStrong(_ text: NSString, in range: NSRange, skipping: [NSRange] = []) -> TextDirection? {
        let skips = skipping.filter { NSIntersectionRange($0, range).length > 0 }.sorted { $0.location < $1.location }
        var at = range.location
        let end = NSMaxRange(range)
        for skip in skips + [NSRange(location: end, length: 0)] {
            if skip.location > at {
                let piece = text.substring(with: NSRange(location: at, length: min(skip.location, end) - at))
                if let d = firstStrong(piece) { return d }
            }
            at = max(at, NSMaxRange(skip))
            if at >= end { break }
        }
        return nil
    }

    /// Each paragraph of plain text (what a box holds) with its own direction: its range
    /// (UTF-16, without the line break that ends it) and the first strong letter's way outside
    /// `skipping`.
    static func paragraphs(_ text: String, skipping: [NSRange] = []) -> [(range: NSRange, direction: TextDirection?)] {
        let ns = text as NSString
        var out: [(NSRange, TextDirection?)] = []
        var start = 0
        let length = ns.length
        var i = 0
        while i <= length {
            let c: unichar = i < length ? ns.character(at: i) : 0x0A
            if c == 0x0A || c == 0x2029 || c == 0x0D || i == length {
                let range = NSRange(location: start, length: i - start)
                out.append((range, firstStrong(ns, in: range, skipping: skipping)))
                // A "\r\n" is one break.
                if c == 0x0D, i + 1 < length, ns.character(at: i + 1) == 0x0A { i += 1 }
                start = i + 1
            }
            i += 1
        }
        return out
    }

    // MARK: Markdown

    /// Whether a link is drawn as a chip (an @file, a #session, a pull request's review, a
    /// review): a chip reads by itself, so it doesn't set the direction of the words round it.
    static func isChip(_ url: String) -> Bool {
        url.hasPrefix(Mentions.scheme) || url.hasPrefix(SessionMentions.scheme) || url.hasPrefix(PullLinks.scheme) || url.hasPrefix(ReviewLinks.scheme)
    }

    /// Inline runs' direction: their first strong letter, not counting code (an isolated run of
    /// its own, read left to right) or links and chips (each read by itself), as the web's
    /// `bidi.ts`: "`npm i` ואז" and "[README](…) מסביר" are Hebrew sentences. Only when the words
    /// are all code or links do those say.
    static func direction(_ inlines: [MarkdownInline]) -> TextDirection? {
        words(inlines, runs: false) ?? words(inlines, runs: true)
    }

    private static func words(_ inlines: [MarkdownInline], runs: Bool) -> TextDirection? {
        for inline in inlines {
            switch inline {
            case .text(let s):
                if let d = firstStrongInline(s) { return d }
            case .code(let s):
                if runs, let d = firstStrongInline(s) { return d }
            case .image, .lineBreak:
                continue
            case .emphasis(let c), .strong(let c), .strike(let c):
                if let d = words(c, runs: runs) { return d }
            case .link(let text, _):
                if runs, let d = words(text, runs: true) { return d }
            }
        }
        return nil
    }

    /// `firstStrong`, reading through a line break inside a paragraph (one paragraph still).
    private static func firstStrongInline(_ s: String) -> TextDirection? {
        for line in s.split(omittingEmptySubsequences: true, whereSeparator: { $0 == "\n" || $0 == "\r" }) {
            if let d = firstStrong(line) { return d }
        }
        return nil
    }

    /// The languages of a fence that holds words rather than code: one written in Hebrew or
    /// Arabic reads from the right. Code itself always reads left to right.
    static let proseFences: Set<String> = ["", "text", "txt", "plain", "plaintext", "markdown", "md"]

    /// A code block's direction: left to right, unless it's words (no language, or text) that
    /// start in a right-to-left script.
    static func codeDirection(language: String?, text: String) -> TextDirection {
        guard proseFences.contains((language ?? "").lowercased()) else { return .leftToRight }
        for line in text.split(whereSeparator: { $0 == "\n" || $0 == "\r" }) {
            if let d = firstStrong(line) { return d }
        }
        return .leftToRight
    }

    /// How a block is drawn: right-to-left blocks right-aligned, their markers and quote bars on
    /// the right. nil: nothing in it says (a rule, a block of digits), so it keeps its place's.
    static func direction(_ block: MarkdownBlock) -> TextDirection? {
        switch block {
        case .heading(_, let inlines), .paragraph(let inlines):
            return direction(inlines)
        case .code(let language, let text):
            return codeDirection(language: language, text: text)
        case .quote(let blocks):
            return contentDirection(blocks)
        case .list(_, _, let items):
            return items.lazy.compactMap { contentDirection($0.blocks) }.first
        case .table(let header, _, let rows):
            return ([header] + rows).lazy.flatMap { $0 }.compactMap { direction($0) }.first
        case .rule:
            return nil
        case .html:
            // Shown as source, which reads left to right.
            return .leftToRight
        }
    }

    /// The direction of what a quote or a list item holds: its first block that has one, code
    /// aside (code has its own, as the web's `dir="auto"` passes over an element with its own `dir`).
    static func contentDirection(_ blocks: [MarkdownBlock]) -> TextDirection? {
        for block in blocks {
            if case .code = block { continue }
            if case .html = block { continue }
            if let d = direction(block) { return d }
        }
        return nil
    }

    /// A list item's direction: its own words', its marker on that side.
    static func direction(_ item: MarkdownBlock.ListItem) -> TextDirection? {
        contentDirection(item.blocks)
    }
}
