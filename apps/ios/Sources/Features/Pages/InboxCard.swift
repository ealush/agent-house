import SwiftUI

extension EnvironmentValues {
    /// The Inbox's groups stand on cards: where it has the ground to itself (a phone, a narrow
    /// window). Beside a sidebar the page is the surface already, and its rows lie flat on it.
    @Entry var inboxCards = false
}

extension SceneModel {
    /// Its lists' groups, and the parts of a pull request, stand on cards.
    var standsOnCards: Bool { narrow && !MacCheck.on }
}

extension InboxView {
    /// From the page's edge to a card, and from the card's to what's on it.
    static let cardSide: CGFloat = 16
    static let cardWords: CGFloat = 16
    /// From one card to the next of the same group.
    static let cardStep: CGFloat = 8
    /// A Chief's row, whose workers' line follows close under its words.
    static let chiefRow: CGFloat = 56
    static let teamRow: CGFloat = 44
    static let workerRow: CGFloat = 60
    static let workerMark: CGFloat = 16
}

extension View {
    /// A row of the Inbox in its place: on its group's card, or flat on a wide page. It brings its own
    /// height; `air` is for one that doesn't.
    func inboxRow(_ place: CardPlace, on: Bool = true, air: CGFloat = 0) -> some View { modifier(InboxRowPlace(place: place, on: on, air: air)) }
}

private struct InboxRowPlace: ViewModifier {
    let place: CardPlace
    let on: Bool
    let air: CGFloat
    @Environment(\.inboxCards) private var cards
    @Environment(\.theme) private var theme

    func body(content: Content) -> some View {
        #if targetEnvironment(macCatalyst)
        content.ahRow(on)
        #else
        if !on {
            content
        } else if cards {
            content
                .listRowInsets(EdgeInsets(top: air, leading: InboxView.cardWords, bottom: air, trailing: InboxView.cardWords))
                .listRowSeparator(.hidden)
                .listRowBackground(CardGround(place: place))
                .environment(\.theme, theme.inRow)
        } else {
            content
                .ahRow(air: air)
                .listRowSeparator(place.line == .none ? .hidden : .automatic, edges: .top)
                .listRowSeparator(place.joins ? .hidden : .automatic, edges: .bottom)
        }
        #endif
    }
}

#if !targetEnvironment(macCatalyst)
/// What a row brings to its card: the hairline over it, and where on the card it stands. The card's
/// ground is one, behind them all (`CardGrounds`).
private struct CardGround: View {
    let place: CardPlace
    @Environment(\.theme) private var theme
    @Environment(\.displayScale) private var scale
    @Environment(\.colorSchemeContrast) private var contrast
    @ScaledMetric(relativeTo: .body) private var text: CGFloat = 1

    private var indent: CGFloat {
        guard place.line != .edge else { return InboxView.cardWords }
        let words = InboxView.cardWords + AgentMark.side(InboxView.rowMark, scale: text) + InboxView.markGap
        return place.line == .worker ? words + AgentMark.side(InboxView.workerMark, scale: text) + InboxView.markGap : words
    }

    var body: some View {
        let clear = contrast == .increased
        CardMark(place: place, fill: theme.cards(\.card), edge: theme.cards(clear ? \.edge : \.rim), page: theme.cards(\.ground))
            .overlay(alignment: .top) {
                if place.line != .none {
                    Rectangle().fill(theme.cards(clear ? \.edge : \.line))
                        .frame(height: 1 / scale)
                        .padding(.leading, indent)
                }
            }
    }
}
#endif

/// What stands for a request no agent makes, as wide as an agent's mark at any text size.
struct NeedsYouSymbol: View {
    let name: String
    @Environment(\.theme) private var theme
    @ScaledMetric(relativeTo: .body) private var text: CGFloat = 1

    var body: some View {
        let side = AgentMark.side(InboxView.rowMark, scale: text)
        Image(systemName: name).font(.system(size: side * 0.85)).foregroundStyle(theme.accent)
            .frame(width: side, height: side).accessibilityHidden(true)
    }
}

/// Moved in to where the names of the rows above it start, at any text size.
struct UnderNames: ViewModifier {
    var on = true
    /// A sidebar has less room to give.
    var narrow = false
    @ScaledMetric(relativeTo: .body) private var text: CGFloat = 1

    func body(content: Content) -> some View {
        content.padding(.leading, !on ? 0 : narrow ? 16 : AgentMark.side(InboxView.rowMark, scale: text) + InboxView.markGap)
    }
}

/// A group's name over its rows. Over a card: the page's own ink, near its card and far from the one
/// before. Flat, as Review's and Search's.
struct InboxHeading: View {
    let title: String
    var count: Int? = nil
    @Environment(\.inboxCards) private var cards

    var body: some View {
        if cards {
            CardHeading(title: title, count: count)
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isHeader)
                .cardHeading()
        } else {
            AhSectionHeader(title: title, count: count).inboxHeading()
        }
    }
}

/// The room over a card that has no heading, as its section's first row.
struct InboxLead: View {
    var height: CGFloat = 16
    @Environment(\.inboxCards) private var cards

    var body: some View {
        if cards {
            Color.clear.frame(height: height)
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
                .accessibilityHidden(true)
        }
    }
}

/// The words of a card's heading; `open`, for a group that folds, draws its chevron.
struct CardHeading: View {
    let title: String
    var count: Int? = nil
    var open: Bool? = nil
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(title).font(.ah(.subheadline).weight(.semibold)).foregroundStyle(theme.text)
            if let count {
                Text("\(count)").font(.ah(.subheadline).monospacedDigit()).foregroundStyle(theme.said)
                    .contentTransition(.numericText(value: Double(count)))
            }
            if let open {
                Image(systemName: "chevron.right").font(.ah(.caption).weight(.semibold)).foregroundStyle(theme.said)
                    .rotationEffect(.degrees(open ? 90 : 0))
            }
            Spacer(minLength: 0)
        }
        .fixedSize(horizontal: false, vertical: true)
        .textCase(nil)
    }
}

extension View {
    /// A section whose rows stand on cards, where there are cards. The list itself knows how wide they are, so
    /// what it puts beside a swiped row is on the card, as far from its edge as in the system's own lists.
    @ViewBuilder func cardSection() -> some View {
        #if targetEnvironment(macCatalyst)
        self
        #else
        modifier(CardSection())
        #endif
    }

    /// A card's heading in its list: 24 from the card before, 8 to its own.
    func cardHeading() -> some View {
        padding(.top, 24).padding(.bottom, 8)
            .contentShape(Rectangle())
            .listRowInsets(EdgeInsets(top: 0, leading: InboxView.cardWords, bottom: 0, trailing: InboxView.cardWords))
    }
}

#if !targetEnvironment(macCatalyst)
private struct CardSection: ViewModifier {
    @Environment(\.inboxCards) private var cards

    func body(content: Content) -> some View { content.listSectionMargins(.horizontal, cards ? InboxView.cardSide : nil) }
}
#endif

/// The Inbox's list while its groups are cards: every row and heading brings its own room, the page is
/// the cards' ground, and rows fade out under the tab bar instead of running on behind it.
struct InboxCards: ViewModifier {
    let on: Bool
    @Environment(\.theme) private var theme

    func body(content: Content) -> some View {
        #if targetEnvironment(macCatalyst)
        content
        #else
        content
            .environment(\.inboxCards, on)
            .environment(\.defaultMinListRowHeight, on ? 1 : 44)
            .environment(\.defaultMinListHeaderHeight, on ? 1 : nil)
            .scrollEdgeEffectStyle(on ? .soft : nil, for: .bottom)
            // The list's own ground would lie over the cards'.
            .scrollContentBackground(.hidden)
            .background { if on { theme.cards(\.ground).ignoresSafeArea() } }
        #endif
    }
}
