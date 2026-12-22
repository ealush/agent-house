import SwiftUI

/// A table where there's room for its columns; else every row stacked: its first cell as its name,
/// the others under it, each beside its column's. Chosen by width in one pass, nothing drawn twice.
struct FittedTable<Table: View, Cell: View>: View {
    let columns: Int
    let rows: Int
    /// The narrowest it's still a table at (`TableFit.width`).
    let least: CGFloat
    /// Whether its columns have names.
    var named = true
    @ViewBuilder let table: Table
    /// A stacked cell; row nil is its column's name.
    @ViewBuilder let cell: (_ row: Int?, _ column: Int) -> Cell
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
                VStack(alignment: .leading, spacing: 4) {
                    cell(r, 0).fontWeight(.semibold)
                    Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 12, verticalSpacing: 4) {
                        ForEach(1..<max(1, columns), id: \.self) { c in
                            GridRow {
                                if named { cell(nil, c) }
                                cell(r, c).frame(maxWidth: .infinity, alignment: .leading)
                            }
                        }
                    }
                }
                .padding(.vertical, 10)
                .accessibilityElement(children: .combine)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
