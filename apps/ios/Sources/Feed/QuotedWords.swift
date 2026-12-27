import Foundation

/// Where the words quoted in one of your messages stand: which of the messages before it, and the block in that one.
struct QuotedPlace: Equatable, Sendable {
    /// Among the messages looked through, the oldest first.
    var message: Int
    /// Among the message's blocks (`SearchedMessage`).
    var block: Int
    /// A table's row, its header 0.
    var row: Int?
    /// The Markdown of what's drawn there as one, and how many with the same are drawn before it in the message.
    var source: String
    var nth: Int
}

/// A message as a quote is looked for in it: its paragraphs, headings, code, tables and the items of its lists, top
/// to bottom. Read once, as every page of earlier messages has them all looked through again.
struct SearchedMessage: Sendable {
    struct Block: Sendable {
        var words: String
        /// A table's, row by row.
        var rows: [String] = []
        /// Its Markdown as it's drawn, and what that is in the message: an item of a list in a list is drawn in
        /// the outer one.
        var source: String
        var drawn: Int
    }

    let blocks: [Block]
    /// The blocks' words, one after another.
    let words: String

    /// `texts`: the message's stretches of Markdown, each drawn by itself. `yours`: a quote in it is a quote of
    /// something else, not where the words are from.
    init(_ texts: [String], yours: Bool = false) {
        var out: [Block] = [], drawn = 0
        func add(_ item: [MarkdownBlock], _ source: String) {
            out.append(Block(words: QuotedWords.bare(item.filter { !$0.isList }), source: source, drawn: drawn))
            for case .list(_, _, let items) in item { items.forEach { add($0.blocks, source) } }
        }
        for text in texts {
            let blocks = Markdown.parse(text), sources = Markdown.sources(text)
            for (index, block) in blocks.enumerated() {
                let source = sources.count == blocks.count ? sources[index] : MarkdownSource(text: "")
                switch block {
                case .list(_, _, let items):
                    for (n, item) in items.enumerated() {
                        add(item.blocks, source.items.count == items.count ? source.items[n] : "")
                        drawn += 1
                    }
                case .table(let header, _, let rows):
                    let lines = ([header] + rows).map(QuotedWords.row)
                    out.append(Block(words: QuotedWords.inARow(lines), rows: lines, source: source.text, drawn: drawn))
                    drawn += 1
                default:
                    if case .quote = block, yours { out.append(Block(words: "", source: "", drawn: drawn)) }
                    else { out.append(Block(words: QuotedWords.bare([block]), source: source.text, drawn: drawn)) }
                    drawn += 1
                }
            }
        }
        blocks = out
        words = QuotedWords.inARow(out.map(\.words))
    }
}

/// A quote is only text in the message: it says nowhere what it's from, and it needn't, so that those already sent
/// lead somewhere too. Its words are looked for in the messages before it, by the rule the page has as well; both
/// are tested against one list (`packages/protocol/quote-cases.json`).
enum QuotedWords {
    /// Under this many characters the words alone say too little: they lead somewhere as a whole block, or where
    /// they stand once and no more.
    static let sure = 12

    /// The place `quote` is from, or nil where nothing is sure: a block that is these words, the nearest message
    /// first and in it the last; else where a message has them, in one block or running on into the next.
    static func place(of quote: [MarkdownBlock], in messages: [SearchedMessage]) -> QuotedPlace? {
        let words = cut(bare(quote))
        guard !words.isEmpty else { return nil }
        for (m, message) in messages.enumerated().reversed() {
            if let b = message.blocks.lastIndex(where: { $0.words == words }) {
                return place(m, message, b, row: message.blocks[b].rows.isEmpty ? nil : 0)
            }
        }
        if words.count < sure { return once(words, in: messages) }
        for (m, message) in messages.enumerated().reversed() {
            if let at = message.words.range(of: words, options: [.literal, .backwards]) { return place(m, message, at.lowerBound) }
        }
        return nil
    }

    /// Few words: only where they stand as words of their own, and only if that's in one place.
    private static func once(_ words: String, in messages: [SearchedMessage]) -> QuotedPlace? {
        var found: (Int, SearchedMessage, String.Index)?
        for (m, message) in messages.enumerated() {
            let text = message.words
            var from = text.startIndex
            while let at = text.range(of: words, options: .literal, range: from..<text.endIndex) {
                from = text.index(after: at.lowerBound)
                let before = text[..<at.lowerBound].last, after = text[at.upperBound...].first
                if [before, after].contains(where: { $0.map { $0.isLetter || $0.isNumber } ?? false }) { continue }
                guard found == nil else { return nil }
                found = (m, message, at.lowerBound)
            }
        }
        return found.flatMap { place($0.0, $0.1, $0.2) }
    }

    /// The block, and in a table the row, that a place in the message's words is in.
    private static func place(_ m: Int, _ message: SearchedMessage, _ at: String.Index) -> QuotedPlace? {
        var over = message.words.utf8.distance(from: message.words.startIndex, to: at)
        guard let b = holder(message.blocks.map(\.words), &over) else { return nil }
        let rows = message.blocks[b].rows
        return place(m, message, b, row: rows.isEmpty ? nil : holder(rows, &over))
    }

    /// Which of these, put in a row, has the place `over` from the start, which is then from its own.
    private static func holder(_ parts: [String], _ over: inout Int) -> Int? {
        for (n, part) in parts.enumerated() where !part.isEmpty {
            if over < part.utf8.count { return n }
            over -= part.utf8.count + 1
        }
        return nil
    }

    private static func place(_ m: Int, _ message: SearchedMessage, _ b: Int, row: Int?) -> QuotedPlace {
        let block = message.blocks[b]
        let same = Set(message.blocks[..<b].filter { $0.source == block.source && $0.drawn != block.drawn }.map(\.drawn))
        return QuotedPlace(message: m, block: b, row: row, source: block.source, nth: same.count)
    }

    static func inARow(_ words: [String]) -> String { words.filter { !$0.isEmpty }.joined(separator: " ") }

    // MARK: What compares

    /// Blocks as their words alone: what the page quotes (what's drawn) and what the app quotes (the Markdown)
    /// come out the same.
    static func bare(_ blocks: [MarkdownBlock]) -> String {
        inARow(blocks.map { block in
            switch block {
            case .heading(_, let inlines), .paragraph(let inlines): bare(said(inlines))
            case .code(_, let text), .html(let text): bare(text)
            case .quote(let blocks): bare(blocks)
            case .list(_, _, let items): inARow(items.map { bare($0.blocks) })
            case .table(let header, _, let rows): inARow(([header] + rows).map(row))
            case .rule: ""
            }
        })
    }

    static func row(_ cells: [[MarkdownInline]]) -> String { bare(cells.map(said).joined(separator: " | ")) }

    /// The words of inline Markdown, without a picture's name: it's drawn as the picture.
    private static func said(_ inlines: [MarkdownInline]) -> String {
        inlines.map { inline in
            switch inline {
            case .image: ""
            case .emphasis(let inner), .strong(let inner), .strike(let inner): said(inner)
            case .link(let inner, _): said(inner)
            default: inline.plain
            }
        }.joined()
    }

    /// Marks of Markdown, left over where a quote was cut inside them, and what draws nothing.
    private static let marks = Set("*_~`#<>\\\u{AD}\u{61C}\u{200B}\u{200E}\u{200F}\u{202A}\u{202B}\u{202C}\u{202D}\u{202E}\u{2060}\u{2066}\u{2067}\u{2068}\u{2069}\u{FEFF}".unicodeScalars)

    /// Line by line, as words that were never parsed as what they are (a table's rows without its header) still
    /// have their marks.
    private static func bare(_ text: String) -> String {
        let lines = text.precomposedStringWithCanonicalMapping.split(whereSeparator: \.isNewline).compactMap { written -> Substring? in
            var line = written.drop { $0 == ">" || $0.isWhitespace }
            if line.hasPrefix("```") || line.hasPrefix("~~~") { return nil }
            if line.allSatisfy({ "|:- ".contains($0) }) || line.allSatisfy({ $0 == "=" }) { return nil }
            if let mark = line.prefixMatch(of: #/(?:[-*+•]|[0-9]{1,9}[.)])[ \t]+/#) { line = line[mark.range.upperBound...] }
            if let box = line.prefixMatch(of: #/\[[ xX]\][ \t]+/#) { line = line[box.range.upperBound...] }
            return line
        }
        var kept = String.UnicodeScalarView()
        for scalar in lines.joined(separator: "\n").unicodeScalars where !marks.contains(scalar) { kept.append(scalar == "|" ? " " : scalar) }
        return String(kept).split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    /// Without the dots a shortened quote ends in.
    private static func cut(_ words: String) -> String {
        for dots in ["…", "..."] where words.hasSuffix(dots) {
            return String(words.dropLast(dots.count)).trimmingCharacters(in: .whitespaces)
        }
        return words
    }
}

private extension MarkdownBlock {
    var isList: Bool {
        if case .list = self { return true }
        return false
    }
}
