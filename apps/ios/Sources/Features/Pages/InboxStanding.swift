import SwiftUI

/// What the Inbox holds still while an open request is in sight: which one is open (`OpenNeed`), the order
/// they stand in (`StandingOrder`), and the lines over them (`StandingLines`).
@Observable @MainActor
final class InboxStanding {
    private var need = OpenNeed()
    private var order = StandingOrder()
    private var lines = StandingLines()
    /// Each request as it was when it came: one that has ended over the open one is still drawn.
    @ObservationIgnored private var seen: [String: NeedsYou] = [:]
    /// The open cards the list has on screen.
    private var cards: Set<String> = []
    /// On another tab or page, or out of the app.
    var away = false
    /// How tall each line over the list was: the room it leaves.
    var heights: [String: CGFloat] = [:]

    /// The open cards the person may press.
    var inSight: Set<String> { away ? [] : cards }
    /// Whether an open request is in sight, so nothing over it may come or go.
    var holds: Bool { order.stands != nil && !inSight.isEmpty }

    func open(among ids: [String], first: String?) -> String? { need.open(among: ids, first: first) }

    func shown(_ needs: [NeedsYou], open: String?, hub: HubStore, in project: InboxProject?) -> [NeedsYou] {
        let ids = needs.map(\.id)
        let now = Dictionary(needs.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        return next(ids, open: open, hub: hub, in: project).shown(ids).compactMap { now[$0] ?? seen[$0] }
    }

    func follow(_ needs: [NeedsYou], first: String?, hub: HubStore, in project: InboxProject?) {
        need.follow(needs.map(\.id), first: first)
        settle(needs, hub: hub, in: project)
    }

    func choose(_ id: String, of needs: [NeedsYou], hub: HubStore, in project: InboxProject?) {
        need.choose(id)
        settle(needs, hub: hub, in: project)
    }

    /// A card came on screen or went. Without one, nothing is held.
    func card(_ id: String, inSight: Bool) {
        if inSight { cards.insert(id) } else { cards.remove(id) }
        guard cards.isEmpty else { return }
        order = StandingOrder()
        lines = StandingLines()
    }

    func place(_ line: String, shows: Bool) -> StandingLines.Place {
        holds ? lines.place(line, shows: shows) : shows ? .over : .none
    }

    /// Not while it's last time's list, at launch: what the host says takes its place whole.
    private func next(_ ids: [String], open: String?, hub: HubStore, in project: InboxProject?) -> StandingOrder {
        order.on(project).next(ids, open: open.map { [$0] } ?? [], held: !hub.showingCached && (open.map(inSight.contains) ?? false))
    }

    private func settle(_ needs: [NeedsYou], hub: HubStore, in project: InboxProject?) {
        let ids = needs.map(\.id)
        order = next(ids, open: need.open(among: ids, first: nil), hub: hub, in: project)
        let kept = Set(order.shown(ids))
        seen = seen.filter { kept.contains($0.key) }
        for need in needs { seen[need.id] = need }
        lines.hold(holds, showing: InboxLines.showing(hub))
    }
}

/// Leaving the Inbox (another tab, a session, the app) lets the order settle.
struct InboxLeaves: ViewModifier {
    let standing: InboxStanding
    /// Each time the app comes back.
    @State private var back = 0

    func body(content: Content) -> some View {
        content
            .onAppear { standing.away = false }
            .onDisappear { standing.away = true }
            .onReceive(NotificationCenter.default.publisher(for: UIApplication.didEnterBackgroundNotification)) { _ in standing.away = true }
            .onReceive(NotificationCenter.default.publisher(for: UIApplication.willEnterForegroundNotification)) { _ in back += 1 }
            // What came and went meanwhile takes its place first: the host is asked again on the way back.
            .task(id: back) {
                guard back > 0, (try? await Task.sleep(for: .seconds(2))) != nil else { return }
                standing.away = false
            }
    }
}

/// The connection's line and an older host's, over what needs you; one that comes while a request is open
/// stands under it, and one that goes leaves its room.
struct InboxLines: View {
    let hub: HubStore
    let standing: InboxStanding
    let under: Bool

    /// The ones there are to show.
    static func showing(_ hub: HubStore) -> Set<String> {
        var showing: Set<String> = []
        if ConnectionBanner.shows(hub.phase, cached: hub.showingCached) { showing.insert("connection") }
        if HostBehindBanner.shows(hub) { showing.insert("behind") }
        return showing
    }

    /// Whether one came while a request is open.
    static func under(_ hub: HubStore, _ standing: InboxStanding) -> Bool {
        standing.holds && showing(hub).contains { standing.place($0, shows: true) == .under }
    }

    var body: some View {
        let showing = Self.showing(hub)
        line("connection", shows: showing.contains("connection")) {
            ConnectionBanner(phase: hub.phase, lastUpdated: hub.lastUpdated, cached: hub.showingCached) { hub.resync() }
        }
        line("behind", shows: showing.contains("behind")) { HostBehindBanner(hub: hub) }
    }

    @ViewBuilder private func line(_ name: String, shows: Bool, @ViewBuilder _ banner: () -> some View) -> some View {
        let place = standing.place(name, shows: shows)
        if place == (under ? .under : .over) {
            banner()
                // Its words may get fewer meanwhile.
                .frame(minHeight: !under && standing.holds ? standing.heights[name] : nil, alignment: .top)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { if !under, !standing.holds { standing.heights[name] = $0 } }
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
        } else if !under, place == .room {
            Color.clear.frame(height: standing.heights[name]).accessibilityHidden(true)
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
        }
    }
}
