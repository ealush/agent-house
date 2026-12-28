#if targetEnvironment(macCatalyst)
import SwiftUI

/// A session's one mark (`StatusMark`) in the window's bar and the sidebar. Beside the bar's title
/// there's room to say it in words; at a row's end, only what asks for you is.
struct MacStatusMark: View {
    let row: SessionRow
    var words = false
    /// No room for "Needs you" beside the title: a pink circle with a question mark says it.
    var tight = false
    /// The heading over its row says it.
    var evident = false
    /// In a list of sessions (`StatusMark.list`).
    var list = false
    @Environment(\.theme) private var theme

    var body: some View {
        if words, row.word == .limited, let limit = row.dto.limit {
            word("Limited: \(limit)", theme.danger)
        } else if tight, row.word == .needsYou {
            Image(systemName: "questionmark").font(.system(size: 10, weight: .bold)).foregroundStyle(.white)
                .frame(width: 16, height: 16).background(theme.accentStrong, in: Circle())
                .help("Needs you").accessibilityLabel("Needs you")
        } else {
            HStack(spacing: 5) {
                StatusMark(word: row.word, since: row.word == .working ? row.dto.workingSince : nil, evident: evident, list: list ? theme.asksWords : nil)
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
