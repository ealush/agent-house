import SwiftUI
import UIKit

/// The filter over the Inbox's sessions, on the title's line beside Sessions and Notes: one round button, whose menu shows
/// only those that work, have finished or are held up, or all of them again. While one is chosen it's filled, as the
/// chosen half of that switch is; not pink, for pink says that something needs you.
struct FilterButton: View, Equatable {
    /// Not `pick`: the page is drawn at each line a session writes, and this only for what it shows.
    nonisolated static func == (lhs: Self, rhs: Self) -> Bool { lhs.counts == rhs.counts && lhs.picked == rhs.picked }

    let counts: [StandingCount]
    let picked: Standing?
    /// Nil: all of them.
    let pick: (Standing?) -> Void
    @Environment(\.theme) private var theme
    @Environment(\.inboxCards) private var cards
    @Environment(\.colorSchemeContrast) private var contrast

    /// To the eye, the switch's own height; round it a finger's room.
    static let size: CGFloat = 32, room: CGFloat = 6

    var body: some View {
        FilterMenuButton(counts: counts, picked: picked, color: UIColor(theme.text), pick: pick)
            .frame(width: Self.size + Self.room * 2, height: Self.size + Self.room * 2)
            // Under the button, not its own: a button that opens a menu gives glass a second ring, round the finger's room.
            .background { ground.frame(width: Self.size, height: Self.size).allowsHitTesting(false) }
            .padding(-Self.room)
    }

    @ViewBuilder private var ground: some View {
        if picked == nil { Color.clear.ahGlass(in: Circle()) } else {
            let tones = theme.filter(flat: !cards, clear: contrast == .increased)
            Circle().fill(tones(\.on)).overlay { Circle().strokeBorder(tones(\.edge), lineWidth: 1) }
        }
    }
}

/// The system's button and its menu. The choices are made as it opens and stand until it closes: SwiftUI's menu was made
/// anew whenever the page was drawn, and lost the press that was on it.
struct FilterMenuButton: UIViewRepresentable {
    let counts: [StandingCount]
    let picked: Standing?
    let color: UIColor
    let pick: (Standing?) -> Void

    func makeUIView(context: Context) -> UIButton {
        var config = UIButton.Configuration.plain()
        config.contentInsets = .zero
        let button = UIButton(configuration: config)
        button.showsMenuAsPrimaryAction = true
        button.preferredMenuElementOrder = .fixed
        button.accessibilityLabel = "Filter sessions"
        button.accessibilityIdentifier = "inbox-filter"
        button.menu = UIMenu(children: [UIDeferredMenuElement.uncached { [weak coordinator = context.coordinator] done in done(coordinator?.parent.choices() ?? []) }])
        return button
    }

    /// Never its menu: that may be open.
    func updateUIView(_ button: UIButton, context: Context) {
        context.coordinator.parent = self
        // The filled one in its own circle, a step larger: the same lines in it.
        let look = UIImage.SymbolConfiguration(pointSize: picked == nil ? 15 : 18, weight: .semibold)
        button.configuration?.image = UIImage(systemName: picked == nil ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill", withConfiguration: look)
        button.configuration?.baseForegroundColor = color
        button.accessibilityValue = picked?.title ?? "All"
    }

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    /// As they are now. One that nobody does any more by the press leads to "Nothing working".
    func choices() -> [UIMenuElement] {
        func choice(_ title: String, _ standing: Standing?, none: Bool = false) -> UIAction {
            UIAction(title: title, attributes: none && picked != standing ? .disabled : [], state: picked == standing ? .on : .off) { _ in pick(standing) }
        }
        return [choice("All", nil)] + counts.map { choice("\($0.standing.title) \($0.count)", $0.standing, none: $0.count == 0) }
    }

    @MainActor final class Coordinator {
        var parent: FilterMenuButton
        init(parent: FilterMenuButton) { self.parent = parent }
    }
}

/// "Working 1", and at its end the way back to all of them, over a list that's filtered: what isn't there isn't lost.
struct FilterHeading: View {
    /// On the sidebar's own edges, under its heading.
    var sidebar = false
    let standing: Standing
    /// The rows under it.
    let shown: [SessionRow]
    let showAll: () -> Void
    @Environment(\.theme) private var theme
    @Environment(\.inboxCards) private var cards
    @Environment(\.rowMoves) private var moves

    var body: some View {
        #if targetEnvironment(macCatalyst)
        if sidebar { line } else { line.padding(.leading, MacInboxRow.edge).padding(.trailing, MacSpace.l).padding(.bottom, MacSpace.s) }
        #else
        if sidebar { line } else if cards { line.cardHeading() } else { line.inboxHeading() }
        #endif
    }

    /// Side by side; at the largest text sizes one under the other.
    private var line: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                words.fixedSize()
                Spacer(minLength: 0)
                button
            }
            VStack(alignment: .leading, spacing: 12) {
                words
                button
            }
        }
        .textCase(nil)
    }

    private var size: Font { .ah(MacCheck.on ? .caption : cards ? .subheadline : .footnote) }

    private var words: some View {
        let words = FilteredWords(standing, shown: shown), quiet = MacCheck.on ? theme.muted : theme.said
        return HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(words.title).font(size.weight(.semibold)).foregroundStyle(cards ? theme.text : theme.text2)
            if let now = words.now { Text("\(now)").font(size.monospacedDigit()).foregroundStyle(quiet).contentTransition(.numericText(value: Double(now))) }
            if let changed = words.changed { Text("· \(changed)").font(size.monospacedDigit()).foregroundStyle(quiet) }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(words.spoken)
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier(sidebar ? "sidebar-filtered" : "inbox-filtered")
    }

    private var button: some View {
        Button { press(moves) } label: {
            Text("Show All").font(size.weight(.medium)).foregroundStyle(theme.text2)
                .fixedSize()
                .contentShape(Rectangle().inset(by: MacCheck.on ? -6 : -14))
        }
        .buttonStyle(.plain)
        .accessibilityHint("Shows every session")
        .accessibilityIdentifier(sidebar ? "sidebar-show-all" : "inbox-show-all")
    }

    /// Not by a finger that was going for a row, when something that came in over the list has just moved this under it.
    func press(_ moves: RowMoves?) {
        guard moves.takesTap else { return }
        Haptics.selection()
        showAll()
    }
}

/// "Orbit · Working" in the bar, once a filtered page is scrolled so far that neither the button nor the heading says it. The
/// name gives way, never the filter's word.
struct FilteredTitle: View {
    let name: String
    let filter: Standing
    @Environment(\.theme) private var theme

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 0) {
                Text(name)
                word
            }
            HStack(spacing: 0) {
                Text(name).truncationMode(.tail).frame(idealWidth: 36, maxWidth: .infinity, alignment: .trailing)
                word
            }
            // In the narrowest window of an iPad, whose own buttons stand in the bar too, there's room for nothing else.
            Text(filter.title).minimumScaleFactor(0.7).dynamicTypeSize(...DynamicTypeSize.large)
        }
        .lineLimit(1)
        // A bar short of room gives a title only the least it asks for.
        .frame(minWidth: 46)
        .font(.ah(.subheadline).weight(.semibold)).foregroundStyle(theme.text)
        // A bar grows no higher.
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(name), \(filter.title)")
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("inbox-bar-title")
    }

    private var word: some View { Text(" · \(filter.title)").fixedSize() }
}

/// Whether it's in sight between the bar and the list's end.
struct InSight: ViewModifier {
    let from: CGFloat
    let to: CGFloat
    let changed: (Bool) -> Void

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: Bool.self) { [from, to] in
                let frame = $0.frame(in: .global)
                return frame.maxY > from + 12 && frame.minY < to - 12
            } action: { changed($0) }
            .onDisappear { changed(false) }
    }
}

/// A pinned session's small pin, at the end of its second line. That it's pinned, its row says to VoiceOver.
struct PinMark: View {
    var color: Color?
    @Environment(\.theme) private var theme

    var body: some View {
        Image(systemName: "pin.fill").font(.ah(.caption2)).foregroundStyle(color ?? theme.faint).accessibilityHidden(true)
    }
}

/// When a list may put itself in order: as it's opened, and as it's looked at again. The rows it was left with come
/// first, so what the host says anew is settled once it has.
struct SettlesOnOpening: ViewModifier {
    let page: SteadyPage
    let hub: HubStore
    let project: InboxProject?
    let inBackground: Bool
    @State private var here = false

    private struct Look: Equatable { let project: InboxProject?, looked: Bool }

    /// The place's own: the first few that never fold are the first few seen here.
    private var rows: [SessionRow] { project.map { place in hub.rows.filter { place.holds($0) } } ?? hub.rows }

    func body(content: Content) -> some View {
        content
            .onAppear { here = true }
            .onDisappear {
                here = false
                page.endWriting()
            }
            .onChange(of: project) { page.endWriting() }
            .onChange(of: hub.hidden) { page.close(hub.hidden) }
            .task(id: Look(project: project, looked: here && !inBackground)) {
                guard here, !inBackground else { return page.still.letGo() }
                page.open(rows)
                for _ in 0..<100 where hub.awaitingState || hub.showingCached || hub.phase != .live {
                    guard (try? await Task.sleep(for: .milliseconds(100))) != nil else { return }
                }
                page.settle(rows)
            }
            .onChange(of: hub.rows) { if page.pick != nil { page.join(hub.rows) } }
    }
}

/// "19 workers · 5 working · 2 finished", in a sidebar "19 workers · 1 needs you" while one does, under its Chief: pressed, all of them, as you leave it on this device.
struct TeamLine: View {
    let scene: SceneModel
    let chief: SessionRow
    let workers: [SessionRow]
    let open: Bool
    var sidebar = false
    @Environment(\.theme.inRow) private var theme
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.rowMoves) private var moves
    #if targetEnvironment(macCatalyst)
    private static let height = MacSidebar.row
    #else
    private static let height: CGFloat = InboxView.teamRow
    #endif

    var body: some View {
        let words = InboxCardRow.team(workers, open: open), asking = sidebar && !open ? InboxCardRow.asking(workers) : nil
        Button {
            guard moves.takesTap else { return }
            Haptics.selection()
            withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) {
                let teams: WritableKeyPath<DevicePreferences, [String]> = sidebar ? \.sidebarTeams : \.openTeams
                scene.app.preferences[keyPath: teams].removeAll { $0 == chief.key }
                if !open { scene.app.preferences[keyPath: teams].append(chief.key) }
            }
        } label: {
            HStack(spacing: 6) {
                // One line at every size but the largest: what they do changes no row's height.
                Group {
                    if let asking {
                        (Text("\(words.last ?? "") · ") + Text(asking).foregroundStyle(theme.asksWords)).lineLimit(1)
                    } else if typeSize.isAccessibilitySize { Text(words[0]).multilineTextAlignment(.leading) } else {
                        ViewThatFits(in: .horizontal) { ForEach(words, id: \.self) { Text($0).lineLimit(1) } }
                    }
                }
                .font(.ah(MacCheck.on ? .callout : .footnote)).foregroundStyle(sidebar ? theme.muted : theme.said)
                Spacer(minLength: 4)
                Image(systemName: "chevron.right").font(.ah(.caption).weight(.semibold)).foregroundStyle(sidebar ? theme.muted : theme.said)
                    .rotationEffect(.degrees(open ? 90 : 0))
                    .frame(width: 12)
            }
            .padding(.vertical, typeSize.isAccessibilitySize ? 10 : 0)
            .frame(maxWidth: .infinity, minHeight: Self.height, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.ahPress)
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isButton)
        .accessibilityLabel("\([words[0], asking].compactMap { $0 }.joined(separator: " · ")), under \(chief.title)")
        .accessibilityValue(open ? "Expanded" : "Collapsed")
        .accessibilityIdentifier("team:\(chief.title)")
    }
}

/// The page between two cards of one group.
struct CardGap: View {
    var body: some View {
        Color.clear.frame(height: InboxView.cardStep)
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
            .accessibilityHidden(true)
    }
}

#if !targetEnvironment(macCatalyst)
/// Says when a finger is on a list, and takes no touch from it.
struct ListTouches: UIGestureRecognizerRepresentable {
    /// When it came.
    let down: (TimeInterval) -> Void
    let up: () -> Void

    func makeUIGestureRecognizer(context: Context) -> Watch { Watch() }
    func updateUIGestureRecognizer(_ watch: Watch, context: Context) { (watch.down, watch.up) = (down, up) }

    final class Watch: UIGestureRecognizer {
        var down: (TimeInterval) -> Void = { _ in }, up: () -> Void = {}
        private var on: Set<UITouch> = []

        init() {
            super.init(target: nil, action: nil)
            cancelsTouchesInView = false
            delaysTouchesEnded = false
        }

        override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
        override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
            if on.isEmpty { down(PressTime.came(event.timestamp)) }
            on.formUnion(touches)
        }
        override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) { lifted(touches) }
        override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { lifted(touches) }
        override func reset() {
            if !on.isEmpty { up() }
            on = []
        }

        private func lifted(_ touches: Set<UITouch>) {
            on.subtract(touches)
            if on.isEmpty { up(); state = .failed }
        }
    }
}
#endif

extension EnvironmentValues {
    /// Whether what stands over the list has just moved its rows.
    @Entry var rowMoves: RowMoves? = nil
    /// Which of the things over the list this is in, by the name `standsStill` has it under.
    @Entry var overList: String? = nil
}

extension RowMoves? {
    /// A row's press, asked as it acts: false while the rows have only just come where they are.
    @MainActor var takesTap: Bool { self?.takes(pointer: MacCheck.on) ?? true }
}

extension View {
    /// While a finger is on it, or a pointer moves over it, and a moment after, the list stands as `drawn`. `over`:
    /// the ids of what stands over its rows, and moves them.
    func standsStill<Lists: Sendable>(_ still: UnderFinger<Lists>, drawn: @autoclosure @escaping () -> Lists, over: [String] = []) -> some View {
        modifier(StandsStill(still: still, drawn: drawn, over: over))
    }
}

private struct StandsStill<Lists: Sendable>: ViewModifier {
    let still: UnderFinger<Lists>
    let drawn: () -> Lists
    let over: [String]

    func body(content: Content) -> some View {
        touched(content)
            .environment(\.rowMoves, still.moves)
            .onChange(of: over, initial: true) { still.moves.stands(over) }
    }

    private func touched(_ content: Content) -> some View {
        #if targetEnvironment(macCatalyst)
        content.onContinuousHover { phase in if case .active = phase { still.touch(drawn()) } else { still.letGo() } }
        #else
        content.gesture(ListTouches { still.press(drawn(), over: over, came: $0) } up: { still.lift() })
        #endif
    }
}
