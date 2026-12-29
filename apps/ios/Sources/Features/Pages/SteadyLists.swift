import SwiftUI

/// "3 working | 1 finished | 0 held up", over the Inbox's lists: how the sessions stand, which moves none of them.
/// One bar of three equal parts that never come or go, a nought faint in its place. Each shows only those, and
/// pressed again everything: it's filled in the words' own color, for pink says that something needs you.
struct StandingBar: View {
    let counts: [StandingCount]
    let picked: Standing?
    let pick: (Standing) -> Void
    @Environment(\.theme.inRow) private var theme
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.rowMoves) private var moves

    private static let shape = RoundedRectangle(cornerRadius: Corner.row, style: .continuous)

    var body: some View {
        // At the largest text sizes a third of a phone holds no word of it.
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 0)) : AnyLayout(HStackLayout(spacing: 0))
        layout {
            ForEach(counts) { count in
                part(count).overlay(alignment: typeSize.isAccessibilitySize ? .top : .leading) {
                    if count.id != counts.first?.id { line }
                }
            }
        }
        .background(theme.cards(\.card))
        .clipShape(Self.shape)
        .overlay { Self.shape.strokeBorder(theme.cards(\.edge), lineWidth: 1) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("inbox-counts")
    }

    private var line: some View {
        Rectangle().fill(theme.cards(\.edge)).frame(width: typeSize.isAccessibilitySize ? nil : 1, height: typeSize.isAccessibilitySize ? 1 : nil)
    }

    private func part(_ count: StandingCount) -> some View {
        let on = picked == count.standing, none = count.count == 0
        return Button {
            guard moves.takesTap else { return }
            Haptics.selection()
            pick(count.standing)
        } label: {
            HStack(spacing: 6) {
                Text(count.said).contentTransition(.numericText(value: Double(count.count)))
                if on { Image(systemName: "xmark").font(.ah(.caption2).weight(.bold)).accessibilityHidden(true) }
            }
            .font(.ah(.footnote).weight(on ? .semibold : .medium).monospacedDigit())
            .lineLimit(1).minimumScaleFactor(0.8)
            .foregroundStyle(on ? theme.cards(\.card) : none ? theme.faint : theme.text)
            .padding(.horizontal, 6)
            .frame(maxWidth: .infinity, minHeight: MacCheck.on ? 36 : 44)
            .background { if on { theme.text } }
            .contentShape(Rectangle())
        }
        .buttonStyle(.ahPress)
        // Pressed, it can always be let go.
        .disabled(none && !on)
        .accessibilityLabel(count.said)
        .accessibilityHint(on ? "Shows every session" : "Shows only these")
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier("inbox-count:\(count.standing.rawValue)")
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
            .onDisappear { here = false }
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
