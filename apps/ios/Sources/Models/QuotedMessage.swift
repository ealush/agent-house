import Foundation

/// A message with its quotes where they stand: what the box holds, and what it sends.
///
/// In the box a quote is one character, `mark`, on a line of its own, so it's one step for the
/// caret and moves every other place in the text by one. Sent, and kept as a draft, it's its
/// lines after `> `, a blank line between it and what's around it. That text alone says where
/// the quotes are, so a draft needs nothing more to come back as it was.
struct QuotedMessage: Equatable, Sendable {
    /// A quote's place in the box's text: what the text system calls an attachment.
    static let mark: Character = "\u{FFFC}"
    private static let markUnit: UInt16 = 0xFFFC
    private static let newline: UInt16 = 0x0A

    /// The box's text, a `mark` for each quote.
    private(set) var text: String
    /// What each quote says, in the order of the marks: always as many as there are marks.
    private(set) var quotes: [String]

    /// Marks with no quote to them are taken out, and quotes with no mark left out.
    init(text: String = "", quotes: [String] = []) {
        // By scalar: a mark with a joiner or an accent right after it is one Character with it.
        let marks = text.utf16.count { $0 == Self.markUnit }
        self.quotes = Array(quotes.prefix(marks))
        guard marks > quotes.count else {
            self.text = text
            return
        }
        var left = quotes.count
        self.text = String(decoding: text.utf16.filter { unit in
            guard unit == Self.markUnit else { return true }
            left -= 1
            return left >= 0
        }, as: UTF16.self)
    }

    // MARK: To what's sent, and back

    /// A quote as it's sent: each line after `> `, an empty one as `>`.
    static func rendered(_ quote: String) -> String {
        let trimmed = quote.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }
        return trimmed.components(separatedBy: .newlines).map { $0.isEmpty ? ">" : "> \($0)" }.joined(separator: "\n")
    }

    /// What's sent: the quotes and the words in the order they stand, a blank line between.
    /// Empty lines where words meet a quote are left out; those inside the words stay.
    var message: String {
        guard !quotes.isEmpty else { return Self.isBlank(text) ? "" : text }
        let words = Array(text.utf16).split(separator: Self.markUnit, omittingEmptySubsequences: false).map { String(decoding: $0, as: UTF16.self) }
        var pieces: [String] = []
        for (i, stretch) in words.enumerated() {
            pieces.append(Self.trimmed(stretch, start: i > 0, end: i < words.count - 1))
            if i < quotes.count { pieces.append(Self.rendered(quotes[i])) }
        }
        return pieces.filter { !$0.isEmpty }.joined(separator: "\n\n")
    }

    /// A message (a draft, one taken out of the queue) as the box shows it. A run of `> ` lines
    /// is a quote when it's written as this would send it, one empty line between it and its
    /// neighbours; any other is left as words, so nothing changes by being opened.
    init(reading message: String) {
        let lines = message.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var shown: [String] = []
        var quotes: [String] = []
        /// The words since the last quote.
        var words: [String] = []
        var i = 0
        while i < lines.count {
            var end = i
            while end < lines.count, Self.isQuoted(lines[end]) { end += 1 }
            guard end > i else {
                words.append(lines[i])
                i += 1
                continue
            }
            let run = Array(lines[i..<end])
            let quote = run.map { String($0.dropFirst($0 == ">" ? 1 : 2)) }.joined(separator: "\n")
            let clearBefore = i == 0 || (i >= 2 && lines[i - 1].isEmpty && !Self.isBlank(lines[i - 2]))
            let clearAfter = end == lines.count || (end + 1 < lines.count && lines[end].isEmpty && !Self.isBlank(lines[end + 1]))
            guard clearBefore, clearAfter, Self.rendered(quote) == run.joined(separator: "\n") else {
                words += run
                i = end
                continue
            }
            // The empty line before it is the message's, not the words'.
            if i > 0, words.last?.isEmpty == true { words.removeLast() }
            shown += words + [String(Self.mark)]
            words = []
            quotes.append(quote)
            // The one after it as well.
            i = end + 1
        }
        // A line under the last quote, to write on.
        if !quotes.isEmpty, words.isEmpty { words = [""] }
        let read = QuotedMessage(text: (shown + words).joined(separator: "\n"), quotes: quotes)
        self = read.message == message ? read : QuotedMessage(text: message)
    }

    // MARK: Changes

    /// Puts a quote in where you write, and says where the caret goes: the empty line under it.
    /// On an empty line it takes that line; in a line of words, or on a quote, it goes under it.
    /// Quoted twice with nothing between, it's the quote already there.
    mutating func insert(_ body: String, at caret: Int) -> Int {
        let quote = body.trimmingCharacters(in: .whitespacesAndNewlines)
        var units = Array(text.utf16)
        let caret = min(max(0, caret), units.count)
        guard !quote.isEmpty else { return caret }
        let start = (units[..<caret].lastIndex(of: Self.newline) ?? -1) + 1
        let end = units[caret...].firstIndex(of: Self.newline) ?? units.count
        let line = units[start..<end]
        let isEmptyLine = Self.isBlank(line)
        /// Where the mark goes, and what of the text it takes the place of.
        let place = isEmptyLine ? start : end
        let before = units[..<place].count { $0 == Self.markUnit }
        if before > 0, quotes[before - 1] == quote, let mark = units[..<place].lastIndex(of: Self.markUnit), Self.isBlank(units[(mark + 1)..<place]) {
            return under(mark, in: &units)
        }
        if before < quotes.count, quotes[before] == quote, let mark = units[place...].firstIndex(of: Self.markUnit), Self.isBlank(units[place..<mark]) {
            return under(mark, in: &units)
        }
        let mark: Int
        if isEmptyLine {
            units.replaceSubrange(start..<end, with: [Self.markUnit])
            mark = start
        } else {
            units.insert(contentsOf: [Self.newline, Self.markUnit], at: end)
            mark = end + 1
        }
        quotes.insert(quote, at: before)
        return under(mark, in: &units)
    }

    /// The empty line under a mark, made if there's none; `units` become the text.
    private mutating func under(_ mark: Int, in units: inout [UInt16]) -> Int {
        let next = mark + 2
        let isThere = mark + 1 < units.count && units[mark + 1] == Self.newline && (next == units.count || units[next] == Self.newline)
        if !isThere { units.insert(Self.newline, at: mark + 1) }
        text = String(decoding: units, as: UTF16.self)
        return next
    }

    /// Takes a quote out with its line, and says where the caret goes: it stays where it was in
    /// the words. Words on both sides of it are then a line apart.
    mutating func remove(_ index: Int, caret: Int) -> Int {
        var units = Array(text.utf16)
        guard let mark = Self.offset(of: index, in: units) else { return caret }
        var gone = mark..<(mark + 1)
        if gone.upperBound < units.count, units[gone.upperBound] == Self.newline, mark == 0 || units[mark - 1] == Self.newline {
            gone = mark..<(mark + 2)
        } else if gone.upperBound == units.count, mark > 0, units[mark - 1] == Self.newline {
            gone = (mark - 1)..<(mark + 1)
        }
        units.removeSubrange(gone)
        text = String(decoding: units, as: UTF16.self)
        quotes.remove(at: index)
        let caret = caret <= gone.lowerBound ? caret : max(gone.lowerBound, caret - gone.count)
        return min(max(0, caret), units.count)
    }

    /// The quote a Backspace at `caret` is about: the one whose line ends right before it.
    func quote(endingAt caret: Int) -> Int? {
        let units = Array(text.utf16)
        guard caret > 0, caret <= units.count else { return nil }
        let at = units[caret - 1] == Self.newline ? caret - 2 : caret - 1
        guard at >= 0, units[at] == Self.markUnit else { return nil }
        return units[..<at].count { $0 == Self.markUnit }
    }

    /// Where a quote's mark is, as a UTF-16 offset.
    func place(of index: Int) -> Int? { Self.offset(of: index, in: Array(text.utf16)) }

    /// A stretch of the box as a message of its own: what Copy and Cut take.
    func part(_ range: Range<Int>) -> QuotedMessage {
        let units = Array(text.utf16)
        let range = range.clamped(to: 0..<units.count)
        let first = units[..<range.lowerBound].count { $0 == Self.markUnit }
        let count = units[range].count { $0 == Self.markUnit }
        return QuotedMessage(text: String(decoding: units[range], as: UTF16.self), quotes: Array(quotes[first..<(first + count)]))
    }

    private static func offset(of index: Int, in units: [UInt16]) -> Int? {
        let marks = units.indices.filter { units[$0] == markUnit }
        return marks.indices.contains(index) ? marks[index] : nil
    }

    // MARK: Lines

    private static func isQuoted(_ line: String) -> Bool { line == ">" || line.hasPrefix("> ") }
    private static func isBlank(_ text: String) -> Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private static func isBlank(_ units: ArraySlice<UInt16>) -> Bool { isBlank(String(decoding: units, as: UTF16.self)) }

    /// Words without the empty lines at their start, their end, or both; nothing if that's all
    /// they are. A first line's own indent stays.
    private static func trimmed(_ words: String, start: Bool, end: Bool) -> String {
        guard !isBlank(words) else { return "" }
        var lines = words.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        if start { lines = Array(lines.drop(while: isBlank)) }
        if end { while let last = lines.last, isBlank(last) { lines.removeLast() } }
        return lines.joined(separator: "\n")
    }
}
