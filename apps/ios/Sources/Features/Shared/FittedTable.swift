import SwiftUI

/// A table where there's room for its columns; else every row a block: its first two cells on one
/// line, the others under them at full width. A column's name stands only before a bare number. Chosen by width in one pass, nothing drawn twice.
struct FittedTable<Table: View, Cell: View>: View {
    let columns: Int
    let rows: Int
    /// The narrowest it's still a table at (`TableFit.width`).
    let least: CGFloat
    /// Whether its columns have names.
    var named = true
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
                VStack(alignment: .leading, spacing: 4) {
                    // On one line where they fit whole; else one under the other.
                    ViewThatFits(in: .horizontal) {
                        HStack(alignment: .firstTextBaseline, spacing: 8) { head(r) }
                        VStack(alignment: .leading, spacing: 4) { head(r) }
                    }
                    ForEach(2..<max(2, columns), id: \.self) { c in value(r, c) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, 10)
                .accessibilityElement(children: .combine)
                .accessibilityLabel(label(r))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, inset)
    }

    @ViewBuilder private func head(_ r: Int) -> some View {
        whole(r, 0).fontWeight(.semibold)
        if columns > 1 { value(r, 1) }
    }

    /// A cell, after its column's name when it's a number that says nothing alone.
    @ViewBuilder private func value(_ r: Int, _ c: Int) -> some View {
        let text = said(r, c)
        if !text.isEmpty {
            if named, TableFit.isBareNumber(text) {
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    whole(nil, c)
                    whole(r, c)
                }
            } else {
                whole(r, c)
            }
        }
    }

    /// As tall as its words: laid out among the others, a cell of several lines could end up a hair short, and
    /// lost its last line to an ellipsis (iOS, large text).
    private func whole(_ r: Int?, _ c: Int) -> some View { cell(r, c).fixedSize(horizontal: false, vertical: true) }

    /// The row as VoiceOver reads it, every cell with its column's name.
    private func label(_ r: Int) -> String {
        (0..<columns).compactMap { c in
            let text = said(r, c), name = named ? said(nil, c) : ""
            guard !text.isEmpty else { return nil }
            return c == 0 || name.isEmpty ? text : "\(name): \(text)"
        }.joined(separator: ", ")
    }
}
