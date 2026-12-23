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
    /// The rows' order while the pointer moves over them (`HeldOrder`).
    @State private var heldOrder: [String]?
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
        let order = groups.flatMap { $0.rows.map(\.key) }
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
                elsewhere
                needsYou(sections)
                if let notices = hub.notices, let jobs {
                    NoticesSection(notices: notices, model: jobs) { uid in
                        hub.rows.first { $0.dto.uid == uid }.map { row in { scene.open(row.key) } }
                    }
                }
                ForEach(groups, id: \.title) { group in list(group, sections: sections) }
                if hub.awaitingState {
                    ForEach(0..<3, id: \.self) { index in SessionRowPlaceholder(title: [0.62, 0.45, 0.7][index]).modifier(Plain()) }
                } else if hub.rows.isEmpty {
                    empty
                } else {
                    if inbox.isEmpty, sections.waiting.isEmpty, sections.reviews.isEmpty, hub.jobDecisions.isEmpty, hub.interruptedIncidents.isEmpty {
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
            .listSectionSpacing(MacSpace.l)
            .contentMargins(.horizontal, max(MacSpace.l, (width - Self.measure) / 2), for: .scrollContent)
            .contentMargins(.top, MacSpace.s, for: .scrollContent)
            .contentMargins(.bottom, MacSpace.xl, for: .scrollContent)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            .onContinuousHover { phase in
                if case .active = phase { hold(order) } else { letGo() }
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
                let keys = order + (quietShown ? inbox.quiet.map(\.key) : [])
                switch InboxKeyNav.action(for: key, command: press.modifiers.contains(.command)) {
                case .up, .down:
                    move(keys, by: key == .up ? -1 : 1, proxy)
                    return .handled
                case .open:
                    guard let keyRow, keys.contains(keyRow) else { return .ignored }
                    scene.openClicked(keyRow)
                    return .handled
                case .terminate:
                    guard let keyRow, keys.contains(keyRow) else { return .ignored }
                    scene.sheet = .confirmTerminate(keyRow)
                    return .handled
                case nil: return .ignored
                }
            }
            #if DEBUG
            // `cmd:inbox-key:down` / `up` in the debug route hook: the arrow keys' move, for a snapshot.
            .onReceive(NotificationCenter.default.publisher(for: Notification.Name("dev.ealush.ah.debug.inboxKey"))) { note in
                move(order + (quietShown ? inbox.quiet.map(\.key) : []), by: (note.object as? String) == "up" ? -1 : 1, proxy)
            }
            #endif
        }
        .animation(reduceMotion ? nil : .snappy(duration: 0.22), value: order)
        .animation(reduceMotion ? nil : .snappy(duration: 0.22), value: sections.waiting.map(\.key))
        .animation(reduceMotion ? nil : .snappy(duration: 0.18), value: quietShown)
        .ahPage(project?.title ?? "Inbox")
        .toolbar(.hidden, for: .navigationBar)
        .scrollEdgeEffectHidden(true, for: .top)
        .onAppear {
            if jobs == nil { jobs = JobsModel(api: hub.api) }
            if interruptions == nil { interruptions = InterruptionsModel(api: hub.api) { [weak hub] in hub?.refresh() } }
        }
        .onChange(of: project) { portal.reset() }
        .onChange(of: scene.workspace.sidebarVisible) { quietOpen = nil }
    }

    // MARK: Parts

    /// Another device's place, on one quiet line.
    @ViewBuilder private var elsewhere: some View {
        if let (row, device) = scene.elsewhere {
            Button { scene.open(row.key) } label: {
                Label("Continue “\(row.title)” from \(device)", systemImage: "arrow.turn.down.right")
                    .font(.ah(.callout)).foregroundStyle(theme.text2).lineLimit(1)
                    .frame(maxWidth: .infinity, minHeight: MacSidebar.row, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("continue-from-device")
            .modifier(Plain())
        }
    }

    @ViewBuilder private func needsYou(_ inbox: InboxSections) -> some View {
        let decisions = hub.jobDecisions, interrupted = hub.interruptedIncidents
        let count = inbox.waiting.count + inbox.reviews.count + decisions.count + interrupted.count
        if count > 0 {
            Section {
                heading("Needs you", count)
                if let interruptions {
                    ForEach(interrupted) { incident in
                        InterruptedCard(incident: incident, model: interruptions) { row in scene.open(row.id) }.modifier(MacCard())
                    }
                }
                ForEach(inbox.waiting) { row in AskCard(row: row, scene: scene, hub: hub).modifier(MacCard()) }
                if let jobs {
                    ForEach(decisions, id: \.runId) { decision in JobDecisionCard(decision: decision, model: jobs).modifier(MacCard()) }
                }
                ForEach(inbox.reviews, id: \.self) { alert in
                    Button { scene.openReview(ReviewRoute(stack: alert.stackId, pr: alert.pr)) } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(alert.said).font(.ah(.body).weight(.semibold)).foregroundStyle(theme.text)
                            Text("\(alert.stackTitle) · #\(String(alert.pr)) \(alert.title)").font(.ah(.caption)).foregroundStyle(theme.text2).lineLimit(1)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .decisionCard()
                    .modifier(MacCard())
                }
            }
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
            ForEach(group.rows) { row in
                MacInboxRow(row: row, multiHost: hub.multiHost, shownSpace: scene.app.preferences.inboxGrouping == .project ? group.title : scene.shownInboxProject?.name, workers: sections.workers[row.key] ?? [], lit: keyRow == row.key) { scene.openClicked(row.key) }
                    .contextMenu { SessionRowMenu(row: row, scene: scene, hub: hub) }
                    .sessionSwipes(row: row, scene: scene, hub: hub)
                    .modifier(Plain())
            }
        }
    }

    private func quiet(_ rows: [SessionRow], open: Bool) -> some View {
        Section {
            Button { quietOpen = !open } label: {
                HStack(spacing: MacSpace.s) {
                    Image(systemName: "chevron.forward").font(.system(size: 10, weight: .semibold))
                        .rotationEffect(.degrees(open ? 90 : 0))
                        .frame(width: 18)
                    Text("\(rows.count) quiet").font(.ah(.callout))
                    Spacer(minLength: 0)
                }
                .foregroundStyle(theme.muted)
                .frame(height: MacSidebar.row)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .ahHover()
            .accessibilityLabel("\(rows.count) quiet session\(rows.count == 1 ? "" : "s")")
            .accessibilityValue(open ? "Expanded" : "Collapsed")
            .accessibilityIdentifier("inbox-quiet")
            .modifier(Plain())
            if open {
                ForEach(rows) { row in
                    Button { scene.openClicked(row.key) } label: { MacSessionRow(row: row, section: "", multiHost: hub.multiHost, isOpen: false, when: true) }
                        .buttonStyle(.plain)
                        .padding(.horizontal, MacSpace.s)
                        .background { if keyRow == row.key { MacInboxRow.lit(theme) } }
                        .ahHover(mac: RoundedRectangle(cornerRadius: 8, style: .continuous))
                        .padding(.horizontal, -MacSpace.s)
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
        HStack(spacing: 6) {
            Text(title).font(.ah(.callout).weight(.semibold)).foregroundStyle(theme.text2)
            if let count { Text("\(count)").font(.ah(.callout)).foregroundStyle(theme.muted).monospacedDigit() }
        }
        .padding(.bottom, 6)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
        .modifier(Plain())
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

/// What needs you, on the Mac: its card at the page's measure, one under another.
private struct MacCard: ViewModifier {
    func body(content: Content) -> some View {
        // In a stack of its own, so the card's own row insets (set inside it) aren't the row's.
        VStack(spacing: 0) { content }
            .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: MacSpace.m, trailing: 0))
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
    }
}

/// A session with news, on the Mac's Inbox: its name and project, the last thing said, and its one
/// mark at the end.
struct MacInboxRow: View {
    let row: SessionRow
    let multiHost: Bool
    let shownSpace: String?
    var workers: [SessionRow] = []
    var lit = false
    let open: () -> Void
    @Environment(\.theme) private var theme

    var body: some View {
        let words = SessionRowView(row: row, multiHost: multiHost, shownSpace: shownSpace) {}
        Button(action: open) {
            HStack(spacing: MacSpace.m) {
                AgentMark(agent: row.dto.agent, size: 28)
                VStack(alignment: .leading, spacing: MacSpace.line) {
                    HStack(spacing: 6) {
                        Text(row.title).font(.ah(.body).weight(row.dto.status.unseen ? .semibold : .regular)).foregroundStyle(theme.text).layoutPriority(1)
                        Text(words.place.joined(separator: " · ")).font(.ah(.caption)).foregroundStyle(theme.muted)
                    }
                    if let said { Text(said).font(.ah(.callout)).foregroundStyle(theme.muted) }
                }
                .lineLimit(1)
                Spacer(minLength: MacSpace.m)
                if row.dto.unsent > 0 {
                    Text("\(row.dto.unsent) not sent").font(.ah(.caption).weight(.medium)).foregroundStyle(theme.danger).fixedSize()
                } else if row.dto.queued > 0 {
                    Text("\(row.dto.queued) queued").font(.ah(.caption)).foregroundStyle(theme.muted).fixedSize()
                }
                if row.word != .working {
                    Elapsed(seconds: row.lastActive, short: true).font(.ah(.caption).monospacedDigit()).foregroundStyle(theme.muted).fixedSize()
                }
                MacStatusMark(row: row)
            }
            .padding(.horizontal, MacSpace.s)
            .frame(minHeight: 52)
            .background { if lit { Self.lit(theme) } }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .ahHover(mac: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(words.spoken)
        .accessibilityIdentifier("session:\(row.title)")
        .accessibilityAddTraits(.isButton)
        // The mark on the page's left edge, the highlight reaching past it.
        .padding(.horizontal, -MacSpace.s)
    }

    /// The last thing said in it, and how a Chief of Staff's workers are doing.
    private var said: String? {
        let team = workers.isEmpty ? nil : "\(workers.count) worker\(workers.count == 1 ? "" : "s"), \(workers.filter { $0.word == .working }.count) working"
        let line = [team, SessionSnippet.line(row.dto)].compactMap { $0 }.joined(separator: " · ")
        return line.isEmpty ? nil : line
    }

    /// The keyboard's row: a neutral tint, as every selection is.
    @MainActor static func lit(_ theme: Theme) -> some View {
        RoundedRectangle(cornerRadius: 8, style: .continuous).fill(theme.text.opacity(0.09))
    }
}
#endif
