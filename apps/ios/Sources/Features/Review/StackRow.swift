import SwiftUI

/// A stack in Review's list: its name, what's next in it, then its layers as one rail beside what
/// their checks and findings say. The whole row opens it; its other actions are its swipes and menu.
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
                    Text(line).font(.ah(.footnote)).foregroundStyle(theme.muted)
                        .lineLimit(typeSize.isAccessibilitySize ? 4 : 2)
                        .multilineTextAlignment(.leading)
                        .contentTransition(.numericText())
                    if stack.state == "open" { facts }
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

    /// Where it is and what's next: "orbit-api → main · 3 to review · next up #101".
    private var line: String {
        let place = "\(stack.repo.split(separator: "/").last.map(String.init) ?? stack.repo) → \(stack.trunk)"
        return [place, removing ? "removing…" : stack.statusLine].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    private var count: some View {
        Text("\(stack.needsYou) need\(stack.needsYou == 1 ? "s" : "") you")
            .font(.ah(.caption).weight(.semibold)).foregroundStyle(theme.badge(.request).ink)
            .padding(.horizontal, 8).padding(.vertical, 2)
            .background(theme.badge(.request).base, in: Capsule())
            .fixedSize()
    }

    private var facts: some View {
        // Beside each other, or the numbers under the rail at the largest text sizes.
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) { SpineBar(spine: stack.spine).frame(width: 120); numbers }
            VStack(alignment: .leading, spacing: 6) { SpineBar(spine: stack.spine).frame(maxWidth: 240); numbers }
        }
    }

    /// The one thing about it that holds it up, then its size.
    private var numbers: some View {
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
            if (stack.additions ?? 0) + (stack.deletions ?? 0) > 0 {
                HStack(spacing: 4) {
                    Text("+\(stack.additions ?? 0)").foregroundStyle(theme.done)
                    Text("−\(stack.deletions ?? 0)").foregroundStyle(theme.danger)
                }
                .monospacedDigit()
            }
        }
        .font(.ah(.caption))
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
