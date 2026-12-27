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
    /// is a quote with an empty line, or nothing, over and under it. It's all words when sending
    /// that wouldn't give the same text, so nothing changes by being opened.
    init(reading message: String) {
        let lines = message.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var shown: [String] = []
        var quotes: [String] = []
        /// The words since the last quote.
        var words: [String] = []
        let code = Self.fences(in: lines[...])
        var i = 0
        while i < lines.count {
            var end = i
            if !code.contains(where: { $0.contains(i) }) { while end < lines.count, Self.isQuoted(lines[end]) { end += 1 } }
            guard end > i else {
                words.append(lines[i])
                i += 1
                continue
            }
            let run = Array(lines[i..<end])
            let quote = run.map { String($0.dropFirst($0 == ">" ? 1 : 2)) }.joined(separator: "\n")
            guard i == 0 || lines[i - 1].isEmpty, end == lines.count || lines[end].isEmpty else {
                words += run
                i = end
                continue
            }
            // The empty line before it is the message's, not the words'.
            if i > 0, words.last?.isEmpty == true { words.removeLast() }
            // Between two quotes, a line to write on.
            if words.isEmpty, !quotes.isEmpty { words = [""] }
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
    /// On an empty line it takes that line; at the start of one it goes over it, further in under
    /// it, and from anywhere in a fence of code under the fence. The empty lines right above it go,
    /// as they would when it's sent; two quotes keep one between them. Quoted twice with nothing
    /// between, it's the quote already there.
    mutating func insert(_ body: String, at caret: Int) -> Int {
        let quote = body.trimmingCharacters(in: .whitespacesAndNewlines)
        var units = Array(text.utf16)
        let caret = min(max(0, caret), units.count)
        guard !quote.isEmpty else { return caret }
        var start = (units[..<caret].lastIndex(of: Self.newline) ?? -1) + 1
        var end = units[caret...].firstIndex(of: Self.newline) ?? units.count
        let fence = Self.endOfFence(around: caret, in: units)
        if let fence { (start, end) = (fence, fence) }
        let takes = fence == nil && Self.isBlank(units[start..<end])
        let over = fence == nil && !takes && caret == start
        let place = takes || over ? start : end
        let before = units[..<place].count { $0 == Self.markUnit }
        if before > 0, quotes[before - 1] == quote, let mark = units[..<place].lastIndex(of: Self.markUnit), Self.isBlank(units[(mark + 1)..<place]) {
            return under(mark, in: &units)
        }
        if before < quotes.count, quotes[before] == quote, let mark = units[place...].firstIndex(of: Self.markUnit), Self.isBlank(units[place..<mark]) {
            return under(mark, in: &units)
        }
        let mark: Int
        if takes || over {
            // Where the line starts that the first of the empty ones above is on.
            var top = start
            while top > 0 {
                let line = (units[..<(top - 1)].lastIndex(of: Self.newline) ?? -1) + 1
                guard Self.isBlank(units[line..<(top - 1)]) else { break }
                top = line
            }
            let follows = top >= 2 && units[top - 2] == Self.markUnit
            units.replaceSubrange(top..<(takes ? end : start), with: (follows ? [Self.newline] : []) + [Self.markUnit] + (over ? [Self.newline] : []))
            mark = follows ? top + 1 : top
        } else {
            // Only a fence nothing closes can end in empty lines.
            var last = end
            while let line = units[..<last].lastIndex(of: Self.newline), Self.isBlank(units[(line + 1)..<last]) { last = line }
            let follows = last > 0 && units[last - 1] == Self.markUnit
            units.replaceSubrange(last..<end, with: (follows ? [Self.newline] : []) + [Self.newline, Self.markUnit])
            mark = last + (follows ? 2 : 1)
        }
        quotes.insert(quote, at: before)
        return under(mark, in: &units)
    }

    /// Where the fence of code the caret is in ends, or the words it's in when nothing closes it;
    /// nil: it's in none. The very start of its first line is before it.
    private static func endOfFence(around caret: Int, in units: [UInt16]) -> Int? {
        let from = units[..<caret].lastIndex(of: markUnit).map { $0 + 1 } ?? 0
        // The next quote's own line isn't these words'.
        let to = units[caret...].firstIndex(of: markUnit).map { max(caret, $0 - 1) } ?? units.count
        var lines: [(range: Range<Int>, text: String)] = []
        var at = from
        while at <= to {
            let end = units[at..<to].firstIndex(of: newline) ?? to
            lines.append((at..<end, String(decoding: units[at..<end], as: UTF16.self)))
            at = end + 1
        }
        for fence in fences(in: lines.map(\.text)[...], open: true) {
            let first = lines[fence.lowerBound].range.lowerBound, last = lines[fence.upperBound].range.upperBound
            if caret > first, caret <= last { return last }
        }
        return nil
    }

    /// The empty line under a mark, made if there's none (one of only spaces is emptied); `units`
    /// become the text.
    private mutating func under(_ mark: Int, in units: inout [UInt16]) -> Int {
        let next = mark + 2
        var isThere = false
        if mark + 1 < units.count, units[mark + 1] == Self.newline {
            let end = units[next...].firstIndex(of: Self.newline) ?? units.count
            isThere = Self.isBlank(units[next..<end])
            if isThere { units.removeSubrange(next..<end) }
        }
        if !isThere { units.insert(Self.newline, at: mark + 1) }
        text = String(decoding: units, as: UTF16.self)
        return next
    }

    /// Takes a quote out with its line, and says where the caret goes: where the words over it end.
    /// Words on both sides of it are then a line break apart.
    mutating func remove(_ index: Int) -> Int? {
        let units = Array(text.utf16)
        guard let mark = Self.offset(of: index, in: units) else { return nil }
        var before = Array(units[..<mark]), after = Array(units[(mark + 1)...])
        if before.last == Self.newline { before.removeLast() }
        if after.first == Self.newline { after.removeFirst() }
        // Nothing written on a side: another quote is there, or the message's start or end.
        let noneOver = before.isEmpty || before.suffix(2) == [Self.markUnit, Self.newline]
        let noneUnder = after.isEmpty || after.prefix(2) == [Self.newline, Self.markUnit]
        if before.isEmpty, noneUnder, !after.isEmpty { after.removeFirst() }
        text = String(decoding: before + (noneOver || noneUnder ? [] : [Self.newline]) + after, as: UTF16.self)
        quotes.remove(at: index)
        return before.count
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

    /// Fences of code, first line to last; `open`: also one that nothing closes, to the end.
    private static func fences(in lines: ArraySlice<String>, open: Bool = false) -> [ClosedRange<Int>] {
        var out: [ClosedRange<Int>] = []
        var begun: (line: Int, mark: Character, length: Int)?
        for (i, line) in zip(lines.indices, lines) {
            let line = line.trimmingCharacters(in: .whitespaces)
            guard let mark = line.first, mark == "`" || mark == "~" else { continue }
            let length = line.prefix { $0 == mark }.count
            if let from = begun {
                if mark == from.mark, length >= from.length, length == line.count {
                    out.append(from.line...i)
                    begun = nil
                }
            } else if length >= 3 {
                begun = (i, mark, length)
            }
        }
        if open, let begun { out.append(begun.line...(lines.endIndex - 1)) }
        return out
    }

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
