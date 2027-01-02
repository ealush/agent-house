import Foundation
import Observation

/// One window (UIKit scene): where it is, what it shows, what's presented over it, and how
/// every keyboard command applies here. Each iPad window has its own; they share the app's
/// accounts and live state, never their navigation.
@MainActor
@Observable
final class SceneModel {
    let sceneID: String
    let app: AppModel
    /// This window as other devices see it: one page per window, like a browser tab.
    let device: DeviceDescriptor
    let workspace = WorkspaceModel()

    private(set) var accountOrigin: String?
    var route: SceneSnapshot.Route = .inbox {
        didSet {
            // A review pushed over a session goes with it.
            if route != oldValue { reviewOverSession = nil }
            guard case .review(let target) = route else { return }
            let path = Self.reviewPath(to: target)
            if path != reviewPath { reviewPath = path }
        }
    }
    /// On a phone, what's pushed over the Review tab's list: a stack, then one of its layers.
    /// It outlives the route, so a session opened from a stack comes back to that stack.
    var reviewPath: [ReviewRoute] = [] {
        didSet {
            guard case .review(let target) = route, Self.reviewPath(to: target) != reviewPath else { return }
            route = .review(reviewPath.last ?? ReviewRoute())
        }
    }
    /// On a phone, a layer's review opened from the session in front (a pull request's link in
    /// it, its header's Review button): pushed over that session, so Back comes back to it. Over
    /// the Review tab's list instead, Back went to the list, and the tab was switched under the
    /// closing Creating Review sheet.
    var reviewOverSession: ReviewRoute?
    /// Compact width (iPhone, narrow Stage Manager): tabs and pushes instead of a sidebar and panes.
    var narrow = false {
        didSet { if narrow != oldValue { keepReview() } }
    }
    /// The other layout builds the review's page anew, though nobody opened it: it stays on the layer in front, at the
    /// commit that was shown. Beside the stack's list a layer is picked without the route naming it.
    private func keepReview() {
        guard case .review(let target) = route, target.pr != nil || narrow, let model = reviewModel?.model, let here = model.standsOver(target) else { return }
        if here.pr != target.pr { route = .review(here) }
    }
    /// How wide the page beside the sidebar is, for the Mac window's bar.
    var pageWidth: CGFloat = 1000
    var search: SearchQuery?
    /// The search's results and its status filter, for the Mac's window bar and its sidebar's field.
    var searchModel: SearchModel?
    /// Where the window was when the search took its place.
    @ObservationIgnored private var beforeSearch: Place?
    /// The Inbox shows its search (sessions, History, what was said) instead of what needs you,
    /// until Cancel: a session opened from it and closed again comes back to it. Saved as it
    /// changes: a launch reopens a search left open, and not one put away.
    var searchOpen = false { didSet { if searchOpen != oldValue { scheduleSave() } } }
    /// The one project the Inbox shows (the chevron by its title); nil for every project.
    var inboxProject: InboxProject? {
        didSet {
            guard inboxProject != oldValue else { return }
            // Another Space starts on its sessions; coming back to the same one leaves the list as it was.
            inboxShowsNotes = false
            scheduleSave()
        }
    }

    /// The session another device is at, to continue here. Not this one's from an earlier launch
    /// (window ids are per launch, so the name tells this device apart too). Told apart by what the
    /// host was sent as well (this launch's client and the system's name): with a name of its own
    /// set here, this device's own session was offered back to it.
    var elsewhere: (row: SessionRow, device: String)? {
        guard let hub, let focus = hub.focus, focus.client != device.client, focus.client != app.services.device.client,
              focus.device != device.name, focus.device != app.services.device.name,
              let row = hub.row(focus.key), Date().timeIntervalSince1970 * 1000 - focus.at < 15 * 60_000 else { return nil }
        return (row, focus.device)
    }
    /// The other device that's at this session.
    func from(_ row: SessionRow) -> String? { elsewhere.flatMap { $0.row.key == row.key ? $0.device : nil } }

    /// The Inbox lists the notes instead of the sessions.
    var inboxShowsNotes = false
    /// What the Inbox keeps while it's looked at, its filter too: the Mac's is in the window's bar.
    let inboxPage = SteadyPage()
    /// What the Inbox's list is filtered to, while that list is what it shows.
    var inboxFilter: Standing? { searchOpen || inboxShowsNotes || sidebarBesideInbox ? nil : inboxPage.pick?.standing }
    /// The sidebar has the sessions, and filters them: the Inbox's page is what needs you, the Chiefs, what works now and
    /// the notices (ATT-2, "Beside the sidebar").
    var sidebarBesideInbox: Bool { !narrow && workspace.sidebarVisible }

    /// The job whose question an alert you opened is about: its card opens, then this goes.
    var askedAbout: String?

    /// The top of the Inbox is on screen, where what needs you is (its title says so as it comes
    /// and goes; the Mac's has none, and nudges as everywhere).
    var inboxTopShown = false

    /// You're looking at what needs you, and this session's request is there: a nudge would say it
    /// twice, over the Inbox's own title.
    func readsRequest(of row: SessionRow?) -> Bool {
        guard sheet == nil, !sheetUp, inboxBeside || (inboxTopShown && route == .inbox && !searchOpen && !inboxShowsNotes) else { return false }
        guard let project = shownInboxProject else { return true }
        return row.map(project.holds) ?? false
    }

    /// The Inbox is open beside the session you're in.
    var inboxBeside: Bool { !narrow && workspace.focusedKey.flatMap(sessionIfOpen)?.panel == .inbox }

    /// The nudges for requests you've come to in the Inbox: they go, and don't come back as you leave it.
    var nudgesRead: [Int] {
        nudges.filter { $0.kind == .needsYou && readsRequest(of: hub?.row($0.key)) }.map(\.id)
    }

    func dismissNudgesRead() {
        let read = nudgesRead
        if !read.isEmpty { pile.remove(at: Date()) { read.contains($0.id) } }
    }

    /// The Inbox's project while there's still such a project to show (a chosen one that's
    /// gone shows every project, and comes back if it does).
    var shownInboxProject: InboxProject? {
        guard let hub, let chosen = inboxProject else { return nil }
        if hub.inboxChoices.contains(chosen) { return chosen }
        // Before its host has listed its Spaces (a launch), a session in it says it's there: the lists came whole
        // first, and then narrowed under the finger.
        return !chosen.isOutside && hub.spaces.list(host: chosen.host) == nil && hub.rows.contains(where: { chosen.holds($0) }) ? chosen : nil
    }

    /// Jump straight to a Space's Portal in the Inbox (from a sidebar header or session header).
    /// New Space makes a Space (SPC-6). A host from before them has folders only: a session in a new one.
    static func newSpaceSheet(on state: HubStateDTO?) -> Sheet {
        state?.supports("spaces") == true ? .newSpace() : .newSession(NewSessionContext(project: true))
    }

    func openSpace(_ project: InboxProject) {
        inboxProject = project
        show(.inbox)
    }

    /// New Session from an Inbox narrowed to one project: in that project, on its host.
    /// If the Space has a single live Chief of Staff, default the new session as a worker under it
    /// (still changeable on the New Session screen).
    var inboxNewSession: NewSessionContext? {
        guard route == .inbox, workspace.layout == nil, let hub, let shown = shownInboxProject else { return nil }
        // "Not in a Space": a new session there starts in none (`""`), wherever its folder is.
        if shown.isOutside { return NewSessionContext(spaceName: "") }
        let hostParam: String? = shown.host == hub.hostname ? nil : shown.host
        let home = hub.state(host: hostParam)?.home
        let space = hub.spaces.space(shown)
        // A Space on a `spaces` 3 host: its first project's folder (else its own), in it.
        if hub.placesSpaces(host: hostParam), let space {
            let chiefs = hub.state(host: hostParam)?.supports("supervision") == true
                ? SpacePortalLogic.chiefsInSpace(hub.rows, spaceName: shown.name, spacePath: SpacePortalLogic.expandSpacePath(space.path, home: home), host: shown.host, home: home)
                : []
            let sole = chiefs.count == 1 ? chiefs.first : nil
            return NewSessionContext(
                cwd: SpacePlacement.proposedFolder(for: space, current: nil, home: home), host: hostParam, spaceName: shown.name,
                supervision: sole.map { SupervisionDTO(role: .worker, managedBy: $0.uid, space: shown.name, muteAlerts: true) })
        }
        let resolvedPath = SpacePortalLogic.resolveSpacePath(project: shown, space: space, rows: hub.rows, history: hub.history, home: home)
        let defaultSupervision: SupervisionDTO? = {
            guard hub.state(host: hostParam)?.supports("supervision") == true else { return nil }
            let chiefs = SpacePortalLogic.chiefsInSpace(hub.rows, spaceName: shown.name, spacePath: resolvedPath, host: shown.host, home: home)
            guard chiefs.count == 1, let sole = chiefs.first else { return nil }
            return SupervisionDTO(role: .worker, managedBy: sole.uid, space: shown.name, muteAlerts: true)
        }()
        if let place = shown.place(hub.rows, hub.history) {
            return NewSessionContext(cwd: place.cwd, host: place.host, spaceName: shown.name, supervision: defaultSupervision)
        }
        // An empty plain Space: its folder, as its host lists it.
        guard let path = space?.path else { return nil }
        return NewSessionContext(cwd: path, host: hostParam, spaceName: shown.name, supervision: defaultSupervision)
    }
    var sheet: Sheet?
    var palette: PaletteState?
    var switcher: SwitcherState?
    var showingShortcuts = false
    private(set) var focusRequest: FocusRequest?
    private(set) var toasts: [Toast] = []
    /// Where a phone's composer starts on screen (window points), while one shows: toasts
    /// sit above it, not over it.
    var composerTop: Double?
    /// The middle of that composer across (window points): toasts centre over it, on an iPad
    /// beside the sidebar rather than in the middle of the whole window.
    var composerMidX: Double?
    /// The phone's tab bar's top (window points) while it shows; none while a sheet is up.
    var tabBarTop: Double?
    /// Whether a sheet covers the window (its own bottom is the screen's then).
    var sheetUp = false
    /// Each phone tab's large title as last laid out: its word and where it sits (window
    /// points). Switching to or from Search turns one into the other in place. Read only
    /// then, so a scroll that moves a title redraws nothing.
    @ObservationIgnored var tabTitles: [String: TabTitleSpot] = [:]
    /// While a switch to or from Search turns one tab's title into the other's: the titles
    /// themselves step aside for the one changing over them.
    var titleMorphing = false
    /// Toasts sit above this: the tab bar or the composer, whichever is higher. Read where
    /// toasts draw, so a composer that moves (the keyboard, a new screen) moves them at once.
    var toastFloor: Double? {
        sheetUp ? nil : [tabBarTop, composerTop].compactMap { $0 }.min()
    }
    /// The newest which-key overlay, while modifiers are held.
    var whichKey: [CommandMatcher.WhichKeyRow] = []
    /// The first key of a two-key chord, waiting for the second.
    private(set) var pendingChord: Chord?
    /// Set by the platform layer.
    var clipboard: (String) -> Void = { _ in }
    /// The clipboard's text, read only when you ask to open a link from it.
    var pasteboard: () -> String? = { nil }
    /// The system's share sheet, for a link (set by the window).
    var share: (URL) -> Void = { _ in }
    /// Opens another window (at a link, signed in to an origin); nil where there's only one
    /// window (iPhone).
    var openWindow: ((DeepLink?, String?) -> Void)?
    /// Opens Settings (at a section) in a window of its own, the Mac's: there, the window
    /// hands `sheet = .settings` to this instead of covering itself. Nil elsewhere.
    @ObservationIgnored var openSettings: ((String?) -> Void)?
    /// Where the keyboard is now, set by the focused responder (a composer, a terminal). The
    /// menu's key commands match through it, so they never take a key that responder owns.
    @ObservationIgnored var keyScope: KeyScope = .app
    @ObservationIgnored var fieldState = FieldState()
    /// A hardware keyboard is attached (set by the platform). Navigation moves the keyboard
    /// focus only then: on touch alone, focusing a text box would raise the software keyboard.
    var hardwareKeyboard = false

    @ObservationIgnored private var sessions: [String: SessionModel] = [:]
    /// The boxes of sessions left with something in them, by key: coming back to one is coming
    /// back to its box, words, files and uploads still under way, not to what reached the host.
    @ObservationIgnored private var keptComposers: [String: ComposerModel] = [:]
    /// New session's box, kept from one opening to the next until it starts a session: its host
    /// (nil, this one) and the box (`NewSessionDraft`). The sheet's (a pane, a project, a split)
    /// keeps its words.
    @ObservationIgnored var newSessionBox: (host: String?, box: ComposerModel)?
    var newSessionSheetPrompt: String {
        get { app.outbox.unsent[newSessionSheet]?.words ?? "" }
        set {
            guard let origin = accountOrigin else { return }
            var words = UnsentWords(id: newSessionSheet, origin: origin, key: Self.newSessionKey, kind: .sheet)
            words.words = newValue
            if words.isEmpty { app.outbox.unsent.remove([words.id]) } else { app.outbox.unsent.put(words) }
        }
    }
    private var newSessionSheet: String { "new-session-sheet \(accountOrigin ?? "")" }
    @ObservationIgnored private var saveTask: Task<Void, Never>?
    @ObservationIgnored private var toastID = 0
    @ObservationIgnored private var toastUndos: [Int: @MainActor () -> Void] = [:]
    @ObservationIgnored private var focusNonce = 0
    /// What last took the keyboard, and when (`rootTookKeyboard`).
    @ObservationIgnored private var lastTook: (target: FocusTarget, at: Date)?
    /// The request whose pane the pointer moved into, with no key or click since: no key answers it.
    @ObservationIgnored var passed: (key: String, asking: String)?
    /// When the window's root last took it.
    @ObservationIgnored private var rootTook: Date?
    @ObservationIgnored private var restored = false
    @ObservationIgnored private var pendingRestore: SceneSnapshot?
    /// A link's place that arrived before the window's own state was back.
    @ObservationIgnored private var pendingPlace: Place?
    /// Where the keyboard is now (a composer or terminal), as the responders report it.
    @ObservationIgnored private(set) var currentFocus: FocusTarget?
    /// Per session, where the keyboard was last: its composer or its terminal.
    @ObservationIgnored private var focusMemory: [String: FocusTarget] = [:]
    /// A sheet, the palette or the switcher is up (`modalWillPresent`).
    @ObservationIgnored private(set) var modalShown = false
    @ObservationIgnored private var focusBeforeModal: FocusTarget?
    @ObservationIgnored private var nonceAtModal = 0
    @ObservationIgnored private var deferredFocus: FocusTarget?
    @ObservationIgnored private var hoverQuietUntil = Date.distantPast
    @ObservationIgnored private var chordTimeout: Task<Void, Never>?

    init(sceneID: String, app: AppModel, client: String = DeviceDescriptor.newClientID()) {
        self.sceneID = sceneID
        self.app = app
        device = DeviceDescriptor(name: app.deviceName, client: client)
        accountOrigin = app.accounts.first?.origin
    }

    @ObservationIgnored private var watchedHub: ObjectIdentifier?

    /// Every change to a host's session list reaches `notice`, as it happens (a view's
    /// update pass can fold several changes into one and miss a working → done). Started
    /// once a host is signed in (and again for another host).
    func watchSessionsIfNeeded() {
        guard let hub, ObjectIdentifier(hub) != watchedHub else { return }
        watchedHub = ObjectIdentifier(hub)
        watchSessions(hub)
    }

    private func watchSessions(_ hub: HubStore) {
        guard watchedHub == ObjectIdentifier(hub) else { return }
        let rows = withObservationTracking { hub.rows } onChange: { [weak self, weak hub] in
            Task { @MainActor in if let hub { self?.watchSessions(hub) } }
        }
        notice(rows, live: !hub.showingCached)
    }

    // MARK: Presentation

    enum Sheet: Equatable, Identifiable, Sendable {
        case setup
        case newSession(NewSessionContext)
        case fork(String)
        case forks(String)
        case sendTo(String)
        /// A message to a session at a time you pick, as a job (`features.jobs`).
        case sendLater(String)
        case branch(String)
        case worktrees
        /// Scheduled agent work and the decisions it waits on (`features.jobs`).
        case jobs
        /// What the agents on the host used (`features.usage`).
        case usage
        /// What was written here and never got to the host (`UnsentWordsView`).
        case unsent
        /// One conversation's usage, per model (by the session's key).
        case sessionUsage(String)
        case settings(String?)
        case confirmTerminate(String)
        case confirmPlan(key: String, plan: LaunchState.Plan)
        case scrollback(key: String, text: String)
        case modelPicker(String)
        case effortPicker(String)
        case sessionMenu(String)
        /// Continue in Another Agent; `preset` picks the agent to start with.
        case continueIn(key: String, preset: String?)
        /// A conversation's family across agents (`features.portable`).
        case lineage(String)
        /// Move to Another Machine (`multiHostExecution` 4), by the session's key.
        case move(String)
        /// The composer's draft in a larger editor (a long message).
        case draft(String)
        /// A note's hand-off: send it to a session, or put it in a session's box (by note id).
        case noteSend(String, insert: Bool)
        /// Save a note into a project as a file.
        case noteSaveFile(String)
        /// Choose the project a note is filed under.
        case noteProject(String)
        /// The host's version of a note beside this device's, to choose between.
        case noteCompare(String)
        /// Asked as a system alert: delete a note everywhere.
        case noteDelete(String)
        /// The agents a session's agent spawned, as a tree (by the session's key).
        case subagents(String)
        /// What a session committed, each opening its review (by the session's key).
        case commits(String)
        /// A Space on the hub (`features.spaces`, docs/spec/17-spaces.md), from this project when one is given.
        case newSpace(project: String? = nil)
        /// A Space's settings: preferences, memory, Remove.
        case spaceSettings(InboxProject)
        /// Start a Chief of Staff session for a Space (`features.supervision`).
        case startChief(InboxProject)
        /// A Space's Files, Tasks or Knowledge, from its menu.
        case spacePortal(InboxProject, SpacePortalTab)
        /// The context a Space's agents are given, from its menu.
        case spaceContext(InboxProject)
        /// A review being started from a pull request's link (`openPull`).
        case creatingReview(PullRef)

        var id: String {
            switch self {
            case .setup: return "setup"
            case .newSession: return "new"
            case .fork(let k): return "fork:\(k)"
            case .forks(let k): return "forks:\(k)"
            case .sendTo(let k): return "send:\(k)"
            case .sendLater(let k): return "later:\(k)"
            case .branch(let k): return "branch:\(k)"
            case .worktrees: return "worktrees"
            case .jobs: return "jobs"
            case .usage: return "usage"
            case .unsent: return "unsent"
            case .sessionUsage(let k): return "usage:\(k)"
            case .settings(let s): return "settings:\(s ?? "")"
            case .confirmTerminate(let k): return "terminate:\(k)"
            case .confirmPlan(let k, _): return "plan:\(k)"
            case .scrollback(let k, _): return "scrollback:\(k)"
            case .modelPicker(let k): return "model:\(k)"
            case .effortPicker(let k): return "effort:\(k)"
            case .sessionMenu(let k): return "menu:\(k)"
            case .continueIn(let k, let p): return "continue:\(k):\(p ?? "")"
            case .lineage(let k): return "lineage:\(k)"
            case .move(let k): return "move:\(k)"
            case .draft(let k): return "draft:\(k)"
            case .noteSend(let k, let insert): return "note-send:\(k):\(insert)"
            case .noteSaveFile(let k): return "note-save:\(k)"
            case .noteProject(let k): return "note-project:\(k)"
            case .noteCompare(let k): return "note-compare:\(k)"
            case .noteDelete(let k): return "note-delete:\(k)"
            case .subagents(let k): return "subagents:\(k)"
            case .commits(let k): return "commits:\(k)"
            case .creatingReview(let p): return "creating-review:\(p.repo)#\(p.number)"
            case .newSpace: return "new-space"
            case .spaceSettings(let p): return "space:\(p.host)/\(p.name)"
            case .startChief(let p): return "start-chief:\(p.host)/\(p.name)"
            case .spacePortal(let p, let tab): return "space-\(tab.rawValue):\(p.host)/\(p.name)"
            case .spaceContext(let p): return "space-context:\(p.host)/\(p.name)"
            }
        }
    }

    struct NewSessionContext: Equatable, Sendable {
        var project = false
        var cwd: String?
        var host: String?
        var prompt: String?
        /// The session `prompt` was handed on from (Send To): its first line, by link and by name.
        var from: SendToWords.From?
        var preset: String?
        /// Fill this chooser pane with what starts, instead of navigating.
        var intoPane: LayoutNode.Path?
        /// A name to start with (a note's title), still yours to change.
        var label: String?
        /// A file attached to the first message (a note as Markdown).
        var attachment: Attachment?
        /// The note it starts from: once started, the note says so (SCR-8).
        var noteId: String?
        /// The Space this new session was started from (if inside a Space Portal).
        var spaceName: String?
        /// Initial supervision metadata (e.g., worker under a Space's Chief of Staff).
        var supervision: SupervisionDTO?

        struct Attachment: Equatable, Sendable {
            var name: String
            var data: Data
        }
    }

    /// The note whose title is being edited (rename), by id.
    var renamingNote: String?

    struct PaletteState: Equatable, Sendable {
        /// Keys of the categories walked into.
        var path: [String] = []
        var query = ""
    }

    struct SwitcherState: Equatable, Sendable {
        var query = ""
        /// Open the pick as a new pane beside the focused one.
        var asTile = false
        /// Fill this chooser pane.
        var intoPane: LayoutNode.Path?
    }

    enum FocusTarget: Equatable, Sendable {
        case composer(String)
        case terminal(String)
        case attachedTerminal(String)
        case ask(String)
        case sidebar
        case page
        /// The Inbox's search field (⌘F): opening the search otherwise leaves the keyboard down, over its lists.
        case search
        case messages(String)
        case latest(String)
        case rename(String)
        /// An empty pane's session search.
        case chooser(LayoutNode.Path)
        /// Scroll a transcript to this turn (a search hit), loading older pages as needed.
        case turn(String, Int)
        /// A conversation's find field (⌘F on the Mac).
        case find(String)

        /// The session this target is in, if any.
        var sessionKey: String? {
            switch self {
            case .composer(let k), .terminal(let k), .attachedTerminal(let k), .ask(let k), .messages(let k), .latest(let k), .rename(let k), .turn(let k, _), .find(let k): return k
            case .sidebar, .page, .chooser, .search: return nil
            }
        }
    }

    struct FocusRequest: Equatable, Sendable {
        let target: FocusTarget
        let nonce: Int
        /// When it was asked for.
        var at = Date()

        /// How long a request stays new to a box made after it: long enough for the screen it
        /// opened to come in, not so long that opening the session later raises the keyboard.
        static let freshness: TimeInterval = 2

        /// Whether a box made at `made` acts on it. A screen is made again each time it's
        /// opened (a phone pushes a session anew), and its box took the last request for
        /// itself as new however old it was: one asked for once (the keyboard put back on
        /// launch, a tap on / or @) raised the keyboard every time the session opened.
        func isFresh(forBoxMadeAt made: Date, now: Date = Date()) -> Bool {
            at >= made || now.timeIntervalSince(at) < Self.freshness
        }
    }

    struct Toast: Equatable, Identifiable, Sendable {
        let id: Int
        let text: String
        let isError: Bool
        let symbol: String?
        let duration: TimeInterval
        let undoTitle: String?
        /// Said again while it was up: its time starts over.
        var again = 0

        init(id: Int, text: String, isError: Bool = false, symbol: String? = nil, duration: TimeInterval? = nil, undoTitle: String? = nil) {
            self.id = id
            self.text = text
            self.isError = isError
            self.symbol = symbol
            self.duration = duration ?? (undoTitle != nil ? 5 : isError ? 6 : 3)
            self.undoTitle = undoTitle
        }
    }

    /// A session you're not looking at that just started needing you, or just finished.
    struct Nudge: Equatable, Identifiable, Sendable {
        enum Kind: Sendable { case needsYou, finished }
        let id: Int
        let key: String
        let title: String
        let agent: String?
        let kind: Kind
    }

    /// At most three while they're folded, the front one first.
    private(set) var pile = NudgePile()
    var nudges: [Nudge] { pile.nudges }
    @ObservationIgnored private var seenWords: [String: StatusWord] = [:]
    @ObservationIgnored private var nudgeID = 0
    /// Turns that have truly ended, and a look again when the next one could be due.
    @ObservationIgnored private var finishes = Finishes()
    @ObservationIgnored private var finishCheck: Task<Void, Never>?
    /// When this window left the front (`leftFront`); nil while it's there.
    @ObservationIgnored private(set) var awaySince: Date?
    /// Nudges that came while the window was away: the system's notification may have said
    /// them already, so they wait for `backInFront` to sort them.
    @ObservationIgnored private var held: [Nudge] = []

    /// Fed every change to the session list: a session off screen that turns to needing you,
    /// or whose turn has stayed done a while (`Finishes`: not every pause between two bursts
    /// of work), gets a nudge with a way to it. The first look at a list nudges nothing (that's
    /// the Inbox's job), and a nudge leaves once its session is on screen or (needing you) was
    /// answered elsewhere. A list read from the cache at launch isn't a look: what changed
    /// since it was sealed is the Inbox's to show, not a nudge's. While the window is away a
    /// nudge is held, never shown beside the notification that told the same thing.
    /// A worker's finish is its supervisor's to hear, and none of these.
    func notice(_ rows: [SessionRow], live: Bool = true, at time: Date = Date()) {
        finishCheck?.cancel()
        guard live else {
            seenWords = [:]
            finishes = Finishes()
            return
        }
        let finished = finishes.observe(rows, now: time)
        if let next = finishes.next {
            finishCheck = Task { [weak self] in
                try? await Task.sleep(for: .seconds(max(0, next.timeIntervalSinceNow) + 0.1))
                guard !Task.isCancelled else { return }
                self?.notice(rows)
            }
        }
        var now: [String: StatusWord] = [:]
        for row in rows {
            now[row.key] = row.word
            guard let before = seenWords[row.key], !shows(row.key) else { continue }
            let kind: Nudge.Kind? = row.word == .needsYou && before != .needsYou ? .needsYou : (row.word == .done && finished.contains(row.key) ? .finished : nil)
            guard let kind, kind == .needsYou || !row.finishIsSupervisors(among: rows) else { continue }
            held.removeAll { $0.key == row.key }
            if kind == .needsYou, awaySince == nil, readsRequest(of: row) {
                pile.remove(at: Date()) { $0.key == row.key }
                continue
            }
            nudgeID += 1
            let nudge = Nudge(id: nudgeID, key: row.key, title: row.title, agent: row.dto.agent, kind: kind)
            if awaySince != nil {
                pile.remove(at: Date()) { $0.key == row.key }
                held.append(nudge)
            } else {
                pile.add([nudge], at: Date())
            }
        }
        let isStale = { (n: Nudge) in self.shows(n.key) || now[n.key] == nil || (n.kind == .needsYou && now[n.key] != .needsYou) }
        if nudges.contains(where: isStale) { pile.remove(at: Date(), where: isStale) }
        held.removeAll(where: isStale)
        seenWords = now
    }

    /// The window stopped being in front (another app, Control Center, the background):
    /// from now on the system's notifications say what changes.
    func leftFront(at time: Date = Date()) {
        if awaySince == nil { awaySince = time }
    }

    /// In front again after the absence that began at `since`. `told`: the sessions the
    /// system alerted about meanwhile; their held nudges go, the rest show.
    func backInFront(since: Date, told: Set<String>) {
        guard awaySince == since else { return }
        awaySince = nil
        let fresh = held.filter { !told.contains($0.key) && !shows($0.key) && !($0.kind == .needsYou && readsRequest(of: hub?.row($0.key))) }
        held = []
        if !fresh.isEmpty { pile.add(fresh, at: Date()) }
    }

    /// The other device that has this session open, if it was there in the last quarter hour: its
    /// row says so, and opening it here goes on from there. Never this one from an earlier launch
    /// (window ids are per launch), nor by the name the host was given for it.
    func openElsewhere(_ key: String) -> String? {
        guard let hub, let focus = hub.focus, hub.row(focus.key)?.key == key,
              focus.client != device.client, focus.client != app.services.device.client,
              focus.device != device.name, focus.device != app.services.device.name,
              Date().timeIntervalSince1970 * 1000 - focus.at < 15 * 60_000 else { return nil }
        return focus.device
    }

    /// Its request's card comes into sight, from its beginning; from another page, with its session.
    func showRequest(of session: SessionModel) {
        let inFront = workspace.layout != nil ? workspace.visibleKeys.contains(session.key) : route == .session(session.key)
        if !inFront { open(session.key) }
        session.sight.call()
    }

    /// The session is in front in this window: its route, or one of its visible panes.
    func shows(_ key: String) -> Bool {
        if case .session(let open) = route, open == key { return true }
        return workspace.visibleKeys.contains(key)
    }

    /// Not within a moment of another card coming under the finger: that press was for the one read there.
    func openNudge(_ nudge: Nudge, at now: Date = Date()) {
        guard pile.takesPress(at: now, pressed: PressesDown.shared.age()) else { return }
        pile.remove { $0.key == nudge.key }
        pile.fold(at: now)
        open(nudge.key)
    }

    /// One of them; folded, there's only the whole pile to put away. Each still stands in the Inbox.
    func dismissNudge(_ nudge: Nudge, at now: Date = Date()) {
        pile.putAway(nudge, at: now, pressed: PressesDown.shared.age())
    }

    /// The finished ones' time is up.
    func dismissFinishedNudges() { pile.remove(at: Date()) { $0.kind == .finished } }

    func fanNudges() { pile.fan() }
    func foldNudges() { pile.fold(at: Date()) }
    /// To those that have no card. All of them stand there, and none lies over it.
    func openNudgesInbox() {
        pile.remove { _ in true }
        show(.inbox)
    }

    /// Ask a responder to take the keyboard. While a sheet or the palette is up, the request
    /// waits and is delivered once it's gone, so nothing behind it steals the keyboard.
    func requestFocus(_ target: FocusTarget) {
        passed = nil
        focusNonce += 1
        if modalShown {
            deferredFocus = target
        } else {
            focusRequest = FocusRequest(target: target, nonce: focusNonce)
        }
    }

    // MARK: Keyboard focus

    /// A composer or terminal took the keyboard. Its session remembers that spot, and its
    /// pane becomes the focused one, so the pane that looks focused is the one getting keys.
    func didFocus(_ target: FocusTarget, now: Date = Date()) {
        lastTook = (target, now)
        rootTook = nil
        // UIKit gives the keyboard back to whatever had it when a modal went up; if focus was
        // asked for elsewhere meanwhile (a split from the palette), ask again so that wins.
        if let delivering, now < delivering.until {
            if delivering.target != target {
                currentFocus = target
                focusNonce += 1
                focusRequest = FocusRequest(target: delivering.target, nonce: focusNonce)
                return
            }
            self.delivering = nil
        }
        currentFocus = target
        if case .chooser(let path) = target, workspace.layout?.node(at: path) != nil, workspace.focusPath != path {
            workspace.focus(path)
            scheduleSave()
            return
        }
        guard let key = target.sessionKey else { return }
        switch target {
        case .composer, .terminal, .attachedTerminal: focusMemory[key] = target
        default: break
        }
        if let layout = workspace.layout, workspace.focusedKey != key, let leaf = layout.leaves().first(where: { $0.sessionKey == key }) {
            workspace.focus(leaf.path)
            scheduleSave()
        }
    }

    func didBlur(_ target: FocusTarget) {
        if currentFocus == target { currentFocus = nil }
        recoverFromRebuild()
    }

    /// The window's root took the keyboard. When a box had taken it only a moment before and
    /// nothing has it now, the box's view was rebuilt under it (a split view rebuilds its
    /// column as a page's navigation stack goes), and the keyboard goes back to it, once.
    /// UIKit tells the root before the box says it lost the keyboard, so whichever of the two
    /// comes second does it.
    func rootTookKeyboard(now: Date = Date()) {
        rootTook = now
        recoverFromRebuild()
    }

    private func recoverFromRebuild() {
        // Only with a keyboard attached, as every move of the keyboard is: on touch alone, a
        // box going quiet is the on-screen keyboard put away, and stays so.
        guard hardwareKeyboard, !modalShown, currentFocus == nil, let last = lastTook, let root = rootTook,
              root >= last.at, root.timeIntervalSince(last.at) < Self.rebuildWindow else { return }
        lastTook = nil
        rootTook = nil
        let passed = passed
        requestFocus(last.target)
        self.passed = passed
    }

    /// How soon after a box takes the keyboard losing it to the root counts as a rebuild: the
    /// column goes once the page's fade has run, about half a second on.
    nonisolated static let rebuildWindow: TimeInterval = 1.5

    /// Where the keyboard belongs in what the window shows: a chooser's search, the
    /// focused session's remembered spot (its composer in the GUI, else its terminal), or the page.
    var contentFocusTarget: FocusTarget { contentFocusTarget(byPointer: false) }

    /// `byPointer`: it only moved there, which is no word on what's asked: the box gets the caret, never the answers.
    private func contentFocusTarget(byPointer: Bool) -> FocusTarget {
        if workspace.chooserFocused, let path = workspace.focusPath { return .chooser(path) }
        let key: String? = {
            if let key = workspace.focusedKey { return key }
            if case .session(let key) = route { return key }
            return nil
        }()
        guard let key else { return .page }
        let model = session(key)
        // A waiting session's answer controls come first in the GUI, as Reply does.
        if !byPointer, let model, model.surface == .gui, let ask = answerFocus(model) { return ask }
        if let remembered = focusMemory[key] {
            if case .attachedTerminal = remembered {
                if model?.panel == .terminal { return remembered }
            } else { return remembered }
        }
        guard let model else { return .composer(key) }
        return model.surface == .gui && model.hasGUI ? .composer(key) : .terminal(key)
    }

    /// The answer controls of a session waiting on you, when it shows some.
    func answerFocus(_ model: SessionModel) -> FocusTarget? {
        model.waiting && model.row?.dto.ask != nil ? .ask(model.key) : nil
    }

    /// Whether a plain key in this session's empty box may answer its request (`PlainAnswer`).
    /// Not one the pointer alone put the caret by.
    func boxAnswers(_ session: SessionModel) -> Bool {
        guard let passed, passed.key == session.key else { return true }
        return passed.asking != session.row?.asking
    }

    /// Put the keyboard where it belongs now (with a hardware keyboard only).
    func focusContent(byPointer: Bool = false) {
        guard hardwareKeyboard else { return }
        requestFocus(contentFocusTarget(byPointer: byPointer))
    }

    /// What decides where focus goes: the page, the panes and which one is focused, what's
    /// in it, the workspace and zoom.
    private struct FocusSpot: Equatable {
        let route: SceneSnapshot.Route
        let layout: LayoutNode?
        let path: LayoutNode.Path?
        let key: String?
        let zoom: Bool
    }

    private var focusSpot: FocusSpot {
        FocusSpot(route: route, layout: workspace.layout, path: workspace.focusPath, key: workspace.focusedKey ?? workspace.selected, zoom: workspace.zoom)
    }

    /// Deliberate navigation carries the keyboard with it: run `change`; if the focused pane
    /// or what it shows changed and nothing asked for focus meanwhile, the keyboard goes to the
    /// new pane's spot. A layout change also quiets hover briefly, so a pane sliding under a
    /// still pointer doesn't take the focus.
    private func following(byPointer: Bool = false, _ change: () -> Void) {
        let before = focusSpot
        let nonce = focusNonce
        change()
        let after = focusSpot
        guard after != before else { return }
        if after.layout != before.layout || after.zoom != before.zoom || after.route != before.route { suppressHover() }
        if focusNonce == nonce { focusContent(byPointer: byPointer) }
    }

    /// A pane was tapped or clicked: it's focused. If the tap didn't land in a text box or
    /// terminal of its own, the keyboard follows once the tap settles.
    func tapPane(_ path: LayoutNode.Path) async {
        guard workspace.layout?.node(at: path) != nil else { return }
        passed = nil
        workspace.focus(path)
        scheduleSave()
        await Task.yield()
        if workspace.focusPath == path, currentFocus?.sessionKey != workspace.focusedKey || workspace.chooserFocused { focusContent() }
    }

    // MARK: Hover focus

    func suppressHover(for seconds: Double = 0.35, now: Date = Date()) {
        hoverQuietUntil = now.addingTimeInterval(seconds)
    }

    /// The pointer settled over a pane: with focus-follows-pointer on, it becomes the focused
    /// pane and takes the keyboard. Never while a divider or pane is dragged, a sheet, the
    /// palette or the scratchpad is over the panes, in pane or resize mode, while maximized,
    /// or just after the layout moved under a still pointer.
    @discardableResult
    func hoverFocus(_ path: LayoutNode.Path, now: Date = Date()) -> Bool {
        guard app.preferences.focusFollowsPointer, !modalShown, sheet == nil, palette == nil, switcher == nil, !showingShortcuts,
              !workspace.dragging, !workspace.scratchVisible, workspace.submap == nil, !workspace.zoom, now >= hoverQuietUntil,
              let layout = workspace.layout, layout.node(at: path) != nil, workspace.focusPath != path else { return false }
        following(byPointer: true) { workspace.focus(path) }
        passed = workspace.focusedKey.flatMap { key in session(key)?.row?.asking.map { (key, $0) } }
        scheduleSave()
        return true
    }

    // MARK: Presented over the window

    /// A sheet, the palette, the switcher or the shortcut table is about to cover the window.
    /// Where focus stood when a modal went up: a command run from it that moved panes or pages
    /// keeps the keyboard from going back to the old spot.
    @ObservationIgnored private var spotAtModal: FocusSpot?
    /// Focus handed out as a modal closed, for a moment: see `didFocus`.
    @ObservationIgnored private var delivering: (target: FocusTarget, until: Date)?

    func modalWillPresent() {
        guard !modalShown else { return }
        modalShown = true
        focusBeforeModal = currentFocus
        nonceAtModal = focusNonce
        spotAtModal = focusSpot
    }

    /// Everything presented is gone: deliver focus asked for meanwhile, or put the keyboard
    /// back where it was.
    func modalDidDismiss() {
        guard modalShown else { return }
        modalShown = false
        defer { showHeldPanel() }
        let back = focusBeforeModal
        focusBeforeModal = nil
        defer { spotAtModal = nil }
        if let deferred = deferredFocus {
            deferredFocus = nil
            focusNonce += 1
            focusRequest = FocusRequest(target: deferred, nonce: focusNonce)
            delivering = (deferred, Date().addingTimeInterval(0.5))
        } else if focusNonce == nonceAtModal, spotAtModal == nil || spotAtModal == focusSpot, let back {
            focusNonce += 1
            focusRequest = FocusRequest(target: back, nonce: focusNonce)
        }
    }

    func toast(_ text: String, error: Bool = false, symbol: String? = nil, duration: TimeInterval? = nil, undoTitle: String? = nil, undo: (@MainActor () -> Void)? = nil) {
        // The same words don't stack: the one that's up stays up. Each undo is its own.
        if undo == nil, let up = toasts.firstIndex(where: { $0.text == text && $0.isError == error && $0.symbol == symbol && $0.undoTitle == nil }) {
            toasts[up].again += 1
            return
        }
        toastID += 1
        let id = toastID
        let effectiveUndoTitle = undo != nil ? (undoTitle ?? "Undo") : nil
        if let undo { toastUndos[id] = undo }
        toasts.append(Toast(id: id, text: text, isError: error, symbol: symbol, duration: duration, undoTitle: effectiveUndoTitle))
        if toasts.count > 4 {
            let dropped = toasts.prefix(toasts.count - 4)
            for item in dropped { toastUndos.removeValue(forKey: item.id) }
            toasts.removeFirst(toasts.count - 4)
        }
    }

    /// Consumes and invokes a toast's undo handler at most once, dismissing the toast immediately.
    @discardableResult
    func runToastUndo(_ id: Int) -> Bool {
        guard let action = toastUndos.removeValue(forKey: id) else {
            dismissToast(id)
            return false
        }
        dismissToast(id)
        action()
        return true
    }

    func dismissToast(_ id: Int) {
        toastUndos.removeValue(forKey: id)
        toasts.removeAll { $0.id == id }
    }

    // MARK: Accounts

    /// This window's host, or, once that's removed from this device, the first one left: a
    /// window on a removed host went to Setup, with hosts still paired.
    var account: AccountSession? { app.account(origin: accountOrigin) ?? app.accounts.first }
    var hub: HubStore? { account?.status == .signedIn ? account?.hub : nil }

    func useAccount(_ origin: String) {
        guard origin != accountOrigin else { return }
        // A window that was on Setup shows its first host without having been told which it is.
        // Told now, it stays as it is: only a move from one host to another closes what's open.
        if accountOrigin == nil, account?.origin == origin, sessions.values.allSatisfy({ $0.hub === hub }) {
            accountOrigin = origin
            scheduleSave()
            return
        }
        closeAllSessions()
        accountOrigin = origin
        workspace.leaveSplit()
        route = .inbox
        scheduleSave()
    }

    // MARK: Sessions on screen

    /// The model for a session shown in this window, created (and connected) on first use.
    /// What a session's host connection says in place of its status while it isn't live: the
    /// last state is all there is ("Offline"), or live updates are catching up
    /// ("Reconnecting"). Inside a session nothing said so; only the lists had the banner.
    func connectionNote(_ key: String) -> String? {
        guard let hub else { return nil }
        if let host = SessionKey(key)?.host, let peer = hub.hosts.first(where: { !$0.isSelf && $0.name == host }) {
            return peer.online ? nil : "Offline"
        }
        switch hub.phase {
        case .offline: return "Offline"
        case .polling: return "Reconnecting"
        // The hub answers, and the machine this one runs on doesn't.
        default: return hub.slot(key).row.flatMap { row in row.unavailable ? row.dto.host.map { "\($0.name) is unavailable" } : nil }
        }
    }

    func session(_ key: String) -> SessionModel? {
        if let existing = sessions[key] { return existing }
        // New session's place, before there's a session in it; a note has no host session at all.
        guard key != Self.newSessionKey, !NoteKey.isNote(key) else { return nil }
        guard let hub, let account else { return nil }
        let surface = app.services.preferences.surface(origin: account.origin, sessionKey: key) ?? .gui
        let model = SessionModel(key: key, hub: hub, outbox: app.outbox, surface: surface, composer: keptComposers.removeValue(forKey: key))
        let cacheKey = "\(key)"
        model.feedCache = SessionModel.FeedCache(
            load: { [weak account] in account?.cachedReader(SessionModel.FeedCache.Entry.self, kind: .feed, key: cacheKey) },
            store: { [weak account] entry in account?.cacheSoon(entry, kind: .feed, key: cacheKey) })
        sessions[key] = model
        Task { await model.open() }
        return model
    }

    var focusedSession: SessionModel? { workspace.focusedKey.flatMap(session) }

    /// A session's model only if this window already has it (nothing opened for asking).
    func sessionIfOpen(_ key: String) -> SessionModel? { sessions[key] }

    /// Review's model for this scene's hub, made once and kept. A page made its own when it
    /// appeared, but a Review tab first built under a closing sheet (a pull request's link,
    /// `openPull`) didn't appear: no model, so nothing the path pushed could draw, a blank page
    /// until you left and came back.
    @ObservationIgnored private var reviewModel: (hub: ObjectIdentifier, model: ReviewModel)?
    func review(for hub: HubStore) -> ReviewModel {
        if let kept = reviewModel, kept.hub == ObjectIdentifier(hub) { return kept.model }
        let model = ReviewModel(hub: hub)
        reviewModel = (ObjectIdentifier(hub), model)
        return model
    }

    /// The window's name in Stage Manager, the app switcher and the Mac's Window menu: the
    /// session in front, else the page.
    /// The project of the session the window shows (the title bar's second line, as Mail and Xcode
    /// show a document's place); empty elsewhere.
    /// Where the session in front is: its machine when it's another one, its project, its branch.
    var windowSubtitle: String { windowPlace.joined(separator: " · ") }

    /// Its parts: the host, the project, the branch.
    var windowPlace: [String] {
        let key: String?
        if workspace.layout != nil { key = workspace.focusedKey } else if case .session(let k) = route { key = k } else { key = nil }
        guard let key, noteTitle(key) == nil, let dto = hub?.row(key)?.dto else { return [] }
        return [dto.host?.name, dto.project, dto.branch, dto.limit].compactMap { $0 }.filter { !$0.isEmpty }
    }

    var windowTitle: String {
        if workspace.layout != nil {
            guard let key = workspace.focusedKey else { return "New Pane" }
            if let title = noteTitle(key) { return title }
            return hub?.row(key)?.title ?? subagentTitle(key) ?? "Session"
        }
        switch route {
        case .session(Self.newSessionKey): return "New Session"
        case .session(let key): return noteTitle(key) ?? hub?.row(key)?.title ?? subagentTitle(key) ?? hub?.history.first { $0.id == key }?.dto.title ?? "Session"
        case .inbox: return searchOpen ? "Search" : [shownInboxProject?.title ?? "Inbox", inboxFilter?.title].compactMap { $0 }.joined(separator: " · ")
        case .review: return shownStack.map { $0.layer?.title ?? $0.stack.title } ?? "Review"
        case .settings: return "Settings"
        case .worktrees: return "Worktrees"
        }
    }

    /// Disconnect sessions no longer on screen (their streams and timers stop).
    func pruneSessions() {
        var keep = Set(workspace.visibleKeys)
        // A phone's parents under the subagent on top: Back shows them as they were.
        keep.formUnion(phoneTrail)
        if case .session(let key) = route { keep.insert(key) }
        if let scratch = workspace.scratchKey, workspace.scratchVisible { keep.insert(scratch) }
        for (key, model) in sessions where !keep.contains(key) {
            model.close()
            if !model.composer.isEmpty { keptComposers[key] = model.composer }
            sessions[key] = nil
        }
    }

    /// Also on leaving signed-in (signed out, locked, removed): what was open read through a
    /// sign-in that's gone, and a transcript's stream ends for good on the host's refusal.
    /// Kept, signing back in showed every pane "Connecting…" until the app went away and came
    /// back; made again, each opens.
    func closeAllSessions() {
        for model in sessions.values { model.close() }
        sessions = [:]
        // Their words are on the host or written down here; the boxes read through a sign-in that's gone.
        keptComposers = [:]
        newSessionBox = nil
    }

    func setSurface(_ surface: SceneSnapshot.Surface, for key: String) {
        guard let model = session(key) else { return }
        model.surface = surface
        if let origin = accountOrigin { try? app.services.preferences.setSurface(surface, origin: origin, sessionKey: key) }
        scheduleSave()
    }

    // MARK: Navigation

    var sidebarOrder: [SessionRow] {
        guard hub != nil else { return [] }
        return sidebarSections.flatMap(\.rows)
    }

    /// The sidebar's blocks, in the order this device keeps.
    var sidebarSections: [SessionOrdering.Section] { sidebarSections(of: hub?.rows ?? []) }

    /// The blocks the sidebar draws: the chosen Space's alone, when one is. The switcher, the palette and the pane
    /// chooser have every session (`sidebarOrder`): what's out of the list is found there.
    var shownSidebarSections: [SessionOrdering.Section] {
        guard let hub, !narrow, let project = shownInboxProject else { return sidebarSections }
        return sidebarSections(of: hub.rows.filter { project.holds($0) })
    }

    /// The sidebar's filter (ATT-1): those alone, in every Space; each stays that was once shown, until you choose again.
    private(set) var sidebarPick: StandingPick?

    func pickInSidebar(_ standing: Standing?) {
        guard sidebarPick?.standing != standing else { return }
        sidebarPick = standing.map { StandingPick($0, among: hub?.rows ?? []) }
    }

    /// Those that have come to it since.
    func joinSidebarPick() {
        guard var next = sidebarPick, let hub else { return }
        next.join(hub.rows)
        if next != sidebarPick { sidebarPick = next }
    }

    /// What the sidebar's list has now: of `shownSidebarSections`, those of its filter. Next and previous session go through them all.
    var listedSidebarSections: [SessionOrdering.Section] {
        guard let pick = sidebarPick, !narrow else { return shownSidebarSections }
        return sidebarSections(of: shownSidebarSections.flatMap(\.rows).filter { pick.keys.contains($0.key) })
    }

    /// The Chiefs whose workers the sidebar shows; under a filter all of them, for those are what it's for.
    func sidebarTeams(in sections: [SessionOrdering.Section]) -> Set<String> {
        sidebarPick == nil ? Set(app.preferences.sidebarTeams) : Set(sections.flatMap { $0.families.workers.keys })
    }

    /// Its one block stands under no heading, and can't be folded: the list's own says the same.
    func isUnheaded(_ sections: [SessionOrdering.Section]) -> Bool {
        sections.count == 1 && (sections[0].id == InboxProject.outsideTitle || (!narrow && shownInboxProject != nil))
    }

    func sidebarSections(of rows: [SessionRow]) -> [SessionOrdering.Section] {
        guard let hub else { return [] }
        return SessionOrdering.sections(rows, multiHost: hub.multiHost, saved: app.preferences.groupOrder.saved(multiHost: hub.multiHost), sort: app.preferences.sessionSort, order: app.preferences.sessionOrder)
    }

    /// A block dragged onto another (or moved up or down a step): saved on this device.
    func moveGroup(_ id: String, to target: String, after: Bool) {
        guard let hub else { return }
        let visible = sidebarSections.map(\.id)
        var order = app.preferences.groupOrder
        let saved = order.saved(multiHost: hub.multiHost)
        order.set(SessionOrdering.saveGroupMove(visible: visible, saved: saved, from: id, to: target, after: after), multiHost: hub.multiHost)
        app.preferences.groupOrder = order
    }

    /// A block folded in the sidebar: its header stays, its rows don't.
    func isGroupCollapsed(_ id: String) -> Bool { app.preferences.collapsedGroups.contains(id) }

    /// Fold or unfold a block (its header tapped): saved on this device.
    func toggleGroup(_ id: String) {
        var folded = app.preferences.collapsedGroups
        if let at = folded.firstIndex(of: id) { folded.remove(at: at) } else { folded.append(id) }
        app.preferences.collapsedGroups = folded
    }

    func moveGroup(_ id: String, by step: Int) {
        let ids = sidebarSections.map(\.id)
        guard let at = ids.firstIndex(of: id) else { return }
        let to = at + step
        guard ids.indices.contains(to) else { return }
        moveGroup(id, to: ids[to], after: step > 0)
    }

    /// Open a session: in a split it replaces the focused pane, on a phone it pushes.
    func open(_ key: String) {
        let from = place
        defer { noteVisit(from: from) }
        overtakeRestore()
        // Made now, not when its screen first draws: the transcript, draft and queue are on
        // their way while the screen comes in. A new one says it's in focus as it opens.
        let opened = sessions[key] != nil
        let next = session(key)
        carryInbox(to: next)
        following {
            workspace.open(key)
            if workspace.layout == nil { route = .session(key) }
        }
        if opened, let hub, hub.row(key) != nil { Task { try? await hub.client(forKey: key).focus(key: key) } }
        app.didShowSessions?([key])
        pruneSessions()
        scheduleSave()
    }

    /// The Inbox beside a session stays as you go from one to the next: closed there, it's closed. A session
    /// with another panel of its own keeps that.
    private func carryInbox(to next: SessionModel?) {
        guard !narrow, workspace.layout == nil, let next, let last = workspace.selected.flatMap(sessionIfOpen), last !== next, last.panel == .inbox else { return }
        if next.panel == nil { next.panel = .inbox }
        last.panel = nil
    }

    /// The session a review names: by its uid. The key the host sends with it is its conversation's.
    func open(_ owner: StackOwner) { open(hub?.sessionKey(uid: owner.uid) ?? owner.uid) }

    // MARK: Subagents

    /// The sessions a phone has under the one on top (a parent under its subagent), kept open
    /// so Back shows them as they were. Set by the phone's navigation.
    var phoneTrail: [String] = [] {
        didSet { if phoneTrail != oldValue { pruneSessions() } }
    }
    /// Which session each subagent was opened from: on a phone it's pushed over that one, so
    /// Back returns to it.
    @ObservationIgnored private(set) var openedFrom: [String: String] = [:]
    /// Where the chip that opened a sheet is on screen (window coordinates), Subagents' or
    /// Commits': on an iPad the sheet points at it.
    @ObservationIgnored var chipAnchor: CGRect?

    /// A subagent's name, once its host has said it (its model is open).
    func subagentTitle(_ key: String) -> String? {
        guard SubagentKey.isSubagent(key) else { return nil }
        return sessions[key]?.title
    }

    /// The browser of a session's subagents.
    func showSubagents(_ key: String) {
        sheet = .subagents(key)
    }

    /// A subagent, opened from `session` (its parent, or an ancestor's browser): where a
    /// session opens, it opens, in the same presentation as any session's.
    func openSubagent(_ node: SubagentNodeDTO, from session: SessionModel) {
        let key = SubagentKey(host: session.host, ref: node.ref).description
        openedFrom[key] = session.key
        if case .subagents = sheet { sheet = nil }
        open(key)
    }

    /// The same, beside the session it was opened from.
    func openSubagentBeside(_ node: SubagentNodeDTO, from session: SessionModel) {
        let key = SubagentKey(host: session.host, ref: node.ref).description
        openedFrom[key] = session.key
        if case .subagents = sheet { sheet = nil }
        run(.openAsPane(key))
    }

    /// Where a subagent's parent opens: another subagent, or the conversation at the top, by
    /// its live window or its history entry.
    func subagentParentKey(of session: SessionModel) -> String? {
        guard let child = session.child, let tree = session.subagents.tree, let node = session.subagentNode else { return openedFrom[session.key] }
        if node.parentRef != tree.root.ref { return SubagentKey(host: child.host, ref: node.parentRef).description }
        return subagentRootKey(tree.root, host: child.host)
    }

    /// The conversation a tree hangs from, as this window opens it: its live window while it
    /// runs, else its history entry (by its conversation id), else its ref, which the host takes.
    func subagentRootKey(_ root: SubagentTreeDTO.Root, host: String?) -> String {
        if root.uid == nil, let hub, let colon = root.ref.firstIndex(of: ":") {
            let harnessId = String(root.ref[root.ref.index(after: colon)...])
            if let item = hub.history.first(where: { $0.dto.harnessId == harnessId && ($0.isLocal ? host == nil : $0.host == host) }) { return item.id }
        }
        return SubagentTree.rootKey(root, host: host)
    }

    /// Up from a subagent to its parent.
    func openSubagentParent(of session: SessionModel) {
        guard let key = subagentParentKey(of: session) else { return }
        // A parent that's a subagent too stands over what its child was opened from, so Back
        // from it still reaches the session at the top.
        if SubagentKey.isSubagent(key), openedFrom[key] == nil, let from = openedFrom[session.key], from != key { openedFrom[key] = from }
        open(key)
    }

    /// A session clicked in a list. On the Mac, ⌘-click opens it in a window of its own and
    /// ⌥-click beside the focused pane, as Claude's app does; a plain click (and anything that
    /// can't: a note in a window, a pane on a narrow screen) opens it here.
    func openClicked(_ key: String) {
        let held = app.clickModifiers?() ?? []
        if held.contains(.command), openWindow != nil, hub?.row(key) != nil {
            openInNewWindow(key)
        } else if held.contains(.option), !narrow {
            run(.openAsPane(key))
        } else {
            open(key)
        }
    }

    /// A session in a window of its own, beside this one.
    func openInNewWindow(_ key: String) {
        guard let row = hub?.row(key) else { return }
        openWindow?(.session(host: row.isLocal ? nil : row.host, uid: row.uid), account?.origin)
    }

    /// A page (Inbox, History, Review…): leaves the split.
    func show(_ page: SceneSnapshot.Route) {
        let from = place
        defer { noteVisit(from: from) }
        overtakeRestore()
        workspace.leaveSplit()
        route = page
        pruneSessions()
        scheduleSave()
    }

    /// The Inbox by name. On a Mac the search is a page of its own, so it doesn't stand in its place.
    func showInbox() {
        #if targetEnvironment(macCatalyst)
        searchOpen = false
        #endif
        show(.inbox)
    }

    /// The question the Inbox opens at, by its run, until it has.
    var inboxGoesTo: String?

    /// The Inbox at one question: every Space's, and not its search or its notes, so it's there.
    func showInbox(at run: String?) {
        inboxProject = nil
        inboxShowsNotes = false
        searchOpen = false
        inboxGoesTo = run
        showInbox()
    }

    /// Back from a session on a phone.
    func closeSession() {
        workspace.open(nil)
        if case .session = route { route = .inbox }
        pruneSessions()
        scheduleSave()
    }

    func openReview(_ target: ReviewRoute) { show(.review(target)) }

    /// The stack a Mac's window is on, once it's read, and its layer; none on the list of stacks.
    var shownStack: (stack: ReviewStack, layer: Layer?)? {
        guard workspace.layout == nil, case .review(let target) = route, let id = target.stack, let hub else { return nil }
        let model = review(for: hub)
        guard let stack = model.stack, stack.id == id else { return nil }
        return (stack, reviewAbout ? nil : model.layer)
    }

    /// The stack's details are up rather than one of its layers (the Mac's rail).
    var reviewAbout = false
    /// What an iPad's list of a stack's layers does with a plain key, while it has the page to itself.
    @ObservationIgnored var stackListKeys: ((KeyPress) -> Bool)?
    /// One of the stack's own actions, asked for from the window's bar: the page opens it, once.
    enum ReviewAsk { case reviewer, merge, manage }
    var reviewAsked: ReviewAsk?

    /// Review's Start a Review, asked for from the window's bar or a menu: the page opens it, once.
    var reviewStartAsked = false
    func startReview() {
        if route != .review(ReviewRoute()) { show(.review(ReviewRoute())) }
        reviewStartAsked = true
    }

    /// A review from the session in front: on a phone, a layer is pushed over it (Back comes
    /// back to it); anywhere else, Review's page.
    func openReview(fromSession target: ReviewRoute) {
        if narrow, target.pr != nil, case .session = route, workspace.layout == nil {
            reviewOverSession = target
        } else {
            openReview(target)
        }
    }

    /// The session uid currently resolving or starting a review from its header/menu.
    var openingReviewForSession: String?

    /// Jumps straight from a session to its linked review, or starts & links one if it has an open PR/stack.
    @discardableResult
    func openReview(forSession uid: String, branch: String?, project: String?) async -> Bool {
        guard let hub else { return false }
        if let match = hub.reviewLink(for: uid, branch: branch, project: project) {
            openReview(fromSession: ReviewRoute(stack: match.stackId, pr: match.pr))
            return true
        }
        guard openingReviewForSession != uid else { return false }
        openingReviewForSession = uid
        defer { if openingReviewForSession == uid { openingReviewForSession = nil } }
        do {
            let res = try await ReviewAPI(api: hub.api).openForSession(uid)
            openReview(fromSession: ReviewRoute(stack: res.stack.id, pr: res.pr))
            if res.created { toast("Started review for this session") }
            return true
        } catch {
            let msg = APIError.wrap(error).message
            if msg.localizedCaseInsensitiveContains("no open pull request") {
                toast("No open pull request for this session yet")
            } else {
                toast("Couldn’t open review: \(msg)")
            }
            return false
        }
    }

    /// A link to a pull request: its review on the hub, the stack it's in or one started from its
    /// chain (`reviewLinks`). `from`: the hub's session the link was in.
    func openPull(_ pull: PullRef, from uid: String?) async {
        guard let hub else { return }
        // A layer in review now: the live state says which stack, so it opens at once.
        if let known = hub.review?.branches.first(where: { $0.repo.lowercased() == pull.repo.lowercased() && $0.pr == pull.number }) {
            openReview(fromSession: ReviewRoute(stack: known.stackId, pr: known.pr))
            return
        }
        // Else the host finds its review (one that's done, in a moment) or starts one, which
        // takes GitHub a few seconds: only then a sheet says so (`CreatingReviewSheet`), and
        // opens the layer when it's ready. Back to the session meanwhile, a toast says when it
        // is, with the way there. Shown at once, it flashed up over every review already there.
        creatingReview = CreatingReview(pull: pull)
        let telling = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(600))
            guard !Task.isCancelled, let self, creatingReview?.pull == pull, sheet == nil else { return }
            creatingReview?.told = true
            sheet = .creatingReview(pull)
        }
        defer { telling.cancel() }
        do {
            let res = try await ReviewAPI(api: hub.api).openPull(repo: pull.repo, pr: pull.number, from: uid)
            let made = ReviewRoute(stack: res.stack.id, pr: res.pr)
            guard let creating = creatingReview, creating.pull == pull else { return }
            creatingReview = nil
            if sheet == .creatingReview(pull) {
                sheet = nil
                openReview(fromSession: made)
            } else if !creating.told {
                // Answered before the sheet came up: straight there.
                openReview(fromSession: made)
            } else {
                toast("Review of \(pull.label) is ready", symbol: "checkmark.circle", duration: 12, undoTitle: "Open") { [weak self] in self?.openReview(fromSession: made) }
            }
        } catch {
            let message = APIError.wrap(error).message
            guard creatingReview?.pull == pull else { return }
            if sheet == .creatingReview(pull) {
                creatingReview?.failure = message
            } else {
                creatingReview = nil
                toast("Couldn’t create the review of \(pull.label): \(message)", error: true)
            }
        }
    }

    /// A review being started from a pull request's link (`openPull`), while its sheet or a
    /// toast still has something to say about it.
    struct CreatingReview: Equatable {
        let pull: PullRef
        var failure: String?
        /// Its sheet came up (the host took a while).
        var told = false
    }
    var creatingReview: CreatingReview?

    private static func reviewPath(to target: ReviewRoute) -> [ReviewRoute] {
        guard let stack = target.stack else { return [] }
        return [ReviewRoute(stack: stack)] + (target.pr == nil ? [] : [ReviewRoute(stack: stack, pr: target.pr)])
    }

    /// Where a phone's tab opens to: Review's keeps the stack or layer you left it on.
    func tabRoute(_ page: SceneSnapshot.Route) -> SceneSnapshot.Route {
        guard case .review = page else { return page }
        return .review(reviewPath.last ?? ReviewRoute())
    }

    // MARK: Restoration

    func snapshot() -> SceneSnapshot {
        var placement: SceneSnapshot.SessionPlacement?
        let key: String? = {
            if case .session(let k) = route { return k }
            return workspace.focusedKey
        }()
        if let key, let model = sessions[key] {
            placement = SceneSnapshot.SessionPlacement(key: key, surface: model.chosenSurface, panel: model.panel, scroll: scrollAnchors[key], composerFocused: composerFocused == key)
        } else if let key {
            placement = SceneSnapshot.SessionPlacement(key: key, surface: .gui)
        }
        return SceneSnapshot(
            sceneID: sceneID, hostOrigin: accountOrigin, route: route, session: placement, workspaces: workspace.journalSpaces,
            focusedPane: workspace.focusPath, maximized: workspace.zoom, sidebarVisible: workspace.sidebarVisible,
            // Words left in a search put away (a phone's other tab chosen) don't bring it back on launch.
            scratchpadVisible: workspace.scratchVisible, search: searchOpen ? search : search.map { var put = $0; put.q = ""; return put }, inboxProject: inboxProject,
            panelWidth: workspace.panelWidth == SidePanel.standard ? nil : workspace.panelWidth
        )
    }

    /// Where each session's transcript was scrolled, reported by the view.
    var scrollAnchors: [String: SceneSnapshot.ScrollAnchor] {
        get { access(keyPath: \.scrollAnchors); return anchors }
        set { withMutation(keyPath: \.scrollAnchors) { anchors = newValue } }
    }
    @ObservationIgnored private var anchors: [String: SceneSnapshot.ScrollAnchor] = [:]

    /// Set from the transcript's layout, so nothing observed is read here (setting it through its key reads it):
    /// UIKit would lay the transcript out again for every place it tells, another session's too.
    /// `resting`: how far into the message it is counts too, not only which message.
    func keepScroll(_ anchor: SceneSnapshot.ScrollAnchor, for key: String, resting: Bool) {
        let was = anchors[key]
        guard resting ? was != anchor : was?.seq != anchor.seq else { return }
        withMutation(keyPath: \.scrollAnchors) { anchors[key] = anchor }
    }
    /// The session whose composer has the keyboard, reported by the view.
    var composerFocused: String?

    /// Load this window's journal (or the newest window's, for a brand-new one, when
    /// `copyingNewest`) and apply it once the host's state arrives.
    func restore(copyingNewest: Bool = true) {
        let journal = app.services.scenes
        #if DEBUG
        // UI tours start every window from scratch (TourUITests passes it).
        if ProcessInfo.processInfo.arguments.contains("-AHFreshWindow") {
            restored = true
            return
        }
        #endif
        let stored = (try? journal.load(sceneID: sceneID)) ?? (copyingNewest ? (try? journal.mostRecent()) : nil).flatMap { latest -> SceneSnapshot? in
            var copy = latest
            copy.sceneID = sceneID
            return copy
        }
        guard let stored else {
            // With no host yet the window's root is setup itself; no sheet on top of it.
            restored = true
            return
        }
        if let origin = stored.hostOrigin, app.account(origin: origin) != nil { accountOrigin = origin }
        search = stored.search
        inboxProject = stored.inboxProject
        // A window put away mid-search comes back to it.
        searchOpen = !(stored.search?.q.trimmingCharacters(in: .whitespaces).isEmpty ?? true)
        pendingRestore = stored
        reconcileIfReady()
    }

    /// Called whenever the host's state changes: applies a pending restore once there is state.
    func reconcileIfReady() {
        watchSessionsIfNeeded()
        guard let pending = pendingRestore, let hub else { return }
        // Notes are on this device: a window of notes (and pages) comes back without the host.
        // One with sessions too waits for the host, unless it can't be reached: then it comes
        // back as it was (the sessions as last known, none taken for gone on stale word), so
        // the notes in it are there offline.
        var offline = false
        if case .offline = hub.phase { offline = true }
        let provisional = hub.hub.state == nil && !Self.onlyNotes(pending)
        guard hub.hub.state != nil || Self.onlyNotes(pending) || (offline && Self.hasNotes(pending)) else { return }
        pendingRestore = nil
        let notes = app.notes
        let outcome = RestorationReconciler.reconcile(pending) { key in
            // A subagent is its host's to say: kept, and its screen says what the host knows.
            if SubagentKey.isSubagent(key) { return .live }
            guard NoteKey.isNote(key) else {
                let presence = hub.presence(of: key)
                if provisional, case .gone = presence { return .live }
                return presence
            }
            return NoteKey.id(notes.current(key)).flatMap { notes.note($0) } != nil ? .live : .gone
        }
        let snapshot = outcome.snapshot
        route = snapshot.route
        workspace.restore(snapshot)
        if let placement = snapshot.session, let model = session(placement.key) {
            model.surface = placement.surface
            model.panel = placement.panel
            if let scroll = placement.scroll { scrollAnchors[placement.key] = scroll }
            if placement.composerFocused { requestFocus(.composer(placement.key)) }
        }
        for notice in outcome.notices { toast(notice) }
        restored = true
        pruneSessions()
        if let place = pendingPlace {
            pendingPlace = nil
            go(place)
        }
    }

    var isRestored: Bool { restored }

    /// You went somewhere before the restore could apply (the host out of reach at launch,
    /// the cached list in front of you): where you went wins. Applied later, it took the
    /// window back to where it had been, and nothing was saved until then.
    private func overtakeRestore() {
        guard !restored, pendingRestore != nil else { return }
        pendingRestore = nil
        restored = true
    }

    /// Write the journal soon (coalesces a burst of changes); `now` on backgrounding.
    func scheduleSave(now: Bool = false) {
        guard restored else { return }
        saveTask?.cancel()
        let snapshot = snapshot()
        let journal = app.services.scenes
        if now {
            Self.journaling.sync { try? journal.save(snapshot) }
            return
        }
        saveTask = Task {
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled else { return }
            // Off the main thread: the database takes one write at a time, and one of a
            // transcript's sealed pages (megabytes) held a save here, and the scroll or
            // keyboard it was saving for, until it was done.
            Self.journaling.async { try? journal.save(snapshot) }
        }
    }

    /// Every window's journal writes, in the order asked.
    private static let journaling = DispatchQueue(label: "dev.ealush.ah.native.scene-journal", qos: .utility)

    /// This window is in the background (another of the app's may not be).
    private(set) var inBackground = false

    /// Done once every session here has stopped reading and saved its draft.
    @discardableResult
    func didEnterBackground() -> Task<Void, Never> {
        inBackground = true
        // Every note's text on disk before the app can be suspended (not on a timer).
        notes.flush()
        scheduleSave(now: true)
        hub?.saveCache(force: true)
        let leaving = sessions.values.map { model in Task { await model.background() } }
        return Task { for task in leaving { await task.value } }
    }

    func willEnterForeground() {
        inBackground = false
        for model in sessions.values { Task { await model.foreground() } }
    }

    // MARK: Keyboard

    /// A hardware key press from wherever focus is. True when a command took it.
    func handle(_ press: KeyPress, scope: KeyScope, field: FieldState = FieldState()) -> Bool {
        let scope = effectiveScope(scope)
        // Esc closes a sheet even when nothing in it has the keyboard (its Cancel button's
        // shortcut only answers from inside it).
        if modalShown, sheet != nil, pendingChord == nil, press.key == "Escape", press.modifiers.isEmpty {
            sheet = nil
            return true
        }
        if let lead = pendingChord, scope != .ask, let next = press.chord {
            finishChord(lead, next, scope: scope)
            return true
        }
        if workspace.submap != nil, scope != .ask {
            following {
                switch workspace.submapKey(press.key ?? "", shift: press.modifiers.contains(.shift), alt: press.modifiers.contains(.option)) {
                case .handled, .left: break
                case .run(let id): perform(id)
                case .present(let what): present(what)
                }
            }
            scheduleSave()
            return true
        }
        guard let chord = press.chord else { return false }
        if let id = CommandMatcher.match(chord, scope: scope, bindings: app.keyBindings, field: field), isAvailable(id) {
            perform(id)
            SpentKey.shared.acted()
            return true
        }
        if CommandMatcher.startsSequence(chord, scope: scope, bindings: app.keyBindings) {
            beginChord(chord)
            return true
        }
        return scope == .app && press.modifiers.isEmpty && !modalShown && stackListKeys?(press) == true
    }

    /// The first key of a two-key chord: wait (with a legend of what can follow) up to 2 s.
    func beginChord(_ lead: Chord) {
        pendingChord = lead
        whichKey = CommandMatcher.continuations(after: lead, active: isAvailable, bindings: app.keyBindings)
        chordTimeout?.cancel()
        chordTimeout = Task { [weak self] in
            try? await Task.sleep(for: .seconds(2))
            guard !Task.isCancelled, let self, self.pendingChord == lead else { return }
            self.pendingChord = nil
            self.whichKey = []
        }
    }

    /// The second key: run what the pair means, or say it means nothing. Escape cancels.
    private func finishChord(_ lead: Chord, _ next: Chord, scope: KeyScope) {
        pendingChord = nil
        whichKey = []
        chordTimeout?.cancel()
        guard next.key != "Escape" else { return }
        if let id = CommandMatcher.completeSequence(lead, next, scope: scope, bindings: app.keyBindings), isAvailable(id) {
            perform(id)
            SpentKey.shared.acted()
        } else {
            toast("\(lead.followed(by: next).formatted()) isn’t a shortcut")
        }
    }

    /// A menu-bar key command fired. While a two-key chord waits, its key is the second key.
    func runMenuCommand(_ id: CommandID, chord: Chord?) {
        if let lead = pendingChord, let chord {
            finishChord(lead, chord, scope: keyScope)
            return
        }
        perform(id)
        SpentKey.shared.acted()
    }

    /// Held modifiers: what one more key does here (which-key).
    func updateWhichKey(ctrl: Bool, alt: Bool, shift: Bool, meta: Bool) {
        let modifiers = [ctrl, alt, shift, meta].filter { $0 }.count
        whichKey = modifiers >= 2 ? CommandMatcher.whichKey(ctrl: ctrl, alt: alt, shift: shift, meta: meta, active: isAvailable, bindings: app.keyBindings) : []
    }

    private func present(_ what: WorkspaceModel.Presentation) {
        switch what {
        case .openTileSwitcher: switcher = SwitcherState(asTile: true)
        case .newSession: beginNewSession(NewSessionContext())
        case .scratchpad: Task { await toggleScratchpad() }
        }
    }

    // MARK: Commands

    /// Commands that write to the session or carry its conversation on elsewhere.
    static let writesToSession: Set<String> = ["reply", "copy-attach", "fork", "send-to", "continue-in", "move-machine", "conversation-lineage", "toggle-view", "send-now", "clear-queue", "pick-model", "pick-effort", "interrupt", "approve", "deny"]

    /// Whether a command can run right now in this window (the palette lists only these).
    func isAvailable(_ id: CommandID) -> Bool {
        // The app's text size is this device's, with or without a host.
        switch id.rawValue {
        case "text-bigger": return app.preferences.appTextSize < DevicePreferences.appTextSizes.upperBound
        case "text-smaller": return app.preferences.appTextSize > DevicePreferences.appTextSizes.lowerBound
        case "text-reset": return app.preferences.appTextSize != 0
        default: break
        }
        // A link names its own host: it can open before this window has one.
        guard hub != nil else { return ["go-settings", "show-shortcuts", "command-palette", "open-link"].contains(id.rawValue) }
        let ws = workspace
        let s = focusedSession
        let row = s?.row
        let live = row != nil
        // As the screen shows it: held through a scan that missed the agent.
        let agent = s.map { $0.isLive && !$0.isShell } ?? false
        let gui = s?.surface == .gui && (s?.hasGUI ?? false)
        if let answer = noteAvailability(id) { return answer }
        // Read only: nothing is sent to a subagent, and its conversation is its parent agent's to carry on.
        if s?.isSubagent == true, Self.writesToSession.contains(id.rawValue) { return false }
        if id.rawValue.hasPrefix("panel-"), let panel = SceneSnapshot.Panel(rawValue: String(id.rawValue.dropFirst(6))) {
            return s.map { SceneSnapshot.Panel.offered($0, narrow: narrow).contains(panel) } ?? false
        }
        switch id.rawValue {
        case "go-to-session", "focus-follows-pointer": return true
        case "new-window": return openWindow != nil
        case "open-in-new-window": return openWindow != nil && live
        case "split-left", "split-above": return !narrow && (ws.focusedKey != nil || ws.chooserFocused)
        case "balance-panes", "focus-pane-next", "focus-pane-prev", "swap-pane-left", "swap-pane-right", "swap-pane-up", "swap-pane-down": return ws.splitOpen
        case "command-palette", "switcher", "new-session", "new-project", "cycle-prev", "cycle-next", "go-inbox", "go-review",
             "go-search", "go-settings", "worktrees", "show-shortcuts", "reload-page", "focus-sidebar", "scratchpad":
            return true
        case "reopen-closed": return canReopenClosed
        case "find": return true
        case "find-next", "find-prev": return !(s?.find?.matches.isEmpty ?? true)
        case "go-back": return history.canGoBack
        case "go-forward": return history.canGoForward
        case "go-jobs": return hub?.jobs != nil
        case "go-usage": return hub?.shownState?.supports("usage") == true
        case "toggle-sidebar": return !narrow
        case "focus-main", "reply", "session-menu", "toggle-panel": return s != nil
        // `ah attach` is this machine's own tmux.
        case "copy-attach": return s?.reach.isHere == true
        case "copy-link", "share-link": return accountOrigin != nil
        case "open-link": return true
        case "focus-pane-left", "focus-pane-right", "focus-pane-up", "focus-pane-down", "move-pane-left", "move-pane-right", "move-pane-up", "move-pane-down", "toggle-split":
            return ws.splitOpen
        case "exit-split": return ws.layout != nil
        case "split-right", "split-below": return !narrow && (ws.focusedKey != nil || ws.chooserFocused)
        case "close-pane": return ws.layout != nil || ws.selected != nil
        case "replace-pane": return ws.focusedKey != nil
        case "open-in-pane": return !narrow && (ws.selected != nil || ws.layout != nil)
        case "resize-left", "resize-right", "resize-mode": return ws.selected != nil || ws.splitOpen
        case "resize-up", "resize-down": return ws.splitOpen
        case "pane-mode": return ws.selected != nil || ws.layout != nil
        case "maximize-pane": return ws.splitOpen && !narrow
        case "toggle-view": return live && (s?.hasGUI ?? false) && !(s?.isShell ?? true)
        case "toggle-steps", "copy-last", "jump-latest", "browse-messages": return gui
        case "approve", "deny": return row?.dto.answerable == true && row?.dto.status == .waiting
        case "interrupt": return row?.dto.status == .busy
        case "send-now": return !(s?.queue.items.isEmpty ?? true) || (row?.dto.queued ?? 0) > 0
        case "clear-queue": return (row?.dto.queued ?? 0) > 0 || !(s?.queue.items.isEmpty ?? true)
        case "pick-model", "pick-effort": return live && agent
        case "switch-branch": return row?.dto.branch != nil && s?.reach.actions == true
        case "rename": return live || focusedNoteID != nil
        case "pin", "terminate", "scrollback": return live
        case "fork": return s?.reach.actions == true && (agent || (s?.history != nil && s?.isShell == false))
        case "send-to": return s.map { $0.isLive && $0.hasGUI } ?? false
        case "open-in-review": return row?.dto.branch != nil && (s.map(reviewable) ?? false)
        case "attach-files": return gui && live && !(s?.isShell ?? true) && s?.reach.files == true
        case "dictate": return gui && live && !(s?.isShell ?? true)
        case "continue-in": return s.map { $0.hasGUI && !$0.isShell && $0.reach.actions } ?? false
        case "move-machine": return s.map(canMove) ?? false
        case "conversation-lineage": return s.map { !$0.isShell && portable($0) } ?? false
        case "session-usage": return s.map { usage($0) } ?? false
        case "reveal-in-finder", "open-in-terminal": return localFolder != nil
        case "toggle-keys": return s?.surface == .terminal || s?.panel == .terminal
        case "terminal-text-bigger", "terminal-text-smaller", "terminal-text-reset": return s?.surface == .terminal || s?.panel == .terminal || workspace.scratchVisible
        default: return false
        }
    }

    /// A menu key command may run: the command is available and, for a key press, its chord
    /// means this command where the keyboard is now (a menu click passes no chord).
    func allowsMenuCommand(_ id: CommandID, chord: Chord?) -> Bool {
        if pendingChord != nil, chord != nil { return true }
        guard isAvailable(id) else { return false }
        guard let chord else {
            // Chosen from the menu bar: behind a sheet, only what works over one.
            return !modalShown || CommandCatalog.all.first { $0.id == id }?.scopes.contains(.dialog) == true
        }
        return CommandMatcher.match(chord, scope: effectiveScope(keyScope), bindings: app.keyBindings, field: fieldState) == id
    }

    /// Behind a sheet, the palette or the switcher, a key reaches only the commands that work
    /// over a dialog (the switcher, Settings): a page must not change under an open sheet.
    private func effectiveScope(_ scope: KeyScope) -> KeyScope {
        modalShown && scope != .ask ? .dialog : scope
    }

    /// Run a command: the same path for its key, the palette, the menu bar, a pane's menu
    /// and any button for it. The keyboard follows wherever it moves the focus.
    func perform(_ id: CommandID) {
        guard isAvailable(id) else { return }
        following { execute(id) }
        scheduleSave()
    }

    private func execute(_ id: CommandID) {
        if executeNote(id) { return }
        let s = focusedSession
        let key = workspace.focusedKey
        switch id.rawValue {
        case "command-palette": palette = palette == nil ? PaletteState() : nil
        case "go-to-session": palette = PaletteState(path: ["go", "sessions"])
        case "new-window": openWindow?(nil, account?.origin)
        case "open-in-new-window": if let key { openInNewWindow(key) }
        case "copy-link": copyLink(to: place)
        case "share-link": shareLink(to: place)
        case "open-link":
            guard let text = pasteboard(), let link = AppLink(text: text) else {
                toast("There’s no link on the clipboard", error: true)
                return
            }
            follow(link)
        case "split-left":
            workspace.split(.horizontal, before: true)
            syncRouteToWorkspace()
        case "split-above":
            workspace.split(.vertical, before: true)
            syncRouteToWorkspace()
        case "balance-panes": workspace.balance()
        case "swap-pane-left": workspace.swapPane(.left)
        case "swap-pane-right": workspace.swapPane(.right)
        case "swap-pane-up": workspace.swapPane(.up)
        case "swap-pane-down": workspace.swapPane(.down)
        case "focus-pane-next": workspace.cycleFocus(1)
        case "focus-pane-prev": workspace.cycleFocus(-1)
        case "focus-follows-pointer":
            app.preferences.focusFollowsPointer.toggle()
            toast(app.preferences.focusFollowsPointer ? "Focus follows the pointer" : "Focus stays until you click")
        case "switcher": switcher = switcher == nil ? SwitcherState() : nil
        // From an Inbox narrowed to one project, in that project; else beside the focused session.
        case "new-session": beginNewSession(inboxNewSession ?? NewSessionContext(cwd: s?.row?.dto.projectPath, host: s?.row.map { $0.isLocal ? nil : $0.host } ?? nil))
        case "new-project": sheet = Self.newSpaceSheet(on: hub?.state(host: nil))
        case "toggle-sidebar": workspace.sidebarVisible.toggle()
        case "cycle-prev": cycle(-1)
        case "cycle-next": cycle(1)
        case "go-inbox": showInbox()
        case "go-review": show(.review(ReviewRoute()))
        case "go-search": openSearch()
        case "reopen-closed": reopenClosed()
        case "find": findInConversation()
        case "find-next": stepFind(1)
        case "find-prev": stepFind(-1)
        case "text-bigger", "text-smaller", "text-reset":
            let step = id.rawValue == "text-reset" ? 0 : app.preferences.appTextSize + (id.rawValue == "text-bigger" ? 1 : -1)
            app.preferences.appTextSize = min(DevicePreferences.appTextSizes.upperBound, max(DevicePreferences.appTextSizes.lowerBound, step))
        case "go-back": goBack()
        case "go-forward": goForward()
        case "go-settings": sheet = .settings(nil)
        case "worktrees": sheet = .worktrees
        case "go-jobs": sheet = .jobs
        case "go-usage": sheet = .usage
        case "show-shortcuts": showingShortcuts = true
        case "reload-page":
            app.resyncAll()
            for model in sessions.values { Task { await model.foreground(reconnect: true) } }
            toast("Reconnecting…")
        case "focus-sidebar":
            // A phone's session list is its Inbox.
            if narrow { show(.inbox) } else { workspace.sidebarVisible = true }
            requestFocus(.sidebar)
        case "focus-main":
            guard let s else { return }
            requestFocus(s.surface == .gui && s.hasGUI ? .composer(s.key) : .terminal(s.key))
        case "reply":
            // Waiting on you: its answer controls first (digits pick), else the input.
            guard let s else { return }
            requestFocus(answerFocus(s) ?? (s.surface == .gui && s.hasGUI ? .composer(s.key) : .terminal(s.key)))
        case "focus-pane-left": workspace.focusPane(.left)
        case "focus-pane-right": workspace.focusPane(.right)
        case "focus-pane-up": workspace.focusPane(.up)
        case "focus-pane-down": workspace.focusPane(.down)
        case "move-pane-left": workspace.movePane(.left)
        case "move-pane-right": workspace.movePane(.right)
        case "move-pane-up": workspace.movePane(.up)
        case "move-pane-down": workspace.movePane(.down)
        case "toggle-split": workspace.flip()
        case "exit-split":
            workspace.exitSplit()
            syncRouteToWorkspace()
        case "split-right":
            workspace.split(.horizontal)
            syncRouteToWorkspace()
        case "split-below":
            workspace.split(.vertical)
            syncRouteToWorkspace()
        case "close-pane":
            if workspace.layout != nil { workspace.closePane() } else { workspace.open(nil) }
            syncRouteToWorkspace()
            pruneSessions()
        case "replace-pane":
            if workspace.layout != nil { workspace.replaceWithChooser() } else { switcher = SwitcherState() }
        case "open-in-pane": switcher = SwitcherState(asTile: true)
        case "resize-left": nudge(.left)
        case "resize-right": nudge(.right)
        case "resize-up": nudge(.up)
        case "resize-down": nudge(.down)
        case "resize-mode": workspace.submap = .resize
        case "pane-mode": workspace.submap = .pane
        case "maximize-pane": workspace.zoom.toggle()
        case "scratchpad": Task { await toggleScratchpad() }
        case "toggle-view":
            guard let s, let key else { return }
            setSurface(s.surface == .gui ? .terminal : .gui, for: key)
            requestFocus(s.surface == .gui ? .composer(key) : .terminal(key))
        // In focus mode, this session's steps shown or not; otherwise every transcript's folded.
        case "toggle-steps":
            if app.preferences.focusMode, let session = focusedSession { session.stepsShown.toggle() } else { app.preferences.stepsHidden.toggle() }
        case "toggle-panel":
            guard let s else { return }
            togglePanel(of: s)
        case "approve", "deny":
            // From the menu bar and the palette too: only to a request in sight, else it's that which comes.
            guard let s else { return }
            switch s.answersFromHere(yes: id == "approve") {
            case .answers:
                let prompt = s.row?.dto.askId
                Task { await s.answer(approve: id == "approve", prompt: prompt) }
            case .calls: showRequest(of: s)
            case .waits: break
            }
        case "interrupt": Task { await s?.interrupt() }
        case "send-now": _ = s?.sendNextNow()
        case "clear-queue": Task { await s?.clearQueue() }
        case "pick-model":
            guard let s, let key else { return }
            if s.surface == .gui && s.hasGUI { sheet = .modelPicker(key) } else { Task { _ = await s.apply(.terminalPicker(.model)) } }
        case "pick-effort":
            guard let s, let key else { return }
            if s.surface == .gui && s.hasGUI { sheet = .effortPicker(key) } else { Task { _ = await s.apply(.terminalPicker(.effort)) } }
        case "copy-last":
            guard let s else { return }
            Task {
                let text = await s.lastReply()
                if text.isEmpty { toast("No reply to copy yet") } else {
                    clipboard(text)
                    toast("Copied the last reply")
                }
            }
        case "jump-latest": if let key { requestFocus(.latest(key)) }
        case "browse-messages": if let key { requestFocus(.messages(key)) }
        case "switch-branch": if let key { sheet = .branch(key) }
        case "rename":
            if let id = focusedNoteID {
                renamingNote = id
                return
            }
            guard let s, let key else { return }
            s.renaming = s.title
            requestFocus(.rename(key))
        case "fork": if let key { sheet = .fork(key) }
        case "send-to": if let key { sheet = .sendTo(key) }
        case "open-in-review":
            guard let s, let row = s.row else { return }
            Task { if await openReview(forSession: s.ref, branch: row.dto.branch, project: row.dto.project) == false, SceneSnapshot.Panel.stack.applies(to: s) { s.panel = .stack } }
        case "dictate":
            guard let s else { return }
            requestFocus(.composer(s.key))
            Task { await s.dictation.toggle(into: s.composer) }
        case "attach-files":
            guard let s else { return }
            requestFocus(.composer(s.key))
            s.composer.attachFilesRequest += 1
        case "continue-in": if let key { sheet = .continueIn(key: key, preset: nil) }
        case "move-machine": if let key { sheet = .move(key) }
        case "conversation-lineage": if let key { sheet = .lineage(key) }
        case "session-usage": if let key { sheet = .sessionUsage(key) }
        case "pin": Task { await s?.togglePin() }
        case "reveal-in-finder": if let folder = localFolder { app.openFolder?(folder, .finder) }
        case "open-in-terminal": if let folder = localFolder { app.openFolder?(folder, .terminal) }
        case "panel-inbox": togglePanel(.inbox)
        case "panel-diff": togglePanel(.diff)
        case "panel-files": togglePanel(.files)
        case "panel-chat": togglePanel(.chat)
        case "panel-queue": togglePanel(.queue)
        case "panel-snapshots": togglePanel(.snapshots)
        case "panel-preview": togglePanel(.preview)
        case "panel-stack": togglePanel(.stack)
        case "panel-terminal": togglePanel(.terminal)
        case "session-menu": if let key { sheet = .sessionMenu(key) }
        case "scrollback":
            guard let s, let key else { return }
            Task { if let text = await s.scrollback() { sheet = .scrollback(key: key, text: text) } }
        case "copy-attach":
            guard let s else { return }
            clipboard(s.attachCommand)
            toast("Copied “\(s.attachCommand)”")
        case "toggle-keys": app.preferences.keyBar = app.preferences.showsKeyBar(hardwareKeyboard: hardwareKeyboard) ? .off : .on
        case "terminal-text-bigger": app.preferences.terminalFontSize = TerminalTextSize.step(app.preferences.terminalFontSize, by: 1)
        case "terminal-text-smaller": app.preferences.terminalFontSize = TerminalTextSize.step(app.preferences.terminalFontSize, by: -1)
        case "terminal-text-reset": app.preferences.terminalFontSize = TerminalTextSize.standard
        case "terminate": if let key { sheet = .confirmTerminate(key) }
        default: break
        }
    }

    @ObservationIgnored private var lastPanel: [String: SceneSnapshot.Panel] = [:]

    /// The panel that's on screen: a window drawn in to a phone's width keeps the Inbox for when it's wide again.
    func shownPanel(of session: SessionModel) -> SceneSnapshot.Panel? {
        session.panel.flatMap { narrow && $0 == .inbox ? nil : $0 }
    }

    /// How many others need you, in the chosen Space or anywhere: beside an open session, on the Inbox's tab.
    func needsBeside(_ session: SessionModel) -> Int { narrow ? 0 : hub?.needs(beside: session.key, in: shownInboxProject).count ?? 0 }

    /// Opens the panel where it was, or puts it away.
    func togglePanel(of session: SessionModel) {
        let offered = SceneSnapshot.Panel.offered(session, narrow: narrow)
        guard let shown = shownPanel(of: session) else {
            session.panel = lastPanel[session.key].flatMap { offered.contains($0) ? $0 : nil } ?? (offered.contains(.diff) ? .diff : offered.first)
            return
        }
        lastPanel[session.key] = shown
        session.panel = nil
    }

    private func togglePanel(_ panel: SceneSnapshot.Panel) {
        guard let s = focusedSession else { return }
        s.panel = s.panel == panel ? nil : panel
        if s.panel != nil { lastPanel[s.key] = panel }
    }

    /// With no split, a nudge resizes the side panel (a positive delta narrows it).
    private func nudge(_ dir: LayoutNode.Move) {
        if let delta = workspace.nudge(dir) { workspace.panelWidth = SidePanel.clamped(workspace.panelWidth - delta) }
    }

    /// What next and previous session go through: the sessions as the sidebar has them, then the
    /// notes (newest first, as the switcher lists them).
    var cycleOrder: [String] { shownSidebarSections.flatMap(\.rows).map(\.key) + sidebarNotes.map(\.key) }

    /// The notes the sidebar draws: the chosen Space's, when one is.
    var sidebarNotes: [NotesModel.Summary] {
        guard let hub, !narrow, let project = shownInboxProject else { return notes.summaries }
        return hub.notes(notes.summaries, in: project)
    }

    private func cycle(_ direction: Int) {
        let keys = cycleOrder
        let before = workspace.focusedKey
        workspace.cycle(keys, direction)
        if workspace.layout == nil, let key = workspace.selected, key != before { route = .session(key) }
        pruneSessions()
    }

    /// After a workspace change, the route follows what the window shows.
    private func syncRouteToWorkspace() {
        if workspace.layout != nil { return }
        if let key = workspace.selected { route = .session(key) } else if case .session = route { route = .inbox }
        pruneSessions()
    }

    // MARK: Scratchpad

    @ObservationIgnored private var scratchAttempt = LaunchAttempt()

    /// One shell of its own, floating over everything; it keeps running while hidden.
    func toggleScratchpad() async {
        if workspace.scratchVisible {
            workspace.scratchVisible = false
            if let key = workspace.focusedKey { requestFocus(.terminal(key)) }
            scheduleSave()
            return
        }
        guard let hub else { return }
        if workspace.scratchKey == nil || hub.row(workspace.scratchKey!) == nil {
            do {
                let request = scratchAttempt.name(NewSessionRequest(preset: "shell", cwd: "~", session: hub.hub.state?.defaultSession ?? "", label: "scratch"))
                let created = try await hub.api.create(request)
                scratchAttempt.ended(nil)
                workspace.scratchKey = created.uid
                hub.refresh()
            } catch {
                scratchAttempt.ended(APIError.wrap(error))
                toast("Couldn’t start the scratchpad shell: \(APIError.wrap(error).message)", error: true)
                return
            }
        }
        workspace.scratchVisible = true
        if let key = workspace.scratchKey {
            _ = session(key)
            sessions[key]?.surface = .terminal
            requestFocus(.terminal(key))
        }
        scheduleSave()
    }

    // MARK: Switcher picks

    func pick(_ key: String) {
        let state = switcher
        switcher = nil
        following { place(key, state) }
    }

    private func place(_ key: String, _ state: SwitcherState?) {
        if let path = state?.intoPane {
            workspace.fill(path, with: key)
        } else if state?.asTile == true {
            workspace.openTile(key, wide: true)
            syncRouteToWorkspace()
        } else {
            open(key)
            return
        }
        pruneSessions()
        scheduleSave()
    }

    // MARK: Handoff

    /// This window's place for Handoff: the focused session (in a split, its focused pane)
    /// or the page. Nil until signed in.
    var handoff: Handoff? {
        guard let account, account.status == .signedIn, let hub else { return nil }
        if let key = workspace.focusedKey ?? { if case .session(let k) = route { return k } else { return nil } }() {
            let title = key == Self.newSessionKey ? "New Session" : noteTitle(key) ?? hub.slot(key).row?.title ?? hub.history.first { $0.id == key }?.dto.title ?? "Session"
            return Handoff(origin: account.origin, route: .session(key), title: title)
        }
        let titles: [String: String] = ["sessions": "Sessions", "history": "History", "search": "Search", "settings": "Settings"]
        let hash = Handoff.hash(route)
        return Handoff(origin: account.origin, route: route, title: hash.hasPrefix("review") ? "Review" : titles[hash] ?? "Inbox")
    }

    /// Another of your devices handed this place over: the same host's account, then the
    /// place. False (and says why) when this device isn't set up for that host.
    @discardableResult
    func continueHandoff(_ handoff: Handoff) -> Bool {
        guard app.account(origin: handoff.origin) != nil else {
            toast("Set up \(URL(string: handoff.origin)?.host ?? handoff.origin) on this device to continue there.", error: true)
            return false
        }
        useAccount(handoff.origin)
        go(Place(handoff.route))
        return true
    }

    // MARK: Links

    /// A link from outside (opened, pasted, handed over): the account that serves its host,
    /// then its place. A host this device hasn't set up says so.
    @discardableResult
    func follow(_ link: AppLink) -> Bool {
        let accounts = app.accounts.map { AppLink.Account(origin: $0.origin, hostname: $0.hostname, peers: $0.hub.hosts.map(\.name)) }
        guard let (origin, place) = link.resolve(accounts, preferred: accountOrigin) else {
            let name = link.origin.flatMap { URL(string: $0)?.host } ?? link.host ?? "that host"
            toast("Set up \(name) on this device to open its links.", error: true)
            return false
        }
        useAccount(origin)
        go(place)
        return true
    }

    /// Where a link typed or pasted into a search field points, to offer it as a row: nil for
    /// text that isn't one, or a web address that names no place in ah.
    func pastedLink(_ text: String) -> (link: AppLink, summary: String)? {
        guard let link = AppLink(text: text), link.origin == nil || link.place.route != .inbox || link.place.searching else { return nil }
        var title: String?
        if case .session(let key) = link.place.route { title = hub?.row(key)?.title }
        return (link, link.place.summary(title: title))
    }

    /// Goes to a place: a page, a Settings section, a review, or a session with its view, its
    /// panel and a message brought into sight. Until the window's own state is back it waits,
    /// or the restore would land on top of it.
    func go(_ place: Place) {
        guard restored else {
            pendingPlace = place
            return
        }
        switch place.route {
        case .session(let key):
            // What's over the window now leaves with this: see `heldPanel`.
            let covered = narrow && (modalShown || panelSheets.contains { $0 != key })
            heldPanel = nil
            open(key)
            guard let session = session(key) else { return }
            if let surface = place.surface ?? (place.message != nil ? .gui : nil) { setSurface(surface, for: key) }
            if let panel = place.panel { if covered { heldPanel = (key, panel) } else { session.panel = panel } }
            if let seq = place.message { session.pendingMessage = seq }
        case .review(let target):
            openReview(target)
        case .settings(let section):
            sheet = .settings(section)
        case .inbox where place.searching:
            openSearch()
        case .inbox where !traversing:
            // From an alert, a link or the home screen, for something that needs you: a Space you were in,
            // its notes or a search could leave it out. Back and Forward find it as you left it.
            inboxProject = nil
            inboxShowsNotes = false
            searchOpen = false
            show(.inbox)
        default:
            show(place.route)
        }
    }

    /// The panel a link asks for, on a phone with another sheet up. A panel is a sheet there, and
    /// one put up while another is going away is never shown: it waits until that one's gone.
    @ObservationIgnored private var heldPanel: (key: String, panel: SceneSnapshot.Panel)?
    /// The sessions whose panels are up as sheets, the one going away included.
    @ObservationIgnored private var panelSheets: [String] = []

    /// A phone's panel sheet came up, or has gone.
    func panelSheet(of key: String, up: Bool) {
        if up { panelSheets.append(key) } else if let i = panelSheets.firstIndex(of: key) { panelSheets.remove(at: i) }
        showHeldPanel()
    }

    private func showHeldPanel() {
        guard let held = heldPanel, !modalShown, panelSheets.allSatisfy({ $0 == held.key }) else { return }
        heldPanel = nil
        // Unless you've gone on somewhere else meanwhile.
        if workspace.focusedKey == held.key { session(held.key)?.panel = held.panel }
    }

    /// The web link to a place on this window's host: what Copy Link copies.
    func link(to place: Place) -> URL? {
        accountOrigin.flatMap { AppLink.webURL(origin: $0, place: place) }
    }

    /// The link a session dragged out of the sidebar carries, for a drop outside the app. On
    /// the Mac, where a drag out to Messages, Mail or a browser is an everyday thing; iPhone
    /// and iPad drags stay the app's own.
    func dragLink(to key: String) -> URL? {
        #if targetEnvironment(macCatalyst)
        link(to: Place(.session(key)))
        #else
        nil
        #endif
    }

    func copyLink(to place: Place) {
        guard let url = link(to: place) else { return }
        copy(url.absoluteString, say: place.message != nil ? "a link to the message" : "the link")
    }

    /// Copies text and says what was copied ("Copied the path"). The same wherever something
    /// is copied: from a menu, which has closed by then, nothing else showed it had worked.
    func copy(_ text: String, say what: String) {
        clipboard(text)
        toast("Copied \(what)", symbol: "checkmark.circle.fill")
    }

    func shareLink(to place: Place) {
        guard let url = link(to: place) else { return }
        share(url)
    }

    /// ⌘F on the Mac: find in the conversation in front, when there is one; everywhere (Search)
    /// otherwise, as ⇧⌘F always is.
    func findInConversation() {
        guard let s = focusedSession, s.hasGUI, s.surface == .gui else {
            openSearch()
            return
        }
        if s.find == nil { s.find = ConversationFind() }
        requestFocus(.find(s.key))
    }

    /// ⌘G / ⇧⌘G: the next or previous match brought into sight and marked.
    func stepFind(_ by: Int) {
        guard let s = focusedSession, let seq = s.find?.step(by) else { return }
        s.pendingMessage = seq
    }

    /// The sessions of panes closed in this window, latest last, for Reopen (⇧⌘T).
    private(set) var closedPanes: [String] = []

    /// ⌘W on the Mac: the focused pane, when the window is split, as an agent app's tab closes
    /// before its window. False when there's no pane to close: the window closes instead.
    func closeFocusedPane() -> Bool {
        guard workspace.splitOpen, let key = workspace.focusedKey else { return false }
        closedPanes.append(key)
        if closedPanes.count > 20 { closedPanes.removeFirst() }
        workspace.closePane()
        scheduleSave()
        return true
    }

    /// Reopen (⇧⌘T): the pane closed here last, beside the others; else the session the last
    /// closed window showed, in a window again.
    func reopenClosed() {
        if let key = closedPanes.popLast() {
            if narrow { open(key) } else { run(.openAsPane(key)) }
        } else if let key = app.takeClosedWindow() {
            if openWindow != nil, hub?.row(key) != nil { openInNewWindow(key) } else { open(key) }
        }
    }

    var canReopenClosed: Bool { !closedPanes.isEmpty || !app.closedWindows.isEmpty }

    /// Where this window has been, for Back and Forward.
    private(set) var history = NavigationHistory()
    /// Going Back or Forward: the move isn't a visit of its own.
    private var traversing = false

    private func noteVisit(from: Place) {
        guard !traversing, restored else { return }
        history.visit(from: from, to: place)
    }

    /// Back (⌘[ on the Mac): where this window was before.
    func goBack() {
        guard let target = history.goBack(from: place) else { return }
        traverse(to: target)
    }

    /// Forward (⌘] on the Mac): where Back came from.
    func goForward() {
        guard let target = history.goForward(from: place) else { return }
        traverse(to: target)
    }

    private func traverse(to target: Place) {
        traversing = true
        defer { traversing = false }
        go(target)
    }

    /// Where this window is, as a place a link can name (the focused session with its view).
    var place: Place {
        var key: String?
        if case .session(let shown) = route { key = shown } else if workspace.layout != nil { key = workspace.focusedKey }
        if let key, let session = sessions[key] {
            return Place(.session(key), surface: session.surface == .terminal ? .terminal : nil, panel: session.panel)
        }
        return Place(route)
    }

    // MARK: Switcher and search results

    /// Resume an ended or saved conversation from History and open it.
    func resume(_ item: HistoryRow) async {
        guard let hub else { return }
        // On its way to another machine: its page says so, and the host would refuse this.
        if item.dto.moving != nil { return open(item.id) }
        let host = item.isLocal ? nil : item.host
        do {
            let result = try await hub.client(host: host).resume(item.dto.ref)
            hub.refresh(host: host)
            open(host.map { "\($0)/\(result.uid)" } ?? result.uid)
        } catch {
            toast("Couldn’t resume: \(APIError.wrap(error).message)", error: true)
        }
    }

    /// Open a match inside a conversation at its turn: the live session when it's running
    /// (a side chat opens its Chat panel), otherwise the ended record, which reads without
    /// resuming anything.
    func openHit(_ hit: SearchHit) {
        switcher = nil
        guard let hub else { return }
        let seq = hit.kind == "transcript" ? hit.excerpts.first?.seq : nil
        let found = hub.session(of: hit)
        if let row = found.live {
            open(row.key)
            if hit.kind == "chat" {
                session(row.key)?.panel = .chat
            } else if let seq {
                setSurface(.gui, for: row.key)
                requestFocus(.turn(row.key, seq))
            }
            return
        }
        guard let key = found.ended else {
            toast(hit.kind == "chat" ? "That side chat’s session has ended; its chats are under Past chats." : "Session not found.", error: hit.kind != "chat")
            return
        }
        open(key)
        if let seq { requestFocus(.turn(key, seq)) }
    }

    /// The Inbox's search, with this text.
    func showAllResults(_ text: String) {
        switcher = nil
        search = SearchQuery(q: text)
        openSearch(focus: false)
    }

    /// The Inbox with its search open: its sessions, History and what was said, in place of
    /// what needs you. Asked for by name (⌘F, a link), the field takes the keyboard.
    func openSearch(focus: Bool = true) {
        if !searchShown { beforeSearch = route == .inbox && workspace.layout == nil ? nil : place }
        show(.inbox)
        searchOpen = true
        if focus { requestFocus(.search) }
    }

    /// The search is what the window shows, not a session opened from it.
    var searchShown: Bool { searchOpen && route == .inbox && workspace.layout == nil }

    /// What stands in a Mac's one search field, its sidebar's. Typing there opens the search.
    var searchWords: String {
        get { searchShown ? search?.q ?? "" : "" }
        set {
            guard newValue != searchWords else { return }
            var query = search ?? SearchQuery(q: "")
            query.q = newValue
            search = query
            if !searchShown { openSearch() }
            scheduleSave()
        }
    }

    /// Esc in the search: the words first, then the search, back to where it was asked for.
    func leaveSearch() {
        guard searchShown else { return }
        if !searchWords.isEmpty { searchWords = ""; return }
        let back = beforeSearch
        beforeSearch = nil
        searchOpen = false
        if let back { go(back) }
    }

    /// Opens a row the search's keyboard is on (`SearchModel.pick`).
    func openPicked(_ key: String) {
        if let hit = searchModel?.hit(key) { return openHit(hit) }
        if hub?.row(key) != nil { openClicked(key) } else if NoteKey.isNote(key) { goTo(key) } else { open(key) }
    }

    // MARK: Panes by pointer

    /// Something dropped on a pane (nil: the single view): a session from the sidebar, or
    /// another pane by its encoded path. An edge splits beside it; the center replaces the
    /// pane's session, or swaps two panes.
    func dropText(_ text: String, onto path: LayoutNode.Path?, where zone: LayoutNode.Drop) {
        following {
            if let from = LayoutNode.decodePath(text) {
                guard let path else { return }
                workspace.dropPane(from: from, to: path, where: zone)
            } else if !text.isEmpty {
                workspace.drop(text, onto: path, where: zone)
            }
            syncRouteToWorkspace()
        }
        suppressHover()
        pruneSessions()
        scheduleSave()
    }

    /// An empty pane picked a session.
    func fillPane(_ path: LayoutNode.Path, with key: String) {
        following { workspace.fill(path, with: key) }
        pruneSessions()
        scheduleSave()
    }

    /// An empty pane cancelled: what it replaced comes back, or it closes.
    func cancelChooser(_ path: LayoutNode.Path) {
        following {
            workspace.cancelChooser(path)
            syncRouteToWorkspace()
        }
        pruneSessions()
        scheduleSave()
    }

    // MARK: Palette

    /// Live palette branches for what's on screen now (`palette.ts` providers).
    func provide(_ provider: PaletteProvider) -> [PaletteNode] {
        guard let hub else { return [] }
        let s = focusedSession
        switch provider {
        case .sessions:
            let visible = Set(workspace.visibleKeys)
            return sidebarOrder.map { row in
                let here = visible.contains(row.key)
                var choices = [PaletteNode(key: "go", label: here ? "Focus its pane" : "Switch to it", icon: "arrow.right.circle", action: .openSession(row.key))]
                if !narrow && !here { choices.append(PaletteNode(key: "pane", label: "Open as a new pane", icon: "plus.rectangle.on.rectangle", detail: "Beside the focused pane", action: .openAsPane(row.key))) }
                let host = row.place(multiHost: hub.multiHost)
                let detail = [row.word.said, row.dto.project, row.dto.branch, host, here ? "on screen" : nil].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
                return PaletteNode(key: "session:\(row.key)", label: row.title, agent: row.dto.agent, detail: detail, terms: [row.dto.branch, row.host, row.dto.host?.name, row.word == .idle ? row.word.rawValue : nil].compactMap { $0 }, atRest: row.word == .idle, action: .openSession(row.key), children: choices)
            } + notes.summaries.map { note in
                let here = visible.contains(note.key)
                var choices = [PaletteNode(key: "go", label: here ? "Focus its pane" : "Open it", icon: "arrow.right.circle", action: .openSession(note.key))]
                if !narrow && !here { choices.append(PaletteNode(key: "pane", label: "Open as a new pane", icon: "plus.rectangle.on.rectangle", detail: "Beside the focused pane", action: .openAsPane(note.key))) }
                let detail = ["Note", note.project?.name, here ? "on screen" : nil].compactMap { $0 }.joined(separator: " · ")
                return PaletteNode(key: "session:\(note.key)", label: note.title, icon: "note.text", detail: detail, terms: ["note", "scratchpad", note.project?.host].compactMap { $0 }, action: .openSession(note.key), children: choices)
            }
        case .tiles:
            let visible = Set(workspace.visibleKeys)
            return sidebarOrder.filter { !visible.contains($0.key) }.map { row in
                PaletteNode(key: "tile:\(row.key)", label: row.title, agent: row.dto.agent, detail: [row.word.said, row.dto.project].compactMap { $0 }.joined(separator: " · "), terms: row.word == .idle ? [row.word.rawValue] : [], atRest: row.word == .idle, action: .openAsPane(row.key))
            } + notes.summaries.filter { !visible.contains($0.key) }.map { note in
                PaletteNode(key: "tile:\(note.key)", label: note.title, icon: "note.text", detail: ["Note", note.project?.name].compactMap { $0 }.joined(separator: " · "), action: .openAsPane(note.key))
            }
        case .queue:
            guard let s else { return [] }
            return s.queue.items.map { item in
                PaletteNode(key: "queued:\(item.id)", label: Uploads.summary(item.text), icon: "list.bullet.rectangle", children: [
                    PaletteNode(key: "send", label: "Send now", detail: "Stop the turn and deliver this", action: .sendQueuedNow(uid: s.ref, item: item.id)),
                ])
            }
        case .models:
            guard let s, let preset = s.launch.preset, let models = preset.models, !models.isEmpty, preset.switchModel != nil || preset.modelArgs != nil else { return [] }
            let launch = s.launch
            return [PaletteNode(key: "models", label: "Model", icon: "cpu", detail: "Now \(launch.modelLabel ?? "default")", children: models.map { m in
                PaletteNode(key: m.id, label: m.name, icon: "cpu", detail: [m.id == launch.model?.id ? "current" : "", m.description ?? ""].filter { !$0.isEmpty }.joined(separator: " · "), action: .switchModel(m.id))
            })]
        case .efforts:
            guard let s, let preset = s.launch.preset, !s.launch.levels.isEmpty, preset.switchEffort != nil || preset.effort != nil else { return [] }
            let launch = s.launch
            return [PaletteNode(key: "efforts", label: "Reasoning effort", icon: "gauge", detail: "Now \(launch.effort ?? "default")", children: launch.levels.map { level in
                PaletteNode(key: level, label: LaunchState.effortName(level), icon: "gauge", detail: [level == launch.effort ? "current" : "", LaunchState.effortHints[level] ?? ""].filter { !$0.isEmpty }.joined(separator: " · "), terms: [level], action: .switchEffort(level))
            })]
        case .modes:
            guard let s, let modes = s.launch.preset?.modes, modes.count > 1 else { return [] }
            let launch = s.launch
            return [PaletteNode(key: "modes", label: "Permissions", icon: "shield", detail: "Now \(launch.mode?.name ?? "default")", children: modes.map { m in
                PaletteNode(key: m.id, label: (m.dangerous == true ? "⚠ " : "") + m.name, icon: "shield", detail: [m.id == launch.mode?.id ? "current" : "", m.description ?? ""].filter { !$0.isEmpty }.joined(separator: " · "), action: .switchMode(m.id))
            })]
        case .projects:
            let presets = hub.presets(host: nil).filter(\.offered)
            return projectsCache.prefix(30).map { path in
                PaletteNode(key: "project:\(path)", label: path.split(separator: "/").last.map(String.init) ?? path, icon: "folder", detail: path, children: presets.map { p in
                    PaletteNode(key: "run:\(p.id)", label: "New \(p.name)", agent: p.isShell ? nil : p.id, detail: "Starts at once with its defaults", action: .runInProject(path: path, preset: p.id))
                })
            }
        case .agents:
            guard let s, s.hasGUI, !s.isShell, s.reach.actions else { return [] }
            let own = s.row?.dto.agent ?? s.history?.dto.harness
            // The agents on the session's own host and machine, not the account's.
            return hub.presets(for: s).filter { !$0.isShell }.map { p in
                PaletteNode(key: "continue:\(p.id)", label: p.id == own ? "\(p.name) (fork or resume)" : p.name, agent: p.id, detail: portable(s) ? "See what carries over to \(p.name), then continue there" : "Start \(p.name) with this conversation’s text as its first message", action: .continueIn(preset: p.id))
            }
        case .settings:
            return [
                PaletteNode(key: "reconnect", label: "Reconnect", icon: "arrow.clockwise", detail: "Reconnect to your hosts now", action: .command("reload-page")),
                PaletteNode(key: "pages", label: "Open settings", icon: "gearshape", children: SettingsSection.allCases.filter { $0.offered(on: hub) }.map { section in
                    PaletteNode(key: "settings:\(section.rawValue)", label: section.title, detail: section.summary, action: .settings(section.rawValue))
                }),
            ]
        }
    }

    /// Project folders for Run in project, fetched when the palette opens.
    private(set) var projectsCache: [String] = []

    func openPalette() async {
        palette = PaletteState()
        if let hub { projectsCache = (try? await hub.api.projects()) ?? [] }
    }

    func paletteTree() -> PaletteNode {
        PaletteTree.resolve(active: isAvailable, provide: provide)
    }

    /// Run a palette row (after the palette closes).
    func run(_ action: PaletteAction) {
        palette = nil
        if let key = action.recentKey { app.preferences.notePalette(key) }
        following { execute(action) }
    }

    /// Rows the palette ran recently that can still run here.
    func recentPaletteRows() -> [PaletteNode] {
        PaletteTree.recent(paletteTree(), keys: app.preferences.recentPalette)
    }

    /// Go to a session: focus its pane when it's already on screen, otherwise open it.
    func goTo(_ key: String) {
        if let layout = workspace.layout, let leaf = layout.leaves().first(where: { $0.sessionKey == key }) {
            following { workspace.focus(leaf.path) }
            scheduleSave()
        } else {
            open(key)
        }
    }

    private func execute(_ action: PaletteAction) {
        switch action {
        case .command(let id): perform(id)
        case .openSession(let key): goTo(key)
        case .openAsPane(let key):
            workspace.openTile(key, wide: true)
            syncRouteToWorkspace()
            scheduleSave()
        case .sendQueuedNow(_, let item):
            guard let s = focusedSession, let queued = s.queue.items.first(where: { $0.id == item }) else { return }
            Task { await s.queue.steer(queued) }
        case .switchModel(let id): applyPlan(focusedSession?.plan(model: id))
        case .switchEffort(let level): applyPlan(focusedSession?.plan(effort: level))
        case .switchMode(let id): applyPlan(focusedSession?.planMode(id))
        case .runInProject(let path, let preset):
            Task { await start(NewSessionRequest(preset: preset, cwd: path, session: hub?.hub.state?.defaultSession ?? "", label: "")) }
        case .continueIn(let preset):
            if let key = workspace.focusedKey { sheet = .continueIn(key: key, preset: preset) }
        case .settings(let section): sheet = .settings(section)
        case .openLink(let text): if let link = AppLink(text: text) { follow(link) }
        }
    }

    /// A plan that needs a confirmation goes through a sheet; the rest run now.
    /// `session`: the one the plan was made for, from a control that knows it (a pane
    /// header's), so a split's other pane, if it has the focus, isn't the one changed.
    func applyPlan(_ plan: LaunchState.Plan?, to session: SessionModel? = nil) {
        guard let plan, let s = session ?? focusedSession else { return }
        switch plan {
        case .relaunch(_, _, _, _), .switchMode(_, true):
            sheet = .confirmPlan(key: s.key, plan: plan)
        default:
            Task { await runPlan(plan, on: s) }
        }
    }

    func runPlan(_ plan: LaunchState.Plan, on s: SessionModel) async {
        if let replacement = await s.apply(plan) {
            let host = SessionKey(s.key)?.host, key = host.map { "\($0)/\(replacement)" } ?? replacement
            s.composer.goOn(as: key)
            open(key)
        }
    }

    // MARK: New session

    /// The route of a session not started yet: New session, in the place a session has, so
    /// it becomes the session where it is once the first message starts it.
    nonisolated static let newSessionKey = "new"

    /// What the new session on screen was opened with (nil: as last time).
    private(set) var newSession: NewSessionContext?
    /// Bumped each time one opens, so each starts afresh (its box as it was left: `newSessionBox`).
    private(set) var newSessionCount = 0

    /// New session, in a session's place: what it starts with above the box it's started from.
    /// The pane chooser's (it fills that pane) and a new project's (which is mostly the folder)
    /// stay the sheet, as does one asked for with the workspace split.
    func beginNewSession(_ context: NewSessionContext) {
        if context.intoPane != nil || context.project || workspace.layout != nil {
            sheet = .newSession(context)
            return
        }
        newSession = context
        newSessionCount += 1
        route = .session(Self.newSessionKey)
        scheduleSave()
    }

    /// The new session started as `key`: it's on screen now, where New session was.
    func newSessionStarted(_ key: String) {
        newSession = nil
        open(key)
    }

    /// Asks the host for a session; its key, or nil having said why not (and told `failed`).
    func create(_ request: NewSessionRequest, host: String? = nil, failed: ((APIError) -> Void)? = nil) async -> String? {
        guard let hub else { return nil }
        let once = hub.joins(request, host: host)
        do {
            let created = try await hub.client(host: host).create(request, long: once)
            hub.refresh(host: host)
            app.preferences.noteAgent(request.preset)
            let key = host.flatMap { $0 == hub.hostname ? nil : $0 }.map { "\($0)/\(created.uid)" } ?? created.uid
            hub.startedHere(key)
            return key
        } catch {
            let error = APIError.wrap(error)
            failed?(error)
            // Said where it was asked for, beside the other way to start.
            if case .gitUnanswered = error, failed != nil { return nil }
            toast(LaunchAttempt.words(error, once: once), error: true)
            return nil
        }
    }

    /// The session's host carries conversations between agents itself (`features.portable`).
    func portable(_ session: SessionModel) -> Bool {
        session.reach.actions && (hub?.state(host: SessionKey(session.key)?.host)?.supports("portable") ?? false)
    }

    /// Its work can be reviewed on the hub, whose repositories Review works in: a session there,
    /// one on another machine (its repository's clone here), or one whose branch is in review there already.
    func reviewable(_ session: SessionModel) -> Bool {
        guard !session.isSubagent, session.row?.isLocal ?? session.history?.isLocal ?? false else { return false }
        let project = session.row?.dto.project ?? session.history?.dto.project
        return session.reach.reviews || hub?.reviewLink(for: session.ref, branch: session.row?.dto.branch, project: project) != nil
    }

    /// The session can go to another machine of the House (`MoveRules`).
    func canMove(_ session: SessionModel) -> Bool {
        guard session.child == nil else { return false }
        if let row = session.row { return MoveRules.offered(row, machines: hub?.machines) }
        return session.history.map { MoveRules.offered($0, machines: hub?.machines) } ?? false
    }

    /// The session's host reads its agent's usage (`features.usage`), and it runs there now.
    func usage(_ session: SessionModel) -> Bool {
        !session.isShell && session.row != nil && session.reach.actions && (hub?.state(host: SessionKey(session.key)?.host)?.supports("usage") ?? false)
    }

    /// A message to this session can wait for a time: its host runs jobs (`features.jobs`) and the session runs there now.
    func canSendLater(_ session: SessionModel) -> Bool {
        !session.isShell && session.row?.isLocal == true && (hub?.state(host: SessionKey(session.key)?.host)?.supports("jobs") ?? false)
    }

    func attachedTerminal(_ session: SessionModel) -> Bool {
        session.reach.actions && (hub?.state(host: SessionKey(session.key)?.host)?.supports("attachedTerminal") ?? false)
    }

    /// Start a session and open it once the host lists it.
    @discardableResult
    func start(_ request: NewSessionRequest, host: String? = nil, prompt: String? = nil, intoPane: LayoutNode.Path? = nil, failed: ((APIError) -> Void)? = nil) async -> String? {
        guard let hub else { return nil }
        let api = hub.client(host: host)
        let once = hub.joins(request, host: host)
        let created: CreatedWindow
        do {
            created = try await api.create(request, long: once)
        } catch {
            let error = APIError.wrap(error)
            failed?(error)
            toast(LaunchAttempt.words(error, once: once), error: true)
            return nil
        }
        let key = host.flatMap { $0 == hub.hostname ? nil : $0 }.map { "\($0)/\(created.uid)" } ?? created.uid
        hub.startedHere(key)
        hub.refresh(host: host)
        // Started either way: a prompt that didn't go says so, and the session still opens.
        // Reported as not started, the sheet stayed and a second Start made a second session.
        if let prompt, !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            do {
                let result = try await app.outbox.send(prompt, key: key, uid: created.uid, api: api)
                toast(result.outcome == .queued ? "Your prompt goes in once it’s ready" : "Sent your prompt")
            } catch {
                // Not lost: it waits in the new session's box to look at and send again.
                toast("Started, but your prompt didn’t go: \(APIError.wrap(error).message). It’s in the box to send.", error: true)
            }
        }
        app.preferences.noteAgent(request.preset)
        if let intoPane { workspace.fill(intoPane, with: key) } else { open(key) }
        scheduleSave()
        return key
    }

    /// Each empty pane's New Shell, while nobody knows whether the last one started: pressed
    /// again there, it asks about that one.
    @ObservationIgnored private var shellAttempts: [LayoutNode.Path: LaunchAttempt] = [:]

    /// A new shell in an empty pane (the chooser's New Shell): in the project, tmux session and
    /// host of the nearest pane's session, as the web's pane picker does.
    func newShell(into path: LayoutNode.Path) async {
        guard let hub else { return }
        let near = workspace.layout?.leaves().map(\.sessionKey).filter { !LayoutNode.isPick($0) }.compactMap { hub.row($0) }.first
        var request = NewSessionRequest(preset: "shell", cwd: near?.dto.projectPath ?? "~", session: near?.dto.session ?? hub.hub.state?.defaultSession ?? "", label: "")
        // Beside a session on a joined machine, on that machine: its folder is there.
        if let there = near?.dto.host { request.placement = .init(hostId: there.id) }
        request = shellAttempts[path, default: LaunchAttempt()].name(request)
        let key = await start(request, host: near.flatMap { $0.isLocal ? nil : $0.host }, intoPane: path) { [weak self] in self?.shellAttempts[path]?.ended($0) }
        if key != nil { shellAttempts[path] = nil }
    }

    /// A snippet always goes to its owner's companion shell; the host checks readiness.
    /// `run: false` types it at the prompt without pressing Return, to look at or change first.
    func runInShell(_ snippet: String, from session: SessionModel, run: Bool = true) async {
        let command = ShellRun.command(snippet)
        guard !command.isEmpty, attachedTerminal(session), run || terminalChat(session) else { return }
        session.panel = .terminal
        scheduleSave()
        do {
            _ = try await session.api.openTerminal(session.ref, command: command, run: run)
            session.hub.refresh(host: SessionKey(session.key)?.host)
            // Typed, not run: the keys are wanted next (Return, or a change first).
            if hardwareKeyboard || !run { requestFocus(.attachedTerminal(session.key)) }
            if !run { toast("Typed in the terminal. Press Return to run it.") }
        } catch {
            toast("Couldn’t \(run ? "run" : "type") it: \(APIError.wrap(error).message)", error: true)
        }
    }

    /// The host reads the attached terminal's last command and screen back, and types a
    /// snippet without running it (attachedTerminal 2).
    func terminalChat(_ session: SessionModel) -> Bool {
        hub?.state(host: SessionKey(session.key)?.host)?.supports("attachedTerminal", version: 2) ?? false
    }

    /// The attached terminal has a conversation to send its text to: a live agent's with a box.
    func terminalSendsToChat(_ session: SessionModel) -> Bool {
        session.isLive && !session.isShell && session.hasGUI
    }

    /// Terminal text into the session's box, after what's there, to say what it's about and
    /// send. On a phone the panel's sheet goes, so the box shows.
    func addToMessage(_ block: String, in session: SessionModel, what: String) {
        session.composer.addBlock(block)
        if session.surface != .gui { setSurface(.gui, for: session.key) }
        if narrow { session.panel = nil }
        requestFocus(.composer(session.key))
        toast("Added \(what) to your message")
    }

    /// Terminate after the confirmation sheet.
    func terminate(_ key: String) async {
        guard let s = session(key) else { return }
        if await s.terminate() {
            if workspace.layout != nil, let path = workspace.layout?.leaves().first(where: { $0.sessionKey == key })?.path {
                workspace.focus(path)
                workspace.closePane()
            } else if route == .session(key) {
                // Only the session on screen closes: one ended from the sidebar left you where you were.
                closeSession()
            }
            toast("Terminated “\(s.title)”. It stays in History.")
        } else if let failure = s.notices.last, failure.tone == .error {
            // Said here: its notice was the session's, and a row's session isn't on screen.
            toast(failure.text, error: true)
        }
        pruneSessions()
        scheduleSave()
    }
}

/// The settings sections: the web's nine (`apps/server/web/settingsMenu.ts`) and Voice, the app's
/// own for now (`docs/spec/14-voice.md`).
enum SettingsSection: String, CaseIterable, Sendable {
    case security, appearance, shortcuts, notifications, hosts, agents, outsideAgents = "outside-agents", subscriptions, voice, environment, spaces, search, system

    var title: String {
        switch self {
        case .security: return "Security"
        case .appearance: return "Appearance"
        case .shortcuts: return "Shortcuts"
        case .notifications: return "Notifications"
        case .hosts: return "Hosts"
        case .agents: return "Agents"
        case .outsideAgents: return "Outside agents"
        case .subscriptions: return "Subscriptions"
        case .voice: return "Voice"
        case .environment: return "Environment"
        case .spaces: return "Spaces"
        case .search: return "Search"
        case .system: return "System"
        }
    }

    var summary: String {
        switch self {
        case .security: return "Sign-ins on this device, setup codes, activity"
        case .appearance: return "System, dark, light or Omarchy"
        case .shortcuts: return "Every keyboard command and its binding"
        case .notifications: return "Needs you and finished, on this device"
        case .hosts: return "The machines your sessions run on"
        case .agents: return "The agents New session offers"
        case .outsideAgents: return "Registered outside agents, their Spaces and keys"
        case .subscriptions: return "Model providers for side chat and review"
        case .voice: return "Dictation, and messages read aloud"
        case .environment: return "Variables every session starts with"
        case .spaces: return "The Spaces folder, and removed Spaces to restore"
        case .search: return "The full-text index"
        case .system: return "Hooks, launcher, restart, rebuild, uploads, logs"
        }
    }

    var symbol: String {
        switch self {
        case .security: return "lock.shield"
        case .appearance: return "circle.lefthalf.filled"
        case .shortcuts: return "keyboard"
        case .notifications: return "bell.badge"
        case .hosts: return "desktopcomputer.and.macbook"
        case .agents: return "person.2.badge.gearshape"
        case .outsideAgents: return "person.badge.key"
        case .subscriptions: return "key"
        case .voice: return "mic"
        case .environment: return "list.bullet.indent"
        case .spaces: return "square.stack.3d.up"
        case .search: return "magnifyingglass"
        case .system: return "gearshape.2"
        }
    }

    /// Hosts only where the account's host runs sessions on other machines.
    @MainActor
    func offered(on hub: HubStore?) -> Bool {
        if self == .hosts { return Machines.managed(hub?.state(host: nil)) }
        if self == .outsideAgents { return hub?.state(host: nil)?.supports("externalAgents") == true }
        return true
    }
}

extension SceneSnapshot.Panel {
    /// Whether the host carries this panel for a session where `reach` says it is.
    func works(_ reach: MachineReach) -> Bool {
        switch self {
        case .inbox, .diff, .queue: return true
        case .files: return reach.files
        case .terminal, .chat, .snapshots, .preview: return reach.actions
        case .stack: return reach.reviews
        }
    }

    /// Whether this session has this panel: Diff and Stack need a branch, Queue and Snapshots
    /// an agent (a shell has neither).
    @MainActor
    func applies(to session: SessionModel) -> Bool {
        if self == .inbox { return true }
        // A subagent works in its parent's folder, branch and queue: its parent's panels show them.
        guard !session.isSubagent, works(session.reach) else { return false }
        switch self {
        case .diff, .stack: return session.row?.dto.branch != nil
        case .queue, .snapshots: return session.isLive && !session.isShell
        case .inbox, .files, .chat, .preview: return true
        case .terminal:
            guard session.row != nil || session.history?.dto.kind == .ended else { return false }
            return session.hub.state(host: SessionKey(session.key)?.host)?.supports("attachedTerminal") ?? false
        }
    }

    /// The ones you go between, by name in the panel's row; the others are in its menu.
    static let named: [Self] = [.diff, .files, .terminal, .preview]

    /// This session's, where it's shown: on a phone the Inbox is a page away, and no panel.
    @MainActor
    static func offered(_ session: SessionModel, narrow: Bool) -> [Self] {
        allCases.filter { $0.applies(to: session) && ($0 != .inbox || !narrow) }
    }
}

/// A phone tab's large title: its word (a Space's name, narrowed) and where it was drawn.
struct TabTitleSpot: Equatable {
    var word: String
    var frame: CGRect
}
