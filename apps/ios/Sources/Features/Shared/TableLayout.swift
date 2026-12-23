import SwiftUI

/// A table's cells in columns (`TableColumns`) as wide as its place, with a line under the
/// header (or over every row). A `Grid` gives a wide column no more than its share, or everything.
struct TableLayout: Layout {
    struct Place: Equatable { var row: Int, column: Int }
    /// Which cell a subview is.
    enum Cell: LayoutValueKey { static let defaultValue: Place? = nil }
    /// The line under this row.
    enum Rule: LayoutValueKey { static let defaultValue = 0 }
    struct Plan { var room: CGFloat = -1; var widths: [CGFloat] = [], heights: [CGFloat] = [] }

    let room: CGFloat
    let alignments: [HorizontalAlignment]
    var gap: CGFloat = 14
    /// Between rows, and either side of a line.
    var lead: CGFloat = 6
    var ruled = false

    func makeCache(subviews: Subviews) -> Plan { Plan() }
    func updateCache(_ cache: inout Plan, subviews: Subviews) { cache = Plan() }

    private func plan(_ subviews: Subviews, _ cache: inout Plan) -> Plan {
        if cache.room == room { return cache }
        var natural: [CGFloat] = [], heights: [CGFloat] = []
        for view in subviews {
            guard let at = view[Cell.self] else { continue }
            while natural.count <= at.column { natural.append(0) }
            natural[at.column] = max(natural[at.column], ceil(view.sizeThatFits(.unspecified).width))
        }
        let widths = TableColumns.widths(natural, in: room, spacing: gap, least: 140)
        for view in subviews {
            guard let at = view[Cell.self] else { continue }
            while heights.count <= at.row { heights.append(0) }
            heights[at.row] = max(heights[at.row], view.sizeThatFits(ProposedViewSize(width: widths[at.column], height: nil)).height)
        }
        cache = Plan(room: room, widths: widths, heights: heights)
        return cache
    }

    private func space(after row: Int) -> CGFloat { row == 0 || ruled ? 2 * lead : lead }

    /// Where the last column ends: a line under a row goes that far.
    private func columns(_ plan: Plan) -> CGFloat { plan.widths.reduce(0, +) + gap * CGFloat(max(0, plan.widths.count - 1)) }

    private func width(_ plan: Plan) -> CGFloat { max(room, columns(plan)) }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Plan) -> CGSize {
        let plan = plan(subviews, &cache)
        let rows = plan.heights.count
        return CGSize(width: width(plan), height: plan.heights.reduce(0, +) + (0..<max(0, rows - 1)).reduce(0) { $0 + space(after: $1) })
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Plan) {
        let plan = plan(subviews, &cache)
        var left: [CGFloat] = [], top: [CGFloat] = []
        var x = bounds.minX, y = bounds.minY
        for width in plan.widths { left.append(x); x += width + gap }
        for (row, height) in plan.heights.enumerated() { top.append(y); y += height + space(after: row) }
        for view in subviews {
            guard let at = view[Cell.self] else {
                let row = view[Rule.self]
                guard top.indices.contains(row) else { continue }
                view.place(at: CGPoint(x: bounds.minX, y: top[row] + plan.heights[row] + lead), anchor: .leading, proposal: ProposedViewSize(width: columns(plan), height: nil))
                continue
            }
            let width = plan.widths[at.column]
            let across = alignments.indices.contains(at.column) ? alignments[at.column] : .leading
            let edge: CGFloat = across == .center ? 0.5 : across == .trailing ? 1 : 0
            view.place(at: CGPoint(x: left[at.column] + width * edge, y: top[at.row]), anchor: UnitPoint(x: edge, y: 0), proposal: ProposedViewSize(width: width, height: nil))
        }
    }
}
