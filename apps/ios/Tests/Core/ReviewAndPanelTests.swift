import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

private func layer(_ pr: Int, approved: Bool = true, samePatch: Bool = true, rebased: Bool = false, checks: Checks = Checks(pass: 3, fail: 0, pending: 0, failing: []), gates: [MergeGate]? = nil, headRef: String? = nil, baseRef: String = "main", blocking: Int = 0, open: Int = 0) -> Layer {
    let rev = RevView(id: 1, baseSha: "b", headSha: "h\(pr)", patchId: "p", files: 1, additions: 1, deletions: 0, summary: nil, verdict: nil)
    let defaultGates = [
        MergeGate(key: "reviewed", ok: approved && samePatch, label: "Reviewed revision is current", detail: approved ? (samePatch ? nil : "Changed since your review") : "Not marked reviewed yet"),
        MergeGate(key: "findings", ok: blocking == 0, label: "No open blocking findings", detail: nil),
        MergeGate(key: "checks", ok: checks.fail == 0 && checks.pending == 0, label: "Checks passed", detail: nil),
        MergeGate(key: "mergeable", ok: true, label: "Mergeable", detail: nil),
        MergeGate(key: "base", ok: baseRef == "main", label: "Targets main", detail: baseRef == "main" ? nil : "Targets \(baseRef)"),
    ]
    return Layer(pr: pr, role: "", position: pr, title: "PR \(pr)", url: "", author: "a", state: "open", draft: false, headRef: headRef ?? "b\(pr)", baseRef: baseRef, headSha: "h\(pr)", mergeable: "MERGEABLE", checks: checks, needs: "", status: approved ? .approved : .unreviewed, approved: approved, samePatch: samePatch, rebased: rebased, current: rev, reviewed: approved ? rev : nil, open: open, followups: 0, blocking: blocking, dispatch: nil, gates: gates ?? defaultGates, ownerUid: nil, ghStack: nil, ghPos: nil)
}

private func stack(_ layers: [Layer]) -> ReviewStack {
    ReviewStack(id: "s1", title: "S", repo: "o/r", repoRoot: "/r", trunk: "main", mergeMethod: "merge", methods: ["merge"], source: "tree", ghStack: nil, origin: nil, link: nil, planPath: nil, state: "open", syncedAt: 0, syncError: nil, syncing: false, owner: nil, layers: layers, next: layers.first?.pr, decisions: [])
}

@Test func noChecksReportedIsNeverReadAsPassed() {
    let none = LayerConfidence(layer: layer(1, checks: Checks(pass: 0, fail: 0, pending: 0, failing: [])))
    #expect(none.checks == .none)
    #expect(none.checksText == "No checks reported")
    #expect(LayerConfidence(layer: layer(1)).checksText == "Checks passed")
    let failing = LayerConfidence(layer: layer(1, checks: Checks(pass: 1, fail: 1, pending: 0, failing: ["lint"])))
    #expect(failing.checksText == "Failing: lint")
    #expect(failing.missing.contains("Passing checks"))
}

@Test func reviewStateFollowsTheExactRevision() {
    #expect(LayerConfidence(layer: layer(1, approved: false)).review == .notReviewed)
    #expect(LayerConfidence(layer: layer(1)).review == .current)
    #expect(LayerConfidence(layer: layer(1, rebased: true)).review == .rebasedSamePatch)
    let changed = LayerConfidence(layer: layer(1, samePatch: false))
    #expect(changed.review == .changedSinceReview)
    #expect(!changed.readyToMerge)
    #expect(changed.missing.first == "A re-review of what changed")
    #expect(LayerConfidence(layer: layer(1)).readyToMerge)
    #expect(!LayerConfidence(layer: layer(1, blocking: 2, open: 3)).readyToMerge)
    // Reviewed and clear, but a layer under it merges first: the host would refuse it.
    let gates = [MergeGate(key: "reviewed", ok: true, label: "Reviewed revision is current", detail: nil), MergeGate(key: "order", ok: false, label: "Next in merge order", detail: "#1 merges first")]
    let later = LayerConfidence(layer: layer(2, gates: gates))
    #expect(!later.readyToMerge && later.blockers.isEmpty)
    #expect(later.missing == ["#1 merges first"])
}

@Test func aStackMergeStopsAtTheFirstLayerYouHaventReviewed() {
    let plan = StackMergePlan(stack: stack([layer(1), layer(2, approved: false), layer(3)]), method: "merge")
    #expect(plan.rows.map(\.state) == [.ready, .review, .waits])
    #expect(plan.lands.map(\.pr) == [1], "never marks a layer reviewed for you")
    #expect(plan.upTo?.pr == 1)
    #expect(plan.stop?.why == "Review #2 first")
}

@Test func aStacksOneButtonGoesToTheLayerThatWantsYou() {
    #expect(stack([layer(1), layer(2, approved: false), layer(3, approved: false)]).toReview?.pr == 2, "the lowest unread, not the next to merge")
    #expect(stack([layer(1), layer(2)]).toReview == nil, "all read: merging is what's left")
}

@Test func mergingOnlyTheNextLayerLeavesTheRestInReview() {
    let full = StackMergePlan(stack: stack([layer(1), layer(2), layer(3, approved: false)]), method: "merge")
    #expect(full.lands.map(\.pr) == [1, 2])
    let next = full.upTo(1)
    #expect(next.lands.map(\.pr) == [1])
    #expect(next.upTo?.pr == 1)
    #expect(next.rows.map(\.state) == [.ready, .stays, .stays])
    #expect(next.rows.last?.why == "Stays in review")
    #expect(next.stop == nil, "what's above where it stops holds nothing")
    #expect(full.upTo(3) == full, "a layer that can't land changes nothing")
}

@Test func aStackMergeHoldsOnFailingGatesAndRestacksSquashedChains() {
    let held = StackMergePlan(stack: stack([layer(1), layer(2, checks: Checks(pass: 0, fail: 1, pending: 0, failing: ["ci"]))]), method: "merge")
    #expect(held.rows.map(\.state) == [.ready, .held])
    // A layer targeting the one below lands once that one does (base gate waived for its head).
    let chain = StackMergePlan(stack: stack([layer(1, headRef: "one"), layer(2, gates: [MergeGate(key: "base", ok: false, label: "Targets main", detail: "Targets one")], baseRef: "one")]), method: "merge")
    #expect(chain.rows.map(\.state) == [.ready, .ready])
    let squash = StackMergePlan(stack: stack([layer(1, headRef: "one"), layer(2, gates: [], baseRef: "one")]), method: "squash")
    #expect(squash.rows.map(\.state) == [.ready, .restack])
}

@Test func diffCommentsReadAsTheWebSendsThem() {
    #expect(DiffModel.comment(file: "src/a.ts", line: DiffLine(kind: .add, text: "  let x = 1", number: 12), text: " why? ") == "Comment on src/a.ts:12:\n> let x = 1\n\nwhy?")
    #expect(DiffModel.comment(file: "b.py", line: DiffLine(kind: .del, text: "old()", number: nil), text: "keep this") == "Comment on b.py (removed line):\n> old()\n\nkeep this")
}

@Test func previewsStayOnTheirOwnOrigin() {
    let origin = URL(string: "https://box.tail.ts.net")!
    let preview = PreviewModel.url(origin: origin, port: 47600)!
    #expect(preview.absoluteString == "https://box.tail.ts.net:47600/")
    #expect(PreviewModel.allows(URL(string: "https://box.tail.ts.net:47600/assets/app.js")!, preview: preview))
    #expect(!PreviewModel.allows(URL(string: "https://box.tail.ts.net/api/state")!, preview: preview), "never the hub itself")
    #expect(!PreviewModel.allows(URL(string: "https://evil.example:47600/")!, preview: preview))
}

@Test func historyFiltersAndFileMentions() {
    let row = HistoryRow(host: "box", isLocal: true, dto: HistoryItemDTO(ref: "r", kind: .ended, harness: "codex", harnessId: nil, title: "Fix login flash", cwd: "/code/web", project: "web", model: "gpt-6", at: 0, pinned: false, worktree: nil, fork: nil))
    #expect(HistoryFilter.matches(row, "login"))
    #expect(HistoryFilter.matches(row, "CODEX"))
    #expect(!HistoryFilter.matches(row, "billing"))
    #expect(HistoryFilter.matches(row, "web  login"), "every word, anywhere, in any order")
    #expect(!HistoryFilter.matches(row, "login billing"))
    #expect(HistoryFilter.matches(row, "  "), "nothing typed lists everything")
    #expect(FilesModel.mention("/code/web/a b.ts", shell: true) == "'/code/web/a b.ts' ")
    #expect(FilesModel.mention("/code/web/a.ts", shell: false) == "@/code/web/a.ts ")
}

@Test func historyGroupsByDayInTheOrderTheRowsCome() {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC")!
    let now = Date(timeIntervalSince1970: 1_763_000_000) // 13 Nov 2025, 02:13 UTC
    func row(_ ref: String, hoursAgo: Double) -> HistoryRow {
        HistoryRow(host: "box", isLocal: true, dto: HistoryItemDTO(ref: ref, kind: .ended, harness: "codex", harnessId: nil, title: ref, cwd: "/w", project: "w", model: nil, at: now.timeIntervalSince1970 - hoursAgo * 3600, pinned: false, worktree: nil, fork: nil))
    }
    let days = HistoryFilter.byDay([row("a", hoursAgo: 1), row("b", hoursAgo: 5), row("c", hoursAgo: 8), row("d", hoursAgo: 100), row("e", hoursAgo: 24 * 400)], now: now, calendar: calendar)
    #expect(days.map(\.day).prefix(2) == ["Today", "Yesterday"])
    #expect(days.map { $0.rows.map(\.dto.ref) } == [["a"], ["b", "c"], ["d"], ["e"]])
    #expect(days[3].day.contains("2024"), "a past year says which")
}

@Test func filePathsGoInRelativeToTheSessionAndDrawByKind() {
    #expect(FilesModel.mention("/code/web/src/a.ts", shell: false, cwd: "/code/web") == "@src/a.ts ")
    #expect(FilesModel.mention("/code/web/a b.ts", shell: true, cwd: "/code/web/") == "'a b.ts' ")
    #expect(FilesModel.mention("/code/api/x.ts", shell: false, cwd: "/code/web") == "@/code/api/x.ts ")
    #expect(FilesModel.relative("/code/web", to: "/code/web") == ".")
    #expect(FilesModel.relative("/code/webby/a", to: "/code/web") == "/code/webby/a")
    #expect(FilesModel.crumbs("/code/web").map(\.path) == ["/", "/code", "/code/web"])
    #expect(FilesModel.crumbs("/").map(\.name) == ["/"])
    let entry = { (name: String) in FsEntry(name: name, type: .file, size: 1, mtime: 0) }
    #expect(FilesModel.Kind(entry("router.ts")) == .code)
    #expect(FilesModel.Kind(entry("README.md")) == .text)
    #expect(FilesModel.Kind(entry("Makefile")) == .text)
    #expect(FilesModel.Kind(entry("shot.PNG")) == .image)
    #expect(FilesModel.Kind(entry("build.tar.gz")) == .archive)
    #expect(FilesModel.Kind(FsEntry(name: "src", type: .dir, size: 0, mtime: 0)) == .folder)
    #expect(FilesModel.Kind(entry("router.ts")).readsAsText)
    #expect(FilesModel.text(Data("hi\n".utf8)) == "hi\n")
    #expect(FilesModel.text(Data([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01])) == nil)
}

@Test func theDiffCursorWalksCommentableLinesAcrossFiles() {
    let a = [DiffLine(kind: .file, text: "a.swift", number: nil), DiffLine(kind: .hunk, text: "@@", number: nil), DiffLine(kind: .ctx, text: "x", number: 1), DiffLine(kind: .add, text: "y", number: 2)]
    let b = [DiffLine(kind: .hunk, text: "@@", number: nil), DiffLine(kind: .del, text: "z", number: 7)]
    var cursor = DiffCursor(files: [a, b])
    #expect(cursor.current == nil, "nothing until the first move")
    cursor.move(1)
    #expect(cursor.current == .init(file: 0, line: 2), "hunks and file headers are skipped")
    cursor.move(1)
    cursor.move(1)
    #expect(cursor.current == .init(file: 1, line: 1), "on into the next file")
    cursor.move(1)
    #expect(cursor.current == .init(file: 1, line: 1), "stops at the end")
    cursor.home()
    #expect(cursor.current == .init(file: 0, line: 2))
    var fresh = DiffCursor(files: [a, b])
    fresh.move(-1)
    #expect(fresh.current == .init(file: 1, line: 1), "↑ first goes to the last line")
    // A poll that changes the diff keeps the cursor where it was when it can.
    cursor.end()
    cursor.update(files: [a + [DiffLine(kind: .add, text: "new", number: 3)], b])
    #expect(cursor.current == .init(file: 1, line: 1))
    #expect(DiffCursor(files: [a], maxLines: 3).positions == [.init(file: 0, line: 2)], "only lines on screen")
}

@Test func aTypedPreviewPortMustBeARealPort() {
    #expect(PreviewModel.port("5173") == 5173)
    #expect(PreviewModel.port(" 6006 ") == 6006)
    #expect(PreviewModel.port("0") == nil)
    #expect(PreviewModel.port("70000") == nil)
    #expect(PreviewModel.port("vite") == nil)
}

private func tree(_ path: String, size: Double?, partial: Bool = false, at: Double, dirty: Int = 0, ahead: Int = 0, live: Bool = false, orphan: Bool = false) throws -> WorktreeInfo {
    var object: [String: Any] = ["path": path, "branch": "ah/\(path)", "repo": "/code/web", "head": "abc", "dirty": dirty, "ahead": ahead,
                                 "sizePartial": partial, "sizeTooLarge": false, "lastActivityAt": at, "live": live ? [["id": "u1", "name": "Fix"]] : [], "sessions": [], "orphan": orphan]
    if let size { object["sizeBytes"] = size }
    return try JSONDecoder().decode(WorktreeInfo.self, from: JSONSerialization.data(withJSONObject: object))
}

@Test func worktreesSortBySizeOrActivityAndCleanUpOnlyCleanOrphansByDefault() throws {
    let a = try tree("a", size: 100, at: 3), b = try tree("b", size: nil, at: 9), c = try tree("c", size: 500, partial: true, at: 1), d = try tree("d", size: 300, at: 5)
    #expect(WorktreesModel.sorted([a, b, c, d], bySize: true).map(\.path) == ["d", "a", "c", "b"], "unmeasured and partial sizes sort last, as on the web")
    #expect(WorktreesModel.sorted([a, b, c, d], bySize: false).map(\.path) == ["b", "d", "a", "c"])

    let trees = [try tree("clean", size: 10, at: 1, orphan: true), try tree("dirty", size: 20, at: 2, dirty: 2, orphan: true), try tree("used", size: 30, at: 3, live: true)]
    let chosen = WorktreesModel.cleanupSelection(trees)
    #expect(chosen == ["clean"], "a dirty orphan is listed but not chosen for you")
    #expect(WorktreesModel.bytes(trees, in: chosen) == 10)
    #expect(WorktreesModel.bytes(trees, in: ["clean", "dirty"]) == 30)
    #expect(trees.filter(WorktreesModel.inUse).map(\.path) == ["used"])
}

// MARK: Snapshots

private func snap(_ id: Int, turn: Int, kind: String = "turn", prompt: String = "", branch: String = "main") -> SnapshotInfo {
    SnapshotInfo(id: id, uid: "u1", turn: turn, commit: "c\(id)", kind: kind, promptExcerpt: prompt, branch: branch, createdAt: 1_700_000_000, filesChanged: 1, insertions: 2, deletions: 0, skipped: [], submodules: false)
}

@Test func snapshotTimelineIsNewestFirstAndMatchesPromptsAsTheHostKeepsThem() {
    let long = String(repeating: "word ", count: 40)
    let list = SnapshotList(snapshots: [
        snap(1, turn: 1, prompt: "Cache the users query"),
        snap(2, turn: 2, prompt: String(long.split(separator: " ").joined(separator: " ").prefix(120))),
        snap(3, turn: 3, kind: "safety", prompt: "Before restoring turn 1"),
        snap(4, turn: 4, prompt: "Cache the users query"),
    ], enabled: true, available: true, partial: false, branch: "main")
    #expect(SnapshotsModel.timeline(list).map(\.turn) == [4, 3, 2, 1])
    // Whitespace collapses, and the same words twice land on the newest.
    #expect(SnapshotsModel.match(prompt: "Cache  the\nusers query", in: list)?.id == 4)
    // The host keeps the first 120 characters.
    #expect(SnapshotsModel.match(prompt: long, in: list)?.id == 2)
    // Safety copies aren't before any message.
    #expect(SnapshotsModel.match(prompt: "Before restoring turn 1", in: list) == nil)
    #expect(SnapshotsModel.match(prompt: "  ", in: list) == nil)
    #expect(SnapshotsModel.excerpt(list.snapshots[1]).hasSuffix("…"))
    #expect(SnapshotsModel.excerpt(list.snapshots[0]) == "Cache the users query")
}

@Test func snapshotConfirmationSaysWhatComesUndone() {
    let list = SnapshotList(snapshots: [snap(1, turn: 1), snap(2, turn: 2), snap(3, turn: 3, kind: "safety"), snap(4, turn: 4)], enabled: true, available: true, partial: false, branch: "feature")
    let first = SnapshotsModel.confirmation(list.snapshots[0], in: list)
    #expect(first.title == "Restore to before turn 1?")
    #expect(first.message.contains("Changes from 2 later turns are undone."))
    #expect(first.message.contains("It was taken on main; you’re on feature now."))
    let latest = SnapshotsModel.confirmation(list.snapshots[3], in: list)
    #expect(!latest.message.contains("later turn"))
    #expect(SnapshotsModel.confirmation(list.snapshots[2], in: list).title == "Restore this safety copy?")
    #expect(SnapshotsModel.title(list.snapshots[2]) == "Safety copy")
    #expect(SnapshotsModel.stats(snap(9, turn: 9)) == "1 file changed")
    #expect(SnapshotsModel.isAgentWorking("The agent is working; stop it first or confirm the interrupt"))
}

// MARK: Briefings

@Test func briefingsWriteThemselvesForOpenLayersWithoutOneAndTheNextIsPrepared() {
    // The fixture's revisions carry no summary.
    let s = stack([layer(1), layer(2), layer(3)])
    #expect(ReviewModel.wantsBriefing(1, in: s))
    #expect(!ReviewModel.wantsBriefing(9, in: s))
    #expect(ReviewModel.nextOpen(after: 1, in: s) == 2)
    #expect(ReviewModel.nextOpen(after: 3, in: s) == nil)
    #expect(ReviewModel.blockedReason("no subscription")?.contains("Settings") == true)
    #expect(ReviewModel.blockedReason("not fetched yet") != nil)
    #expect(ReviewModel.blockedReason("cached") == nil)
}

@Test func aStackSaysWhereItStandsWantsFirst() {
    let summary = StackSummary(id: "s1", title: "Cache", repo: "o/api", trunk: "main", state: "open", source: "chain", ghStack: nil, layers: 3, merged: 1, needsYou: 1, next: 102, syncedAt: 0, spine: [
        .init(pr: 101, role: "H0", status: .merged), .init(pr: 102, role: "F1", status: .rereview), .init(pr: 103, role: "", status: .unreviewed),
    ])
    #expect(summary.statusLine == "1 to re-review · 1 to review · 1 merged · next up F1")
}

@Test func aStackIsReviewedThroughBeforeItsBottomLayerIsUpNextToMerge() {
    // H0 is reviewed and ready to merge (the host's `next`), but #1357 above it is unread.
    let summary = StackSummary(id: "s1", title: "Schema", repo: "o/v", trunk: "latest", state: "open", source: "manual", ghStack: nil, layers: 3, merged: 0, needsYou: 1, next: 1351, syncedAt: 0, spine: [
        .init(pr: 1351, role: "H0", status: .approved), .init(pr: 1357, role: "", status: .unreviewed), .init(pr: 1356, role: "O13", status: .unreviewed),
    ])
    #expect(summary.nextUp?.pr == 1357)
    // A number past #999 reads as it is.
    #expect(summary.statusLine == "2 to review · 1 reviewed · next up #1357")
    let reviewed = StackSummary(id: "s1", title: "Schema", repo: "o/v", trunk: "latest", state: "open", source: "manual", ghStack: nil, layers: 1, merged: 0, needsYou: 1, next: 1351, syncedAt: 0, spine: [.init(pr: 1351, role: "H0", status: .approved)])
    #expect(reviewed.statusLine == "1 reviewed · next up H0")
    // A row says only where to go on, and how a stack stands once there's nowhere left to go.
    #expect(summary.nextLine == "next up #1357")
    let done = StackSummary(id: "s1", title: "Schema", repo: "o/v", trunk: "latest", state: "merged", source: "manual", ghStack: nil, layers: 1, merged: 1, needsYou: 0, next: nil, syncedAt: 0, spine: [.init(pr: 1351, role: "H0", status: .merged)])
    #expect(done.nextLine == "1 merged")
}

@Test func aReCheckVerdictAsksToBeAcceptedOnlyWhileTheFixesStillWait() {
    let verdict = Verdict(items: [.init(id: 1, verdict: "addressed", evidence: "fixed")], unrequested: [], summary: "1 fixed")
    let rev = RevView(id: 2, baseSha: "b", headSha: "h2", patchId: "p2", files: 1, additions: 1, deletions: 0, summary: nil, verdict: verdict)
    func with(_ status: LayerStatus) -> Layer {
        let l = layer(1, approved: false)
        return Layer(pr: l.pr, role: l.role, position: l.position, title: l.title, url: l.url, author: l.author, state: l.state, draft: l.draft, headRef: l.headRef, baseRef: l.baseRef, headSha: l.headSha, mergeable: l.mergeable, checks: l.checks, needs: l.needs, status: status, approved: false, samePatch: status != .rereview, rebased: false, current: rev, reviewed: rev, open: 0, followups: 0, blocking: 0, dispatch: nil, gates: l.gates, ownerUid: nil, ghStack: nil, ghPos: nil)
    }
    #expect(LayerConfidence(layer: with(.rereview)).verdict == verdict, "pushed fixes, checked: accept them or not")
    #expect(LayerConfidence(layer: with(.unreviewed)).verdict == nil, "accepted: the layer is yours to mark reviewed")
}

@MainActor
@Test func theReviewMenuMarksOnlyWhatsUnread() {
    #expect(SceneModel.canMarkReviewed(layer(1, approved: false)))
    #expect(!SceneModel.canMarkReviewed(layer(1)), "it's been read as it is")
}

@Test func theReviewMenuHoldsEachItemOnce() {
    let items = ReviewMenuItem.groups.flatMap { $0 }
    #expect(items.count == ReviewMenuItem.allCases.count && Set(items) == Set(ReviewMenuItem.allCases))
    let keys = items.compactMap(\.chord)
    #expect(Set(keys).count == keys.count)
    for key in keys {
        for command in CommandCatalog.all { #expect(!command.chords.contains(key), "\(command.id) has it") }
    }
}
