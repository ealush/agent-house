#if targetEnvironment(macCatalyst)
import SwiftUI

/// The Mac's Inbox: what needs you, then, beside the sidebar, the Chiefs, what works now and the notices; with the
/// sidebar away, the notices and every session where it always stands (`InboxSections`), in one column. Its title, what it shows and New are in the window's bar.
struct MacInbox: View {
    @Bindable var scene: SceneModel
    let hub: HubStore
    /// In the side panel of this open session (its key): what the others need, the Chiefs and the notices, no lists.
    var beside: String? = nil
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var jobs: JobsModel?
    @State private var interruptions: InterruptionsModel?
    @State private var portal = SpacePortalModel()
    @State private var width: CGFloat = 0
    @State private var keyRow: String?
    /// The requests opened by hand, besides the first.
    @State private var opened: Set<String> = []
    /// What stands still while it's looked at.
    private var page: SteadyPage { beside == nil ? scene.inboxPage : panelPage }
    @State private var panelPage = SteadyPage()
    /// The requests' order, and with it which one is open, held while the page is on screen: you read one
    /// with the pointer somewhere else, then go and click.
    @State private var standing = StandingOrder()
    @State private var here = false
    /// Each request as it was when it came: one that has ended over an open one is still drawn.
    @State private var seen: [String: Seen] = [:]

    /// A list's measure: past it, a row's name and its state are too far apart to read as one.
    private static let measure: CGFloat = 920

    var body: some View {
        let project = scene.shownInboxProject
        // The sidebar has the sessions.
        let board = beside == nil && scene.sidebarBesideInbox
        let sections = beside.map { hub.chiefs(beside: $0, in: project, order: scene.app.preferences.sessionOrder) } ?? hub.inbox(narrow: false, project: project, order: scene.app.preferences.sessionOrder, older: page.older, boxed: board)
        // As they stand under the pointer, and over a box you write in.
        let lists = page.drawn(sections, on: project, closed: hub.hidden)
        let filtered = !board && page.pick != nil
        let groups = beside != nil || hub.rows.isEmpty ? [] : board ? [Group(title: Self.working, rows: page.atWork(lists))] : groups(lists)
        // Narrowed, only what belongs to that Space, of every kind: the sidebar counts the rest.
        let all = hub.needs, waits = beside.map { hub.needs(beside: $0, in: project) } ?? all.narrowed(to: project)
        let elsewhere = project != nil && waits.count == 0 ? SpaceNeeds.elsewhere(all.count) : nil
        let requests = requests(beside == nil ? sections.waiting : waits.asks, waits), reviews = beside == nil ? sections.reviews : waits.reviews
        let drawn = drawn(requests), cards = cards(requests), live = Set(requests.map(\.id))
        let folded = drawn.filter { live.contains($0.id) && !isOpen($0, among: cards) }.map(\.id)
        let leads = SpaceChiefCards.lines(lists, filtered: filtered, scene: scene).filter(\.isSession).map(\.id)
        let order = groups.flatMap { lines($0).filter(\.isSession).map(\.id) }
        ScrollViewReader { proxy in
            List {
                if beside == nil, !scene.workspace.sidebarVisible {
                    // With the sidebar on screen, it says these.
                    ConnectionBanner(phase: hub.phase, lastUpdated: hub.lastUpdated, cached: hub.showingCached) { hub.resync() }.modifier(Plain())
                    HostBehindBanner(hub: hub).modifier(Plain())
                }
                if beside == nil, let space = project.flatMap({ $0.isOutside ? nil : $0 }) {
                    SpaceChiefCards(scene: scene, hub: hub, project: space, portal: portal, lists: lists, page: page, filtered: filtered, lit: keyRow)
                }
                needsYou(reviews, drawn, live: live, cards: cards)
                if beside != nil {
                    if live.isEmpty, reviews.isEmpty { NothingElse(words: elsewhere).modifier(Plain()) }
                    SpaceChiefCards(scene: scene, hub: hub, project: project, portal: portal, lists: lists, page: page, filtered: false, lit: keyRow)
                }
                if board {
                    if live.isEmpty, reviews.isEmpty, elsewhere == nil, !hub.rows.isEmpty { quiet("Nothing needs you.") }
                    if project.map(\.isOutside) ?? true { SpaceChiefCards(scene: scene, hub: hub, project: project, portal: portal, lists: lists, page: page, filtered: false, lit: keyRow) }
                }
                // With the sidebar hidden, nothing else says so.
                if beside == nil, let project, let elsewhere {
                    NeedsElsewhere(words: "Nothing needs you in \(project.title). \(elsewhere).") { scene.inboxProject = nil }.modifier(Plain())
                }
                if board { ForEach(groups) { group in list(group, of: lists, now: sections) } }
                if let notices = waits.notices, let jobs {
                    NoticesSection(notices: notices, model: jobs) { uid in
                        hub.rows.first { $0.dto.uid == uid }.map { row in { scene.open(row.key) } }
                    }
                    .environment(\.overList, "notices")
                }
                if !board { ForEach(groups) { group in list(group, of: lists, now: sections) } }
                if beside != nil {
                    EmptyView()
                } else if hub.awaitingState {
                    ForEach(0..<3, id: \.self) { index in SessionRowPlaceholder(title: [0.62, 0.45, 0.7][index]).modifier(Plain()) }
                } else if hub.unreached {
                    NotConnected(scene: scene).modifier(Plain())
                } else if hub.rows.isEmpty {
                    empty
                }
            }
            .listStyle(.plain)
            .environment(\.plainRows, true)
            .environment(\.defaultMinListRowHeight, 0)
            .listSectionSpacing(MacSpace.xl)
            .contentMargins(.horizontal, max(MacSpace.l, (width - Self.measure) / 2), for: .scrollContent)
            .contentMargins(.top, MacSpace.s, for: .scrollContent)
            .contentMargins(.bottom, MacSpace.xl, for: .scrollContent)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            .standsStill(page.still, drawn: lists, over: drawn.map(\.id) + reviews.map { "\($0.stackId):\($0.pr):\($0.kind)" } + (waits.notices == nil ? [] : ["notices"]))
            .modifier(SettlesOnOpening(page: page, hub: hub, project: project, inBackground: scene.inBackground))
            .onChange(of: board) { page.still.letGo() }
            .onAppear { here = true }
            .onDisappear { here = false }
            .onChange(of: here) { settle(requests) }
            .onChange(of: project) { settle(requests) }
            .onChange(of: hub.showingCached) { settle(requests) }
            .onChange(of: opened) { settle(requests) }
            .onChange(of: requests.map(\.id), initial: true) { settle(requests) }
            // From a terminal's line: at that question, open. Answered meanwhile, it's the Inbox as it is.
            .task(id: scene.inboxGoesTo) {
                guard let run = scene.inboxGoesTo else { return }
                scene.inboxGoesTo = nil
                let id = "job:\(run)"
                guard hub.jobDecisions.contains(where: { $0.runId == run }) else { return }
                opened.insert(id)
                await Task.yield()
                proxy.scrollTo(id)
            }
            .focusable()
            .focusEffectDisabled()
            .onKeyPress(keys: [.upArrow, .downArrow, .return, .delete, .deleteForward, .escape], phases: .down) { press in
                if press.key == .escape {
                    guard keyRow != nil else { return .ignored }
                    keyRow = nil
                    return .handled
                }
                let key: InboxKeyNav.Key = press.key == .upArrow ? .up : press.key == .downArrow ? .down : press.key == .return ? .return : .delete
                let keys = InboxKeyNav.keys(leads: leads, folded: folded, rows: order)
                switch InboxKeyNav.action(for: key, command: press.modifiers.contains(.command)) {
                case .up, .down:
                    move(keys, by: key == .up ? -1 : 1, proxy)
                    return .handled
                case .open:
                    guard let keyRow, keys.contains(keyRow) else { return .ignored }
                    let id = InboxKeyNav.id(keyRow)
                    if id != keyRow {
                        opened.insert(id)
                        // Its line is a card now: on to its row in the lists.
                        self.keyRow = id
                    } else {
                        scene.openClicked(id)
                    }
                    return .handled
                case .terminate:
                    guard let keyRow, keys.contains(keyRow), hub.row(InboxKeyNav.id(keyRow)) != nil else { return .ignored }
                    scene.sheet = .confirmTerminate(InboxKeyNav.id(keyRow))
                    return .handled
                case nil: return .ignored
                }
            }
            #if DEBUG
            // `cmd:inbox-key:down` / `up` in the debug route hook: the arrow keys' move, for a snapshot.
            .onReceive(NotificationCenter.default.publisher(for: Notification.Name("dev.ealush.ah.debug.inboxKey"))) { note in
                move(InboxKeyNav.keys(leads: leads, folded: folded, rows: order), by: (note.object as? String) == "up" ? -1 : 1, proxy)
            }
            #endif
        }
        .animation(reduceMotion ? nil : .snappy(duration: 0.22), value: order)
        .animation(reduceMotion ? nil : .snappy(duration: 0.22), value: requests.map(\.id))
        .animation(reduceMotion ? nil : .snappy(duration: 0.22), value: page.pick)
        .modifier(PageName(title: beside == nil ? project?.title ?? "Inbox" : nil))
        .toolbar(.hidden, for: .navigationBar)
        .scrollEdgeEffectHidden(true, for: .top)
        .onChange(of: requests.map(\.id), initial: true) { openAsked(requests) }
        .onChange(of: scene.askedAbout) { openAsked(requests) }
        .onAppear {
            if jobs == nil { jobs = hub.decisions }
            if interruptions == nil { interruptions = InterruptionsModel(api: hub.api) { [weak hub] in hub?.refresh() } }
        }
        .onChange(of: project) { portal.reset() }
    }

    // MARK: Parts

    /// One thing that waits on you: open, its card; else a line that says what it is.
    private enum Request: Identifiable {
        case interrupted(InterruptedIncident), ask(SessionRow), job(JobsStateDTO.Waiting)

        var id: String {
            switch self {
            case .interrupted(let incident): return "interrupted:\(incident.id)"
            case .ask(let row): return row.key
            case .job(let decision): return "job:\(decision.runId)"
            }
        }
    }

    /// The question an alert was about, once it's here.
    private func openAsked(_ requests: [Request]) {
        guard let job = scene.askedAbout, let request = requests.first(where: { if case .job(let decision) = $0 { decision.id == job } else { false } }), case .job(let decision) = request else { return }
        scene.inboxGoesTo = decision.runId
        scene.askedAbout = nil
    }

    private func requests(_ asks: [SessionRow], _ waits: SpaceNeeds) -> [Request] {
        (interruptions == nil ? [] : waits.interrupted.map(Request.interrupted))
            + asks.map(Request.ask)
            + (jobs == nil ? [] : waits.decisions.map(Request.job))
    }

    /// The first is open, and any you opened: only those are on the plum, so one answer at a time asks
    /// for the eye. What you opened stays open (folding it would move the page under the pointer).
    /// What was interrupted is a line with its two answers on it, so it never takes that place.
    private func cards(_ requests: [Request]) -> Set<String> {
        let opens = requests.filter { if case .interrupted = $0 { false } else { true } }
        return standing.on(scene.shownInboxProject).cards(requests.map(\.id), opens: Set(opens.map(\.id)), chosen: opened)
    }

    /// Not a card that only says your answer came second.
    private func asks(_ request: Request) -> Bool {
        if case .job(let decision) = request { hub.decisions.late[decision.runId] == nil } else { true }
    }

    private func isOpen(_ request: Request, among cards: Set<String>) -> Bool { cards.contains(request.id) || opened.contains(request.id) }

    /// As drawn: one that has ended over an open card is still among them.
    private func drawn(_ requests: [Request]) -> [Request] {
        let ids = requests.map(\.id), byID = Self.byID(requests)
        return standing.on(scene.shownInboxProject).next(ids, open: cards(requests), held: here && !hub.showingCached).shown(ids).compactMap { byID[$0] ?? seen[$0]?.request }
    }

    private func settle(_ requests: [Request]) {
        let ids = requests.map(\.id), cards = cards(requests)
        standing = standing.on(scene.shownInboxProject).next(ids, open: cards, held: here && !hub.showingCached)
        let kept = Set(standing.shown(ids))
        seen = seen.filter { kept.contains($0.key) }
        for request in requests { seen[request.id] = Seen(request: request, card: cards.contains(request.id)) }
    }

    private struct Seen {
        let request: Request
        let card: Bool
    }

    private static func byID(_ requests: [Request]) -> [String: Request] {
        Dictionary(requests.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
    }

    /// `live` are the ones that still ask; the others only keep their room over an open card.
    @ViewBuilder private func needsYou(_ reviews: [ReviewStateDTO.Alert], _ requests: [Request], live: Set<String>, cards: Set<String>) -> some View {
        if !live.isEmpty || !reviews.isEmpty {
            Section {
                heading("Needs you", requests.filter { live.contains($0.id) && asks($0) }.count + reviews.count)
                ForEach(requests) { request in
                    // Lines are told apart by a hairline; a card's own ground does it.
                    let after = requests.firstIndex { $0.id == request.id }.flatMap { $0 > 0 ? requests[$0 - 1] : nil }
                    let ruled = after.map { !isCard($0, cards, ended: !live.contains($0.id)) } ?? false
                    let ended = !live.contains(request.id)
                    SwiftUI.Group {
                        if isCard(request, cards, ended: ended) {
                            card(request).modifier(MacCard(above: after != nil)).environment(\.stands, requests.prefix { $0.id != request.id }.map(\.id).joined(separator: " "))
                        } else {
                            line(request).overlay(alignment: .top) { if ruled { MacInboxRow.rule(theme) } }.modifier(Plain())
                        }
                    }
                    .environment(\.overList, request.id)
                    .opacity(ended ? 0.4 : 1).disabled(ended).accessibilityHidden(ended)
                }
                ForEach(reviews, id: \.self) { alert in
                    MacRequestLine(title: alert.said, detail: "\(alert.stackTitle) · #\(String(alert.pr)) \(alert.title)", symbol: "checkmark.rectangle.stack") {
                        scene.openReview(ReviewRoute(stack: alert.stackId, pr: alert.pr))
                    }
                    .modifier(Plain())
                }
            }
        }
    }

    /// An ended one keeps the shape it had, and with it its height.
    private func isCard(_ request: Request, _ cards: Set<String>, ended: Bool) -> Bool {
        cards.contains(request.id) || (ended && seen[request.id]?.card == true)
    }

    @ViewBuilder private func card(_ request: Request) -> some View {
        switch request {
        case .interrupted: EmptyView()
        case .ask(let row): AskCard(row: row, scene: scene, hub: hub)
        case .job(let decision):
            if let jobs { JobDecisionCard(decision: decision, model: jobs) }
        }
    }

    @ViewBuilder private func line(_ request: Request) -> some View {
        let lit = keyRow == InboxKeyNav.folded(request.id), open = { _ = opened.insert(request.id) }
        switch request {
        case .interrupted(let incident):
            if let interruptions {
                MacRecoveryRow(incident: incident, model: interruptions, lit: lit, open: Binding(get: { opened.contains(request.id) }, set: { if $0 { opened.insert(request.id) } else { opened.remove(request.id) } })) { row in scene.open(row.id) }
            }
        case .ask(let row):
            MacRequestLine(title: row.title, detail: row.dto.ask.map { AskParts($0, detail: row.dto.detail) }.flatMap { $0.cut ? AskParts.cutLine : $0.question ?? $0.command.map(ScreenText.oneLine) ?? $0.description }, agent: row.dto.agent, session: true, at: row.lastActive, lit: lit, open: open)
                .contextMenu { SessionRowMenu(row: row, scene: scene, hub: hub) }
        case .job(let decision):
            MacRequestLine(title: decision.title, detail: decision.line, symbol: "flag", at: decision.askedAt, lit: lit, open: open)
        }
    }

    private struct Group: Identifiable {
        let title: String
        let rows: [SessionRow]
        /// The ones under each Chief of these.
        var workers: [String: [SessionRow]] = [:]
        var older = false
        /// The pinned ones and the Chiefs have no heading: a pin, and the "Chief" badge, say it.
        var headed = true
        /// What the list is filtered to.
        var filter: Standing?
        var id: String { older ? "older" : title }
    }

    /// The lists as they're drawn: one under another, or by Space; filtered, those alone.
    private func groups(_ lists: InboxSections) -> [Group] {
        if let pick = page.pick { return [Group(title: pick.standing.title, rows: lists.rows(of: pick), filter: pick.standing)] }
        if scene.app.preferences.inboxGrouping == .project {
            let project = scene.shownInboxProject
            return scene.sidebarSections(of: lists.listed.filter { project?.holds($0) ?? true }).map { Group(title: $0.id, rows: $0.families.sessions, workers: $0.families.workers) }.filter { !$0.rows.isEmpty }
        }
        return [Group(title: "Pinned", rows: lists.pinned, workers: lists.workers, headed: false), Group(title: "Chiefs", rows: lists.chiefs, workers: lists.workers, headed: false), Group(title: "Sessions", rows: lists.rest),
                Group(title: "Older", rows: lists.older, older: true)].filter { !$0.rows.isEmpty }
    }

    private func lines(_ group: Group) -> [InboxCardRow] {
        if group.older, !scene.app.preferences.olderOpen { return [] }
        return InboxCardRow.rows(group.rows, on: group.id, workers: group.workers, opened: Set(scene.app.preferences.openTeams))
    }

    private func list(_ group: Group, of lists: InboxSections, now: InboxSections) -> some View {
        Section {
            if group.older { older(group.rows, open: scene.app.preferences.olderOpen) } else if let filter = group.filter {
                FilterHeading(standing: filter, shown: page.pick.map(lists.counted(of:)) ?? group.rows) { page.choose(nil, of: now) }.modifier(Plain())
            } else if group.headed { heading(group.title, group.title == Self.working && !group.rows.isEmpty ? group.rows.count : nil) }
            if group.title == Self.working, group.rows.isEmpty { quiet("Nothing is working.") }
            ForEach(lines(group)) { line in
                if case .team(let workers, let open) = line.part {
                    TeamLine(scene: scene, chief: line.row, workers: workers, open: open)
                        .padding(.leading, MacInboxRow.edge)
                        .padding(.trailing, MacSpace.l)
                        .modifier(Plain())
                } else {
                    let row = line.row, chief = line.chief
                    MacInboxRow(row: row, multiHost: hub.multiHost, shownSpace: scene.app.preferences.inboxGrouping == .project ? group.title : scene.shownInboxProject?.name, lit: keyRow == row.key, from: scene.from(row), under: chief, elsewhere: chief == nil ? row.chief(among: hub.rows)?.title : nil, heading: group.title == Self.working ? "Working" : group.title, atWork: group.title == Self.working) { if Optional(page.still.moves).takesTap { scene.openClicked(row.key) } }
                        .padding(.leading, chief == nil ? 0 : 32)
                        .contextMenu { SessionRowMenu(row: row, scene: scene, hub: hub) }
                        .sessionSwipes(row: row, scene: scene, hub: hub)
                        .modifier(Plain())
                }
            }
        }
        .groupLabel(!group.headed && group.title == "Chiefs" ? "Chiefs" : nil)
    }

    /// "6 older · 1 working": the sessions you haven't been in for a day, one row until it's opened.
    private func older(_ rows: [SessionRow], open: Bool) -> some View {
        let words = InboxSections.older(rows, open: open)
        return Button { if Optional(page.still.moves).takesTap { withAnimation(reduceMotion ? nil : .snappy(duration: 0.18)) { scene.app.preferences.olderOpen = !open } } } label: {
            HStack(spacing: 10) {
                Image(systemName: "chevron.forward").font(.system(size: 10, weight: .semibold))
                    .rotationEffect(.degrees(open ? 90 : 0))
                    .frame(width: 22)
                Text(words).font(.ah(.callout))
                Spacer(minLength: 0)
            }
            .foregroundStyle(theme.muted)
            .padding(.horizontal, MacSpace.l)
            .frame(height: MacSidebar.row)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .ahHover(mac: MacInboxRow.shape)
        .accessibilityLabel(words)
        .accessibilityValue(open ? "Expanded" : "Collapsed")
        .accessibilityIdentifier("inbox-older")
        .modifier(Plain())
    }

    @ViewBuilder private var empty: some View {
        EmptyState(symbol: "tray", title: "No Sessions Running", message: "Start one, or pick up where you left off.", action: ("New Session", { scene.perform("new-session") }))
            .modifier(Plain())
        let recent = Array(hub.history.prefix(3))
        if !recent.isEmpty {
            Section {
                heading("Recent conversations", nil)
                ForEach(recent) { item in HistoryRowView(item: item, scene: scene, hub: hub).modifier(Plain()) }
            }
        }
    }

    private static let working = "Working now"

    /// That there's nothing of a kind, in words on the rows' edge.
    private func quiet(_ words: String) -> some View {
        Text(words).font(.ah(.callout)).foregroundStyle(theme.muted).padding(.leading, MacInboxRow.edge).padding(.bottom, MacSpace.s).modifier(Plain())
    }

    /// A row, not the list's own header: those stick over what scrolls under them, off the measure.
    private func heading(_ title: String, _ count: Int?) -> some View {
        MacInboxHeading(title: title, count: count)
    }

    // MARK: Behavior

    private func move(_ keys: [String], by step: Int, _ proxy: ScrollViewProxy) {
        keyRow = InboxKeyNav.moved(keys, from: keyRow, by: step)
        if let keyRow { proxy.scrollTo(InboxKeyNav.id(keyRow)) }
    }

    /// A page names itself; beside a session it's that page's panel.
    private struct PageName: ViewModifier {
        let title: String?
        @ViewBuilder func body(content: Content) -> some View { if let title { content.ahPage(title) } else { content } }
    }

    /// A row on the page's own ground, no margins or line of the list's.
    private struct Plain: ViewModifier {
        func body(content: Content) -> some View {
            content
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
        }
    }
}

/// A section's heading in the Mac's Inbox, over its rows' words.
struct MacInboxHeading: View {
    let title: String
    let count: Int?
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(spacing: 6) {
            Text(title).font(.ah(.caption).weight(.semibold)).foregroundStyle(theme.text2)
            if let count { Text("\(count)").font(.ah(.caption)).foregroundStyle(theme.muted).monospacedDigit() }
        }
        .padding(.leading, MacInboxRow.edge)
        .padding(.bottom, MacSpace.s)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
        .modifier(MacSearchPlace())
    }
}

/// What needs you, on the Mac: its card at the page's measure, one under another.
private struct MacCard: ViewModifier {
    /// Something is above it, so it keeps clear of that too.
    let above: Bool

    func body(content: Content) -> some View {
        // In a stack of its own, so the card's own row insets (set inside it) aren't the row's.
        VStack(spacing: 0) { content }
            .listRowInsets(EdgeInsets(top: above ? MacSpace.s : 0, leading: 0, bottom: MacSpace.s, trailing: 0))
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
    }
}

/// A request that isn't open: what asks, what it asks and since when. It stands under "Needs you", so
/// it doesn't say that again. A click opens it here.
private struct MacRequestLine: View {
    let title: String
    let detail: String?
    var agent: String? = nil
    /// A session's: its agent's mark, or a shell's.
    var session = false
    var symbol = "flag"
    var at: Double? = nil
    var lit = false
    let open: () -> Void
    @Environment(\.theme) private var theme

    var body: some View {
        Button(action: open) {
            HStack(spacing: 10) {
                if session { AgentMark(agent: agent, size: 16, bare: true).frame(width: 22) } else {
                    Image(systemName: symbol).font(.system(size: 14, weight: .medium)).foregroundStyle(theme.text2).frame(width: 22)
                }
                MacNamed(spacing: 10) {
                    AskWords.text(title, theme, oneLine: true).font(.ah(.body).weight(.semibold)).foregroundStyle(theme.text)
                } detail: {
                    if let detail { AskWords.text(detail, theme, style: .callout, oneLine: true).font(.ah(.callout)).foregroundStyle(theme.muted) }
                }
                Spacer(minLength: MacSpace.m)
                if let at { Elapsed(seconds: at, short: true).font(.ah(.caption).monospacedDigit()).foregroundStyle(theme.muted).fixedSize() }
            }
            .lineLimit(1)
            .padding(.horizontal, MacSpace.l)
            .frame(height: 48)
            .background { if lit { MacInboxRow.lit(theme) } }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .ahHover(mac: MacInboxRow.shape)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
    }
}

/// Sessions that were cut off, on one line with its two answers. When, why and which are under it,
/// a click away; what didn't come back is always said.
private struct MacRecoveryRow: View {
    let incident: InterruptedIncident
    let model: InterruptionsModel
    let lit: Bool
    @Binding var open: Bool
    let show: (HistoryRow) -> Void
    @State private var door = AnswerDoor()
    @Environment(\.theme) private var theme

    var body: some View {
        let restoring = model.busy.contains(incident.id)
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: MacSpace.s) {
                Button { open.toggle() } label: {
                    HStack(spacing: 10) {
                        Image(systemName: "arrow.clockwise").font(.system(size: 13, weight: .medium)).foregroundStyle(theme.text2).frame(width: 22)
                        Text(incident.title).font(.ah(.body)).foregroundStyle(theme.text)
                        Image(systemName: "chevron.forward").font(.system(size: 9, weight: .semibold)).foregroundStyle(theme.muted).rotationEffect(.degrees(open ? 90 : 0))
                        Spacer(minLength: MacSpace.m)
                    }
                    .lineLimit(1)
                    .frame(height: 48)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help(words)
                .accessibilityHint("Shows when and why")
                .accessibilityValue(open ? "Expanded" : "Collapsed")
                HStack(spacing: MacSpace.s) {
                    Button("Dismiss") { if door.takes(incident.id) { Task { await model.dismiss(incident) } } }.ahQuiet().takesSteadyTaps()
                    Button(restoring ? "Restoring…" : incident.incident.count == 1 ? "Restore" : "Restore All") { if door.takes(incident.id) { Task { await model.restoreAll(incident) } } }.buttonStyle(MacRaisedStyle()).takesSteadyTaps()
                }
                .lineLimit(1).fixedSize()
                // "These two" can become "all of them" where the pointer is: the Space went, or you left it.
                .settles(as: incident.id, by: door)
                .disabled(restoring || incident.sessions.contains { model.busy.contains($0.dto.ref) })
            }
            if open || !incident.failures.isEmpty || model.errors[incident.id] != nil {
                VStack(alignment: .leading, spacing: MacSpace.s) {
                    if open {
                        Text(words).font(.ah(.callout)).foregroundStyle(theme.text2).frame(maxWidth: 740, alignment: .leading)
                        if incident.sessions.count > 1 { InterruptedSessions(incident: incident, model: model, door: door, open: show) }
                    }
                    InterruptedFailures(incident: incident, error: model.errors[incident.id])
                }
                .padding(.leading, 32)
                .padding(.bottom, MacSpace.m)
            }
        }
        .padding(.horizontal, MacSpace.l)
        .background { if lit { MacInboxRow.lit(theme) } }
        .accessibilityElement(children: .contain)
    }

    private var words: String { "\(incident.line { $0.formatted(date: .omitted, time: .shortened) }) \(incident.next)" }
}

/// A session on the Mac's Inbox: its name and project, the last thing said, and its one
/// mark at the end.
struct MacInboxRow: View {
    let row: SessionRow
    let multiHost: Bool
    let shownSpace: String?
    var lit = false
    var from: String? = nil
    var under: SessionRow? = nil
    /// Its Chief of Staff's name, where it doesn't stand under it.
    var elsewhere: String? = nil
    /// The heading it stands under: what that says, its mark doesn't.
    var heading: String? = nil
    /// What it asks, where no card over the list does.
    var question = false
    /// On its Space's page: its crown is by its name.
    var crown = false
    /// It's listed for what it does now (`SessionRowView.atWork`).
    var atWork = false
    let open: () -> Void
    @Environment(\.theme) private var theme

    var body: some View {
        let words = SessionRowView(row: row, multiHost: multiHost, shownSpace: shownSpace, isOpen: crown, under: under, elsewhere: elsewhere, question: question, atWork: atWork) {}
        Button(action: open) {
            HStack(spacing: 10) {
                AgentMark(agent: row.dto.agent, size: 16, bare: true).frame(width: 22)
                VStack(alignment: .leading, spacing: MacSpace.line) {
                    MacNamed(spacing: 6) {
                        HStack(spacing: 6) {
                            Text(row.title).font(.ah(.body).weight(row.dto.status.unseen ? .semibold : .regular)).foregroundStyle(theme.text)
                            // No heading says it now, so the badge always does, as on a phone.
                            if crown { Image(systemName: "crown.fill").font(.ah(.caption)).foregroundStyle(theme.accent) }
                            else if row.isChief { Text("Chief").font(.ah(.caption).weight(.semibold)).foregroundStyle(theme.text2).accessibilityLabel("Chief of Staff") }
                        }
                    } detail: {
                        Text(([words.machine].compactMap { $0 } + words.place).joined(separator: " · ")).font(.ah(.caption)).foregroundStyle(theme.muted)
                    }
                    // Always there, said or not: what a session does changes no row's height.
                    (words.said(theme) ?? Text(verbatim: " ")).font(.ah(.callout)).foregroundStyle(theme.muted)
                }
                .lineLimit(1)
                Spacer(minLength: MacSpace.m)
                if let from { DeviceMark(name: from) }
                if row.dto.unsent > 0 {
                    Text("\(row.dto.unsent) not confirmed").font(.ah(.caption).weight(.rests)).foregroundStyle(theme.danger).fixedSize()
                } else if row.dto.queued > 0 {
                    Text("\(row.dto.queued) queued").font(.ah(.caption)).foregroundStyle(theme.muted).fixedSize()
                }
                if let files = words.files { Text(files).font(.ah(.caption)).foregroundStyle(theme.muted).fixedSize().help("Changes not committed") }
                if row.dto.pinned { PinMark(color: theme.muted) }
                if row.word != .working {
                    Elapsed(seconds: row.lastActive, short: true).font(.ah(.caption).monospacedDigit()).foregroundStyle(theme.muted).fixedSize()
                }
                // Nothing to mark, nothing there: the time ends where the others' marks do.
                let evident = row.word.isSaid(under: heading)
                if row.word != .idle, !words.told, !evident || row.word == .working { MacStatusMark(row: row, evident: evident, list: true) }
            }
            .padding(.horizontal, MacSpace.l)
            .frame(minHeight: 48)
            .background { if lit { Self.lit(theme) } }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .ahHover(mac: MacInboxRow.shape)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(words.spoken)
        .accessibilityIdentifier("session:\(row.title)")
        .accessibilityAddTraits(.isButton)
    }

    /// The keyboard's row: a neutral tint, as every selection is.
    @MainActor static func lit(_ theme: Theme) -> some View {
        shape.fill(theme.text.opacity(0.09))
    }

    static let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
    /// Where the page's words start: its marks hang left of this edge.
    static let edge: CGFloat = MacSpace.l + 22 + 10
    @MainActor static func rule(_ theme: Theme) -> some View {
        Rectangle().fill(theme.text.opacity(0.1)).frame(height: 0.5).padding(.leading, edge).padding(.trailing, MacSpace.l)
    }
}
/// A list of the Mac's as wide as it reads, in the middle of a wide window, as the Inbox's is.
struct MacListColumn: ViewModifier {
    @State private var width: CGFloat = 0
    func body(content: Content) -> some View {
        content
            .environment(\.defaultMinListRowHeight, 0)
            .contentMargins(.horizontal, max(MacSpace.l, (width - 920) / 2), for: .scrollContent)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
    }
}

/// A row that brings its own height and inset.
struct MacSearchPlace: ViewModifier {
    func body(content: Content) -> some View {
        content.listRowInsets(EdgeInsets()).listRowBackground(Color.clear).listRowSeparator(.hidden)
    }
}

/// A name on one line, and what tells it from the others (its project, what was asked) in the room it leaves: only
/// while a few words of that fit. Beside a long name it was one cut letter.
struct MacNamed<Name: View, Detail: View>: View {
    let spacing: CGFloat
    @ViewBuilder let name: Name
    @ViewBuilder let detail: Detail

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: spacing) { name.fixedSize(); detail.frame(idealWidth: 64, alignment: .leading) }
            // Still there for VoiceOver.
            HStack(alignment: .firstTextBaseline, spacing: 0) { name; detail.frame(width: 0).clipped() }
        }
    }
}

/// A past conversation or a note on one line, on the same edges as the sessions over it.
struct MacSearchRow<Mark: View>: View {
    let title: String
    let detail: String
    let at: Double?
    var pinned = false
    /// The keyboard's row.
    var lit = false
    let open: () -> Void
    @ViewBuilder let mark: Mark
    @Environment(\.theme) private var theme

    var body: some View {
        Button(action: open) {
            HStack(spacing: 10) {
                mark.frame(width: 22)
                if pinned { Image(systemName: "pin.fill").font(.system(size: 10)).foregroundStyle(theme.muted).accessibilityLabel("Pinned") }
                MacNamed(spacing: 10) { Text(title).font(.ah(.body)).foregroundStyle(theme.text) } detail: { Text(detail).font(.ah(.caption)).foregroundStyle(theme.muted) }
                Spacer(minLength: MacSpace.m)
                if let at { Elapsed(seconds: at, short: true).font(.ah(.caption).monospacedDigit()).foregroundStyle(theme.muted).fixedSize() }
            }
            .lineLimit(1)
            .padding(.horizontal, MacSpace.l)
            .frame(minHeight: 36)
            .background { if lit { MacInboxRow.lit(theme) } }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .ahHover(mac: MacInboxRow.shape)
        .modifier(MacSearchPlace())
    }
}
#endif
