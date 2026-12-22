import CoreGraphics

/// How wide a table's columns are (`TableBlock`): what each asks for while they all fit; past that,
/// the short ones keep their width and the long ones share what's left, so a table of findings gives
/// its room to the findings and not to "high".
enum TableColumns {
    /// `natural`: each column's widest cell on one line. `least`: what a long column never goes
    /// under; when even that doesn't fit, the table is wider than its place, and scrolls.
    static func widths(_ natural: [CGFloat], in room: CGFloat, spacing: CGFloat, least: CGFloat) -> [CGFloat] {
        guard !natural.isEmpty else { return [] }
        var left = room - spacing * CGFloat(natural.count - 1)
        guard natural.reduce(0, +) > left else { return natural }
        var widths = natural
        var long = Array(natural.indices)
        while true {
            let share = left / CGFloat(long.count)
            let short = long.filter { natural[$0] <= share }
            // Not all of them are short: together they'd have fit.
            guard !short.isEmpty, short.count < long.count else { break }
            left -= short.reduce(0) { $0 + natural[$1] }
            long.removeAll { natural[$0] <= share }
        }
        // By how much each has to say, softened: twice the words isn't twice the column.
        let weight = long.map { natural[$0].squareRoot() }
        let total = weight.reduce(0, +)
        for (i, column) in long.enumerated() {
            widths[column] = min(natural[column], max(least, left * weight[i] / total))
        }
        return widths
    }
}
