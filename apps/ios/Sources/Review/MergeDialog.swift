import Foundation
import Observation

/// One pull request a merge was confirmed for, at the head that was shown.
struct MergeLanding: Codable, Equatable, Sendable {
    let pr: Int
    let head: String
}

extension Layer {
    /// The head the review shows (`current`), which is the one the host merges.
    var shownHead: String { current?.headSha ?? headSha }
    var landing: MergeLanding { MergeLanding(pr: pr, head: shownHead) }
}

extension ReviewStack {
    func with(layers: [Layer]) -> ReviewStack {
        ReviewStack(id: id, title: title, repo: repo, repoRoot: repoRoot, trunk: trunk, mergeMethod: mergeMethod, methods: methods, source: source, ghStack: ghStack, origin: origin, link: link, planPath: planPath, state: state, syncedAt: syncedAt, syncError: syncError, syncing: syncing, owner: owner, layers: layers, next: next, decisions: decisions)
    }

    /// What merging `pr` by itself lands, bottom up: GitHub merges a layer of its stack with the open ones under it.
    func landing(with pr: Int) -> [Layer] {
        guard let layer = layers.first(where: { $0.pr == pr && $0.state == "open" }) else { return [] }
        guard let ghStack = layer.ghStack, let top = layer.ghPos else { return [layer] }
        let under = layers.filter { $0.state == "open" && $0.ghStack == ghStack && ($0.ghPos ?? .max) < top }
        return under.sorted { ($0.ghPos ?? 0) < ($1.ghPos ?? 0) } + [layer]
    }
}

extension [MergeLanding] {
    /// Why `now` isn't what was confirmed, in words; nil when it's the same list at the same heads.
    func changed(to now: [MergeLanding]) -> String? {
        guard now != self else { return nil }
        if let added = now.first(where: { n in !contains { $0.pr == n.pr } }) { return "#\(added.pr) would land too now." }
        if let gone = first(where: { l in !now.contains { $0.pr == l.pr } }) { return "#\(gone.pr) wouldn’t land any more." }
        if let moved = now.first(where: { !contains($0) }) { return "#\(moved.pr) has a new commit (\(moved.head.prefix(7)))." }
        return "They’d land in another order now."
    }
}

/// A merge dialog, of a stack or of one layer. It keeps the stack as it was when the dialog opened:
/// what it lists is what it asks the host for, whatever the page behind it has learned since. When
/// the host says the stack has changed, it shows the new list and asks again; it never sends by itself.
@MainActor
@Observable
final class MergeDialog {
    enum What: Equatable, Sendable {
        case stack
        /// `approving`: marks this exact head reviewed as it merges.
        case layer(Int, approving: Bool)
    }

    let what: What
    private(set) var stack: ReviewStack
    var method: String
    /// Only the next layer, where more than one could land.
    var justNext = false
    /// What's different from the list before, once the stack changed under the dialog.
    private(set) var changed: String?
    /// Why nothing merged.
    private(set) var failure: String?
    private(set) var result: StackMergeResult?
    private(set) var merging = false
    /// A list that has just changed can't be confirmed by a tap that was meant for the one before.
    private(set) var settling = false
    private let settle: Duration
    /// The list on screen, for `door`: another one after each change.
    private(set) var list = 0
    /// How long that list needs before a press on Merge is meant for it: a changed one longer than the one you opened.
    var moment: TimeInterval { list == 0 ? AnswerDoor.usual : settle / Duration.seconds(1) }
    /// What Merge asks as it's pressed (`takesPress`).
    @ObservationIgnored let door: AnswerDoor

    init(_ what: What, stack: ReviewStack, settle: Duration = .seconds(1), door: AnswerDoor = AnswerDoor()) {
        self.door = door
        self.what = what
        self.stack = stack
        self.settle = settle
        method = stack.mergeMethod
    }

    /// Everything that could land, and what holds the rest.
    var full: StackMergePlan { StackMergePlan(stack: stack, method: method) }
    var plan: StackMergePlan {
        let full = full
        return justNext ? full.lands.first.map { full.upTo($0.pr) } ?? full : full
    }

    /// The layer this is about, as the dialog shows it; nil for a whole stack.
    var layer: Layer? {
        guard case .layer(let pr, _) = what else { return nil }
        return stack.layers.first { $0.pr == pr }
    }

    /// What the dialog lists as landing, bottom up.
    var lands: [Layer] {
        guard case .layer(let pr, _) = what else { return plan.lands }
        return stack.landing(with: pr)
    }

    var canMerge: Bool { !lands.isEmpty && !merging && !settling && result == nil && !stuck }
    /// Whether the press behind what happens now may merge: it came down after this list had stood for its moment.
    var takesPress: Bool { canMerge && door.takes("\(list)") }
    /// This layer can't be asked for again from here: it needs your review, or isn't open any more.
    private(set) var stuck = false

    /// Ask the host for exactly what's listed. For one layer, what became of it.
    @discardableResult
    func merge(with model: ReviewModel, hostHoldsPlan: Bool) async -> ReviewModel.MergeOutcome? {
        guard takesPress else { return nil }
        let confirmed = lands.map(\.landing)
        merging = true
        changed = nil
        failure = nil
        defer { merging = false }
        switch what {
        case .stack:
            switch await model.mergeStack(stack.id, method: method, plan: confirmed, hostHoldsPlan: hostHoldsPlan) {
            case .done(let done): result = done
            case .changed(let why, let now): askAgain(why, now)
            case .refused(let why): failure = why
            }
            return nil
        case .layer(let pr, let approving):
            let outcome = await model.merge(stack.id, plan: confirmed, approveHead: approving, hostHoldsPlan: hostHoldsPlan)
            switch outcome {
            case .merged: stuck = true
            case .refused(let why):
                failure = why
                stuck = true
            case .changed(let why, let now):
                askAgain(why, now)
                stuck = !now.canAskAgain(pr, approving: approving, seen: confirmed.last?.head)
            }
            return outcome
        }
    }

    private func askAgain(_ why: String, _ now: ReviewStack) {
        stack = now
        if !now.methods.contains(method) { method = now.mergeMethod }
        changed = why
        list += 1
        settling = true
        Task { [settle] in
            try? await Task.sleep(for: settle)
            settling = false
        }
    }
}

private extension ReviewStack {
    /// A changed stack's layer can be confirmed from the same dialog only if you've seen its head:
    /// a new commit on it is reviewed first.
    func canAskAgain(_ pr: Int, approving: Bool, seen: String?) -> Bool {
        guard let layer = layers.first(where: { $0.pr == pr && $0.state == "open" }), layer.shownHead == seen else { return false }
        let now = LayerConfidence(layer: layer)
        return now.readyToMerge || approving && now.onlyNeedsReview
    }
}
