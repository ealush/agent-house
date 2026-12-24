import SwiftUI

/// A stack in Review's list: its name, then what holds it up and where to go on. How far it has come
/// is on its page. The whole row opens it; its other actions are its swipes and menu.
struct StackRow: View {
    let stack: StackSummary
    let removing: Bool
    /// The stack is being read for its merge.
    let fetching: Bool
    /// Every open layer is reviewed and the next one can land; nil until then.
    let merge: (() -> Void)?
    let open: () -> Void
    @Environment(\.theme) private var theme
    @Environment(\.dynamicTypeSize) private var typeSize

    private var needsYou: Bool { stack.state == "open" && stack.needsYou > 0 }

    var body: some View {
        HStack(spacing: 12) {
            Button(action: open) {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(stack.title)
                            .font(Font.ah(.body).weight(needsYou ? .semibold : .regular))
                            .foregroundStyle(theme.text)
                            .lineLimit(typeSize.isAccessibilitySize ? 3 : 2)
                            .multilineTextAlignment(.leading)
                        Spacer(minLength: 4)
                        if needsYou, merge == nil { count }
                    }
                    // Beside each other, or the words under what holds it up at the largest sizes.
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 8) { if heldUp { holdup }; words.lineLimit(1) }
                        VStack(alignment: .leading, spacing: 4) {
                            if heldUp { holdup }
                            words.lineLimit(typeSize.isAccessibilitySize ? 4 : 2).multilineTextAlignment(.leading)
                        }
                    }
                    .font(.ah(.footnote))
                }
                .padding(.vertical, 12)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("stack:\(stack.id)")
            if let merge {
                Button(action: merge) {
                    // Its own width while the stack is read, so the row doesn't move.
                    Text("Merge").opacity(fetching ? 0 : 1)
                        .overlay { if fetching { ProgressView().controlSize(.mini) } }
                }
                .buttonStyle(.bordered).buttonBorderShape(.capsule).tint(theme.done)
                .font(.ah(.callout).weight(.semibold))
                .accessibilityLabel("Merge into \(stack.trunk)")
                .accessibilityIdentifier("stack-merge-ready:\(stack.id)")
            }
        }
        .frame(minHeight: InboxView.waitingRow)
        .opacity(removing ? 0.5 : 1)
        .ahHover()
    }

    /// Where to go on, and which project it is: "next up #101 · orbit-api".
    private var words: some View {
        let project = stack.repo.split(separator: "/").last.map(String.init) ?? stack.repo
        return Text([removing ? "removing…" : stack.nextLine, project].filter { !$0.isEmpty }.joined(separator: " · "))
            .foregroundStyle(theme.muted)
            .contentTransition(.numericText())
    }

    private var count: some View {
        Text("\(stack.needsYou) need\(stack.needsYou == 1 ? "s" : "") you")
            .font(.ah(.caption).weight(.semibold)).foregroundStyle(theme.badge(.request).ink)
            .padding(.horizontal, 8).padding(.vertical, 2)
            .background(theme.badge(.request).base, in: Capsule())
            .fixedSize()
    }

    private var heldUp: Bool {
        guard stack.state == "open" else { return false }
        let checks = stack.checks?.outcome
        return checks == .failing || checks == .pending || (stack.blockingFindings ?? 0) > 0 || (stack.openFindings ?? 0) > 0
    }

    /// What holds it up: checks, then findings.
    private var holdup: some View {
        HStack(spacing: 8) {
            if let checks = stack.checks {
                switch checks.outcome {
                case .failing: fact("\(checks.fail) failing", "xmark.circle.fill", theme.danger)
                case .pending: fact("\(checks.pending) running", "clock", theme.muted)
                // All is well: nothing to say.
                case .passing, .none: EmptyView()
                }
            }
            if let blocking = stack.blockingFindings, blocking > 0 {
                fact("\(blocking) blocking", "exclamationmark.triangle.fill", theme.danger)
            } else if let open = stack.openFindings, open > 0 {
                fact("\(open) open", "bubble.left", theme.muted)
            }
        }
        .lineLimit(1)
        .fixedSize()
    }

    private func fact(_ words: String, _ symbol: String, _ color: Color) -> some View {
        HStack(spacing: 4) {
            Image(systemName: symbol).accessibilityHidden(true)
            Text(words)
        }
        .foregroundStyle(color)
    }
}
