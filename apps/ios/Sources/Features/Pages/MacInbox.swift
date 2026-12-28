#if targetEnvironment(macCatalyst)
import SwiftUI

/// The Mac's Inbox: what needs you, what's held up, what's working and what finished unseen, in one
/// column. The sidebar lists every session, so the rest is one closed row here; open where the
/// sidebar is hidden. Its title, what it shows and New are in the window's bar.
struct MacInbox: View {
    @Bindable var scene: SceneModel
    let hub: HubStore
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var jobs: JobsModel?
    @State private var interruptions: InterruptionsModel?
    @State private var portal = SpacePortalModel()
    @State private var width: CGFloat = 0
    /// Opened or closed by hand; nil goes by the sidebar.
    @State private var quietOpen: Bool?
    @State private var keyRow: String?
    /// The requests opened by hand, besides the first.
    @State private var opened: Set<String> = []
    /// Every finished one, not just the three newest.
    @State private var allFinished = false
    /// The rows' order while the pointer moves over them (`HeldOrder`).
    @State private var heldOrder: [String]?
    /// The requests' order, and with it which one is open, held while the page is on screen: you read one
    /// with the pointer somewhere else, then go and click.
    @State private var standing = StandingOrder()
    @State private var here = false
    /// Each request as it was when it came: one that has ended over an open one is still drawn.
    @State private var seen: [String: Seen] = [:]
    @State private var lastMove = Date.distantPast
    @State private var release: Task<Void, Never>?

    /// A list's measure: past it, a row's name and its state are too far apart to read as one.
    private static let measure: CGFloat = 920

    var body: some View {
        let project = scene.shownInboxProject
        let sections = hub.inbox(narrow: false, project: project)
        let inbox = InboxAttention(sections)
        let quietShown = quietOpen ?? !scene.workspace.sidebarVisible
        let groups = groups(inbox)
        // Narrowed, only what belongs to that Space, of every kind: the sidebar counts the rest.
        let all = hub.needs, waits = all.narrowed(to: project)
        let elsewhere = project != nil && waits.count == 0 ? SpaceNeeds.elsewhere(all.count) : nil
        let requests = requests(sections, waits)
        let drawn = drawn(requests), cards = cards(requests), live = Set(requests.map(\.id))
        let folded = drawn.filter { live.contains($0.id) && !isOpen($0, among: cards) }.map(\.id)
        let order = groups.flatMap { shown($0).map(\.key) }
        ScrollViewReader { proxy in
            List {
                if !scene.workspace.sidebarVisible {
                    // With the sidebar on screen, it says these.
                    ConnectionBanner(phase: hub.phase, lastUpdated: hub.lastUpdated, cached: hub.showingCached) { hub.resync() }.modifier(Plain())
                    HostBehindBanner(hub: hub).modifier(Plain())
                }
                if let space = project.flatMap({ $0.isOutside ? nil : $0 }) {
                    SpaceChiefStrip(scene: scene, hub: hub, project: space, portal: portal)
                }
                needsYou(sections, drawn, live: live, cards: cards)
                // With the sidebar hidden, nothing else says so.
                if let project, let elsewhere {
                    NeedsElsewhere(words: "Nothing needs you in \(project.title). \(elsewhere).") { scene.inboxProject = nil }.modifier(Plain())
                }
                if let notices = waits.notices, let jobs {
                    NoticesSection(notices: notices, model: jobs) { uid in
                        hub.rows.first { $0.dto.uid == uid }.map { row in { scene.open(row.key) } }
                    }
                }
                ForEach(groups, id: \.title) { group in list(group, sections: sections) }
                if hub.awaitingState {
                    ForEach(0..<3, id: \.self) { index in SessionRowPlaceholder(title: [0.62, 0.45, 0.7][index]).modifier(Plain()) }
                } else if hub.unreached {
                    NotConnected(scene: scene).modifier(Plain())
                } else if hub.rows.isEmpty {
                    empty
                } else {
                    if inbox.isEmpty, waits.count == 0, elsewhere == nil {
                        Text(project == nil ? "Nothing needs you." : "Nothing needs you in \(project?.title ?? "").")
                            .font(.ah(.callout)).foregroundStyle(theme.muted)
                            .padding(.top, MacSpace.l)
                            .modifier(Plain())
                    }
                    if !inbox.quiet.isEmpty { quiet(inbox.quiet, open: quietShown) }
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
            .onContinuousHover { phase in
                if case .active = phase { hold(order) } else { letGo() }
            }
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
                let keys = folded + order + (quietShown ? inbox.quiet.map(\.key) : [])
                switch InboxKeyNav.action(for: key, command: press.modifiers.contains(.command)) {
                case .up, .down:
                    move(keys, by: key == .up ? -1 : 1, proxy)
                    return .handled
                case .open:
                    guard let keyRow, keys.contains(keyRow) else { return .ignored }
                    if folded.contains(keyRow) { opened.insert(keyRow) } else { scene.openClicked(keyRow) }
                    return .handled
                case .terminate:
                    guard let keyRow, keys.contains(keyRow), hub.row(keyRow) != nil else { return .ignored }
                    scene.sheet = .confirmTerminate(keyRow)
                    return .handled
                case nil: return .ignored
                }
            }
            #if DEBUG
            // `cmd:inbox-key:down` / `up` in the debug route hook: the arrow keys' move, for a snapshot.
            .onReceive(NotificationCenter.default.publisher(for: Notification.Name("dev.ealush.ah.debug.inboxKey"))) { note in
                move(folded + order + (quietShown ? inbox.quiet.map(\.key) : []), by: (note.object as? String) == "up" ? -1 : 1, proxy)
            }
            #endif
        }
        .animation(reduceMotion ? nil : .snappy(duration: 0.22), value: order)
        .animation(reduceMotion ? nil : .snappy(duration: 0.22), value: requests.map(\.id))
        .animation(reduceMotion ? nil : .snappy(duration: 0.18), value: quietShown)
        .ahPage(project?.title ?? "Inbox")
        .toolbar(.hidden, for: .navigationBar)
        .scrollEdgeEffectHidden(true, for: .top)
        .onChange(of: requests.map(\.id), initial: true) { openAsked(requests) }
        .onChange(of: scene.askedAbout) { openAsked(requests) }
        .onAppear {
            if jobs == nil { jobs = hub.decisions }
            if interruptions == nil { interruptions = InterruptionsModel(api: hub.api) { [weak hub] in hub?.refresh() } }
        }
        .onChange(of: project) { portal.reset() }
        .onChange(of: scene.workspace.sidebarVisible) { quietOpen = nil }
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

    private func requests(_ inbox: InboxSections, _ waits: SpaceNeeds) -> [Request] {
        (interruptions == nil ? [] : waits.interrupted.map(Request.interrupted))
            + inbox.waiting.map(Request.ask)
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
    @ViewBuilder private func needsYou(_ inbox: InboxSections, _ requests: [Request], live: Set<String>, cards: Set<String>) -> some View {
        if !live.isEmpty || !inbox.reviews.isEmpty {
            Section {
                heading("Needs you", requests.filter { live.contains($0.id) && asks($0) }.count + inbox.reviews.count)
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
                    .opacity(ended ? 0.4 : 1).disabled(ended).accessibilityHidden(ended)
                }
                ForEach(inbox.reviews, id: \.self) { alert in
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
        let lit = keyRow == request.id, open = { _ = opened.insert(request.id) }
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

    private struct Group {
        let title: String
        let rows: [SessionRow]
    }

    /// The rows above the quiet ones as they're drawn: by how they stand, or by Space.
    private func groups(_ inbox: InboxAttention) -> [Group] {
        let held = heldOrder
        func inOrder(_ rows: [SessionRow]) -> [SessionRow] {
            let byKey = Dictionary(rows.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
            return HeldOrder.rows(rows.map(\.key), held: held).compactMap { byKey[$0] }
        }
        let all: [Group]
        if scene.app.preferences.inboxGrouping == .project {
            all = scene.sidebarSections.map { section in
                let here = Set(section.rows.map(\.key))
                return Group(title: section.id, rows: inOrder(inbox.shown.filter { here.contains($0.key) }))
            }
        } else {
            all = [Group(title: "Held up", rows: inOrder(inbox.held)), Group(title: "Working", rows: inOrder(inbox.working)), Group(title: "Finished", rows: inOrder(inbox.finished))]
        }
        return all.filter { !$0.rows.isEmpty }
    }

    private func list(_ group: Group, sections: InboxSections) -> some View {
        Section {
            heading(group.title, group.rows.count)
            ForEach(shown(group)) { row in
                MacInboxRow(row: row, multiHost: hub.multiHost, shownSpace: scene.app.preferences.inboxGrouping == .project ? group.title : scene.shownInboxProject?.name, workers: sections.teams[row.key] ?? [], lit: keyRow == row.key, from: scene.from(row), heading: scene.app.preferences.inboxGrouping == .project ? nil : group.title) { scene.openClicked(row.key) }
                    .contextMenu { SessionRowMenu(row: row, scene: scene, hub: hub) }
                    .sessionSwipes(row: row, scene: scene, hub: hub)
                    .modifier(Plain())
            }
            let more = group.rows.count - shown(group).count
            if more > 0 {
                Button { allFinished = true } label: {
                    Text("\(more) more").font(.ah(.callout)).foregroundStyle(theme.muted)
                        .padding(.leading, MacInboxRow.edge)
                        .frame(maxWidth: .infinity, minHeight: MacSidebar.row, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .ahHover(mac: MacInboxRow.shape)
                .accessibilityLabel("\(more) more finished")
                .modifier(Plain())
            }
        }
    }

    /// The three that finished last; the rest are a click away.
    private func shown(_ group: Group) -> [SessionRow] {
        group.title == "Finished" && !allFinished && group.rows.count > 4 ? Array(group.rows.prefix(3)) : group.rows
    }

    private func quiet(_ rows: [SessionRow], open: Bool) -> some View {
        Section {
            Button { quietOpen = !open } label: {
                HStack(spacing: 10) {
                    Image(systemName: "chevron.forward").font(.system(size: 10, weight: .semibold))
                        .rotationEffect(.degrees(open ? 90 : 0))
                        .frame(width: 22)
                    Text("\(rows.count) quiet").font(.ah(.callout))
                    Spacer(minLength: 0)
                }
                .foregroundStyle(theme.muted)
                .padding(.horizontal, MacSpace.l)
                .frame(height: MacSidebar.row)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .ahHover(mac: MacInboxRow.shape)
            .accessibilityLabel("\(rows.count) quiet session\(rows.count == 1 ? "" : "s")")
            .accessibilityValue(open ? "Expanded" : "Collapsed")
            .accessibilityIdentifier("inbox-quiet")
            .modifier(Plain())
            if open {
                ForEach(rows) { row in
                    Button { scene.openClicked(row.key) } label: { MacSessionRow(row: row, section: "", multiHost: hub.multiHost, isOpen: false, when: true, from: scene.from(row)) }
                        .buttonStyle(.plain)
                        .padding(.horizontal, MacSpace.l)
                        .background { if keyRow == row.key { MacInboxRow.lit(theme) } }
                        .ahHover(mac: MacInboxRow.shape)
                        .contextMenu { SessionRowMenu(row: row, scene: scene, hub: hub) }
                        .sessionSwipes(row: row, scene: scene, hub: hub)
                        .modifier(Plain())
                }
            }
        }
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

    /// A row, not the list's own header: those stick over what scrolls under them, off the measure.
    private func heading(_ title: String, _ count: Int?) -> some View {
        MacInboxHeading(title: title, count: count)
    }

    // MARK: Behavior

    private func move(_ keys: [String], by step: Int, _ proxy: ScrollViewProxy) {
        keyRow = InboxKeyNav.moved(keys, from: keyRow, by: step)
        if let keyRow { proxy.scrollTo(keyRow) }
    }

    /// Held while the pointer moves, and a moment after: one left resting on the page doesn't keep
    /// what's new from its place.
    private func hold(_ order: [String]) {
        lastMove = .now
        guard release == nil else { return }
        heldOrder = order
        release = Task {
            while !Task.isCancelled, Date.now.timeIntervalSince(lastMove) < 1.5 { try? await Task.sleep(for: .milliseconds(300)) }
            guard !Task.isCancelled else { return }
            letGo()
        }
    }

    private func letGo() {
        release?.cancel()
        release = nil
        heldOrder = nil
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

/// A session with news, on the Mac's Inbox: its name and project, the last thing said, and its one
/// mark at the end.
struct MacInboxRow: View {
    let row: SessionRow
    let multiHost: Bool
    let shownSpace: String?
    var workers: [SessionRow] = []
    var lit = false
    var from: String? = nil
    /// The group it's in, by how its sessions stand: what that says, its mark doesn't.
    var heading: String? = nil
    let open: () -> Void
    @Environment(\.theme) private var theme

    var body: some View {
        let words = SessionRowView(row: row, multiHost: multiHost, shownSpace: shownSpace) {}
        Button(action: open) {
            HStack(spacing: 10) {
                AgentMark(agent: row.dto.agent, size: 16, bare: true).frame(width: 22)
                VStack(alignment: .leading, spacing: MacSpace.line) {
                    MacNamed(spacing: 6) {
                        Text(row.title).font(.ah(.body).weight(row.dto.status.unseen ? .semibold : .regular)).foregroundStyle(theme.text)
                    } detail: {
                        Text(([words.machine].compactMap { $0 } + words.place).joined(separator: " · ")).font(.ah(.caption)).foregroundStyle(theme.muted)
                    }
                    if let said { Text(said).font(.ah(.callout)).foregroundStyle(theme.muted) }
                }
                .lineLimit(1)
                Spacer(minLength: MacSpace.m)
                if let from { DeviceMark(name: from) }
                if row.dto.unsent > 0 {
                    Text("\(row.dto.unsent) not confirmed").font(.ah(.caption).weight(.rests)).foregroundStyle(theme.danger).fixedSize()
                } else if row.dto.queued > 0 {
                    Text("\(row.dto.queued) queued").font(.ah(.caption)).foregroundStyle(theme.muted).fixedSize()
                }
                if row.word != .working {
                    Elapsed(seconds: row.lastActive, short: true).font(.ah(.caption).monospacedDigit()).foregroundStyle(theme.muted).fixedSize()
                }
                // Nothing to mark, nothing there: the time ends where the others' marks do.
                let evident = row.word.isSaid(under: heading)
                if row.word != .idle, !evident || row.word == .working { MacStatusMark(row: row, evident: evident) }
            }
            .padding(.horizontal, MacSpace.l)
            .frame(minHeight: said == nil ? 36 : 48)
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

    /// The last thing said in it, and how a Chief of Staff's workers are doing.
    private var said: String? {
        let team = workers.isEmpty ? nil : "\(workers.count) worker\(workers.count == 1 ? "" : "s"), \(workers.atWork) working"
        let line = [team, SessionSnippet.line(row.dto)].compactMap { $0 }.joined(separator: " · ")
        return line.isEmpty ? nil : line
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
