import Foundation

/// How wide a table must be to stay a table. A column wants its longest cell's width, up to where
/// a sentence still reads well when it wraps; with less room than all of them together, the table
/// is drawn as stacked rows instead (`FittedTable`).
enum TableFit {
    /// A wrapped sentence keeps at least this: about four words a line.
    static let readable: Double = 170
    /// A character's width in the table's text, near enough to choose a layout by.
    static let character: Double = 7.6

    /// `columns`: each column's cells by their character counts, its header's included.
    static func width(columns: [[Int]], spacing: Double) -> Double {
        columns.map { min(readable, Double($0.max() ?? 0) * character) }.reduce(0, +) + spacing * Double(max(0, columns.count - 1))
    }
}
