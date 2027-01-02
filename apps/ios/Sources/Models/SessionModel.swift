import Foundation
import Observation

/// One open session in one window: its live row (or ended record), the GUI transcript, the
/// composer and queue, model/effort/mode, and every action on it. Server truth comes from the
/// hub store and the feed stream; this only holds what's transient to the view.
@MainActor
@Observable
final class SessionModel: Identifiable {
    /// "uid" / "host/uid" for a live session, or a history id for an ended one.
    nonisolated let key: String
    nonisolated var id: String { key }
    let api: APIClient
    let hub: HubStore
    /// This session's row, observed on its own (see `HubStore.Slot`).
    private let slot: HubStore.Slot
    let outbox: Outbox
    let composer: ComposerModel
    /// Dictation into the box: the host's speech subscription, else this device (`DictationModel`).
    let dictation: DictationModel
    let queue: QueueModel
    /// Its attachments' copies on this device: their thumbnails, and Quick Look (`HostFileStore`).
    let files: HostFileStore

    private(set) var feed = FeedState.initial
    private(set) var prompts: [FeedPrompt] = []
    private(set) var notices: [Notice] = []
    /// The view this device chose for it.
    private(set) var chosenSurface: SceneSnapshot.Surface
    /// The view it shows: the chosen one, except that a session without a transcript (a shell,
    /// an agent ah has no reader for, or one whose reader isn't attached yet) shows its terminal.
    var surface: SceneSnapshot.Surface {
        get { chosenSurface == .gui && hasGUI ? .gui : .terminal }
        set { chosenSurface = newValue }
    }
    var panel: SceneSnapshot.Panel? {
        // One the host can't show for a session on another machine (a restored window, a link).
        didSet { if let panel, !panel.works(reach) { self.panel = nil } }
    }
    /// A message a link asked for (its transcript seq): the transcript brings it into sight once
    /// it has loaded, then clears it.
    var pendingMessage: Int?
    /// Find in this conversation, while its bar is open (⌘F on the Mac).
    var find: ConversationFind?
    /// A message to restore the files to before: Snapshots finds its turn and asks.
    var restoreRequest: String?
    /// A rename in progress (⌃⌥N): Return saves, Escape cancels.
    var renaming: String?
    /// How its setup went, asked for: under its header until it's hidden (`SetupBanner`).
    var showsSetup = false
    /// Its project's setup page has just gone from over it: a tap now was for that page's Save, not for Send or Stop under it.
    private(set) var settles = false
    @ObservationIgnored private var settled: Task<Void, Never>?
    func setupPageWent() {
        settles = true
        settled?.cancel()
        settled = Task { [weak self] in
            try? await Task.sleep(for: .seconds(SetupWords.rest))
            if !Task.isCancelled { self?.settles = false }
        }
    }
    private(set) var busy: Set<String> = []
    /// The agent as the screen shows it (`AgentHold`), kept from this session's row.
    private(set) var hold = AgentHold()
    /// Whether a model switched through ah is newer than what the agent last reported.
    private(set) var modelReport = ModelReport()
    @ObservationIgnored private var holdCheck: Task<Void, Never>?

    @ObservationIgnored private var feedStream: FeedStream?
    @ObservationIgnored private var feedTask: Task<Void, Never>?
    @ObservationIgnored private var blocksCache: (count: Int, epoch: Int, last: Int, blocks: [FeedBlock])?
    @ObservationIgnored private var focusedCache: (count: Int, epoch: Int, last: Int, awaiting: String?, live: Bool, blocks: [FeedBlock])?
    @ObservationIgnored private var endsCache: (count: Int, epoch: Int, last: Int, working: Bool, ends: [String: TurnEnd])?
    @ObservationIgnored private var daysCache: (count: Int, epoch: Int, first: String?, last: String?, breaks: [String: Double])?

    struct Notice: Equatable, Identifiable, Sendable {
        enum Tone: Sendable { case info, error }
        let id: Int
        let text: String
        let tone: Tone
        /// Said again while it was up: its time starts over.
        var again = 0
    }
    @ObservationIgnored private var noticeID = 0

    /// The session's tmux uid / history ref on its own host (what the API takes).
    let ref: String
    /// A subagent's place, when this is one (`SubagentKey`): another agent runs it, and it reads
    /// only what that host says of it.
    let child: SubagentKey?
    /// Its host: nil for the hub.
    let host: String?
    /// Whether its host streams pictures, video and sound for a player (`features.media`).
    var hostStreamsMedia: Bool { hub.state(host: host)?.supports("media") ?? false }
    /// The agents its agent spawned (`features.subagents`), asked for when someone looks.
    let subagents: SubagentsModel
    /// What it committed, on the stack it's building (its review's layers), asked for when it
    /// opens and after each turn.
    let commits: SessionCommitsModel

    /// `composer`: the box this session had when it was last left with something in it
    /// (`SceneModel.keptComposers`), its words, files and uploads still under way as they were.
    init(key: String, hub: HubStore, outbox: Outbox, surface: SceneSnapshot.Surface, composer kept: ComposerModel? = nil) {
        self.key = key
        self.hub = hub
        self.outbox = outbox
        let parsed = SessionKey(key)
        let child = SubagentKey(key)
        self.child = child
        host = child?.host ?? parsed?.host
        api = child.map { hub.client(host: $0.host) } ?? hub.client(forKey: key)
        slot = hub.slot(key)
        ref = child?.ref ?? parsed?.uid ?? key.split(separator: "/").last.map(String.init) ?? key
        subagents = SubagentsModel(ref: ref, host: host, api: api)
        commits = SessionCommitsModel(ref: ref, api: api)
        let row = hub.row(key)
        let isShell = row.map { $0.dto.agent == nil } ?? false
        composer = kept ?? ComposerModel(api: api, outbox: outbox, key: key, uid: ref, isShell: isShell)
        if child == nil { hub.opened(composer, of: key) }
        let stateHost = parsed?.host
        dictation = DictationModel(api: api, thisDevice: DictationModel.thisDeviceName, hostDoesVoice: { [weak hub] in hub?.state(host: stateHost)?.supports("voice") ?? false }, makeCapture: { DictationModel.makeCapture() })
        queue = QueueModel(
            api: api, outbox: outbox, uid: ref, key: key,
            hostShowsUnsent: { [weak hub] in hub?.state(host: stateHost)?.supports("unsent") ?? false },
            hostResumesInPlace: { [weak hub] in hub?.state(host: stateHost)?.supports("resumeInPlace") ?? false }
        )
        let reach = Reach()
        files = HostFileStore(api: api, streamsMedia: { [weak hub, apiHost = child?.host ?? parsed?.host] in hub?.state(host: apiHost)?.supports("media") ?? false }, reach: { reach.now() })
        mentionFiles = MentionFiles(reach: { reach.now() }) { [api] dir in try await api.on(dir.machine).list(path: dir.path, hidden: true).entries }
        // Agents open in the GUI unless this device chose the terminal. Not pinned to the
        // terminal when the host hasn't attached a transcript reader yet: a session opened
        // right after it started would have stayed there.
        chosenSurface = surface
        composer.mentionLookup = mentionLookup
        composer.houseMachines = { [weak hub] in
            guard let hub, let machines = Machines(stateHost == nil ? hub.shownState : hub.state(host: stateHost)), machines.files else { return [] }
            return [nil] + machines.joined.map(\.id)
        }
        composer.drafts.sendsParts = { [weak hub] in hub?.state(host: stateHost)?.supports("draftParts") ?? false }
        composer.drafts.listed = { [weak hub] in hub?.row(key)?.dto.draft?.at }
        composer.conversation = { [weak self] in
            guard let self else { return (nil, []) }
            return (feed.status == .live ? feed.entries.last?.seq ?? -1 : nil, (queue.listed + queue.unsent).map(\.text))
        }
        composer.asking = { [weak hub, asks] in "\(asks.count) \(hub?.row(key)?.dto.askId ?? hub?.row(key)?.dto.ask?.text ?? "")" }
        composer.choosing = { [weak self] text in self.map { $0.waiting && $0.row?.dto.ask?.picks(text) == true } ?? false }
        composer.request = { [weak hub] in hub?.row(key).flatMap { $0.dto.status == .waiting ? $0.dto.askId : nil } }
        composer.knowsWhetherItWorks = { [weak hub] in hub?.isCurrent(host: stateHost) ?? false }
        composer.naming = { [weak hub] in hub?.named($0, for: key) }
        composer.mayChoose = { [weak self] text in self?.takesNumber(text) ?? true }
        composer.sessionsProvider = { [weak self] in
            self?.sameHostSessions ?? []
        }
        composer.reviewsProvider = { [weak hub = self.hub] query in
            guard let hub, let review = hub.review else { return [] }
            return ReviewLinks.completions(review.branches, query: query, origin: hub.api.origin.absoluteString)
        }
        composer.currentSpace = { [weak self] in
            self?.row?.spaceName
        }
        reach.now = { [weak self] in self?.reach ?? .here }
        watchRow()
        watchReach()
        watchQuestions()
    }

    // MARK: What it asks you itself

    /// Its questions to you (`ask_user`), the oldest first. Not its terminal's request (`ask`), which stops it:
    /// these don't, and nothing written in its box answers one.
    var questions: [JobsStateDTO.Waiting] {
        let decided = hub.decisions.decided
        return allAsked.filter { decided[$0.runId] == nil }
    }
    /// The cards at its conversation's foot: those, and one that's over but has words of yours that weren't sent.
    var questionCards: [JobsStateDTO.Waiting] {
        let decided = hub.decisions.decided, late = hub.decisions.late
        return allAsked.filter { decided[$0.runId] == nil || late[$0.runId] != nil }
    }
    private var allAsked: [JobsStateDTO.Waiting] {
        guard child == nil else { return [] }
        let asked = slot.asked, kept = hub.decisions.kept.filter { mine in mine.from?.uid == key && !asked.contains { $0.runId == mine.runId } }
        return kept.isEmpty ? asked : JobsStateDTO.oldestFirst(asked + kept)
    }
    private var ended: [QuestionOver] = []
    /// Those that are over, until the conversation itself says so: as the host has them, and before that as
    /// this device knows them.
    var questionsOver: [QuestionOver] {
        let told = child == nil ? slot.over ?? [] : []
        guard !told.isEmpty || !ended.isEmpty else { return [] }
        let entries = feed.entries, said = QuestionOver.said(told, in: entries)
        // One whose card is still up says it there.
        let late = hub.decisions.late
        return (said + ended.filter { mine in !said.contains { $0.id == mine.id } && !mine.isTold(in: entries) }).filter { late[$0.id] == nil }
    }
    @ObservationIgnored private var asked: [JobsStateDTO.Waiting] = []
    /// Opened to answer: its conversation goes to the first question.
    var goesToQuestion = false
    /// The conversation is here: whether it goes to a question. Asked once, whatever the answer: one that was
    /// over by then took you away from what you read when the next question came, hours later.
    func takeJumpToQuestion() -> Bool {
        defer { goesToQuestion = false }
        return goesToQuestion && !questions.isEmpty
    }

    private func watchQuestions() {
        guard child == nil else { return }
        let now = withObservationTracking { questions } onChange: { [weak self] in
            Task { @MainActor in self?.watchQuestions() }
        }
        let gone = asked.filter { was in !now.contains { $0.runId == was.runId } }
        asked = now
        for question in gone { Task { [weak self] in await self?.tellEnd(of: question) } }
    }

    /// One that's off the list: the host says how it ended, answered here or anywhere else.
    private func tellEnd(of question: JobsStateDTO.Waiting) async {
        let newest = feed.entries.last?.seq ?? -1
        var run = hub.decisions.decided[question.runId]
        // Ended elsewhere, the host's own state says how.
        guard run != nil || slot.over == nil else { return }
        // It has just told us of the change: a call that fails now is a hiccup.
        for wait in [0, 1, 3] where run == nil {
            if wait > 0 { try? await Task.sleep(for: .seconds(wait)) }
            run = try? await hub.api.jobRun(question.runId)
        }
        guard let run, let over = QuestionOver(question, run: run, session: ref, newest: newest, here: hub.decisions.answeredHere.contains(run.id)), !ended.contains(where: { $0.id == over.id }) else { return }
        ended.append(over)
    }

    // MARK: Its machine

    /// The joined machine it's on and what works for it there (docs/spec/20-one-house.md). Kept
    /// as it changes: the transcript's rows read it, and the host's state changes with every
    /// session's every tick.
    private(set) var reach = MachineReach.here
    /// The host's API for its files, on the machine they're on now.
    var filesAPI: APIClient { api.on(reach.machine?.id) }

    /// One of its files, where they can be read.
    func readFile(_ path: String) async throws -> Data? {
        guard reach.files else { return nil }
        return try await filesAPI.file(path)
    }

    /// `reach`, for what's made before the session is and asks it later.
    @MainActor private final class Reach { var now: @MainActor () -> MachineReach = { .here } }

    private func watchReach() {
        let next = withObservationTracking { reachNow } onChange: { [weak self] in
            Task { @MainActor in self?.watchReach() }
        }
        if next != reach {
            reach = next
            if let panel, !panel.works(next) { self.panel = nil }
        }
        // Its box attaches to the machine it's on: moved, what was attached goes along.
        guard child == nil, row != nil || history != nil else { return }
        if composer.place(on: reach.machine?.id, takesFiles: reach.files), let why = reach.noFiles {
            composer.notify("\(why): the ones attached were let go")
        }
    }

    private var reachNow: MachineReach {
        // Live first, as everywhere here: History is the whole hub's.
        guard child != nil else { return hub.reach(row.map(\.dto.host) ?? history?.dto.host, host: host) }
        // A subagent is where the session that runs it is.
        guard host == nil ? hub.machines != nil : Machines(hub.state(host: host)) != nil else { return .here }
        guard let root = subagents.tree?.root else { return .unknown }
        let row = root.uid.flatMap { uid in hub.row(host.map { "\($0)/\(uid)" } ?? uid) }
        return hub.reach(row.map(\.dto.host) ?? hub.history.first { $0.dto.ref == root.ref }?.dto.host, host: host)
    }

    /// Live sessions on the same host as this session (`host == nil` means the local hub).
    var sameHostSessions: [SessionRow] {
        hub.rows.filter { host == nil ? $0.isLocal : $0.host == host }
    }

    /// Map of session UID → chip display label for transcripts on this host.
    func sessionChipLabels() -> [String: String] {
        hub.sessionChipLabels(forHost: host)
    }

    func sessionChipAgents() -> [String: String] {
        hub.sessionChipAgents(forHost: host)
    }

    /// Resolves a session UID, this host’s first, to its navigation key (`uid` on local hub, `host/uid` on peer).
    func sessionKey(for uid: String) -> String {
        if let found = sameHostSessions.first(where: { $0.uid == uid }) { return found.key }
        return hub.sessionKey(uid: uid, near: host)
    }

    /// Which "@path"s in its messages and its box name a file there (`Mentions`).
    let mentionFiles: MentionFiles
    var mentionLookup: MentionLookup { MentionLookup(files: mentionFiles, cwd: { [weak self] in self?.cwd }) }
    /// The folder it runs in, live or as it was.
    var cwd: String? { row?.dto.cwd ?? history?.dto.cwd }

    /// Every change of this session's row goes through the hold.
    private func watchRow() {
        let row = withObservationTracking { slot.row } onChange: { [weak self] in
            Task { @MainActor in self?.watchRow() }
        }
        takeRow(row)
    }

    /// How often what it asks has changed: asked and answered between two looks, it asks nothing at both.
    @MainActor private final class Asks {
        private(set) var count = 0
        private var last: String?
        func note(_ now: String?) {
            guard now != last else { return }
            last = now
            count += 1
        }
    }
    @ObservationIgnored private let asks = Asks()

    private func takeRow(_ row: SessionRow?) {
        // Told first when the row is gone: the same request back again is one that has just come up.
        answerGate.asks(row?.asking)
        guard let row else { return }
        asks.note(row.dto.askId ?? row.dto.ask?.text)
        // Answered or withdrawn: asked again in the same words, it's a new form.
        if row.asking == nil { askForms.forget() }
        subagents.rowChanged(rev: row.dto.subagents?.rev)
        if reach.reviews { commits.rowChanged(working: row.dto.status == .busy) }
        var report = modelReport
        report.take(chosen: row.dto.launchModel, reported: row.dto.model)
        if report != modelReport { modelReport = report }
        var next = hold
        let until = next.take(agent: row.dto.agent, feed: row.dto.feed)
        if next != hold { hold = next }
        holdCheck?.cancel()
        // Still missing when the hold ends: the agent is gone, and the terminal shows.
        guard let until else { return }
        holdCheck = Task { [weak self] in
            try? await Task.sleep(for: .seconds(max(0, until.timeIntervalSinceNow) + 0.05))
            guard !Task.isCancelled, let self else { return }
            self.takeRow(self.slot.row)
        }
    }

    // MARK: What it is now

    var row: SessionRow? { slot.row }
    var history: HistoryRow? { child != nil ? nil : hub.history.first { $0.id == key || $0.dto.ref == ref } }
    /// "Moving to studio…" while it's on its way to another machine: it runs on neither, and there's
    /// nothing to resume until it's there, or the move failed.
    var onItsWay: String? { row == nil ? history?.dto.moving?.words : nil }
    /// A window of its own runs it. A subagent never has one: its parent's agent runs it.
    var isLive: Bool { row != nil }
    /// Its host has said something of it. Until then (just started, a link to one not listed yet)
    /// nothing is said here of how it stands.
    var isKnown: Bool { child != nil || row != nil || history != nil }
    /// It has ended, by its host's word: having no window yet isn't that.
    var hasEnded: Bool { row == nil && history != nil }
    /// Its name at the top of its page: none until there's one to say.
    var shownTitle: String { isKnown ? title : "" }
    var title: String { row?.title ?? history?.dto.title ?? subagentNode?.name ?? (child != nil ? "Subagent" : "Session") }
    var isShell: Bool { row != nil ? hold.agent == nil : child == nil && history?.dto.harness == "shell" }
    /// Live: whether the host reads a transcript for it (held through a scan that missed the
    /// agent). Ended: any agent's conversation has one; a shell never did (it shows its last
    /// screen instead). A subagent: always its own transcript.
    var hasGUI: Bool { row != nil ? hold.feed != nil : !isShell }

    // MARK: Subagents

    /// Another agent runs it (`SubagentKey`): it's read here, never written to.
    var isSubagent: Bool { child != nil }
    /// The box takes messages for it. A subagent's host says none reach it on its own
    /// (`capabilities.send`), so it has no box at all, rather than one that can't send.
    var acceptsInput: Bool { child == nil || subagentNode?.capabilities.send == true }
    /// What the host says of this subagent: its name, state, parent, capabilities.
    var subagentNode: SubagentNodeDTO? { child.flatMap { subagents.node($0.ref) } }
    /// Its host reads subagents at all, and for a session on another machine, there too. A
    /// subagent being shown says so itself.
    var hostReadsSubagents: Bool { (hub.state(host: host)?.supports("subagents") ?? false) && (child != nil || reach.actions) }
    /// The host may read messages aloud for this device (its Voice settings say whether it does).
    var hostReadsAloud: Bool { hub.state(host: host)?.supports("voice", version: 2) ?? false }
    /// Its host can open a pull request for a branch this session committed on, and the review of it.
    var hostOpensPulls: Bool { hub.state(host: host)?.supports("reviewPulls") ?? false }
    /// Whether there's a Commits entry for it: once it has committed something, or changed files
    /// before its first one, which nothing else here says.
    var hasCommitsEntry: Bool {
        !commits.commits.isEmpty || (reach.reviews && commits.phase != .unsupported && (row?.dto.scm?.dirty ?? 0) > 0)
    }
    /// Whether there's a Subagents entry for it: a host that reads them, and an agent it reads
    /// them of (a live row says so by carrying a summary; an ended one, by not being a shell;
    /// a child by being one). The host names the harnesses. An entry with none yet still opens.
    var hasSubagentsEntry: Bool {
        guard hostReadsSubagents else { return false }
        if subagents.phase == .unsupported { return false }
        if child != nil { return true }
        if let row { return row.dto.subagents != nil }
        // Ended: the host says, by answering the tree. Any agent, not a list of names kept here.
        return history != nil && history?.dto.harness != "shell"
    }
    /// What's below it now: a live row's own count (the host's, every pass), else the tree's.
    var subagentSummary: SubagentSummaryDTO {
        if child == nil, let counted = row?.dto.subagents { return counted }
        return subagents.summary
    }
    /// Its agent is at work: a row's status, or for a subagent, what its host says of it.
    var working: Bool { child != nil ? subagentNode?.state == .running : row?.dto.status == .busy }
    var waiting: Bool { row?.dto.status == .waiting }
    /// Its request is on screen, in the conversation: the header needn't say it wants you.
    var requestShown = false
    /// A screen in front of the agent's prompt (its folder-trust question, a sign-in, setup):
    /// what's sent waits in the queue until it's answered. An older host says only `trust`.
    var gate: AskDTO.Gate? {
        guard waiting, let ask = row?.dto.ask else { return nil }
        return ask.gate ?? ask.trust.map { _ in AskDTO.Gate(kind: "trust") }
    }
    var awaitingGate: Bool { gate != nil }
    /// Why its queue isn't going in now, and since when (`queueHeld`); nil from an older host.
    var queueHeld: SessionDTO.QueueHeld? { row?.dto.queueHeld }
    var turnLive: Bool { working || waiting }
    var launch: LaunchState { LaunchState(preset: slot.preset ?? heldPreset, session: row?.dto, preferChosen: modelReport.pickIsNewer, restarts: reach.actions) }
    /// The held agent's preset while a scan misses it, so its model and effort stay put.
    private var heldPreset: PresetDTO? {
        guard let agent = hold.agent, let row else { return nil }
        return hub.presets(host: row.isLocal ? nil : row.host).first { $0.id == agent }
    }
    var ask: AskDTO? { row?.dto.ask }
    var otherDevices: [String] { row?.dto.devices.filter { $0 != api.device.name } ?? [] }

    /// Blocks for the timeline, projected once per change.
    var blocks: [FeedBlock] {
        let last = feed.entries.last?.seq ?? -1
        if let cache = blocksCache, cache.count == feed.entries.count, cache.epoch == feed.epoch, cache.last == last { return cache.blocks }
        let projected = FeedProjection.project(feed.entries)
        blocksCache = (feed.entries.count, feed.epoch, last, projected)
        return projected
    }

    /// Asked to see the agent's steps in focus mode (its working line, Show Steps): until asked
    /// to hide them again.
    var stepsShown = false

    /// The question form it's showing, with what's been picked so far (`AskFormStore`).
    @ObservationIgnored let askForms = AskFormStore()
    /// Keeps a key pressed before a request was up from answering it.
    @ObservationIgnored let answerGate = AnswerGate()

    /// Whether the key being pressed may answer what's waiting now (told here too: the row can be
    /// ahead of `takeRow`).
    func keyAnswers() -> Bool {
        answerGate.asks(row?.asking)
        return answerGate.takes()
    }

    /// Where its request stands on screen.
    @ObservationIgnored let sight = AskSight()

    /// What a key, a chord, the menu or the palette does to what's asked now. `yes`: it would be one.
    func answersFromHere(yes: Bool) -> AskSight.Verdict {
        guard let row, row.asking != nil else { return .waits }
        let verdict = sight.verdict(for: row.asked, yes: yes)
        return verdict == .answers && !keyAnswers() ? .waits : verdict
    }

    /// A number sent as a message picks a row as a press on it does: of a request in sight.
    private func takesNumber(_ text: String) -> Bool {
        guard let row, let option = row.dto.ask?.picked(text) else { return true }
        let verdict = sight.verdict(for: row.asked, yes: AskParts.permits(option.label))
        if verdict == .calls { sight.call() }
        if verdict == .answers, let ask = row.sessionAsk { hub.yours.answered(ask) }
        return verdict == .answers
    }

    /// The blocks focus mode shows (see `FeedProjection.focused`), once per change.
    var focusedBlocks: [FeedBlock] {
        let all = blocks, awaiting = awaitingCall, live = turnLive
        let last = feed.entries.last?.seq ?? -1
        if let cache = focusedCache, cache.count == feed.entries.count, cache.epoch == feed.epoch, cache.last == last, cache.awaiting == awaiting, cache.live == live { return cache.blocks }
        let results = feed.results
        let shown = FeedProjection.focused(all) { calls in
            ToolGroupSummary(calls: calls, results: results, awaitingCall: awaiting, turnLive: live).asking
        }
        focusedCache = (feed.entries.count, feed.epoch, last, awaiting, live, shown)
        return shown
    }

    /// Where each finished turn ends, how long it took and when: worked out once per change,
    /// not each time the transcript draws (it reads every entry and block).
    var turnEnds: [String: TurnEnd] {
        // A turn that asks you something isn't over.
        let last = feed.entries.last?.seq ?? -1, working = working || waiting
        if let cache = endsCache, cache.count == feed.entries.count, cache.epoch == feed.epoch, cache.last == last, cache.working == working { return cache.ends }
        let ends = FeedProjection.turnEnds(blocks, durations: FeedProjection.turnDurations(feed.entries), working: working)
        endsCache = (feed.entries.count, feed.epoch, last, working, ends)
        return ends
    }

    /// Where the shown blocks cross into another day: worked out again only when they change
    /// at their ends (a page in above, a message in below) or the transcript is new.
    func dayBreaks(_ blocks: [FeedBlock]) -> [String: Double] {
        let first = blocks.first?.id, last = blocks.last?.id
        if let cache = daysCache, cache.count == blocks.count, cache.epoch == feed.epoch, cache.first == first, cache.last == last { return cache.breaks }
        let breaks = FeedProjection.dayBreaks(blocks)
        daysCache = (blocks.count, feed.epoch, first, last, breaks)
        return breaks
    }

    /// Optimistic bubbles still waiting for the transcript (queued ones live in the tray).
    var outgoing: [Outbox.Item] { outbox.items(for: key).filter { $0.state != .queued } }

    /// The message rail: every message you sent here, oldest first.
    var railItems: [RailItem] {
        FeedProjection.railItems(prompts: prompts, blocks: blocks, outgoing: outgoing.map { ($0.id, $0.text) })
    }

    /// The tool call a permission prompt is asking about, while it waits: the newest call
    /// without a result.
    var awaitingCall: String? {
        guard waiting else { return nil }
        for entry in feed.entries.reversed() {
            for part in entry.parts.reversed() {
                if case .toolCall(let call) = part, !feed.results.finished(call.id) { return call.id }
            }
        }
        return nil
    }

    /// The call whose request is on the card under the conversation, with its command or question:
    /// the conversation leaves it out until it's answered. An edit or a plan stays in it: what
    /// it would do is shown there.
    var callOnCard: String? {
        guard waiting, let ask = row?.dto.ask, let call = awaitingCall else { return nil }
        for entry in feed.entries.reversed() {
            for case .toolCall(let found) in entry.parts where found.id == call {
                switch ToolKind(name: found.name) {
                case .shell:
                    // The newest call may be another agent's than the one that asks: only the card's own goes.
                    func tight(_ words: String) -> String { words.filter { !$0.isWhitespace } }
                    guard let shown = AskParts(ask, detail: row?.dto.detail).command, let run = found["command"]?.string, tight(shown) == tight(run) else { return nil }
                    return call
                case .question: return call
                default: return nil
                }
            }
        }
        return nil
    }

    /// The structured tool kind currently executing in the open transcript (newest unfinished call).
    var activeToolKind: ToolKind? {
        guard working else { return nil }
        for entry in feed.entries.reversed() {
            for part in entry.parts.reversed() {
                if case .toolCall(let call) = part, !feed.results.finished(call.id) {
                    return ToolKind(name: call.name)
                }
            }
        }
        return nil
    }

    // MARK: Lifecycle

    /// A subagent's tree changes as its root's row says (its `rev`): followed while the root runs.
    @ObservationIgnored private var rootWatch: HubStore.Slot?

    /// The session a subagent works for, once the tree it's in is read.
    private func rootSlot(host: String?) -> HubStore.Slot? {
        guard let uid = subagents.tree?.root.uid else { return nil }
        return hub.slot(host.map { "\($0)/\(uid)" } ?? uid)
    }

    private func watchRoot(host: String?) {
        guard let slot = rootSlot(host: host) else { return }
        rootWatch = slot
        followRoot(slot)
    }

    private func followRoot(_ slot: HubStore.Slot) {
        let rev = withObservationTracking { slot.row?.dto.subagents?.rev } onChange: { [weak self, weak slot] in
            Task { @MainActor in
                guard let self, let slot, self.rootWatch === slot else { return }
                self.followRoot(slot)
            }
        }
        subagents.rowChanged(rev: rev)
    }

    func open() async {
        if hasGUI { startFeed() }
        if let child {
            // Read-only: its transcript and the tree it's in, nothing to draft, queue or focus. A
            // host out of reach a moment is asked again a few times before the screen says so.
            for attempt in 0..<4 where subagents.tree == nil {
                if attempt > 0 { try? await Task.sleep(for: .seconds(2 * attempt)) }
                guard !Task.isCancelled else { return }
                await subagents.load()
            }
            watchRoot(host: child.host)
            prompts = (try? await api.feedPrompts(ref)) ?? []
            return
        }
        // An ended session's tree, to know whether it had any (a live row says so itself).
        if !isLive, hasSubagentsEntry { Task { await subagents.load() } }
        // What it committed, for the Commits chip; a shell commits nothing it's asked about.
        if !isShell, reach.reviews { Task { await commits.load() } }
        queue.watch(queued: (row?.dto.queued ?? 0) + (row?.dto.unsent ?? 0))
        // None of these waits on another: asked together, the rail's prompts and this
        // device's focus no longer queue behind the draft, the history and the queue (five
        // round trips one after another). Closing the session cancels what's left.
        let api = api, key = key, ref = ref, live = isLive
        let composing = Task { await composer.open() }
        let queueing = Task { await queue.load() }
        let focusing = Task { if live { try? await api.focus(key: key) } }
        let asking = Task { (try? await api.feedPrompts(ref)) ?? [] }
        await withTaskCancellationHandler {
            prompts = await asking.value
            await composing.value
            await queueing.value
            await focusing.value
        } onCancel: {
            composing.cancel()
            queueing.cancel()
            focusing.cancel()
            asking.cancel()
        }
    }

    func close() {
        subagents.stop()
        rootWatch = nil
        // What it showed last is what coming back paints, and where the stream carries on from.
        cacheFeed(feed, now: true)
        feedTask?.cancel()
        feedTask = nil
        if let stream = feedStream { Task { await stream.close() } }
        feedStream = nil
        queue.stop()
        dictation.close(into: composer)
        Task { await composer.background() }
    }

    /// Back in the app (`reconnect`: asked to, so even a stream opened a moment ago).
    func foreground(reconnect: Bool = false) async {
        // Back in the app, everything catches up together rather than in turn.
        let stream = feedStream
        let resyncing = Task { if reconnect { await stream?.resync() } else { await stream?.wake() } }
        let composing = Task { await composer.foreground() }
        let queueing = Task { await queue.load() }
        await withTaskCancellationHandler {
            await resyncing.value
            await composing.value
            await queueing.value
        } onCancel: {
            resyncing.cancel()
            composing.cancel()
            queueing.cancel()
        }
    }

    /// Leaving the app: stop reading the transcript. ah counts an open stream as this device
    /// looking, so a turn that finished after you left would read as seen, and neither the
    /// host's push nor the app's own alert would say so. `foreground()` picks it up again.
    ///
    /// The stream stops first: after the draft's save, a slow host kept this device looking
    /// for as long as the save took, and a return meanwhile had its new stream stopped by it.
    func background() async {
        cacheFeed(feed, now: true)
        if let feedStream { await feedStream.stop() }
        await composer.background()
    }

    /// This device's sealed cache for the account (set by the window that made this model):
    /// the newest transcript page, painted until the stream answers.
    struct FeedCache {
        struct Entry: Codable, Equatable, Sendable { let harness: String; let page: FeedPage }
        /// A read of it, made on the main thread and run off it (it's a page of transcript to
        /// open and decode); nil while there's no key to open it with.
        let load: @MainActor () -> (@Sendable () async -> Entry?)?
        let store: @MainActor (Entry) -> Void
    }
    @ObservationIgnored var feedCache: FeedCache?
    @ObservationIgnored private var feedCachedAt: Date = .distantPast

    private func startFeed() {
        guard feedStream == nil else { return }
        let stream = FeedStream(api: api, ref: ref, agent: row?.dto.agent ?? history?.dto.harness)
        feedStream = stream
        let read = feedCache?.load()
        // What this device kept, read and opened off the main thread: it paints only if nothing
        // from the host has, and the stream carries on from it (the host sends what came since,
        // not the newest page again).
        // Detached: the screen opening the session has the main thread meanwhile, and the
        // stream waits on this.
        let seeding = Task.detached {
            if let cached = await read?() { await stream.seed(harness: cached.harness, entries: cached.page.entries, hasOlder: cached.page.hasOlder) }
        }
        // Off the main actor: the newest page is asked for at once, not once the screen
        // opening it has been built.
        Task.detached { await stream.start(seeded: seeding) }
        feedTask = Task { [weak self] in
            let updates = await stream.updates()
            defer { seeding.cancel() }
            for await state in updates {
                guard let self else { return }
                self.feed = state
                self.cacheFeed(state)
                // Only with a bubble or a line over the box waiting for it: each update joined every turn you'd sent.
                let bubbles = self.outbox.items.contains(where: { $0.key == self.key && ($0.state == .sent || $0.state == .sending) })
                guard bubbles || self.composer.waitsToBeShown else { continue }
                let turns: [(seq: Int, at: Double, text: String)] = self.blocks.compactMap { block in
                    guard case .user(_, let seq, _, _) = block else { return nil }
                    return (seq, block.at / 1000, block.text)
                }
                if bubbles { self.outbox.retireSent(key: self.key, userTurns: turns.map { ($0.at, $0.text) }) }
                self.composer.shown(turns: turns)
            }
        }
    }

    /// The newest page, sealed, every half minute while live and on leaving (`now`). A long
    /// session's page runs to megabytes: sealed every few seconds while an agent worked, its
    /// writes kept the database busy, and a write from the main thread waited its turn.
    private func cacheFeed(_ state: FeedState, now: Bool = false) {
        guard state.status == .live || now, let feedCache, now || Date().timeIntervalSince(feedCachedAt) > Self.cacheInterval, !state.entries.isEmpty else { return }
        feedCachedAt = Date()
        let newest = Array(state.entries.suffix(Self.cachedEntries))
        feedCache.store(FeedCache.Entry(harness: state.harness, page: FeedPage(entries: newest, hasOlder: state.hasOlder || state.entries.count > newest.count)))
    }

    static let cachedEntries = 120
    static let cacheInterval: TimeInterval = 30

    /// Seed from this device's sealed cache before the stream answers.
    func seed(_ page: FeedPage, harness: String) async {
        guard let stream = feedStream else { return }
        await stream.seed(harness: harness, entries: page.entries, hasOlder: page.hasOlder)
    }

    @discardableResult
    func loadOlder() async -> OlderPages.Answer {
        guard let stream = feedStream else { return .notAsked }
        return (try? await stream.loadOlder()) ?? .failed
    }

    /// Load older pages until the turn `seq` is in the transcript (a search hit's turn), up
    /// to `pages` pages. True when it's there to scroll to.
    func reveal(seq: Int, pages: Int = 20) async -> Bool {
        for _ in 0..<pages {
            if feed.entries.contains(where: { $0.seq == seq }) { return true }
            guard let oldest = feed.entries.first?.seq, oldest > seq, await loadOlder() == .added else { break }
        }
        return feed.entries.contains { $0.seq == seq }
    }

    /// Something changed the queue or status: keep the tray's poll in step.
    func stateChanged() {
        queue.watch(queued: (row?.dto.queued ?? 0) + (row?.dto.unsent ?? 0))
        // Opened as it started, before the host attached a transcript reader: read it now.
        if hasGUI { startFeed() }
    }

    // MARK: Notices

    func notify(_ text: String, tone: Notice.Tone = .info) {
        // The same words don't stack: the one that's up stays up.
        if let up = notices.firstIndex(where: { $0.text == text && $0.tone == tone }) {
            notices[up].again += 1
            return
        }
        noticeID += 1
        notices.append(Notice(id: noticeID, text: text, tone: tone))
    }

    func dismiss(_ id: Int) { notices.removeAll { $0.id == id } }

    private func run(_ what: String, _ body: () async throws -> Void) async {
        busy.insert(what)
        defer { busy.remove(what) }
        do {
            try await body()
        } catch {
            notify("Couldn’t \(what): \(APIError.wrap(error).message)", tone: .error)
        }
    }

    // MARK: Answering

    static let askChanged = AnswerOutcome.changedWords

    /// Sends an answer and says how it went, when there's something to say. True once the host took it.
    private func give(_ what: String, _ choice: String, prompt: String?, _ send: () async throws -> Void) async -> Bool {
        answerGate.answered()
        busy.insert(what)
        defer { busy.remove(what) }
        let outcome = await hub.answer(key, choice, prompt: prompt, send: send)
        if let said = outcome.said(what) { notify(said.text, tone: said.failed ? .error : .info) }
        return outcome == .taken
    }

    /// One-tap approve/deny: only for an answerable permission prompt; the server
    /// re-checks that this prompt (`askId`) is still on screen before typing anything.
    /// `prompt`: the request that was on screen when it was pressed, taken then and not here: by
    /// the time this runs, `row` can be the next one.
    func answer(approve: Bool, prompt: String?) async {
        guard row?.dto.answerable == true else {
            // Pressed twice: the first one answered it.
            if !hub.answeredHere(key) { notify("There’s no permission prompt to answer right now.") }
            return
        }
        let choice = approve ? "approve" : "deny"
        _ = await give(choice, choice, prompt: prompt) { try await api.answer(ref, approve: approve, prompt: prompt) }
    }

    /// A numbered picker row on screen (its key is what gets typed).
    /// `prompt` as in `answer(approve:prompt:)`.
    func choose(_ option: AskDTO.ScreenOption, prompt: String?) async {
        var label = option.label
        if await give("answer", option.key, prompt: prompt, { label = try await api.choose(ref, key: option.key, prompt: prompt).label }) {
            notify("Answered: \(label)")
        }
    }

    /// A widget's choice or card action: an ordinary message from you.
    @ObservationIgnored private var replyID = MessageID()
    func reply(_ text: String) async {
        await run("send") {
            let result = try await api.send(ref, text: text, id: replyID.of(text, to: ref))
            replyID.gone()
            if result.outcome == .queued { notify("Queued until the agent is free.") }
        }
    }

    // MARK: Turn control

    func interrupt() async {
        await run("interrupt") {
            try await api.interrupt(ref)
            notify("Interrupted")
        }
    }

    /// ⌃⌥S: deliver the oldest queued follow-up now, stopping the live turn.
    func sendNextNow() -> Bool { queue.steerFirst() }

    func clearQueue() async { await queue.cancelAll() }

    // MARK: Model, effort, mode

    /// Returns a confirmation to ask first, when the plan needs one.
    func plan(model: String? = nil, effort: String? = nil) -> LaunchState.Plan {
        launch.plan(LaunchState.Change(model: model, effort: effort), session: row?.dto)
    }

    func planMode(_ id: String) -> LaunchState.Plan { launch.planMode(id, session: row?.dto, stopsTurn: hostStopsTurnForMode) }

    /// The host stops a working or waiting session to relaunch it into a mode only a relaunch
    /// reaches (agy's YOLO), rather than refusing until it's idle.
    var hostStopsTurnForMode: Bool { hub.state(host: host)?.supports("relaunchInterrupt") ?? false }

    /// Carry out a plan (after any confirmation).
    func apply(_ plan: LaunchState.Plan) async -> String? {
        let launch = self.launch
        switch plan {
        case .nothing:
            return nil
        case .waitUntilIdle:
            notify("Wait until the session is idle to relaunch")
            return nil
        case .terminalPicker(let setting):
            await run("open settings") {
                let result = try await api.openSettings(ref, setting: setting.rawValue)
                notify(result.outcome == .queued ? "Settings will open in the terminal when the agent is free" : "Choose the setting in the terminal")
                if result.outcome == .delivered { surface = .terminal }
            }
            return nil
        case .switchLive(let change):
            await run("switch") {
                let result = try await api.switchLaunch(ref, model: change.model, effort: change.effort)
                let what = launch.describe(change)
                notify(result.outcome == .queued ? "Switching to \(what) when the agent is free" : "Switched to \(what)")
            }
            return nil
        case .relaunch(let change, _, _, _):
            do {
                let result = try await api.relaunch(ref, model: change.model, effort: change.effort, mode: change.mode, interrupt: change.interrupt)
                notify("Relaunched with \(launch.describe(change))")
                return result.uid
            } catch {
                // Just after a send the host still counts the agent as busy, before this
                // list has caught up: the same words as when the list already knows.
                let message = APIError.wrap(error).message
                notify(Self.refusedWhileBusy(message) ? "Wait until the session is idle to relaunch" : "Couldn’t relaunch: \(message)", tone: .error)
                return nil
            }
        case .switchMode(let id, _):
            do {
                if try await api.switchMode(ref, mode: id).switched {
                    notify("Switched to \(launch.describe(LaunchState.Change(mode: id)))")
                    return nil
                }
            } catch {
                notify("Couldn’t change permissions: \(APIError.wrap(error).message)", tone: .error)
                return nil
            }
            guard let row else { return nil }
            guard reach.actions else {
                notify("It takes a restart to change that, which \(reach.machine?.name ?? "its machine") can’t do from here yet")
                return nil
            }
            return await apply(launch.relaunchPlan(LaunchState.Change(mode: id), session: row.dto, stopsTurn: hostStopsTurnForMode))
        }
    }

    nonisolated static func refusedWhileBusy(_ message: String) -> Bool {
        message.range(of: "relaunch when the session is idle", options: .caseInsensitive) != nil
    }

    // MARK: Session management

    /// The name being typed, or the one given (an alert hands its field's text over as it
    /// closes, after it's cleared `renaming`).
    func commitRename(_ given: String? = nil) async {
        guard let name = (given ?? renaming)?.trimmingCharacters(in: .whitespaces), !name.isEmpty, name != title else {
            renaming = nil
            return
        }
        renaming = nil
        await run("rename") {
            try await api.rename(ref, name)
            hub.refresh()
        }
    }

    func togglePin() async {
        let pinned = row?.dto.pinned ?? history?.dto.pinned ?? false
        await run(pinned ? "unpin" : "pin") {
            try await api.pin(ref, pinned: !pinned)
            hub.refresh()
        }
    }

    /// Stops the process; the record stays in History. Confirm before calling.
    func terminate() async -> Bool {
        var ok = false
        await run("terminate") {
            hub.hide(key, true)
            do {
                try await api.terminate(ref)
                ok = true
            } catch {
                hub.hide(key, false)
                throw error
            }
        }
        return ok
    }

    /// Runs the setup again in this session's terminal, `command` being the line you were shown: its agent goes on
    /// meanwhile. The host's words when it won't: another line is agreed to by now, or none.
    func setUpAgain(_ command: String, env: String?) async -> String? {
        do {
            try await api.setUpAgain(ref, command: command, env: env)
            hub.refresh(host: host)
            return nil
        } catch {
            return APIError.wrap(error).message
        }
    }

    /// Resume an ended session in place; returns its live key.
    func resume() async -> String? {
        var key: String?
        await run("resume") {
            let result = try await api.resume(ref)
            // A subagent's host is its key's too (a Codex thread going on as a session of its own).
            let host = self.host
            key = host.map { "\($0)/\(result.uid)" } ?? result.uid
            // One whose agent is gone but not its shell comes this way too (Continue, with the same agent).
            if let said = result.said { notify(said) }
            hub.refresh(host: host)
        }
        return key
    }

    func forkInfo() async -> ForkInfo? {
        do { return try await api.forkInfo(ref) } catch {
            notify("Couldn’t prepare the fork: \(APIError.wrap(error).message)", tone: .error)
            return nil
        }
    }

    /// The last fork whose answer never came: pressing Fork again for the same asks about that one.
    @ObservationIgnored private var unsettledFork: ForkRequest?

    func fork(_ request: ForkRequest) async -> ForkResult? {
        var named = request
        named.requestId = unsettledFork?.requestId
        if named != unsettledFork { named.requestId = UUID().uuidString.lowercased() }
        unsettledFork = named
        var result: ForkResult?
        await run("fork") {
            do { result = try await api.fork(ref, named) } catch {
                if !LaunchAttempt.mayHaveStarted(APIError.wrap(error)) { unsettledFork = nil }
                throw error
            }
            unsettledFork = nil
            if let prompt = result?.prompt { notify(prompt == .queued ? "Forked; your prompt is queued until it starts" : "Forked") }
        }
        return result
    }

    /// The newest agent reply as text (copy, Send to…), paging back if the turn is cut off.
    func lastReply() async -> String {
        let api = api
        let ref = ref
        return (try? await FeedProjection.readLastAssistant { before, limit in try await api.feedPage(ref, before: before, limit: limit) }) ?? FeedProjection.lastAssistantText(feed.entries)
    }

    /// Continue in…: this conversation as the first message for another agent (no model).
    func continuePrompt() async -> String? {
        guard let row else { return nil }
        let api = api
        let ref = ref
        guard let read = try? await FeedProjection.readHandoff(page: { before, limit in try await api.feedPage(ref, before: before, limit: limit) }) else { return nil }
        let agent = hub.preset(for: row)?.name ?? row.dto.agent ?? "another agent"
        return FeedProjection.continuePrompt(from: agent, cwd: row.dto.cwd, branch: row.dto.branch, transcript: read.transcript, latest: read.latest)
    }

    /// The terminal's scrollback as selectable text.
    /// `quietly`: an ended session may have no screen left to read, and that's no error.
    func scrollback(quietly: Bool = false) async -> String? {
        do { return try await api.capture(ref) } catch {
            if !quietly { notify("Couldn’t read the scrollback: \(APIError.wrap(error).message)", tone: .error) }
            return nil
        }
    }

    /// "ah attach <id>", to open this session from a terminal.
    var attachCommand: String { "ah attach \(ref)" }
}

/// The agent a live session runs, as its screen shows it: the host's report, held through
/// reports that miss it. The host finds the agent in the window's processes on every scan,
/// and a scan can miss it (the window's shell before the agent starts, a process between
/// two of its own); followed at once, the screen went from the conversation to the
/// terminal and back, several times as an agent started. Gone for a few seconds, it's gone:
/// the agent exited to its shell.
struct AgentHold: Equatable, Sendable {
    private(set) var agent: String?
    private(set) var feed: String?
    /// Until when a missing agent is still taken as there; nil while the host reports it.
    private(set) var until: Date?

    static let grace: TimeInterval = 5

    /// Take the host's report at `now`; returns when to look again while it's holding.
    mutating func take(agent reported: String?, feed reportedFeed: String?, now: Date = Date()) -> Date? {
        if let reported {
            agent = reported
            feed = reportedFeed
            until = nil
            return nil
        }
        guard agent != nil else { return nil }
        let end = until ?? now.addingTimeInterval(Self.grace)
        guard now < end else {
            agent = nil
            feed = nil
            until = nil
            return nil
        }
        until = end
        return end
    }
}
