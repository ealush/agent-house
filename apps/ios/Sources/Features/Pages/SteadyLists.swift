import SwiftUI

/// "3 working · 1 finished · 1 held up", over the Inbox's lists: how the sessions stand, which moves none of them.
/// Each count shows only those, and pressed again everything. It's always there and always as high.
struct StandingLine: View {
    let counts: [StandingCount]
    let picked: Standing?
    let pick: (Standing) -> Void
    @Environment(\.theme.inRow) private var theme

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                if counts.isEmpty { Text("All quiet").font(font).foregroundStyle(theme.said).frame(minHeight: height) }
                ForEach(counts) { count in button(count) }
            }
        }
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .scrollClipDisabled()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("inbox-counts")
    }

    private var font: Font { .ah(MacCheck.on ? .callout : .footnote).monospacedDigit() }
    private var height: CGFloat { MacCheck.on ? 24 : 30 }

    private func button(_ count: StandingCount) -> some View {
        let on = picked == count.standing
        return Button {
            Haptics.selection()
            pick(count.standing)
        } label: {
            Text(count.said).font(font.weight(on ? .semibold : .regular)).foregroundStyle(on ? theme.accentInk : theme.text)
                .contentTransition(.numericText(value: Double(count.count)))
                .padding(.horizontal, 11)
                .frame(minHeight: height)
                .background(on ? theme.accentStrong : theme.text.opacity(0.07), in: Capsule())
                // A finger's height.
                .contentShape(Rectangle().inset(by: MacCheck.on ? 0 : -7))
        }
        .buttonStyle(.ahPress)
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

    func body(content: Content) -> some View {
        content
            .onAppear { here = true }
            .onDisappear { here = false }
            .task(id: Look(project: project, looked: here && !inBackground)) {
                guard here, !inBackground else { return page.letGo() }
                page.open(hub.rows)
                for _ in 0..<100 where hub.awaitingState || hub.showingCached || hub.phase != .live {
                    guard (try? await Task.sleep(for: .milliseconds(100))) != nil else { return }
                }
                page.settle(hub.rows)
            }
            .onChange(of: hub.rows) { if page.pick != nil { page.join(hub.rows) } }
    }
}

/// "14 more · 3 working", under a Chief's first workers; pressed, all of them, as you leave it on this device.
struct MoreWorkers: View {
    let scene: SceneModel
    let chief: SessionRow
    let workers: [SessionRow]
    let open: Bool
    var sidebar = false
    @Environment(\.theme.inRow) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    #if targetEnvironment(macCatalyst)
    private static let height = MacSidebar.row
    #else
    private static let height: CGFloat = 44
    #endif

    var body: some View {
        let words = InboxCardRow.more(workers, open: open)
        Button {
            Haptics.selection()
            withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) {
                scene.app.preferences.wholeTeams.removeAll { $0 == chief.key }
                if !open { scene.app.preferences.wholeTeams.append(chief.key) }
            }
        } label: {
            Text(words).font(.ah(sidebar || MacCheck.on ? .callout : .footnote)).foregroundStyle(sidebar || MacCheck.on ? theme.muted : theme.said)
                .contentTransition(.numericText())
                .frame(maxWidth: .infinity, minHeight: Self.height, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(.ahPress)
        .accessibilityLabel(open ? "Show fewer workers of \(chief.title)" : "\(words), workers of \(chief.title)")
        .accessibilityValue(open ? "Expanded" : "Collapsed")
        .accessibilityIdentifier("more:\(chief.title)")
    }
}

#if !targetEnvironment(macCatalyst)
/// Says when a finger is on a list, and takes no touch from it.
struct ListTouches: UIGestureRecognizerRepresentable {
    let down: () -> Void
    let up: () -> Void

    func makeUIGestureRecognizer(context: Context) -> Watch { Watch() }
    func updateUIGestureRecognizer(_ watch: Watch, context: Context) { (watch.down, watch.up) = (down, up) }

    final class Watch: UIGestureRecognizer {
        var down: () -> Void = {}, up: () -> Void = {}
        private var on: Set<UITouch> = []

        init() {
            super.init(target: nil, action: nil)
            cancelsTouchesInView = false
            delaysTouchesEnded = false
        }

        override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
        override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
            if on.isEmpty { down() }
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

extension View {
    /// While a finger is on it, or a pointer moves over it, and a moment after, the list stands as `drawn`.
    @ViewBuilder func standsStill<Lists: Sendable>(_ still: UnderFinger<Lists>, drawn: @autoclosure @escaping () -> Lists) -> some View {
        #if targetEnvironment(macCatalyst)
        onContinuousHover { phase in if case .active = phase { still.touch(drawn()) } else { still.letGo() } }
        #else
        gesture(ListTouches { still.touch(drawn(), down: true) } up: { still.lift() })
        #endif
    }
}
