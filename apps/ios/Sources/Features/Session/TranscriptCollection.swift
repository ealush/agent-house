import SwiftUI
import UIKit

// The transcript, on a UIKit collection view. The rows are SwiftUI views (TranscriptRows.swift),
// each in a cell; the collection view decides where the transcript sits. One anchor does, the end
// or a row you're reading, and every layout puts the view there before it's drawn: no scroll view
// guessing at a lazy stack's heights, no follow scrolling a frame later, nothing pulling against
// anything else. (A SwiftUI ScrollView over a LazyVStack did this before, and its estimated row
// heights left it past the end of a long turn, laid out but not drawn: a blank screen.)

/// One row of the transcript.
enum TranscriptItem: Hashable, Sendable {
    case older
    /// Why there's no conversation, over a question that stands without one.
    case unread
    case block(String)
    case outgoing(Int)
    case working
    /// How a question of the session's own ended, by its run: at the foot until the conversation says it.
    case over(String)
    /// A question the session asks you itself, by its run (`QuestionRow`).
    case question(String)
    /// What a waiting session asks you (`AskRow`), last.
    case ask

    /// It waits on your answer.
    var asks: Bool {
        switch self {
        case .question, .ask: true
        default: false
        }
    }

    var blockID: String {
        if case .block(let id) = self { id } else { "" }
    }
}

/// What the transcript holds, as the wrapper read it from the session.
struct TranscriptContent: Equatable {
    struct Working: Equatable {
        var since: Double?
        var detail: String?
        var toolKind: ToolKind? = nil
        var queued: Int
        var hardwareKeyboard: Bool
        var steps: Bool?
    }

    var blocks: [FeedBlock] = []
    /// The oldest entry of the feed they were made from: what says that a page read in is among them.
    var oldest: Int?
    var ends: [String: TurnEnd] = [:]
    /// The blocks that start another day than the one before them, with their time.
    var dayBreaks: [String: Double] = [:]
    var outgoing: [Outbox.Item] = []
    var working: Working?
    var hasOlder = false
    var older = OlderPages.Phase.idle
    var stepsHidden = false
    /// Several pictures in a message in a pile or side by side (Settings → Appearance).
    var pictureLook: DevicePreferences.PictureLook = .stack
    /// A new copy from the host (or a rotated transcript): laid out afresh, held where it was.
    var epoch = 0
    var linked: String?
    var linkedPlace: CGRect?
    var highlightNonce = 0
    var highlightLight = false
    /// The host's copy is in: near the top, the page before can be read.
    var live = false
    /// How often the connection was lost.
    var losses = 0
    /// It's asking you something: the question is the last row.
    var ask = false
    /// What it asks you itself, by run, the oldest first. Over the terminal's request, which stays next to
    /// the box: one that comes or goes doesn't move it.
    var questions: [String] = []
    /// How those before ended.
    var over: [QuestionOver] = []
    /// There's no conversation to show, and why.
    var unavailable: String?

    /// Said in a row of its own over a question, which may stand for days; the terminal's own request is
    /// all there is to do, and stands alone.
    var saysUnread: Bool { unavailable != nil && !ask && !(questions.isEmpty && over.isEmpty) }

    var items: [TranscriptItem] {
        var items: [TranscriptItem] = hasOlder ? [.older] : []
        if saysUnread { items.append(.unread) }
        let places = over.isEmpty ? [:] : QuestionRows.places(over, starts: blocks.map(\.seq))
        func ended(after index: Int) { items += (places[index] ?? []).map { .over($0.id) } }
        ended(after: -1)
        for (index, block) in blocks.enumerated() {
            items.append(.block(block.id))
            ended(after: index)
        }
        items += outgoing.map { .outgoing($0.id) }
        items += over.filter { $0.after == nil }.map { .over($0.id) }
        if working != nil { items.append(.working) }
        items += questions.map { .question($0) }
        if ask { items.append(.ask) }
        return items
    }

    /// What waits on you at the foot, top to bottom.
    var cards: [TranscriptItem] { questions.map { .question($0) } + (ask ? [.ask] : []) }
}

/// What the SwiftUI around the transcript shows from its scroll (the way down, the rail's mark),
/// and how it asks for one.
@MainActor @Observable
final class TranscriptScroll {
    private(set) var atBottom = true
    private(set) var unseen = false
    /// A pending Ask exists at the end of the transcript and is currently scrolled out of view.
    private(set) var askOffscreen = false
    private(set) var older = OlderPages.Phase.idle
    /// These four as last told, for the transcript itself: it tells them from its layout, where nothing observed
    /// is read. UIKit lays a view out again when what its layout read changes, so it did that to itself.
    @ObservationIgnored private(set) var told = Told()
    struct Told { var atBottom = true, unseen = false, askOffscreen = false, older = OlderPages.Phase.idle }

    func tell(_ change: (inout Told) -> Void) {
        let was = told
        change(&told)
        if told.atBottom != was.atBottom { atBottom = told.atBottom }
        if told.unseen != was.unseen { unseen = told.unseen }
        if told.askOffscreen != was.askOffscreen { askOffscreen = told.askOffscreen }
        if told.older != was.older { older = told.older }
    }
    /// Reading message by message from the keyboard: the transcript holds its focus.
    var browsing = false
    /// The message a link, search hit, or rail jump opened, marked for a moment.
    var linked: String?
    /// The part of that message which is meant (a quoted paragraph), in its row; nil for all of it.
    var linkedPlace: CGRect?
    /// Monotonic trigger so repeated jumps to the same target replay the highlight cleanly.
    var highlightNonce = 0
    /// Lighter pulse for MessageRail / turn jumps vs deep links and search results.
    var highlightLight = false
    @ObservationIgnored weak var controller: TranscriptController?
    /// True when an eligible short text send has armed a visual flight, so the existing Arrival
    /// row modifier does not double-animate the same outgoing bubble.
    @ObservationIgnored var hasArmedFlight: (() -> Bool)?
    /// Notifies `ConversationController` once a newly sent outgoing row is placed.
    @ObservationIgnored var onOutgoingPlaced: ((UICollectionViewCell, CGRect, UICollectionView) -> Void)?
    /// The host's own copy of what you sent took its bubble's place, in this cell: true when a
    /// send's flight, still on its way, lands on it instead (and so shows it itself).
    @ObservationIgnored var onOutgoingLanded: ((UICollectionViewCell) -> Bool)?
}

struct TranscriptCollection: View {
    @Bindable var session: SessionModel
    @Bindable var scene: SceneModel
    @Environment(\.theme) private var theme
    @Environment(\.hostFiles) private var hostFiles
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The conversation's (`ConversationController`), which sets the transcript's insets from where
    /// the dock and the keyboard are.
    let scroll: TranscriptScroll
    @FocusState private var browseFocused: Bool

    private var focused: Bool { scene.app.preferences.focusMode && !session.stepsShown }
    private var shownBlocks: [FeedBlock] {
        let blocks = focused ? session.focusedBlocks : session.blocks
        guard let call = session.callOnCard else { return blocks }
        return FeedProjection.without(call: call, in: blocks)
    }

    var body: some View {
        let blocks = shownBlocks
        let content = TranscriptContent(
            blocks: blocks,
            oldest: session.feed.entries.first?.seq,
            ends: session.turnEnds,
            dayBreaks: session.dayBreaks(blocks),
            outgoing: session.outgoing,
            working: session.working ? .init(since: session.child == nil ? session.row?.dto.workingSince : session.subagentNode?.startedAt, detail: session.row?.dto.detail ?? session.subagentNode?.activity, toolKind: session.activeToolKind, queued: session.queue.items.count, hardwareKeyboard: scene.hardwareKeyboard, steps: scene.app.preferences.focusMode ? session.stepsShown : nil) : nil,
            hasOlder: session.feed.hasOlder,
            older: scroll.older,
            stepsHidden: scene.app.preferences.stepsHidden,
            pictureLook: scene.app.preferences.pictureLook,
            epoch: session.feed.epoch,
            linked: scroll.linked,
            linkedPlace: scroll.linkedPlace,
            highlightNonce: scroll.highlightNonce,
            highlightLight: scroll.highlightLight,
            live: session.feed.status == .live,
            losses: session.feed.losses,
            ask: AskRow.shows(session),
            questions: session.questionCards.map(\.runId),
            over: session.questionsOver,
            unavailable: unavailable(blocks)
        )
        // The rows go under the bars and the dock (their insets keep them clear); what's laid over
        // them here keeps to the safe area, which reaches down to the dock's top.
        Color.clear
            .background {
                TranscriptCollectionHost(session: session, scene: scene, scroll: scroll, content: content, theme: theme, hostFiles: hostFiles)
                    .ignoresSafeArea()
            }
            // Over the transcript, centred in all of it: while the session asks something (its
            // trust question, a sign-in) the question is the transcript's last row, and this
            // would cover it and take its taps. The question says what it is; this steps aside.
            .overlay { if content.cards.isEmpty, content.over.isEmpty { status(blocks) } }
            .onChange(of: AskRow.shows(session) && !scroll.askOffscreen, initial: true) { session.requestShown = $1 }
            .onDisappear { session.requestShown = false }
            .overlay(alignment: .bottom) {
                // Animated here alone: on the whole transcript, leaving the end handed the
                // animation to every row that changed with it (a page going in), and they grew
                // into their new heights frame by frame, each frame measured again.
                // One jump control: when an unanswered Ask is waiting off-screen below, it says
                // "Question" instead of adding a second floating button beside the arrow.
                let waiting = scroll.askOffscreen
                let showsJump = (waiting || (!scroll.atBottom && !blocks.isEmpty)) && !session.composer.floats
                let emphasized = waiting || scroll.unseen
                ZStack {
                    if showsJump {
                        Button {
                            if waiting {
                                Haptics.threshold()
                                scroll.controller?.toAsk(animated: true)
                            } else {
                                Haptics.selection()
                                scroll.controller?.toEnd(animated: true)
                            }
                        } label: {
                            HStack(spacing: 6) {
                                // The header leaves "Needs you" to the request: out of sight, this says it.
                                if waiting { Text("Question").font(.ah(MacCheck.on ? .callout : .subheadline).weight(.semibold)) }
                                Image(systemName: "arrow.down").font(.system(size: MacCheck.on ? 13 : 15, weight: .semibold))
                            }
                            .foregroundStyle(emphasized ? theme.accentInk : theme.text2)
                            .padding(.horizontal, waiting ? (MacCheck.on ? 14 : 16) : 0)
                            .frame(minWidth: MacCheck.on ? 32 : 40, minHeight: MacCheck.on ? 32 : 40)
                            .ahGlass(interactive: true, fill: emphasized ? theme.accentStrong : nil, in: Capsule())
                                .touchTarget()
                        }
                        .buttonStyle(.ahPress)
                        // It goes once you've scrolled to the question, whose answers are under it.
                        .liesOverAnswers()
                        .padding(.bottom, 10)
                        .transition(.moves(.scale(scale: 0.6).combined(with: .opacity)))
                        .accessibilityIdentifier(waiting ? "jump-to-ask" : "jump-to-latest")
                        .accessibilityLabel(waiting ? "Jump to the agent's pending question" : (scroll.unseen ? "Jump to the newest message, new output" : "Jump to the newest message"))
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
                .animation(reduceMotion ? nil : .snappy(duration: 0.22), value: showsJump)
                .animation(reduceMotion ? nil : .snappy(duration: 0.22), value: waiting)
            }
            .overlay(alignment: .top) {
                if session.feed.status == .connecting, !blocks.isEmpty {
                    CatchingUp(scene: scene, key: session.key).padding(.top, 8)
                }
            }
            .overlay(alignment: .leading) {
                TranscriptRail(session: session, scene: scene, scroll: scroll)
            }
            // From the terminal's line: to the question.
            .task(id: session.goesToQuestion) {
                guard session.takeJumpToQuestion() else { return }
                await Task.yield()
                scroll.controller?.toAsk(animated: false)
            }
            // A key or a number meant for the request, with its beginning out of sight: that comes first.
            .task(id: session.sight.calls) {
                guard session.sight.takeCall() else { return }
                await Task.yield()
                scroll.controller?.toRequest()
            }
            // A link to a message: once the transcript is here, page back to it, bring it to the
            // top and mark it a moment.
            .task(id: "\(session.pendingMessage ?? -1)/\(blocks.isEmpty)") {
                guard let seq = session.pendingMessage, !blocks.isEmpty else { return }
                defer { session.pendingMessage = nil }
                guard await session.reveal(seq: seq) else {
                    scene.toast("That message isn’t in this transcript any more")
                    return
                }
                await Task.yield()
                scroll.controller?.show(seq: seq, mark: true)
            }
            .onChange(of: scene.focusRequest) { _, request in
                guard let request else { return }
                switch request.target {
                case .latest(let key) where key == session.key:
                    scroll.controller?.toEnd(animated: true)
                case .messages(let key) where key == session.key:
                    if scroll.controller?.browse() == true { browseFocused = true }
                case .turn(let key, let seq) where key == session.key:
                    Task {
                        guard await session.reveal(seq: seq) else {
                            scene.toast("That turn isn’t in this transcript any more")
                            return
                        }
                        await Task.yield()
                        scroll.controller?.show(seq: seq, mark: true, light: true)
                    }
                default:
                    break
                }
            }
            // Reading message by message: the keys go to the transcript until Esc (or a tap
            // elsewhere) gives them back.
            .focusable(scroll.browsing)
            .focused($browseFocused)
            .onKeyPress(phases: .down) { press in
                scroll.controller?.browseKey(press.key) == true ? .handled : .ignored
            }
            .onChange(of: browseFocused) { _, focused in
                if !focused { scroll.controller?.endBrowsing() }
            }
            .onChange(of: scroll.browsing) { _, browsing in
                if !browsing { browseFocused = false }
            }
            .background(theme.readingPage)
    }

    /// Why there's none to show; nil while one may still come.
    private func unavailable(_ blocks: [FeedBlock]) -> String? {
        guard session.feed.status == .unavailable, blocks.isEmpty, session.outgoing.isEmpty else { return nil }
        if session.isLive, !session.isShell, session.feed.reason == "no-transcript" { return nil }
        return session.feed.reason ?? ""
    }

    /// A fresh conversation, a transcript on its way or none to show.
    @ViewBuilder
    private func status(_ blocks: [FeedBlock]) -> some View {
        let fresh = session.isLive && !session.isShell && session.outgoing.isEmpty && blocks.isEmpty
        switch session.feed.status {
        case .unavailable where session.isLive && !session.isShell && session.feed.reason == "no-transcript":
            if fresh { StartConversation(session: session, scene: scene) }
        case .unavailable where !session.outgoing.isEmpty || !blocks.isEmpty:
            EmptyView()
        case .unavailable:
            UnavailableFeed(reason: session.feed.reason) { scene.setSurface(.terminal, for: session.key) }
        case .connecting where blocks.isEmpty && session.outgoing.isEmpty:
            ProgressView("Connecting to the transcript…")
        default:
            if fresh && session.feed.status == .live {
                StartConversation(session: session, scene: scene)
            }
        }
    }
}

private struct TranscriptRail: View {
    let session: SessionModel
    let scene: SceneModel
    let scroll: TranscriptScroll

    var body: some View {
        let items = session.railItems
        if items.count > 2 {
            // Read here, not in TranscriptCollection.body, so crossing a message boundary while
            // scrolling updates only this rail and never rebuilds or diffs TranscriptContent.
            let top = scene.scrollAnchors[session.key]?.seq
            MessageRail(items: items, active: FeedProjection.activeRail(items, topSeq: top, atLatest: top == nil) ?? items.count - 1) { item in
                guard let seq = item.seq else {
                    scroll.controller?.toEnd(animated: true)
                    return
                }
                Task {
                    guard await session.reveal(seq: seq) else { return }
                    await Task.yield()
                    scroll.controller?.show(seq: seq, mark: true, light: true)
                }
            }
        }
    }
}

private struct TranscriptCollectionHost: UIViewControllerRepresentable {
    let session: SessionModel
    let scene: SceneModel
    let scroll: TranscriptScroll
    let content: TranscriptContent
    let theme: Theme
    let hostFiles: HostFiles?

    func makeUIViewController(context: Context) -> TranscriptController {
        TranscriptController(session: session, scene: scene, scroll: scroll)
    }

    func updateUIViewController(_ controller: TranscriptController, context: Context) {
        controller.applyEnvironment(theme: theme, hostFiles: hostFiles, reduceMotion: context.environment.accessibilityReduceMotion)
        controller.update(content)
    }
}

/// Lays out, then puts the transcript where its anchor says, in the same pass.
private final class TranscriptCollectionView: UICollectionView {
    var afterLayout: (() -> Void)?
    /// Laying out: what moves the view meanwhile is the layout, not anyone scrolling.
    private(set) var laying = false
    /// The next layout moves in a spring, `.snappy`'s (a row folding or unfolding), and the row
    /// that changed height, with its new one.
    var animatesNextLayout: (cell: TranscriptCell?, height: CGFloat)?
    /// `.snappy`'s spring, which a SwiftUI row's own animations use.
    static let resizeSpring = (duration: 0.5, bounce: 0.15)

    #if DEBUG
    /// A finger on it, for tests: nothing there can put one down.
    var finger: TranscriptController.Finger?
    override var isTracking: Bool { finger.map { $0 != .gone } ?? super.isTracking }
    override var isDragging: Bool { finger.map { $0 != .resting } ?? super.isDragging }
    override var isDecelerating: Bool { finger.map { $0 == .gone } ?? super.isDecelerating }
    /// How often it has laid out.
    private(set) var passes = 0
    #endif

    override func layoutSubviews() {
        guard let (cell, height) = animatesNextLayout else { return lay() }
        animatesNextLayout = nil
        // The row first takes its new height and draws what it now shows there, at once; then
        // only its cell moves, growing or folding over it, clipped. Resized in the animation
        // instead, the row's hosting view took it as SwiftUI's own and laid the row out again in
        // it from the old height: a card unfolding drew its header sliding up over its own
        // details, and folding, its details sliding up over the header.
        if let cell {
            cell.resizingTo = height
            UIView.performWithoutAnimation {
                cell.setNeedsLayout()
                cell.layoutIfNeeded()
            }
        }
        // The rows' frames and the view's place, both set in here, move with the row. UIKit's
        // own spring: given SwiftUI's animation, the SwiftUI in the rows took it as its own too.
        UIView.animate(springDuration: Self.resizeSpring.duration, bounce: Self.resizeSpring.bounce) { self.lay() }
        cell?.resizingTo = nil
    }

    private func lay() {
        #if DEBUG
        passes += 1
        #endif
        laying = true
        super.layoutSubviews()
        laying = false
        afterLayout?()
    }

    /// The rows' column keeps to the sideways insets (`TranscriptLayout`): lay it out again
    /// when they change without the bounds changing (the vertical bar coming or going).
    override func safeAreaInsetsDidChange() {
        super.safeAreaInsetsDidChange()
        collectionViewLayout.invalidateLayout()
    }
}

@MainActor
final class TranscriptController: UIViewController, UICollectionViewDelegate, UIGestureRecognizerDelegate {
    enum Anchor: Equatable {
        /// At the newest message: what comes keeps it in view.
        case end
        /// Reading: this row stays this far below the bar.
        case row(TranscriptItem, CGFloat)
    }

    static let slack: CGFloat = 48

    let session: SessionModel
    let scene: SceneModel
    let scroll: TranscriptScroll
    var theme = Theme.system
    var hostFiles: HostFiles?
    var reduceMotion = false

    private var collectionView: TranscriptCollectionView!
    /// The transcript's scroll view, for what overlays its edges to shape their soft edge
    /// (`UIScrollEdgeElementContainerInteraction`); nil until it's loaded.
    var scrollView: UIScrollView? { isViewLoaded ? collectionView : nil }
    private var dataSource: UICollectionViewDiffableDataSource<Int, TranscriptItem>!
    private var content = TranscriptContent()
    private var blocksByID: [String: (block: FeedBlock, index: Int)] = [:]
    /// Monotonic versions so a recycled cell handed back for the same unchanged item skips
    /// rebuilding its `UIHostingConfiguration`.
    private var globalVersion = 0
    private var itemVersions: [TranscriptItem: Int] = [:]
    private var anchor: Anchor = .end { didSet { openedAtEnd = false } }
    /// The row the anchor holds was unfolded with the end in view (`hold`): reading it isn't
    /// reading back. Folded again, or while the end is still within reach, you're at the end.
    private var openedAtEnd = false
    private var top: CGFloat = 0
    private var bottom: CGFloat = 0
    /// A scroll of ours under way (to the end, to a message): the anchor waits for it. When it
    /// began, so one that never reported its end can't hold the transcript still for good.
    private var scrolling: Date?
    private var placing = false
    /// Waiting for a finger to lift (`placeOnceLifted`).
    private var lifting: Task<Void, Never>?
    /// A snapshot going in: the collection view moving the view meanwhile isn't anyone scrolling.
    private var applying = false
    /// The block the keyboard is on, reading back message by message (↑↓ or k/j).
    private var browsing: Int?
    /// What you just sent and the agent's working row, not yet on screen: they arrive in motion.
    private var arriving: Set<TranscriptItem> = []
    /// Turns a page carried on (its block's key → the row it was drawn in).
    private var aliases: [String: String] = [:]
    /// The row being read, grown at its top by a page that carried its turn on, and how tall it
    /// was: once it's measured again, what was read stays where it was.
    private var growing: (item: TranscriptItem, height: CGFloat)?
    /// A question just came in, not yet measured.
    private var askArrived: TranscriptItem?
    /// Outgoing message IDs handled by the experimental send flight (suppresses Arrival double-animation).
    private var flownOutgoingIDs: Set<Int> = []
    #if DEBUG
    /// After every placing and scroll: the layout probe reads where the transcript is.
    var placed: (() -> Void)?
    /// The words as they were drawn, frame by frame, for the layout probe: under the last touch, and at rest since.
    private(set) var pull: Watched?
    private(set) var rest: Watched?
    private var wordsWatch: (frames: CADisplayLink, drawn: CFRunLoopObserver)?
    private var wordsDue = false
    /// How often the list had laid out when content last went in.
    private var passesAtUpdate = -1
    /// The last look was left out (`Watched.skipped`).
    private var skippedLast = false
    private var wordsLast: (words: String, y: CGFloat, finger: CGFloat?)?
    #endif

    init(session: SessionModel, scene: SceneModel, scroll: TranscriptScroll) {
        self.session = session
        self.scene = scene
        self.scroll = scroll
        super.init(nibName: nil, bundle: nil)
        scroll.controller = self
    }

    @MainActor required dynamic init?(coder: NSCoder) { fatalError() }

    /// Runs while a push (or pop) brings this screen in. UIKit fades the soft top edge out for the
    /// push: the transcript's edge effect, made as it comes into the window mid-push, gets an
    /// opacity animation from 1 to 0 on its blur layers, scrubbed with the transition and taken
    /// off only when it ends. The words read sharp under the bar for the whole slide, and the
    /// blur cut in after it.
    private var edgeKeeper: CADisplayLink?

    override func viewIsAppearing(_ animated: Bool) {
        super.viewIsAppearing(animated)
        #if DEBUG
        watchWords()
        #endif
        guard let coordinator = transitionCoordinator, edgeKeeper == nil else { return }
        let link = CADisplayLink(target: self, selector: #selector(keepEdges))
        link.add(to: .main, forMode: .common)
        edgeKeeper = link
        coordinator.animate(alongsideTransition: nil) { [weak self] _ in
            self?.edgeKeeper?.invalidate()
            self?.edgeKeeper = nil
        }
    }

    /// The reactions are this screen's: leaving it (another session, a sheet over it) puts them away.
    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        #if DEBUG
        if let wordsWatch {
            wordsWatch.frames.invalidate()
            CFRunLoopRemoveObserver(CFRunLoopGetMain(), wordsWatch.drawn, .commonModes)
        }
        wordsWatch = nil
        #endif
        reactions?.dismiss(animated: false)
        // Left while it was still moving: here is where you were.
        publish(resting: true)
    }

    /// Takes the transition's fade off the edge effect's blur, each frame until the push ends (the
    /// effect is made a few frames in).
    @objc private func keepEdges() {
        guard let collectionView else { return }
        func keep(_ layer: CALayer) {
            if layer.animation(forKey: "opacity") != nil, NSStringFromClass(type(of: layer)).contains("Backdrop") {
                layer.removeAnimation(forKey: "opacity")
            }
            layer.sublayers?.forEach(keep)
        }
        for view in collectionView.subviews where !(view is UICollectionReusableView) { keep(view.layer) }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        let layout = TranscriptLayout()
        layout.item = { [weak self] path in self?.dataSource.itemIdentifier(for: path) }
        if MacCheck.on { layout.gap = { [weak self] above, below in self?.gap(above, below) ?? TranscriptLayout.spacing } }
        collectionView = TranscriptCollectionView(frame: view.bounds, collectionViewLayout: layout)
        collectionView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        collectionView.backgroundColor = .clear
        collectionView.contentInsetAdjustmentBehavior = .never
        collectionView.alwaysBounceVertical = true
        collectionView.delegate = self
        collectionView.accessibilityIdentifier = "transcript"
        collectionView.topEdgeEffect.style = .soft
        collectionView.bottomEdgeEffect.style = .soft
        collectionView.afterLayout = { [weak self] in
            self?.place()
            self?.backAtEnd()
        }
        view.addSubview(collectionView)

        let registration = UICollectionView.CellRegistration<TranscriptCell, TranscriptItem> { [weak self] cell, _, item in
            guard let self else { return }
            let token = TranscriptCell.Token(item: item, global: self.globalVersion, version: self.itemVersions[item] ?? 0, isLive: self.session.isLive)
            if cell.configuredToken == token, cell.contentConfiguration != nil {
                return
            }
            cell.item = item
            cell.configuredToken = token
            // A row growing or folding in an animation is drawn inside its cell as it goes. Not a
            // message on its way, whose "Sending…" hangs below it.
            cell.clipsRow = { if case .outgoing = item { false } else { true } }()
            cell.contentConfiguration = UIHostingConfiguration { self.row(item, in: cell) }.margins(.all, 0)
            cell.backgroundConfiguration = .clear()
            self.configureSwipe(on: cell, for: item)
        }
        dataSource = UICollectionViewDiffableDataSource(collectionView: collectionView) { collectionView, indexPath, item in
            collectionView.dequeueConfiguredReusableCell(using: registration, for: indexPath, item: item)
        }

        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
        tap.cancelsTouchesInView = false
        tap.delegate = self
        collectionView.addGestureRecognizer(tap)
        editMenu = UIEditMenuInteraction(delegate: self)
        collectionView.addInteraction(editMenu)
        // Words selected put a message's menu away (`WideSelection`): its own menu shows instead.
        NotificationCenter.default.addObserver(self, selector: #selector(selectionBegan), name: WideSelection.began, object: nil)

        if let left = scene.scrollAnchors[session.key], let seq = left.seq { returning = (seq, CGFloat(left.offset)) }
    }

    /// The place to come back to (the message, and where its top was under the bar), held until
    /// that message is in the transcript.
    private var returning: (seq: Int, fromTop: CGFloat)?
    private var pagingBack = false

    /// A message's actions, shown where a brief tap on it was (`MessageActions`).
    private var editMenu: UIEditMenuInteraction!
    /// The message a tap just landed on, and the row whose menu is showing.
    private var tappedMessage: TranscriptItem?
    private var menuItem: TranscriptItem?
    /// Where the last tap was, and when one last put something away (the keyboard, the
    /// settings, selected words, a message's menu): a tap that does that does only that.
    private var tapPoint: CGPoint?
    private var dismissedAt: Date?
    /// As `dismissedAt`, but for the keyboard: a tap on a quote goes there though it puts that away too.
    private var letGoAt: Date?
    private var menuScheduled = false

    // MARK: Rows

    /// A Mac's rhythm: the widest gap is where the speaker changes, and one turn's rows stand close.
    private func gap(_ above: TranscriptItem, _ below: TranscriptItem) -> CGFloat {
        func yours(_ item: TranscriptItem) -> Bool {
            switch item {
            case .outgoing: true
            case .block(let id): blocksByID[id]?.block.isPrompt == true
            default: false
            }
        }
        if yours(above) != yours(below) { return MacSpace.xl }
        return below.asks ? MacSpace.l : MacSpace.s
    }

    @ViewBuilder
    private func row(_ item: TranscriptItem, in cell: TranscriptCell) -> some View {
        let arrives = arriving.contains(item)
        Group {
            switch item {
            case .older:
                EarlierMessagesButton(phase: content.older, live: content.live) { [weak self] in self?.loadOlder(pressed: true) }
                    .frame(maxWidth: .infinity)
            case .unread:
                UnavailableFeed(reason: content.unavailable) { [scene, session] in scene.setSurface(.terminal, for: session.key) }
                    .fixedSize(horizontal: false, vertical: true)
            case .block(let id):
                if let entry = blocksByID[id] {
                    let block = entry.block, index = entry.index
                    VStack(alignment: .leading, spacing: 0) {
                        if let day = content.dayBreaks[block.id] {
                            DayDivider(at: day)
                                .padding(.bottom, TranscriptLayout.spacing)
                        }
                        BlockRow(block: block, session: session, scene: scene, stepsHidden: content.stepsHidden, isLast: index == content.blocks.count - 1,
                                 answer: content.blocks.indices.contains(index + 1) && content.blocks[index + 1].isUser ? content.blocks[index + 1].text : nil)
                            .padding(.horizontal, 2)
                            .modifier(JumpHighlight(blockID: block.id, active: content.linked == block.id, place: content.linkedPlace, nonce: content.highlightNonce, light: content.highlightLight, browsing: browsing == index))
                            .accessibilityActions {
                                if session.isLive && block.hasText {
                                    let session = self.session, scene = self.scene
                                    Button("Quote in Composer") {
                                        if block.isUser { session.composer.quoteOwn(block.text) }
                                        else { session.composer.addSnippet(kind: .quote, body: block.text) }
                                        scene.requestFocus(.composer(session.key))
                                    }
                                    if block.isUser {
                                        Button("Reuse in Composer") {
                                            session.composer.addSnippet(kind: .reuse, body: block.text)
                                            scene.requestFocus(.composer(session.key))
                                        }
                                    }
                                    // The reactions a swipe left offers, to all of the reply (VIEW-5).
                                    if block.isAgent {
                                        ForEach(Reaction.all) { reaction in
                                            Button("React \(reaction.words)") {
                                                session.composer.react(to: block.text, with: reaction, working: session.working)
                                            }
                                        }
                                    }
                                }
                            }
                        if let end = content.ends[block.id] {
                            // The line under a reply and the room over it: a tap there is on the reply.
                            TurnFooter(end: end)
                                .padding(.top, MacSpace.s)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .contentShape(Rectangle())
                                .onTapGesture { [weak self] in self?.messageTapped(item) }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .coordinateSpace(.named(JumpHighlight.row))
                }
            case .outgoing(let id):
                if let item = content.outgoing.first(where: { $0.id == id }) {
                    let suppressArrival = flownOutgoingIDs.contains(id)
                    VStack(alignment: .trailing, spacing: 6) {
                        // The first of today's while the transcript ends on another day: the
                        // divider the host's copy of it will have, so it stays where it is.
                        if item.id == content.outgoing.first?.id, let last = content.blocks.last(where: { $0.at > 0 }),
                           !Calendar.current.isDateInToday(Date(timeIntervalSince1970: last.at / 1000)) {
                            DayDivider(at: Date().timeIntervalSince1970 * 1000)
                                .padding(.bottom, TranscriptLayout.spacing)
                        }
                        UserBubble(text: item.text, pending: !item.waitingOn.isEmpty ? nil : item.state == .sending ? "Sending…" : "Sent", captionHangs: true)
                        if !item.waitingOn.isEmpty { UploadBar(outbox: session.outbox, item: item) }
                    }
                    // Where the host's copy of it will be: its rows stand 2 in.
                    .padding(.horizontal, 2)
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    // Springs up out of the box it was typed in (suppressed when send-flight handles arrival).
                    .modifier(Arrival(style: .spring, active: arrives && !suppressArrival, reduceMotion: reduceMotion))
                }
            case .working:
                if let working = content.working {
                    WorkingRow(since: working.since, detail: working.detail, toolKind: working.toolKind, queued: working.queued, hardwareKeyboard: working.hardwareKeyboard, steps: working.steps) { [weak self, session] in
                        self?.willResize(.working)
                        withAnimation(.moves(.snappy)) { session.stepsShown.toggle() }
                    }
                    // A new turn (the newest message you sent) starts the clock again.
                    .id("working-" + (content.blocks.last { if case .user = $0 { return true } else { return false } }?.id ?? ""))
                    .modifier(Arrival(style: .rise, active: arrives, reduceMotion: reduceMotion))
                }
            case .over(let run):
                if let over = content.over.first(where: { $0.id == run }) {
                    // As the host's own word of it will be drawn, in the same place.
                    AhSays(from: over.from, text: over.text).padding(.horizontal, 2)
                }
            case .question(let run):
                // Follows the session itself, as the request does.
                QuestionRow(session: session, run: run)
                    .modifier(Arrival(style: .rise, active: arrives, reduceMotion: reduceMotion))
            case .ask:
                // Follows the session itself (what it asks, what's been picked), not the content.
                AskRow(session: session, scene: scene)
                    .modifier(Arrival(style: .rise, active: arrives, reduceMotion: reduceMotion))
            }
        }
        .environment(\.theme, theme)
        .environment(\.hostFiles, hostFiles)
        .environment(\.pictureLook, content.pictureLook)
        .environment(\.rowWillResize) { [weak self] in self?.willResize(item) }
        .environment(\.messageTapped) { [weak self] in self?.messageTapped(item) }
        .environment(\.goesToQuoted) { [weak self] quote in self?.goToQuoted(quote, from: item) }
        .environment(\.openSubagent, subagentOpener)
        .tint(theme.accent)
        .font(.ah(.body))
        // As tall as it is, whatever the cell's height: what it measures is the row's height.
        .fixedSize(horizontal: false, vertical: true)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { [weak self, weak cell] height in
            // Only from the cell showing it: one reused for another row still draws this one a
            // moment, and told its height too (with a footer or without), the two took turns.
            guard cell?.item == item else { return }
            self?.measured(item, height)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        // From the cell's top, under the status bar too: a row reaching under it was pushed
        // down by the safe area there, its footer drawn over the row after it.
        .ignoresSafeArea()
        .onAppear { [weak self] in
            // Arrived: drawn again later (scrolled back to), it's simply there.
            if arrives { self?.arriving.remove(item) }
        }
    }

    // MARK: Content

    func applyEnvironment(theme: Theme, hostFiles: HostFiles?, reduceMotion: Bool) {
        let changed = self.theme != theme || self.reduceMotion != reduceMotion || self.hostFiles?.place != hostFiles?.place || self.hostFiles?.away != hostFiles?.away
        self.theme = theme
        self.hostFiles = hostFiles
        self.reduceMotion = reduceMotion
        guard changed else { return }
        globalVersion &+= 1
        // The rows on screen too: the content may be the same as it was, and `update` leaves them then.
        if isViewLoaded { redraw(dataSource.snapshot().itemIdentifiers) }
    }

    func update(_ new: TranscriptContent) {
        guard new != content else { return }
        let old = content
        if new.epoch != old.epoch || new.stepsHidden != old.stepsHidden || new.pictureLook != old.pictureLook {
            globalVersion &+= 1
        }
        let oldItems = Set(dataSource.snapshot().itemIdentifiers)
        // A page going in above that carries on the turn at the top: the turn comes back keyed
        // by the page's first entry. It stays the row it was (a new one would go in at its
        // estimated height and be drawn over its neighbours until measured), and grows at its
        // top by the page's part of it.
        if new.epoch != old.epoch { aliases = [:] }
        var merged: TranscriptItem?
        if let first = old.blocks.first, case .agent = first, !new.blocks.contains(where: { $0.id == first.id }),
           let into = new.blocks.last(where: { $0.seq <= first.seq }), case .agent = into, into.id != first.id {
            aliases[into.id] = item(first.id).blockID
            merged = .block(aliases[into.id]!)
        }
        // The message being read stays the one, whatever came in above it.
        let reading = browsing.flatMap { old.blocks.indices.contains($0) ? item(old.blocks[$0].id) : nil }
        content = new
        older.connection(live: new.live, losses: new.losses)
        if scroll.told.older != older.phase { scroll.tell { $0.older = older.phase } }
        blocksByID = Dictionary(uniqueKeysWithValues: new.blocks.enumerated().map { (item($0.element.id).blockID, ($0.element, $0.offset)) })
        // A drag down the transcript takes the keyboard with it, under the finger; the dock rides
        // its top (the keyboard layout guide follows the drag).
        collectionView.keyboardDismissMode = scene.hardwareKeyboard ? .none : .interactive
        if browsing != nil { browsing = new.blocks.firstIndex { item($0.id) == reading } ?? new.blocks.indices.last }

        // Reading back, the anchor is where the finger left the view (a page may go in above). Only
        // a finger that moves it reads: under one that rests, what came in since put the end out of
        // reach, and the conversation took that for reading further up.
        if collectionView.isDragging || collectionView.isDecelerating {
            readAnchor()
        } else if collectionView.isTracking, anchor == .end, under == nil || laidOut {
            under = rowInView()
        }
        // A page going in above as a fling bounces off the top: the bounce would carry on from
        // where the page puts the view, back down a step. There's more above now; it stops.
        let prepended = !old.blocks.isEmpty && new.blocks.first?.id != old.blocks.first?.id
        if prepended, collectionView.isDecelerating, collectionView.contentOffset.y < -collectionView.contentInset.top {
            collectionView.setContentOffset(collectionView.contentOffset, animated: false)
        }
        // The message at the top gets its day over it once the page has the day before: it grows at its top too.
        var grows = merged
        if grows == nil, prepended, let first = old.blocks.first, old.dayBreaks[first.id] != new.dayBreaks[first.id] { grows = item(first.id) }
        if let grows, held == grows, let height = frame(of: grows)?.height {
            growing = (grows, height)
        }

        var snapshot = NSDiffableDataSourceSnapshot<Int, TranscriptItem>()
        snapshot.appendSections([0])
        snapshot.appendItems(items(new))
        // Rows whose content changed draw again where they are; the rest stay as they were.
        let oldBlocks = Dictionary(uniqueKeysWithValues: old.blocks.enumerated().map { (item($0.element.id), ($0.element, $0.offset == old.blocks.count - 1)) })
        var changed: [TranscriptItem] = []
        for (index, block) in new.blocks.enumerated() where oldItems.contains(item(block.id)) {
            let last = index == new.blocks.count - 1
            if let was = oldBlocks[item(block.id)], was.0 == block, was.1 == last, old.stepsHidden == new.stepsHidden, old.pictureLook == new.pictureLook, old.ends[block.id] == new.ends[block.id], old.dayBreaks[block.id] == new.dayBreaks[block.id], (old.linked == block.id) == (new.linked == block.id), old.highlightNonce == new.highlightNonce || new.linked != block.id { continue }
            changed.append(item(block.id))
        }
        for item in new.outgoing where oldItems.contains(.outgoing(item.id)) && old.outgoing.first(where: { $0.id == item.id }) != item {
            changed.append(.outgoing(item.id))
        }
        if oldItems.contains(.working), new.working != nil, old.working != new.working || old.blocks.last?.id != new.blocks.last?.id { changed.append(.working) }
        if oldItems.contains(.older), new.hasOlder, old.older != new.older || old.live != new.live { changed.append(.older) }
        for changedItem in changed { itemVersions[changedItem, default: 0] &+= 1 }
        snapshot.reconfigureItems(changed)

        // What you send, and the agent setting to work on it, come in moving; the transcript
        // arriving (or a new copy of it) is simply there. Suppress Arrival on an eligible short text
        // send whose experimental flight arc is armed so the same row is never double-animated.
        var flightCandidate: Int?
        if let newest = new.outgoing.last, !oldItems.contains(.outgoing(newest.id)), newest.waitingOn.isEmpty, scroll.hasArmedFlight?() == true {
            flownOutgoingIDs.insert(newest.id)
            flightCandidate = newest.id
        }
        if !old.blocks.isEmpty || !old.outgoing.isEmpty || new.blocks.isEmpty {
            for item in new.outgoing where !oldItems.contains(.outgoing(item.id)) && !flownOutgoingIDs.contains(item.id) {
                arriving.insert(.outgoing(item.id))
            }
        }
        if new.working != nil, !oldItems.contains(.working), !old.outgoing.isEmpty || new.outgoing.count > old.outgoing.count { arriving.insert(.working) }
        // Your message, now the host's: the same bubble in the same place (the line under it hung
        // below its row), darkening from "sending".
        var landed: TranscriptItem?
        if old.outgoing.contains(where: { gone in !new.outgoing.contains { $0.id == gone.id } }),
           let turn = new.blocks.last, case .user = turn, !oldItems.contains(item(turn.id)), !old.blocks.isEmpty {
            landed = item(turn.id)
        }
        // A question coming in rises in; once it's measured, a long one shows its top.
        let came = new.cards.filter { !oldItems.contains($0) }
        if !old.blocks.isEmpty { arriving.formUnion(came) }
        if let first = came.first { askArrived = first }
        // Answered while you read it: back to the end, where the conversation goes on.
        if case .row(let row, _) = anchor, row.asks, !new.cards.contains(row) { anchor = .end }
        arriving.formIntersection(snapshot.itemIdentifiers)
        for arrivingItem in arriving { itemVersions[arrivingItem, default: 0] &+= 1 }

        let more = grewBelow(old, new, in: snapshot.itemIdentifiers, had: oldItems)
        // Unfolded with the end still in reach: what comes is followed, as at the end.
        if more, atEnd { anchor = .end }
        // Another question under one you may be about to answer: that one stays under the finger, and the way
        // down says there's more. (The terminal's request is the last: it stays where it is at the end.)
        if anchor == .end, !new.ask, came.contains(where: { $0 != .ask }), let first = old.cards.first(where: { inSight($0) && new.cards.contains($0) }), let top = fromTop(of: first) {
            anchor = .row(first, top)
            askArrived = nil
        }
        applying = true
        // Rows take their new content as it is, never in an animation that's under way.
        var still = Transaction()
        still.disablesAnimations = true
        withTransaction(still) {
            if new.epoch != old.epoch {
                dataSource.applySnapshotUsingReloadData(snapshot)
            } else {
                dataSource.apply(snapshot, animatingDifferences: false)
            }
        }
        applying = false
        // Scrolled back, more at the end is news (the transcript first arriving isn't).
        if anchor != .end, more, !old.blocks.isEmpty { scroll.tell { $0.unseen = true } }
        // What you send is what you look at next.
        if new.outgoing.count > old.outgoing.count {
            returning = nil
            anchor = .end
            endBrowsing()
        }
        place()
        #if DEBUG
        passesAtUpdate = collectionView.passes
        #endif
        if let landed, let path = dataSource.indexPath(for: landed) {
            collectionView.layoutIfNeeded()
            if let cell = collectionView.cellForItem(at: path), scroll.onOutgoingLanded?(cell) != true, !reduceMotion {
                cell.contentView.alpha = 0.75
                UIView.animate(.snappy) { cell.contentView.alpha = 1 }
            }
        }
        if let id = flightCandidate, let path = dataSource.indexPath(for: .outgoing(id)) {
            collectionView.layoutIfNeeded()
            if let cell = collectionView.cellForItem(at: path),
               let frame = collectionView.layoutAttributesForItem(at: path)?.frame {
                scroll.onOutgoingPlaced?(cell, frame, collectionView)
            }
        }
    }

    /// Something came in at the end: another row below the last message there was, or more in that
    /// message. An older page going in above isn't news, nor is what it adds to the top of a turn.
    private func grewBelow(_ old: TranscriptContent, _ new: TranscriptContent, in rows: [TranscriptItem], had: Set<TranscriptItem>) -> Bool {
        guard let was = old.blocks.last, let now = new.blocks.last else { return new.items.count > old.items.count }
        guard let last = rows.lastIndex(of: item(was.id)) else { return true }
        if rows[(last + 1)...].contains(where: { !had.contains($0) }) { return true }
        if was.id != now.id, case .agent(_, _, _, let before) = was, case .agent(_, _, _, let after) = now { return before.last != after.last }
        return was != now
    }

    /// A row about to fold or unfold in `.snappy`, and when it said so.
    private var resizing: (item: TranscriptItem, at: Date)?

    private func willResize(_ item: TranscriptItem) {
        resizing = (item, .now)
    }

    /// A row drew at a new height: laid out again at it before the frame is shown.
    private func measured(_ item: TranscriptItem, _ height: CGFloat) {
        // Where it is before the layout has the new height.
        let held = resizing?.item == item ? fromTop(of: item) : nil
        guard let layout = collectionView.collectionViewLayout as? TranscriptLayout, layout.set(height, for: item) else { return }
        // Folding or unfolding as you asked: what's around it moves with it, in its animation.
        if let resizing, resizing.item == item {
            self.resizing = nil
            if let held { hold(item, held) }
            if Date.now.timeIntervalSince(resizing.at) < 0.5, !reduceMotion, let height = layout.height(of: item) {
                collectionView.animatesNextLayout = (dataSource.indexPath(for: item).flatMap { collectionView.cellForItem(at: $0) as? TranscriptCell }, height)
            }
        }
        // A question taller than the room, just in at the end: its first question in view, not
        // its last button.
        if item == askArrived {
            askArrived = nil
            if anchor == .end, height > placement.room - Self.slack { anchor = .row(item, 8) }
        }
        collectionView.setNeedsLayout()
    }

    /// What you tapped stays where you tapped it: the row it's in is the one that's held, so it
    /// grows and folds downwards. Held at the end instead, or at the first row below it, a long one
    /// pushed its own heading off the top. Not the working row, whose tap changes the rows over it.
    private func hold(_ item: TranscriptItem, _ fromTop: CGFloat) {
        guard item != .working, scrolling == nil else { return }
        let fromEnd = anchor == .end || openedAtEnd
        anchor = .row(item, fromTop)
        heldAt = collectionView.contentOffset.y
        openedAtEnd = fromEnd
    }

    /// How far below the bar a row's top is.
    private func fromTop(of item: TranscriptItem) -> CGFloat? {
        frame(of: item).map { $0.minY - collectionView.contentOffset.y - top }
    }

    /// At the newest message, or a tap away from it: a row unfolded there leaves the end in reach.
    private var atEnd: Bool {
        anchor == .end || (openedAtEnd && placement.below(collectionView.contentOffset.y) <= Self.slack)
    }

    /// What was unfolded at the end is folded again, and the end is where it was: what comes is
    /// followed as before. Not before the layout has the row's new height.
    private func backAtEnd() {
        guard openedAtEnd, scrolling == nil, !collectionView.isTracking, (collectionView.collectionViewLayout as? TranscriptLayout)?.current == true,
              placement.below(collectionView.contentOffset.y) < 0.5 else { return }
        anchor = .end
        publish()
    }

    /// The row a block is drawn in: its own, or the one of the turn a page carried it on from.
    private func item(_ blockID: String) -> TranscriptItem { .block(aliases[blockID] ?? blockID) }

    private func items(_ content: TranscriptContent) -> [TranscriptItem] {
        content.items.map { if case .block(let id) = $0 { item(id) } else { $0 } }
    }

    func setInsets(top: CGFloat, bottom: CGFloat) {
        guard abs(top - self.top) > 0.5 || abs(bottom - self.bottom) > 0.5 else { return }
        if atEnd { anchor = .end }
        under = nil
        self.top = top
        self.bottom = bottom
        place()
        collectionView.layoutIfNeeded()
    }

    // MARK: Placing

    private var placement: TranscriptPlacement {
        TranscriptPlacement(height: collectionView.bounds.height, top: top, bottom: bottom, content: collectionView.collectionViewLayout.collectionViewContentSize.height)
    }

    /// The view's offset when the anchor was last read, or the view put where it says.
    private var heldAt: CGFloat = 0

    /// While a finger or a fling has the view at the end: the row at its top, and how far that is below the bar. The
    /// end waits for them, and what comes in meanwhile (a page above) moves nothing they're on.
    private var under: (item: TranscriptItem, fromTop: CGFloat)?

    /// The row that stays where it is.
    private var held: TranscriptItem? {
        if case .row(let item, _) = anchor { item } else { under?.item }
    }

    /// Someone has the view: a finger on it, or the fling or the spring back after one.
    private var moving: Bool { collectionView.isTracking || collectionView.isDecelerating }

    /// Every row is laid out at the height it drew at.
    private var laidOut: Bool { (collectionView.collectionViewLayout as? TranscriptLayout)?.current != false }

    /// Where the anchor puts the view.
    private func target(_ placement: TranscriptPlacement) -> CGFloat {
        let now = collectionView.contentOffset.y, moving = moving ? now : nil
        let item: TranscriptItem
        var fromTop: CGFloat
        switch anchor {
        case .row(let row, let distance): (item, fromTop) = (row, distance)
        case .end:
            guard moving != nil, let under else { return placement.end }
            (item, fromTop) = under
        }
        // Come back to the middle of a long message that hasn't been drawn yet: its top first,
        // so it is, then its place in it. At its guessed height that place is somewhere below it.
        if fromTop < 0, (collectionView.collectionViewLayout as? TranscriptLayout)?.height(of: item) == nil { fromTop = 0 }
        // Gone (a new copy of the transcript without it): held where it is, never off to
        // the end while you read.
        guard let frame = frame(of: item) else { return placement.within(now, moving: moving) }
        if let growing, growing.item == item, abs(frame.height - growing.height) > 0.5 {
            fromTop -= frame.height - growing.height
            if anchor == .end { under = (item, fromTop) } else { anchor = .row(item, fromTop) }
            self.growing = nil
        }
        return placement.offset(rowTop: frame.minY, fromTop: fromTop, moving: moving)
    }

    private func frame(of item: TranscriptItem) -> CGRect? {
        dataSource.indexPath(for: item).flatMap { collectionView.layoutAttributesForItem(at: $0)?.frame }
    }

    /// Puts the transcript where the anchor says, every layout. A row being read holds still even
    /// while a finger or a fling moves the view: its anchor is read again at every scroll, so
    /// what this undoes is only what the layout moved (a page going in above, rows measured
    /// again), past an edge as well. The end waits while a finger has it, what's under the finger held
    /// meanwhile, and everything waits for a scroll of ours.
    private func place(force: Bool = false) {
        guard let collectionView, !placing, collectionView.bounds.height > 0 else { return }
        placing = true
        defer { placing = false }
        returnIfReady()
        let placement = placement
        let inset = UIEdgeInsets(top: placement.top + placement.pad, left: 0, bottom: placement.bottom, right: 0)
        if collectionView.contentInset != inset {
            let was = collectionView.contentOffset.y
            collectionView.contentInset = inset
            // UIKit puts a view that's past an edge back to it for this.
            if moving, collectionView.contentOffset.y != was { collectionView.contentOffset.y = was }
            collectionView.verticalScrollIndicatorInsets = UIEdgeInsets(top: placement.top, left: 0, bottom: placement.bottom, right: 0)
        }
        // A scroll of ours that never said it ended (taken over by another) has.
        if let since = scrolling, Date.now.timeIntervalSince(since) > 1.5 { scrolling = nil }
        if scrolling != nil, !force { return }
        let waits = moving && anchor == .end
        if !waits { under = nil }
        if waits, under == nil { return placeOnceLifted() }
        let target = target(placement)
        if abs(collectionView.contentOffset.y - target) > 0.5 {
            collectionView.contentOffset.y = target
        }
        heldAt = collectionView.contentOffset.y
        if waits { return placeOnceLifted() }
        publish()
        // Near the top once it's placed (a short first page): the page before is read in, as it
        // would be on the way up.
        if nearTop { loadOlder() } else { older.awayFromTop() }
        #if DEBUG
        placed?()
        #endif
    }

    /// A finger resting on it (a tap, a long press) lifts without a drag, and nothing says so: the
    /// end, which waited for it, is gone to then. A drag or a fling says when it's done (`settled`),
    /// and is left alone till it has: one that began with a rest has gone from the end by the time it's let go.
    private func placeOnceLifted() {
        guard collectionView.isTracking, lifting == nil else { return }
        lifting = Task { [weak self] in
            while self?.collectionView.isTracking == true { try? await Task.sleep(for: .milliseconds(50)) }
            guard let self else { return }
            lifting = nil
            if anchor == .end, !collectionView.isDragging, !collectionView.isDecelerating { place() }
        }
    }

    /// The anchor from where the view is: the end if it's within reach, else the first row whose
    /// top is in view, or the one running through the top of the view if none is. The first: a
    /// page going in above adds to the turn at the very top (and rows above get measured), and a
    /// row below them stays where it was. Never the button for earlier messages, which a page
    /// going in leaves at the top.
    ///
    /// A row that has drawn at another height since the last layout (the turn a page added to) would
    /// be read where it pushes the rest to, and the push would stay. What was held moves by the
    /// scroll alone then and is put there first.
    private func readAnchor() {
        if !laidOut {
            let scrolled = heldAt - collectionView.contentOffset.y
            if case .row(let item, let fromTop) = anchor {
                anchor = .row(item, fromTop + scrolled)
                place()
            } else if moving, let was = under {
                under = (was.item, was.fromTop + scrolled)
                place()
            }
        }
        let placement = placement
        let offset = collectionView.contentOffset.y
        heldAt = offset
        let row = rowInView()
        if placement.below(offset) <= Self.slack {
            anchor = .end
            under = moving ? row : nil
        } else if let row {
            anchor = .row(row.item, row.fromTop)
        }
        publish()
    }

    /// The first row whose top is in view, or the one running through the top of the view, and how far below the bar it is.
    private func rowInView() -> (item: TranscriptItem, fromTop: CGFloat)? {
        let line = collectionView.contentOffset.y + placement.top, room = placement.room
        let rows = collectionView.indexPathsForVisibleItems.sorted().compactMap { path -> (item: TranscriptItem, fromTop: CGFloat)? in
            guard let item = dataSource.itemIdentifier(for: path), item != .older,
                  let frame = collectionView.layoutAttributesForItem(at: path)?.frame, frame.maxY > line else { return nil }
            return (item, frame.minY - line)
        }
        return rows.first { $0.fromTop >= 0 && $0.fromTop < room } ?? rows.first
    }

    /// `resting`: the view is where it was left, not on its way. How far into the message that is
    /// is saved only then: what watches the place (the rail) needn't draw again at every step.
    private func publish(resting: Bool = false) {
        let atEnd = atEnd
        let offscreen = isAskOffscreen()
        scroll.tell {
            $0.atBottom = atEnd
            if atEnd { $0.unseen = false }
            $0.askOffscreen = offscreen
        }
        // The restoration anchor: the block at the top of the screen, or none at the newest. Not
        // before the last one is back: the end, where the view waits for it, isn't where you were.
        guard returning == nil else { return }
        var saved = SceneSnapshot.ScrollAnchor(seq: nil, offset: 0)
        if !openedAtEnd, case .row(.block(let id), let fromTop) = anchor, let seq = blocksByID[id]?.block.seq {
            saved = .init(seq: seq, offset: fromTop.rounded())
        }
        scene.keepScroll(saved, for: session.key, resting: resting || !(collectionView.isTracking || collectionView.isDecelerating))
    }

    /// Back to where you were, once its message is in: read from the host page by page when it's
    /// further up than what came first.
    private func returnIfReady() {
        guard let place = returning, let first = content.blocks.first else { return }
        if first.seq <= place.seq, let block = content.blocks.last(where: { $0.seq <= place.seq }) {
            returning = nil
            anchor = .row(item(block.id), place.fromTop)
        } else if content.live, !pagingBack {
            guard content.hasOlder else { return returning = nil }
            pagingBack = true
            Task { [weak self, session] in
                let there = await session.reveal(seq: place.seq)
                guard let self else { return }
                self.pagingBack = false
                if !there { self.returning = nil }
            }
        }
    }

    // MARK: Scrolls asked for

    /// To where the anchor now is, in a scroll of ours when there's motion to show.
    private func go(animated: Bool) {
        // Laid out first (rows just read in), without the layout jumping there itself.
        scrolling = .now
        collectionView.layoutIfNeeded()
        let target = target(placement)
        if animated, !reduceMotion, abs(collectionView.contentOffset.y - target) > 0.5 {
            collectionView.setContentOffset(CGPoint(x: 0, y: target), animated: true)
            publish()
        } else {
            scrolling = nil
            place(force: true)
        }
    }

    func toEnd(animated: Bool) {
        giveUpQuoted()
        returning = nil
        anchor = .end
        scroll.tell { $0.unseen = false; $0.askOffscreen = false }
        go(animated: animated)
    }

    /// True when something asks you further down, out of the visible transcript viewport.
    private func isAskOffscreen() -> Bool { anchor != .end && cardBelow() != nil }

    /// Enough of a row is in the viewport to be seen; nil when it isn't laid out.
    private func inSight(_ item: TranscriptItem) -> Bool {
        guard let frame = frame(of: item) else { return false }
        let visibleTop = collectionView.contentOffset.y + top
        let visibleBottom = visibleTop + max(0, placement.room)
        return min(frame.maxY, visibleBottom) - max(frame.minY, visibleTop) >= 24
    }

    /// What asks you out of sight below: the terminal's request before any other, then the first question.
    private func cardBelow() -> TranscriptItem? {
        if content.ask, !inSight(.ask) { return .ask }
        let bottom = collectionView.contentOffset.y + top + max(0, placement.room)
        return content.cards.first { item in !inSight(item) && frame(of: item).map { $0.maxY > bottom } != false }
    }

    /// Jumps directly to the active Ask row; safely no-ops if the Ask was resolved right before tap.
    func toAsk(animated: Bool) {
        giveUpQuoted()
        scroll.tell { $0.askOffscreen = false }
        guard let card = cardBelow() ?? content.cards.last else { return }
        returning = nil
        // From its top to the end of the transcript: what doesn't fit is read from the question's top.
        if let frame = frame(of: card), collectionView.collectionViewLayout.collectionViewContentSize.height - TranscriptLayout.end - frame.minY > placement.room - Self.slack {
            anchor = .row(card, 8)
        } else {
            anchor = .end
        }
        go(animated: animated)
    }

    /// To the beginning of what the session asks now, whatever else waits under it.
    func toRequest() {
        guard content.cards.contains(.ask) else { return }
        giveUpQuoted()
        scroll.tell { $0.askOffscreen = false }
        returning = nil
        anchor = .row(.ask, 8)
        go(animated: true)
        // Under many words the command starts further down than the page is high: then from there.
        Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(500))
            guard let self, case .row(.ask, _) = anchor, let path = dataSource.indexPath(for: .ask), let cell = collectionView.cellForItem(at: path),
                  let beginning = RequestBeginningView.inside(cell), !beginning.isInSight else { return }
            anchor = .row(.ask, 60 - beginning.convert(beginning.bounds, to: cell).minY)
            go(animated: true)
        }
    }

    /// The block holding `seq` near the top, marked with a two-beat highlight pulse when jumping to it.
    func show(seq: Int, mark: Bool, light: Bool = false) {
        guard let block = content.blocks.first(where: { $0.seq == seq }) ?? content.blocks.last(where: { $0.seq <= seq }) else { return }
        giveUpQuoted()
        returning = nil
        anchor = .row(item(block.id), Self.fromTop)
        go(animated: true)
        if mark { self.mark(block.id, light: light) }
    }

    /// How far under the top edge a jump puts what it's to.
    private static let fromTop: CGFloat = 12

    /// Marks a message for a moment, or the part of it at `place` in its row.
    private func mark(_ id: String, at place: CGRect? = nil, light: Bool) {
        Haptics.tap()
        scroll.highlightLight = light
        scroll.highlightNonce += 1
        scroll.linkedPlace = place
        scroll.linked = id
        let activeNonce = scroll.highlightNonce
        let hold: Double = light ? 1.05 : 1.7
        Task { [scroll] in
            try? await Task.sleep(for: .seconds(hold))
            guard scroll.highlightNonce == activeNonce else { return }
            withAnimation(.easeOut(duration: 0.35)) { scroll.linked = nil }
        }
    }

    // MARK: To what was quoted

    /// On the way to what a quote is from: read in from the host, or scrolled to.
    private var quoted: Task<Void, Never>?

    /// A finger on the transcript, another tap or another jump: it stays where it is.
    private func giveUpQuoted() {
        guard quoted != nil else { return }
        quoted?.cancel()
        quoted = nil
        looked()
    }

    /// Says that it's looking, once that takes a while.
    private var looking: Task<Void, Never>?
    private static let lookingWords = "Looking through earlier messages…"

    /// The search is over: its line goes at once. It lies over the arrow back to the end.
    private func looked() {
        looking?.cancel()
        looking = nil
        if let up = scene.toasts.first(where: { $0.text == Self.lookingWords }) { scene.dismissToast(up.id) }
    }

    /// To the block a quote in your message is from, marked a moment as a search's hit is. The quote is only words,
    /// looked for in the messages before that one (`QuotedWords`), and in earlier ones read in from the host while
    /// it isn't found. A tap that let go of a selection, closed a menu or stopped a search did that and no more.
    private func goToQuoted(_ quote: [MarkdownBlock], from item: TranscriptItem) {
        if quoted != nil { return giveUpQuoted() }
        // Once the transcript's own handler of this tap has run: it says what the tap put away.
        quoted = Task { [weak self] in
            await Task.yield()
            guard let self, !Task.isCancelled else { return }
            if Date.now.timeIntervalSince(letGoAt ?? .distantPast) < 0.7 { return quoted = nil }
            await findQuoted(quote, from: item)
            if !Task.isCancelled { quoted = nil }
        }
    }

    private func findQuoted(_ quote: [MarkdownBlock], from item: TranscriptItem) async {
        var read: [String: SearchedMessage] = [:]
        // As far back as a link to a message goes.
        for page in 0...20 {
            let before = blocks(before: item).filter { $0.block.isAgent || $0.block.isYours }
            let texts = before.map { (key: ($0.block.isYours ? "you " : "agent ") + $0.block.text, parts: $0.block.texts, yours: $0.block.isYours) }
            let known = read
            let looked = await Task.detached(priority: .userInitiated) { () -> (messages: [String: SearchedMessage], place: QuotedPlace?) in
                var messages = known
                for text in texts where messages[text.key] == nil { messages[text.key] = SearchedMessage(text.parts, yours: text.yours) }
                return (messages, QuotedWords.place(of: quote, in: texts.compactMap { messages[$0.key] }))
            }.value
            guard !Task.isCancelled else { return }
            read = looked.messages
            if let place = looked.place {
                self.looked()
                return await arrive(at: place, in: before[place.message].block)
            }
            guard page < 20, session.feed.hasOlder else { break }
            if page == 0 {
                looking = Task { [weak self] in
                    try? await Task.sleep(for: .milliseconds(400))
                    if !Task.isCancelled { self?.scene.toast(Self.lookingWords) }
                }
            }
            let oldest = content.oldest
            guard await session.loadOlder() == .added else { break }
            // The page is in the feed a moment after the host's answer, and in the rows a moment after that, longer
            // on a busy device: looked through before, the oldest one read as not there.
            for _ in 0..<400 where !Task.isCancelled && (content.oldest == oldest || !upToDate) { try? await Task.sleep(for: .milliseconds(25)) }
            guard !Task.isCancelled else { return }
            guard content.oldest != oldest, upToDate else { break }
        }
        guard !Task.isCancelled else { return }
        looked()
        // Further back than was looked, or the host didn't answer: that isn't "not there".
        scene.toast(session.feed.hasOlder || !upToDate ? "Not found in the messages loaded so far" : "Not found in this conversation")
    }

    /// Whether the rows have all that the feed has, back to its oldest.
    private var upToDate: Bool { content.oldest == session.feed.entries.first?.seq }

    private func blocks(before item: TranscriptItem) -> [(offset: Int, block: FeedBlock)] {
        let all = Array(content.blocks.enumerated()).map { (offset: $0.offset, block: $0.element) }
        guard case .block(let id) = item, let own = all.first(where: { $0.block.id == id }) else { return all }
        return Array(all.prefix(own.offset))
    }

    /// Its message first when that isn't drawn, whose height nobody knows yet; then the block in it.
    private func arrive(at place: QuotedPlace, in block: FeedBlock) async {
        let item = item(block.id)
        returning = nil
        if quotedRect(place, in: item) == nil {
            anchor = .row(item, Self.fromTop)
            go(animated: true)
            for _ in 0..<80 where scrolling != nil || block.isAgent && quotedRect(place, in: item) == nil {
                try? await Task.sleep(for: .milliseconds(25))
                guard !Task.isCancelled else { return }
            }
        }
        let rect = quotedRect(place, in: item)
        if let rect {
            anchor = .row(item, Self.fromTop - rect.minY)
            go(animated: true)
        }
        mark(block.id, at: rect, light: false)
    }

    /// Where the quoted block stands in its row, while that's drawn.
    private func quotedRect(_ place: QuotedPlace, in item: TranscriptItem) -> CGRect? {
        guard let path = dataSource.indexPath(for: item), let cell = collectionView.cellForItem(at: path) as? TranscriptCell else { return nil }
        return cell.rect(of: place)
    }

    // MARK: Reading message by message

    /// The keyboard onto the newest message, to read back from (↑↓ or k/j, c copies, r restores
    /// the code to before it, q goes to what it quotes, Esc goes back to the composer).
    func browse() -> Bool {
        guard !content.blocks.isEmpty else { return false }
        move(to: content.blocks.count - 1)
        return true
    }

    /// Which of a message's quotes "q" goes to next.
    private var quoteTurn = 0

    private func move(to index: Int) {
        giveUpQuoted()
        quoteTurn = 0
        let was = browsing
        browsing = index
        scroll.browsing = true
        reconfigure([was, index].compactMap { $0 })
        guard let entry = content.blocks.indices.contains(index) ? content.blocks[index] : nil,
              let path = dataSource.indexPath(for: item(entry.id)) else { return }
        // In the middle of the room, or its top in view when it's taller than that.
        collectionView.layoutIfNeeded()
        let height = collectionView.layoutAttributesForItem(at: path)?.frame.height ?? 0
        anchor = .row(item(entry.id), max(0, (placement.room - height) / 2))
        go(animated: true)
    }

    func endBrowsing() {
        guard let was = browsing else { return }
        browsing = nil
        scroll.browsing = false
        reconfigure([was])
    }

    private func reconfigure(_ indices: [Int]) {
        let items = indices.compactMap { content.blocks.indices.contains($0) ? item(content.blocks[$0].id) : nil }
        let snapshot = dataSource.snapshot()
        let present = items.filter { snapshot.indexOfItem($0) != nil }
        for presentItem in present { itemVersions[presentItem, default: 0] &+= 1 }
        redraw(present)
    }

    /// Draws these rows again where they are, each keeping its state.
    private func redraw(_ present: [TranscriptItem]) {
        guard !present.isEmpty else { return }
        var snapshot = dataSource.snapshot()
        snapshot.reconfigureItems(present)
        applying = true
        dataSource.apply(snapshot, animatingDifferences: false)
        applying = false
    }

    /// A key while reading message by message; ignored when it isn't one of those.
    func browseKey(_ key: KeyEquivalent) -> Bool {
        guard let current = browsing, content.blocks.indices.contains(current) else { return false }
        switch key {
        case .upArrow, "k":
            move(to: max(0, current - 1))
        case .downArrow, "j":
            move(to: min(content.blocks.count - 1, current + 1))
        case "c":
            UIPasteboard.general.string = content.blocks[current].text
            scene.toast("Copied the message")
        case "r" where session.reach.actions:
            session.restoreRequest = content.blocks[current].text
            session.panel = .snapshots
        case "q":
            // To what it quotes, the next of its quotes each time.
            let block = content.blocks[current], quotes = block.isYours ? Markdown.quotes(block.text) : []
            guard !quotes.isEmpty else { return false }
            goToQuoted(quotes[quoteTurn % quotes.count], from: item(block.id))
            quoteTurn += 1
        case .escape:
            endBrowsing()
            scene.requestFocus(.composer(session.key))
        default:
            return false
        }
        return true
    }

    // MARK: Older pages

    private var older = OlderPages()

    /// Asked for near the top, at every step of a scroll there and after every layout, or `pressed`.
    /// `OlderPages` says whether a request goes out.
    private func loadOlder(pressed: Bool = false) {
        guard pressed ? older.pressed(hasOlder: content.hasOlder) : older.nearTop(hasOlder: content.hasOlder) else { return }
        scroll.tell { $0.older = older.phase }
        let number = older.request
        Task { [weak self, session] in
            let answer = await session.loadOlder()
            guard let self else { return }
            older.answered(answer, to: number)
            scroll.tell { $0.older = older.phase }
        }
    }

    /// Within half a screen of the top: the page before is read in on the way there.
    private var nearTop: Bool {
        collectionView.contentOffset.y + collectionView.contentInset.top < collectionView.bounds.height / 2
    }

    // MARK: Scrolling

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        // The reactions are over a block where it was: the transcript moved, they go.
        if let reactions, abs(scrollView.contentOffset.y - reactionsOffset) > 2 { reactions.dismiss() }
        #if DEBUG
        placed?()
        #endif
        // Someone scrolling (a finger, a trackpad, a fling, VoiceOver's three-finger scroll):
        // the anchor is where they've taken it. Not anything else that moves the view (turning
        // the screen, a pane resized), which isn't reading anywhere.
        // A selection's drag by the edge, too (`WideSelection`): what it reached stays in view.
        let someone = scrollView.isDragging || scrollView.isDecelerating || UIAccessibility.isVoiceOverRunning || WideSelection.autoscrolling
        if someone, !placing, !applying, scrolling == nil, !collectionView.laying { readAnchor() }
        if scrollView.isTracking || scrollView.isDecelerating { if nearTop { loadOlder() } else { older.awayFromTop() } }
    }

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        giveUpQuoted()
        scrolling = nil
        returning = nil
        older.dragBegan()
        // Back to reading: the composer's settings fold out of the way, as the keyboard does.
        if session.composer.trayOpen {
            withAnimation(ComposerFloat.motion(opening: false, reduceMotion: reduceMotion)) { session.composer.trayOpen = false }
        }
        editMenu.dismissMenu()
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate { settled() }
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { settled() }

    func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) {
        scrolling = nil
        place(force: true)
    }

    /// Let go: the anchor is where it came to rest, and the view is put there exactly.
    private func settled() {
        readAnchor()
        publish(resting: true)
        place(force: true)
    }

    /// Configures swipe-right-to-quote (the paragraph, list item or code block of an agent's reply
    /// under the finger, or all of a user bubble) on a cell.
    private func configureSwipe(on cell: TranscriptCell, for item: TranscriptItem) {
        guard session.isLive, case .block(let id) = item, let block = blocksByID[id]?.block, block.hasText else {
            cell.clearSwipe()
            return
        }
        let isUser = block.isUser
        let text = block.text
        let accent = theme.uiAccent
        let tile = UIColor(theme.tile)
        let ink = UIColor(theme.accentInk)
        let muted = UIColor(theme.text2)
        cell.configureSwipe(
            symbol: "text.quote",
            armedFill: accent,
            idleFill: tile,
            armedInk: ink,
            idleInk: muted,
            text: text,
            byBlock: !isUser,
            // To the left, a reply's block reacts: the reactions over it (VIEW-5).
            react: isUser ? nil : { [weak self, weak cell] quoted, place in
                guard let self, let cell else { return }
                showReactions(to: quoted, in: cell, at: place)
            }
        ) { [weak self] quoted in
            guard let self else { return }
            if isUser { session.composer.quoteOwn(quoted) }
            else { session.composer.addSnippet(kind: .quote, body: quoted) }
            scene.requestFocus(.composer(session.key))
            Haptics.tap()
        }
        #if DEBUG
        cell.swipeEnded = { [weak self] in self?.placed?() }
        #endif
    }

    /// The reactions over the block a swipe left let go on (`ReactionOverlay`), and where the
    /// transcript was then: scrolled, they go.
    private var reactions: ReactionOverlay?
    private var reactionsOffset: CGFloat = 0

    private func showReactions(to quoted: String, in cell: TranscriptCell, at place: CGRect?) {
        guard let window = collectionView.window else { return }
        reactions?.dismiss(animated: false)
        let block = cell.convert(place ?? cell.bounds, to: window)
        let room = collectionView.convert(collectionView.bounds.inset(by: collectionView.adjustedContentInset), to: window)
        let session = self.session
        let overlay = ReactionOverlay(in: window, block: block, room: room, theme: theme, pick: { [weak self] reaction in
            // Sent past the box, as your message; the transcript goes to it.
            guard session.composer.react(to: quoted, with: reaction, working: session.working) else { return }
            self?.toEnd(animated: true)
        }, gone: { [weak self] in self?.reactions = nil })
        window.addSubview(overlay)
        overlay.show()
        reactions = overlay
        reactionsOffset = collectionView.contentOffset.y
    }

    // MARK: Taps

    @objc private func selectionBegan() {
        tappedMessage = nil
        editMenu.dismissMenu()
    }

    @objc private func tapped(_ tap: UITapGestureRecognizer) {
        let point = tap.location(in: collectionView)
        var dismissed = false
        // On the way to what was quoted: a tap stops that, and does no more. Here, at once: SwiftUI has the tap a
        // third of a second later, and not at all when a page came in meanwhile.
        if quoted != nil {
            giveUpQuoted()
            dismissed = true
        }
        // A tap on the conversation folds what floats over it, as it puts the keyboard away.
        if session.composer.trayOpen {
            withAnimation(ComposerFloat.motion(opening: false, reduceMotion: reduceMotion)) { session.composer.trayOpen = false }
            dismissed = true
        }
        // Words selected in a reply let go, as a page's do when you tap away from them. A row's selection is told
        // itself: what's sent to nil goes to the focused item first, on an iPad a row of the list beside it.
        if let selection = WideSelection.current, selection.isActive {
            selection.clear()
            dismissed = true
        }
        ProseTextView.dropped = false
        UIApplication.shared.sendAction(#selector(ProseTextView.dropSelection), to: nil, from: nil, for: nil)
        if ProseTextView.dropped { dismissed = true }
        if dismissed { letGoAt = .now }
        if !scene.hardwareKeyboard, scene.composerFocused != nil {
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            dismissed = true
        }
        if dismissed { dismissedAt = .now }
        tapPoint = point
        // Between messages, or under the last one: the message just above.
        if collectionView.indexPathForItem(at: point) == nil, let above = message(above: point) { messageTapped(above) }
    }

    /// What a Delegate card opens its subagent with, while its host reads them (its features are
    /// known before a session opens; the row's own counts may come later, and cells set up
    /// before them were never set up again).
    private var subagentOpener: (@MainActor @Sendable (String) -> Void)? {
        guard session.hostReadsSubagents, !session.isShell else { return nil }
        return { [weak self] callId in self?.openSubagent(callId) }
    }

    /// A Delegate card's subagent, by the call that spawned it: the tree is asked for first if
    /// it hasn't been, or doesn't have it yet (spawned a moment ago).
    private func openSubagent(_ callId: String) {
        let session = session, scene = scene
        Task { @MainActor in
            if session.subagents.tree?.nodes.contains(where: { $0.toolCallId == callId }) != true { await session.subagents.load() }
            if let node = session.subagents.tree?.nodes.first(where: { $0.toolCallId == callId }) {
                scene.openSubagent(node, from: session)
            } else {
                scene.toast("Its host doesn’t have that subagent’s conversation", error: true)
            }
        }
    }

    /// A brief tap on a message (its words, your bubble, the line under it, the room after it):
    /// its actions, where the finger was. Shown once the tap's handlers have all run (the words',
    /// the bubble's and the transcript's own come in no set order), and not for a tap that put
    /// something away.
    private func messageTapped(_ item: TranscriptItem) {
        tappedMessage = item
        guard !menuScheduled else { return }
        menuScheduled = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            menuScheduled = false
            defer { tappedMessage = nil }
            guard let item = tappedMessage, let point = tapPoint, Date.now.timeIntervalSince(dismissedAt ?? .distantPast) > 0.4,
                  WideSelection.current?.isActive != true else { return }
            menuItem = item
            editMenu.presentEditMenu(with: UIEditMenuConfiguration(identifier: nil, sourcePoint: point))
        }
    }

    /// The message whose row ends just above a point between rows (or under the last).
    private func message(above point: CGPoint) -> TranscriptItem? {
        collectionView.indexPathsForVisibleItems
            .compactMap { path -> (item: TranscriptItem, bottom: CGFloat)? in
                guard let item = dataSource.itemIdentifier(for: path), case .block = item,
                      let frame = collectionView.layoutAttributesForItem(at: path)?.frame,
                      frame.maxY <= point.y, point.y - frame.maxY < 80 else { return nil }
                return (item, frame.maxY)
            }
            .max { $0.bottom < $1.bottom }?.item
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

    /// Not a touch on a selection's handle (it drags it), nor a double tap's second tap (on words
    /// it picks one, `WideSelection`; on the room around them it would only open the menu again).
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        !(touch.view is SelectionHandleView) && touch.tapCount < 2
    }
}

// UIKit asks on the main thread; the protocol just doesn't say so.
extension TranscriptController: @preconcurrency UIEditMenuInteractionDelegate {
    func editMenuInteraction(_ interaction: UIEditMenuInteraction, menuFor configuration: UIEditMenuConfiguration, suggestedActions: [UIMenuElement]) -> UIMenu? {
        guard case .block(let id)? = menuItem, let block = blocksByID[id]?.block else { return nil }
        let actions = MessageActions.menu(for: block, session: session, scene: scene)
        return actions.isEmpty ? nil : UIMenu(children: actions)
    }

    /// A tap away from an open menu closes it, and that's all it does: the next tap shows one
    /// (otherwise a tap on your bubble did nothing and a tap on the words moved the menu).
    func editMenuInteraction(_ interaction: UIEditMenuInteraction, willDismissMenuFor configuration: UIEditMenuConfiguration, animator: any UIEditMenuInteractionAnimating) {
        dismissedAt = .now
        letGoAt = .now
    }
}

/// A row arriving: what you sent springs up out of the composer, the working row rises in.
/// Only how it's drawn moves (scale, offset, opacity), never its size, so the rows around it
/// and the view's place stay as they are.
private struct Arrival: ViewModifier {
    enum Style { case spring, rise }
    let style: Style
    let active: Bool
    let reduceMotion: Bool
    @State private var arrived = false

    func body(content: Content) -> some View {
        let away = active && !arrived
        content
            .scaleEffect(away && style == .spring && !reduceMotion ? 0.85 : 1, anchor: .bottomTrailing)
            .offset(y: away && !reduceMotion ? (style == .spring ? 24 : 12) : 0)
            .opacity(away ? 0 : 1)
            .onAppear {
                guard active, !arrived else { return }
                withAnimation(reduceMotion ? .easeOut(duration: 0.2) : style == .spring ? .spring(duration: 0.35, bounce: 0.3) : .snappy(duration: 0.25)) { arrived = true }
            }
    }
}

/// The transcript's rows, one under another in a readable column, each as tall as it last
/// measured. Nothing here moves the view: as rows are measured (those above it too), the anchor
/// puts it back where it was in the same pass. The system's list layout moved it as well, to
/// keep what's in view still; the two together brought more unmeasured rows into view each
/// pass, measured them inside the same pass, and so on until UIKit gave up.
final class TranscriptLayout: UICollectionViewLayout {
    /// Where the speaker changes.
    static let spacing: CGFloat = 24
    /// Over what the agent is doing or asks, at the end of what it said.
    static let near: CGFloat = 16
    static let margin: CGFloat = 12
    /// Under the last row: room for the line hung under a bubble on its way, clear of the box.
    static let end: CGFloat = 22
    static let estimate: CGFloat = 80

    var item: (IndexPath) -> TranscriptItem? = { _ in nil }
    /// The room between two neighbours.
    var gap: (TranscriptItem, TranscriptItem) -> CGFloat = { _, below in
        switch below {
        case .working, .question, .ask: TranscriptLayout.near
        default: TranscriptLayout.spacing
        }
    }
    private var heights: [TranscriptItem: CGFloat] = [:]

    /// The height a row drew at, as the layout keeps it.
    func height(of item: TranscriptItem) -> CGFloat? { heights[item] }
    private var rows: [UICollectionViewLayoutAttributes] = []
    private var height: CGFloat = 0
    private var width: CGFloat = 0
    /// How often each row's height changed since the run loop last turned: one that won't settle
    /// keeps the height it has.
    private var changes: [TranscriptItem: Int] = [:]
    /// Every row is laid out at the height it has.
    private(set) var current = true

    override func prepare() {
        super.prepare()
        guard let collectionView else { return }
        current = true
        width = collectionView.bounds.width
        // A readable column on a wide screen, centred in the safe area; the scroll view stays
        // full width. The sides are the safe area's own, rarely equal: a phone on its side keeps
        // off the notch, and iPhone Duo's vertical bar (its clock and buttons) takes one edge only.
        let insets = collectionView.safeAreaInsets
        let usable = max(0, width - insets.left - insets.right)
        let side = (usable - min(usable, SessionScreen.readableWidth)) / 2 + max(16, SessionScreen.gutter)
        let count = collectionView.numberOfSections > 0 ? collectionView.numberOfItems(inSection: 0) : 0
        var y = Self.margin
        var above: TranscriptItem?
        rows = (0..<count).map { index in
            let path = IndexPath(item: index, section: 0)
            let item = item(path)
            if index > 0 { y += above.flatMap { above in item.map { gap(above, $0) } } ?? Self.spacing }
            above = item
            let row = UICollectionViewLayoutAttributes(forCellWith: path)
            let height = item.flatMap { heights[$0] } ?? Self.estimate
            row.frame = CGRect(x: insets.left + side, y: y, width: max(0, usable - 2 * side), height: height)
            y += height
            return row
        }
        height = count == 0 ? 0 : y + Self.end
    }

    override var collectionViewContentSize: CGSize {
        CGSize(width: collectionView?.bounds.width ?? 0, height: height)
    }

    override func layoutAttributesForElements(in rect: CGRect) -> [UICollectionViewLayoutAttributes]? {
        var low = 0, high = rows.count
        while low < high {
            let mid = (low + high) / 2
            if rows[mid].frame.maxY < rect.minY { low = mid + 1 } else { high = mid }
        }
        var out: [UICollectionViewLayoutAttributes] = []
        var index = low
        while index < rows.count, rows[index].frame.minY <= rect.maxY {
            out.append(rows[index])
            index += 1
        }
        return out
    }

    override func layoutAttributesForItem(at indexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
        rows.indices.contains(indexPath.item) ? rows[indexPath.item] : nil
    }

    override func shouldInvalidateLayout(forBoundsChange newBounds: CGRect) -> Bool {
        newBounds.width != width
    }

    /// A row's height as it drew; true if that changes the layout (then invalidated). A row
    /// that won't settle within a turn of the run loop keeps the height it has.
    func set(_ height: CGFloat, for item: TranscriptItem) -> Bool {
        let scale = max(1, collectionView?.traitCollection.displayScale ?? 3)
        let height = (height * scale).rounded(.up) / scale
        guard abs(height - (heights[item] ?? Self.estimate)) > 0.5 else { return false }
        if changes.isEmpty {
            DispatchQueue.main.async { [weak self] in self?.changes = [:] }
        }
        changes[item, default: 0] += 1
        guard changes[item, default: 0] <= 4 else { return false }
        heights[item] = height
        current = false
        invalidateLayout()
        return true
    }
}

/// Two-beat focus highlight wash + leading accent bar when jumping to a target message.
/// Fires cleanly for offscreen cells (`.onAppear`), repeated jumps (`nonce`), and reused cells (`blockID`),
/// with a static high-contrast highlight under Reduce Motion.
private struct JumpHighlight: ViewModifier {
    /// The row's own space, which `place` is in.
    static let row = "transcript-row"

    let blockID: String
    let active: Bool
    /// The part of the message that's meant; nil for all of it.
    let place: CGRect?
    let nonce: Int
    let light: Bool
    let browsing: Bool
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pulseTrigger = 0

    func body(content: Content) -> some View {
        if active {
            if reduceMotion {
                content
                    .background { JumpMark(color: theme.accent.opacity(light ? 0.14 : 0.2), place: place) }
            } else {
                let peak = light ? 0.16 : 0.24
                // Read here: the animator's closure isn't the main actor's.
                let accent = theme.accent
                content
                    .keyframeAnimator(initialValue: 0.0, trigger: pulseTrigger) { view, phase in
                        view
                            .background { JumpMark(color: accent.opacity(phase), place: place) }
                    } keyframes: { _ in
                        LinearKeyframe(peak, duration: 0.18, timingCurve: .easeOut)
                        LinearKeyframe(peak * 0.35, duration: 0.24, timingCurve: .easeInOut)
                        LinearKeyframe(peak * 0.9, duration: 0.22, timingCurve: .easeInOut)
                        LinearKeyframe(0.0, duration: light ? 0.55 : 0.75, timingCurve: .easeOut)
                    }
                    .onAppear { pulseTrigger += 1 }
                    .onChange(of: nonce) { _, _ in pulseTrigger += 1 }
                    .onChange(of: blockID) { _, _ in pulseTrigger += 1 }
            }
        } else if browsing {
            content.background(theme.accent.opacity(0.08), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        } else {
            content
        }
    }
}

/// The jump's wash, over all of the message or the part meant (`place`, in the row), a little taller
/// than it. It takes no touch.
private struct JumpMark: View {
    let color: Color
    let place: CGRect?

    var body: some View {
        if let place {
            GeometryReader { room in
                let own = room.frame(in: .named(JumpHighlight.row))
                mark
                    .frame(width: own.width, height: place.height + 8)
                    .offset(y: place.minY - 4 - own.minY)
            }
            .allowsHitTesting(false)
        } else {
            mark.allowsHitTesting(false)
        }
    }

    private var mark: some View { RoundedRectangle(cornerRadius: 12, style: .continuous).fill(color) }
}

/// A row: as tall as the layout says (what its content last measured), never sized by UIKit.
/// Measured by UIKit, a reused cell was measured before its content had caught up, and took
/// another row's height for a pass. Also hosts a swipe-left-to-quote/reuse gesture whose trailing
/// indicator stays clamped to the visible viewport on tall replies and yields to horizontal code scrollers.
/// A reply's swipe quotes the block under the finger (its paragraph, list item, code block…),
/// lit while the drag is under way; a bubble's, all of it.
final class TranscriptCell: UICollectionViewCell, UIGestureRecognizerDelegate {
    private static let triggerDistance: CGFloat = 58
    private static let disarmDistance: CGFloat = 40
    private static let linearTravel: CGFloat = 64
    private static let maxTravel: CGFloat = 110
    /// A swipe that starts this close to the screen's left edge is Back, not a quote.
    private static let edgeForBack: CGFloat = 24

    struct Token: Equatable {
        let item: TranscriptItem
        let global: Int
        let version: Int
        let isLive: Bool
    }

    /// The row it shows now.
    var item: TranscriptItem?
    /// The version of `item` currently hosted in `contentConfiguration`.
    var configuredToken: Token?
    private var swipeAction: ((String) -> Void)?
    /// A swipe the other way, to the left, on a reply's block: reacts to it (VIEW-5). Told what the
    /// block says and where it is in the cell (nil: all of the message).
    private var reactAction: ((String, CGRect?) -> Void)?
    /// Which way this swipe goes: 1 right (quote), -1 left (react).
    private var swipeWay: CGFloat = 1
    private var swipeSymbol = "text.quote"
    /// All of the message's words, and whether a swipe takes the block under the finger instead.
    private var swipeText = ""
    private var swipeByBlock = false
    /// What this swipe quotes, and where it is in the cell (nil: the whole message).
    private var swipeTarget: Target?
    /// What a swipe quotes, and where it is in the cell (nil: the whole message); for words in
    /// prose, how to draw them afresh by themselves (`ProseTextView.copy(of:)`).
    private typealias Target = (source: String, rect: CGRect?, copy: (() -> UIView?)?)
    private var armedFill: UIColor = .systemPink
    private var idleFill: UIColor = .secondarySystemFill
    private var armedInk: UIColor = .white
    private var idleInk: UIColor = .secondaryLabel
    private var swipeArmed = false
    /// A diagonal drag let the swipe go: more travel up or down than sideways, so it's a
    /// scroll that began sideways. Letting go then commits nothing. `SwipeTravel`.
    private var swipeLetGo = false
    private var swipeInstalled = false
    /// The height the badge is held at: the dragged block's middle (nil: the message's), kept
    /// inside what's on screen. It stays through the snap-back, so the badge never jumps as it goes.
    private var badgeMidY: CGFloat?
    private var badgeX: CGFloat = 22
    /// The block a swipe drags, drawn over its place while the rest of the message stays: a
    /// picture of it, its place in the row cut out under it (`contentView`'s mask).
    private var lifted: UIView?
    #if DEBUG
    /// The last swipe, for the layout probe: the most the row was drawn away from its place while
    /// the finger was down, the most the drag asked for, and how often the cell was laid out meanwhile.
    struct SwipeTrace: Equatable, Encodable {
        var shown: CGFloat = 0
        var asked: CGFloat = 0
        var layouts = 0
        /// How long what it quoted is, against the whole message: sizes, not words.
        var quoted = 0
        var whole = 0
        /// The most the rest of the message moved while one block was dragged (none: it stays).
        var rest: CGFloat = 0
        /// How much of the dragged block's picture is drawn (a share of its pixels; none: blank),
        /// and how far a chip in it reaches past it (left behind in its place).
        var drawn: Double = 0
        var chipOut: CGFloat = 0
        /// The farthest the badge's middle was from the dragged block's, from the drag's start to
        /// the end of its snap-back (none: it stays in the block's vertical middle).
        var drift: CGFloat = 0
    }
    static var lastSwipe: SwipeTrace?
    /// Between letting go and the snap-back's end, when the badge's drift goes on `lastSwipe`.
    private var snapping = false
    /// What `lift` drew, for the trace that starts after it.
    private var liftedDrawn: Double = 0
    private var liftedChipOut: CGFloat = 0
    /// Told when a swipe ends, so the probe reads `lastSwipe`.
    var swipeEnded: (() -> Void)?
    private var trace: SwipeTrace?
    private var restX: CGFloat = 0
    private var contentRestX: CGFloat = 0
    /// Where the row's content is drawn now (what's on screen, not what was last asked for).
    private var contentX: CGFloat {
        let content = contentView.layer.presentation() ?? contentView.layer
        let hosted = contentView.subviews.first.map { $0.layer.presentation() ?? $0.layer }
        return content.frame.minX + (hosted?.frame.minX ?? 0)
    }
    /// Where what the swipe drags is drawn now: the block, or all of the row.
    private var drawnX: CGFloat {
        guard let lifted else { return contentX }
        return (lifted.layer.presentation() ?? lifted.layer).frame.minX
    }
    #endif
    private let badgeIcon = UIImageView()

    /// The height its row is growing or folding to, while the list moves the cell there: the row
    /// is laid out at it at once, never in the animation (`TranscriptCollectionView`).
    var resizingTo: CGFloat?

    /// Whether it draws its row only inside its own height (`clip`).
    var clipsRow = false {
        didSet { mask = clipsRow && !selection.isActive ? clip : nil }
    }
    /// What a row growing or folding is clipped to: the cell's height, and its sides as far as the
    /// column's margin, where a chip that starts a line of words reaches past them (the words
    /// stand 2 in, a chip's side about 5 out). Placed with each frame and bounds as they're set,
    /// in the animation that sets them.
    private let clip: UIView = {
        let v = UIView()
        v.backgroundColor = .black
        return v
    }()
    override var frame: CGRect {
        didSet { clip.frame = bounds.insetBy(dx: -16, dy: 0) }
    }
    override var bounds: CGRect {
        didSet { clip.frame = bounds.insetBy(dx: -16, dy: 0) }
    }

    /// Words selected across the reply (`WideSelection`): its paragraphs, code and tables.
    private(set) lazy var selection = WideSelection(host: self)
    /// The swipe's touch is a pointer's (a click and drag): on words, that selects them.
    private var swipeByPointer = false

    override init(frame: CGRect) {
        super.init(frame: frame)
        installSelection()
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        installSelection()
    }

    /// While words are selected the row draws past its height, where a first line's handle reaches.
    private func installSelection() {
        selection.shown = { [weak self] on in
            guard let self else { return }
            mask = clipsRow && !on ? clip : nil
        }
    }

    private lazy var swipePan: UIPanGestureRecognizer = {
        let pan = UIPanGestureRecognizer(target: self, action: #selector(handleSwipe(_:)))
        pan.delegate = self
        pan.cancelsTouchesInView = false
        return pan
    }()

    private lazy var badgeView: UIView = {
        let v = UIView(frame: CGRect(x: 0, y: 0, width: 32, height: 32))
        v.layer.cornerRadius = 16
        v.alpha = 0
        v.isUserInteractionEnabled = false
        badgeIcon.translatesAutoresizingMaskIntoConstraints = false
        badgeIcon.contentMode = .scaleAspectFit
        v.addSubview(badgeIcon)
        NSLayoutConstraint.activate([
            badgeIcon.centerXAnchor.constraint(equalTo: v.centerXAnchor),
            badgeIcon.centerYAnchor.constraint(equalTo: v.centerYAnchor),
            badgeIcon.widthAnchor.constraint(equalToConstant: 15),
            badgeIcon.heightAnchor.constraint(equalToConstant: 15),
        ])
        return v
    }()

    override func prepareForReuse() {
        super.prepareForReuse()
        selection.clear()
        alpha = 1
        // A send's flight hides the row it's flying to through this; never another row after.
        contentView.alpha = 1
        contentView.transform = .identity
        badgeView.alpha = 0
        badgeView.transform = .identity
        putBack()
        swipeTarget = nil
        swipeArmed = false
        swipeLetGo = false
        badgeMidY = nil
        badgeX = 22
    }

    func configureSwipe(symbol: String, armedFill: UIColor, idleFill: UIColor, armedInk: UIColor, idleInk: UIColor, text: String, byBlock: Bool, react: ((String, CGRect?) -> Void)? = nil, action: @escaping (String) -> Void) {
        self.swipeAction = action
        self.reactAction = react
        self.swipeSymbol = symbol
        self.swipeText = text
        self.swipeByBlock = byBlock
        self.armedFill = armedFill
        self.idleFill = idleFill
        self.armedInk = armedInk
        self.idleInk = idleInk
        let cfg = UIImage.SymbolConfiguration(pointSize: 13, weight: .semibold)
        badgeIcon.image = UIImage(systemName: symbol, withConfiguration: cfg)
        badgeView.backgroundColor = idleFill
        badgeIcon.tintColor = idleInk
        if !swipeInstalled {
            swipeInstalled = true
            insertSubview(badgeView, belowSubview: contentView)
            addGestureRecognizer(swipePan)
        }
        swipePan.isEnabled = true
    }

    func clearSwipe() {
        swipeAction = nil
        reactAction = nil
        if swipeInstalled { swipePan.isEnabled = false }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        #if DEBUG
        trace?.layouts += 1
        #endif
        if let resizingTo {
            // Already at the height it's going to (`resizingTo`), whatever the cell's now: the
            // cell grows or folds over it.
            UIView.performWithoutAnimation {
                contentView.bounds.size = CGSize(width: bounds.width, height: resizingTo)
                contentView.center = CGPoint(x: bounds.midX, y: resizingTo / 2)
            }
        } else if contentView.transform != .identity {
            // Each step of a drag lays the cell out again (its content's transform changed), and
            // UIKit puts the content back by its frame, which the drag's translation is part of:
            // the message stood still under the finger and only moved as it sprang back. By its
            // center, which the translation isn't, it stays where the finger has it.
            contentView.center = CGPoint(x: bounds.midX, y: bounds.midY)
        }
        if swipeInstalled { positionBadge() }
    }

    /// Keeps the badge in the vertical middle of the block it drags, and inside the collection
    /// view's current viewport even on multi-screen agent replies.
    private func positionBadge() {
        let middle = badgeMidY ?? bounds.height / 2
        var cy = middle
        if let collection = superview as? UICollectionView {
            let visibleInCollection = collection.bounds.inset(by: collection.adjustedContentInset)
            let visibleInCell = convert(visibleInCollection, from: collection).intersection(bounds)
            if !visibleInCell.isNull, visibleInCell.height > 20 {
                cy = min(visibleInCell.maxY - 24, max(visibleInCell.minY + 24, middle))
            }
        }
        cy = min(max(24, bounds.height - 24), max(24, cy))
        badgeView.center = CGPoint(x: badgeX, y: cy)
        #if DEBUG
        if let badgeMidY {
            let off = abs(cy - badgeMidY)
            if let drift = trace?.drift { trace?.drift = max(drift, off) } else if snapping, let drift = Self.lastSwipe?.drift { Self.lastSwipe?.drift = max(drift, off) }
        }
        #endif
    }

    override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        guard gestureRecognizer === swipePan else { return super.gestureRecognizerShouldBegin(gestureRecognizer) }
        guard swipeAction != nil, !selection.isActive else { return false }
        let v = swipePan.velocity(in: self)
        // Right quotes; left, on a reply, reacts.
        guard v.x > 0 || (v.x < 0 && reactAction != nil), abs(v.x) > abs(v.y) * 1.5 else { return false }
        swipeWay = v.x > 0 ? 1 : -1
        // Where the finger came down, not where it's got to.
        let moved = swipePan.translation(in: self)
        let point = CGPoint(x: swipePan.location(in: self).x - moved.x, y: swipePan.location(in: self).y - moved.y)
        // From the screen's edge, it's Back.
        if swipeWay > 0, let window, convert(point, to: window).x < Self.edgeForBack { return false }
        // A pointer's drag on words selects them.
        if swipeByPointer, selection.hasWords(at: point) { return false }
        // Yield when touching inside a horizontal code/diff/table scroller with more to show on
        // its left (at its start, the swipe quotes it) OR an active text selection inside a
        // UITextView so swiping never conflicts with prose selection handles.
        if var hit = hitTest(point, with: nil) {
            while hit !== self, let parent = hit.superview {
                if let textView = hit as? UITextView, textView.selectedRange.length > 0 || textView.isFirstResponder {
                    return false
                }
                // More to show the way the finger goes: it scrolls there.
                if let scroll = hit as? UIScrollView, swipeWay > 0
                    ? scroll.contentOffset.x > -scroll.adjustedContentInset.left + 1
                    : scroll.contentOffset.x + scroll.bounds.width < scroll.contentSize.width + scroll.adjustedContentInset.right - 1 {
                    return false
                }
                hit = parent
            }
        }
        // Off every block (a tool's step, between two far apart), nothing to quote.
        guard let target = quoteTarget(at: point) else { return false }
        swipeTarget = target
        return true
    }

    /// What a swipe from a point quotes: the block or list item there, or the nearest a little
    /// above or below. All of the message when it has no blocks to tell apart (a bubble, a card),
    /// nothing when it has some and none is near, or the finger is on a tool's step.
    private func quoteTarget(at point: CGPoint) -> Target? {
        guard swipeByBlock else { return (swipeText, nil, nil) }
        // Each with what shows of it: a block in a sideways scroller is cut to the scroller.
        var prose: [(ProseTextView, CGRect)] = [], marks: [(QuoteMarkView, CGRect)] = [], unquoted: [CGRect] = []
        func walk(_ view: UIView, _ shown: CGRect) {
            for sub in view.subviews where !sub.isHidden && sub.alpha > 0 {
                if let text = sub as? ProseTextView { prose.append((text, shown)) }
                else if let mark = sub as? QuoteMarkView {
                    if mark.source.isEmpty { unquoted.append(convert(mark.bounds, from: mark)) } else { marks.append((mark, shown)) }
                }
                walk(sub, sub is UIScrollView ? shown.intersection(convert(sub.bounds, from: sub)) : shown)
            }
        }
        walk(contentView, bounds.insetBy(dx: -16, dy: 0))
        // On a tool's step, a picture, thinking: not the words beside it.
        if unquoted.contains(where: { $0.contains(point) }) { return nil }
        var found: [(source: String, rect: CGRect, copy: (() -> UIView?)?)] = []
        for (text, shown) in prose {
            let frame = convert(text.bounds, from: text)
            // The text's own line there, or its nearest across from the finger.
            let inside = CGPoint(x: min(max(point.x, frame.minX), frame.maxX), y: min(max(point.y, frame.minY + 1), frame.maxY - 1))
            if let target = text.quoteTarget(at: text.convert(inside, from: self)) {
                let rect = convert(target.rect, from: text).intersection(shown)
                let copy: () -> UIView? = { [weak self, weak text] in
                    guard let self, let text, let words = text.copy(of: target.range) else { return nil }
                    words.frame = self.convert(words.frame, from: text)
                    return words
                }
                if !rect.isNull { found.append((target.source, rect, copy)) }
            }
        }
        for (mark, shown) in marks {
            let rect = convert(mark.bounds, from: mark).intersection(shown)
            if !rect.isNull { found.append((mark.source, rect, nil)) }
        }
        if found.isEmpty { return (swipeText, nil, nil) }
        // Under the finger (a list item's code block is in its item: the smaller), else the
        // nearest within a gap's reach.
        func gap(_ rect: CGRect) -> CGFloat { rect.minY > point.y ? rect.minY - point.y : max(0, point.y - rect.maxY) }
        let under = found.filter { gap($0.rect) == 0 }.min { $0.rect.width * $0.rect.height < $1.rect.width * $1.rect.height }
        if let under { return under }
        guard let near = found.min(by: { gap($0.rect) < gap($1.rect) }), gap(near.rect) <= 24 else { return nil }
        return near
    }

    /// Where a block, a list's item or a table's row of the message is drawn, in the cell; nil while it isn't.
    func rect(of place: QuotedPlace) -> CGRect? {
        guard !place.source.isEmpty else { return nil }
        var found: [CGRect] = [], cells: [(row: Int, rect: CGRect)] = []
        func walk(_ view: UIView) {
            for sub in view.subviews where !sub.isHidden && sub.alpha > 0 {
                if let text = sub as? ProseTextView {
                    found += text.rects(of: place.source).map { convert($0, from: text) }
                } else if let mark = sub as? QuoteMarkView, mark.source == place.source {
                    found.append(convert(mark.bounds, from: mark))
                } else if let cell = sub as? CellMarkView {
                    cells.append((cell.row, convert(cell.bounds, from: cell)))
                }
                walk(sub)
            }
        }
        walk(contentView)
        let drawn = found.filter { $0.height > 1 }.sorted { $0.minY < $1.minY }
        guard drawn.indices.contains(place.nth) else { return nil }
        let block = drawn[place.nth]
        guard let at = place.row, at > 0 else { return block }
        // A table's row: its cells' height. From its header, all of it.
        let row = cells.filter { $0.row == at && block.contains(CGPoint(x: block.midX, y: $0.rect.midY)) }.map(\.rect)
        return row.isEmpty ? block : row.reduce(CGRect.null) { $0.union($1) }
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        false
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        if gestureRecognizer === swipePan {
            #if targetEnvironment(macCatalyst)
            swipeByPointer = true
            #else
            swipeByPointer = touch.type == .indirectPointer
            #endif
        }
        return true
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldBeRequiredToFailBy otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        guard gestureRecognizer === swipePan else { return false }
        // Back from anywhere on the screen (iOS 26's full-width swipe) waits on the swipe: on a
        // block it quotes; off one (a tool's step, the room between messages) or from the
        // screen's edge the swipe doesn't begin, and it's Back.
        if isBack(otherGestureRecognizer) { return true }
        // A wide block's own scrolling waits on the swipe: while it has more to show on its left
        // the swipe doesn't begin and it scrolls; at its start the swipe quotes it, rather than
        // the block bouncing. Never delay long-press text selection or context menus on the message.
        guard let scroll = otherGestureRecognizer.view as? UIScrollView,
              otherGestureRecognizer === scroll.panGestureRecognizer, scroll.isDescendant(of: self) else { return false }
        return scroll.contentSize.width > scroll.bounds.width + 1
    }

    /// The swipe back of a navigation stack the row is in.
    private func isBack(_ gesture: UIGestureRecognizer) -> Bool {
        var responder = next
        while let r = responder {
            if let nav = r as? UINavigationController, gesture === nav.interactiveContentPopGestureRecognizer { return true }
            responder = r.next
        }
        return false
    }

    /// Draws the block a swipe takes over its own place, to drag it alone: the rest of the
    /// message stays, and the place it leaves is empty (the badge shows there). Words are drawn
    /// afresh (`copy`); a block drawn in SwiftUI (code, a table) is a still picture of it.
    private func lift(_ rect: CGRect, copy: (() -> UIView?)?) {
        putBack()
        // Its chips too: one that starts a line reaches past the words' edge, and the row's.
        let near = chips(near: rect)
        let place = near.reduce(rect) { $0.union($1) }.insetBy(dx: -4, dy: -2).intersection(contentView.bounds.insetBy(dx: -16, dy: 0))
        guard !place.isNull, place.width > 0, place.height > 0 else { return }
        let picture: UIView
        if let words = copy?() {
            picture = words
        } else {
            // Taken before its place is cut out: a live snapshot view draws what's there now, and
            // drew under the badge.
            let format = UIGraphicsImageRendererFormat(for: traitCollection)
            let image = UIGraphicsImageRenderer(bounds: place, format: format).image { _ in
                contentView.drawHierarchy(in: contentView.bounds, afterScreenUpdates: false)
            }
            picture = UIImageView(image: image)
            picture.frame = place
        }
        picture.isUserInteractionEnabled = false
        // Over the row and the badge, which shows in the place it leaves.
        addSubview(picture)
        #if DEBUG
        let drawn = UIGraphicsImageRenderer(bounds: picture.bounds, format: UIGraphicsImageRendererFormat(for: traitCollection)).image { _ in
            picture.drawHierarchy(in: picture.bounds, afterScreenUpdates: true)
        }
        liftedDrawn = Self.drawnShare(of: drawn)
        liftedChipOut = near.map { chip in
            max(place.minX - chip.minX, chip.maxX - place.maxX, place.minY - chip.minY, chip.maxY - place.maxY, 0)
        }.max() ?? 0
        #endif
        let cut = UIBezierPath(rect: contentView.bounds.insetBy(dx: -40, dy: -40))
        cut.append(UIBezierPath(rect: place))
        let mask = CAShapeLayer()
        mask.path = cut.cgPath
        mask.fillRule = .evenOdd
        contentView.layer.mask = mask
        lifted = picture
    }

    /// The chips drawn in the words of a block (`MentionChip`), where they are in the row: one that
    /// starts a line reaches past the words' edge.
    private func chips(near rect: CGRect) -> [CGRect] {
        var found: [CGRect] = []
        func walk(_ view: UIView) {
            for sub in view.subviews where !sub.isHidden {
                if let text = sub as? ProseTextView {
                    for chip in text.chipViews {
                        let frame = convert(chip.frame, from: text)
                        if frame.intersects(rect.insetBy(dx: -12, dy: 0)), frame.midY > rect.minY, frame.midY < rect.maxY { found.append(frame) }
                    }
                }
                walk(sub)
            }
        }
        walk(contentView)
        return found
    }

    #if DEBUG
    /// The share of a picture's pixels that are drawn at all: none when it came out blank.
    private static func drawnShare(of image: UIImage) -> Double {
        guard let cg = image.cgImage else { return 0 }
        let w = 64, h = max(1, Int(64 * image.size.height / max(1, image.size.width)))
        var pixels = [UInt8](repeating: 0, count: w * h * 4)
        guard let context = CGContext(data: &pixels, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return 0 }
        context.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
        var inked = 0
        for i in stride(from: 3, to: pixels.count, by: 4) where pixels[i] > 8 { inked += 1 }
        return Double(inked) / Double(w * h)
    }
    #endif

    /// Where the gap a drag opens starts: the dragged block's place (its frame moves with it), or
    /// the row's edge. Going left, the gap opens on its right: where it ends.
    private var gapStart: CGFloat {
        lifted.map { $0.center.x - $0.bounds.width / 2 } ?? 0
    }
    private var gapEnd: CGFloat {
        lifted.map { $0.center.x + $0.bounds.width / 2 } ?? bounds.width
    }
    /// The badge's place in the gap a drag of `travel` opens, once there's room for it.
    private func badgeSpot(travel: CGFloat) -> CGFloat {
        swipeWay > 0 ? gapStart + max(16, travel / 2) : gapEnd - max(16, travel / 2)
    }

    /// The badge held where it shows, its pop (or a fill on the way) stopped there: what comes
    /// next starts from what's on screen, instead of the pop going on under it.
    private func settleBadge() {
        guard badgeView.layer.animationKeys()?.isEmpty == false else { return }
        let shown = badgeView.layer.presentation()
        let transform = shown?.affineTransform() ?? badgeView.transform
        let fill = shown?.backgroundColor.map(UIColor.init(cgColor:)) ?? badgeView.backgroundColor
        badgeView.layer.removeAllAnimations()
        badgeView.transform = transform
        badgeView.backgroundColor = fill
    }

    /// The dragged block back in its place, the message whole again.
    private func putBack() {
        lifted?.removeFromSuperview()
        lifted = nil
        contentView.layer.mask = nil
    }

    @objc private func handleSwipe(_ pan: UIPanGestureRecognizer) {
        switch pan.state {
        case .began:
            swipeArmed = false
            swipeLetGo = false
            settleBadge()
            badgeMidY = swipeTarget?.rect?.midY
            if let rect = swipeTarget?.rect { lift(rect, copy: swipeTarget?.copy) } else { putBack() }
            badgeIcon.image = UIImage(systemName: swipeWay > 0 ? swipeSymbol : "face.smiling", withConfiguration: UIImage.SymbolConfiguration(pointSize: 13, weight: .semibold))
            badgeX = badgeSpot(travel: 0)
            positionBadge()
            #if DEBUG
            restX = drawnX
            contentRestX = contentX
            trace = SwipeTrace(quoted: swipeTarget?.source.count ?? 0, whole: swipeText.count, drawn: liftedDrawn, chipOut: liftedChipOut)
            #endif
        case .changed:
            let travel = pan.translation(in: self)
            let raw = max(0, travel.x * swipeWay)
            if !swipeLetGo && SwipeTravel.isScroll(sideways: raw, upDown: travel.y) {
                swipeLetGo = true
                swipeArmed = false
                settleBadge()
                badgeView.alpha = 0
                badgeView.backgroundColor = idleFill
                badgeIcon.tintColor = idleInk
                badgeView.transform = CGAffineTransform(scaleX: 0.45, y: 0.45)
                lifted?.transform = .identity
                contentView.transform = .identity
            }
            if swipeLetGo { break }
            #if DEBUG
            if let shown = trace?.shown { trace?.shown = max(shown, drawnX - restX) }
            if lifted != nil, let rest = trace?.rest { trace?.rest = max(rest, abs(contentX - contentRestX)) }
            #endif
            let offset: CGFloat
            if raw <= Self.linearTravel {
                offset = raw
            } else {
                offset = Self.linearTravel + 34 * log(1 + (raw - Self.linearTravel) / 34)
            }
            let clamped = min(Self.maxTravel, offset)
            if let lifted {
                lifted.transform = CGAffineTransform(translationX: clamped * swipeWay, y: 0)
            } else {
                contentView.transform = CGAffineTransform(translationX: clamped * swipeWay, y: 0)
            }
            #if DEBUG
            if let asked = trace?.asked { trace?.asked = max(asked, clamped) }
            #endif

            let progress = min(1, max(0, (raw - 8) / (Self.triggerDistance - 8)))
            badgeView.alpha = progress
            // In the middle of the gap the drag opens (on the left going right), once there's room for it.
            badgeX = badgeSpot(travel: clamped)
            positionBadge()

            if !swipeArmed && raw >= Self.triggerDistance {
                swipeArmed = true
                Haptics.threshold()
                UIView.animate(withDuration: 0.16) {
                    self.badgeView.backgroundColor = self.armedFill
                    self.badgeIcon.tintColor = self.armedInk
                }
                if !UIAccessibility.isReduceMotionEnabled {
                    UIView.animate(springDuration: 0.30, bounce: 0.48) {
                        self.badgeView.transform = CGAffineTransform(scaleX: 1.22, y: 1.22)
                    } completion: { _ in
                        // Not once the swipe is let go or backed off: that would pop it up again.
                        guard self.swipeArmed else { return }
                        UIView.animate(springDuration: 0.22, bounce: 0.22) {
                            self.badgeView.transform = .identity
                        }
                    }
                }
            } else if swipeArmed && raw < Self.disarmDistance {
                swipeArmed = false
                settleBadge()
                Haptics.selection()
                UIView.animate(withDuration: 0.14) {
                    self.badgeView.backgroundColor = self.idleFill
                    self.badgeIcon.tintColor = self.idleInk
                }
            } else if !swipeArmed {
                let scale = 0.45 + 0.55 * progress
                badgeView.transform = CGAffineTransform(scaleX: scale, y: scale)
            }
        case .ended, .cancelled, .failed:
            let commit = pan.state == .ended && swipeArmed && !swipeLetGo
            let quoted = swipeTarget?.source ?? swipeText
            let place = swipeTarget?.rect
            let reacts = swipeWay < 0
            swipeTarget = nil
            swipeArmed = false
            swipeLetGo = false
            settleBadge()
            #if DEBUG
            Self.lastSwipe = trace
            trace = nil
            snapping = true
            swipeEnded?()
            #endif
            let lifted = self.lifted, rest = badgeSpot(travel: 0)
            // Where a layout during the snap-back puts it, too.
            badgeX = rest
            let reset = {
                self.contentView.transform = .identity
                lifted?.transform = .identity
                self.badgeView.alpha = 0
                self.badgeView.transform = CGAffineTransform(scaleX: 0.45, y: 0.45)
                self.badgeView.center.x = rest
                self.badgeView.backgroundColor = self.idleFill
                self.badgeIcon.tintColor = self.idleInk
            }
            // The block back in its place, unless another swipe has lifted one since.
            let done: (Bool) -> Void = { _ in
                #if DEBUG
                self.snapping = false
                #endif
                if self.lifted === lifted { self.putBack() }
            }
            if UIAccessibility.isReduceMotionEnabled {
                UIView.animate(withDuration: 0.18, animations: reset, completion: done)
            } else {
                // Pronounced spring snap-back on the dragged block (or message) itself.
                UIView.animate(springDuration: 0.46, bounce: 0.36, animations: reset, completion: done)
            }
            if commit {
                if reacts { reactAction?(quoted, place) } else { swipeAction?(quoted) }
            }
        default:
            break
        }
    }

    /// No safe area above or below a row: the transcript places its rows itself, from the
    /// insets the conversation hands it. The cell's SwiftUI was laid out in the part of the
    /// cell outside the safe area, which reaches up to the top of the dock (the queue, the
    /// box): a row sliding under the dock had its content ride up (110 points above the row's
    /// top under a queue of three), held still while the row moved on and cut off at its top
    /// edge, so the row above seemed to slide over it. The row's own `ignoresSafeArea` doesn't
    /// reach past the hosting configuration, and the transcript's controller can't take the
    /// insets back (UIKit doesn't go below its parent's). Sideways insets stay: a phone on its
    /// side keeps the rows off the notch.
    override var safeAreaInsets: UIEdgeInsets {
        let insets = super.safeAreaInsets
        return UIEdgeInsets(top: 0, left: insets.left, bottom: 0, right: insets.right)
    }

    override func preferredLayoutAttributesFitting(_ attributes: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutAttributes {
        attributes
    }
}

#if DEBUG
extension TranscriptController {
    /// Where the transcript is, for the layout probe (`LayoutProbe`): sizes and its anchor, no text.
    struct Diagnostics: Equatable, Encodable {
        var offset: CGFloat
        var contentHeight: CGFloat
        var viewHeight: CGFloat
        var insetTop: CGFloat
        var insetBottom: CGFloat
        /// "end", or the row being read and how far below the top bar it's held.
        var anchor: String
        var rows: Int
        var visibleRows: Int
        /// The last swipe to quote or reuse a message (`TranscriptCell.SwipeTrace`).
        var swipe: TranscriptCell.SwipeTrace?
        var pull: Watched?
        var rest: Watched?
    }

    /// A piece of text on the screen, followed.
    struct Watched: Equatable, Encodable {
        var frames = 0
        /// How often it moved with no finger on it, or against the finger, by more than a point, and the most it did.
        var back = 0
        var most: CGFloat = 0
        /// How often it wasn't there to be seen: nothing is known of those frames.
        var lost = 0
        /// How often it wasn't there in a page that was in and not laid out yet, which no frame shows. Once at a time:
        /// if it isn't there at the next look either, that one is lost, laid out or not. An empty frame just before a
        /// page goes in passes for one of these.
        var skipped = 0
    }

    private func watchWords() {
        guard LayoutProbe.enabled, wordsWatch == nil else { return }
        let link = CADisplayLink(target: self, selector: #selector(wordsAreDue))
        link.add(to: .main, forMode: .common)
        // Once a frame, after what it shows is handed to the screen (Core Animation does that at 2,000,000), mostly: the
        // run loop can come by here with a page in and not laid out yet, and `seeWords` skips that one look.
        let drawn = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeWaiting.rawValue, true, 2_000_001) { [weak self] _, _ in
            MainActor.assumeIsolated {
                guard let self, self.wordsDue else { return }
                self.wordsDue = false
                self.seeWords()
            }
        }
        guard let drawn else { return link.invalidate() }
        CFRunLoopAddObserver(CFRunLoopGetMain(), drawn, .commonModes)
        wordsWatch = (link, drawn)
    }

    @objc private func wordsAreDue() { wordsDue = true }

    /// Follows the text itself, never its row: a page going in above grows the row at its top, and a line under the
    /// text moves it in a row that holds still.
    func seeWords() {
        // A fling and the spring back move it, as they should.
        guard collectionView.isTracking || !collectionView.isDecelerating else { return wordsLast = nil }
        let finger = collectionView.isTracking ? collectionView.panGestureRecognizer.location(in: view).y : nil
        if wordsLast == nil || (wordsLast?.finger == nil) != (finger == nil) {
            wordsLast = nil
            skippedLast = false
            if finger == nil { rest = Watched() } else { pull = Watched() }
        }
        let shown = prose(in: collectionView).map { (words: $0.text ?? "", y: $0.convert(CGPoint.zero, to: view).y) }
        var seen = (finger == nil ? rest : pull) ?? Watched()
        if let last = wordsLast {
            if let now = shown.filter({ $0.words == last.words }).min(by: { abs($0.y - last.y) < abs($1.y - last.y) }) {
                seen.frames += 1
                let moved = now.y - last.y, by = (finger ?? 0) - (last.finger ?? 0)
                if abs(moved) > 1, moved * by <= 0 {
                    seen.back += 1
                    seen.most = max(seen.most, abs(moved))
                }
                wordsLast = (last.words, now.y, finger)
                skippedLast = false
            } else if !skippedLast, collectionView.passes == passesAtUpdate, collectionView.layer.needsLayout() {
                seen.skipped += 1
                skippedLast = true
            } else {
                seen.lost += 1
            }
        } else {
            // In the upper half: a pull at the top takes it down, not off the screen.
            let line = view.bounds.height * 0.4
            wordsLast = shown.filter { !$0.words.isEmpty }.min { abs($0.y - line) < abs($1.y - line) }.map { ($0.words, $0.y, finger) }
        }
        if finger == nil { rest = seen } else { pull = seen }
        // Told now and then: at rest nothing else tells it.
        if (seen.frames + seen.lost + seen.skipped) % 20 == 1 { placed?() }
    }

    private func prose(in view: UIView) -> [ProseTextView] {
        view.subviews.flatMap { sub -> [ProseTextView] in
            if sub.isHidden { return [] }
            if let prose = sub as? ProseTextView { return [prose] }
            return prose(in: sub)
        }
    }

    /// A finger on the transcript, for tests: at rest, moving it, or let go with the fling still running.
    enum Finger { case resting, dragging, gone }
    func hold(_ finger: Finger?) { collectionView.finger = finger }

    /// How often the list has laid out, for tests.
    var layouts: Int { collectionView.passes }

    /// What a tap on a row's fold does, for tests: it says it will, then draws at another height.
    func resize(row: Int, to height: CGFloat) {
        guard let item = dataSource.itemIdentifier(for: IndexPath(item: row, section: 0)) else { return }
        willResize(item)
        measured(item, height)
    }

    var diagnostics: Diagnostics? {
        guard let collectionView else { return nil }
        let anchor: String
        switch self.anchor {
        case .end: anchor = "end"
        case .row(let item, let fromTop): anchor = "row \(String(describing: item).prefix(24)) at \(Int(fromTop))"
        }
        return Diagnostics(
            offset: collectionView.contentOffset.y.rounded(),
            contentHeight: collectionView.contentSize.height.rounded(),
            viewHeight: collectionView.bounds.height.rounded(),
            insetTop: collectionView.contentInset.top.rounded(),
            insetBottom: collectionView.contentInset.bottom.rounded(),
            anchor: anchor,
            rows: dataSource.snapshot().numberOfItems,
            visibleRows: collectionView.indexPathsForVisibleItems.count,
            swipe: TranscriptCell.lastSwipe,
            pull: pull,
            rest: rest)
    }
}
#endif

/// Over the oldest message shown: reads in the page before, and says how that goes (`OlderPages`).
struct EarlierMessagesButton: View {
    let phase: OlderPages.Phase
    let live: Bool
    let press: () -> Void

    /// As tall as its longest words would be, whatever it says: no state of it moves the messages.
    var body: some View {
        ZStack {
            button(OlderPages.Phase.failedWords).hidden()
            button(phase.words(live: live)).disabled(!live)
        }
    }

    private func button(_ words: String) -> some View {
        Button(action: press) { Label(words, systemImage: "arrow.up").font(.ah(.footnote)) }
            .buttonStyle(.bordered)
    }
}
