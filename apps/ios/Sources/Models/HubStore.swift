import Foundation
import Observation

/// Live state for every host an account reaches (`apps/server/web/useHosts.ts`): the hub itself,
/// plus each online peer it proxies under `/h/<peer>`. One stream per host for the whole
/// app (every window observes this store, none opens its own), merged into one list with
/// keys unique across machines: the uid on the hub, "peer/uid" elsewhere.
@MainActor
@Observable
final class HubStore {
    let api: APIClient
    private(set) var hub = StateUpdate(state: nil, phase: .connecting) {
        didSet {
            let oldState = oldValue.state ?? cachedState
            let newState = hub.state ?? cachedState
            let historyChanged = oldState?.history != newState?.history
                || oldState?.hostname != newState?.hostname
                || oldState?.hosts != newState?.hosts
                || Self.placesSpaces(oldState) != Self.placesSpaces(newState)
            invalidateDerived(historyChanged: historyChanged)
        }
    }
    private(set) var peers: [String: StateUpdate] = [:] {
        didSet {
            let historyChanged = oldValue.keys != peers.keys || peers.contains { name, update in
                oldValue[name]?.state?.history != update.state?.history
                    || Self.placesSpaces(oldValue[name]?.state) != Self.placesSpaces(update.state)
            }
            invalidateDerived(historyChanged: historyChanged)
        }
    }
    /// Optimistically hidden rows (just terminated): gone until the host stops listing them.
    private(set) var hidden: Set<String> = [] {
        didSet {
            derived.rows = nil
            derived.index = nil
            derived.inboxMenu = nil
            refreshSlots()
        }
    }
    /// Answers given here, by session: a request the host took one for is over in every list at
    /// once, whatever the host still says of it (`AnswerHere`).
    private(set) var answers: [String: AnswerHere] = [:] {
        didSet {
            guard answers != oldValue else { return }
            derived.rows = nil
            derived.index = nil
            derived.inboxMenu = nil
            refreshSlots()
        }
    }
    /// The last of them by session, for what it asks next.
    @ObservationIgnored let yours = YourAnswers()
    /// The questions and go-aheads that wait on you, answered from the Inbox or from a session's conversation:
    /// one model for both, so what's written, on its way or answered in one is so in the other.
    @ObservationIgnored private(set) lazy var decisions: JobsModel = {
        let model = JobsModel(api: api, yours: yours)
        model.putInBox = { [weak self] words, session in await self?.put(words, inBoxOf: session) ?? false }
        return model
    }()

    /// The boxes open on this device, by session: each window has its own.
    @ObservationIgnored private var boxes: [String: [Box]] = [:]
    private struct Box { weak var composer: ComposerModel? }

    func opened(_ composer: ComposerModel, of key: String) {
        boxes[key] = (boxes[key] ?? []).filter { $0.composer != nil && $0.composer !== composer } + [Box(composer: composer)]
    }

    /// Words into a session's box, where nothing is, here or on the host. False: they went nowhere.
    private func put(_ words: String, inBoxOf key: String) async -> Bool {
        // One with a conversation: only there is the box always in sight.
        guard let row = row(key), row.dto.feed != nil else { return false }
        let open = (boxes[key] ?? []).compactMap(\.composer)
        guard open.allSatisfy(\.isEmpty) else { return false }
        if let box = open.last { return await box.takeIfEmpty(words) }
        do {
            guard try await api.draft(key)?.text.isEmpty ?? true else { return false }
            _ = try await api.saveDraft(key, text: words)
            return true
        } catch {
            return false
        }
    }
    @ObservationIgnored private var answerStamp = 0
    /// How long the host may go on showing a request it took the answer to.
    @ObservationIgnored var answerPatience: Duration = .seconds(10)
    /// The newest validated hub state seen this run, kept through a disconnect so the UI can
    /// say "as of …" instead of going blank. Not observed: it changes on every tick, and is
    /// only shown once the connection's phase (which is) says it's offline.
    @ObservationIgnored private(set) var lastUpdated: Date?
    /// The hub's session list as it was last time, sealed for this sign-in: shown until the
    /// host answers, so a cold launch isn't blank. Never used to decide what still exists.
    private(set) var cachedState: HubStateDTO? { didSet { invalidateDerived(historyChanged: true) } }
    var onSignedOut: (@MainActor () -> Void)?
    /// Each host's Spaces (`spaces` 1): the Inbox's menu, Space settings, Settings → Spaces.
    let spaces = SpacesStore()
    /// Updating the hub's host from GitHub (`serverUpdate`): the Inbox's banner and Settings → System.
    let hostUpdate: HostUpdater
    /// Comments on a session's changes you haven't sent, by session: until they're sent or cancelled.
    @ObservationIgnored var comments: [String: UnsentComment] = [:]
    /// The host's notes changed (its cursor moved) or it's reachable again: time to sync.
    @ObservationIgnored var onNotes: (@MainActor () -> Void)?
    @ObservationIgnored private var notesSeen: (cursor: Int?, usable: Bool) = (nil, false)

    struct StateCache {
        let load: @MainActor () -> HubStateDTO?
        let store: @MainActor (HubStateDTO) -> Void
    }

    /// The lists every screen reads, made once per change to what they're made from: a
    /// session's screen asks for its row dozens of times a pass, and each ask used to map
    /// every window on every host again (and sort the whole history).
    private struct Derived {
        var all: [SessionRow]?
        var rows: [SessionRow]?
        var index: [String: SessionRow]?
        var history: [HistoryRow]?
        var inboxMenu: (lists: [String: SpacesListDTO], menu: InboxMenu)?
    }
    @ObservationIgnored private var derived = Derived()
    @ObservationIgnored private var yourTimes = YourTimes()

    private func invalidateDerived(historyChanged: Bool) {
        derived.all = nil
        derived.rows = nil
        derived.index = nil
        if historyChanged { derived.history = nil }
        derived.inboxMenu = nil
        followAnswers()
        if let jobs { decisions.follow(jobs.waiting, over: jobs.over ?? []) }
        refreshSlots()
    }

    /// One session's row and its agent, observed on their own. Read through the store, a
    /// session's screen drew again whenever anything changed on any host (every tick of the
    /// state, while any agent anywhere works); through its slot, only when its own row does.
    @MainActor
    @Observable
    final class Slot {
        fileprivate(set) var row: SessionRow?
        fileprivate(set) var preset: PresetDTO?
        /// What it asks you itself (`JobsStateDTO.asked`), a session of the hub's.
        fileprivate(set) var asked: [JobsStateDTO.Waiting] = []
        /// How those before ended; nil from a host that doesn't say (`askUser` 2).
        fileprivate(set) var over: [JobsStateDTO.Over]?
    }
    @ObservationIgnored private var slots: [String: Slot] = [:]

    func slot(_ key: String) -> Slot {
        if let kept = slots[key] { return kept }
        let slot = Slot()
        slot.row = row(key)
        slot.preset = slot.row.flatMap(preset)
        slot.asked = jobs?.asked(by: key) ?? []
        slot.over = questionsOver(of: key)
        slots[key] = slot
        return slot
    }

    /// Per-host session chip labels (`uid -> "#title"` / `"♛ title"`), review branches, and
    /// link feature flags, updated only when they actually change: `MarkdownView` reads these in
    /// every visible transcript cell, and reading `hub.rows` / `hub.review` / `hub.state` directly
    /// re-rendered every cell on every background session's SSE tick.
    private(set) var sessionLabelsByHost: [String: [String: String]] = [:]
    /// Each session's agent, by host: the logo its chip leads with (`LinkMark`).
    private(set) var sessionAgentsByHost: [String: [String: String]] = [:]
    private(set) var reviewBranches: [ReviewStateDTO.Branch]?
    private(set) var supportsReviewLinks = false
    private(set) var supportsKnownPulls = false
    /// How the pull requests on screen stand (`reviewPullStates`); a host that can't say is never asked.
    let pullStands = PullStands()
    /// The host can alert through a relay; whether it has one it says itself (`RelayStatus.configured`).
    private(set) var supportsPushRelay = false

    func sessionChipLabels(forHost host: String?) -> [String: String] {
        sessionLabelsByHost[host ?? ""] ?? [:]
    }

    func sessionChipAgents(forHost host: String?) -> [String: String] {
        sessionAgentsByHost[host ?? ""] ?? [:]
    }

    private func refreshSlots() {
        for (key, slot) in slots {
            let row = row(key)
            if slot.row != row { slot.row = row }
            let preset = row.flatMap(preset)
            if slot.preset != preset { slot.preset = preset }
            let asked = jobs?.asked(by: key) ?? []
            if slot.asked != asked { slot.asked = asked }
            let over = questionsOver(of: key)
            if slot.over != over { slot.over = over }
        }
        var labels: [String: [String: String]] = [:]
        var agents: [String: [String: String]] = [:]
        for row in rows {
            let hostKey = row.isLocal ? "" : row.host
            if labels[hostKey]?[row.uid] == nil {
                // Its agent's logo leads it, where the "#" was; a Chief's crown.
                let chief = row.dto.supervision?.role == .chief
                labels[hostKey, default: [:]][row.uid] = chief ? "♛ \(row.title)" : row.title
                if !chief, let agent = row.dto.agent { agents[hostKey, default: [:]][row.uid] = agent }
            }
        }
        if labels != sessionLabelsByHost { sessionLabelsByHost = labels }
        if agents != sessionAgentsByHost { sessionAgentsByHost = agents }
        let branches = shownState?.review?.branches
        if branches != reviewBranches { reviewBranches = branches }
        let links = hub.state?.supports("reviewLinks") == true
        if links != supportsReviewLinks { supportsReviewLinks = links }
        let pulls = hub.state?.supports("reviewKnownPulls") == true
        if pulls != supportsKnownPulls { supportsKnownPulls = pulls }
        let stands = hub.state?.supports("reviewPullStates") == true
        if stands != pullStands.serves {
            let review = ReviewAPI(api: api)
            if stands { pullStands.serve { try await review.pullStates(repo: $0, numbers: $1) } } else { pullStands.serve(nil) }
        }
        let relay = hub.state?.supports("pushRelay") == true
        if relay != supportsPushRelay { supportsPushRelay = relay }
    }

    @ObservationIgnored private var stateCache: StateCache?
    @ObservationIgnored private var lastCached = Date.distantPast
    static let cacheInterval: TimeInterval = 10

    @ObservationIgnored private let source: @MainActor (APIClient) -> any StateSource
    @ObservationIgnored private var hubStream: (any StateSource)?
    @ObservationIgnored private var hubTask: Task<Void, Never>?
    @ObservationIgnored private var peerStreams: [String: (stream: any StateSource, task: Task<Void, Never>)] = [:]

    init(api: APIClient, source: @escaping @MainActor (APIClient) -> any StateSource = { StateStream(api: $0) }) {
        self.api = api
        barePulls = BarePulls { try await ReviewAPI(api: api).knownPulls(repo: $0, numbers: $1) }
        self.source = source
        hostUpdate = HostUpdater(api: api)
    }

    /// What the hub's host lacks of what this app gates on (`AppProtocol.requires`), as
    /// "name version": empty when it serves the whole app, or before it has answered.
    var hostBehind: [String] {
        guard let state = hub.state else { return [] }
        return AppProtocol.missing(from: state.features)
    }

    // MARK: Lifecycle

    func start() {
        guard hubStream == nil else { return }
        let stream = source(api)
        hubStream = stream
        hubTask = Task { [weak self] in
            await Self.follow(stream) { update in
                guard let self else { return false }
                self.apply(hub: update)
                return true
            }
        }
    }

    /// Each update of `stream` to `take`, until the task is cancelled or `take` has had enough; the stream ends with it. An update
    /// can have come before the cancel and be waiting for its turn: it's dropped. Taken, it put a machine's sessions back that had
    /// just gone with the machine, and nothing took them away again.
    private static func follow(_ stream: any StateSource, _ take: (StateUpdate) -> Bool) async {
        let updates = await stream.updates()
        // Cancelled before it began: started now, nobody would stop it.
        guard !Task.isCancelled else { return }
        await stream.start()
        for await update in updates {
            guard !Task.isCancelled, take(update) else { break }
        }
        // The stop that came with the cancel may have been there before the start.
        await stream.stop()
    }

    func stop() {
        hubTask?.cancel()
        hubTask = nil
        if let stream = hubStream { Task { await stream.stop() } }
        hubStream = nil
        for (_, peer) in peerStreams {
            peer.task.cancel()
            let stream = peer.stream
            Task { await stream.stop() }
        }
        peerStreams = [:]
        peers = [:]
    }

    /// Foreground, network back, or pull to refresh: every stream reconnects now.
    func resync() {
        if let stream = hubStream { Task { await stream.resync() } }
        for (_, peer) in peerStreams {
            let stream = peer.stream
            Task { await stream.resync() }
        }
    }

    /// Pull to refresh: reconnect, and come back once the host has answered (or a few seconds
    /// on), so the spinner lasts as long as the asking. It snapped back at once, before
    /// anything new had come.
    func resyncAndWait(limit: Duration = .seconds(4)) async {
        let before = lastUpdated
        resync()
        let end = ContinuousClock.now + limit
        while ContinuousClock.now < end, lastUpdated == before, !Task.isCancelled {
            try? await Task.sleep(for: .milliseconds(100))
        }
    }

    /// Back in the foreground: every stream not just opened reconnects.
    func wake() {
        turn += 1
        if let stream = hubStream { Task { [turn] in await stream.wake(turn) } }
        for (_, peer) in peerStreams {
            let stream = peer.stream
            Task { [turn] in await stream.wake(turn) }
        }
    }

    /// To the background, no window left in front.
    func rest() {
        turn += 1
        for stream in [hubStream].compactMap(\.self) + peerStreams.values.map(\.stream) { Task { [turn] in await stream.rest(turn) } }
    }
    /// Goings and comings back, counted.
    @ObservationIgnored private var turn = 0

    /// After our own action: shown as soon as the host says so.
    func refresh(host: String? = nil) {
        if let host, host != hostname, let peer = peerStreams[host] {
            let stream = peer.stream
            Task { await stream.refresh() }
        } else if let stream = hubStream {
            Task { await stream.refresh() }
        }
    }

    /// Whether what a host's rows say is so now: its stream is up, has said it since it was last taken up, and isn't silent.
    /// Else a session last heard of as working may be long done (the app back from the background, a connection lost).
    func isCurrent(host: String?) -> Bool {
        guard let host, host != hostname else { return hub.phase == .live && !doubtful.contains("") && hubStream?.isQuiet == false }
        return peers[host]?.phase == .live && !doubtful.contains(host) && peerStreams[host]?.stream.isQuiet == false
    }
    /// Hosts whose state may be old by now ("" is the hub). Nothing drawn reads it.
    @ObservationIgnored private var doubtful: Set<String> = []
    /// The update without its doubt, which is kept aside: it changes nothing on screen.
    private func heard(_ update: StateUpdate, from host: String) -> StateUpdate {
        if update.isDoubtful { doubtful.insert(host) } else { doubtful.remove(host) }
        return StateUpdate(state: update.state, phase: update.phase)
    }

    private func apply(hub update: StateUpdate) {
        let isAnswer = !update.isDoubtful, update = heard(update, from: "")
        if isAnswer, let state = update.state { lastUpdated = Date(); saveCache(state) }
        // The same state again changes nothing on screen: every view reading a row would
        // have drawn again.
        guard update != hub else { return }
        hub = update
        if update.state != nil, cachedState != nil { cachedState = nil }
        if update.phase == .signedOut {
            onSignedOut?()
            return
        }
        syncPeers()
        if let state = update.state {
            spaces.observe(host: state.hostname, state: state, client: api)
            spaces.keep(hosts: Set(state.hosts.filter(\.online).map(\.name)).union([state.hostname]))
            let seen = (cursor: state.notes?.cursor, usable: update.phase.isUsable)
            if seen.cursor != notesSeen.cursor || (seen.usable && !notesSeen.usable) {
                notesSeen = seen
                if state.supports("notes") { onNotes?() }
            } else {
                notesSeen.usable = seen.usable
            }
        }
        // Forget a hidden key once the host stops listing it, so a resume under the same uid shows.
        if !hidden.isEmpty {
            let live = Set(allRows.map(\.key))
            let kept = hidden.filter { live.contains($0) }
            if kept != hidden { hidden = kept }
        }
    }

    private func syncPeers() {
        guard let state = hub.state else { return }
        let wanted = Set(state.hosts.filter { !$0.isSelf && $0.online }.map(\.name))
        for (name, peer) in peerStreams where !wanted.contains(name) {
            peer.task.cancel()
            let stream = peer.stream
            Task { await stream.stop() }
            peerStreams[name] = nil
            peers[name] = nil
        }
        for name in wanted where peerStreams[name] == nil {
            let stream = source(api.peer(name))
            let task = Task { [weak self] in
                await Self.follow(stream) { update in
                    guard let self else { return false }
                    let update = self.heard(update, from: name)
                    // A peer's sign-in is the hub's own token: only the hub's 401 signs out.
                    if self.peers[name] != update {
                        self.peers[name] = update
                        self.spaces.observe(host: name, state: update.state, client: self.api.peer(name))
                    }
                    return true
                }
            }
            peerStreams[name] = (stream, task)
        }
    }

    // MARK: Sealed session list

    /// The sign-in's cache is ready: paint last time's list now if the host hasn't answered.
    func useCache(_ cache: StateCache) {
        stateCache = cache
        if let live = hub.state {
            saveCache(live, force: true)
        } else {
            cachedState = cache.load()
        }
    }

    /// Seal the newest state, at most every `cacheInterval` unless forced (backgrounding).
    func saveCache(_ state: HubStateDTO? = nil, force: Bool = false, now: Date = Date()) {
        guard let stateCache, let state = state ?? hub.state else { return }
        guard force || now.timeIntervalSince(lastCached) >= Self.cacheInterval else { return }
        lastCached = now
        stateCache.store(state)
    }

    /// What the screens show: the live state, or last time's until it arrives.
    var shownState: HubStateDTO? { hub.state ?? cachedState }
    var showingCached: Bool { hub.state == nil && cachedState != nil }
    /// Nothing known yet: the host hasn't answered and there's no list from last time. A page
    /// says it's still asking, rather than that there are no sessions.
    var awaitingState: Bool { shownState == nil && !hub.phase.isLost }
    /// Nothing known, and the host can't be asked: what's missing is the connection. A page says
    /// that, and never that there are no sessions.
    var unreached: Bool { shownState == nil && hub.phase.isLost }

    // MARK: Reading

    var hostname: String? { shownState?.hostname }
    var phase: ConnectionPhase { hub.phase }
    var hosts: [HostDTO] { shownState?.hosts ?? [] }
    var multiHost: Bool { hosts.count > 1 }
    /// The hub and the machines that joined it, to start sessions on (`multiHostExecution` 3);
    /// nil with only the hub. Peers are `hosts`.
    var machines: Machines? { Machines(shownState) }
    /// Those Usage and Worktrees can be about.
    var pageMachines: Machines? { Machines.pages(shownState) }
    /// What works for a session by the machine it's on. By last time's state until the host
    /// answers: a window coming back keeps its panel.
    func reach(_ machine: SessionHostDTO?, host: String?) -> MachineReach {
        guard let machine else { return .here }
        return MachineReach(machine, on: state(host: host) ?? (host == nil || host == hostname ? shownState : nil))
    }
    /// For a session by its uid (or history ref) there: `host` nil is this one, else a peer.
    func reach(session ref: String, host: String?) -> MachineReach {
        let key = host.map { "\($0)/\(ref)" } ?? ref
        return reach(row(key).map(\.dto.host) ?? history.first { $0.id == key }?.dto.host, host: host)
    }
    func reach(_ row: SessionRow) -> MachineReach { reach(row.dto.host, host: row.isLocal ? nil : row.host) }
    func reach(_ item: HistoryRow) -> MachineReach { reach(item.dto.host, host: item.isLocal ? nil : item.host) }
    /// What the Inbox's menu offers (docs/spec/17-spaces.md SPC-6): a `spaces` 3 host's Spaces
    /// and "Not in a Space"; an older host's Spaces and projects worked in, and its plain ones.
    var inboxMenu: InboxMenu {
        let lists = spaces.lists
        // Register observation on live state even on a cache hit.
        let rows = rows, history = history
        if let kept = derived.inboxMenu, kept.lists == lists { return kept.menu }
        let menu = InboxProject.menu(rows, history, lists: lists, placing: placingHosts)
        derived.inboxMenu = (lists, menu)
        return menu
    }
    var inboxChoices: [InboxProject] { inboxMenu.choices }

    /// A host's state says it works out the Space each session is in (`spaces` 3).
    nonisolated static func placesSpaces(_ state: HubStateDTO?) -> Bool { state?.supports("spaces", version: 3) == true }

    /// A host's state says it sends when you last wrote to each session (`replyUserAt`).
    nonisolated static func sendsUserAt(_ state: HubStateDTO?) -> Bool { state?.supports("replyUserAt") == true }

    /// Whether `host` (nil or the hub's own name: the hub) works out each session's Space.
    func placesSpaces(host: String?) -> Bool { Self.placesSpaces(state(host: host)) }

    /// The notes the Inbox shows narrowed to `project`: filed in it, or in one of its projects.
    func notes(_ notes: [NotesModel.Summary], in project: InboxProject) -> [NotesModel.Summary] {
        let host: String? = project.host == hostname ? nil : project.host
        let attached = spaces.space(project)?.projects ?? []
        let home = state(host: host)?.home
        return notes.filter { project.holds($0, projects: attached, home: home) }
    }

    /// The projects a Space on `host` (its name) can be made of (`SpacePlacement.knownProjects`).
    func knownProjects(host: String) -> [String] {
        let list = spaces.list(host: host)
        return SpacePlacement.knownProjects(
            rows: rows, history: history, spaces: list?.spaces ?? [], host: host, spacesRoot: list?.root,
            home: state(host: host == hostname ? nil : host)?.home)
    }

    /// The hosts, by name, that work out each session's Space (`spaces` 3).
    var placingHosts: Set<String> {
        var out = Set<String>()
        if let local = shownState, Self.placesSpaces(local) { out.insert(local.hostname) }
        for host in hosts where !host.isSelf && Self.placesSpaces(peers[host.name]?.state) { out.insert(host.name) }
        return out
    }
    var focus: FocusDTO? { hub.state?.focus }
    var reviewAlerts: [ReviewStateDTO.Alert] { shownState?.review?.alerts ?? [] }
    /// Scheduled work on this host (`features.jobs`): nil from a host without it.
    var jobs: JobsStateDTO? { shownState?.supports("jobs") == true ? shownState?.jobs ?? JobsStateDTO() : nil }
    /// Runs waiting for your decision: the Inbox's decision cards. One that's over stays among them while it
    /// has an answer of yours that didn't count.
    var jobDecisions: [JobsStateDTO.Waiting] {
        guard let waiting = jobs?.waiting else { return [] }
        return decisions.cards(waiting)
    }
    /// Those that can still be answered.
    var openDecisions: [JobsStateDTO.Waiting] {
        let late = decisions.late
        return jobDecisions.filter { late[$0.runId] == nil }
    }

    private func questionsOver(of uid: String) -> [JobsStateDTO.Over]? {
        guard shownState?.supports("askUser", version: 2) == true else { return nil }
        return jobs?.over.filter { $0.uid == uid }
    }

    /// Everything the Inbox lists under Needs you, on every host: what its tab, the sidebar and
    /// that heading count, so they always agree.
    var needsYou: Int { rows.filter { $0.dto.status == .waiting }.count + reviewAlerts.count + openDecisions.count + interruptedIncidents.count }
    /// All of that, with the Space each belongs to: what a Space's Inbox shows, and its count.
    var needs: SpaceNeeds {
        SpaceNeeds(asks: rows.filter { $0.dto.status == .waiting }, decisions: jobDecisions, over: Set(decisions.late.keys), interrupted: interruptedIncidents, reviews: reviewAlerts, notices: notices,
                   sessions: allRows, history: history, host: hostname ?? "", placing: placesSpaces(host: nil),
                   branches: review?.branches ?? [], repos: reviewAlerts.contains { $0.project == nil && $0.space == nil } ? repoPlaces : [:])
    }
    /// The Space sessions of each reviewed repository are in, once the host has said where its checkouts are.
    private var repoPlaces: [String: InboxProject] {
        _ = reviewableRepos()
        guard let hostname else { return [:] }
        let placing = placesSpaces(host: nil), list = spaces.list(host: hostname)?.spaces, home = state(host: nil)?.home
        var places: [String: InboxProject] = [:]
        for repo in reviewRepoList {
            guard let place = SpaceNeeds.place(project: repo.root, host: hostname, placing: placing, spaces: list, home: home) else { continue }
            // Of two checkouts, the one in a Space.
            if places[repo.repo.lowercased()].map(\.isOutside) ?? true { places[repo.repo.lowercased()] = place }
        }
        return places
    }
    /// How many need you in one of the session list's blocks: a Space's, or with several hosts a host's (the
    /// hub's has what's the hub's own).
    func needsYou(in section: SessionOrdering.Section, _ needs: SpaceNeeds) -> Int {
        guard let lead = section.rows.first else { return 0 }
        guard multiHost else { return SpaceNeeds.place(lead).flatMap { needs.counts[$0] } ?? 0 }
        return needs.asks.filter { $0.host == lead.host }.count + (lead.isLocal ? needs.placed : 0)
    }
    /// What agents want you to know (`features.notices`): nil from a host without it, or with none.
    var notices: NoticesStateDTO? {
        guard shownState?.supports("notices") == true, let notices = shownState?.notices, !notices.open.isEmpty else { return nil }
        return notices
    }

    /// Sessions cut off together on this host (`interruptions`), each incident with its sessions
    /// from History, the ones that were working first: the Inbox's interrupted cards. Empty from a
    /// host without the feature.
    var interruptedIncidents: [InterruptedIncident] {
        guard let state = shownState, state.supports("interruptions"), let incidents = state.interruptions?.incidents, !incidents.isEmpty else { return [] }
        let cutOff = history.filter { $0.isLocal && $0.dto.interrupted != nil }
        return incidents.map { incident in
            let sessions = cutOff.filter { $0.dto.interrupted?.incident == incident.id }
                .sorted { ($0.dto.interrupted?.midTurn ?? false) && !($1.dto.interrupted?.midTurn ?? false) }
            return InterruptedIncident(incident: incident, sessions: sessions)
        }
    }
    var review: ReviewStateDTO? { shownState?.review }

    /// The session a search result is about: its row while it runs, else its record's key. On a
    /// machine of this House the result's `host` is that machine; the session is the hub's all
    /// the same, by its uid.
    func session(of hit: SearchHit) -> (live: SessionRow?, ended: String?) {
        let local = hit.hostId != nil || hit.host == hostname
        let live = rows.first { row in
            (local ? row.isLocal : row.host == hit.host) && (hit.uid.map { row.uid == $0 } ?? (hit.harnessId != nil && row.dto.harnessId == hit.harnessId))
        }
        let ref = hit.ref ?? (hit.hostId == nil ? nil : hit.uid)
        return (live, ref.map { local ? $0 : "\(hit.host)/\($0)" })
    }

    struct SessionReviewMatch: Equatable, Sendable {
        let stackId: String
        let stackTitle: String
        let pr: Int?
        let role: String
        let relation: String
        let status: String?
        let openFindings: Int
        let readyToMerge: Bool
        let needsYou: Int
        let fixingCount: Int
        let merging: Bool

        var label: String {
            let tag = role.isEmpty ? (pr.map { "#\($0)" } ?? "Review") : role
            if relation == "fixing" {
                if merging { return "Merging · \(tag)" }
                return fixingCount > 0 ? "Fixing \(fixingCount) · \(tag)" : "Fixing · \(tag)"
            }
            if readyToMerge { return "Ready · \(tag)" }
            if status == "rereview" { return "Re-review · \(tag)" }
            if openFindings > 0 { return "\(openFindings) comment\(openFindings == 1 ? "" : "s") · \(tag)" }
            return "Review · \(tag)"
        }
    }

    /// The repositories the hub reviews (lowercased "owner/name"): a link to a pull request in one
    /// is a chip that opens its review (`reviewLinks`). Asked for as a view draws and kept a few
    /// minutes; empty until the host answers, and on a host that can't.
    private(set) var reviewRepos: Set<String> = []
    /// The same, with their checkouts: which one a session's "#286" names (`homeRepo`).
    private(set) var reviewRepoList: [ReviewRepo] = []
    @ObservationIgnored private var reviewReposAsked: Date?

    func reviewableRepos(now: Date = Date()) -> Set<String> {
        guard supportsReviewLinks else { return [] }
        if reviewReposAsked.map({ now.timeIntervalSince($0) > 300 }) ?? true {
            reviewReposAsked = now
            Task { [api, weak self] in
                guard let repos = try? await ReviewAPI(api: api).repos() else { return }
                let names = Set(repos.map { $0.repo.lowercased() })
                if let self, names != self.reviewRepos { self.reviewRepos = names }
                if let self, repos != self.reviewRepoList { self.reviewRepoList = repos }
            }
        }
        return reviewRepos
    }

    private let barePulls: BarePulls

    /// The "#<n>" of `numbers` the host knows are pull requests in `repo`, asking about the rest
    /// (drawn again once it answers); nil on a host that can't say, where every "#<n>" is a chip.
    func knownPulls(repo: String, numbers: Set<Int>) -> Set<Int>? {
        supportsKnownPulls ? barePulls.known(numbers, in: repo) : nil
    }

    /// A session's own repository (`PullLinks.homeRepo`), where "#286" names a pull request.
    func homeRepo(project: String?) -> String? {
        let repos = reviewRepoList.map { (repo: $0.repo, root: $0.root) }
        _ = reviewableRepos()
        return PullLinks.homeRepo(repos, project: project)
    }

    /// Finds the linked review for a session on the hub (fixing, exact repo+branch, owner, or origin).
    func reviewLink(for uid: String, branch: String?, project: String?) -> SessionReviewMatch? {
        guard let review else { return nil }
        if let f = review.fixing.first(where: { $0.uid == uid }) {
            let link = review.sessionLinks.first(where: { $0.uid == uid && $0.stackId == f.stackId })
            return SessionReviewMatch(
                stackId: f.stackId,
                stackTitle: link?.stackTitle ?? "Review",
                pr: f.pr,
                role: f.role,
                relation: "fixing",
                status: link?.status ?? "fixing",
                openFindings: link?.openFindings ?? f.count,
                readyToMerge: false,
                needsYou: link?.needsYou ?? 0,
                fixingCount: f.count,
                merging: f.merge == true
            )
        }
        if let link = review.sessionLinks.first(where: { $0.uid == uid }) {
            return SessionReviewMatch(
                stackId: link.stackId,
                stackTitle: link.stackTitle,
                pr: link.pr,
                role: link.role,
                relation: link.relation,
                status: link.status,
                openFindings: link.openFindings,
                readyToMerge: link.readyToMerge,
                needsYou: link.needsYou,
                fixingCount: 0,
                merging: false
            )
        }
        if let branch, !branch.isEmpty,
           let b = review.branches.first(where: { $0.branch == branch && (project == nil || $0.repo.hasSuffix("/\(project!)") || $0.repo == project) }) {
            return SessionReviewMatch(
                stackId: b.stackId,
                stackTitle: b.stackTitle,
                pr: b.pr,
                role: b.role,
                relation: "branch",
                status: nil,
                openFindings: 0,
                readyToMerge: false,
                needsYou: 0,
                fixingCount: 0,
                merging: false
            )
        }
        return nil
    }

    /// Every live session across hosts, before optimistic hides (last time's on the hub
    /// itself until it answers).
    private var allRows: [SessionRow] {
        // Read even when the answer is kept: whoever asks is told when these change.
        let local = shownState, peers = peers
        if let kept = derived.all { return kept }
        guard let local else { return [] }
        let localPlaces = Self.placesSpaces(local), localSends = Self.sendsUserAt(local)
        var rows = local.windows.map { SessionRow(key: $0.uid, host: local.hostname, isLocal: true, dto: $0, hostPlacesSpaces: localPlaces, hostSendsUserAt: localSends) }
        for host in local.hosts where !host.isSelf {
            guard let state = peers[host.name]?.state else { continue }
            let places = Self.placesSpaces(state), sends = Self.sendsUserAt(state)
            rows += state.windows.map { SessionRow(key: "\(host.name)/\($0.uid)", host: host.name, isLocal: false, dto: $0, hostPlacesSpaces: places, hostSendsUserAt: sends) }
        }
        rows = yourTimes.keep(rows)
        derived.all = rows
        return rows
    }

    var rows: [SessionRow] {
        let all = allRows, hidden = hidden, answers = answers
        if let kept = derived.rows { return kept }
        var rows = hidden.isEmpty ? all : all.filter { !hidden.contains($0.key) }
        if !answers.isEmpty {
            rows = rows.map { row in
                guard let given = answers[row.key], given.stage == .taken, let answered = given.request, row.request?.matches(answered) == true else { return row }
                return row.settled
            }
        }
        derived.rows = rows
        return rows
    }

    var history: [HistoryRow] {
        let local = shownState, peers = peers
        if let kept = derived.history { return kept }
        guard let local else { return [] }
        let localPlaces = Self.placesSpaces(local)
        var rows = local.history.map { HistoryRow(host: local.hostname, isLocal: true, dto: $0, hostPlacesSpaces: localPlaces) }
        for host in local.hosts where !host.isSelf {
            guard let state = peers[host.name]?.state else { continue }
            let places = Self.placesSpaces(state)
            rows += state.history.map { HistoryRow(host: host.name, isLocal: false, dto: $0, hostPlacesSpaces: places) }
        }
        rows.sort { a, b in a.dto.pinned != b.dto.pinned ? a.dto.pinned : a.dto.at > b.dto.at }
        derived.history = rows
        return rows
    }

    func row(_ key: String) -> SessionRow? {
        let rows = rows
        if let index = derived.index { return index[key] }
        // The first of a key, as a search down the list found it.
        let index = Dictionary(rows.map { ($0.key, $0) }, uniquingKeysWith: { first, _ in first })
        derived.index = index
        return index[key]
    }

    /// The key of a session named only by its uid (or, ended, its history ref), wherever it runs. `near`: the
    /// host of whoever names it, whose own sessions come first and where one not heard of yet is.
    func sessionKey(uid: String, near host: String? = nil) -> String {
        let there = host.flatMap { $0.isEmpty || $0 == hostname ? nil : "\($0)/\(uid)" } ?? uid
        if row(there) != nil { return there }
        return rows.first { $0.uid == uid }?.key ?? history.first { $0.id == there }?.id ?? history.first { $0.dto.ref == uid }?.id ?? there
    }

    /// The API for a host: the hub's for itself, `/h/<peer>` for a peer.
    func client(host: String?) -> APIClient {
        guard let host, host != hostname else { return api }
        return api.peer(host)
    }

    func client(forKey key: String) -> APIClient {
        client(host: SessionKey(key)?.host)
    }

    func presets(host: String?) -> [PresetDTO] {
        guard let host, host != hostname else { return shownState?.presets ?? [] }
        return peers[host]?.state?.presets ?? []
    }

    /// The agents where `session` is: the ones its machine can run, when it's on a joined one.
    func presets(for session: SessionModel) -> [PresetDTO] {
        MachineChoice.presets(presets(host: session.host), on: machine(of: session))
    }
    /// The joined machine `session` is on, as its host lists it.
    func machine(of session: SessionModel) -> ExecutionHostDTO? {
        Machines(session.host == nil ? shownState : state(host: session.host))?.joinedMachine(session.reach.machine?.id)
    }

    func preset(for row: SessionRow) -> PresetDTO? {
        guard let agent = row.dto.agent else { return nil }
        return presets(host: row.isLocal ? nil : row.host).first { $0.id == agent }
    }

    /// What each machine of the House announces, by id. The state leaves it out for those that joined.
    private var announced: [String: [String: Int]] = [:]

    /// Asks what the joined machines announce; nothing to ask with none.
    func readMachines() async {
        guard Machines(shownState) != nil, let house = try? await api.machines() else { return }
        announced = Dictionary(house.hosts.map { ($0.id, $0.features ?? [:]) }, uniquingKeysWith: { $1 })
    }

    /// The ah a session starts on says yes to a folder-trust question only in a project you've trusted
    /// there before, and leaves a new one's to you (`trustOnce`). Each machine answers its own agents'
    /// question; one before this says yes in any folder. `machine`: a joined one's id.
    func trustsOnce(host: String?, machine: String?) -> Bool {
        guard let machine else { return state(host: host)?.supports("trustOnce") == true }
        return (announced[machine]?["trustOnce"] ?? 0) >= 1
    }

    /// The ah a session starts on keeps a setup for each project's new checkouts (`checkoutSetup`). `machine`: a joined one's id.
    /// By what was kept of this host until its state is here: asked nothing till then, its project's setup went unsaid.
    func setsUp(host: String?, machine: String?) -> Bool {
        guard let machine else { return (state(host: host) ?? (host == nil ? shownState : nil))?.supports("checkoutSetup", version: 2) == true }
        return (announced[machine]?["checkoutSetup"] ?? 0) >= 2
    }

    /// A start asked again by its name is answered with the one there is, never started twice: one on a joined
    /// machine, and any by a host with `checkoutSetup` (before it, one of its own wasn't known to).
    nonisolated static func joins(_ request: NewSessionRequest, _ state: HubStateDTO?) -> Bool {
        request.requestId != nil && (request.placement != nil || state?.supports("checkoutSetup") == true)
    }
    func joins(_ request: NewSessionRequest, host: String?) -> Bool {
        Self.joins(request, state(host: host))
    }

    /// The request a message to `key` names as the one it answers: none to a host known not to read it, which takes the
    /// message as it always has.
    func named(_ prompt: String?, for key: String) -> String? {
        guard let state = state(host: SessionKey(key)?.host) else { return prompt }
        return state.supports("answerOnce", version: 2) ? prompt : nil
    }

    func state(host: String?) -> HubStateDTO? {
        guard let host, host != hostname else { return hub.state }
        return peers[host]?.state
    }

    /// Its own host lists what runs there, and not this one. No row alone doesn't say so: a machine that's away, or back and not
    /// heard from yet, takes its rows with it, and last time's list never decides what still exists.
    func hasEnded(_ key: String) -> Bool {
        guard let key = SessionKey(key), let state = state(host: key.host) else { return false }
        return !state.windows.contains { $0.uid == key.uid }
    }

    /// Whether a restored key still means something, for restoration (`RestorationReconciler`).
    func presence(of key: String) -> RestorationReconciler.Presence {
        if row(key) != nil { return .live }
        guard let parsed = SessionKey(key) else {
            // A history ref ("harness:id") is fine as long as the record is listed.
            if let item = history.first(where: { $0.dto.ref == key }) { return .ended(ref: item.id, title: item.dto.title) }
            return .gone
        }
        if let item = history.first(where: { $0.dto.ref == parsed.uid && ($0.isLocal ? parsed.host == nil : $0.host == parsed.host) }) {
            return .ended(ref: item.id, title: item.dto.title)
        }
        // On a host that's up and hasn't said what it runs yet (its stream starts with the
        // hub's state, so on every launch a window restores first): kept, not taken for gone.
        // Read as gone, every pane on another host became a chooser, with a notice, each launch.
        if let host = parsed.host, hosts.contains(where: { $0.name == host && $0.online && !$0.isSelf }), peers[host]?.state == nil {
            return .live
        }
        return .gone
    }

    /// Narrowed to one project, the sections and their summary are that project's; the badge
    /// stays everyone's (it asks `inbox(narrow:)`).
    /// `boxed`: every Chief there has its card, with every Space shown too.
    func inbox(narrow: Bool, project: InboxProject? = nil, order: DevicePreferences.SessionOrder = .yours, older: OlderFold = OlderFold(), boxed: Bool = false) -> InboxSections {
        InboxSections(rows: project.map { p in rows.filter { p.holds($0) } } ?? rows, among: rows, leading: boxed ? led(in: project) : project.flatMap { $0.isOutside ? nil : chiefs(of: $0) }, order: order, older: older, reviews: project == nil ? reviewAlerts : needs.narrowed(to: project).reviews, hostsOnline: hosts.filter(\.online).count, hostsTotal: hosts.count, narrow: narrow)
    }

    /// What the Inbox beside an open session has (`project`: the chosen Space, or all): what the others need, and the
    /// notices. What that session asks stands in its own conversation.
    func needs(beside open: String, in project: InboxProject?) -> SpaceNeeds {
        var waits = needs.narrowed(to: project)
        let asks = waits.asks.filter { $0.key != open }
        // In the Inbox's own order (`InboxSections`).
        waits.asks = asks.filter(\.dto.pinned) + asks.filter { !$0.dto.pinned }
        return waits
    }

    /// The Chiefs there, each with its workers, as a Space's page has them. Not the open one.
    func chiefs(beside open: String, in project: InboxProject?, order: DevicePreferences.SessionOrder = .yours) -> InboxSections {
        InboxSections(rows: [], among: rows, leading: led(in: project).filter { $0.key != open }, order: order, reviews: [], hostsOnline: 0, hostsTotal: 0, narrow: false)
    }

    private func led(in project: InboxProject?) -> [SessionRow] {
        if let project, !project.isOutside { chiefs(of: project) } else { rows.filter { $0.isChief && project?.holds($0) ?? true } }
    }

    /// The Chiefs of Staff whose charge this Space is.
    func chiefs(of project: InboxProject) -> [SessionRow] {
        guard rows.contains(where: \.isChief) else { return [] }
        let home = state(host: project.host == hostname ? nil : project.host)?.home
        let path = SpacePortalLogic.resolveSpacePath(project: project, space: spaces.space(project), rows: rows, history: history, home: home)
        return SpacePortalLogic.chiefsInSpace(rows, spaceName: project.name, spacePath: path, host: project.host, home: home)
    }

    /// You started this session here: it's yours before you've written a word in it (`YourTimes`).
    func startedHere(_ key: String, at now: Double = Date().timeIntervalSince1970) {
        yourTimes.start(key, at: now)
        (derived.all, derived.rows, derived.index) = (nil, nil, nil)
    }

    func hide(_ key: String, _ on: Bool) {
        if on { hidden.insert(key) } else { hidden.remove(key) }
    }
}

extension HubStore {
    /// What content search narrows to: an older host's project by its path. A `spaces` 3 Space
    /// spans projects, and "Not in a Space" is none, so their search asks everywhere (the lists
    /// of sessions and History beside it are narrowed all the same).
    func searchTerm(_ project: InboxProject?) -> String? {
        guard let project, !project.isOutside, !placesSpaces(host: project.host == hostname ? nil : project.host) else { return nil }
        return project.searchTerm(rows)
    }
}

// MARK: Answering

extension HubStore {
    /// Sends an answer to the request `prompt` of a session: the one way they all go, from a card,
    /// a key, a notification or a Live Activity. While one is on its way no second goes out, and
    /// once the host took it the request is over here. `last`: false when the request goes on after
    /// it (a dialog's next question).
    func answer(_ key: String, _ choice: String, prompt: String?, last: Bool = true, send: () async throws -> Void) async -> AnswerOutcome {
        let row = row(key)
        let request = prompt.map { id in row?.request.flatMap { $0.id == id ? $0 : nil } ?? AskedRequest(id: id) }
        let before = answers[key].flatMap { given in Self.same(given.request, request) ? given : nil }
        if let before, before.stage != .doubted { return .alreadyHere }
        // The host can be ahead of the card that was pressed: then it's known by the name it was answered by.
        let shown = row?.sessionAsk.flatMap { prompt == nil || row?.dto.askId == prompt ? $0 : nil }
        yours.answered(shown ?? SessionAsk(session: key, name: prompt ?? ""))
        answerStamp += 1
        let stamp = answerStamp
        answers[key] = AnswerHere(stamp: stamp, request: request, choice: choice)
        do {
            try await send()
            if last { settle(key, stamp) } else { drop(key, stamp) }
            refresh(host: row?.isLocal == false ? row?.host : nil)
            return .taken
        } catch {
            switch APIError.wrap(error) {
            case .promptChanged:
                // Nothing was typed. The host is ahead of this device, however live its stream
                // looks: ask again, and the request that's there now shows in the old one's place.
                drop(key, stamp)
                resync()
                return .changed
            case .notWaiting:
                settle(key, stamp)
                resync()
                return before == nil ? .over : .alreadyHere
            case let refused:
                drop(key, stamp, leaving: before)
                return .refused(refused)
            }
        }
    }

    /// What a session asks right now, for an Approve pressed where the app isn't open: the row it has,
    /// if that shows this very request, else asked of its host. Nil: the host has no such session.
    func asked(_ key: String, prompt: String?) async throws -> SessionDTO? {
        if let prompt, let dto = row(key)?.dto, dto.askId == prompt { return dto }
        let uid = SessionKey(key)?.uid ?? key
        return try await client(forKey: key).state().windows.first { $0.uid == uid }
    }

    /// The answer on its way to the request `row` shows.
    func answering(_ row: SessionRow) -> String? {
        guard let given = answers[row.key], given.stage == .sending, Self.same(given.request, row.request) else { return nil }
        return given.choice
    }

    /// Whether this session's request was just answered here, so a key pressed again has nothing to say.
    func answeredHere(_ key: String) -> Bool {
        answers[key].map { $0.stage != .doubted } ?? false
    }

    private static func same(_ a: AskedRequest?, _ b: AskedRequest?) -> Bool {
        guard let a, let b else { return a == nil && b == nil }
        return a.matches(b)
    }

    private func drop(_ key: String, _ stamp: Int, leaving before: AnswerHere? = nil) {
        if answers[key]?.stamp == stamp { answers[key] = before }
    }

    private func settle(_ key: String, _ stamp: Int) {
        guard let given = answers[key], given.stamp == stamp else { return }
        // Asked anew, in the same words or not, while the answer to the last one was on its way back;
        // or a host that doesn't say which request it is.
        guard !given.movedOn, given.request != nil else { answers[key] = nil; return }
        answers[key]?.stage = .taken
        Task { [weak self, patience = answerPatience] in
            try? await Task.sleep(for: patience)
            guard let self, self.answers[key]?.stamp == stamp else { return }
            self.answers[key]?.stage = .doubted
        }
    }

    /// The hosts' lists changed: an answer is done with once its session shows anything but the
    /// request it was for.
    private func followAnswers() {
        guard !answers.isEmpty else { return }
        let shown = Dictionary(allRows.map { ($0.key, $0.request) }, uniquingKeysWith: { first, _ in first })
        var next = answers
        for (key, given) in answers {
            guard let answered = given.request, let request = shown[key], request?.matches(answered) != true else { continue }
            if given.stage == .sending { next[key]?.movedOn = true } else { next[key] = nil }
        }
        if next != answers { answers = next }
    }
}
