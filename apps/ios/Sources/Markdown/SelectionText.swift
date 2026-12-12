import Foundation

/// Words selected across a reply's blocks (`WideSelection`), back as text to copy or quote: its
/// prose as Markdown reads it, its code in a fence, its table cells as a table's rows.
enum SelectionText {
    /// What one block gives of a selection.
    enum Piece: Equatable, Sendable {
        /// Drawn prose (`ProseText`): its list markers and line breaks as they're drawn.
        case prose(String)
        case code(String, language: String?)
        /// A table's cell, whole. `table` tells one table from the next; row 0 is the header.
        case cell(table: Int, row: Int, column: Int, text: String)
    }

    /// The pieces as one text, in the order they're read. One piece alone is its own words: a
    /// stretch of code without its fence, a cell without its table's bars.
    static func joined(_ pieces: [Piece]) -> String {
        if pieces.count == 1 {
            switch pieces[0] {
            case .prose(let text): return Markdown.source(ofSelected: text)
            case .code(let text, _): return text
            case .cell(_, _, _, let text): return text
            }
        }
        var blocks: [String] = []
        var cells: [(table: Int, row: Int, text: String)] = []
        func flushCells() {
            guard !cells.isEmpty else { return }
            blocks.append(table(cells))
            cells = []
        }
        for piece in pieces {
            switch piece {
            case .prose(let text):
                flushCells()
                let source = Markdown.source(ofSelected: text).trimmingCharacters(in: .newlines)
                if !source.trimmingCharacters(in: .whitespaces).isEmpty { blocks.append(source) }
            case .code(let text, let language):
                flushCells()
                let code = text.trimmingCharacters(in: .newlines)
                if !code.isEmpty { blocks.append("```\(language ?? "")\n\(code)\n```") }
            case .cell(let table, let row, _, let text):
                if let last = cells.last, last.table != table { flushCells() }
                cells.append((table, row, text))
            }
        }
        flushCells()
        return blocks.joined(separator: "\n\n")
    }

    /// Cells of one table, row by row, as Markdown's table: the header's rule under it when
    /// more rows follow.
    private static func table(_ cells: [(table: Int, row: Int, text: String)]) -> String {
        var rows: [(row: Int, cells: [String])] = []
        for cell in cells {
            let text = cell.text.replacingOccurrences(of: "|", with: "\\|").replacingOccurrences(of: "\n", with: " ")
            if let last = rows.last, last.row == cell.row {
                rows[rows.count - 1].cells.append(text)
            } else {
                rows.append((cell.row, [text]))
            }
        }
        var lines: [String] = []
        for (i, row) in rows.enumerated() {
            lines.append("| " + row.cells.joined(separator: " | ") + " |")
            if i == 0, row.row == 0, rows.count > 1 {
                lines.append("|" + String(repeating: " --- |", count: row.cells.count))
            }
        }
        return lines.joined(separator: "\n")
    }

    /// The word around a place in a text (UTF-16 offsets, as text views count them): letters,
    /// digits and `_` running on both sides, so a name in code is one word. On a space or a
    /// mark, the character there; at the very end, the one before it.
    static func word(in text: String, at offset: Int) -> NSRange {
        let units = Array(text.utf16)
        guard !units.isEmpty else { return NSRange(location: 0, length: 0) }
        var at = min(max(0, offset), units.count - 1)
        // Past a word's last letter (a press just after it), that word.
        if !isWordUnit(units[at]), at > 0, isWordUnit(units[at - 1]) { at -= 1 }
        guard isWordUnit(units[at]) else {
            // A surrogate pair stays whole.
            let length = UTF16.isLeadSurrogate(units[at]) && at + 1 < units.count ? 2 : 1
            return NSRange(location: at, length: length)
        }
        var start = at, end = at + 1
        while start > 0, isWordUnit(units[start - 1]) { start -= 1 }
        while end < units.count, isWordUnit(units[end]) { end += 1 }
        return NSRange(location: start, length: end - start)
    }

    private static func isWordUnit(_ unit: UInt16) -> Bool {
        if unit == 0x5F { return true }
        // A character outside the BMP (a surrogate pair: an emoji) is a word of its own.
        if UTF16.isLeadSurrogate(unit) || UTF16.isTrailSurrogate(unit) { return false }
        guard let scalar = Unicode.Scalar(unit) else { return false }
        return CharacterSet.alphanumerics.contains(scalar)
    }
}
