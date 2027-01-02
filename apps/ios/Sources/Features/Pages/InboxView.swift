import SwiftUI

/// The Inbox (`apps/server/web/Inbox.tsx`): who needs you first, with one-tap safe answers; then the
/// pinned sessions, the Chiefs with their workers and the rest, each where it always stands. Its search opens every session and
/// History in their place, and what was said in them: on an iPad over the title, out of sight
/// until the list is pulled down. A phone's is the tab bar's own Search tab (`SearchPage`).
struct InboxView: View {
    @Bindable var scene: SceneModel
    let hub: HubStore
    @Bindable var search: SearchModel
    @FocusState private var searchFocused: Bool
    /// Where the search field is on screen (a list's rows don't see its named spaces), so a tap
    /// anywhere else folds the keyboard. Held on `InboxScrolled` (non-observable), not `@State`:
    /// it changes on every frame of a scroll while the search row moves.
    @Environment(\.theme.inRow) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    /// "Focus the session list" (⌃⇧0) on a phone, whose session list this is.
    @FocusState private var listFocused: Bool
    /// Answers the host's job decisions from their cards.
    @State private var jobs: JobsModel?
    /// The interrupted cards' Restore and Dismiss (`interruptions`).
    @State private var interruptions: InterruptionsModel?
    /// Outside agents waiting to join this host (`externalAgents`).
    @State private var outside: OutsideAgentsModel?
    @State private var standing = InboxStanding()
    /// The notes instead of the sessions: a tap apart, so a note isn't under every session.
    private var showsNotes: Bool { scene.inboxShowsNotes }
    /// Space Portal state (Chief adoption, its wakes, promoting a note).
    @State private var portal = SpacePortalModel()
    /// Whether the search is folded away (not to be tapped or read out), and how far its row is
    /// tucked under the bar (0: all of it shows): kept where a scroll's every frame changes
    /// nothing drawn. The fold itself is drawn as the list scrolls (`FoldingSearch`).
    @State private var fold = SearchFold()
    @State private var scrolled = InboxScrolled()
    @State private var searchRow: CGFloat = 52
    /// Where the bar ends over the list: the search folds as it goes under it.
    @State private var barEnd: CGFloat = 0
    @State private var listEnd: CGFloat = 0
    /// The title's line and a filtered list's heading: out of sight both, the bar says what's shown.
    @State private var titleSeen = true
    @State private var headingSeen = false
    /// The search is to be tucked away once the list has its size (on arrival, a new Space).
    @State private var tuckPending = true
    /// What stands still while it's looked at.
    private var page: SteadyPage { scene.inboxPage }
    private var sidebarBeside: Bool { scene.sidebarBesideInbox }

    /// "6 older": the sessions nobody has been in for a day, one row until it's opened. One of them that starts
    /// to work stays there, and the row says so.
    @ViewBuilder private func olderRow(_ rows: [SessionRow], open: Bool) -> some View {
        let words = InboxSections.older(rows, open: open)
        if scene.narrow {
            olderButton(words, open: open) { CardHeading(title: words, open: open) }.cardHeading()
        } else {
            olderButton(words, open: open) {
                HStack(spacing: 8) {
                    Text(words).font(.ah(.footnote).weight(.semibold)).foregroundStyle(theme.text2)
                    Image(systemName: "chevron.right")
                        .font(.ah(.caption2).weight(.semibold))
                        .foregroundStyle(theme.faint)
                        .rotationEffect(.degrees(open ? 90 : 0))
                    Spacer(minLength: 0)
                }
                .frame(minHeight: Self.quietRowHeight)
            }
            .inboxHeading()
        }
    }

    private func olderButton(_ words: String, open: Bool, @ViewBuilder label: () -> some View) -> some View {
        Button {
            guard Optional(page.still.moves).takesTap else { return }
            Haptics.selection()
            withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) { scene.app.preferences.olderOpen = !open }
        } label: {
            // A finger's height where the words are lower than that.
            label().contentShape(Rectangle().inset(by: scene.narrow ? -12 : 0))
        }
        .buttonStyle(.plain)
        .ahHover()
        .accessibilityLabel(words)
        .accessibilityValue(open ? "Expanded" : "Collapsed")
        .accessibilityIdentifier("inbox-older")
        .textCase(nil)
    }

    /// The lists, each session where it always stands, one under another or in the session list's blocks, as the
    /// setting asks; or, filtered, those alone.
    @ViewBuilder private func lists(_ lists: InboxSections, space: String?, project: InboxProject?, needs: SpaceNeeds) -> some View {
        if let pick = page.pick {
            AhSection {
                group(lists.rows(of: pick), on: "picked", inbox: lists, space: space, heading: pick.standing.title, teams: false)
            } header: {
                FilterHeading(standing: pick.standing, shown: lists.counted(of: pick)) { filter(nil) }
                    .modifier(InSight(from: barEnd, to: listEnd) { headingSeen = $0 })
            }
            .flatSection()
        } else if scene.app.preferences.inboxGrouping == .project {
            SessionBlocks(scene: scene, hub: hub, sections: scene.sidebarSections(of: lists.listed.filter { project?.holds($0) ?? true }), needs: needs, notes: [])
        } else {
            // They stand first, and each has its pin.
            if !lists.pinned.isEmpty { section("Pinned", lists.pinned, on: "pinned", inbox: lists, space: space, headed: false) }
            // No heading over the Chiefs: the badge on the row says it. After what's pinned, a card's
            // own step from it; first, the room a headless card keeps from what's over the list.
            if !lists.chiefs.isEmpty { section("Chiefs", lists.chiefs, on: "chiefs", inbox: lists, space: space, headed: false, lead: lists.pinned.isEmpty ? 24 : InboxView.cardStep, label: "Chiefs") }
            if !lists.rest.isEmpty { section("Sessions", lists.rest, on: "sessions", inbox: lists, space: space) }
            if !lists.older.isEmpty {
                let open = scene.app.preferences.olderOpen
                AhSection {
                    if open { group(lists.older, on: "older", inbox: lists, space: space) }
                } header: {
                    olderRow(lists.older, open: open)
                }
                .flatSection()
                #if !targetEnvironment(macCatalyst)
                // A finger's height is its own air: with the list's too, it stood further off than a heading.
                .listSectionSpacing(0)
                #endif
            }
        }
    }

    /// Beside the sidebar: only those at work, each with what it does now.
    private func atWork(_ rows: [SessionRow], space: String?) -> some View {
        AhSection {
            if rows.isEmpty {
                Text("Nothing is working.").font(.ah(.subheadline)).foregroundStyle(theme.said).inboxHeading()
                    .accessibilityIdentifier("inbox-none-working")
            } else {
                let shown = InboxCardRow.rows(rows, on: "working", workers: [:])
                ForEach(shown) { item in sessionLink(item.row, space: space, heading: "Working", atWork: true).inboxRow(item.place) }
            }
        } header: {
            InboxHeading(title: "Working now", count: rows.isEmpty ? nil : rows.count)
        }
        .flatSection()
    }

    /// Among the sessions as they are at the press: the menu stays as it opened.
    private func filter(_ standing: Standing?) {
        let now = hub.inbox(narrow: scene.narrow, project: scene.shownInboxProject, order: scene.app.preferences.sessionOrder, older: page.older)
        withAnimation(reduceMotion ? nil : .snappy(duration: 0.25)) { page.choose(standing, of: now) }
    }

    /// Not `headed`: what its rows carry (a pin, the "Chief" badge) says what its heading would, and
    /// `label` is what a screen reader hears the group called. `lead` is the room over its first card.
    @ViewBuilder private func section(_ title: String, _ rows: [SessionRow], on name: String, inbox: InboxSections, space: String?, headed: Bool = true, lead: CGFloat = 24, label: String? = nil) -> some View {
        if headed {
            AhSection {
                group(rows, on: name, inbox: inbox, space: space, heading: title)
            } header: {
                InboxHeading(title: title)
            }
            .flatSection()
        } else {
            AhSection {
                InboxLead(height: lead)
                group(rows, on: name, inbox: inbox, space: space, heading: title)
            }
            .flatSection()
            .groupLabel(label)
        }
    }

    /// A group's sessions, on cards: a Chief with its workers has one of its own.
    @ViewBuilder private func group(_ rows: [SessionRow], on name: String, inbox: InboxSections, space: String?, heading: String? = nil, teams: Bool = true) -> some View {
        let shown = InboxCardRow.rows(rows, on: name, workers: teams ? inbox.workers : [:], opened: Set(scene.app.preferences.openTeams), apart: scene.standsOnCards && teams)
        ForEach(shown) { item in
            switch item.part {
            case .session: sessionLink(item.row, space: space, leads: item.place.joins, heading: heading).inboxRow(item.place)
            case .worker(let chief): sessionLink(item.row, space: space, under: chief).modifier(UnderNames()).inboxRow(item.place)
            case .team(let workers, let open): TeamLine(scene: scene, chief: item.row, workers: workers, open: open).modifier(UnderNames()).inboxRow(item.place)
            case .gap: CardGap()
            // A Space's Chiefs alone have one (`SpaceChiefCards`).
            case .box, .adopt: EmptyView()
            }
        }
    }

    private func sessionLink(_ row: SessionRow, space: String?, leads: Bool = false, under: SessionRow? = nil, heading: String? = nil, atWork: Bool = false) -> some View {
        SessionRowView(row: row, multiHost: hub.multiHost, shownSpace: space, openOn: scene.openElsewhere(row.key), leads: leads, under: under, elsewhere: under == nil ? row.chief(among: hub.rows)?.title : nil, heading: heading, atWork: atWork) { [moves = page.still.moves] in if Optional(moves).takesTap { scene.openClicked(row.key) } }
            .equatable()
            .contextMenu { SessionRowMenu(row: row, scene: scene, hub: hub) }
            .sessionSwipes(row: row, scene: scene, hub: hub)
    }

    #if targetEnvironment(macCatalyst)
    /// The search in the page, a Mac's while its sidebar is hidden.
    private var macSearchField: some View {
        MacSearchField(scene: scene, focused: $searchFocused)
            .padding(.horizontal, MacSpace.l)
            .modifier(MacSearchPlace())
            .id(InboxScroll.search)
    }

    private struct MacInboxBar: ViewModifier {
        func body(content: Content) -> some View {
            content.toolbar(.hidden, for: .navigationBar).scrollEdgeEffectHidden(true, for: .top)
        }
    }
    #endif

    var body: some View {
        let project = scene.shownInboxProject
        let inbox = hub.inbox(narrow: scene.narrow, project: project, order: scene.app.preferences.sessionOrder, older: page.older, boxed: sidebarBeside)
        // As they stand under a finger, and over a box you write in.
        let drawn = page.drawn(inbox, on: project, closed: hub.hidden)
        let rows = project.map { p in hub.rows.filter { p.holds($0) } } ?? hub.rows
        let notes = project.map { p in hub.notes(scene.notes.summaries, in: p) } ?? scene.notes.summaries
        // "Not in a Space" is a filter, not a Space: no portal of its own.
        let space = project.flatMap { $0.isOutside ? nil : $0 }
        // Narrowed, only what belongs to that Space, of every kind: the badge and the menu count the rest.
        let all = hub.needs, waits = all.narrowed(to: project)
        let decisions = waits.decisions
        // Sessions cut off together (a tmux stop, a restart).
        let interrupted = waits.interrupted
        // Nothing comes in over the lists while a finger is on them: it would take every row to another place.
        let outsideAsks = project == nil && hub.state(host: nil)?.supports("externalAgents") == true ? outside?.pending ?? [] : []
        let needs = NeedsYou.list(outside: outsideAsks, interrupted: interruptions == nil ? [] : interrupted, asks: inbox.waiting, decisions: jobs == nil ? [] : decisions, reviews: inbox.reviews).filter { page.still.lets($0.id) }
        let notices = waits.notices.flatMap { page.still.lets("notices") ? $0 : nil }
        // Sessions or notes, when there are notes to show (a Space can always have one).
        let switches = space != nil || !notes.isEmpty
        let showingNotes = showsNotes && switches
        // A phone's search is a tab of its own (`SearchPage`): nothing over the title to fold,
        // and the Inbox stays what needs you while it's open.
        let phone = scene.narrow
        let searching = scene.searchOpen && !phone
        // Its notes keep their own flat list.
        let cards = phone && !showingNotes
        // A Mac has one search field, the sidebar's: this one stands in for it while that's hidden.
        #if targetEnvironment(macCatalyst)
        let showsSearchField = searching && !scene.workspace.sidebarVisible
        #else
        // Nor does an iPad with its sidebar out.
        let showsSearchField = searching || !sidebarBeside
        #endif
        ScrollViewReader { proxy in
        List {
            Section {
                // Over the title, out of sight until the list is pulled down, as a chat app keeps
                // its search. Tapped, it opens: every session and History, then what was said. It
                // stays open (a session opened from it comes back to it) until Cancel.
                // Going up under the bar, it folds away (smaller, blurred, then gone): tucked, it
                // showed through the bar's glass whole.
                if !phone && showsSearchField {
                    #if targetEnvironment(macCatalyst)
                    macSearchField
                    #else
                    FoldingSearch(fold: fold, height: searchRow, barEnd: barEnd) {
                        AhSearchField(text: $search.query.q, prompt: "Sessions, history, what was said", focused: $searchFocused, onCancel: searching ? { closeSearch() } : nil)
                            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { frame in
                                scrolled.searchFrame = frame
                            }
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height in
                                if searchRow != height + 8 { searchRow = height + 8 }
                            }
                    }
                        .listRowInsets(EdgeInsets(top: 4, leading: Self.searchSide, bottom: 4, trailing: Self.searchSide))
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                        .id(InboxScroll.search)
                    #endif
                }
                // A Mac's title, what the Inbox shows and New are in its window's bar.
                #if !targetEnvironment(macCatalyst)
                // Sessions or notes on the title's line, and the filter.
                InboxTitleLine(
                    showsNotes: switches && !searching ? $scene.inboxShowsNotes : nil, sessions: sidebarBeside ? "Inbox" : "Sessions",
                    filter: sidebarBeside || searching || showingNotes || drawn.everyone.isEmpty ? nil : FilterButton(counts: inbox.counts, picked: page.pick?.standing) { filter($0) }
                ) {
                    InboxTitle(scene: scene, hub: hub, project: project, held: standing.holds, summary: hub.awaitingState ? "Asking your host…" : inbox.summary(asked: waits.asked, here: project != nil))
                }
                .modifier(InSight(from: barEnd, to: listEnd) { titleSeen = $0 })
                // Room over it: tucked, it rests clear of the bar's soft edge, which blurred it.
                .listRowInsets(EdgeInsets(top: 14, leading: 16, bottom: 0, trailing: Self.titleTrailing))
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
                .id(InboxScroll.title)
                .onAppear { scene.inboxTopShown = true }
                .onDisappear { scene.inboxTopShown = false }
                #endif
                InboxLines(hub: hub, standing: standing, under: false)
            }
            if searching {
                SearchResults(scene: scene, model: search, project: project)
            } else {
                if showingNotes {
                    if let space {
                        SpaceNotesContent(scene: scene, hub: hub, project: space, portal: portal, notes: notes)
                    } else {
                        AhSection {
                            ForEach(notes) { note in NoteListRow(note: note, scene: scene, showsProject: project == nil) }
                        } header: {
                            AhSectionHeader(title: "Notes", count: notes.count).inboxHeading()
                        }
                    }
                } else {
                if let space {
                    SpaceChiefCards(scene: scene, hub: hub, project: space, portal: portal, lists: drawn, page: page, filtered: !sidebarBeside && page.pick != nil)
                }
                if !needs.isEmpty {
                    NeedsYouSection(needs: needs, scene: scene, hub: hub, jobs: jobs, interruptions: interruptions, outside: outside, standing: standing)
                        .environment(\.hostFiles, HostFiles(place: hub.api.place, load: { _ in nil }, avatar: { [api = hub.api] path in try? await api.send(api.request("GET", path)) }))
                } else if project != nil, waits.count == 0, let words = SpaceNeeds.elsewhere(all.count) {
                    // On the page, not a card: it's no request.
                    AhSection {
                        NeedsElsewhere(words: words) { scene.inboxProject = nil }.inboxHeading()
                            .listRowBackground(Color.clear)
                            .listRowSeparator(.hidden)
                    }
                    .flatSection()
                }
                if InboxLines.under(hub, standing) {
                    // A step from the requests' card, as the line has from the title.
                    Section { InboxLines(hub: hub, standing: standing, under: true).padding(.top, cards ? InboxView.cardStep : 0) }
                        .listSectionSeparator(.hidden)
                }
                if sidebarBeside {
                    if space == nil { SpaceChiefCards(scene: scene, hub: hub, project: project, portal: portal, lists: drawn, page: page, filtered: false) }
                    if !drawn.everyone.isEmpty { atWork(page.atWork(drawn), space: space?.name) }
                }
                if let notices, let jobs {
                    NoticesSection(notices: notices, model: jobs) { uid in
                        hub.rows.first { $0.dto.uid == uid }.map { row in { scene.open(row.key) } }
                    }
                    .environment(\.overList, "notices")
                }
                if !sidebarBeside, !drawn.everyone.isEmpty { lists(drawn, space: space?.name, project: project, needs: waits) }
                if hub.awaitingState {
                    // The host hasn't answered yet (a cold launch, with no list kept from last
                    // time): rows on their way, not "No sessions running".
                    Section {
                        InboxLead()
                        ForEach(0..<3, id: \.self) { index in SessionRowPlaceholder(title: [0.62, 0.45, 0.7][index]).inboxRow(CardPlace(index, of: 3, on: "coming"), air: 8) }
                    }
                    .cardSection()
                } else if hub.unreached {
                    Section {
                        NotConnected(scene: scene)
                            .listRowBackground(Color.clear)
                            .listRowSeparator(.hidden)
                    }
                } else if rows.isEmpty {
                    Section {
                        EmptyState(symbol: "tray", title: project.map { $0.isOutside ? "Nothing Running Outside a Space" : "Nothing Running in \($0.name)" } ?? "No Sessions Running", message: "Start one, or pick up where you left off.", action: ("New Session", { scene.perform("new-session") }))
                            .listRowBackground(Color.clear)
                            .listRowSeparator(.hidden)
                    }
                    let recent = Array((project.map { p in hub.history.filter { p.holds($0) } } ?? hub.history).prefix(3))
                    if !recent.isEmpty {
                        AhSection {
                            ForEach(recent) { item in HistoryRowView(item: item, scene: scene, hub: hub).inboxRow(CardPlace(recent.firstIndex { $0.id == item.id } ?? 0, of: recent.count, on: "recent")) }
                        } header: {
                            InboxHeading(title: "Recent conversations")
                        }
                        .cardSection()
                    }
                }
                }
            }
        }
        .modifier(FlatListStyle())
        .modifier(InboxLeaves(standing: standing))
        .modifier(SettlesOnOpening(page: page, hub: hub, project: project, inBackground: scene.inBackground))
        .standsStill(page.still, drawn: drawn, over: needs.map(\.id) + (notices == nil ? [] : ["notices"]))
        .modifier(AsksAgain(scene: scene, model: search, on: searching))
        .modifier(KeepsBoxInSight(page: page, end: listEnd, proxy: proxy))
        #if targetEnvironment(macCatalyst)
        .modifier(MacListColumn())
        #endif
        // Sections a short step apart: the grouped list's own gap kept the first session a
        // screen's third down. A Mac's search keeps its Inbox's step between groups.
        .listSectionSpacing(MacCheck.on && searching ? MacSpace.xl : cards ? 0 : 12)
        .modifier(InboxCards(on: cards))
        // The search right under the bar: the grouped list's gap over its first section stood
        // between them.
        .contentMargins(.top, 0, for: .scrollContent)
        // The search tucked away: let go part way, it comes all the way out or goes back up.
        // A list that fits on the screen keeps it in sight: there's nothing to make room for.
        .onScrollGeometryChange(for: InboxScrollTop.self) { geometry in
            let insets: EdgeInsets = geometry.contentInsets
            let height: CGFloat = geometry.contentSize.height + insets.top + insets.bottom
            return InboxScrollTop(tucked: geometry.contentOffset.y + insets.top, travel: height - geometry.containerSize.height, barEnd: insets.top, listEnd: geometry.containerSize.height - insets.bottom)
        } action: { _, top in
            // Every frame of a scroll: only what changes is set, so nothing's drawn again for it.
            if barEnd != top.barEnd { barEnd = top.barEnd }
            if listEnd != top.listEnd { listEnd = top.listEnd }
            guard !phone else { return }
            scrolled.tucked = top.tucked
            let folded = top.tucked > searchRow / 2
            if fold.hidden != folded { fold.hidden = folded }
            scrolled.canTuck = top.travel >= searchRow
            // Tucked on arrival, again as the list fills in, until it is (asked once, while the
            // list was still coming, it went part way and stayed there, faded). Not once the
            // list is touched, nor while a search is open (a launch back into one).
            if tuckPending, searching { tuckPending = false }
            if tuckPending, top.tucked >= searchRow - 1 { tuckPending = false }
            if tuckPending, top.travel >= searchRow, !scrolled.tucking { tuck(proxy, tries: 5) }
        }
        .onScrollPhaseChange { _, phase in
            if phase == .interacting { tuckPending = false }
            let tucked = scrolled.tucked
            guard !phone, phase == .idle, !searching, tucked > 1, tucked < searchRow - 1 else { return }
            withAnimation(reduceMotion ? nil : .snappy(duration: 0.25)) {
                proxy.scrollTo(scrolled.canTuck && tucked >= searchRow / 2 ? InboxScroll.title : InboxScroll.search, anchor: .top)
            }
        }
        // The notes' New Note, where a chat keeps its box: over the tab bar, out of the list.
        .safeAreaBar(edge: .bottom, spacing: 0) {
            if showingNotes && !searching {
                NoteComposerBar(scene: scene, hub: hub, space: space)
                    .transition(.moves(.move(edge: .bottom).combined(with: .opacity)))
            }
        }
        .onChange(of: project) { tuckPending = true }
        // Another page: nothing of the last one is held.
        .onChange(of: sidebarBeside) { page.still.letGo() }
        .focused($listFocused)
        .onChange(of: search.pick) { _, key in if searching, let key { proxy.scrollTo(key) } }
        // From a terminal's line: at that question, open. Answered meanwhile, it's the Inbox as it is.
        .task(id: scene.inboxGoesTo) {
            guard let run = scene.inboxGoesTo else { return }
            scene.inboxGoesTo = nil
            guard decisions.contains(where: { $0.runId == run }) else { return }
            let needs = NeedsYou.list(interrupted: interruptions == nil ? [] : interrupted, asks: inbox.waiting, decisions: decisions, reviews: inbox.reviews)
            standing.choose("decision:\(run)", of: needs, hub: hub, in: project)
            await Task.yield()
            proxy.scrollTo("decision:\(run)")
        }
        .onChange(of: scene.focusRequest) { _, request in
            if scene.narrow, request?.target == .sidebar { listFocused = true }
            if request?.target == .search, !phone, showsSearchField {
                proxy.scrollTo(InboxScroll.search, anchor: .top)
                searchFocused = true
            }
        }
        }
        // A session that starts, ends or is pinned goes to its place with a spring, instead of the list
        // cutting to its new order. How it stands moves nothing.
        .animation(reduceMotion ? nil : .snappy(duration: 0.35), value: drawn.order)
        // …and the card that asked folds away.
        .animation(reduceMotion ? nil : .snappy(duration: 0.35), value: needs.map(\.id))
        .animation(reduceMotion ? nil : .snappy(duration: 0.3), value: scene.app.preferences.inboxGrouping)
        .animation(reduceMotion ? nil : .snappy(duration: 0.3), value: searching)
        .animation(reduceMotion ? nil : .snappy(duration: 0.3), value: scene.inboxProject)
        .animation(reduceMotion ? nil : .snappy(duration: 0.25), value: showsNotes)
        .scrollDismissesKeyboard(.immediately)
        // A tap outside the search field folds the keyboard too, as scrolling does: the search
        // and what it found stay, the whole screen to scroll them. Cancel still closes it.
        .simultaneousGesture(SpatialTapGesture(coordinateSpace: .global).onEnded { tap in
            if searchFocused, !scrolled.searchFrame.contains(tap.location) { searchFocused = false }
        })
        // …and the connection's banner comes and goes the same way.
        .animation(reduceMotion ? nil : .snappy(duration: 0.3), value: hub.phase)
        .animation(reduceMotion ? nil : .smooth(duration: 0.25), value: hub.awaitingState)
        .refreshable { await hub.resyncAndWait(); await outside?.load(again: true) }
        .onChange(of: searchFocused) { _, focused in if focused { scene.searchOpen = true } }
        .onChange(of: search.query) { _, query in
            // A phone's search is the Search tab's: this one keeps still.
            guard !phone else { return }
            // A query from elsewhere (the switcher's See All Results) keeps to the chosen project too.
            let term = hub.searchTerm(project)
            if query.project != term { search.query.project = term; return }
            scene.search = query
            scene.scheduleSave()
            search.search()
        }
        // What the index finds, the chosen project's too.
        .onChange(of: project, initial: true) { _, project in
            portal.reset()
            let term = hub.searchTerm(project)
            if search.query.project != term { search.query.project = term }
        }
        // A window widened out of the phone's layout: its search here again, as the tab left it.
        .onChange(of: phone) { _, phone in
            guard !phone else { return }
            if let saved = scene.search, saved != search.query { search.query = saved } else { search.search() }
        }
        .onAppear {
            if jobs == nil { jobs = hub.decisions }
            if interruptions == nil { interruptions = InterruptionsModel(api: hub.api) { [weak hub] in hub?.refresh() } }
            if outside == nil { outside = OutsideAgentsModel(api: hub.api) }
            outside?.allSpacesOffered = hub.state(host: nil)?.supports("externalAgents", version: 2) == true
            if hub.state(host: nil)?.supports("externalAgents") == true { Task { await outside?.load() } }
            if let saved = scene.search, search.query.q.isEmpty, saved != search.query { search.query = saved }
            // Asked for by name (⌘F, a link) on its way here.
            if searching, showsSearchField, scene.focusRequest?.target == .search { searchFocused = true }
        }
        // "See all results for …" from the switcher, with the search already open on another
        // query: it shows the new one (this page's own changes come back the same, and stop).
        .onChange(of: scene.search) { _, asked in
            if let asked, asked != search.query { search.query = asked }
        }
        .ahPage(project?.title ?? "Inbox", filter: scene.inboxFilter, says: !titleSeen && !headingSeen)
        #if targetEnvironment(macCatalyst)
        // The Mac's actions are on the title's line (MacWindowToolbar): no bar of the phone's
        // round buttons over the page, nor the band it took, nor the soft edge it fades under.
        .modifier(MacInboxBar())
        #endif
        .toolbar {
            // Bar glyphs in the label color; only the primary action (New) carries the tint, in
            // a glass of its own, as iOS 26 bars do.
            // The shown Space's Files, Tasks, Knowledge, Chief and settings: one button, beside More.
            if let space {
                ToolbarItem(placement: .primaryAction) {
                    SpaceMenu(scene: scene, hub: hub, project: space).tint(.primary)
                }
            }
            ToolbarItem(placement: .primaryAction) {
                // A phone has a Search tab, and no sidebar: its Inbox, the first page, holds
                // what the sidebar's bar would.
                if scene.narrow {
                    MoreMenu(scene: scene, inbox: true).tint(.primary)
                } else if !sidebarBeside {
                    Menu { InboxGroupingPicker(scene: scene) } label: { Image(systemName: "rectangle.3.group") }
                        .accessibilityLabel("Group By")
                        .help("Group By")
                        .menuOrder(.fixed)
                        .tint(.primary)
                }
            }
            // The one New, where the sidebar's isn't beside it.
            if !sidebarBeside {
                ToolbarSpacer(.fixed, placement: .primaryAction)
                ToolbarItem(placement: .primaryAction) { NewButton(scene: scene) }.sharedBackgroundVisibility(.hidden)
            }
            if scene.narrow {
                ToolbarItem(placement: .topBarLeading) {
                    Button { scene.perform("go-settings") } label: { Image(systemName: "gearshape") }.accessibilityLabel("Settings").tint(.primary)
                }
            }
        }
    }
}

/// The Inbox's title, and beside it a small chevron: a menu of the Spaces worked in (running
/// now or in History) and the plain ones, to show one Space's sessions only, or all of them
/// again; then New Space (docs/spec/17-spaces.md). Narrowed, the title is the Space's name (its
/// settings are the Space menu's, in the bar).
struct InboxTitle: View {
    let scene: SceneModel
    let hub: HubStore
    /// The project shown, when one is (and still is one to show).
    let project: InboxProject?
    /// An open request stands under it: the count stays on the line it's on, so nothing moves for a digit more.
    var held = false
    let summary: String
    @State private var beside = true
    @Environment(\.theme) private var theme

    var body: some View {
        let title = Menu {
            SpaceChoices(scene: scene, hub: hub, project: project)
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                AhTitleWord(word: project?.title ?? "Inbox")
                    // A long project name shrinks a little, then ends in "…", on one line.
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                    .truncationMode(.middle)
                    .tabTitle("inbox", word: project?.title ?? "Inbox", in: scene)
                // Small, beside the title, as a title that opens a menu has it; in the accent
                // while it narrows the Inbox.
                Image(systemName: "chevron.down")
                    .font(.ah(.headline).weight(.bold))
                    .foregroundStyle(project == nil ? theme.muted : theme.accent)
            }
            .contentShape(Rectangle())
            // Another Space's name is there at once, and the chevron after it: moved there on the list's
            // animation, it could stay where the last name ended, on top of a longer one.
            .transaction { $0.animation = nil }
        }
        .menuOrder(.fixed)
        .buttonStyle(.plain)
        .accessibilityLabel(project.map { "\($0.title), the Inbox narrowed to it" } ?? (hub.placingHosts.isEmpty ? "Inbox, all Spaces" : "Inbox, all sessions"))
        .accessibilityHint("Shows one Space's sessions, or makes a new Space")
        .accessibilityIdentifier("inbox-project")
        .accessibilityAddTraits(.isHeader)
        let said = Text(summary).font(InboxView.summaryFont).foregroundStyle(theme.text2)
            .contentTransition(.numericText())
        // Beside the title while both fit on its line, under it when they don't: a line of
        // its own pushed the sessions down for a few words.
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                title
                if !summary.isEmpty {
                    // What fits is asked of its ideal width: held, that says where it was.
                    said.lineLimit(1).minimumScaleFactor(held ? 0.7 : 1)
                        .frame(idealWidth: held ? (beside ? 1 : 5000) : nil, maxWidth: held ? .infinity : nil, alignment: .leading)
                }
            }
            .onAppear { beside = true }
            VStack(alignment: .leading, spacing: 2) {
                title
                if !summary.isEmpty { said }
            }
            .onAppear { beside = false }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 2)
        .padding(.bottom, 2)
        // Alone in its row (no line beside it, no notes), the list made the row and the title one
        // element, and activating it by its middle opened nothing: as a container it opens.
        .accessibilityElement(children: .contain)
    }
}

/// The Spaces to show, each with how many need you there, and a new one: the menu of the Inbox's title and of the
/// sidebar's list.
struct SpaceChoices: View {
    let scene: SceneModel
    let hub: HubStore
    /// The one shown, when one is.
    let project: InboxProject?

    /// A Space's entry: its name (and host, with more than one), beneath it how many need you there and its
    /// projects' names.
    private func entry(_ choice: InboxProject, symbol: String, needing: Int) -> some View {
        let projects = (hub.spaces.space(choice)?.projects ?? []).map(SpacePlacement.name)
        let beneath = [SpaceNeeds.words(needing), projects.isEmpty ? nil : projects.joined(separator: ", ")].compactMap { $0 }
        return entry(hub.multiHost && !choice.isOutside ? "\(choice.name) — \(choice.host)" : choice.title, beneath: beneath, symbol: symbol, choice)
    }

    /// A toggle, checked where you are: a picker's options lose their second line in a menu.
    private func entry(_ name: String, beneath: [String], symbol: String, _ choice: InboxProject?) -> some View {
        Toggle(isOn: Binding(get: { project == choice }, set: { _ in scene.inboxProject = choice })) {
            Text(name)
            if !beneath.isEmpty { Text(beneath.joined(separator: " · ")) }
            Image(systemName: symbol)
        }
    }

    /// Every one of them. An older host keeps the words it had.
    static func all(_ hub: HubStore) -> String { hub.placingHosts.isEmpty ? "All Spaces" : "All Sessions" }

    var body: some View {
        let menu = hub.inboxMenu
        let needs = hub.needs, needing = needs.counts
        entry(Self.all(hub), beneath: [SpaceNeeds.words(needs.count)].compactMap { $0 }, symbol: "square.stack", nil)
        if !menu.spaces.isEmpty {
            MenuSection("Spaces") {
                ForEach(menu.spaces, id: \.self) { choice in entry(choice, symbol: "square.stack.3d.up", needing: needing[choice] ?? 0) }
            }
        }
        // An older host's projects; a `spaces` 3 host lists none (they attach to Spaces).
        if !menu.projects.isEmpty {
            MenuSection("Projects") {
                ForEach(menu.projects, id: \.self) { choice in entry(choice, symbol: "folder", needing: needing[choice] ?? 0) }
            }
        }
        if menu.outside {
            Section { entry(.outside, symbol: "tray", needing: needing[.outside] ?? 0) }
        }
        // The shown Space's settings and Chief are its own menu's, in the bar.
        if hub.state(host: nil)?.supports("spaces") == true {
            Section {
                Button("New Space…", systemImage: "plus") { scene.sheet = .newSpace() }
            }
        }
    }
}

/// The title, and at the line's end what the list shows: sessions or notes, and the filter. A long name gives way to
/// them; at the largest text sizes, where it would have no room left, they stand under it.
struct InboxTitleLine<Title: View>: View {
    /// Nil: there are no notes to choose.
    let showsNotes: Binding<Bool>?
    /// What the switch's other side is called: beside the sidebar the page has no list of sessions.
    var sessions = "Sessions"
    /// Nil: there's nothing to filter. Beside the switch its place stays, so the switch does too.
    let filter: FilterButton?
    @ViewBuilder let title: Title
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let line = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 12)) : AnyLayout(HStackLayout(spacing: 12))
        line {
            title
            if showsNotes != nil || filter != nil {
                HStack(spacing: 8) {
                    if let showsNotes { InboxListSwitch(showsNotes: showsNotes, sessions: sessions) }
                    if let filter { filter.equatable() } else { Color.clear.frame(width: FilterButton.size, height: FilterButton.size) }
                }
                .padding(.trailing, 16 - InboxView.titleTrailing)
                .transition(.opacity)
            }
        }
        .modifier(InboxTextEdge())
    }
}

/// Sessions or notes, on the title's line: what the list shows, in the system's segmented control. How many there are is in
/// the headings under it. Not SwiftUI's own picker: the control tells of a press only after the screen's next update, and
/// a picker that's updated in it, as on a page that's drawn while sessions write, is set back and the press is lost.
struct InboxListSwitch: UIViewRepresentable {
    @Binding var showsNotes: Bool
    var sessions = "Sessions"

    func makeUIView(context: Context) -> UISegmentedControl {
        let control = UISegmentedControl(items: [sessions, "Notes"])
        control.accessibilityIdentifier = "inbox-list-switch"
        control.setContentHuggingPriority(.required, for: .horizontal)
        control.setContentCompressionResistancePriority(.required, for: .horizontal)
        control.addTarget(context.coordinator, action: #selector(Coordinator.chosen(_:)), for: .valueChanged)
        return control
    }

    /// Set only when the page wants another one than it did: what a finger has just chosen stands until it's told.
    func updateUIView(_ control: UISegmentedControl, context: Context) {
        let coordinator = context.coordinator
        coordinator.showsNotes = $showsNotes
        if control.titleForSegment(at: 0) != sessions { control.setTitle(sessions, forSegmentAt: 0) }
        guard coordinator.set != showsNotes else { return }
        coordinator.set = showsNotes
        control.selectedSegmentIndex = showsNotes ? 1 : 0
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UISegmentedControl, context: Context) -> CGSize? { uiView.intrinsicContentSize }

    func makeCoordinator() -> Coordinator { Coordinator(showsNotes: $showsNotes) }

    @MainActor final class Coordinator: NSObject {
        var showsNotes: Binding<Bool>
        /// Where the control was last set, by the page or by a finger.
        var set: Bool?

        init(showsNotes: Binding<Bool>) { self.showsNotes = showsNotes }

        @objc func chosen(_ control: UISegmentedControl) {
            let notes = control.selectedSegmentIndex == 1
            set = notes
            showsNotes.wrappedValue = notes
        }
    }
}

/// The Inbox's rows a scroll goes to: the search over the title, and the title (the search
/// tucked away above it).
private enum InboxScroll: Hashable { case search, title }

/// Whether the Inbox's search is folded away: read by the search alone, and set only as it
/// folds or comes back, not on every frame of a scroll.
@Observable @MainActor
final class SearchFold {
    var hidden = false
}

/// How far the Inbox's search is tucked under the bar, as of the last frame: for letting go
/// part way. Not observed: nothing is drawn from it.
@MainActor
final class InboxScrolled {
    var tucked: CGFloat = 0
    /// A tuck asked for and not yet made: one at a time, as the list fills in.
    var tucking = false
    /// Whether the list is long enough to scroll its search all the way out of sight.
    var canTuck = false
    /// Where the search field is on screen, for the tap-outside-to-dismiss gesture.
    var searchFrame: CGRect = .null
}

/// The search, folding away as it goes up under the bar: smaller toward its foot, blurred, and
/// gone by the time half of it is under (the bar's glass showed it through, whole). Drawn from
/// where it is as the list scrolls (`visualEffect`), not by drawing the row again: that ran
/// at a few frames a second.
private struct FoldingSearch<Content: View>: View {
    let fold: SearchFold
    let height: CGFloat
    let barEnd: CGFloat
    @ViewBuilder let content: Content
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        content
            .visualEffect { [height, barEnd, reduceMotion] effect, proxy in
                // Its row's top inset (4) over the bar's end: how much of it is under.
                let under = barEnd + 4 - proxy.frame(in: .scrollView(axis: .vertical)).minY
                let folded = min(max(under / max(height, 1), 0), 1)
                return effect
                    .scaleEffect(reduceMotion ? 1 : 1 - 0.3 * folded, anchor: .bottom)
                    .blur(radius: reduceMotion ? 0 : 6 * folded)
                    .opacity(1 - min(1, folded * 2))
            }
            .opacity(fold.hidden ? 0 : 1)
            .allowsHitTesting(!fold.hidden)
            .accessibilityHidden(fold.hidden)
    }
}

/// How far the search is tucked under the bar, and how far the list can scroll in all.
private struct InboxScrollTop: Equatable {
    var tucked: CGFloat
    var travel: CGFloat
    var barEnd: CGFloat
    var listEnd: CGFloat
}

extension InboxView {
    /// The search tucked away: the title to the top, then looked at again a moment later, as
    /// the list's rows take their real heights (it scrolled to their estimates, and stopped
    /// part way with nothing more to move it).
    fileprivate func tuck(_ proxy: ScrollViewProxy, tries: Int) {
        scrolled.tucking = true
        DispatchQueue.main.async {
            guard tuckPending else { scrolled.tucking = false; return }
            proxy.scrollTo(InboxScroll.title, anchor: .top)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
                scrolled.tucking = false
                if tuckPending, scrolled.tucked < searchRow - 1, tries > 1 { tuck(proxy, tries: tries - 1) }
            }
        }
    }

    /// Cancel: the words go, the keyboard goes down, and what needs you is back.
    fileprivate func closeSearch() {
        search.query.q = ""
        searchFocused = false
        scene.searchOpen = false
    }

}

extension ReviewStateDTO.Alert: Hashable {
    func hash(into hasher: inout Hasher) {
        hasher.combine(stackId)
        hasher.combine(pr)
        hasher.combine(kind)
    }
}

/// One thing that waits on you, whatever asked.
enum NeedsYou: Identifiable {
    case outside(OutsideRequest)
    case interrupted(InterruptedIncident)
    case ask(SessionRow)
    case decision(JobsStateDTO.Waiting)
    case review(ReviewStateDTO.Alert)

    var id: String {
        switch self {
        case .outside(let ask): return "outside:\(ask.id)"
        case .interrupted(let incident): return "interrupted:\(incident.id)"
        case .ask(let row): return "ask:\(row.key)"
        case .decision(let decision): return "decision:\(decision.runId)"
        case .review(let alert): return "review:\(alert.stackId):\(alert.pr):\(alert.kind)"
        }
    }

    /// Whether it's answered here; a review is read on its own page.
    var opens: Bool { if case .review = self { return false } else { return true } }

    static func list(outside: [OutsideRequest] = [], interrupted: [InterruptedIncident], asks: [SessionRow], decisions: [JobsStateDTO.Waiting], reviews: [ReviewStateDTO.Alert]) -> [NeedsYou] {
        outside.map(NeedsYou.outside) + interrupted.map(NeedsYou.interrupted) + asks.map(NeedsYou.ask) + decisions.map(NeedsYou.decision) + reviews.map(NeedsYou.review)
    }
}

/// What needs you, one at a time: the open request as a card with its answers, the others as
/// rows that say who asks and what, each a tap from being the open one. The open one stays open
/// while others come and go; answered, the next takes its place (`OpenNeed`).
struct NeedsYouSection: View {
    let needs: [NeedsYou]
    let scene: SceneModel
    let hub: HubStore
    let jobs: JobsModel?
    let interruptions: InterruptionsModel?
    let outside: OutsideAgentsModel?
    let standing: InboxStanding
    @Environment(\.inboxCards) private var cards
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var project: InboxProject? { scene.shownInboxProject }
    private var first: String? { needs.first(where: \.opens)?.id }
    private var tooLate: Int {
        let late = hub.decisions.late
        return needs.filter { if case .decision(let decision) = $0 { late[decision.runId] != nil } else { false } }.count
    }

    var body: some View {
        let ids = needs.map(\.id)
        let open = standing.open(among: ids, first: first)
        let shown = standing.shown(needs, open: open, hub: hub, in: project)
        let at = shown.firstIndex { $0.id == open }
        AhSection {
            ForEach(shown) { need in
                let index = shown.firstIndex { $0.id == need.id } ?? 0
                if need.id == open {
                    card(need).environment(\.overList, need.id).environment(\.decisionRoom, room(index, of: shown.count)).environment(\.stands, shown.prefix(index).map(\.id).joined(separator: " "))
                        .onAppear { standing.card(need.id, inSight: true) }
                        .onDisappear { standing.card(need.id, inSight: false) }
                } else {
                    let ended = !ids.contains(need.id)
                    // The row over the open card ends at the card: its own ground parts the two.
                    row(need)
                        // It ended over the open one: its room stays, so no answer moves under the finger.
                        .opacity(ended ? 0.4 : 1).disabled(ended).accessibilityHidden(ended)
                        .inboxRow(CardPlace.waiting(index, of: shown.count, open: at, on: "needs"))
                        .listRowSeparator(cards || index + 1 == at ? .hidden : .automatic, edges: .bottom)
                }
            }
        } header: {
            // A card that only says yours came second asks for nothing.
            InboxHeading(title: "Needs you", count: needs.count - tooLate)
        }
        .flatSection()
        // Held where it is: a request that comes in above it doesn't close the one being read.
        .onChange(of: ids, initial: true) {
            standing.follow(needs, first: first, hub: hub, in: project)
            openAsked()
        }
        .onChange(of: project) { standing.follow(needs, first: first, hub: hub, in: project) }
        .onChange(of: hub.showingCached) { standing.follow(needs, first: first, hub: hub, in: project) }
        .onChange(of: standing.inSight) { standing.follow(needs, first: first, hub: hub, in: project) }
        .onChange(of: scene.askedAbout) { openAsked() }
    }

    /// The question an alert was about, once it's here.
    private func openAsked() {
        guard let job = scene.askedAbout, let need = needs.first(where: { if case .decision(let decision) = $0 { decision.id == job } else { false } }), case .decision(let decision) = need else { return }
        scene.inboxGoesTo = decision.runId
        scene.askedAbout = nil
    }

    /// Among cards the open one stands as far from those over and under it as they do from each other.
    private func room(_ index: Int, of count: Int) -> DecisionRoom {
        guard cards else { return DecisionRoom() }
        return DecisionRoom(top: index == 0 ? 0 : InboxView.cardStep, bottom: index == count - 1 ? 0 : InboxView.cardStep)
    }

    @ViewBuilder private func card(_ need: NeedsYou) -> some View {
        switch need {
        case .outside(let ask):
            if let outside { OutsideApprovalCard(ask: ask, spaces: outside.spaces, model: outside) }
        case .interrupted(let incident):
            if let interruptions { InterruptedCard(incident: incident, model: interruptions) { row in scene.open(row.id) } }
        case .ask(let row):
            AskCard(row: row, scene: scene, hub: hub)
        case .decision(let decision):
            if let jobs { JobDecisionCard(decision: decision, model: jobs) }
        case .review:
            EmptyView()
        }
    }

    @ViewBuilder private func row(_ need: NeedsYou) -> some View {
        switch need {
        case .outside(let ask):
            NeedsYouRow(title: "\(ask.name) wants to join Agent House", line: "outside agent", open: { choose(need) }) {
                OutsideMark(avatarPath: ask.avatarPath, icon: ask.icon, size: InboxView.rowMark)
            }
        case .interrupted(let incident):
            NeedsYouRow(title: incident.title, line: incident.next, open: { choose(need) }) { symbol("arrow.clockwise") }
        case .ask(let row):
            NeedsYouRow(title: row.title, line: row.dto.ask.map { AskParts($0, detail: row.dto.detail).line } ?? row.dto.project, since: row.lastActive, open: { choose(need) }) {
                AgentMark(agent: row.dto.agent, size: InboxView.rowMark)
            }
            .contextMenu { Button("Open Session", systemImage: "arrow.up.right") { scene.open(row.key) } }
        case .decision(let decision):
            NeedsYouRow(title: decision.title, line: decision.asker, open: { choose(need) }) { symbol("flag") }
        case .review(let alert):
            NeedsYouRow(title: alert.said, line: "\(alert.stackTitle) · #\(String(alert.pr)) \(alert.title)", hint: "Opens the review", open: { scene.openReview(ReviewRoute(stack: alert.stackId, pr: alert.pr)) }) {
                symbol("checkmark.seal")
            }
        }
    }

    private func symbol(_ name: String) -> some View {
        NeedsYouSymbol(name: name)
    }

    private func choose(_ need: NeedsYou) {
        Haptics.selection()
        withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) { standing.choose(need.id, of: needs, hub: hub, in: project) }
    }
}

/// In a Space where nothing needs you: how many do elsewhere. It leads there, to all of them.
struct NeedsElsewhere: View {
    let words: String
    let showAll: () -> Void
    @Environment(\.theme) private var theme

    var body: some View {
        Button(action: showAll) {
            HStack(spacing: 6) {
                Text(words).foregroundStyle(theme.text2)
                Image(systemName: "chevron.forward").font(.ah(.caption2).weight(.semibold)).foregroundStyle(theme.faint).accessibilityHidden(true)
                Spacer(minLength: 0)
            }
            .font(.ah(MacCheck.on ? .callout : .subheadline))
            .frame(minHeight: MacCheck.on ? 28 : 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint("Shows all Spaces")
        .accessibilityIdentifier("inbox-needs-elsewhere")
    }
}

/// A request that isn't the open one: who asks, what, and since when.
struct NeedsYouRow<Mark: View>: View {
    let title: String
    let line: String
    var since: Double? = nil
    var hint = "Shows its answers here"
    let open: () -> Void
    @ViewBuilder let mark: Mark
    @Environment(\.theme) private var theme
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Button(action: open) {
            HStack(spacing: InboxView.markGap) {
                mark
                VStack(alignment: .leading, spacing: 3) {
                    AskWords.text(title, theme, oneLine: true).font(.ah(.body).weight(.semibold)).foregroundStyle(theme.text).lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
                    AskWords.text(line, theme, style: .footnote, oneLine: true, keepsPaths: !typeSize.isAccessibilitySize).font(.ah(.footnote)).foregroundStyle(theme.text2).lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
                    // Under the words there, as every row's: beside them it broke the name inside a word.
                    if typeSize.isAccessibilitySize { time }
                }
                Spacer(minLength: 4)
                if !typeSize.isAccessibilitySize { time }
                Image(systemName: "chevron.forward").font(.ah(.footnote).weight(.semibold)).foregroundStyle(theme.said).accessibilityHidden(true)
            }
            // At the largest text sizes the words fill the row: they keep clear of its lines.
            .padding(.vertical, typeSize.isAccessibilitySize ? 12 : 0)
            .frame(minHeight: InboxView.waitingRow)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .ahHover()
        .accessibilityElement(children: .combine)
        .accessibilityHint(hint)
    }

    @ViewBuilder private var time: some View {
        if let since {
            Elapsed(seconds: since, short: true).font(.ah(.caption).monospacedDigit()).foregroundStyle(theme.said).fixedSize()
        }
    }
}

/// A session that needs you: what it asks, and the answer, without opening it.
struct AskCard: View {
    let row: SessionRow
    let scene: SceneModel
    let hub: HubStore
    @Environment(\.theme) private var page
    /// On a request's card.
    private var theme: Theme { page.inRequest }
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button {
                scene.open(row.key)
            } label: {
                // The mark and the gap of the rows under it, so every name starts on one line.
                HStack(alignment: typeSize.isAccessibilitySize ? .top : .center, spacing: MacCheck.on ? 10 : InboxView.markGap) {
                    if MacCheck.on { AgentMark(agent: row.dto.agent, size: 16, bare: true).frame(width: 22) } else { AgentMark(agent: row.dto.agent, size: InboxView.rowMark) }
                    VStack(alignment: .leading, spacing: 2) {
                        Text(row.title).font(.ah(.headline)).foregroundStyle(theme.text).lineLimit(typeSize.isAccessibilitySize ? 3 : 2)
                        Text([row.place(multiHost: hub.multiHost), row.unavailable ? "Offline" : nil, row.chief(among: hub.rows)?.title, row.dto.project].compactMap { $0 }.joined(separator: " · ")).font(.ah(.caption)).foregroundStyle(theme.muted)
                        if typeSize.isAccessibilitySize { Elapsed(seconds: row.lastActive).font(.ah(.caption)).foregroundStyle(theme.faint) }
                    }
                    Spacer()
                    if !typeSize.isAccessibilitySize { Elapsed(seconds: row.lastActive, short: true).font(.ah(.caption)).foregroundStyle(theme.faint) }
                }
                // The whole line opens it: a tap between the title and the time did nothing.
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .ahHover()
            VStack(alignment: .leading, spacing: 10) {
                if let ask = row.dto.ask {
                    // A question speaks for itself, in the form below.
                    if !AskParts.isForm(ask) {
                        AskSummaryView(parts: AskParts(ask, detail: row.dto.detail), showTerminalText: false, terminal: {
                            scene.open(row.key)
                            scene.setSurface(.terminal, for: row.key)
                        }).padding(.leading, MacCheck.on ? 32 : 0)
                    }
                }
                AskPanelView(target: AskTarget(row: row, hub: hub) { text, error in scene.toast(text, error: error) }, compact: true, onReply: {
                    scene.open(row.key)
                    scene.requestFocus(.composer(row.key))
                })
            }
            // What it asks and its answers, under its name.
            .modifier(InboxTextEdge())
        }
        .decisionCard()
        .accessibilityElement(children: .contain)
    }
}

/// A session in a list: its status, title, what it's doing, where it is.
struct SessionRowView: View, Equatable {
    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.row == rhs.row
            && lhs.multiHost == rhs.multiHost
            && lhs.dense == rhs.dense
            && lhs.selectable == rhs.selectable
            && lhs.shownSpace == rhs.shownSpace
            && lhs.isOpen == rhs.isOpen
            && lhs.openOn == rhs.openOn
            && lhs.leads == rhs.leads
            && lhs.elsewhere == rhs.elsewhere
            && lhs.heading == rhs.heading
            && lhs.question == rhs.question
            && lhs.crown == rhs.crown
            && lhs.atWork == rhs.atWork
            && lhs.under?.title == rhs.under?.title
            && lhs.under?.spaceName == rhs.under?.spaceName
            && lhs.under?.dto.project == rhs.under?.dto.project
    }
    let row: SessionRow
    let multiHost: Bool
    /// The sidebar's row: one line, its name and its mark.
    var dense = false
    /// In a list that selects (the sidebar): the list opens it, and the row is plain content,
    /// so a selected row in a focused list gets the list's white-on-accent treatment.
    var selectable = false
    /// The Space the list is narrowed to: its rows say their project, not the Space again.
    var shownSpace: String? = nil
    /// Its session is on screen beside the list (the sidebar's selected row): its draft isn't shown.
    var isOpen = false
    /// Another device that has it open right now ("iPad"): opening it here goes on from there.
    var openOn: String? = nil
    /// It has workers, whose line follows close under it.
    var leads = false
    /// Under its Chief: it leaves out what the Chief's row already says.
    var under: SessionRow? = nil
    /// Its Chief of Staff's name, where it doesn't stand under it.
    var elsewhere: String? = nil
    /// The heading it stands under: what that says, its marks don't.
    var heading: String? = nil
    /// What it asks, in its second line: where no card over the list does (a search).
    var question = false
    /// On its Space's page, over its box: its crown is by its name, and nothing it does changes its height.
    var crown = false
    /// It's listed for what it does now: that's its second line, with how many files it has changed.
    var atWork = false
    let open: () -> Void
    @Environment(\.theme) private var theme
    /// Increased when the row is selected in a focused list (filled with the accent).
    @Environment(\.backgroundProminence) private var prominence
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        rowBody
    }

    @ViewBuilder private var rowBody: some View {
        if selectable {
            content.contentShape(Rectangle())
                .accessibilityElement(children: .combine)
                .accessibilityLabel(spoken)
                .accessibilityIdentifier("session:\(row.title)")
                .accessibilityAddTraits(.isButton)
        } else {
            Button(action: open) { content.contentShape(Rectangle()) }
                .buttonStyle(.plain)
                .ahHover()
                .accessibilityElement(children: .combine)
                .accessibilityLabel(spoken)
                .accessibilityIdentifier("session:\(row.title)")
        }
    }

    /// Everything the row shows, in the order it matters: name, status, what's said, then
    /// pinned, queued, a terminal, a fork, and when (the label replaced all of those).
    var spoken: String {
        var parts = ["\(row.title), \(row.unavailable ? "offline" : row.word.rawValue)"]
        if let machine { parts.append("On \(machine)") }
        if row.dto.supervision?.role == .chief { parts.append("Chief of Staff") }
        if let under { parts.append("Worker of \(under.title)") }
        if let openOn { parts.append("Open on \(openOn)") }
        // That it needs you is said first already.
        let detail = asks ? place.joined(separator: " · ") : detail
        if !detail.isEmpty { parts.append(detail) }
        if row.dto.pinned { parts.append("Pinned") }
        if row.dto.unsent > 0 { parts.append("\(row.dto.unsent) not confirmed") }
        if row.dto.queued > 0 { parts.append("\(row.dto.queued) queued") }
        if let terminal = row.dto.terminal { parts.append(terminal.busy ? "Attached terminal running \(terminal.command)" : "Terminal attached") }
        if let fork = row.dto.fork { parts.append(fork.parentTitle.isEmpty ? "\(fork.forks) fork\(fork.forks == 1 ? "" : "s")" : "Fork of \(fork.parentTitle)") }
        if let scm { parts.append(scm.spoken) }
        if let since = row.dto.workingSince {
            parts.append("Working for " + WorkingRow.elapsed(Date.now.timeIntervalSince1970 - since))
        } else {
            parts.append(Elapsed.format(Date(timeIntervalSince1970: row.lastActive), now: .now))
        }
        return parts.joined(separator: ". ")
    }

    private var pageMark: CGFloat { under == nil ? InboxView.rowMark : InboxView.workerMark }

    private var content: some View {
        // A session that can't be reached is still listed, dimmed: it's as it was last seen.
        laidOut.opacity(row.unavailable ? 0.5 : 1)
    }

    @ViewBuilder
    private var laidOut: some View {
        let onAccent = prominence == .increased && !SidebarRowGround.neutral(selectable)
        if typeSize.isAccessibilitySize {
            // At accessibility text sizes the mark goes under the words, so the title keeps the
            // row's width instead of a few letters.
            // On a page the names stay on the line the smaller sizes have.
            HStack(alignment: dense ? .top : .firstTextBaseline, spacing: dense ? 10 : InboxView.markGap) {
                if dense { AgentMark(agent: row.dto.agent) } else { AgentMark(agent: row.dto.agent, size: pageMark) }
                VStack(alignment: .leading, spacing: 4) {
                    titleLine(onAccent: onAccent)
                    if dense { Text(AskParts.keepingPaths(SessionSnippet.doing(row.dto, open: isOpen))).font(.ah(.caption)).foregroundStyle(secondary(onAccent)).lineLimit(2) }
                    else { detailText(onAccent).font(.ah(.caption)).foregroundStyle(secondary(onAccent)).lineLimit(2, reservesSpace: crown) }
                    if let openOn, !crown { OpenElsewhere(device: openOn) }
                    // An idle row's mark is nothing to see: its time starts where the words do.
                    HStack(spacing: 8) {
                        mark(onAccent).padding(.leading, row.word == .idle && !row.unavailable ? -7 : 0)
                        if !dense, row.dto.pinned { PinMark(color: onAccent ? .white.opacity(0.8) : nil) }
                        if crown {
                            QueueCount(count: row.dto.queued, onAccent: onAccent)
                            if let openOn { OpenElsewhere(device: openOn, words: false) }
                        }
                    }
                    .modifier(MarksRoom(on: crown, alignment: .center))
                    if !crown { QueueCount(count: row.dto.queued, onAccent: onAccent) }
                }
                Spacer(minLength: 0)
            }
            .padding(.vertical, 12)
        } else if dense {
            // The sidebar's: the name and the mark, and under them, to the row's end, what it asks or last said.
            // Always there, so what a session does changes no row's height.
            HStack(alignment: .top, spacing: 10) {
                AgentMark(agent: row.dto.agent).padding(.top, 2)
                VStack(alignment: .leading, spacing: 2) {
                    if row.word == .needsYou, !row.unavailable {
                        // The name comes before its label: where both don't fit, the label is a mark.
                        ViewThatFits(in: .horizontal) {
                            denseLine(onAccent, short: false, whole: true)
                            denseLine(onAccent, short: true, whole: false)
                        }
                    } else {
                        denseLine(onAccent, short: false, whole: false)
                    }
                    Text(AskParts.keepingPaths(SessionSnippet.doing(row.dto, open: isOpen))).font(.ah(.footnote)).foregroundStyle(secondary(onAccent)).lineLimit(1)
                }
            }
            .frame(minHeight: InboxView.sidebarSession)
        } else {
            // A page's row, with room: a larger mark, the title with how it stands and when it
            // last moved at the line's end, and the last thing said the whole width under them.
            HStack(spacing: InboxView.markGap) {
                AgentMark(agent: row.dto.agent, size: pageMark)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(alignment: .center, spacing: 8) {
                        titleLine(onAccent: onAccent)
                        Spacer(minLength: 4)
                        mark(onAccent)
                    }
                    // One line: enough to know it by, and what's new isn't pushed down by what's only
                    // running. The rest is in the session.
                    // Always there, said or not: what a session does changes no row's height.
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        (detail.isEmpty ? Text(verbatim: " ") : detailText(onAccent)).font(.ah(.footnote)).foregroundStyle(onAccent ? .white.opacity(0.8) : theme.said).lineLimit(1)
                        Spacer(minLength: 0)
                        if let files { Text(files).font(.ah(.caption)).foregroundStyle(onAccent ? .white.opacity(0.8) : theme.said).fixedSize() }
                        if let openOn { OpenElsewhere(device: openOn) }
                        if row.dto.unsent > 0 {
                            Text("\(row.dto.unsent) not confirmed").font(.ah(.caption)).foregroundStyle(onAccent ? .white : theme.danger).fixedSize()
                        } else { QueueCount(count: row.dto.queued, onAccent: onAccent) }
                        if row.dto.pinned { PinMark(color: onAccent ? .white.opacity(0.8) : nil) }
                    }
                    .modifier(MarksRoom(on: crown, alignment: .firstTextBaseline))
                }
            }
            .padding(.top, leads ? 8 : 0)
            .frame(minHeight: leads ? InboxView.chiefRow : under == nil ? InboxView.sessionRow : InboxView.workerRow)
        }
    }

    /// `whole`: the name at its full width, for finding out whether everything fits.
    private func denseLine(_ onAccent: Bool, short: Bool, whole: Bool) -> some View {
        HStack(spacing: 10) {
            titleLine(onAccent: onAccent).fixedSize(horizontal: whole, vertical: false).layoutPriority(1)
            Spacer(minLength: 4)
            if let openOn { OpenElsewhere(device: openOn, words: false) }
            QueueCount(count: row.dto.queued, onAccent: onAccent)
            mark(onAccent, short: short)
        }
    }

    /// Where its checkout stands, for VoiceOver; on screen it's by the session's composer and in
    /// its Commits, where it can be acted on.
    private var scm: SourceControlMark? { SourceControlMark(row.dto.scm) }

    private func titleLine(onAccent: Bool) -> some View {
        HStack(spacing: 6) {
            if dense, row.dto.pinned { Image(systemName: "pin.fill").font(.ah(.caption2)).foregroundStyle(tertiary(onAccent)) }
            // Bold for what you haven't seen, plain once read: what to open next reads from the
            // names alone, without pinning a session to keep track of it.
            Text(row.title).font(Font.ah(dense ? .callout : .body).weight(row.dto.status.unseen ? .semibold : .regular)).foregroundStyle(primary(onAccent)).lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
            // The one session that reaches down to others, by its name. Its workers are
            // sessions like any other. No heading says it now, so the badge always does.
            if crown {
                Image(systemName: "crown.fill").font(.ah(.caption)).foregroundStyle(theme.accent).accessibilityHidden(true)
            } else if row.isChief {
                Text("Chief")
                    .font(.ah(.caption).weight(.semibold))
                    .foregroundStyle(onAccent ? .white : theme.text2)
                    .accessibilityLabel("Chief of Staff")
            }
        }
    }

    // In the sidebar the list draws the selection, and its fill isn't always reported as
    // increased prominence: the system's own styles there go white on it, as the pages'
    // rows above do, where the theme's grey stayed grey on pink.
    private func primary(_ onAccent: Bool) -> AnyShapeStyle {
        onAccent ? AnyShapeStyle(.white) : selectable && !SidebarRowGround.neutral(selectable) ? AnyShapeStyle(.primary) : AnyShapeStyle(theme.text)
    }

    private func secondary(_ onAccent: Bool) -> AnyShapeStyle {
        onAccent ? AnyShapeStyle(.white.opacity(0.8)) : selectable ? AnyShapeStyle(.secondary) : AnyShapeStyle(theme.said)
    }

    private func tertiary(_ onAccent: Bool) -> AnyShapeStyle {
        onAccent ? AnyShapeStyle(.white.opacity(0.8)) : selectable ? AnyShapeStyle(.tertiary) : AnyShapeStyle(theme.faint)
    }

    /// The machine it runs on, when that isn't this window's: said on every row, where the time
    /// stands. A session here says nothing.
    var machine: String? { row.place(multiHost: multiHost) }

    private var evident: Bool { row.word.isSaid(under: heading) }

    /// The row's one mark, at its end: that its machine can't be reached (its status is only as last
    /// seen), else what it's doing, then the machine it's on, else, on a page, when it last moved.
    private func mark(_ onAccent: Bool, short: Bool = false) -> some View {
        let quiet = onAccent ? AnyShapeStyle(.white.opacity(0.8)) : AnyShapeStyle(dense ? theme.muted : theme.said)
        return HStack(spacing: 6) {
            if row.unavailable {
                Text("Offline").font(.ah(.caption).weight(.regular)).foregroundStyle(quiet).fixedSize()
            } else if dense || !told, !evident || row.word == .working {
                StatusMark(word: row.word, since: row.dto.workingSince, short: short, evident: evident, list: onAccent ? .white : theme.asksWords)
            }
            if let machine {
                Text(machine).font(.ah(.caption).weight(.regular)).foregroundStyle(quiet).lineLimit(1)
            } else {
                if dense ? row.word.hasTime && !row.unavailable : row.word != .working {
                    Elapsed(seconds: row.lastActive, short: true)
                        .font(.ah(.caption).monospacedDigit())
                        .foregroundStyle(quiet)
                        .fixedSize()
                }
            }
        }
    }

    /// Where it is (Space, project) and the last thing said in it (`SessionSnippet`).
    private var detail: String {
        (place + [snippet].compactMap { $0 }).filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// Where it is: the Space it's in and its project (the project alone inside that Space's list, or
    /// for one in no Space). Its machine is at the row's end (`machine`).
    var place: [String] {
        if let under, under.spaceName == row.spaceName {
            return under.dto.project == row.dto.project || row.dto.project.isEmpty ? [] : [row.dto.project]
        }
        let spaceLabel: String = {
            let project = row.dto.project
            guard let s = row.spaceName, s != shownSpace else { return project }
            return s == project || project.isEmpty ? s : "\(s) · \(project)"
        }()
        return [elsewhere.map { "Under \($0)" } ?? "", spaceLabel].filter { !$0.isEmpty }
    }

    private var snippet: String? { asks ? "Needs you" : doing?.words ?? SessionSnippet.line(row.dto, open: isOpen) }

    private var doing: (words: String, code: Bool)? { atWork ? SessionSnippet.now(row.dto) : nil }

    /// "3 files", where it's listed for its work.
    var files: String? { atWork ? SessionSnippet.changed(row.dto) : nil }

    /// It waits for you, and its card over the list says for what: here it's two words.
    private var asks: Bool { row.word == .needsYou && !question }

    /// The line is its limit.
    private var limited: Bool { row.word == .limited && SessionSnippet.showsLimit(row.dto, open: isOpen) }

    /// Its second line says how it stands: no mark says it again.
    var told: Bool { asks || limited }

    /// What the last thing said begins with, in a color of its own: that it needs you, a draft's label, a limit.
    var lead: (words: String, color: KeyPath<Theme, Color>)? {
        if asks { return ("Needs you", \.asksWords) }
        if SessionSnippet.showsDraft(row.dto, open: isOpen) { return (SessionSnippet.draftLabel, \.accent) }
        return limited ? snippet.map { ($0, \.limitWords) } : nil
    }

    /// The last thing said alone, as drawn.
    func said(_ theme: Theme) -> Text? {
        guard let snippet else { return nil }
        if let doing { return doing.code ? Text(doing.words).font(.ahMono(MacCheck.on ? .caption : .footnote)) : Text(AskParts.keepingPaths(doing.words)) }
        guard let lead, snippet.hasPrefix(lead.words) else { return Text(AskParts.keepingPaths(snippet)) }
        return Text(lead.words).foregroundStyle(theme[keyPath: lead.color]) + Text(AskParts.keepingPaths(String(snippet.dropFirst(lead.words.count))))
    }

    /// `detail` as drawn, paths kept whole; on the accent's own fill in one color, where the lead's would vanish.
    private func detailText(_ onAccent: Bool) -> Text {
        if detail.isEmpty { return Text("") }
        guard !onAccent, lead != nil || doing != nil, let said = said(theme) else { return Text(AskParts.keepingPaths(detail)) }
        return Text(AskParts.keepingPaths(place.isEmpty ? "" : place.joined(separator: " · ") + " · ")) + said
    }
}

/// A line as tall as with every mark a session can have on it, whichever it has now: at larger text some are taller
/// than its words. For the row over a Chief's box.
private struct MarksRoom: ViewModifier {
    let on: Bool
    let alignment: VerticalAlignment

    func body(content: Content) -> some View {
        if on {
            ZStack(alignment: Alignment(horizontal: .leading, vertical: alignment)) {
                HStack(alignment: alignment, spacing: 0) {
                    StatusMark(word: .done)
                    WorkingTime(since: 0, brief: true)
                    OpenElsewhere(device: "iPhone")
                    OpenElsewhere(device: "iPhone", words: false)
                    OpenElsewhere(device: "laptop", words: false)
                    QueueCount(count: 1)
                    PinMark()
                }
                .fixedSize()
                .frame(width: 0, alignment: .leading)
                .hidden()
                content
            }
        } else {
            content
        }
    }
}

/// That another device has a session open: a small mark by it, where a banner over the Inbox was.
private struct OpenElsewhere: View {
    let device: String
    var words = true
    @Environment(\.theme) private var theme

    private var symbol: String {
        let name = device.lowercased()
        return name.contains("iphone") ? "iphone" : name.contains("ipad") ? "ipad" : "laptopcomputer"
    }

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: symbol)
            if words { Text("From \(device)").lineLimit(1) }
        }
        .font(.ah(words ? .footnote : .caption))
        .foregroundStyle(theme.text2)
        .fixedSize()
        .accessibilityHidden(true)
    }
}

/// New, on a page with no sidebar beside it: a tap starts a session, and held it offers a note too.
struct NewButton: View {
    let scene: SceneModel
    @Environment(\.theme) private var theme

    var body: some View {
        Menu {
            Button("New Session", systemImage: "plus") { scene.perform("new-session") }
            Button("New Note", systemImage: "square.and.pencil") { scene.perform("new-note") }
        } label: {
            // ah's one light circle (ink on a light ground).
            // Drawn here: a bar's menu keeps the bar's own glass, whatever its style says.
            Image(systemName: "plus")
                .font(.system(size: 19, weight: .medium))
                .foregroundStyle(theme.background)
                .frame(width: 44, height: 44)
                .background(theme.text, in: Circle())
                .contentShape(Circle())
        } primaryAction: {
            scene.perform("new-session")
        }
        .menuOrder(.fixed)
        .buttonStyle(.plain)
        .accessibilityLabel("New Session")
        .accessibilityHint("Hold for a new note")
        .help("New Session")
    }
}

/// A block's header in the sidebar: its project (or host), which folds the block when
/// tapped, a button to start a session there, and a menu to move the block. Dragging a
/// header onto another moves it there.
private struct GroupHeader: View {
    let scene: SceneModel
    let hub: HubStore
    let section: SessionOrdering.Section
    let first: Bool
    let last: Bool
    /// How many need you there, of every kind.
    let waiting: Int
    /// Said while it's open too: in the sidebar no card beside it does.
    let sidebar: Bool
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.inboxCards) private var cards
    @State private var targeted = false
    @State private var hovering = false

    /// On touch it's no higher than its words, so it stands close to its own rows and 24 from the
    /// block above, and a finger finds it in the room around them.
    #if targetEnvironment(macCatalyst)
    private static let height: CGFloat = 32, reach: CGFloat = 0
    #else
    private static let height: CGFloat = 18, reach: CGFloat = -13
    #endif

    private var collapsed: Bool { scene.isGroupCollapsed(section.id) }

    private var newHere: SceneModel.NewSessionContext {
        if hub.multiHost {
            let host = section.rows.first.flatMap { $0.isLocal ? nil : $0.host }
            return SceneModel.NewSessionContext(host: host)
        }
        let lead = section.rows.first
        // A `spaces` 3 host's block is a Space (or none): a new session here is in it.
        let space: String? = lead.flatMap { $0.hostPlacesSpaces ? ($0.spaceName ?? "") : nil }
        return SceneModel.NewSessionContext(cwd: lead?.dto.projectPath, host: lead.flatMap { $0.isLocal ? nil : $0.host }, spaceName: space)
    }

    private func number(_ count: Int, _ color: Color) -> some View {
        Text("\(count)")
            .font(.ah(.caption2).weight(.semibold))
            .foregroundStyle(color)
            .monospacedDigit()
    }

    var body: some View {
        HStack(spacing: 6) {
            // The name folds the block, as Finder's sidebar groups fold on theirs: a chevron
            // turns down when open, along when closed, and a closed block says how many it holds.
            Button {
                withAnimation(reduceMotion ? nil : .snappy(duration: 0.25)) { scene.toggleGroup(section.id) }
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "chevron.down")
                        .font(.ah(.caption2).weight(.bold))
                        .foregroundStyle(theme.faint)
                        .rotationEffect(.degrees(collapsed ? -90 : 0))
                    Text(section.id)
                        .font(.ah(cards ? .subheadline : .footnote).weight(.semibold))
                        .foregroundStyle(cards ? theme.text : theme.muted)
                        .lineLimit(1)
                    // Closed, how many it holds; in the accent, how many need you there.
                    if collapsed { number(section.rows.count, theme.faint) }
                    if waiting > 0, sidebar || collapsed { number(waiting, theme.accent) }
                }
                .frame(minHeight: Self.height)
                .contentShape(Rectangle().inset(by: Self.reach))
            }
            .buttonStyle(.plain)
            .accessibilityLabel(section.id)
            .accessibilityValue([collapsed ? "Collapsed, \(section.rows.count) sessions" : "Expanded", SpaceNeeds.words(waiting)].compactMap { $0 }.joined(separator: ", "))
            .accessibilityHint(collapsed ? "Shows its sessions" : "Hides its sessions")
            .accessibilityIdentifier("group:\(section.id)")
            Spacer(minLength: 4)
            // Tap: a new session here. Hold: move the block (a sidebar header takes no
            // context menu of its own).
            Menu {
                if !hub.multiHost, let lead = section.rows.first {
                    if lead.hostPlacesSpaces && lead.spaceName == nil {
                        Button("Show \(InboxProject.outsideTitle)", systemImage: "tray") { scene.openSpace(.outside) }
                        if lead.isLocal, lead.dto.host == nil, !lead.dto.projectPath.isEmpty {
                            Button("Make \(section.id) a Space…", systemImage: "square.stack.3d.up.badge.automatic") { scene.sheet = .newSpace(project: lead.dto.projectPath) }
                        }
                    } else {
                        Button("Open Space Portal", systemImage: "square.grid.2x2") {
                            scene.openSpace(InboxProject(host: lead.host, name: section.id))
                        }
                    }
                }
                Button("New Session Here", systemImage: "plus") { scene.beginNewSession(newHere) }
                Divider()
                Button("Move Up", systemImage: "arrow.up") { withAnimation(.moves(.snappy)) { scene.moveGroup(section.id, by: -1) } }.disabled(first)
                Button("Move Down", systemImage: "arrow.down") { withAnimation(.moves(.snappy)) { scene.moveGroup(section.id, by: 1) } }.disabled(last)
            } label: {
                // A finger's worth to hit (it was the 12-point glyph), its glyph where it was.
                Image(systemName: "plus")
                    .font(.ah(.caption).weight(.semibold))
                    // The glyph at the trailing edge, in line with the rows' statuses; the
                    // target reaches inward.
                    .frame(width: 44, height: Self.height, alignment: .trailing)
                    .contentShape(Rectangle().inset(by: Self.reach))
            } primaryAction: {
                scene.beginNewSession(newHere)
            }
            .menuStyle(.button)
            #if targetEnvironment(macCatalyst)
            .buttonStyle(.plain)
            #else
            .buttonStyle(.borderless)
            #endif
            // Secondary, like a section header's own controls; the tint is for New in the bar.
            .tint(.secondary)
            .accessibilityLabel("New Session in \(section.id)")
            .accessibilityHint("Hold for more")
            .padding(.trailing, cards ? 0 : -16)
            #if targetEnvironment(macCatalyst)
            // A row's actions come up under the pointer; VoiceOver has it either way.
            .opacity(hovering ? 1 : 0)
            .help("New Session in \(section.id)")
            #endif
        }
        .onHover { hovering = $0 }
        .overlay(alignment: .top) {
            if targeted { Rectangle().fill(theme.accent).frame(height: 2).offset(y: -4) }
        }
        .contentShape(Rectangle())
        .draggable(GroupDrag(id: section.id)) {
            Label(section.id, systemImage: "folder").padding(8).background(.regularMaterial, in: Capsule())
        }
        .dropDestination(for: GroupDrag.self) { items, _ in
            guard let dragged = items.first, dragged.id != section.id else { return false }
            withAnimation(.moves(.snappy)) { scene.moveGroup(dragged.id, to: section.id, after: false) }
            return true
        } isTargeted: { targeted = $0 }
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isHeader)
    }
}

/// The iPad sidebar's session list: the pages, then the sessions' blocks as `SessionBlocks`
/// draws them, with pin, rename and terminate at hand.
struct SessionListView: View {
    @Bindable var scene: SceneModel
    let hub: HubStore
    var selection: String?
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// "Focus the session list" (⌃⇧0) puts the keyboard here.
    @FocusState private var listFocused: Bool
    @State private var still = UnderFinger<[SessionOrdering.Section]>()

    /// The pages lead the list as rows of their own, as Mail's mailboxes do.
    private static let pages: [(title: String, symbol: String, route: SceneSnapshot.Route)] = [
        ("Inbox", "tray", .inbox),
        ("Review", "checkmark.rectangle.stack", .review(ReviewRoute())),
    ]

    /// A page row's tag; session rows are tagged with their key.
    private static func tag(_ route: SceneSnapshot.Route) -> String { "page:\(route.page)" }

    private var selected: String? {
        // A Mac's search is a page of its own: a click on Inbox leaves it.
        if MacCheck.on, scene.searchShown { return nil }
        if scene.workspace.layout == nil, scene.route.page != "session" { return Self.tag(scene.route) }
        return scene.sidebarSession
    }

    @ViewBuilder private func pageRow(_ title: String, symbol: String, on: Bool, waiting: Int) -> some View {
        #if targetEnvironment(macCatalyst)
        MacPageRow(title: title, symbol: symbol, waiting: waiting)
        #else
        Label { Text(title).font(.ah(.callout)).modifier(SidebarInk()) } icon: { Image(systemName: symbol).foregroundStyle(on ? theme.accent : theme.muted) }
            .badge(waiting > 0 ? Text("\(waiting)").foregroundStyle(theme.muted) : nil)
        #endif
    }

    var body: some View {
        // As they stand under a finger.
        let sections = SessionOrdering.Section.standing(scene.listedSidebarSections, as: still.held, closed: hub.hidden)
        let order = sections.map { $0.rows.map(\.key) }
        List(selection: Binding(get: { selected }, set: { tag in
            guard let tag else { return }
            if let page = Self.pages.first(where: { Self.tag($0.route) == tag }) {
                if page.route == .inbox { scene.showInbox() } else { scene.show(page.route) }
            } else { scene.openClicked(tag) }
        })) {
            ConnectionBanner(phase: hub.phase, lastUpdated: hub.lastUpdated, cached: hub.showingCached) { hub.resync() }
                .listRowBackground(Color.clear)
            HostBehindBanner(hub: hub)
                .listRowBackground(Color.clear)
            Section {
                ForEach(Self.pages, id: \.title) { page in
                    let waiting = page.route.page == "inbox" ? hub.needsYou : 0
                    // Icons rest muted; the current page's in the accent (ah's nav item).
                    pageRow(page.title, symbol: page.symbol, on: Self.tag(page.route) == selected, waiting: waiting)
                        #if targetEnvironment(macCatalyst)
                        .macSidebarRow()
                        .help(scene.app.keyBindings.hint(page.route.page == "inbox" ? "go-inbox" : "go-review").map { "\(page.title) (\($0.formatted(mac: true)))" } ?? page.title)
                        #endif
                        .tag(Self.tag(page.route))
                        .modifier(SidebarRowGround(selected: Self.tag(page.route) == selected))
                        .accessibilityLabel(waiting > 0 ? "\(page.title), \(waiting) need you" : page.title)
                }
            }
            if !hub.rows.isEmpty || !scene.notes.summaries.isEmpty {
                Section {
                    SidebarListHead(scene: scene, hub: hub)
                    if let pick = scene.sidebarPick {
                        FilterHeading(sidebar: true, standing: pick.standing, shown: sections.flatMap(\.rows)) { scene.pickInSidebar(nil) }
                            .modifier(SidebarRowGround(selected: false))
                            .selectionDisabled()
                            #if targetEnvironment(macCatalyst)
                            .frame(height: MacSidebar.row)
                            .macSidebarRow()
                            #endif
                    } else if let project = scene.shownInboxProject, sections.isEmpty, scene.sidebarNotes.isEmpty {
                        Text(project.isOutside ? "Nothing running outside a Space" : "Nothing running in \(project.name)")
                            .font(.ah(.footnote)).foregroundStyle(theme.muted)
                            .modifier(SidebarRowGround(selected: false))
                            .selectionDisabled()
                    }
                }
            }
            SessionBlocks(scene: scene, hub: hub, sections: sections, needs: hub.needs, sidebar: true, filtered: scene.sidebarPick != nil, notes: scene.sidebarPick == nil ? scene.sidebarNotes : [], openKey: selected)
            if hub.awaitingState {
                ForEach(0..<3, id: \.self) { index in SessionRowPlaceholder(title: [0.62, 0.45, 0.7][index]).ahRow(false) }
            } else if !hub.unreached && hub.rows.isEmpty && scene.notes.summaries.isEmpty {
                EmptyState(symbol: "terminal", title: "No Sessions", message: "The sessions you start show up here, grouped by Space.", action: ("New Session", { scene.perform("new-session") }))
                    .listRowBackground(Color.clear)
            }
        }
        .listStyle(.sidebar)
        .standsStill(still, drawn: sections)
        // What you choose over the list is there at once: nothing of the last list is held, though the finger was just on it.
        .onChange(of: scene.shownInboxProject) { still.letGo() }
        .onChange(of: scene.sidebarPick?.standing) { still.letGo() }
        .onChange(of: hub.rows, initial: true) { scene.joinSidebarPick() }
        .onChange(of: [scene.app.preferences.sessionSort.rawValue, scene.app.preferences.sessionOrder.rawValue]) { still.letGo() }
        // A folder from Finder starts a session there (a host on this Mac).
        .macFolderDrop { scene.beginNewSession(dropped: $0) }
        // Its rows are close together: one that slid to its new place went through the others' names, and
        // could stay on one. The order changes at once, whatever else is animated.
        .animation(nil, value: order)
        // Under all that moves its rows: order, workers and projects opened or folded, a banner over them.
        .background { RowsInPlace(after: order + [scene.app.preferences.sidebarTeams, scene.app.preferences.collapsedGroups, [ConnectionBanner.shows(hub.phase, cached: hub.showingCached), HostBehindBanner.shows(hub)].map { $0 ? "over" : "" }]) }
        .animation(reduceMotion ? nil : .snappy(duration: 0.3), value: hub.phase)
        .refreshable { await hub.resyncAndWait() }
        .focused($listFocused)
        .modifier(SidebarRows())
        .onChange(of: scene.focusRequest) { _, request in if request?.target == .sidebar { listFocused = true } }
    }
}

/// Over the sidebar's sessions: which Space they're of, and how they're grouped and ordered.
struct SidebarListHead: View {
    let scene: SceneModel
    let hub: HubStore
    @Environment(\.theme) private var theme

    var body: some View {
        let project = scene.shownInboxProject
        HStack(spacing: 8) {
            Menu {
                SpaceChoices(scene: scene, hub: hub, project: project)
            } label: {
                HStack(spacing: 5) {
                    Text(project?.title ?? SpaceChoices.all(hub))
                        .font(.ah(MacCheck.on ? .callout : .headline).weight(.semibold))
                        .foregroundStyle(theme.text)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    // In the accent while it narrows the list, as beside the Inbox's title.
                    Image(systemName: "chevron.down")
                        .font(.ah(.caption).weight(.bold))
                        .foregroundStyle(project == nil ? theme.muted : theme.accent)
                }
                .frame(minHeight: InboxView.sidebarRow)
                .contentShape(Rectangle())
                .transaction { $0.animation = nil }
            }
            .menuOrder(.fixed)
            .menuStyle(.button)
            .buttonStyle(.plain)
            .accessibilityLabel(project.map { "\($0.title), the list narrowed to it" } ?? SpaceChoices.all(hub))
            .accessibilityHint("Shows one Space's sessions, or makes a new Space")
            .accessibilityIdentifier("sidebar-space")
            Spacer(minLength: 4)
            SidebarArrangeButton(scene: scene, hub: hub, picked: scene.sidebarPick?.standing, color: UIColor(scene.sidebarPick == nil ? theme.text2 : theme.accent))
                .frame(width: InboxView.sidebarRow, height: InboxView.sidebarRow)
                // Its glyph ends where the rows' marks do.
                .padding(.trailing, -(InboxView.sidebarRow - 17) / 2)
        }
        .modifier(SidebarRowGround(selected: false))
        .selectionDisabled()
        .accessibilityElement(children: .contain)
        #if targetEnvironment(macCatalyst)
        .macSidebarRow()
        #endif
    }
}

/// Which of the sidebar's sessions are listed, and how they're grouped and ordered (the same choices as in Settings).
/// The system's button and menu, made as it opens (`FilterMenuButton`): the list is drawn at each line a session
/// writes, and a menu drawn anew loses the press that's on it.
struct SidebarArrangeButton: UIViewRepresentable {
    let scene: SceneModel
    let hub: HubStore
    let picked: Standing?
    let color: UIColor

    static let name = "Filter, Group and Order"

    func makeUIView(context: Context) -> UIButton {
        var config = UIButton.Configuration.plain()
        config.contentInsets = .zero
        let button = UIButton(configuration: config)
        button.showsMenuAsPrimaryAction = true
        button.preferredMenuElementOrder = .fixed
        button.accessibilityLabel = Self.name
        button.accessibilityIdentifier = "sidebar-arrange"
        button.toolTip = Self.name
        button.menu = UIMenu(children: [UIDeferredMenuElement.uncached { [weak coordinator = context.coordinator] done in done(coordinator?.parent.choices() ?? []) }])
        return button
    }

    func updateUIView(_ button: UIButton, context: Context) {
        context.coordinator.parent = self
        let look = UIImage.SymbolConfiguration(pointSize: picked == nil ? 13 : 17, weight: .semibold)
        button.configuration?.image = UIImage(systemName: picked == nil ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill", withConfiguration: look)
        button.configuration?.baseForegroundColor = color
        button.accessibilityValue = picked?.title ?? "All"
    }

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    func choices() -> [UIMenuElement] {
        let now = scene.app.preferences
        func item(_ title: String, _ on: Bool, _ choose: @escaping (inout DevicePreferences) -> Void) -> UIAction {
            UIAction(title: title, state: on ? .on : .off) { _ in choose(&scene.app.preferences) }
        }
        func section(_ title: String, _ items: [UIMenuElement]) -> UIMenu { UIMenu(title: title, options: [.displayInline, .singleSelection], children: items) }
        return [
            section("Show", FilterMenuButton(counts: StandingCount.of(scene.shownSidebarSections.flatMap(\.rows)), picked: picked, color: color) { scene.pickInSidebar($0) }.choices()),
            section("Group By", [
                item("Nothing", now.sessionSort == .recent) { $0.sessionSort = .recent },
                item(hub.multiHost ? "Host" : "Space", now.sessionSort == .project) { $0.sessionSort = .project },
            ]),
            section("Order", [
                item("Your Latest Message", now.sessionOrder == .yours) { $0.sessionOrder = .yours },
                item("Latest Message", now.sessionOrder == .message) { $0.sessionOrder = .message },
                item("As Arranged", now.sessionOrder == .manual) { $0.sessionOrder = .manual },
            ]),
        ]
    }

    @MainActor final class Coordinator {
        var parent: SidebarArrangeButton
        init(parent: SidebarArrangeButton) { self.parent = parent }
    }
}

/// How the Inbox is grouped: in one list, or in the session list's blocks (per project, or per
/// host when there's more than one). In its bar, where a phone, with no Sessions tab, looks.
struct InboxGroupingPicker: View {
    let scene: SceneModel

    var body: some View {
        Picker("Group By", selection: Binding(get: { scene.app.preferences.inboxGrouping }, set: { scene.app.preferences.inboxGrouping = $0 })) {
            Label("Nothing", systemImage: "list.bullet").tag(DevicePreferences.InboxGrouping.status)
            Label(scene.hub?.multiHost == true ? "Host" : "Space", systemImage: "folder").tag(DevicePreferences.InboxGrouping.project)
        }
    }
}

/// The sessions in their blocks, per project (or per host), in the order this device keeps:
/// each block's header folds it, starts a session there and moves it; rows drag into a new
/// order; a project's notes sit under its sessions. The iPad sidebar lists these, and the
/// Inbox does when it's grouped by project (it was a phone's Sessions tab).
struct SessionBlocks: View {
    let scene: SceneModel
    let hub: HubStore
    let sections: [SessionOrdering.Section]
    /// What the blocks count: narrowed, if they are.
    let needs: SpaceNeeds
    /// The iPad sidebar: dense, selectable rows on its glass.
    var sidebar = false
    /// The sidebar's list is filtered: a Chief's workers among them stand under it, with no line to open them by, and no block is shut.
    var filtered = false
    /// The notes to place among the blocks (the Inbox's, narrowed to its project); every note by default.
    var notes: [NotesModel.Summary]? = nil
    /// The sidebar's selected row, the session on screen beside it.
    var openKey: String? = nil
    @Environment(\.theme) private var theme
    @Environment(\.inboxCards) private var cards
    @Environment(\.rowMoves) private var moves

    var body: some View {
        let notes = NoteGrouping.place(notes ?? scene.notes.summaries, sections: sections, multiHost: hub.multiHost)
        // With no Spaces, a heading saying these are in none says nothing; nor does a Space's under its own name.
        let unheaded = sidebar && scene.isUnheaded(sections)
        ForEach(sections) { section in
            // The latest-active list is one block with no header: nothing to fold or move.
            let recent = section.id == SessionOrdering.recentSection
            let under = notes.inSections[section.id] ?? []
            let families = section.families
            let lines = InboxCardRow.rows(families.sessions, on: "block:\(section.id)", workers: families.workers, opened: sidebar ? scene.sidebarTeams(in: sections) : Set(scene.app.preferences.openTeams), open: openKey, apart: cards, after: under.count)
                .filter { if filtered, case .team = $0.part { false } else { true } }
            AhSection {
                if recent && !sidebar { InboxLead() }
                // A folded block keeps its header alone, so the blocks below it come up.
                if recent || unheaded || filtered || !scene.isGroupCollapsed(section.id) {
                    ForEach(lines) { line in
                        let row = line.row
                        if line.part == .gap {
                            CardGap().moveDisabled(true)
                        } else if case .team(let workers, let open) = line.part {
                            TeamLine(scene: scene, chief: row, workers: workers, open: open, sidebar: sidebar)
                                .modifier(UnderNames(narrow: sidebar))
                                .moveDisabled(true)
                                .inboxRow(line.place, on: !sidebar)
                                .modifier(SidebarRowGround(selected: false, on: sidebar))
                        } else {
                        sessionRow(row, in: section, under: line.chief)
                            .moveDisabled(SessionOrdering.arranged(with: row.key, in: section.rows, order: order(recent)).isEmpty)
                            .tag(row.key)
                            .draggable(SessionDrag(key: row.key, link: scene.dragLink(to: row.key)))
                            .contextMenu { SessionRowMenu(row: row, scene: scene, hub: hub) }
                            .sessionSwipes(row: row, scene: scene, hub: hub)
                            .inboxRow(line.place, on: !sidebar)
                            .modifier(SidebarRowGround(selected: row.key == openKey, on: sidebar))
                        }
                    }
                    // The pinned ones and the Chiefs stand as you drag them; the rest do if that's the order chosen.
                    .onMove { from, to in if let from = from.first { move(section.rows, lines: lines.map(\.id), from: from, to: to, order: order(recent)) } }
                    // The project's notes, under its sessions, as if they were in its folder.
                    ForEach(under) { note in
                        noteRow(note, showsProject: hub.multiHost, place: InboxCardRow.after(under.firstIndex { $0.key == note.key } ?? 0, of: under.count, rows: lines, on: "block:\(section.id)"))
                    }
                }
            } header: {
                if !recent, !unheaded {
                    let header = GroupHeader(scene: scene, hub: hub, section: section, first: section.id == sections.first?.id, last: section.id == sections.last?.id, waiting: hub.needsYou(in: section, needs), sidebar: sidebar)
                    if cards { header.cardHeading() } else { header }
                }
            }
            .cardSection()
        }
        ForEach(notes.groups, id: \.id) { group in
            AhSection {
                ForEach(group.notes) { note in
                    noteRow(note, showsProject: group.id.hasPrefix("notes:host:"), place: CardPlace(group.notes.firstIndex { $0.key == note.key } ?? 0, of: group.notes.count, on: group.id))
                }
            } header: {
                if sidebar {
                    Label(group.title, systemImage: group.id == NoteGrouping.unfiled ? "note.text" : "folder")
                        .font(.ah(.caption).weight(.semibold))
                        .foregroundStyle(theme.muted)
                        .textCase(nil)
                        .accessibilityAddTraits(.isHeader)
                } else {
                    // On a page, headed as the page's other sections are.
                    InboxHeading(title: group.title, count: group.notes.count)
                }
            }
            .cardSection()
        }
    }

    /// One list of all has no blocks to arrange the rest within.
    private func order(_ recent: Bool) -> DevicePreferences.SessionOrder {
        let order = scene.app.preferences.sessionOrder
        return recent && order == .manual ? .yours : order
    }

    @ViewBuilder private func sessionRow(_ row: SessionRow, in section: SessionOrdering.Section, under chief: SessionRow?) -> some View {
        let elsewhere = chief == nil ? row.chief(among: hub.rows)?.title : nil
        #if targetEnvironment(macCatalyst)
        if sidebar {
            MacSessionRow(row: row, multiHost: hub.multiHost, isOpen: row.key == openKey, led: chief != nil, from: scene.from(row)).macSidebarRow()
        } else {
            SessionRowView(row: row, multiHost: false, shownSpace: row.spaceName == section.id ? section.id : nil, isOpen: row.key == openKey, under: chief, elsewhere: elsewhere) { if moves.takesTap { scene.openClicked(row.key) } }.equatable().modifier(UnderNames(on: chief != nil))
        }
        #else
        // Under a Space's name, its rows say their project alone.
        SessionRowView(row: row, multiHost: false, dense: sidebar, selectable: sidebar, shownSpace: row.spaceName == section.id ? section.id : nil, isOpen: row.key == openKey, openOn: scene.openElsewhere(row.key), under: chief, elsewhere: elsewhere) { if moves.takesTap { scene.openClicked(row.key) } }
            .equatable()
            .modifier(UnderNames(on: chief != nil, narrow: sidebar))
        #endif
    }

    private func noteRow(_ note: NotesModel.Summary, showsProject: Bool, place: CardPlace) -> some View {
        NoteListRow(note: note, scene: scene, showsProject: showsProject, sidebar: sidebar, place: place)
            .modifier(SidebarRowGround(selected: note.key == openKey, on: sidebar))
    }

    private func move(_ rows: [SessionRow], lines: [String], from: Int, to: Int, order: DevicePreferences.SessionOrder) {
        let orders = SessionOrdering.dropped(lines, from: from, to: to, in: rows, order: order)
        // Every row's new place at once, then the list: one after another, a long project's
        // drag waited out a round trip per row before the order settled.
        Task {
            let writes = orders.map { key, order in
                Task { @MainActor in try? await hub.client(forKey: key).order(SessionKey(key)?.uid ?? key, order) }
            }
            for write in writes { _ = await write.value }
            hub.refresh()
        }
    }
}

/// A note in a session list: opens it, drags into a pane, deletes with a swipe.
struct NoteListRow: View {
    let note: NotesModel.Summary
    let scene: SceneModel
    var showsProject: Bool
    var sidebar = false
    /// Its place on a block's card; nil in a list of notes alone.
    var place: CardPlace? = nil
    @Environment(\.theme) private var theme

    var body: some View {
        if let place { row.inboxRow(place, on: !sidebar, air: 8) } else { row.ahRow(!sidebar) }
    }

    private var row: some View {
        line
            .tag(note.key)
            .draggable(SessionDrag(key: note.key))
            .contextMenu { NoteRowMenu(note: note, scene: scene) }
            .swipeActions(edge: .trailing) {
                Button { scene.sheet = .noteDelete(note.id) } label: { Image(systemName: "trash") }.tint(theme.danger).accessibilityLabel("Delete")
                .help("Delete")
            }
    }
}

extension NoteListRow {
    @ViewBuilder fileprivate var line: some View {
        #if targetEnvironment(macCatalyst)
        if sidebar { MacNoteRow(note: note).macSidebarRow() } else {
            NoteRowView(note: note, showsProject: showsProject) { scene.open(note.key) }
        }
        #else
        NoteRowView(note: note, dense: sidebar, showsProject: showsProject) { scene.open(note.key) }
        #endif
    }
}

/// A session's long-press menu, the same wherever its row is (sidebar, Inbox, Search).
struct SessionRowMenu: View {
    let row: SessionRow
    let scene: SceneModel
    let hub: HubStore

    var body: some View {
        Button("Open", systemImage: "arrow.up.right") { scene.open(row.key) }
        if MacCheck.on {
            // About ten entries at the first level; the rest one step further, by name.
            pinAndLink
            Menu("Open In", systemImage: "arrow.up.forward.app") {
                places
                Divider()
                folder
            }
            if continues { Menu("Continue In", systemImage: SessionAction.Step.next.symbol) { next } }
        } else {
            places
            pinAndLink
            folder
            next
        }
        if hub.placesSpaces(host: row.isLocal ? nil : row.host) {
            MoveToSpaceMenu(row: row, scene: scene, hub: hub)
        } else if hub.state(host: row.isLocal ? nil : row.host)?.supports("spaces", version: 2) == true {
            let hostSpaces = hub.inboxChoices.filter { $0.host == row.host }
            if !hostSpaces.isEmpty {
                Menu("Move to Space", systemImage: "folder.badge.plus") {
                    ForEach(hostSpaces, id: \.self) { sp in
                        let current = (row.dto.space ?? row.dto.project) == sp.name
                        Button {
                            let api = hub.client(host: row.isLocal ? nil : row.host)
                            Task {
                                do {
                                    _ = try await api.setSessionSpace(row.uid, space: sp.name)
                                    hub.refresh(host: row.isLocal ? nil : row.host)
                                    scene.toast("Moved to \(sp.name)")
                                } catch {
                                    scene.toast(APIError.wrap(error).message, error: true)
                                }
                            }
                        } label: {
                            Label(sp.name, systemImage: current ? "checkmark" : "folder")
                        }
                    }
                    if row.dto.space != nil {
                        Divider()
                        Button("Reset to Folder Default") {
                            let api = hub.client(host: row.isLocal ? nil : row.host)
                            Task {
                                do {
                                    _ = try await api.setSessionSpace(row.uid, space: nil)
                                    hub.refresh(host: row.isLocal ? nil : row.host)
                                    scene.toast("Reset Space to folder default")
                                } catch {
                                    scene.toast(APIError.wrap(error).message, error: true)
                                }
                            }
                        }
                    }
                }
            }
        }
        if hub.state(host: row.isLocal ? nil : row.host)?.supports("supervision") == true {
            let spaceName = row.spaceName ?? ""
            let hostChiefs = hub.rows.filter {
                $0.host == row.host && $0.uid != row.uid && $0.dto.supervision?.role == .chief
                    && ($0.dto.supervision?.space == nil || $0.dto.supervision?.space == spaceName)
            }
            Menu("Supervision", systemImage: "crown") {
                if row.dto.supervision?.role != .chief && row.dto.agent != nil {
                    Button("Promote to Chief of Staff", systemImage: "crown.fill") {
                        let api = hub.client(host: row.isLocal ? nil : row.host)
                        Task {
                            do {
                                _ = try await api.setSupervision(
                                    row.uid,
                                    patch: SupervisionPatch(role: .set(.chief), managedBy: .clear, space: spaceName.isEmpty ? .keep : .set(spaceName))
                                )
                                hub.refresh(host: row.isLocal ? nil : row.host)
                                scene.toast("\(row.title) is now Chief of Staff")
                            } catch {
                                scene.toast(APIError.wrap(error).message, error: true)
                            }
                        }
                    }
                }
                if !hostChiefs.isEmpty && row.dto.supervision?.role != .chief {
                    ForEach(hostChiefs) { chief in
                        Button("Assign to \(chief.title)", systemImage: "person.badge.shield.checkmark") {
                            let api = hub.client(host: row.isLocal ? nil : row.host)
                            Task {
                                do {
                                    _ = try await api.setSupervision(
                                        row.uid,
                                        patch: SupervisionPatch(role: .set(.worker), managedBy: .set(chief.uid), muteAlerts: .set(true))
                                    )
                                    hub.refresh(host: row.isLocal ? nil : row.host)
                                    scene.toast("Assigned to \(chief.title)")
                                } catch {
                                    scene.toast(APIError.wrap(error).message, error: true)
                                }
                            }
                        }
                    }
                }
                if row.dto.supervision?.managedBy != nil || row.dto.supervision?.role != nil {
                    Divider()
                    Button("Release from Supervision", systemImage: "person.crop.circle.badge.minus") {
                        let api = hub.client(host: row.isLocal ? nil : row.host)
                        Task {
                            do {
                                _ = try await api.setSupervision(
                                    row.uid,
                                    patch: SupervisionPatch(role: .clear, managedBy: .clear, space: .clear, muteAlerts: .clear)
                                )
                                hub.refresh(host: row.isLocal ? nil : row.host)
                                scene.toast("Released \(row.title)")
                            } catch {
                                scene.toast(APIError.wrap(error).message, error: true)
                            }
                        }
                    }
                }
            }
        }
        Divider()
        Button("Terminate…", systemImage: "xmark.octagon", role: .destructive) { scene.sheet = .confirmTerminate(row.key) }
    }

    @ViewBuilder private var places: some View {
        if hub.reach(row).actions, hub.state(host: row.isLocal ? nil : row.host)?.supports("attachedTerminal") == true {
            Button("Terminal", systemImage: "terminal") {
                scene.open(row.key)
                scene.session(row.key)?.panel = .terminal
            }
        }
        if !scene.narrow {
            Button("Open as New Pane", systemImage: "rectangle.split.2x1") { scene.run(.openAsPane(row.key)) }
        }
        if scene.openWindow != nil {
            Button("Open in New Window", systemImage: "macwindow.badge.plus") { scene.openInNewWindow(row.key) }
        }
    }

    @ViewBuilder private var pinAndLink: some View {
        Button(row.dto.pinned ? "Unpin" : "Pin", systemImage: row.dto.pinned ? "pin.slash" : "pin") { SessionPin.toggle(row, scene: scene, hub: hub) }
        // To paste into another session's box, as the session's own menu has it.
        if scene.link(to: Place(.session(row.key))) != nil {
            Button("Copy Link", systemImage: "link") { scene.copyLink(to: Place(.session(row.key))) }
        }
    }

    @ViewBuilder private var folder: some View {
        // Its folder, when it's on this Mac's disk, as the Session menu has it for the one in front.
        if scene.localFolder(for: row) != nil {
            Button("Show in Finder", systemImage: CommandCatalog.icon("reveal-in-finder")) { scene.open(folderOf: row, in: .finder) }
            // On a Mac they're in Open In already.
            if MacCheck.on { openers } else { Menu("Open In", systemImage: "arrow.up.forward.app") { openers } }
        }
    }

    private var openers: some View {
        ForEach(scene.app.folderOpeners) { opener in
            Button(opener.title, systemImage: opener.symbol) { scene.open(folderOf: row, in: opener) }
        }
    }

    private var continues: Bool {
        row.dto.agent != nil && row.dto.feed != nil && hub.reach(row).actions || MoveRules.offered(row, machines: hub.machines)
    }

    @ViewBuilder private var next: some View {
        if row.dto.agent != nil && row.dto.feed != nil && hub.reach(row).actions {
            Button("Continue in Another Agent…", systemImage: CommandCatalog.icon("continue-in")) { scene.sheet = .continueIn(key: row.key, preset: nil) }
        }
        if MoveRules.offered(row, machines: hub.machines) {
            Button("Move to Another Machine…", systemImage: "desktopcomputer") { scene.sheet = .move(row.key) }
        }
    }
}

/// A session's row swiped, wherever it is: right pins it (or unpins), left terminates it,
/// through the same confirmation the menu's Terminate… asks for.
struct SessionSwipes: ViewModifier {
    let row: SessionRow
    let scene: SceneModel
    let hub: HubStore
    @Environment(\.theme) private var theme

    func body(content: Content) -> some View {
        content
            .swipeActions(edge: .leading) {
                Button {
                    SessionPin.toggle(row, scene: scene, hub: hub)
                } label: {
                    Image(systemName: row.dto.pinned ? "pin.slash" : "pin")
                }
                .accessibilityLabel(row.dto.pinned ? "Unpin" : "Pin")
                .tint(theme.swipe(\.limited))
            }
            .swipeActions(edge: .trailing) {
                // A glyph alone: given a title too, the system draws the action as a wide pill
                // with the word beneath, and the glyph looked stretched in it. Red by tint, not
                // role: a destructive action swiped all the way is taken for the row's deletion,
                // and the list aborts when the row is still there (it is, until the sheet says).
                Button { scene.sheet = .confirmTerminate(row.key) } label: { Image(systemName: "xmark.octagon") }
                    .accessibilityLabel("Terminate")
                    .help("Terminate")
                    .tint(theme.swipe(\.danger))
            }
            // A Mac has no swipe to find them: the same two under the pointer.
            .macHoverActions(alignment: .trailing) {
                #if targetEnvironment(macCatalyst)
                HoverAction(title: row.dto.pinned ? "Unpin" : "Pin", symbol: row.dto.pinned ? "pin.slash" : "pin") { SessionPin.toggle(row, scene: scene, hub: hub) }
                HoverAction(title: "Terminate…", symbol: "xmark.octagon") { scene.sheet = .confirmTerminate(row.key) }
                #endif
            }
    }
}

/// Pin or unpin a session's row, on every device. The row shows it; only a failure is said.
@MainActor
enum SessionPin {
    static func toggle(_ row: SessionRow, scene: SceneModel, hub: HubStore) {
        let nextPinned = !row.dto.pinned
        Haptics.tap()
        Task {
            do {
                try await hub.client(forKey: row.key).pin(row.uid, pinned: nextPinned)
                hub.refresh()
            } catch {
                Haptics.failure()
                scene.toast("Couldn’t \(nextPinned ? "pin" : "unpin") “\(row.title)”: \(APIError.wrap(error).message)", error: true)
                hub.refresh()
            }
        }
    }
}

extension View {
    func sessionSwipes(row: SessionRow, scene: SceneModel, hub: HubStore) -> some View { modifier(SessionSwipes(row: row, scene: scene, hub: hub)) }
}

/// Move to Space… on a `spaces` 3 host (SPC-6, SPC-8): any of its Spaces, back to its project's
/// (when that project is attached to one it isn't in now), or none; a check by the one it's in.
struct MoveToSpaceMenu: View {
    let row: SessionRow
    let scene: SceneModel
    let hub: HubStore

    private var hostParam: String? { row.isLocal ? nil : row.host }

    var body: some View {
        let spaces = hub.spaces.list(host: row.host)?.spaces.filter { $0.kind == .space } ?? []
        let home = hub.state(host: hostParam)?.home
        let projectSpace = SpacePlacement.attachedSpace(folder: row.dto.projectPath, spaces: spaces, home: home)
        let current = row.spaceName
        Menu("Move to Space", systemImage: "square.stack.3d.up") {
            MenuSection(current.map { "In \($0)" } ?? "In no Space") {
                ForEach(spaces) { space in
                    Button { move(to: space.name, said: "Moved to \(space.name)") } label: {
                        Label(space.name, systemImage: current == space.name ? "checkmark" : "square.stack.3d.up")
                    }
                    .disabled(current == space.name)
                }
            }
            Section {
                if let projectSpace, current != projectSpace {
                    Button { move(to: nil, said: "Back in \(projectSpace), its project’s Space") } label: {
                        Label("Its Project’s Space (\(projectSpace))", systemImage: "arrow.uturn.backward")
                    }
                }
                Button { move(to: "", said: "Not in a Space") } label: {
                    Label("No Space", systemImage: current == nil ? "checkmark" : "tray")
                }
                .disabled(current == nil)
            }
            // New Space is made on the hub.
            if row.isLocal {
                Section {
                    Button("New Space…", systemImage: "plus") { scene.sheet = .newSpace(project: row.dto.projectPath.isEmpty ? nil : row.dto.projectPath) }
                }
            }
        }
        .accessibilityIdentifier("move-to-space")
    }

    /// `space`: a Space's name; `""` none; nil back to its project's (PUT /api/sessions/:uid/space).
    private func move(to space: String?, said: String) {
        let api = hub.client(host: hostParam)
        Task {
            do {
                _ = try await api.setSessionSpace(row.uid, space: space)
                hub.refresh(host: hostParam)
                scene.toast(said)
            } catch {
                scene.toast(APIError.wrap(error).message, error: true)
            }
        }
    }
}

/// A past conversation (ended, or found on the host): resume, fork, hide. In Search, and in
/// an empty Inbox's recent ones.
struct HistoryRowView: View {
    let item: HistoryRow
    let scene: SceneModel
    let hub: HubStore
    /// The keyboard's row, in a Mac's search.
    var lit = false
    @Environment(\.theme) private var theme
    @Environment(\.dynamicTypeSize) private var typeSize
    /// A resume on its way: a second swipe or menu tap waits for it, not a second session.
    @State private var resuming = false

    var body: some View {
        row
        .swipeActions(edge: .leading) {
            if item.dto.moving == nil { Button { resume() } label: { Image(systemName: "play.fill") }.accessibilityLabel("Resume").tint(theme.swipe(\.done)) }
        }
        .swipeActions(edge: .trailing) {
            // Red by tint, not role, as a session's Terminate is: the row stays until the
            // host's list comes back without it.
            Button { hide() } label: { Image(systemName: "eye.slash") }.accessibilityLabel("Hide")
            .help("Hide")
            .tint(theme.swipe(\.danger))
        }
        .contextMenu {
            if item.dto.moving == nil { Button("Resume", systemImage: "play") { resume() } }
            if item.dto.harness != "shell", hub.reach(item).actions {
                Button("Fork…", systemImage: "arrow.branch") { scene.sheet = .fork(item.id) }
                Button("Continue in Another Agent…", systemImage: CommandCatalog.icon("continue-in")) { scene.sheet = .continueIn(key: item.id, preset: nil) }
            }
            if MoveRules.offered(item, machines: hub.machines) {
                Button("Move to Another Machine…", systemImage: "desktopcomputer") { scene.sheet = .move(item.id) }
            }
            Button("Hide from History", systemImage: "eye.slash", role: .destructive) { hide() }
        }
    }

    private var place: String {
        [item.dto.moving?.words, item.place(multiHost: hub.multiHost), item.dto.host?.online == false ? "unavailable" : nil, item.dto.project, item.dto.fork.map { "fork of \($0.parentTitle)" }, item.dto.continued.map { c in "↪\u{FE0E} from \(hub.presets(host: item.isLocal ? nil : item.host).first { $0.id == c.fromHarness }?.name ?? c.fromHarness)" }].compactMap { $0 }.joined(separator: " · ")
    }

    @ViewBuilder private var row: some View {
        #if targetEnvironment(macCatalyst)
        MacSearchRow(title: item.dto.title, detail: place, at: item.dto.at, pinned: item.dto.pinned, lit: lit) { scene.open(item.id) } mark: {
            AgentMark(agent: item.dto.harness == "shell" ? nil : item.dto.harness, size: 16, bare: true).frame(width: 22)
        }
        #else
        Button {
            scene.open(item.id)
        } label: {
            HStack(spacing: InboxView.markGap) {
                AgentMark(agent: item.dto.harness == "shell" ? nil : item.dto.harness, size: InboxView.rowMark)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 4) {
                        if item.dto.pinned { Image(systemName: "pin.fill").font(.ah(.caption2)).foregroundStyle(theme.faint) }
                        Text(item.dto.title).lineLimit(typeSize.isAccessibilitySize ? 3 : 1).foregroundStyle(theme.text)
                    }
                    Text(place)
                        .font(.ah(.caption)).foregroundStyle(theme.muted).lineLimit(1)
                    if typeSize.isAccessibilitySize { Elapsed(seconds: item.dto.at).font(.ah(.caption)).foregroundStyle(theme.faint) }
                }
                Spacer()
                if !typeSize.isAccessibilitySize { Elapsed(seconds: item.dto.at, short: true).font(.ah(.caption).monospacedDigit()).foregroundStyle(theme.faint) }
            }
            .frame(minHeight: InboxView.sessionRow)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .ahHover()
        #endif
    }

    private func resume() {
        guard !resuming else { return }
        resuming = true
        Task {
            defer { resuming = false }
            let api = hub.client(host: item.isLocal ? nil : item.host)
            do {
                let result = try await api.resume(item.dto.ref)
                hub.refresh(host: item.isLocal ? nil : item.host)
                scene.open(item.isLocal ? result.uid : "\(item.host)/\(result.uid)")
            } catch {
                scene.toast("Couldn’t resume: \(APIError.wrap(error).message)", error: true)
            }
        }
    }

    /// Out of History on every device; a host that refuses says so, instead of the row
    /// staying with nothing said.
    private func hide() {
        Task {
            do {
                try await hub.client(host: item.isLocal ? nil : item.host).forget(item.dto.ref)
            } catch {
                scene.toast("Couldn’t hide “\(item.dto.title)”: \(APIError.wrap(error).message)", error: true)
            }
            hub.refresh(host: item.isLocal ? nil : item.host)
        }
    }
}

/// The Inbox's search: every session, running and past (History lives here), narrowed as
/// words are typed, then what was said, full text, in every conversation and side chat on
/// every host. Rows of the Inbox's list, in place of what needs you while the search is open.
/// Where a past conversation's row stands: on the Mac it brings its own line.
private struct HistoryPlace: ViewModifier {
    let place: CardPlace
    func body(content: Content) -> some View { if MacCheck.on { content } else { content.inboxRow(place) } }
}

/// The last row of a group of results: the rest of them.
private struct ResultsMore: ViewModifier {
    let place: CardPlace
    func body(content: Content) -> some View {
        if MacCheck.on { content.ahRow() } else {
            content.frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).inboxRow(place)
        }
    }
}

/// Search, asked again quietly while its answer may miss something (`SearchModel.askAgain`): only while the page
/// is in view and the app in front.
struct AsksAgain: ViewModifier {
    let scene: SceneModel
    let model: SearchModel
    var on = true

    func body(content: Content) -> some View {
        let asks = on && model.response?.building == true && !scene.inBackground
        content.task(id: asks) { if asks { await model.askAgain() } }
    }
}

struct SearchResults: View {
    let scene: SceneModel
    @Bindable var model: SearchModel
    /// The Inbox's one project, when its chevron chose one: the lists keep to it too.
    var project: InboxProject? = nil
    @Environment(\.theme.inRow) private var theme
    /// For words that stand on the page, between the cards.
    @Environment(\.theme) private var page
    /// "You" / "Agent" beside an excerpt, as wide as the text size makes them.
    @ScaledMetric(relativeTo: .caption2) private var speakerWidth: CGFloat = 38
    /// The whole of History under what's typed, not only its first rows.
    @State private var allHistory = false

    /// Where and when: the project (the folder's name), how long ago, and the host when
    /// there's more than one. The time is as short as the rows' over it ("20m"); `spoken`, in full.
    private func searchMeta(_ hit: SearchHit, live: SessionRow?, spoken: Bool = false) -> String {
        let project = live?.dto.project ?? (hit.cwd as NSString).lastPathComponent
        let at = hit.at / 1000
        let when = hit.at <= 0 ? nil : spoken ? Date(timeIntervalSince1970: at).formatted(.relative(presentation: .named)) : ElapsedWords.short(since: at, now: Date().timeIntervalSince1970)
        let host = (scene.hub?.multiHost ?? false) || hit.hostId != nil ? hit.host : nil
        return [project, when, host].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    #if targetEnvironment(macCatalyst)
    /// The same on the rows' edges: the conversation, the lines that matched, and how many at the end.
    private func macHitRow(_ hit: SearchHit, lit: Bool) -> some View {
        Button { scene.openHit(hit) } label: {
            let live = hit.uid.flatMap { uid in scene.hub?.rows.first { $0.uid == uid } }
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                AgentMark(agent: hit.kind == "chat" ? nil : hit.harness, size: 16, bare: true).frame(width: 22).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 3 }
                VStack(alignment: .leading, spacing: MacSpace.line) {
                    MacNamed(spacing: 6) {
                        Text(live?.title ?? hit.title).font(.ah(.body)).foregroundStyle(theme.text)
                    } detail: {
                        Text([hit.kind == "chat" ? "side chat" : nil, searchMeta(hit, live: live)].compactMap { $0 }.joined(separator: " · ")).font(.ah(.caption)).foregroundStyle(theme.muted)
                            .accessibilityLabel([hit.kind == "chat" ? "side chat" : nil, searchMeta(hit, live: live, spoken: true)].compactMap { $0 }.joined(separator: " · "))
                    }
                    .lineLimit(1)
                    ForEach(Array(hit.excerpts.prefix(2).enumerated()), id: \.offset) { _, excerpt in
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            Text(searchSpeaker(excerpt.role)).font(.ah(.caption)).foregroundStyle(theme.muted).frame(width: speakerWidth, alignment: .leading)
                            HighlightedSnippet(snippet: excerpt.snippet, lines: 2)
                        }
                    }
                }
                Spacer(minLength: MacSpace.m)
                Text("\(hit.matches) match\(hit.matches == 1 ? "" : "es")").font(.ah(.caption)).foregroundStyle(theme.muted).fixedSize()
            }
            .padding(.horizontal, MacSpace.l)
            .padding(.vertical, MacSpace.s)
            .background { if lit { MacInboxRow.lit(theme) } }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .ahHover(mac: MacInboxRow.shape)
        .modifier(MacSearchPlace())
    }
    #endif

    /// The filters as chips: each says what it's set to, in the accent once it narrows. They
    /// keep their words whole and scroll sideways when they run out of room (large type cut
    /// them to "Anyo…" and "Any ti…").
    private var filters: some View {
        ScrollView(.horizontal, showsIndicators: false) { filterChips }
            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            #if targetEnvironment(macCatalyst)
            // The first chip starts where the rows do.
            .contentMargins(.leading, MacSpace.l, for: .scrollContent)
            #else
            // The first chip starts where the title and the rows do; they still scroll off the edges.
            .contentMargins(.horizontal, 16, for: .scrollContent)
            #endif
    }

    /// A phone's and an iPad's filters are chips in the page. A Mac's are in its window bar
    /// (`MacWindowToolbar`), and the page has only those that narrow it, each a click from gone.
    @ViewBuilder private var narrowing: some View {
        if MacCheck.on {
            let on = narrowed
            HStack(spacing: MacSpace.s) {
                ForEach(on, id: \.title) { filter in
                    Button(action: filter.clear) {
                        HStack(spacing: 6) {
                            Text(filter.title).lineLimit(1)
                            Image(systemName: "xmark").font(.system(size: 9, weight: .semibold)).foregroundStyle(theme.muted)
                        }
                        .font(.ah(.callout)).foregroundStyle(theme.text)
                        .padding(.horizontal, 10).frame(height: 28)
                        .background(theme.text.opacity(0.08), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .ahHover(mac: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .help("Remove This Filter")
                    .accessibilityLabel("Remove filter: \(filter.title)")
                }
            }
            // `MacInboxRow.edge`, which only the Mac's build has.
            .padding(.leading, MacSpace.l + 32)
            // With none on it takes no room: the results start under the bar, as the Inbox does.
            .frame(maxWidth: .infinity, minHeight: on.isEmpty ? 1 : 28, maxHeight: on.isEmpty ? 1 : 28, alignment: .leading)
            .padding(.vertical, on.isEmpty ? 0 : MacSpace.xs)
            .overlay(alignment: .topTrailing) {
                if model.searching {
                    ProgressView().controlSize(.small).afterABeat(.milliseconds(250)).accessibilityLabel("Searching")
                        .padding(.trailing, MacSpace.l).offset(y: on.isEmpty ? MacSpace.m : MacSpace.xs)
                }
            }
        } else {
            filters
        }
    }

    private var narrowed: [(title: String, clear: () -> Void)] {
        var on: [(title: String, clear: () -> Void)] = []
        if let project { on.append((project.title, { scene.inboxProject = nil })) }
        for status in SessionStatusFilter.allCases where model.statuses.contains(status) { on.append((status.label, { model.statuses.remove(status) })) }
        if let scope = model.query.scope { on.append((scope == "chats" ? "Side chats" : "Transcripts", { model.query.scope = nil })) }
        if let role = model.query.role { on.append((role == "user" ? "Said by you" : "Said by the agent", { model.query.role = nil })) }
        if model.query.from != nil { on.append((SearchSince(from: model.query.from).label, { model.query.from = nil })) }
        if let host = model.query.host { on.append((host, { model.query.host = nil })) }
        return on
    }

    /// The filters' row. On a Mac it's a section of its own, a short step over the first group:
    /// the groups' step there pushed the first one down.
    private struct Narrowing<Row: View>: View {
        @ViewBuilder let row: Row
        var body: some View {
            if MacCheck.on { Section { row }.listSectionSpacing(12) } else { row }
        }
    }

    /// A group of results under its name. On a Mac the name is a line of the list, over the rows'
    /// own words: a list's header stands on an edge of its own.
    @ViewBuilder private func group<Rows: View>(_ title: String, _ count: Int, @ViewBuilder rows: () -> Rows) -> some View {
        #if targetEnvironment(macCatalyst)
        Section {
            AhSectionHeader(title: title, count: count)
                .padding(.leading, MacInboxRow.edge)
                .padding(.bottom, MacSpace.s)
                .frame(maxWidth: .infinity, alignment: .leading)
                .modifier(MacSearchPlace())
            rows()
        }
        #else
        AhSection { rows() } header: { InboxHeading(title: title, count: count) }
        #endif
    }

    private var filterChips: some View {
        HStack(spacing: 8) {
            // Where the sessions stand, any of several: first, as the lists it narrows come first (what
            // was said has no status). The menu stays open while they're ticked.
            Menu {
                Button("Any status") { model.statuses = [] }
                Divider()
                ForEach(SessionStatusFilter.allCases, id: \.self) { status in
                    Toggle(status.label, isOn: Binding(
                        get: { model.statuses.contains(status) },
                        set: { on in if on { model.statuses.insert(status) } else { model.statuses.remove(status) } }
                    ))
                }
            } label: {
                filterChip(SessionStatusFilter.label(model.statuses), symbol: "circle.lefthalf.filled", on: !model.statuses.isEmpty)
            }
            .menuActionDismissBehavior(.disabled)
            .accessibilityIdentifier("search-status")
            // Where the words are looked for (what the bar's scopes did on Search's own page).
            Menu {
                Picker("Look in", selection: $model.query.scopeOrAll) {
                    Text("Everything").tag("all")
                    Text("Transcripts").tag("transcripts")
                    Text("Side chats").tag("chats")
                }
            } label: {
                filterChip(model.query.scopeOrAll == "transcripts" ? "Transcripts" : model.query.scopeOrAll == "chats" ? "Side chats" : "Everything", symbol: "text.magnifyingglass", on: model.query.scope != nil)
            }
            Menu {
                Picker("Who said it", selection: $model.query.role) {
                    Text("Anyone").tag(String?.none)
                    Text("You").tag(Optional("user"))
                    Text("The agent").tag(Optional("assistant"))
                }
            } label: {
                filterChip(model.query.role == "user" ? "You" : model.query.role == "assistant" ? "The agent" : "Anyone", symbol: "person.2", on: model.query.role != nil)
            }
            Menu {
                Picker("When", selection: Binding(get: { SearchSince(from: model.query.from) }, set: { model.query.from = $0.from })) {
                    ForEach(SearchSince.allCases, id: \.self) { Text($0.label).tag($0) }
                }
            } label: {
                filterChip(SearchSince(from: model.query.from).label, symbol: "calendar", on: model.query.from != nil)
            }
            if let hub = scene.hub, hub.multiHost {
                Menu {
                    Picker("Host", selection: $model.query.host) {
                        Text("Every host").tag(String?.none)
                        ForEach(hub.hosts, id: \.name) { Text($0.name).tag(Optional($0.name)) }
                    }
                } label: {
                    filterChip(model.query.host ?? "Every host", symbol: "server.rack", on: model.query.host != nil)
                }
            }
            // A new query on its way while the last one's answers still show: they stayed
            // up with nothing to say they were about to change.
            if model.searching {
                ProgressView().controlSize(.small).afterABeat(.milliseconds(250)).accessibilityLabel("Searching")
            }
        }
        .menuOrder(.fixed)
        #if targetEnvironment(macCatalyst)
        .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden)
        #endif
    }

    private func filterChip(_ title: String, symbol: String, on: Bool) -> some View {
        HStack(spacing: 5) {
            Image(systemName: symbol).imageScale(.small)
            Text(title).lineLimit(1)
            Image(systemName: "chevron.down").font(.ah(.caption2).weight(.semibold))
        }
        .font(Font.ah(MacCheck.on ? .callout : .footnote).weight(.rests))
        .foregroundStyle(on ? (MacCheck.on ? theme.text : theme.accent) : page.text2)
        .padding(.horizontal, MacCheck.on ? 10 : 12)
        .frame(minHeight: MacCheck.on ? 28 : 32)
        .modifier(MacChipGround(on: on))
    }

    /// A chip's ground: a Mac's is a flat, neutral button, stronger while it narrows.
    private struct MacChipGround: ViewModifier {
        let on: Bool
        @Environment(\.theme) private var theme
        func body(content: Content) -> some View {
            if MacCheck.on {
                let shape = RoundedRectangle(cornerRadius: 6, style: .continuous)
                content.background(theme.text.opacity(on ? 0.16 : 0.06), in: shape).contentShape(shape).fixedSize()
            } else {
                content.modifier(ChipGround(on: on))
            }
        }
    }

    private struct ChipGround: ViewModifier {
        let on: Bool
        @Environment(\.theme) private var theme
        func body(content: Content) -> some View {
            content
        .background(on ? theme.accentTint : theme.tile, in: Capsule())
        .overlay(Capsule().strokeBorder(on ? theme.accentLine : theme.line, lineWidth: 1))
        .contentShape(Capsule())
        .fixedSize()
        }
    }

    private static let filterInsets: EdgeInsets = MacCheck.on ? EdgeInsets() : EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0)

    /// The results' keys as they stand on the page, for ↑ and ↓. A step at a time, its types
    /// written down: in one expression it took Xcode 26 too long to check.
    private static func order(live: [SessionRow], notes: [NotesModel.Summary], past: [HistoryRow], found: Int) -> [String] {
        var order: [String] = []
        for row in live { order.append(row.key) }
        for note in notes { order.append(note.key) }
        for item in past { order.append(item.id) }
        for index in 0..<found { order.append(SearchModel.key(ofHit: index)) }
        return order
    }

    /// A past conversation's rows shown while words are typed, before Show All: what the
    /// index found stays in sight under them.
    private static let historyWhileTyping = 5

    /// One thing the index found: where it was said, and the lines that matched.
    private func hitRow(_ hit: SearchHit, _ place: CardPlace) -> some View {
        Button {
            scene.openHit(hit)
        } label: {
            let live = hit.uid.flatMap { uid in scene.hub?.rows.first { $0.uid == uid } }
            HStack(alignment: .top, spacing: InboxView.markGap) {
                AgentMark(agent: hit.kind == "chat" ? nil : hit.harness, size: InboxView.rowMark)
                VStack(alignment: .leading, spacing: 4) {
                    HStack(alignment: .firstTextBaseline) {
                        Text(live?.title ?? hit.title).font(.ah(.body)).foregroundStyle(theme.text).lineLimit(1)
                        if hit.kind == "chat" { Text("side chat").font(.ah(.caption2).weight(.semibold)).foregroundStyle(theme.muted) }
                        Spacer()
                        Text("\(hit.matches) match\(hit.matches == 1 ? "" : "es")").font(.ah(.caption)).foregroundStyle(theme.faint)
                    }
                    ForEach(Array(hit.excerpts.prefix(2).enumerated()), id: \.offset) { _, excerpt in
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            Text(searchSpeaker(excerpt.role)).font(.ah(.caption2).weight(.semibold)).foregroundStyle(theme.faint).frame(width: speakerWidth, alignment: .leading)
                            HighlightedSnippet(snippet: excerpt.snippet, lines: 3)
                        }
                    }
                    Text(searchMeta(hit, live: live)).font(.ah(.caption2)).foregroundStyle(theme.faint).lineLimit(1)
                        .accessibilityLabel(searchMeta(hit, live: live, spoken: true))
                }
            }
            #if targetEnvironment(macCatalyst)
            .padding(.vertical, 4)
            #else
            .padding(.vertical, 12)
            #endif
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .ahHover()
        .inboxRow(place)
    }

    /// Past conversations of one group, on its card; `more`: "Show All" ends it.
    private func pastRows(_ rows: [HistoryRow], _ hub: HubStore, on group: String, more: Bool = false) -> some View {
        ForEach(Array(rows.enumerated()), id: \.element.id) { index, item in
            HistoryRowView(item: item, scene: scene, hub: hub, lit: MacCheck.on && model.pick == item.id)
                .modifier(HistoryPlace(place: CardPlace(index, of: rows.count + (more ? 1 : 0), on: group)))
        }
    }

    var body: some View {
        let typed = model.query.q.trimmingCharacters(in: .whitespacesAndNewlines)
        // Every session, running or past (History lives here), as the words and chips narrow them.
        let live = scene.hub.map { hub in HistoryFilter.live(hub.rows.filter { project?.holds($0) ?? true }, model.query, statuses: model.statuses) } ?? []
        let past = scene.hub.map { hub in HistoryFilter.past(hub.history.filter { project?.holds($0) ?? true }, model.query, statuses: model.statuses) } ?? []
        let shownPast = typed.isEmpty || allHistory ? past : Array(past.prefix(Self.historyWhileTyping))
        let found = model.response?.results ?? []
        // Notes are this device's: found here, offline too.
        let notes = typed.isEmpty ? [] : scene.notes.search(typed, limit: 8)
        let order: [String] = Self.order(live: live, notes: notes, past: shownPast, found: found.count)
        Group {
            // Who said it, when, where, what state: in the page, always in reach (in the bar they hid
            // behind the search field). When and where narrow the lists too; who said it, what was
            // said; the status, the lists alone.
            Narrowing { narrowing }
                .listRowBackground(Color.clear)
                .listRowInsets(Self.filterInsets)
                .listRowSeparator(.hidden)
                // New words: History's first rows again, not all of it.
                .onChange(of: model.query.q) { _, _ in
                    allHistory = false
                    model.moved = nil
                }
                .onChange(of: order, initial: true) { _, order in model.order = order }
            // Up top, where the eye is: under a page of the last query's results it went unseen.
            if let error = model.error { Banner(text: error, tone: .error, action: ("Retry", { model.search(debounce: .zero) })).listRowBackground(Color.clear) }
            if let hub = scene.hub, !live.isEmpty {
                group("Sessions", live.count) {
                    ForEach(Array(live.enumerated()), id: \.element.id) { index, row in
                        #if targetEnvironment(macCatalyst)
                        MacInboxRow(row: row, multiHost: hub.multiHost, shownSpace: nil, lit: model.pick == row.key, question: true) { scene.openClicked(row.key) }
                            .contextMenu { SessionRowMenu(row: row, scene: scene, hub: hub) }
                            .modifier(MacSearchPlace())
                        #else
                        SessionRowView(row: row, multiHost: hub.multiHost, question: true) { scene.openClicked(row.key) }
                            .contextMenu { SessionRowMenu(row: row, scene: scene, hub: hub) }
                            .sessionSwipes(row: row, scene: scene, hub: hub)
                            .inboxRow(CardPlace(index, of: live.count, on: "sessions"))
                        #endif
                    }
                }
                .flatSection()
            }
            if !notes.isEmpty {
                group("Notes", notes.count) {
                    ForEach(Array(notes.enumerated()), id: \.element.id) { index, note in
                        #if targetEnvironment(macCatalyst)
                        MacSearchRow(title: note.title, detail: note.project?.name ?? "", at: nil, lit: model.pick == note.key) { scene.goTo(note.key) } mark: {
                            Image(systemName: "note.text").font(.system(size: 13, weight: .medium)).foregroundStyle(theme.text2)
                        }
                        .contextMenu { NoteRowMenu(note: note, scene: scene) }
                        #else
                        NoteRowView(note: note, showsProject: true) { scene.goTo(note.key) }
                            .inboxRow(CardPlace(index, of: notes.count, on: "notes"))
                        #endif
                    }
                }
                .flatSection()
            }
            if let hub = scene.hub, !past.isEmpty {
                if typed.isEmpty {
                    // Nothing typed: the whole of History, a day at a time.
                    ForEach(HistoryFilter.byDay(shownPast), id: \.day) { day in
                        group("History · \(day.day)", day.rows.count) {
                            pastRows(day.rows, hub, on: "day:\(day.day)")
                        }
                        .flatSection()
                    }
                } else {
                    group("History", past.count) {
                        let more = shownPast.count < past.count
                        pastRows(shownPast, hub, on: "history", more: more)
                        if more {
                            Button("Show All \(past.count)") { allHistory = true }
                                .modifier(ResultsMore(place: CardPlace(shownPast.count, of: shownPast.count + 1, on: "history")))
                        }
                    }
                    .flatSection()
                }
            }
            if let response = model.response {
                if !response.enabled {
                    Banner(text: "Search is off on this host. Turn it on in Settings → Search.", tone: .warning)
                        .listRowBackground(Color.clear)
                } else if response.building {
                    Banner(text: "Indexing conversations; results may still be partial…", tone: .info)
                        .listRowBackground(Color.clear)
                }
                ForEach(response.notes, id: \.self) { note in
                    Banner(text: "\(note.host): \(note.error)", tone: .warning)
                        .listRowBackground(Color.clear)
                }
                if !found.isEmpty {
                    let rows = found.count + (found.count < response.total ? 1 : 0)
                    group("Said in conversations", response.total) {
                        ForEach(Array(found.enumerated()), id: \.offset) { index, hit in
                            #if targetEnvironment(macCatalyst)
                            macHitRow(hit, lit: model.pick == SearchModel.key(ofHit: index)).id(SearchModel.key(ofHit: index))
                            #else
                            hitRow(hit, CardPlace(index, of: rows, on: "said"))
                            #endif
                        }
                        if found.count < response.total {
                            Button {
                                Task { await model.more() }
                            } label: {
                                // On its way, said where the tap was.
                                HStack(spacing: 8) {
                                    Text("More Results")
                                    if model.loadingMore { ProgressView().controlSize(.small) }
                                }
                            }
                            .disabled(model.loadingMore)
                            .modifier(ResultsMore(place: CardPlace(found.count, of: rows, on: "said")))
                        }
                    }
                    .flatSection()
                }
                if found.isEmpty && live.isEmpty && past.isEmpty && notes.isEmpty && response.enabled && !model.searching {
                    EmptyState(symbol: "magnifyingglass", title: "No Results", message: "No session is called “\(typed)”, and nothing said it. Try fewer or different words.")
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                }
            } else if model.searching && live.isEmpty && past.isEmpty {
                ProgressView().frame(maxWidth: .infinity).padding(.top, 24).listRowBackground(Color.clear)
            }
            if typed.isEmpty && live.isEmpty && past.isEmpty {
                if scene.hub?.awaitingState == true {
                    // Still asking the host: not "nothing yet" for the second that takes.
                    ProgressView().frame(maxWidth: .infinity).padding(.top, 24).listRowBackground(Color.clear)
                } else if scene.hub?.unreached == true {
                    NotConnected(scene: scene)
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                } else if !model.statuses.isEmpty || model.query.from != nil || model.query.host != nil {
                    // There are sessions; the filters left none of them (nothing interrupted, say).
                    EmptyState(symbol: "line.3.horizontal.decrease", title: "No Matching Sessions", message: "No session or past conversation matches these filters.", action: ("Clear Filters", {
                        model.statuses = []
                        model.query.from = nil
                        model.query.host = nil
                    }))
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
                } else {
                    EmptyState(symbol: "text.magnifyingglass", title: "Nothing to Search Yet", message: "Sessions you start, past conversations and what was said in them, on every host, are found here.")
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                }
            }
        }
    }
}

/// Time filters, as milliseconds-since-epoch lower bounds.
enum SearchSince: Hashable, CaseIterable {
    case any, day, week, month

    init(from: Double?) {
        guard let from else { self = .any; return }
        let age = Date().timeIntervalSince1970 * 1000 - from
        self = age <= 86_400_000 * 1.5 ? .day : age <= 86_400_000 * 8 ? .week : .month
    }

    var from: Double? {
        let day = 86_400_000.0
        let now = Date().timeIntervalSince1970 * 1000
        switch self {
        case .any: return nil
        case .day: return now - day
        case .week: return now - 7 * day
        case .month: return now - 30 * day
        }
    }

    var label: String {
        switch self {
        case .any: return "Any time"
        case .day: return "Past day"
        case .week: return "Past week"
        case .month: return "Past month"
        }
    }
}

extension SearchQuery {
    /// The scope picker's value: "all" when unset.
    var scopeOrAll: String {
        get { scope ?? "all" }
        set { scope = newValue == "all" ? nil : newValue }
    }
}

extension InboxView {
    /// A page row's agent mark: 20 pt on a phone, 24 on an iPad and the Mac.
    static var rowMark: CGFloat { UIDevice.current.userInterfaceIdiom == .phone ? 20 : 24 }

    /// From a row's mark to its words.
    static let markGap: CGFloat = 12

    /// A session's row, with its line under its name.
    static var sessionRow: CGFloat {
        #if targetEnvironment(macCatalyst)
        return 48
        #else
        return 64
        #endif
    }

    static var quietRowHeight: CGFloat {
        #if targetEnvironment(macCatalyst)
        return 32
        #else
        return 44
        #endif
    }

    /// One answer in a list of them: a finger's room, or a pointer's.
    static var answerRow: CGFloat {
        #if targetEnvironment(macCatalyst)
        return 36
        #else
        return 48
        #endif
    }

    /// A request that waits its turn, under the open one.
    static var waitingRow: CGFloat {
        #if targetEnvironment(macCatalyst)
        return 44
        #else
        return 64
        #endif
    }

    /// A sidebar row's least height: a finger's on an iPad (`SidebarRowGround` takes the list's own
    /// insets away), a pointer's on a Mac.
    static var sidebarRow: CGFloat {
        #if targetEnvironment(macCatalyst)
        return 24
        #else
        return 44
        #endif
    }

    /// A session's there: two lines.
    static let sidebarSession: CGFloat = 60

    /// The line beside the title ("Nothing needs you."): 15 pt, the Mac's body size on a Mac.
    static var summaryFont: Font {
        #if targetEnvironment(macCatalyst)
        return .ah(.body)
        #else
        return .custom(AhType.ui, size: 15, relativeTo: .subheadline)
        #endif
    }

    /// The search field's side inset: none in a card's width (phone, iPad), the list's margin
    /// on the Mac's full-width list.
    static var searchSide: CGFloat {
        #if targetEnvironment(macCatalyst)
        return 16
        #else
        return 0
        #endif
    }

    /// The title row's end: the Mac's actions sit there, clear of the list's edge.
    static var titleTrailing: CGFloat {
        #if targetEnvironment(macCatalyst)
        return 16
        #else
        return 0
        #endif
    }
}

/// Where a page's words start: on an iPad the title and the headings stand over the rows' names,
/// and the marks hang to their left. A phone has no width for that; the Mac sets its own.
struct InboxTextEdge: ViewModifier {
    @Environment(\.horizontalSizeClass) private var sizeClass

    func body(content: Content) -> some View {
        #if targetEnvironment(macCatalyst)
        content
        #else
        content.padding(.leading, sizeClass == .regular ? InboxView.rowMark + InboxView.markGap : 0)
        #endif
    }
}

extension View {
    /// A group with no heading a screen reader still hears named, its rows their own elements.
    @ViewBuilder func groupLabel(_ label: String?) -> some View {
        if let label { accessibilityElement(children: .contain).accessibilityLabel(label) } else { self }
    }

    func inboxHeading() -> some View {
        modifier(InboxTextEdge())
        #if !targetEnvironment(macCatalyst)
            // 8 to the open request, which keeps 6 round itself; a row's own air is more.
            .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 2, trailing: 16))
        #endif
    }

    /// Lines stand between its rows, not over and under it.
    @ViewBuilder func flatSection() -> some View {
        #if targetEnvironment(macCatalyst)
        self
        #else
        listSectionSeparator(.hidden).cardSection()
        #endif
    }

    /// A row that brings its own height, its mark 16 pt in.
    @ViewBuilder func inboxRow() -> some View {
        #if targetEnvironment(macCatalyst)
        ahRow()
        #else
        ahRow(air: 0)
        #endif
    }
}

/// A row in the iPad's sidebar: 44 high, and the one that's open on a tint of ink. The system fills
/// it with the app's accent, which is what "Needs you" is drawn in, and the icons in it are too. A
/// Mac's is the system's own.
struct SidebarRowGround: ViewModifier {
    let selected: Bool
    var on = true
    @Environment(\.theme) private var theme

    /// Whether a selected sidebar row keeps its ordinary colors.
    static func neutral(_ sidebar: Bool) -> Bool {
        #if targetEnvironment(macCatalyst)
        false
        #else
        sidebar
        #endif
    }

    func body(content: Content) -> some View {
        #if targetEnvironment(macCatalyst)
        content
        #else
        if on {
            content
                .frame(minHeight: InboxView.sidebarRow)
                .background { CellRing(ink: theme.text).allowsHitTesting(false).accessibilityHidden(true) }
                .environment(\.backgroundProminence, .standard)
                .listRowInsets(EdgeInsets(top: 0, leading: 14, bottom: 0, trailing: 14))
                .listRowSeparator(.hidden)
                // On the sidebar's own ground: a row on its way past others is never read through them.
                .listRowBackground(
                    theme.background.overlay {
                        RoundedRectangle(cornerRadius: Corner.row, style: .continuous).fill(selected ? theme.text.opacity(0.1) : .clear)
                    }
                )
        } else {
            content
        }
        #endif
    }
}

/// The iPad's sidebar list: rows as high as a finger needs and no higher.
private struct SidebarRows: ViewModifier {
    func body(content: Content) -> some View {
        #if targetEnvironment(macCatalyst)
        content
        #else
        content
            .environment(\.defaultMinListRowHeight, InboxView.sidebarRow)
        #endif
    }
}

/// A page's name in the sidebar in the text's own color: selected, the system turns it white, for
/// a fill in the accent that isn't there.
private struct SidebarInk: ViewModifier {
    @Environment(\.theme) private var theme

    func body(content: Content) -> some View {
        #if targetEnvironment(macCatalyst)
        content
        #else
        content.foregroundStyle(theme.text)
        #endif
    }
}

/// The keyboard's place on the list cell this is drawn in: the system's halo, round as the row is and
/// in ink, once a key has moved it there. Left alone it's square, in the accent, and stands on the
/// first row from the start wherever a keyboard is attached.
private struct CellRing: UIViewRepresentable {
    let ink: Color

    func makeUIView(context: Context) -> Finder { Finder() }
    func updateUIView(_ view: Finder, context: Context) {
        view.ink = UIColor(ink)
        view.draw()
    }

    final class Finder: UIView {
        var ink = UIColor.label
        private static var moved = false

        override init(frame: CGRect) {
            super.init(frame: frame)
            isUserInteractionEnabled = false
            NotificationCenter.default.addObserver(self, selector: #selector(focusMoved), name: UIFocusSystem.didUpdateNotification, object: nil)
        }

        required init?(coder: NSCoder) { fatalError() }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            draw()
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            draw()
        }

        @objc private func focusMoved(_ note: Notification) {
            guard let context = note.userInfo?[UIFocusSystem.focusUpdateContextUserInfoKey] as? UIFocusUpdateContext else { return }
            Self.moved = !context.focusHeading.isEmpty
            draw()
        }

        func draw() {
            var view = superview
            while let up = view, !(up is UICollectionViewCell) { view = up.superview }
            guard let cell = view else { return }
            guard Self.moved else { return cell.focusEffect = nil }
            cell.tintColor = ink
            cell.focusEffect = UIFocusHaloEffect(roundedRect: cell.bounds.insetBy(dx: 2, dy: 2), cornerRadius: Corner.row - 2, curve: .continuous)
        }
    }
}

/// The Inbox's list, and Search's: flat rows between hairlines, on the page's own ground. Only the
/// open request is raised.
struct FlatListStyle: ViewModifier {
    func body(content: Content) -> some View {
        #if targetEnvironment(macCatalyst)
        content.listStyle(.plain).environment(\.plainRows, true)
        #else
        content.listStyle(.grouped).environment(\.plainRows, true)
        #endif
    }
}

/// Who said what a search found: you, the agent, or neither (`system`: what ah typed for another
/// session or itself, your answers among it).
private func searchSpeaker(_ role: String) -> String {
    switch role {
    case "user": "You"
    case "system": "Other"
    default: "Agent"
    }
}
