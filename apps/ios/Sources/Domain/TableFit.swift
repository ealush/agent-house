import Foundation

/// How wide a table must be to stay a table. A column wants its longest cell's width, up to where
/// a sentence still reads well when it wraps; with less room than all of them together, the table
/// is drawn as stacked rows instead (`FittedTable`).
enum TableFit {
    /// A wrapped sentence keeps at least this: about four words a line.
    static let readable: Double = 170
    /// A character's width in the table's text, near enough to choose a layout by.
    static let character: Double = 7.6

    /// How many characters' width a text takes: a Chinese, Japanese or Korean one, or an emoji, is two wide.
    static func length(_ text: String) -> Int {
        text.reduce(0) { sum, character in
            guard let first = character.unicodeScalars.first else { return sum }
            let wide = switch first.value {
            // Hangul's letters, then the ideographs with their kana and marks, Hangul's syllables, and the full-width forms.
            case 0x1100...0x115F, 0x2E80...0xA4CF, 0xA960...0xA97F, 0xAC00...0xD7A3, 0xF900...0xFAFF, 0xFE30...0xFE6F, 0xFF01...0xFF60, 0xFFE0...0xFFE6, 0x20000...0x3FFFD: true
            default: first.properties.isEmojiPresentation || character.unicodeScalars.contains("\u{FE0F}")
            }
            return sum + (wide ? 2 : 1)
        }
    }

    /// What a stacked row shows, each cell with the name that stands before it: every one but the row's
    /// heading has its column's, if that has one. An empty cell isn't there, nor a name with nothing after it.
    static func stacked(_ cells: [String], names: [String]) -> [(column: Int, name: String?)] {
        cells.indices.compactMap { c in
            guard !blank(cells[c]) else { return nil }
            return (c, c > 0 && names.indices.contains(c) && !blank(names[c]) ? names[c] : nil)
        }
    }

    /// The row as VoiceOver reads it: each cell once, after its column's name.
    static func spoken(_ cells: [String], names: [String]) -> String {
        stacked(cells, names: names).map { cell in cell.name.map { "\($0): \(cells[cell.column])" } ?? cells[cell.column] }.joined(separator: ", ")
    }

    private static func blank(_ text: String) -> Bool { text.allSatisfy(\.isWhitespace) }

    /// A column of numbers (signs, a currency before and a unit after: "412 ms", "+24", "12%",
    /// "$3.20") lines up on the right. "p95" and "v2" are names.
    static func isNumbers(_ cells: [String]) -> Bool {
        let cells = cells.map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        return !cells.isEmpty && cells.allSatisfy { cell in
            let units = CharacterSet(charactersIn: "€£%× ").union(.letters)
            var core = Substring(cell).drop { "+-−$€£~ ".contains($0) }
            while let last = core.unicodeScalars.last, units.contains(last) { core = core.dropLast() }
            return core.contains(where: \.isNumber) && Double(core.replacingOccurrences(of: ",", with: "")) != nil
        }
    }

    /// `columns`: each column's cells by their `length`, its header's included.
    static func width(columns: [[Int]], spacing: Double) -> Double {
        columns.map { min(readable, Double($0.max() ?? 0) * character) }.reduce(0, +) + spacing * Double(max(0, columns.count - 1))
    }
}
