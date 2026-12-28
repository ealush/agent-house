import Foundation
import Observation

/// What the evidence says about one layer, for a decision: what you reviewed against what's
/// there now, what checks actually ran, what's still open. Never green on absence: "no
/// checks reported" is not "checks passed", and an unreviewed head is not reviewed.
struct LayerConfidence: Equatable, Sendable {
    enum Review: Equatable, Sendable {
        case notReviewed
        /// Reviewed at exactly this head.
        case current
        /// Rebased since your review, same patch: your review still covers it.
        case rebasedSamePatch
        /// The code changed after your review.
        case changedSinceReview
    }

    let review: Review
    let checks: Checks.Outcome
    let failingChecks: [String]
    let openFindings: Int
    let blockingFindings: Int
    let followups: Int
    /// The server's gates that still say no (bar merge order, which merging handles).
    let blockers: [MergeGate]
    /// Merge order, when this layer isn't next: a layer under it merges first.
    let order: MergeGate?
    /// A model re-review's verdict on requested fixes, when one ran.
    let verdict: Verdict?
    let agentWorking: Bool

    init(layer: Layer) {
        if !layer.approved || layer.reviewed == nil {
            review = .notReviewed
        } else if !layer.samePatch {
            review = .changedSinceReview
        } else if layer.rebased {
            review = .rebasedSamePatch
        } else {
            review = .current
        }
        checks = layer.checks.outcome
        failingChecks = layer.checks.failing
        openFindings = layer.open
        blockingFindings = layer.blocking
        followups = layer.followups
        blockers = layer.gates.filter { !$0.ok && $0.key != "order" }
        order = layer.gates.first { !$0.ok && $0.key == "order" }
        // Only while the fixes it judged still wait on you: accepted, the layer is yours to mark
        // reviewed, and Accept Fixes stayed the main action with no way to do that.
        verdict = layer.status == .rereview ? layer.current?.verdict : nil
        agentWorking = layer.status == .fixing
    }

    var reviewText: String {
        switch review {
        case .notReviewed: return "Not reviewed by you yet"
        case .current: return "You reviewed this exact revision"
        case .rebasedSamePatch: return "Rebased since your review; same changes"
        case .changedSinceReview: return "Changed since your review"
        }
    }

    var checksText: String {
        switch checks {
        case .none: return "No checks reported"
        case .pending: return "Checks still running"
        case .failing: return "Failing: \(failingChecks.joined(separator: ", "))"
        case .passing: return "Checks passed"
        }
    }

    /// What's missing before you could merge, in plain words, most important first.
    var missing: [String] {
        var out: [String] = []
        if review == .notReviewed { out.append("Your review of this revision") }
        if review == .changedSinceReview { out.append("A re-review of what changed") }
        if blockingFindings > 0 { out.append("\(blockingFindings) blocking finding\(blockingFindings == 1 ? "" : "s") resolved") }
        if checks == .failing { out.append("Passing checks") }
        if checks == .pending { out.append("Checks to finish") }
        for gate in blockers where !["reviewed", "findings", "checks"].contains(gate.key) {
            out.append(gate.detail ?? gate.label)
        }
        // Last: the one thing that's another layer's to do, not this one's.
        if let order { out.append(order.detail ?? order.label) }
        return out
    }

    /// Reviewed at this head, nothing blocking, checks not failing or running.
    /// Ready to merge now: reviewed, nothing holding it, and next in merge order (the host
    /// refuses a merge out of order, so offering one only led to its refusal).
    var readyToMerge: Bool { (review == .current || review == .rebasedSamePatch) && blockers.isEmpty && order == nil }

    /// Every non-review gate passes and this layer is next in merge order: the user can explicitly
    /// approve and merge this exact head in one confirmed step.
    var onlyNeedsReview: Bool {
        (review == .notReviewed || review == .changedSinceReview)
            && order == nil
            && blockers.allSatisfy { $0.key == "reviewed" }
            && checks != .failing
            && checks != .pending
            && blockingFindings == 0
    }
}

/// What merging the stack bottom-up would do (`apps/server/web/review/stackMerge.ts`), worked out
/// before asking; the host re-checks everything at merge time. Natively the merge never marks
/// a layer reviewed for you: a layer you haven't reviewed holds the merge.
struct StackMergePlan: Equatable, Sendable {
    /// `stays`: above where you chose to stop (`upTo(_:)`); it stays in review.
    enum State: String, Sendable { case ready, review, held, waits, restack, stays }
    struct Row: Equatable, Sendable, Identifiable {
        var id: Int { layer.pr }
        let layer: Layer
        let state: State
        let why: String?
        let step: Int
    }

    let rows: [Row]
    let lands: [Layer]
    let needsReview: [Layer]
    let stop: Row?

    var upTo: Layer? { lands.last }

    private init(rows: [Row], lands: [Layer], needsReview: [Layer], stop: Row?) {
        self.rows = rows
        self.lands = lands
        self.needsReview = needsReview
        self.stop = stop
    }

    /// The same merge, stopping once `pr` lands: what's above it stays in review. Merging
    /// only the next layer is this at the first layer that lands. A layer that can't land
    /// changes nothing.
    func upTo(_ pr: Int) -> StackMergePlan {
        guard let end = lands.firstIndex(where: { $0.pr == pr }), let at = rows.firstIndex(where: { $0.layer.pr == pr }) else { return self }
        let rows = rows.enumerated().map { i, r in i <= at ? r : Row(layer: r.layer, state: .stays, why: "Stays in review", step: r.step) }
        return StackMergePlan(rows: rows, lands: Array(lands[...end]), needsReview: [], stop: nil)
    }

    init(stack: ReviewStack, method: String) {
        let open = stack.layers.filter { $0.state == "open" }
        var rows: [Row] = []
        var heads = Set<String>()
        var stop: Row?
        var step = 0
        for (i, l) in open.enumerated() {
            let prev = i > 0 ? open[i - 1] : nil
            if prev == nil || l.ghStack == nil || l.ghStack != prev?.ghStack || (l.ghPos ?? 0) < (prev?.ghPos ?? 0) { step += 1 }
            if let stopRow = stop {
                rows.append(Row(layer: l, state: .waits, why: "Waits for \(stopRow.layer.name)", step: step))
                continue
            }
            let currentStep = step
            let sat = rows.contains { $0.step < currentStep && $0.layer.headRef == l.baseRef && !(l.ghStack != nil && $0.layer.ghStack == l.ghStack) }
            if method != "merge" && sat {
                let row = Row(layer: l, state: .restack, why: "Needs a restack once \(prev?.name ?? "the layer below") lands", step: step)
                stop = row
                rows.append(row)
                continue
            }
            if let bad = l.gates.first(where: { !$0.ok && $0.key != "order" && $0.key != "below" && $0.key != "reviewed" && !($0.key == "base" && heads.contains(l.baseRef)) }) {
                let row = Row(layer: l, state: .held, why: bad.detail ?? bad.label, step: step)
                stop = row
                rows.append(row)
                continue
            }
            let review = l.gates.contains { $0.key == "reviewed" && !$0.ok }
            if review {
                // Native: an unreviewed layer holds the merge here; you review it first.
                let row = Row(layer: l, state: .review, why: "Review \(l.name) first", step: step)
                stop = row
                rows.append(row)
                continue
            }
            rows.append(Row(layer: l, state: .ready, why: nil, step: step))
            heads.insert(l.headRef)
        }
        self.rows = rows
        lands = rows.filter { $0.state == .ready }.map(\.layer)
        needsReview = rows.filter { $0.state == .review }.map(\.layer)
        self.stop = stop
    }
}

/// The Review area: stacks in progress, one stack's cockpit, one layer's evidence, the
/// reviewer thread, findings, dispatches and the merge.
@MainActor
@Observable
final class ReviewModel {
    let review: ReviewAPI
    let context: LayerContextStore
    private(set) var stacks: [StackSummary] = []
    /// The host has listed them once: only then is an empty list that there are none.
    private(set) var listRead = false
    private(set) var repos: [ReviewRepo] = []
    private(set) var stack: ReviewStack? {
        didSet {
            // The same commit: how it stands now (your review of it, a verdict) is what's shown.
            guard let latest, opened?.pr == latest.pr, !movedOn(latest) else { return }
            opened = latest
        }
    }
    private(set) var findings: [Finding] = []
    private(set) var thread: [ThreadMessage] = []
    private(set) var threadSubscription: String?
    private(set) var followups: [Followup] = []
    private(set) var diff: DiffOut? {
        didSet {
            guard diff != oldValue else { return }
            diffFiles = diff.map { FileDiff.files(in: $0.text) } ?? []
            // Read from the layer's whole change only, and kept with the head it was read at.
            architecture = diff.flatMap { d in diffScope == .this ? ArchitectureOverview.read(diffFiles, head: d.to) : nil }
        }
    }
    /// How this layer changes the system, read from its own diff (`ArchitectureOverview`).
    private(set) var architecture: ArchitectureOverview?
    /// The selected layer as it was at the commit whose diff is on screen, set only with that diff.
    private var opened: Layer?
    /// The host reads which commit you were shown, and serves the diff of any it's named (`reviewShownCommit`).
    @ObservationIgnored private let hostTakesShown: @MainActor () -> Bool
    /// The latest diff asked for: a slower answer to one before it isn't put up.
    @ObservationIgnored private var asked = 0
    /// Times the host was asked for the stack, or to change it, and which of those the one here answered.
    @ObservationIgnored private var asks = 0
    @ObservationIgnored private var answered = 0
    /// The review being opened: an answer about another isn't put up.
    @ObservationIgnored private var opening: String?
    /// The host has answered since the page was last opened: before that, what's here may be long gone there.
    private(set) var heard = false
    /// The layer whose page the window is about to build anew in its other layout (`standsOver`).
    @ObservationIgnored private var standing: ReviewRoute?
    /// Counts the times a page opened again had to read its layer anew: it starts over, at its top or where you left that commit.
    private(set) var turned = 0
    /// The revision you were on when you asked to see a push: what "New push" is compared with.
    private var cameFrom: Int?
    /// What a push changed, counted once for the line that says so.
    private var counted: (id: Int, words: String)?
    /// A clean rebase the page couldn't go along with by itself: it's offered like any push.
    private var unfollowed: Int?
    /// The layer moved on since the architecture was read: it describes an older head.
    var architectureIsStale: Bool {
        guard let read = architecture?.head, let now = layer?.headSha, !read.isEmpty, !now.isEmpty else { return false }
        return !(read.hasPrefix(now) || now.hasPrefix(read))
    }
    /// The diff split into files, once per diff: parsing it in the view redid the work on
    /// every keystroke in the reviewer's field.
    private(set) var diffFiles: [FileDiff] = []
    private(set) var diffScope: DiffScope = .this
    private(set) var description: PRDescription?
    private(set) var plan: PlanText?
    private(set) var loading: Set<String> = []
    private(set) var error: String?
    /// Why the diff shown isn't the one asked for (the host or GitHub refused it): said where
    /// the diff goes, with a way to ask again. `error` is anyone's, and the next thing to
    /// load cleared it.
    private(set) var diffError: String?
    var selectedPR: Int?
    /// The selected layer's briefing is being written: the host's job, watched until it's in.
    private(set) var summarizing = false
    /// Why there's no briefing and none is coming (no model to write it, nothing fetched yet).
    private(set) var briefingBlocked: String?
    private var briefingWatch: Task<Void, Never>?
    /// Lines, files or findings attached to the next question for the reviewer.
    var attachments: [AskContext] = []

    init(api: APIClient, hostTakesShown: @escaping @MainActor () -> Bool = { false }) {
        review = ReviewAPI(api: api)
        context = LayerContextStore(review: review)
        self.hostTakesShown = hostTakesShown
    }

    /// The selected layer as the page shows it: at the commit whose diff is on screen, though another has
    /// been pushed since (`pushed`). So its counts, its state and its buttons are all about that code.
    var layer: Layer? {
        guard let latest, let opened, opened.pr == latest.pr, movedOn(latest) else { return latest }
        return latest.asOpened(opened)
    }
    /// The selected layer as the host last had it.
    private var latest: Layer? { stack?.layers.first { $0.pr == selectedPR } }
    /// The open stack with the selected layer as the page shows it: what a merge asked for here is about.
    var stackAsShown: ReviewStack? {
        guard let stack, let layer else { return stack }
        return stack.with(layers: stack.layers.map { $0.pr == layer.pr ? layer : $0 })
    }
    var confidence: LayerConfidence? { layer.map(LayerConfidence.init) }
    /// All a layer's page is drawn from, of one commit: its strip turned green ("Reviewed") for a push while the
    /// code of the commit before was on screen.
    var page: (layer: Layer, confidence: LayerConfidence, stack: ReviewStack)? {
        guard let layer, let confidence, let stack = stackAsShown else { return nil }
        return (layer, confidence, stack)
    }

    /// The stack and its findings, both at once: one round trip after the other held the page.
    private func reload(_ id: String) async throws {
        async let found = review.findings(id)
        try await take(id) { try await review.stack(id) }
        findings = try await found
    }

    /// The stack as the host answers `ask`, put up in the order asked: a slower answer to an earlier question
    /// never replaces a later one's. `changing`: it changes something there, so another question asked
    /// meanwhile may have been answered from before or after it. Then the stack is read once more.
    @discardableResult
    private func take(_ id: String, changing: Bool = false, _ ask: () async throws -> ReviewStack) async throws -> ReviewStack {
        asks += 1
        return await settle(id, asked: asks, changing: changing, try await ask())
    }

    private func settle(_ id: String, asked ticket: Int, changing: Bool, _ got: ReviewStack) async -> ReviewStack {
        guard (stack?.id ?? opening ?? id) == id else { return got }
        if changing, asks != ticket, let now = try? await take(id, { try await review.stack(id) }) { return now }
        guard ticket > answered, (stack?.id ?? opening ?? id) == id else { return got }
        answered = ticket
        heard = true
        if stack != got { stack = got }
        return got
    }

    /// Another review than the one that was open, as the host just answered it.
    private func arrive(_ new: ReviewStack) {
        opening = new.id
        answered = asks
        heard = true
        stack = new
    }

    private func load(_ what: String, _ body: () async throws -> Void) async {
        loading.insert(what)
        defer { loading.remove(what) }
        do {
            try await body()
            error = nil
        } catch {
            self.error = APIError.shown(error)
        }
    }

    func clearError() { error = nil }

    func loadList() async {
        await load("stacks") {
            async let s = review.stacks()
            async let r = review.repos()
            stacks = try await s
            listRead = true
            repos = (try? await r) ?? []
        }
    }

    func open(_ route: ReviewRoute, selecting: Bool = true) async {
        removed = false
        opening = route.stack
        // What was asked for before now says nothing of how it stands now.
        answered = asks
        heard = false
        guard let id = route.stack else {
            stack = nil
            await loadList()
            return
        }
        // Another stack: nothing of the last one stays up while this one loads (its title,
        // its layers and one layer's diff read as this stack's until the host answered).
        if let shown = stack, shown.id != id {
            stack = nil
            findings = []
            thread = []
            followups = []
            attachments = []
            plan = nil
            selectedPR = nil
            diff = nil
            opened = nil
            description = nil
            diffError = nil
            asked += 1
            loading.remove("diff")
            briefingWatch?.cancel()
            summarizing = false
            briefingBlocked = nil
        }
        // The stack and its findings together, then the layer and the reviewer's thread
        // together: four round trips one after another held the page on its spinner.
        await load("stack") {
            do {
                try await reload(id)
            } catch APIError.notFound {
                // The host's own words ("stack not found") say neither what it means nor why.
                throw APIError.notFound("Your host doesn’t have this review any more. It may have been deleted.")
            }
        }
        let threading = Task { await loadThread() }
        await withTaskCancellationHandler {
            if selecting {
                let shown = selectedPR
                selectedPR = route.pr ?? stack?.next ?? stack?.layers.first { $0.state == "open" }?.pr
                if let pr = selectedPR { await select(pr, again: pr == shown) }
            }
            await threading.value
        } onCancel: {
            threading.cancel()
        }
    }

    /// The window changes its layout with a layer of `route`'s stack on screen: opened next, that layer isn't one you
    /// come back to, and a push waits to be shown as it did. The layer's own route; nil with no code of it up.
    func standsOver(_ route: ReviewRoute) -> ReviewRoute? {
        standing = nil
        guard shown != nil, let id = stack?.id, id == route.stack, let pr = selectedPR else { return nil }
        standing = ReviewRoute(stack: id, pr: pr)
        return standing
    }

    func select(_ pr: Int, again: Bool = false) async {
        let stands = again && standing == ReviewRoute(stack: stack?.id, pr: pr)
        // Taken once; not by an opening that was called off for the next.
        if !Task.isCancelled { standing = nil }
        // The layer on screen, opened again (the page came back into view): what it shows
        // stays up while it refreshes, instead of blanking to a spinner on a slow link. Pushed
        // while you were away, it starts on the newest commit: only a page that stands open waits to be asked.
        let behind = again && heard && pushed != nil && !stands
        if again, !behind, selectedPR == pr, diff != nil, let id = stack?.id {
            let describing = Task {
                guard let fetched = try? await review.description(id, pr: pr) else { return }
                if stack?.id == id, selectedPR == pr { description = fetched }
            }
            await withTaskCancellationHandler {
                await loadDiff(diffScope)
                await describing.value
            } onCancel: {
                describing.cancel()
            }
            return
        }
        // The page is up already, on the commit before or on none yet (a list's tap picks the layer as the page opens).
        if again { turned += 1 }
        selectedPR = pr
        diff = nil
        opened = nil
        cameFrom = nil
        diffError = nil
        description = nil
        briefingWatch?.cancel()
        summarizing = false
        briefingBlocked = nil
        guard let id = stack?.id else { return }
        // The briefing writes itself for an open layer that has none, and the next layer's
        // gets started too, so it's ready when you move on.
        if let stack, Self.wantsBriefing(pr, in: stack) {
            Task { await brief() }
            if let next = Self.nextOpen(after: pr, in: stack) { Task { _ = try? await review.summarize(id, pr: next) } }
        }
        // A layer you reviewed before opens on what changed since; a commit you were reading, on what you left it at.
        let l = stack?.layers.first { $0.pr == pr }
        let left = place?.scope.flatMap { $0 == .push ? nil : $0 }
        diffScope = left ?? (l?.opensOnSince == true ? .since : .this)
        // The diff and the PR's description together.
        let describing = Task {
            // A description that fails is no error of the page's: the layer reads without it.
            guard let fetched = try? await review.description(id, pr: pr) else { return }
            // Another layer was picked while this one's was on its way: it isn't that layer's.
            if stack?.id == id, selectedPR == pr { description = fetched }
        }
        await withTaskCancellationHandler {
            await loadDiff(diffScope)
            await describing.value
        } onCancel: {
            describing.cancel()
        }
    }

    /// The layer's diff in another scope, or again: of the commit on screen, never a newer one.
    func loadDiff(_ scope: DiffScope) async {
        // A host that serves only the newest commit has no other diff of the one on screen.
        guard canPickScope, let id = stack?.id, let pr = selectedPR else { return }
        let was = diffScope
        diffScope = scope
        diffError = nil
        let request = nextRequest()
        defer { if asked == request { loading.remove("diff") } }
        do {
            let (fetched, at) = try await fetchDiff(id, pr, scope, of: layer)
            // Another layer or scope was picked while this was on its way: a slow answer for
            // the last one must not land on this one's page.
            guard asked == request, stack?.id == id, selectedPR == pr else { return }
            put(fetched, of: at, scope)
        } catch {
            guard asked == request, stack?.id == id, selectedPR == pr, !Task.isCancelled else { return }
            // Pushed meanwhile, on a host that has only the newest: the page stays, and says there's a push.
            if case .layerMovedOn = APIError.wrap(error) { diffScope = was } else { diffError = APIError.shown(error) }
        }
    }

    private func nextRequest() -> Int {
        asked += 1
        loading.insert("diff")
        return asked
    }

    private func put(_ fetched: DiffOut, of at: Layer?, _ scope: DiffScope) {
        diffScope = scope
        diff = fetched
        opened = at
        // What's been learned of the same commit since it was asked for.
        if let latest, latest.pr == at?.pr, !movedOn(latest) { opened = latest }
        diffError = nil
        keepPlace { $0.scope = scope }
    }

    /// The diff of `target`'s commit, and the layer as it was at the commit the answer says it's of.
    /// A host from before `reviewShownCommit` answers with its newest whatever the page has read: with
    /// nothing up yet (or going to a push, `replacing`) the page is about that one, else it's `layerMovedOn`.
    private func fetchDiff(_ id: String, _ pr: Int, _ scope: DiffScope, of target: Layer?, from: Int? = nil, replacing: Bool = false) async throws -> (DiffOut, Layer?) {
        var target = target
        for _ in 0..<3 {
            let commit = target?.current.map { ShownCommit(head: $0.headSha, base: $0.baseSha) }
            let fetched = try await review.diff(id, pr: pr, scope: scope, at: hostTakesShown() ? commit : nil, from: scope == .push ? from ?? cameFrom : nil)
            guard let commit, fetched.to != commit.head || (scope == .this && fetched.from != commit.base) else { return (fetched, target) }
            let up = diff != nil && opened?.pr == pr
            let now = try await reread(id)
            if up, !replacing { throw APIError.layerMovedOn("") }
            target = now.layers.first { $0.pr == pr }
        }
        throw APIError.conflict("#\(pr) keeps changing. Try again in a moment.")
    }

    // MARK: A push while you read

    /// The commit whose diff is on screen, by the diff's own word; nil while none is.
    var shown: ShownCommit? {
        guard let diff, let opened, opened.pr == selectedPR else { return nil }
        return ShownCommit(head: diff.to, base: opened.current?.baseSha)
    }

    /// Whether `latest` is at another commit than the one on screen, or the same on another base.
    private func movedOn(_ latest: Layer) -> Bool {
        guard let diff, let opened, opened.pr == latest.pr, let current = latest.current else { return false }
        return current.headSha != diff.to || opened.current.map { $0.baseSha != current.baseSha } ?? false
    }

    private var newer: Layer? { latest.flatMap { movedOn($0) ? $0 : nil } }

    /// The newer commit is the same change, by the host's word: the page goes along with it by itself.
    /// An older host's word for that passes over spaces, so there it's a push like any other.
    private var rebasedClean: Bool {
        guard let newer, newer.current?.id != unfollowed, hostTakesShown() else { return false }
        return newer.state == opened?.state && newer.current?.patchId == opened?.current?.patchId
    }

    /// The layer as pushed since you opened it, to be shown only when you ask (`showPush`).
    var pushed: Layer? { rebasedClean ? nil : newer }

    /// "New push: +1 −1", once that's known.
    var pushWords: String {
        guard let counted, counted.id == pushed?.current?.id else { return "New push" }
        return "New push: \(counted.words)"
    }

    /// The host may have moved on from what's here: a push waits to be shown, or the page was opened again
    /// and the host hasn't answered yet.
    var behind: Bool { pushed != nil || !heard }

    /// Whether what you decide now is about code you can see, and the layer's newest: not before its diff
    /// is up, nor while the page is behind.
    var canDecide: Bool { shown != nil && latest?.current != nil && !behind }

    /// Why nothing can be decided, or merged, over a push you haven't been shown.
    nonisolated static let pushedFirst = "A new push came after the code you see. Show it first."

    /// The commit you were shown, for a host that keeps it with what you say.
    private var told: ShownCommit? { told(nil) }
    private func told(_ began: ShownCommit?) -> ShownCommit? { hostTakesShown() ? began ?? shown : nil }

    /// The diff of the commit on screen can be had in another scope.
    var canPickScope: Bool { pushed == nil || hostTakesShown() }

    /// What the diff can show.
    var scopes: [DiffScope] { cameFrom == nil ? DiffScope.always : [.push] + DiffScope.always }

    /// Which newer commit there is to meet, for the page to do it once.
    var meeting: Int? { newer?.current?.id }

    /// A newer commit has come: a clean rebase is gone along with, any other is counted for its line.
    func meetPush() async {
        guard hostTakesShown(), let id = stack?.id, let newer, let next = newer.current, let was = opened?.current else { return }
        guard rebasedClean else {
            guard counted?.id != next.id, let new = try? await review.diff(id, pr: newer.pr, scope: .push, at: ShownCommit(head: next.headSha, base: next.baseSha), from: was.id) else { return }
            let files = FileDiff.files(in: new.text)
            counted = (next.id, new.kind == "range" ? "rebased, with changes" : "+\(files.reduce(0) { $0 + $1.additions }) −\(files.reduce(0) { $0 + $1.deletions })")
            return
        }
        let request = nextRequest(), read = viewed, left = place, scope = diffScope
        defer { if asked == request { loading.remove("diff") } }
        do {
            let (fetched, at) = try await fetchDiff(id, newer.pr, scope, of: newer, replacing: true)
            guard asked == request, stack?.id == id, selectedPR == newer.pr else { return }
            put(fetched, of: at, scope)
            // The same change: the files you've ticked are read.
            if let key = viewedKey, !read.isEmpty { viewedFiles[key, default: []].formUnion(read) }
            if let left { keepPlace { $0 = left } }
        } catch {
            if !Task.isCancelled { unfollowed = next.id }
        }
    }

    /// Go to the newest push, on what it changed since the commit you were on. What's on screen stays until
    /// that is here, and for good if it can't be had.
    func showPush() async {
        guard let id = stack?.id, let now = pushed, !loading.contains("push") else { return }
        let was = opened?.current?.id
        let scope: DiffScope = hostTakesShown() && was != nil ? .push : now.opensOnSince ? .since : .this
        loading.insert("push")
        defer { loading.remove("push") }
        let request = nextRequest()
        defer { if asked == request { loading.remove("diff") } }
        do {
            let (fetched, at) = try await fetchDiff(id, now.pr, scope, of: now, from: was, replacing: true)
            guard asked == request, stack?.id == id, selectedPR == now.pr else { return }
            if scope == .push { cameFrom = was }
            put(fetched, of: at, scope)
            error = nil
        } catch {
            guard asked == request, stack?.id == id, selectedPR == now.pr else { return }
            self.error = APIError.shown(error)
        }
    }

    /// A decision about the commit on screen, refused when that isn't the layer's newest: a host with
    /// `reviewShownCommit` refuses it itself; an older one takes some without a word, so it's asked first.
    private func decide(_ what: String, _ body: (_ id: String, _ pr: Int, _ shown: ShownCommit) async throws -> Void) async {
        guard let id = stack?.id, let pr = selectedPR else { return }
        await load(what) {
            // The same change on a new commit: it's that one's diff that's decided on, once it's here.
            if rebasedClean { await meetPush() }
            if pushed == nil, !hostTakesShown() || !heard { _ = try await reread(id) }
            if newer != nil { throw APIError.layerMovedOn(Self.pushedFirst) }
            guard stack?.id == id, selectedPR == pr, let shown else { throw APIError.conflict("The code of #\(pr) isn’t on screen yet.") }
            do {
                try await body(id, pr, shown)
            } catch {
                guard case .layerMovedOn = APIError.wrap(error) else { throw error }
                // The page hadn't heard: it reads the stack again, so it says there's a push.
                _ = try? await reread(id)
                throw APIError.layerMovedOn(Self.pushedFirst)
            }
        }
    }

    /// To a host that doesn't take the commit, a comment on code a push has since replaced says which one
    /// it was about in its own words: its lines are that one's. `of`: the commit it was begun on.
    private func about(_ body: String?, of began: ShownCommit? = nil) -> String? {
        guard !hostTakesShown(), let commit = began ?? shown, pushed != nil || isOld(commit) else { return body }
        let note = "(About \(commit.head.prefix(7)), from before the newest push.)"
        return body.flatMap { $0.isEmpty ? nil : "\($0)\n\n\(note)" } ?? note
    }

    /// Whether the layer has moved on from `commit`, by what the host last said.
    func isOld(_ commit: ShownCommit) -> Bool { latest?.current.map { $0.headSha != commit.head } ?? false }

    // MARK: What you leave behind

    /// Where you were on a layer's page, for when you come back to the same commit.
    struct Place: Equatable, Sendable {
        var scope: DiffScope?
        var section: String?
        var folded: Set<String> = []
        var whole: Set<String> = []
        /// The file at the top of the page, and how far down it: the part of what can be scrolled through.
        var file: String?
        var down: Double = 0
        /// The first line wholly in sight, among the file's, and how far down the page it stands: `down` is of a page
        /// of one height, whose lines wrap in one place.
        var line: Int?
        var standsAt: Double = 0

        /// The first of a file's lines to begin at `edge` or under it, `tops` being where each begins (half a point
        /// is the page's own rounding).
        static func firstLine(_ tops: [Double], from edge: Double) -> Int? {
            tops.firstIndex { $0 >= edge - 0.5 }
        }

        /// Where to anchor a line `tall` points high, in a page that shows `seen`, for it to stand there again: an
        /// anchor is the same part of the line and of the page.
        func anchor(line tall: Double, seen: Double) -> Double {
            seen > tall ? min(1, max(0, standsAt / (seen - tall))) : 0
        }
    }

    /// The way back to a line, a look at a time: its file until that's laid out, then the line until it stands where it
    /// stood. Near a page's end it can't: then where it no longer moves. After sixty looks (three seconds) it's over
    /// either way, so a file that's never laid out keeps nobody.
    struct WayBack {
        enum Step { case file, line, there }
        private let goal: Double
        private var last: Double?
        private var still = 0, looks = 0
        private let least: Int
        /// `least`: not over before so many looks, for a page that's laid out more than once.
        init(to goal: Double, least: Int = 0) { (self.goal, self.least) = (goal, least) }

        /// `at` is where the line stands now, nil before it's laid out; `past`, that the page stands further down than its file.
        mutating func next(from at: Double?, past: Bool = true) -> Step {
            looks += 1
            guard looks <= 60 else { return .there }
            let step = look(at, past)
            return step == .there && looks < least ? .line : step
        }

        private mutating func look(_ at: Double?, _ past: Bool) -> Step {
            guard let at else { (last, still) = (nil, 0); return past ? .file : .there }
            still = last.map { abs($0 - at) <= 1 } == true ? still + 1 : 0
            last = at
            return still >= (abs(at - goal) <= 1 ? 2 : 6) ? .there : .line
        }
    }

    /// Per layer at its commit, as the Viewed boxes. Kept while the app runs.
    @ObservationIgnored private var places: [String: Place] = [:]
    var place: Place? { viewedKey.flatMap { places[$0] } }
    func keepPlace(_ change: (inout Place) -> Void) {
        guard let key = viewedKey else { return }
        change(&places[key, default: Place()])
    }

    /// A comment you began and didn't send, with the lines it's about and the commit they're of: it never moves to others.
    struct Unfinished: Equatable, Identifiable, Sendable {
        var id = UUID()
        var path: String?
        var lines: [DiffLine] = []
        var title = ""
        var body = ""
        var severity: Finding.Severity = .should
        /// It was going straight to the session, not into the queue.
        var sends = false
        var commit: ShownCommit?

        var isEmpty: Bool { (title + body).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        /// "users.ts:12"
        var at: String? { path.map { p in (p as NSString).lastPathComponent + (lines.first?.number.map { ":\($0)" } ?? "") } }
        var range: ClosedRange<Int>? {
            let numbers = lines.compactMap(\.number)
            return numbers.isEmpty ? nil : numbers.min()!...numbers.max()!
        }
    }

    /// Per layer, whatever is pushed to it, the latest last. Kept while the app runs.
    private var begun: [String: [Unfinished]] = [:]
    /// Those that went, or are on their way: closing the sheet meanwhile leaves nothing behind.
    @ObservationIgnored private var gone: Set<UUID> = []
    /// The layer on screen, as a comment on it is kept by.
    var begunKey: String? { stack.flatMap { s in selectedPR.map { "\(s.id)#\($0)" } } }
    var unfinished: [Unfinished] { begunKey.flatMap { begun[$0] } ?? [] }

    /// A comment on these lines of the commit on screen: the one begun there, or a new one. One begun on others stays where it is.
    func begin(path: String?, lines: [DiffLine], sends: Bool) -> Unfinished {
        var comment = unfinished.last { $0.path == path && $0.lines == lines && $0.commit?.head == shown?.head } ?? Unfinished(path: path, lines: lines, commit: shown)
        comment.sends = sends
        return comment
    }

    /// As its sheet closes, not at every letter: the page under it says so, and would be drawn again each time.
    /// `key`: the layer it was begun on, wherever the page has gone since. Emptied, there's none any more.
    func leave(_ comment: Unfinished, on key: String?) {
        guard let key, !gone.contains(comment.id) else { return }
        begun[key, default: []].removeAll { $0.id == comment.id }
        if !comment.isEmpty { begun[key, default: []].append(comment) }
    }

    func discard(_ comments: [Unfinished], on key: String?) {
        guard let key else { return }
        begun[key]?.removeAll { one in comments.contains { $0.id == one.id } }
    }

    /// Into the review's queue. False when it didn't go: then it's unfinished again.
    func queue(_ comment: Unfinished, on key: String?) async -> Bool {
        await sending(comment, on: key) {
            await addFinding(title: comment.title, body: comment.body, severity: comment.severity, path: comment.path, lines: comment.range, of: comment.commit) ? true : nil
        } != nil
    }

    /// Straight to the session; nil when it didn't go.
    func send(_ comment: Unfinished, on key: String?) async -> DispatchResult? {
        await sending(comment, on: key) {
            await sendQuickComment(title: comment.title, severity: comment.severity.rawValue, path: comment.path, line: comment.lines.first?.number, of: comment.commit)
        }
    }

    /// While it's on its way it isn't unfinished: offered again, it could go twice. Only a failure puts it back.
    private func sending<T>(_ comment: Unfinished, on key: String?, _ go: () async -> T?) async -> T? {
        gone.insert(comment.id)
        discard([comment], on: key)
        if let went = await go() { return went }
        gone.remove(comment.id)
        leave(comment, on: key)
        return nil
    }

    /// What the page says of them: where the one there is, or how many.
    var unfinishedWords: String? {
        let all = unfinished
        return all.count > 1 ? "\(all.count) unfinished comments" : all.first.map { words(of: $0) }
    }

    /// Where it is, and which commit it's of once that isn't the one on screen.
    func words(of comment: Unfinished) -> String {
        let what = ["Unfinished comment", comment.at].compactMap { $0 }.joined(separator: " · ")
        guard let commit = comment.commit, commit.head != shown?.head else { return what }
        return "\(what) · on \(commit.head.prefix(7))"
    }

    func loadThread() async {
        guard let id = stack?.id else { return }
        await load("thread") {
            let t = try await review.thread(id)
            thread = t.messages
            threadSubscription = t.subscriptionId
            // Not the layer's findings: the thread's are only those the reviewer proposed in it
            // (yours and GitHub's were hidden until the next refresh). `findings` has them all.
        }
    }

    func loadPlan() async {
        guard let id = stack?.id else { return }
        await load("plan") { plan = try await review.plan(id) }
    }

    func refresh() async {
        guard let id = stack?.id else { return }
        await load("sync") {
            // In turn: a sync can change the findings it's followed by.
            try await take(id, changing: true) { try await review.sync(id) }
            findings = try await review.findings(id)
        }
    }

    /// Seconds between two looks at the host while a layer's page is up: the web's.
    nonisolated static let listens = 15.0

    /// The stack and its findings as the host has them, quietly: how the page hears of a push.
    func listen() async {
        guard let id = stack?.id, loading.isEmpty else { return }
        async let found = review.findings(id)
        // Nothing asked for it: a host out of reach is said elsewhere, and something done meanwhile knows better.
        guard let now = try? await take(id, { try await review.stack(id) }), let open = try? await found, loading.isEmpty, stack == now, !Task.isCancelled else { return }
        if findings != open { findings = open }
    }

    // MARK: Challenge

    func attach(_ context: AskContext) {
        if !attachments.contains(where: { $0.key == context.key }) { attachments.append(context) }
    }

    /// False when it didn't go (the field gives the question back).
    @discardableResult
    func ask(_ text: String, wholeStack: Bool = false) async -> Bool {
        guard let id = stack?.id, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        let context = attachments
        var asked = false
        await load("ask") {
            let reply = try await review.ask(id, pr: wholeStack ? nil : selectedPR, text: text, subscriptionId: threadSubscription, context: context)
            thread.append(reply.asked)
            thread.append(reply.message)
            followups = reply.followups
            if !reply.findings.isEmpty { findings = try await review.findings(id) }
            attachments = []
            asked = true
        }
        return asked
    }

    func pickSubscription(_ id: String) async {
        guard let stackID = stack?.id else { return }
        await load("subscription") {
            try await review.pickSubscription(stackID, subscription: id)
            threadSubscription = id
        }
    }

    func clearThread() async {
        guard let id = stack?.id else { return }
        await load("thread") {
            try await review.clearThread(id)
            thread = []
        }
    }

    // MARK: Findings

    /// `of`: the commit it was begun on, when that isn't the one on screen any more. Whether the host took it:
    /// the page not being read again after that is no reason to send it twice.
    @discardableResult
    func addFinding(title: String, body: String, severity: Finding.Severity, path: String?, lines: ClosedRange<Int>?, of began: ShownCommit? = nil) async -> Bool {
        guard let id = stack?.id, let pr = selectedPR else { return false }
        var went = false
        await load("finding") {
            _ = try await review.addFinding(id, NewFinding(ownerPr: pr, foundOnPr: pr, title: title, body: about(body, of: began), severity: severity.rawValue, path: path, lineStart: lines?.lowerBound, lineEnd: lines?.upperBound, head: told(began)?.head, base: told(began)?.base))
            went = true
            try await reload(id)
        }
        return went
    }

    func setFinding(_ finding: Finding, state: Finding.State? = nil, severity: Finding.Severity? = nil, owner: Int? = nil, note: String?? = nil) async {
        guard let id = stack?.id else { return }
        await load("finding") {
            _ = try await review.updateFinding(id, finding: finding.id, FindingPatch(state: state?.rawValue, severity: severity?.rawValue, ownerPr: owner, note: note))
            try await reload(id)
        }
    }

    func resolveThread(_ finding: Finding, reply: String) async {
        guard let id = stack?.id else { return }
        await load("resolve") {
            _ = try await review.resolveThread(id, finding: finding.id, body: reply)
            // The stack too: a layer's counts, gates and status are worked out from its findings.
            try await reload(id)
        }
    }

    /// What came of asking GitHub for a layer's threads.
    enum ThreadsImport: Equatable, Sendable {
        case added(Int)
        /// GitHub, or the host, couldn't be read: not the same as nothing new.
        case unread(String)

        var words: String {
            switch self {
            case .added(let n): n == 0 ? "No new threads" : "Imported \(n)"
            case .unread(let why): "Couldn’t read GitHub’s comments: \(why)"
            }
        }

        var failed: Bool { if case .unread = self { true } else { false } }
    }

    func importThreads() async -> ThreadsImport {
        guard let id = stack?.id, let pr = selectedPR else { return .added(0) }
        loading.insert("threads")
        defer { loading.remove("threads") }
        let added: Int
        do { added = try await review.importThreads(id, pr: pr).added } catch { return .unread(APIError.wrap(error).message) }
        await load("threads") { try await reload(id) }
        return .added(added)
    }

    func findings(for pr: Int) -> [Finding] { findings.filter { $0.ownerPr == pr } }

    /// Files you've marked viewed, per layer at its head (a new revision starts over), as
    /// GitHub's Viewed boxes. Kept while the app runs.
    private var viewedFiles: [String: Set<String>] = [:]

    private var viewedKey: String? {
        guard let id = stack?.id, let layer else { return nil }
        return "\(id)#\(layer.pr)@\(layer.headSha)"
    }

    var viewed: Set<String> { viewedKey.flatMap { viewedFiles[$0] } ?? [] }

    func setViewed(_ path: String, _ on: Bool) {
        guard let key = viewedKey else { return }
        if on { viewedFiles[key, default: []].insert(path) } else { viewedFiles[key]?.remove(path) }
    }

    /// The layer `offset` places from the selected one, bottom to top (+1 is the one above).
    func neighbor(_ offset: Int) -> Layer? {
        guard let layers = stack?.layers, let pr = selectedPR else { return nil }
        return Self.neighbor(of: pr, offset, in: layers)
    }

    nonisolated static func neighbor(of pr: Int, _ offset: Int, in layers: [Layer]) -> Layer? {
        guard let at = layers.firstIndex(where: { $0.pr == pr }) else { return nil }
        let to = at + offset
        return layers.indices.contains(to) ? layers[to] : nil
    }

    /// The session linked to the open stack (fixes owner, falling back to the session that made it).
    var linkedSession: StackOwner? { stack?.owner ?? stack?.origin }

    /// Active open layer for actions triggered from Stack Overview (like Reviewer Chat → Send to Session).
    var activeOpenLayer: Layer? {
        if let layer, layer.state == "open" { return layer }
        guard let stack else { return nil }
        if let next = stack.next, let l = stack.layers.first(where: { $0.pr == next && $0.state == "open" }) { return l }
        return stack.layers.first(where: { $0.state == "open" })
    }

    // MARK: Request fixes

    /// The instruction for the agent: fixes for findings, or (`kind`) a restack or a merge
    /// the agent carries out itself (`method` for a merge).
    func draftDispatch(findings ids: [Int], extra: String = "", kind: String? = nil, method: String? = nil, pr overridePr: Int? = nil) async -> String? {
        guard let id = stack?.id, let pr = overridePr ?? selectedPR ?? activeOpenLayer?.pr else { return nil }
        var text: String?
        await load("dispatch") { text = try await review.dispatchText(id, pr: pr, findings: ids, extra: extra, kind: kind, method: method, shown: pr == selectedPR ? told : nil) }
        return text
    }

    /// Send the requested fixes to the implementing agent (or a new one in a fresh worktree).
    func dispatch(findings ids: [Int], text: String, to target: String?, newSessionPreset: String?, kind: String? = nil, pr overridePr: Int? = nil, postToGitHub: Bool = false, attachments: [String] = []) async -> DispatchResult? {
        guard let id = stack?.id, let pr = overridePr ?? selectedPR ?? activeOpenLayer?.pr else { return nil }
        var result: DispatchResult?
        await load("dispatch") {
            result = try await review.dispatch(id, pr: pr, findings: ids, text: text, targetUid: target, newSessionPreset: newSessionPreset, kind: kind, postToGitHub: postToGitHub, attachments: attachments, shown: pr == selectedPR ? told : nil)
            try await reload(id)
        }
        return result
    }

    /// A review straight to the layer's author on GitHub, for a PR no session here is fixing.
    /// Requested changes leave the layer waiting on its author until a new head arrives.
    /// `head`: the one you were shown; the host refuses a verdict on any other.
    func reviewOnGitHub(event: String, body: String, findings ids: [Int], head: String?) async -> DispatchResult.GitHubPost? {
        guard let id = stack?.id, let pr = selectedPR ?? activeOpenLayer?.pr else { return nil }
        var result: DispatchResult.GitHubPost?
        await load("github-review") {
            let out: GitHubReviewResult
            do {
                out = try await review.githubReview(id, pr: pr, event: event, body: event == "COMMENT" ? about(body) ?? "" : body, findings: ids, head: head)
            } catch {
                if case .layerMovedOn = APIError.wrap(error) { _ = try? await reread(id) }
                throw error
            }
            result = out.github
            try await reload(id)
        }
        return result
    }

    /// Log a comment (optionally line-anchored) and send it directly back to the linked session in one call.
    func sendQuickComment(title: String, body: String? = nil, severity: String = "should", path: String? = nil, line: Int? = nil, of began: ShownCommit? = nil) async -> DispatchResult? {
        guard let id = stack?.id, let pr = selectedPR ?? activeOpenLayer?.pr else { return nil }
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        var result: DispatchResult?
        await load("quick-send") {
            result = try await review.dispatch(
                id,
                pr: pr,
                findings: [],
                text: nil,
                targetUid: nil,
                newSessionPreset: nil,
                comment: InlineComment(title: trimmed, body: about(body, of: began), severity: severity, path: path, lineStart: line, lineEnd: line),
                shown: pr == selectedPR ? told(began) : nil
            )
            try await reload(id)
        }
        return result
    }

    func deleteFinding(_ fid: Int) async {
        guard let id = stack?.id else { return }
        await load("finding:\(fid)") {
            try await review.deleteFinding(id, finding: fid)
            try await reload(id)
        }
    }

    // MARK: Decide

    /// Your decision, at the head you're looking at. Withdraw with `false`.
    func markReviewed(_ approved: Bool = true) async {
        guard approved else {
            guard let id = stack?.id, let pr = selectedPR else { return }
            await load("approve") { try await take(id, changing: true) { try await review.approve(id, pr: pr, approved: false) } }
            return
        }
        await decide("approve") { id, pr, shown in try await take(id, changing: true) { try await review.approve(id, pr: pr, shown: shown) } }
    }

    /// Accept a model re-review's verdict on the fixes, with your overrides.
    func acceptFixes(overrides: [Int: String] = [:]) async {
        await decide("accept") { id, pr, shown in
            try await take(id, changing: true) { try await review.accept(id, pr: pr, overrides: overrides, shown: shown) }
            findings = try await review.findings(id)
        }
    }

    /// Reject and close the current layer's PR on GitHub, optionally removing the review if done.
    @discardableResult
    func closeLayer(comment: String? = nil, removeIfDone: Bool = false) async -> Bool {
        guard let id = stack?.id, let pr = selectedPR else { return false }
        var closed = false
        await load("close") {
            asks += 1
            let ticket = asks
            let result = try await review.closeLayer(id, pr: pr, comment: comment, removeIfDone: removeIfDone)
            closed = true
            if result.removed {
                stack = nil
                removed = true
                stacks.removeAll { $0.id == id }
            } else if let updated = result.stack {
                let now = await settle(id, asked: ticket, changing: true, updated)
                if let next = now.next { await select(next) }
            }
        }
        return closed
    }

    /// Asks the host for the selected layer's briefing (`force`: write it again) and watches
    /// until it's written.
    func brief(force: Bool = false) async {
        guard let id = stack?.id, let pr = selectedPR else { return }
        briefingBlocked = nil
        await load("summary") {
            let start = try await review.summarize(id, pr: pr, force: force)
            // Moved to another layer (or stack) meanwhile: this answer is the old one's.
            guard stack?.id == id, selectedPR == pr else { return }
            if start.started {
                watchBriefing(id: id, pr: pr)
            } else {
                briefingBlocked = Self.blockedReason(start.reason)
            }
        }
    }

    private func watchBriefing(id: String, pr: Int) {
        briefingWatch?.cancel()
        summarizing = true
        briefingWatch = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(2))
                guard let self, !Task.isCancelled else { return }
                let busy = try? await self.review.busy(id, pr: pr)
                if busy?.summarizing == true { continue }
                if self.stack?.id == id { _ = try? await self.reread(id) }
                guard !Task.isCancelled else { return }
                // Still the watch under way (selecting another layer cancels it), so its
                // spinner is this one's to stop, whichever layer is showing.
                self.summarizing = false
                if self.selectedPR == pr {
                    if (self.layer?.current?.summary ?? "").isEmpty, busy != nil {
                        self.briefingBlocked = "The model didn’t write a briefing this time. Try again, or pick another model in Settings."
                    }
                }
                return
            }
        }
    }

    nonisolated static func wantsBriefing(_ pr: Int, in stack: ReviewStack) -> Bool {
        guard let layer = stack.layers.first(where: { $0.pr == pr }), layer.state == "open", let current = layer.current else { return false }
        return current.summary?.isEmpty ?? true
    }

    nonisolated static func nextOpen(after pr: Int, in stack: ReviewStack) -> Int? {
        let open = stack.layers.filter { $0.state == "open" }.map(\.pr)
        guard let at = open.firstIndex(of: pr), at + 1 < open.count else { return nil }
        return open[at + 1]
    }

    /// The host's reason a briefing didn't start, said for a person; nil when there's one already.
    nonisolated static func blockedReason(_ reason: String?) -> String? {
        switch reason {
        case "no subscription": return "Briefings need a model. Add a subscription in Settings and they write themselves."
        case "not fetched yet": return "This layer hasn’t been fetched yet. Sync the stack, then it can be briefed."
        default: return nil
        }
    }

    // MARK: Merge

    enum MergeOutcome: Equatable, Sendable {
        /// `with`: what landed with it, from under it in GitHub's stack.
        case merged(next: Int?, restack: [Int], waiting: String?, with: [Int] = [])
        /// What would land isn't what you confirmed: nothing merged; the stack as it is now.
        case changed(String, ReviewStack)
        case refused(String)

        /// What a merge that went through says once its sheet has closed (it closes, so the
        /// page behind, already on the next layer, can be seen); nil for one that didn't.
        func toast(pr: Int) -> String? {
            guard case .merged(_, let restack, let waiting, let under) = self else { return nil }
            let landed = (under + [pr]).map { "#\($0)" }.joined(separator: ", ")
            let done = waiting != nil ? "GitHub is finishing the merge of \(landed)" : "Merged \(landed)"
            return restack.isEmpty ? done : "\(done) · \(restack.map { "#\($0)" }.joined(separator: ", ")) \(restack.count == 1 ? "needs" : "need") a restack"
        }

        /// Why nothing merged, for the sheet to keep showing; nil for a merge that went through.
        var failure: String? {
            switch self {
            case .merged: return nil
            case .changed(let message, _), .refused(let message): return message
            }
        }
    }

    enum StackMergeOutcome: Equatable, Sendable {
        case done(StackMergeResult)
        /// What would land isn't what you confirmed: nothing merged; the stack as it is now.
        case changed(String, ReviewStack)
        case refused(String)
    }

    /// Merge one layer, `plan`'s last, at the heads you were shown (or explicitly approve & merge that
    /// exact head). The host refuses when something else would land (`hostHoldsPlan`: `reviewMergePlan`);
    /// for an older one the stack is read afresh first and compared here.
    func merge(_ id: String, plan: [MergeLanding], approveHead: Bool = false, hostHoldsPlan: Bool) async -> MergeOutcome {
        guard let last = plan.last else { return .refused("No layer selected") }
        do {
            if !hostHoldsPlan {
                let now = try await freshly(id)
                if let why = plan.changed(to: now.landing(with: last.pr).map(\.landing)) { return .changed(why, now) }
            }
            let result = try await review.merge(id, pr: last.pr, expectedHead: approveHead || !hostHoldsPlan ? last.head : nil, approveHead: approveHead, plan: plan)
            // It has merged: a page that can't be read afresh now says nothing against that.
            if stack?.id == id {
                _ = try? await reread(id)
                if let next = result.next { await select(next) }
            }
            return .merged(next: result.next, restack: result.restack, waiting: result.waiting, with: (result.waiting == nil ? result.merged : plan.map(\.pr)).filter { $0 != last.pr })
        } catch {
            guard case .stackChanged(let said) = APIError.wrap(error) else { return .refused(APIError.wrap(error).message) }
            let why = Self.whatChanged(said)
            do { return .changed(why, try await reread(id)) } catch { return .refused(Self.unread(why, error)) }
        }
    }

    /// Merge stack `id` bottom-up, exactly `plan`: the stack open here, or one from the list. Never
    /// marks anything reviewed for you. The list follows what landed.
    func mergeStack(_ id: String, method: String, plan: [MergeLanding], hostHoldsPlan: Bool) async -> StackMergeOutcome {
        guard let last = plan.last else { return .refused("Nothing can merge yet") }
        do {
            if !hostHoldsPlan {
                let now = try await freshly(id)
                let lands = StackMergePlan(stack: now, method: method).upTo(last.pr).lands
                if let why = plan.changed(to: lands.map(\.landing)) { return .changed(why, now) }
            }
            let result = try await review.mergeStack(id, method: method, markReviewed: false, plan: plan)
            if stack?.id == id { _ = try? await reread(id) }
            if let listed = try? await review.stacks() { stacks = listed }
            return .done(result)
        } catch {
            guard case .stackChanged(let said) = APIError.wrap(error) else { return .refused(APIError.wrap(error).message) }
            let why = Self.whatChanged(said)
            do { return .changed(why, try await reread(id)) } catch { return .refused(Self.unread(why, error)) }
        }
    }

    /// The stack synced with GitHub now, on the page too when it's the one open there.
    private func freshly(_ id: String) async throws -> ReviewStack {
        guard stack?.id == id else { return try await review.sync(id) }
        return try await take(id, changing: true) { try await review.sync(id) }
    }

    /// The stack as the host has it now, without asking GitHub: after saying it changed it has just synced it.
    private func reread(_ id: String) async throws -> ReviewStack {
        guard stack?.id == id else { return try await review.stack(id) }
        return try await take(id) { try await review.stack(id) }
    }

    /// What the host says changed, as a sentence of its own under the dialog's "The stack changed".
    nonisolated static func whatChanged(_ said: String) -> String {
        let lead = "the stack changed since you confirmed: "
        let what = said.hasPrefix(lead) ? String(said.dropFirst(lead.count)) : said
        return what.prefix(1).uppercased() + what.dropFirst() + (what.hasSuffix(".") ? "" : ".")
    }

    private static func unread(_ why: String, _ error: any Error) -> String { "\(why) The new list couldn’t be read: \(APIError.wrap(error).message)" }

    /// One stack in full (its layers' gates), for merging it from the list without opening it:
    /// the stack open on the page stays as it is.
    func fetchStack(_ id: String) async -> ReviewStack? {
        var out: ReviewStack?
        await load("fetch:\(id)") { out = try await review.stack(id) }
        return out
    }

    func retarget() async {
        guard let id = stack?.id, let pr = selectedPR else { return }
        await load("retarget") { try await take(id, changing: true) { try await review.retarget(id, pr: pr) } }
    }

    func ready() async {
        guard let id = stack?.id, let pr = selectedPR else { return }
        await load("ready") { try await take(id, changing: true) { try await review.ready(id, pr: pr) } }
    }

    /// Every draft in the stack out of draft on GitHub; nil when the host refused the whole of it.
    func readyAll() async -> ReadyAllResult? {
        guard let id = stack?.id else { return nil }
        var out: ReadyAllResult?
        await load("ready") {
            asks += 1
            let ticket = asks
            let result = try await review.readyAll(id)
            _ = await settle(id, asked: ticket, changing: true, result.stack)
            out = result
        }
        return out
    }

    /// The stack's open layers still in draft on GitHub.
    var drafts: [Layer] { stack?.layers.filter { $0.state == "open" && $0.draft } ?? [] }

    // MARK: Maintain

    func update(_ patch: StackPatch) async {
        guard let id = stack?.id else { return }
        await load("update") { try await take(id, changing: true) { try await review.update(id, patch) } }
    }

    func setLayer(_ patch: LayerPatch) async {
        guard let id = stack?.id, let pr = selectedPR else { return }
        await load("layer") { try await take(id, changing: true) { try await review.setLayer(id, pr: pr, patch) } }
    }

    func addDecision(_ text: String) async {
        guard let id = stack?.id else { return }
        await load("decision") { try await take(id, changing: true) { try await review.addDecision(id, text: text, fromPr: selectedPR) } }
    }

    func removeDecision(_ decision: Int) async {
        guard let id = stack?.id else { return }
        await load("decision") { try await take(id, changing: true) { try await review.removeDecision(id, decision: decision) } }
    }

    func addLayers(_ prs: [Int]) async {
        guard let id = stack?.id, !prs.isEmpty else { return }
        await load("layers") { try await take(id, changing: true) { try await review.addLayers(id, prs: prs) } }
    }

    func removeLayer(_ pr: Int) async {
        guard let id = stack?.id else { return }
        await load("layers") {
            try await take(id, changing: true) { try await review.removeLayer(id, pr: pr) }
        }
        // Through select, so the removed layer's diff and briefing go with it.
        if selectedPR == pr, let next = stack?.next ?? stack?.layers.first?.pr { await select(next) }
    }

    /// Sessions that could own fixes, the one that made the stack first.
    func owners() async -> [OwnerSuggestion] {
        guard let id = stack?.id else { return [] }
        var out: [OwnerSuggestion] = []
        await load("owners") { out = try await review.owners(id) }
        return out
    }

    func link() async {
        guard let id = stack?.id else { return }
        await load("link") { try await take(id, changing: true) { try await review.link(id) } }
    }

    func create(root: String, pick: ReviewAPI.Pick, title: String?, from: String? = nil) async -> String? {
        var created: String?
        await load("create") {
            let s = try await review.create(root: root, pick: pick, title: title, from: from)
            arrive(s)
            created = s.id
        }
        return created
    }

    /// Opens an existing review linked to `uid`, or creates and links one for its open PR/stack.
    func openOrStartForSession(_ uid: String) async -> (route: ReviewRoute, created: Bool)? {
        var out: (route: ReviewRoute, created: Bool)?
        await load("open-session:\(uid)") {
            let res = try await review.openForSession(uid)
            arrive(res.stack)
            out = (ReviewRoute(stack: res.stack.id, pr: res.pr), res.created)
        }
        return out
    }

    /// Remove a review directly by ID (e.g. from the Review list) without opening it first.
    @discardableResult
    func remove(stackId id: String) async -> Bool {
        var ok = false
        await load("remove:\(id)") {
            try await review.remove(id)
            stacks.removeAll { $0.id == id }
            if stack?.id == id {
                stack = nil
                removed = true
            }
            ok = true
        }
        return ok
    }

    /// Whether it went: a refused delete leaves the review, and says why (`error`).
    @discardableResult
    func remove() async -> Bool {
        guard let id = stack?.id else { return false }
        await load("remove") {
            try await review.remove(id)
            stack = nil
            stacks.removeAll { $0.id == id }
            removed = true
        }
        await loadList()
        return removed
    }

    /// The open stack was just deleted (its page goes back to the list).
    private(set) var removed = false
}
