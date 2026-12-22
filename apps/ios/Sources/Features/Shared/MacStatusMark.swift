#if targetEnvironment(macCatalyst)
import SwiftUI

/// A session's one mark (`StatusMark`) in the window's bar and the sidebar. Beside the bar's title
/// there's room to say it in words; at a row's end, only what asks for you is.
struct MacStatusMark: View {
    let row: SessionRow
    var words = false
    @Environment(\.theme) private var theme

    var body: some View {
        if words, row.word == .limited, let limit = row.dto.limit {
            word("Limited: \(limit)", theme.danger)
        } else {
            HStack(spacing: 5) {
                StatusMark(word: row.word, since: row.word == .working ? row.dto.workingSince : nil)
                if words { said }
            }
        }
    }

    @ViewBuilder private var said: some View {
        switch row.word {
        case .working where row.dto.workingSince == nil: word("Working", theme.run)
        case .done: word("Done", theme.done)
        case .newOutput: word("New output", theme.done)
        default: EmptyView()
        }
    }

    private func word(_ text: String, _ color: Color) -> some View {
        Text(text).font(.ah(.caption).weight(.medium)).foregroundStyle(color).lineLimit(1).accessibilityHidden(row.word != .limited)
    }
}
#endif
