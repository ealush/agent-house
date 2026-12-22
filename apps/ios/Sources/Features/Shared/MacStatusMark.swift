#if targetEnvironment(macCatalyst)
import SwiftUI

/// A session's one mark on the Mac, the same in the window's bar and the sidebar: a cyan ring and
/// how long while it works, a green dot once it finished unseen, pink when it can't go on without
/// you. Idle draws nothing: quiet when nothing is wrong.
struct MacStatusMark: View {
    let row: SessionRow
    /// Beside a title there's room to say it; at a row's end, only what asks for you is in words.
    var words = false
    @Environment(\.theme) private var theme

    var body: some View {
        switch row.word {
        case .needsYou:
            Text("Needs you")
                .font(.ah(.caption).weight(.semibold))
                .foregroundStyle(theme.badge(.request).ink)
                .padding(.horizontal, MacSpace.s).padding(.vertical, 1)
                .background(theme.badge(.request).base, in: Capsule())
                .fixedSize()
        case .working:
            HStack(spacing: 5) {
                Circle().strokeBorder(theme.run, lineWidth: 2)
                    .overlay { PulseRing(color: theme.run) }
                    .frame(width: 8, height: 8)
                    .accessibilityHidden(true)
                if let since = row.dto.workingSince { WorkingTime(since: since) } else if words { word("Working", theme.run) }
            }
            .fixedSize()
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Working")
        case .limited:
            word(row.dto.limit.map { words ? "Limited: \($0)" : "Limited" } ?? "Limited", theme.danger)
        case .done, .newOutput:
            HStack(spacing: 5) {
                Circle().fill(theme.done).frame(width: 8, height: 8)
                if words { word(row.word == .done ? "Done" : "New output", theme.done) }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(row.word == .done ? "Done, not seen yet" : "New output")
        case .idle:
            EmptyView()
        }
    }

    private func word(_ text: String, _ color: Color) -> some View {
        Text(text).font(.ah(.caption).weight(.medium)).foregroundStyle(color).lineLimit(1)
    }
}
#endif
