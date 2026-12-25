import SwiftUI

/// A table where there's room for its columns; else every row a block: its first two cells on one
/// line, the others under them at full width, each but the row's heading after its column's name. Chosen by
/// width in one pass, nothing drawn twice.
struct FittedTable<Table: View, Cell: View>: View {
    let columns: Int
    let rows: Int
    /// The narrowest it's still a table at (`TableFit.width`).
    let least: CGFloat
    /// Kept free at the stacked rows' sides, the lines between them too. The table keeps its own.
    var inset: CGFloat = 0
    @ViewBuilder let table: Table
    /// A stacked cell; row nil is its column's name.
    @ViewBuilder let cell: (_ row: Int?, _ column: Int) -> Cell
    /// A cell in words, or its column's name (row nil).
    let said: (_ row: Int?, _ column: Int) -> String
    @Environment(\.theme) private var theme

    var body: some View {
        ViewThatFits(in: .horizontal) {
            table.frame(minWidth: least, idealWidth: least, maxWidth: .infinity, alignment: .leading)
            stack
        }
    }

    private var stack: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(0..<rows, id: \.self) { r in
                if r > 0 { Rectangle().fill(theme.line).frame(height: 0.5) }
                let cells = (0..<columns).map { said(r, $0) }, names = (0..<columns).map { said(nil, $0) }
                let shown = TableFit.stacked(cells, names: names)
                VStack(alignment: .leading, spacing: 4) {
                    // On one line where they fit whole; else one under the other.
                    ViewThatFits(in: .horizontal) {
                        HStack(alignment: .firstTextBaseline, spacing: 8) { head(r, shown) }
                        VStack(alignment: .leading, spacing: 4) { head(r, shown) }
                    }
                    ForEach(shown.filter { $0.column > 1 }, id: \.column) { value(r, $0.column, $0.name != nil) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, 10)
                .accessibilityElement(children: .combine)
                .accessibilityLabel(TableFit.spoken(cells, names: names))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, inset)
    }

    private func head(_ r: Int, _ shown: [(column: Int, name: String?)]) -> some View {
        ForEach(shown.filter { $0.column < 2 }, id: \.column) { cell in
            value(r, cell.column, cell.name != nil).fontWeight(cell.column == 0 ? .semibold : nil)
        }
    }

    /// A cell after its column's name: on one line where both fit whole, else under it.
    @ViewBuilder private func value(_ r: Int, _ c: Int, _ named: Bool) -> some View {
        if named {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    whole(nil, c)
                    whole(r, c)
                }
                VStack(alignment: .leading, spacing: 0) {
                    whole(nil, c)
                    whole(r, c)
                }
            }
        } else {
            whole(r, c)
        }
    }

    /// As tall as its words: laid out among the others, a cell of several lines could end up a hair short, and
    /// lost its last line to an ellipsis (iOS, large text).
    private func whole(_ r: Int?, _ c: Int) -> some View { cell(r, c).fixedSize(horizontal: false, vertical: true) }
}
