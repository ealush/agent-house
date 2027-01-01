import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// Ports of apps/server/test/gui.test.ts and test/feed.test.ts expectations for the client side.

private func entry(_ seq: Int, _ role: FeedEntry.Role, _ parts: [FeedPart]) -> FeedEntry {
    FeedEntry(seq: seq, id: String(seq), role: role, step: "message", at: Double(seq) * 1000, parts: parts)
}

private let call = ToolCall(id: "c1", name: "Bash", args: ["command": .string("pnpm test --filter auth"), "description": .string("Run the auth tests")])
private let result = ToolResult(callId: "c1", text: "ok", isError: false, data: nil, images: nil, truncated: nil)

@Test func snapshotsReplaceAppendsMergeBySeqAndOlderPagesGoInFront() {
    var s = FeedReducer.reduce(.initial, .message(.snapshot(reason: .initial, harness: "claude", entries: [entry(5, .user, [.text("hi")]), entry(6, .assistant, [.toolCall(call)])], floor: 0, head: 6, hasOlder: true)))
    #expect(s.status == .live)
    #expect(s.epoch == 0, "the first snapshot is not a rebuild")
    // An overlapping delivery dedupes; the result folds into its call by id.
    s = FeedReducer.reduce(s, .message(.append(entries: [entry(6, .assistant, [.toolCall(call)]), entry(7, .tool, [.toolResult(result)])], head: 7)))
    #expect(s.entries.map(\.seq) == [5, 6, 7])
    #expect(s.results["c1"] == result)
    s = FeedReducer.reduce(s, .older(FeedPage(entries: [entry(2, .user, [.text("older")])], hasOlder: false)))
    #expect(s.entries.map(\.seq) == [2, 5, 6, 7])
    #expect(!s.hasOlder)
    // A rotated transcript rebuilds the projection.
    let rotated = FeedReducer.reduce(s, .message(.snapshot(reason: .rotated, harness: "claude", entries: [entry(1, .user, [.text("new")])], floor: 0, head: 1, hasOlder: false)))
    #expect(rotated.entries.map(\.seq) == [1])
    #expect(rotated.epoch == 1)
    #expect(rotated.results.isEmpty)
}

@Test func cachedPagesNeverOverwriteTheLiveStreamAndDisconnectsAreVisible() {
    let cached = FeedReducer.reduce(.initial, .cached(harness: "codex", entries: [entry(1, .user, [.text("cached")])], hasOlder: true))
    #expect(cached.entries.count == 1)
    #expect(cached.status == .connecting, "a cache is not live data")
    let live = FeedReducer.reduce(cached, .message(.snapshot(reason: .initial, harness: "codex", entries: [entry(1, .user, [.text("cached")]), entry(9, .user, [.text("live")])], floor: 0, head: 9, hasOlder: false)))
    #expect(FeedReducer.reduce(live, .cached(harness: "codex", entries: [entry(1, .user, [.text("stale")])], hasOlder: true)) == live)
    // The host's copy carrying on from what this device kept, and a reconnect's: each a
    // snapshot to settle the view on again, neither a rebuild.
    #expect(live.snapshots == 1 && live.epoch == 0)
    // One that doesn't reach back to what was kept replaces it: a rebuild, in a new view.
    let apart = FeedReducer.reduce(cached, .message(.snapshot(reason: .initial, harness: "codex", entries: [entry(9, .user, [.text("live")])], floor: 0, head: 9, hasOlder: true)))
    #expect(apart.entries.map(\.seq) == [9] && apart.epoch == 1)
    let again = FeedReducer.reduce(live, .message(.snapshot(reason: .initial, harness: "codex", entries: [entry(9, .user, [.text("live")]), entry(10, .assistant, [.text("more")])], floor: 0, head: 10, hasOlder: false)))
    #expect(again.snapshots == 2 && again.epoch == 0)
    #expect(FeedReducer.reduce(live, .disconnected).status == .connecting)
    let gone = FeedReducer.reduce(live, .message(.unavailable(reason: "no-adapter")))
    #expect(gone.status == .unavailable && gone.entries.isEmpty && gone.reason == "no-adapter")
}

@Test func aTailReadAheadOfTheSnapshotShowsWhatCameSinceButNeverOverTheStream() {
    let kept = FeedReducer.reduce(.initial, .cached(harness: "claude", entries: [entry(1, .user, [.text("kept")]), entry(2, .assistant, [.text("old")])], hasOlder: false))
    // Carrying on from what this device kept: joined to it.
    let joined = FeedReducer.reduce(kept, .tail(FeedPage(entries: [entry(2, .assistant, [.text("old")]), entry(3, .assistant, [.text("new")])], hasOlder: true)))
    #expect(joined.entries.map(\.seq) == [1, 2, 3])
    #expect(!joined.hasOlder && joined.status == .connecting && joined.snapshots == 1)
    // Too much since to join up: the tail alone, with more above it.
    let apart = FeedReducer.reduce(kept, .tail(FeedPage(entries: [entry(40, .assistant, [.text("much later")])], hasOlder: false)))
    #expect(apart.entries.map(\.seq) == [40])
    #expect(apart.hasOlder && apart.epoch == 1)
    #expect(joined.epoch == 0)
    // Nothing newer than what's shown, or the stream already answered: no change.
    #expect(FeedReducer.reduce(kept, .tail(FeedPage(entries: [entry(2, .assistant, [.text("old")])], hasOlder: true))) == kept)
    let live = FeedReducer.reduce(kept, .message(.snapshot(reason: .initial, harness: "claude", entries: [entry(9, .user, [.text("live")])], floor: 0, head: 9, hasOlder: false)))
    #expect(FeedReducer.reduce(live, .tail(FeedPage(entries: [entry(12, .assistant, [.text("tail")])], hasOlder: true))) == live)
    // Into an empty view as well.
    let alone = FeedReducer.reduce(.initial, .tail(FeedPage(entries: [entry(5, .user, [.text("hi")])], hasOlder: true)))
    #expect(alone.entries.map(\.seq) == [5] && alone.hasOlder, "more above it, to scroll back to")
    // The stream carrying on from it keeps that.
    #expect(FeedReducer.reduce(alone, .message(.snapshot(reason: .resume, harness: "claude", entries: [], floor: 0, head: 5, hasOlder: false))).hasOlder)
}

@Test func aResumeCarriesOnFromWhatThisDeviceHolds() {
    let kept = FeedReducer.reduce(.initial, .cached(harness: "claude", entries: [entry(1, .user, [.text("kept")]), entry(2, .assistant, [.text("old")])], hasOlder: true))
    // What came after it goes on the end: nothing shown is replaced or rebuilt.
    let resumed = FeedReducer.reduce(kept, .message(.snapshot(reason: .resume, harness: "claude", entries: [entry(3, .assistant, [.text("since")])], floor: 0, head: 3, hasOlder: true)))
    #expect(resumed.entries.map(\.seq) == [1, 2, 3])
    #expect(resumed.status == .live && resumed.epoch == kept.epoch && resumed.hasOlder)
    #expect(resumed.snapshots == kept.snapshots + 1)
    // Nothing since: live, and the same transcript where it was.
    let quiet = FeedReducer.reduce(kept, .message(.snapshot(reason: .resume, harness: "claude", entries: [], floor: 0, head: 2, hasOlder: true)))
    #expect(quiet.entries == kept.entries && quiet.status == .live && quiet.snapshots == kept.snapshots)
    // A reconnect carries on the same way, from what the last connection showed.
    let dropped = FeedReducer.reduce(resumed, .disconnected)
    let back = FeedReducer.reduce(dropped, .message(.snapshot(reason: .resume, harness: "claude", entries: [entry(4, .user, [.text("more")])], floor: 0, head: 4, hasOlder: true)))
    #expect(back.entries.map(\.seq) == [1, 2, 3, 4] && back.epoch == resumed.epoch)
    // The reason reads off the wire; one this build doesn't know is a plain snapshot.
    let wire = ServerSentEvent(name: "snapshot", data: #"{"type":"snapshot","reason":"resume","harness":"claude","entries":[],"floor":0,"head":2,"hasOlder":true}"#)
    if case .snapshot(let reason, _, _, _, _, _) = try? FeedMessage.decode(wire) { #expect(reason == .resume) } else { Issue.record("expected a snapshot") }
}

@Test func projectionGroupsTurnsAndConsecutiveToolCalls() {
    let second = ToolCall(id: "c2", name: "Read", args: ["file_path": .string("/repo/web/app.tsx")])
    let blocks = FeedProjection.project([
        entry(1, .user, [.text("fix it")]),
        entry(2, .assistant, [.reasoning("thinking"), .toolCall(call)]),
        entry(3, .assistant, [.toolCall(second)]),
        entry(4, .tool, [.toolResult(result)]),
        entry(5, .assistant, [.text("Done.")]),
        entry(6, .system, [.notice(kind: .compacted, text: "Conversation compacted")]),
        entry(7, .assistant, [.text("After.")]),
    ])
    #expect(blocks.count == 4)
    guard case .agent(_, _, _, let items) = blocks[1] else { Issue.record("expected an agent turn"); return }
    #expect(items.count == 3, "reasoning, one tool group of two, then prose")
    if case .tools(_, let calls) = items[1] { #expect(calls.map(\.id) == ["c1", "c2"]) } else { Issue.record("expected a tool group") }
    #expect(blocks[1].text == "Done.", "a block copies as its prose only")
    if case .notice(_, _, _, let kind, _) = blocks[2] { #expect(kind == .compacted) } else { Issue.record("expected a notice") }
    #expect(FeedProjection.lastAssistantText([entry(1, .assistant, [.text("a")]), entry(2, .assistant, [.toolCall(call)])]) == "a", "a trailing tool-only turn is skipped")
}

@Test func activityKindPrefersStructuredToolKindAndFallsBackToGeneric() {
    // Structured ToolKind always takes precedence over free-text detail.
    #expect(ActivityKind.resolve(toolKind: .shell, detail: "Reading file.swift") == .command)
    #expect(ActivityKind.resolve(toolKind: .edit, detail: "Running tests") == .files)
    #expect(ActivityKind.resolve(toolKind: .read, detail: nil) == .files)
    #expect(ActivityKind.resolve(toolKind: .generic, detail: "Running bash") == .generic)
    #expect(ActivityKind.resolve(toolKind: .agent, detail: nil) == .generic)

    // When unopened (no structured toolKind), falls back to detail keywords or generic.
    #expect(ActivityKind.resolve(toolKind: nil, detail: "$ pnpm test") == .command)
    #expect(ActivityKind.resolve(toolKind: nil, detail: "Editing ComposerView.swift") == .files)
    #expect(ActivityKind.resolve(toolKind: nil, detail: "Analyzing architecture") == .generic)
    #expect(ActivityKind.resolve(toolKind: nil, detail: nil) == .generic)
}

@Test func handoffHelpersMatchTheWebClient() async throws {
    #expect(FeedProjection.handoffText(summary: " s ", latest: " l ") == "Session summary:\ns\n\nLatest reply:\nl")
    #expect(FeedProjection.handoffText(summary: "", latest: "l") == "l")
    let prompt = FeedProjection.continuePrompt(from: "Claude", cwd: "/w/app", branch: "fix", transcript: "", latest: " last ")
    #expect(prompt.hasPrefix("You are picking up a conversation that was running in Claude, in this same directory (/w/app, branch fix)."))
    #expect(prompt.hasSuffix("<previous-conversation>\nlast\n</previous-conversation>"))
    #expect(FeedProjection.continuePrompt(from: "Codex", cwd: "/w", branch: nil, transcript: "", latest: "").contains("(The earlier conversation had no readable messages.)"))
    let long = String(repeating: "a", count: 500) + "\n\n" + String(repeating: "b", count: 100)
    #expect(FeedProjection.clipTail(long, max: 150) == String(repeating: "b", count: 100))
    actor Pages {
        var pages = [FeedPage(entries: [entry(10, .assistant, [.toolCall(call)])], hasOlder: true), FeedPage(entries: [entry(4, .user, [.text("q")]), entry(5, .assistant, [.text("the reply")])], hasOlder: true)]
        func next() -> FeedPage { pages.removeFirst() }
    }
    let pages = Pages()
    let text = try await FeedProjection.readLastAssistant { _, _ in await pages.next() }
    #expect(text == "the reply")
}

@Test func toolViewsNameWhatTheAgentDidAndWhetherItFinished() {
    let shell = ToolPresentation(call: call, result: nil)
    #expect(shell.label == "Running a command")
    #expect(ToolPresentation(call: call, result: nil, awaiting: true).label == "Run a command")
    #expect(shell.summary == "Run the auth tests", "what it is for, when the agent said")
    #expect(shell.status == .running)
    #expect(ToolPresentation(call: call, result: nil, awaiting: true).status == .awaiting)
    #expect(ToolPresentation(call: call, result: nil, turnLive: false).status == .stopped, "no result and the turn is over")
    let done = ToolPresentation(call: call, result: result)
    #expect(done.label == "Ran a command")
    #expect(done.status == .done)
    #expect(done.state == nil, "a quick one says nothing more")
    // Codex: the command out of its script, still going until the result that ends it, then its time.
    let script = ToolCall(id: "c1", name: "exec", args: ["input": .string("text(await tools.exec_command({cmd:\"ls\"}))"), "command": .string("ls"), "description": .string("Read the folder?")])
    var partial = ToolResult(callId: "c1", text: "", isError: false, data: nil, images: nil, truncated: nil)
    partial.running = true
    #expect(ToolPresentation(call: script, result: partial).status == .running)
    #expect(ToolPresentation(call: script, result: partial).summary == "Read the folder?")
    var over = partial
    over.running = nil
    over.ms = 6000
    #expect(ToolPresentation(call: script, result: over).state == "Done in 6s")
    #expect(ToolPresentation(call: ToolCall(id: "s", name: "exec", args: ["input": .string("await eval(load('x'))()")]), result: nil).label == "Running a script")
    #expect(ToolPresentation(call: ToolCall(id: "s", name: "exec", args: ["command": .string("a\nb"), "commands": .number(2)]), result: nil).label == "Running 2 commands")
    #expect(ToolPresentation.took(125_000) == "2m 5s")
    // An older page holds what it had so far; the end is already here.
    var ended = FeedState()
    ended.results = ["c1": over]
    #expect(FeedReducer.reduce(ended, .older(FeedPage(entries: [entry(1, .tool, [.toolResult(partial)])], hasOlder: false))).results["c1"] == over)
    let failed = ToolResult(callId: "c1", text: "boom", isError: true, data: nil, images: nil, truncated: true)
    #expect(ToolPresentation(call: call, result: failed).status == .error)
    #expect(ToolPresentation(call: call, result: failed).truncated)

    let edit = ToolCall(id: "e", name: "Edit", args: ["file_path": .string("/a/b/calc.py"), "old_string": .string("x = 1\ny = 2"), "new_string": .string("x = 1\ny = 3")])
    let editView = ToolPresentation(call: edit, result: nil)
    #expect(editView.summary == "calc.py")
    guard case .fileDiff(_, let lines, _) = editView.body else { Issue.record("expected a diff"); return }
    #expect(lines.map(\.kind) == [.ctx, .del, .add], "an unchanged line stays context")

    let plan = ToolCall(id: "t", name: "TodoWrite", args: ["todos": .array([
        .object(["content": .string("a"), "status": .string("completed")]),
        .object(["content": .string("b"), "activeForm": .string("Doing b"), "status": .string("in_progress")]),
        .object(["content": .string("c"), "status": .string("pending")]),
    ])])
    let planView = ToolPresentation(call: plan, result: nil)
    #expect(planView.summary == "1/3 done")
    #expect(planView.body == .checklist([.init(text: "a", state: .done), .init(text: "Doing b", state: .active), .init(text: "c", state: .todo)]))
    #expect(ToolPresentation.displayName("mcp__github__create_issue") == "create issue (github)")
    #expect(ToolPresentation(call: ToolCall(id: "x", name: "mcp__s__t", args: ["query": .string("q")]), result: nil).label == "t (s)")

    let patch = ToolCall(id: "p", name: "apply_patch", args: ["input": .string("*** Begin Patch\n*** Update File: src/a.ts\n@@\n-old\n+new\n*** End Patch")])
    #expect(ToolPresentation(call: patch, result: nil).summary == "a.ts")
}

@Test func geminisAgyToolsGetTheViewsTheirKindHas() {
    // As the server sends them: agy's own arguments, with the common names beside them.
    let command = ToolCall(id: "c", name: "run_command", args: ["CommandLine": .string("python3 -c 'print(5)'"), "command": .string("python3 -c 'print(5)'"), "toolSummary": .string("Print"), "description": .string("Print")])
    let ran = ToolPresentation(call: command, result: ToolResult(callId: "c", text: "Command exited with code 0.\n\nCommand output:\n5", isError: false, data: ["exitCode": .number(0)], images: nil, truncated: nil))
    #expect(ran.kind == .shell && ran.label == "Ran a command" && ran.summary == "Print")
    let edit = ToolCall(id: "e", name: "edit_file", args: ["Path": .string("/home/me/proj/calc.py"), "file_path": .string("/home/me/proj/calc.py"), "Target": .string("a - b"), "old_string": .string("a - b"), "Replacement": .string("a + b"), "new_string": .string("a + b")])
    #expect(ToolPresentation(call: edit, result: nil).kind == .edit)
    #expect(ToolPresentation(call: edit, result: nil).summary == "calc.py")
    #expect(ToolKind(name: "view_file") == .read)
    #expect(ToolKind(name: "replace_file_content") == .edit)
    #expect(ToolKind(name: "find_by_name") == .search)
    #expect(ToolKind(name: "search_web") == .webSearch)
    #expect(ToolKind(name: "read_url_content") == .web)
}

@Test func aRefusedStepNeverRanAndNeverFailed() throws {
    let sent = { (refused: String) in
        try JSONDecoder().decode(ToolResult.self, from: Data(#"{"callId":"c1","text":"no","isError":true,"ms":68000\#(refused)}"#.utf8))
    }
    let no = try sent(#","refused":true"#), failed = try sent("")
    let view = ToolPresentation(call: call, result: no)
    #expect(view.label == "Run a command" && view.status == .refused && view.state == "Refused", "and no time: it took none")
    let tests = ToolCall(id: "c1", name: "Bash", args: ["command": .string("pnpm test")])
    #expect(ToolPresentation(call: tests, result: no).label == "Run a command", "not that the tests ran")
    #expect(ToolPresentation(call: tests, result: failed).label == "Ran tests")
    // A host that doesn't say so: as before.
    let old = ToolPresentation(call: call, result: failed)
    #expect(old.label == "Ran a command" && old.status == .error && old.state == "Failed after 1m 8s")
    // Folded, it's counted by itself, and among finished steps it keeps its own row.
    let calls = ["c1", "c2", "c3"].map { ToolCall(id: $0, name: "Bash", args: ["command": .string("ls")]) }
    let group = ToolGroupSummary(calls: calls, results: ["c1": no, "c2": failed, "c3": result], awaitingCall: nil, turnLive: false)
    #expect(group.failed == 1 && group.refused == 1)
    #expect(group.foldedLabel == "3 steps · 1 failed · 1 refused")
    #expect(ToolGroupSummary.steps(calls, results: ["c1": no, "c2": result, "c3": result], awaitingCall: nil) == [.one(calls[0]), .finished([calls[1], calls[2]])])
}

@Test func toolGroupsFoldButNeverHideAQuestion() {
    let question = ToolCall(id: "q", name: "AskUserQuestion", args: ["questions": .array([.object(["question": .string("Which?")])])])
    let group = ToolGroupSummary(calls: [call, question], results: ["c1": result], awaitingCall: nil, turnLive: true)
    #expect(group.asking)
    #expect(group.running)
    #expect(group.foldedLabel == "2 steps")
}

@Test func finishedStepsAreOneLineAndTheRestStayOut() {
    func made(_ id: String, _ name: String, _ path: String = "") -> ToolCall { ToolCall(id: id, name: name, args: path.isEmpty ? [:] : ["file_path": .string(path)]) }
    func over(_ id: String, failed: Bool = false) -> ToolResult { ToolResult(callId: id, text: "", isError: failed, data: nil, images: nil, truncated: nil) }
    let calls = [made("1", "Read", "/a.ts"), made("2", "Read", "/b.ts"), made("3", "Read", "/a.ts"), made("4", "Bash"), made("5", "Bash"), made("6", "Agent"), made("7", "Read", "/c.ts"), made("8", "Bash")]
    var results = Dictionary(uniqueKeysWithValues: ["1", "2", "3", "4", "6", "7"].map { ($0, over($0)) })
    results["5"] = over("5", failed: true)
    // The failure, the delegated task, a lone step and the one still running are rows of their own.
    #expect(ToolGroupSummary.steps(calls, results: results, awaitingCall: nil) == [.finished(Array(calls[0...3])), .one(calls[4]), .one(calls[5]), .one(calls[6]), .one(calls[7])])
    #expect(ToolGroupSummary.said(Array(calls[0...3])) == "Read 2 files, ran a command")
    // What a prompt waits on never folds.
    #expect(ToolGroupSummary.steps(Array(calls[0...1]), results: results, awaitingCall: "2") == [.one(calls[0]), .one(calls[1])])
}

@Test func aTableStacksWhenItsColumnsCannotBeRead() {
    // Severity, file, and a sentence: a table on an iPad, stacked on a phone.
    let findings = TableFit.width(columns: [[8, 4, 3], [4, 12, 14], [7, 47, 27]], spacing: 20)
    #expect(findings > 340 && findings < 600)
    // Two short columns stay a table anywhere.
    #expect(TableFit.width(columns: [[5, 8], [5, 6]], spacing: 20) < 200)
}

@Test func aTablesWideCharactersCountAsWideAsTheyAre() {
    for (text, length) in [("Latency", 7), ("備考", 4), ("90日", 4), ("한국어", 6), ("ﾃｽﾄ", 3), ("ＡＢ", 4), ("✅ ok", 5), ("❤️", 2), ("👩‍💻", 2), ("مرحبا", 5), ("naïve", 5), ("", 0)] {
        #expect(TableFit.length(text) == length, "\(text)")
    }
    // The same number of characters, twice the room: on a phone's 340 pt one stays a table, the other stacks.
    let japanese = Array(repeating: [TableFit.length("変更後の保存期間")], count: 4), latin = Array(repeating: [TableFit.length("Retained")], count: 4)
    #expect(TableFit.width(columns: latin, spacing: 14) < 300)
    #expect(TableFit.width(columns: japanese, spacing: 14) > 500)
}

@Test func anAnsweredQuestionStaysOpenWithYourAnswersInTheOrderAsked() {
    let questions: JSONValue = .array([
        .object(["question": .string("Who may write?"), "options": .array([.object(["label": .string("Warn")]), .object(["label": .string("Block")])])]),
        .object(["question": .string("Any cleanup?"), "options": .array([.object(["label": .string("Only ah's")]), .object(["label": .string("All")])])]),
    ])
    let ask = ToolCall(id: "q", name: "AskUserQuestion", args: ["questions": questions])
    let answered = ToolPresentation(call: ask, result: ToolResult(callId: "q", text: "Your questions have been answered.", isError: false, data: ["answers": .object(["Who may write?": .string("Warn"), "Any cleanup?": .string("Only ah's")])], images: nil, truncated: nil))
    #expect(answered.status == .done)
    #expect(answered.summary == "Who may write? → Warn · Only ah's", "in the order it asked, not by question text")
    #expect(ToolKind.question.opensByDefault && !ToolKind.question.foldsWhenDone, "your answers are what you said: open, not one line")
    guard case .questions(let shown, let waiting) = answered.body else { Issue.record("not questions"); return }
    #expect(!waiting)
    #expect(shown.map(\.answer) == ["Warn", "Only ah's"])
    // Its line has no room to draw code as code: the words, without the ticks.
    let coded = ToolCall(id: "c", name: "AskUserQuestion", args: ["questions": .array([.object(["question": .string("Keep `SessionStore`?\nIt holds two maps.")])])])
    let picked = ToolResult(callId: "c", text: "", isError: false, data: ["answers": .object(["Keep `SessionStore`?\nIt holds two maps.": .string("Yes, in\n```sh\nsrc/cache\n```")])], images: nil, truncated: nil)
    #expect(ToolPresentation(call: coded, result: picked).summary == "Keep SessionStore? → Yes, in src/cache")
}

@Test func anOptionWithACommaInItsLabelIsShownPicked() {
    // The owner's question (2026-12-13): "Answer: Yes, all of it (Recommended)", every circle empty.
    let one = AnsweredQuestion(question: "Go ahead?", choices: ["Yes, all of it (Recommended)", "Yes, plus CI secrets", "Only the layout PR"], descriptions: [nil, nil, nil], answer: "Yes, all of it (Recommended)")
    #expect(one.pickedLabels == ["Yes, all of it (Recommended)"])
    #expect(one.picked("Yes, all of it (Recommended)") && !one.picked("Yes, plus CI secrets"))
    // Several picks, joined by ", " like the labels' own commas, with words typed among them.
    let several = AnsweredQuestion(question: "Which?", choices: ["Red", "Red, Green", "Blue"], descriptions: [nil, nil, nil], answer: "Red, Green, Docs, today, Blue")
    #expect(several.pickedLabels == ["Red, Green", "Blue"])
    let none = AnsweredQuestion(question: "Which?", choices: ["Red", "Blue"], descriptions: [nil, nil], answer: nil)
    #expect(none.pickedLabels.isEmpty)
}

@Test func aPlanUpForApprovalReadsAsThePlan() {
    let plan = ToolCall(id: "p", name: "ExitPlanMode", args: ["plan": .string("## Move sessions to Postgres\n\n1. Add a table\n2. Use it")])
    let waiting = ToolPresentation(call: plan, result: nil, awaiting: true)
    #expect(waiting.kind == .plan && waiting.label == "Propose a plan" && waiting.status == .awaiting)
    #expect(waiting.summary == "Move sessions to Postgres", "named by its heading")
    #expect(waiting.body == .plan("## Move sessions to Postgres\n\n1. Add a table\n2. Use it"))
    #expect(ToolKind.plan.opensByDefault && ToolKind.plan.foldsWhenDone, "open while it asks, one line once decided")
    let approved = ToolPresentation(call: plan, result: ToolResult(callId: "p", text: "User has approved your plan.", isError: false, data: nil, images: nil, truncated: nil))
    #expect(approved.label == "Proposed a plan" && approved.status == .done)
}

@Test func diffsInEveryShapeAgentsProduce() {
    let git = DiffParser.patchLines("diff --git a/x b/x\nindex 1..2\n--- a/x\n+++ b/x\n@@ -10,2 +10,3 @@ func\n ctx\n-gone\n+new\n+more")
    #expect(git.map(\.kind) == [.file, .hunk, .ctx, .del, .add, .add])
    #expect(git[1].text == "… func")
    #expect(git[2].number == 10 && git[3].number == 11 && git[4].number == 11 && git[5].number == 12)
    let structured = DiffParser.structuredLines(.array([.object(["oldStart": .number(3), "newStart": .number(3), "lines": .array([.string(" a"), .string("-b"), .string("+c")])])]))
    #expect(structured?.map(\.number) == [nil, 3, 4, 4])
    let files = FileDiff.files(in: "diff --git a/one.txt b/one.txt\n--- a/one.txt\n+++ b/one.txt\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/two.txt b/two.txt\n@@ -0,0 +1 @@\n+c")
    #expect(files.map(\.path) == ["one.txt", "two.txt"])
    #expect(files[0].additions == 1 && files[0].deletions == 1)
}

@Test func aChangedLineThatLooksLikeAHeaderIsALine() {
    // "-- all users", an SQL comment, removed: it was taken for a header, and neither shown nor counted.
    let files = FileDiff.files(in: "diff --git a/q.sql b/q.sql\nindex 1..2 100644\n--- a/q.sql\n+++ b/q.sql\n@@ -1,2 +1,2 @@\n--- all users\n+++ all teams\n select 1;\ndiff --git a/b.txt b/b.txt\nnew file mode 100644\n--- /dev/null\n+++ b/b.txt\n@@ -0,0 +1 @@\n+hello")
    #expect(files.map(\.path) == ["q.sql", "b.txt"])
    #expect(files[0].lines.map(\.text) == ["…", "-- all users", "++ all teams", "select 1;"])
    #expect(files[0].lines.map(\.number) == [nil, 1, 1, 2])
    #expect(files.map(\.additions) == [1, 1] && files.map(\.deletions) == [1, 0])
    // A patch of two files with no "diff --git": past the hunk's lines, the next header is one.
    let plain = DiffParser.patchLines("--- a/x\n+++ b/x\n@@ -1 +1 @@\n--- old\n+++ new\n--- a/y\n+++ b/y\n@@ -1 +0,0 @@\n-z")
    #expect(plain.map(\.kind) == [.file, .hunk, .del, .add, .file, .hunk, .del] && plain[4].text == "y")
    // An empty line whose space was trimmed is one of the hunk's lines: the next file's header is still one.
    let trimmed = DiffParser.patchLines("--- a/x\n+++ b/x\n@@ -1,3 +1,3 @@\n one\n\n-three\n+3\n--- a/y\n+++ b/y\n@@ -1 +1 @@\n-z\n+Z\n")
    #expect(trimmed.map(\.kind) == [.file, .hunk, .ctx, .ctx, .del, .add, .file, .hunk, .del, .add] && trimmed[6].text == "y")
    #expect(trimmed[2...5].map(\.number) == [1, 2, 3, 3] && trimmed[3].text.isEmpty)
    // Cut short, its end isn't a line.
    #expect(DiffParser.patchLines("@@ -1,3 +1,3 @@\n one\n").map(\.kind) == [.hunk, .ctx])
    // Codex's gives no numbers.
    let codex = DiffParser.patchLines("*** Begin Patch\n*** Update File: q.sql\n@@\n--- all users\n+-- all teams\n*** Update File: r.sql\n@@\n-a\n*** End Patch")
    #expect(codex.map(\.kind) == [.file, .hunk, .del, .add, .file, .hunk, .del] && codex[2].text == "-- all users")
    // Its new file has no hunk at all, and the numbers it does give can be wrong.
    let added = DiffParser.patchLines("*** Begin Patch\n*** Add File: r.sql\n+++ r\n+-- s\n*** Update File: t.sql\n@@ select\n-a\n*** End Patch")
    #expect(added.map(\.kind) == [.file, .add, .add, .file, .hunk, .del] && added.prefix(3).map(\.text) == ["r.sql", "++ r", "-- s"])
    let wrong = DiffParser.patchLines("*** Update File: q.sql\n@@ -4,1 +4,1 @@\n-a\n--- b\n+c")
    #expect(wrong.map(\.kind) == [.file, .hunk, .del, .del, .add] && wrong.map(\.number) == [nil, nil, 4, 5, 4])
    // A trimmed line inside its hunk is one; those before the next file aren't.
    let gaps = DiffParser.patchLines("*** Update File: a\n@@\n one\n\n-two\n\n*** Update File: b\n@@\n-c\n")
    #expect(gaps.map(\.kind) == [.file, .hunk, .ctx, .ctx, .del, .file, .hunk, .del])
    #expect(FileDiff.files(in: #"diff --git "a/say \"hi\".md" "b/say \"hi\".md""# + "\n@@ -1 +1 @@\n+a").map(\.path) == [#"say "hi".md"#])
}

@Test func aCutDiffCountsTheWholeChange() {
    let files = FileDiff.files(in: "diff --git a/x b/x\n@@ -1 +1,2 @@\n-a\n+b\n+c")
    func totals(_ stat: String, cut: Bool) -> [Int] {
        let t = DiffModel.totals(Changes(root: "/orbit", branch: "main", files: [], stat: stat, patch: "", truncated: cut), files)
        return [t.add, t.del]
    }
    #expect(totals(" x | 3 +-\n 1284 files changed, 2568 insertions(+), 1 deletion(-)", cut: true) == [2568, 1])
    #expect(totals(" 1 file changed, 1 insertion(+)", cut: true) == [1, 0])
    // Whole, or with no summary to go by, the lines there are.
    #expect(totals(" 9 files changed, 9 insertions(+)", cut: false) == [2, 1])
    #expect(totals("", cut: true) == [2, 1])
}

@Test func aSettledChoiceKnowsTheAnswerGiven() throws {
    func widget(_ json: String) throws -> WidgetModel { WidgetModel(try JSONDecoder().decode(Widget.self, from: Data(json.utf8))) }
    let next = try widget(#"{"type":"choices","prompt":"Next?","options":[{"label":"Keep going","reply":"Carry on with the tests"},{"label":"Stop here","reply":"Stop here"}]}"#)
    #expect(next.chosen(by: "Carry on with the tests\n") == 0)
    #expect(next.chosen(by: "Stop here") == 1)
    #expect(next.chosen(by: "Keep going") == 0, "typed by hand, its label counts")
    #expect(next.chosen(by: "Add an audit log first") == nil && next.chosen(by: nil) == nil && next.chosen(by: "") == nil)
    let verdict = try widget(#"{"type":"card","title":"Ready after one fix","body":"","actions":[{"label":"Fix it","reply":"Fix it"}]}"#)
    #expect(verdict.chosen(by: "Fix it") == 0)
    #expect(try widget(#"{"type":"stats","items":[]}"#).chosen(by: "Fix it") == nil)
}

@Test func widgetsDecodeEveryDocumentedTypeAndKeepUnknownOnesAsData() throws {
    func widget(_ json: String) throws -> WidgetModel { WidgetModel(try JSONDecoder().decode(Widget.self, from: Data(json.utf8))) }
    #expect(try widget(#"{"type":"card","title":"T","body":"**b**","tone":"weird","actions":[{"label":"Go","reply":"go now"},{}]}"#)
        == .card(title: "T", body: "**b**", tone: .info, actions: [.init(label: "Go", reply: "go now", description: nil), .init(label: "Option 2", reply: "Option 2", description: nil)]))
    #expect(try widget(#"{"type":"choices","prompt":"Next?","options":[{"label":"Again","reply":"again"},"Stop"]}"#)
        == .choices(prompt: "Next?", options: [.init(label: "Again", reply: "again", description: nil), .init(label: "Stop", reply: "Stop", description: nil)]))
    #expect(try widget(#"{"type":"table","columns":["a","b"],"rows":[[1,"x"],{"a":2,"b":"y"}]}"#) == .table(title: "", columns: ["a", "b"], rows: [["1", "x"], ["2", "y"]]))
    #expect(try widget(#"{"type":"checklist","items":[{"text":"a","done":true},{"text":"b","done":"in_progress"},"c"]}"#)
        == .checklist(title: "", items: [.init(text: "a", state: .done), .init(text: "b", state: .active), .init(text: "c", state: .todo)]))
    #expect(try widget(#"{"type":"bar-chart","unit":"ms","data":[{"label":"a","value":5},{"label":"bad","value":"x"},{"label":"b","value":10}]}"#)
        == .barChart(title: "", unit: "ms", data: [.init(label: "a", value: 5), .init(label: "b", value: 10)]))
    #expect(WidgetModel.barFractions([.init(label: "a", value: 5), .init(label: "b", value: 10)]) == [0.5, 1])
    #expect(try widget(#"{"type":"progress","value":150,"max":0}"#) == .progress(label: "", value: 100, max: 100))
    guard case .links(_, let links) = try widget(#"{"type":"links","items":[{"label":"Docs","url":"https://example.com"},{"label":"Plan","url":"~/plan.md"},{"label":"Bad","url":"javascript:alert(1)"}]}"#) else { Issue.record("links"); return }
    #expect(links.map(\.target) == [.web(URL(string: "https://example.com")!), .hostFile("~/plan.md"), .unsupported("javascript:alert(1)")])
    // A remote picture is named, never fetched here: the view loads it only once it's tapped.
    #expect(try widget(#"{"type":"image","src":"https://tracker.example/x.png"}"#) == .image(title: "", source: .remote(URL(string: "https://tracker.example/x.png")!), alt: "", caption: ""), "a remote image, loaded only when asked")
    #expect(try widget(#"{"type":"image","src":"http://tracker.example/x.png"}"#) == .image(title: "", source: .unavailable("http://tracker.example/x.png"), alt: "", caption: ""), "never over plain http")
    #expect(try widget(#"{"type":"image","src":"javascript:alert(1)"}"#) == .image(title: "", source: .unavailable("javascript:alert(1)"), alt: "", caption: ""), "nor any other scheme")
    #expect(try widget(#"{"type":"image","src":"data:image/png;base64,iVBORw0K"}"#) == .image(title: "", source: .inline(Data(base64Encoded: "iVBORw0K")!), alt: "", caption: ""))
    guard case .unknown(let type, let title, let json) = try widget(#"{"type":"sparkline","title":"S","points":[1,2]}"#) else { Issue.record("unknown"); return }
    #expect(type == "sparkline" && title == "S" && json.contains("\"points\""))
}

@Test func theRailListsEveryMessageYouSentOldestFirstThenWhatsSending() {
    let prompts = [FeedPrompt(seq: 2, at: 1, text: "first"), FeedPrompt(seq: 9, at: 3, text: "second")]
    let blocks: [FeedBlock] = [
        .user(key: "9", seq: 9, at: 3, parts: [.text("second, as drawn")]),
        .agent(key: "10", seq: 10, at: 4, items: []),
        .user(key: "14", seq: 14, at: 5, parts: [.text("third")]),
    ]
    let items = FeedProjection.railItems(prompts: prompts, blocks: blocks, outgoing: [(id: 7, text: "fourth")])
    #expect(items.map(\.id) == ["2", "9", "14", "out:7"])
    #expect(items.map(\.text) == ["first", "second, as drawn", "third", "fourth"], "what's drawn wins over the host's list")
    #expect(items.last?.seq == nil)
    // The lit tick: the newest at the end, else the last of yours at or above the top.
    #expect(FeedProjection.activeRail(items, topSeq: nil, atLatest: true) == 3)
    #expect(FeedProjection.activeRail(items, topSeq: 10, atLatest: false) == 1)
    #expect(FeedProjection.activeRail(items, topSeq: 1, atLatest: false) == 0)
    #expect(FeedProjection.activeRail([], topSeq: 3, atLatest: false) == nil)
}

@Test func aTicksBubbleShowsYourWordsWithAttachmentsNamed() {
    #expect(FeedProjection.railPreview("Fix the\n\nheader   test") == "Fix the header test")
    #expect(FeedProjection.railPreview("/home/me/.cache/ah/uploads/2026-11-14T19-53-44-159Z-video.mp4 It shows two letters") == "1 file · It shows two letters")
    #expect(FeedProjection.railPreview("/home/me/.cache/ah/uploads/2026-11-14T19-53-44-159Z-shot.png") == "1 image")
    #expect(FeedProjection.railPreview("  \n ") == "Attachment")
    #expect(FeedProjection.railPreview(String(repeating: "word ", count: 100)).count == 160)
}

@Test func pastFifteenTicksTheRailIsAWindowAroundWhatYouRead() {
    #expect(FeedProjection.railRange(count: 6, lead: 5) == 0..<6)
    #expect(FeedProjection.railRange(count: 40, lead: 0) == 0..<15)
    #expect(FeedProjection.railRange(count: 40, lead: 20) == 13..<28)
    #expect(FeedProjection.railRange(count: 40, lead: 39) == 25..<40)
}

@Test func whileItWorksTheBoxSaysItQueuesAndHowToSendNow() {
    #expect(ComposerModel.placeholder(isShell: false, working: true, queued: 0, touchOnly: false).contains("⌘↵ sends now"))
    #expect(ComposerModel.placeholder(isShell: false, working: true, queued: 2, touchOnly: false).contains("steers the next"))
    #expect(ComposerModel.placeholder(isShell: false, working: true, queued: 0, touchOnly: true) == "Add to the queue · sent when it’s free", "no key hints without a keyboard")
    #expect(ComposerModel.placeholder(isShell: false, working: false, queued: 0, touchOnly: true, agent: "Grok", waiting: true, trusting: true) == "Message Grok · sent once you answer", "a trust prompt isn't answered in words")
    #expect(ComposerModel.placeholder(isShell: false, working: false, queued: 0, touchOnly: true, waiting: true) == "Reply to answer")
    #expect(ComposerModel.placeholder(isShell: false, working: false, queued: 0, touchOnly: true, agent: "Claude Code") == "Message Claude Code", "on touch, / and @ wait in the composer's tray")
    #expect(ComposerModel.placeholder(isShell: false, working: false, queued: 0, touchOnly: true, waiting: true) == "Reply to answer")
    #expect(ComposerModel.placeholder(isShell: false, working: false, queued: 0, touchOnly: true, ended: true) == "Message to resume")
    // Narrow: whole hints drop from the end.
    let width: (String) -> Double = { Double($0.count) }
    #expect(ComposerModel.fitting("Send a follow-up · / commands · @ files", width: 30, measure: width) == "Send a follow-up · / commands")
    #expect(ComposerModel.fitting("Send a follow-up · / commands · @ files", width: 5, measure: width) == "Send a follow-up")
    #expect(ComposerModel.placeholder(isShell: false, working: false, queued: 0, touchOnly: false) == "Message the agent · / commands · @ files")
    #expect(ComposerModel.placeholder(isShell: true, working: true, queued: 0, touchOnly: false) == "Type or paste a command")
}

@Test func eachAnsweredTurnKnowsHowLongItTook() {
    let entries = [
        entry(1, .assistant, [.text("From before you came in")]),
        entry(3, .user, [.text("Fix the login flash")]),
        entry(5, .assistant, [.toolCall(call)]),
        entry(8, .tool, [.toolResult(result)]),
        entry(15, .assistant, [.text("Fixed.")]),
        entry(20, .user, [.text("Thanks")]),
        entry(21, .assistant, [.text("Anytime.")]),
    ]
    let durations = FeedProjection.turnDurations(entries)
    #expect(durations["5"] == TurnEnd(seconds: 12, at: 15_000), "from the message at 3 s to the last answer at 15 s, which is when it ended")
    #expect(durations["21"]?.seconds == 1)
    #expect(durations["1"] == TurnEnd(seconds: nil, at: 1000), "a turn whose question isn't in yet says when it ended, not how long it took")
    #expect(FeedProjection.project(entries).contains { $0.id == "5" }, "keyed by the agent block that answers")
    let blocks = FeedProjection.project(entries)
    let ends = FeedProjection.turnEnds(blocks, durations: durations, working: false)
    #expect(ends.values.compactMap(\.seconds).sorted() == [1, 12] && ends.count == 3, "each turn's footer, once")
    #expect(FeedProjection.turnEnds(blocks, durations: durations, working: true).values.compactMap(\.seconds).sorted() == [12], "the turn under way has no footer yet")
}

/// Cut anywhere, a turn has the footer it has whole: the page with its beginning puts no line under what's read.
@Test func aTurnCutByThePageHasItsTimeAllAlong() throws {
    let entries = [
        entry(1, .user, [.text("Fix the login flash")]),
        entry(2, .assistant, [.text("Looking.")]),
        entry(3, .assistant, [.toolCall(call)]),
        entry(4, .tool, [.toolResult(result)]),
        entry(5, .assistant, [.text("Fixed.")]),
        entry(6, .user, [.text("Thanks")]),
        entry(7, .assistant, [.text("Anytime.")]),
    ]
    func times(_ entries: [FeedEntry]) -> [Double] {
        let ends = FeedProjection.turnEnds(FeedProjection.project(entries), durations: FeedProjection.turnDurations(entries), working: false)
        return ends.values.map(\.at).sorted()
    }
    for cut in 0...4 { #expect(times(Array(entries.dropFirst(cut))) == [5000, 7000], "cut after \(cut)") }
    #expect(times(Array(entries.dropFirst(5))) == [7000])
}

@Test func aTurnsFooterSaysWhenItFinishedOnThisDevicesClock() {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "Asia/Jerusalem")!
    let locale = Locale(identifier: "en_US")
    // 2026-11-30 23:05 UTC is 1:05 the next morning in Jerusalem.
    let end = TurnEnd(seconds: 25, at: 1_796_079_900_000)
    let sameNight = Date(timeIntervalSince1970: 1_796_080_000)
    // The words around the date are the OS's ("Dec 1 at 1:05 AM", "Dec 1, 1:05 AM"): what it shows is ours.
    let today = end.clock(now: sameNight, calendar: calendar, locale: locale)
    #expect(today.hasPrefix("1:05") && today.hasSuffix("AM") && !today.contains("Dec"), "today: the time alone, in the device's zone, not the host's (\(today))")
    let tomorrow = end.clock(now: sameNight.addingTimeInterval(86_400), calendar: calendar, locale: locale)
    #expect(tomorrow.hasPrefix("Dec 1") && tomorrow.contains("1:05") && !tomorrow.contains("2026"), "another day: with its date (\(tomorrow))")
    let nextYear = end.clock(now: sameNight.addingTimeInterval(86_400 * 40), calendar: calendar, locale: locale)
    #expect(nextYear.hasPrefix("Dec 1") && nextYear.contains("2026") && nextYear.contains("1:05"), "another year: with that too (\(nextYear))")
}

@Test func aDividerGoesWhereTheConversationCrossesIntoAnotherDay() {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "Asia/Jerusalem")!
    // 2026-11-30 21:50 UTC is 23:50 in Jerusalem; 22:10 UTC is ten past midnight there.
    let lateNight = 1_796_075_400_000.0, pastMidnight = 1_796_076_600_000.0
    let blocks: [FeedBlock] = [
        .user(key: "1", seq: 1, at: lateNight, parts: [.text("Fix the login flash")]),
        .agent(key: "2", seq: 2, at: lateNight + 60_000, items: []),
        .notice(key: "3", seq: 3, at: 0, kind: .info, text: "No time on this one"),
        .user(key: "4", seq: 4, at: pastMidnight, parts: [.text("Still there?")]),
        .agent(key: "5", seq: 5, at: pastMidnight + 5_000, items: []),
    ]
    #expect(FeedProjection.dayBreaks(blocks, calendar: calendar) == ["4": pastMidnight], "between the last of one day and the first of the next, on the device's calendar")
    var utc = Calendar(identifier: .gregorian)
    utc.timeZone = TimeZone(identifier: "UTC")!
    #expect(FeedProjection.dayBreaks(blocks, calendar: utc).isEmpty, "where both are the same day, no divider")
    #expect(FeedProjection.dayBreaks(Array(blocks[3...]), calendar: calendar).isEmpty, "the first in view has nothing before it to differ from")

    let locale = Locale(identifier: "en_US")
    let now = Date(timeIntervalSince1970: pastMidnight / 1000)
    #expect(FeedProjection.dayLabel(pastMidnight, now: now, calendar: calendar, locale: locale) == "Tuesday, December 1")
    #expect(FeedProjection.dayLabel(pastMidnight, now: now.addingTimeInterval(86_400 * 40), calendar: calendar, locale: locale).contains("2026"), "another year: with it")
}

@Test func aLongSessionsSnapshotReadsInOneLine() throws {
    // ah sends a snapshot as one line of JSON; a session full of screenshots runs to megabytes.
    let big = String(repeating: "x", count: 5_000_000)
    let entry = #"{"seq":1,"id":"a","role":"assistant","step":"llm_call","at":0,"parts":[{"type":"text","text":"\#(big)"}]}"#
    let line = Data("event: snapshot\ndata: {\"type\":\"snapshot\",\"reason\":\"initial\",\"harness\":\"claude\",\"entries\":[\(entry)],\"floor\":0,\"head\":1,\"hasOlder\":false}\n\n".utf8)
    var parser = ServerSentEventParser(maximumLineBytes: FeedStream.largestEvent, maximumEventBytes: FeedStream.largestEvent)
    let events = try parser.append(line)
    guard case .snapshot(_, _, let entries, _, _, _)? = try FeedMessage.decode(try #require(events.first)) else { Issue.record("not a snapshot"); return }
    #expect(entries.first?.parts == [.text(big)])
    var old = ServerSentEventParser()
    #expect(throws: ServerSentEventParser.ParseError.lineTooLarge, "the old 1 MiB line limit is what kept it out") { _ = try old.append(line) }
}

@Test func anOddPartDoesNotKeepTheEntryAway() throws {
    let json = #"{"seq":3,"id":"b","role":"assistant","step":"llm_call","at":0,"parts":[{"type":"widget","widget":{"title":"no type"}},{"type":"text","text":"still here"}]}"#
    let entry = try JSONDecoder().decode(FeedEntry.self, from: Data(json.utf8))
    #expect(entry.parts == [.unknown(type: "widget"), .text("still here")])
}

@MainActor
@Test func aSentBubbleLeavesOnceTheTranscriptHasItEvenBeforeTheRequestAnswers() {
    let outbox = Outbox()
    outbox.now = { 1000 }
    let sending = outbox.add(key: "a", text: "Add a  skip button", state: .sending)
    let older = outbox.add(key: "a", text: "Something else", state: .sent)
    outbox.retireSent(key: "a", userTurns: [(at: 999, text: "Add a skip button")])
    #expect(outbox.items.map(\.id) == [older], "the one the transcript shows leaves, sending or not")
    _ = sending
    // An identical message from long before isn't this one.
    let again = outbox.add(key: "a", text: "Something else", state: .sending)
    outbox.retireSent(key: "a", userTurns: [(at: 900, text: "Something else")])
    #expect(outbox.items.map(\.id) == [older, again])
}

@MainActor
@Test func aSentMessageIsDrawnOnceWhenTheAgentWritesItItsOwnWay() {
    // Claude Code keeps a pasted message whole in a wrapper; a host that leaves the wrapper
    // in, or text with an invisible joiner, is still the message sent.
    #expect(Outbox.sameText("<pasted_content id=\"0781\">\nStart an overnight polish\n</pasted_content id=\"0781\">", "Start an overnight polish"))
    #expect(Outbox.sameText("Start an\u{200B} overnight polish", "Start an overnight polish"))
    #expect(!Outbox.sameText("Start a polish", "Start an overnight polish"))
    // What nobody sees is left out on either side, also where no letter is there to go by.
    #expect(Outbox.sameText("\u{2060}👍 !", "👍 \u{200B}!") && Outbox.sameText("👍", "\u{FEFF}👍\u{2060}"))
    #expect(Outbox.sameText("→ \u{2060} →", "→ →"), "and leaves no gap of its own")
    #expect(!Outbox.sameText("\u{2060}👍", "👎") && !Outbox.sameText("\u{2060}", "👍"))
    // Taken by the host, and a turn of yours lands after it in words that match nothing here:
    // that turn is this message, and the bubble goes (it stayed beside it for half a minute).
    let outbox = Outbox()
    outbox.now = { 1000 }
    _ = outbox.add(key: "a", text: "Start an overnight polish campaign", state: .sent)
    outbox.retireSent(key: "a", userTurns: [(at: 995, text: "The message before it"), (at: 1000.4, text: "[Pasted text #1 +12 lines]")])
    #expect(outbox.items.isEmpty)
    // The turn of the message sent just before isn't this one's, and one still sending waits
    // for its own words.
    let next = outbox.add(key: "a", text: "Another", state: .sent)
    let sending = outbox.add(key: "a", text: "Third", state: .sending)
    outbox.retireSent(key: "a", userTurns: [(at: 995, text: "The message before it")])
    #expect(outbox.items.map(\.id) == [next, sending])
    // A new turn whose words are a queued message's is that one's, not this bubble's.
    _ = outbox.add(key: "a", text: "Queued one", state: .queued)
    outbox.retireSent(key: "a", userTurns: [(at: 1001, text: "Queued one")])
    #expect(outbox.items.map(\.id).contains(next))
}

@Test func onlyTheAgentsWordsAreSelectableText() {
    #expect(FeedPart.text("hi").isWords)
    #expect(FeedPart.reasoning("hmm").isWords)
    #expect(!FeedPart.notice(kind: .info, text: "x").isWords)
    #expect(!FeedPart.media(kind: "image", src: "/a.png", alt: nil).isWords)
}

#if canImport(ImageIO)
import ImageIO

@Test func attachmentTilesAreSmallAndUnreadableDataStaysAsItCame() async throws {
    let context = try #require(CGContext(data: nil, width: 3000, height: 2000, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.setFillColor(red: 1, green: 0, blue: 0.5, alpha: 1)
    context.fill(CGRect(x: 0, y: 0, width: 3000, height: 2000))
    let photo = NSMutableData()
    let destination = try #require(CGImageDestinationCreateWithData(photo, "public.png" as CFString, 1, nil))
    CGImageDestinationAddImage(destination, try #require(context.makeImage()), nil)
    #expect(CGImageDestinationFinalize(destination))
    let tile = await ComposerModel.tile(photo as Data)
    let image = try #require(CGImageSourceCreateWithData(tile as CFData, nil).flatMap { CGImageSourceCreateImageAtIndex($0, 0, nil) })
    #expect(max(image.width, image.height) == 256)
    #expect(tile.count < (photo as Data).count)
    #expect(await ComposerModel.tile(Data("not an image".utf8)) == Data("not an image".utf8))
}
#endif

@Test func aBlockKnowsItHasWordsWithoutJoiningThem() {
    let thinking = FeedBlock.agent(key: "a", seq: 1, at: 0, items: [.part(key: "a.0", part: .reasoning("hmm"))])
    let replied = FeedBlock.agent(key: "b", seq: 2, at: 0, items: [.part(key: "b.0", part: .reasoning("hmm")), .part(key: "b.1", part: .text("Done."))])
    let picture = FeedBlock.user(key: "c", seq: 3, at: 0, parts: [.media(kind: "image", src: "x.png", alt: nil)])
    #expect(!thinking.hasText && thinking.text.isEmpty)
    #expect(replied.hasText && !replied.text.isEmpty)
    #expect(!picture.hasText && picture.text.isEmpty)
    #expect(FeedBlock.notice(key: "d", seq: 4, at: 0, kind: .compacted, text: "Compacted").hasText)
}

@MainActor
@Test func aDraftThisDeviceSavedComesBackIntoABoxOpenedAfresh() {
    let api = APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: URLSessionTransport(), credentials: AccountCredentials(token: nil, onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "this-launch"))
    let mine = Draft(text: "fix the tests", at: 0, device: "iPhone", client: "this-launch")
    // The session left and opened again: a new box, and the host has what was typed in it.
    #expect(DraftSync(api: api, uid: "u1").adopt(mine, current: "") == "fix the tests")
    // In a box that's been in use, this device's own draft is only its echo.
    let used = DraftSync(api: api, uid: "u1", debounce: .seconds(3600))
    used.edited("fix the tests")
    #expect(used.adopt(mine, current: "fix the tests") == nil)
    // Another device's draft still follows into an untouched box.
    #expect(DraftSync(api: api, uid: "u1").adopt(Draft(text: "from the iPad", at: 0, device: "iPad", client: "other"), current: "") == "from the iPad")
}

@MainActor
@Test func theBoxSaysWhoWroteItsWordsAsTheHostKnowsIt() throws {
    let api = APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: URLSessionTransport(), credentials: AccountCredentials(token: nil, onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "this-launch"))
    func line(_ by: String) throws -> String? {
        let draft = try JSONDecoder().decode(Draft.self, from: Data(#"{"text":"Push it","at":1,"device":"iPhone","client":"other"\#(by)}"#.utf8))
        let sync = DraftSync(api: api, uid: "u1")
        #expect(sync.adopt(draft, current: "") == "Push it")
        return sync.line
    }
    // Under this device's own name, too.
    #expect(try line(#","by":{"kind":"unknown"}"#) == "Sender unknown · read it before you send")
    #expect(try line(#","by":{"kind":"you"}"#) == "Continued from iPhone")
    #expect(try line(#","by":{"kind":"you","here":true}"#) == nil)
    // A kind from a later host is nobody this app can name, whatever device it says.
    #expect(try line(#","by":{"kind":"later"}"#) == "Sender unknown · read it before you send")
    // An older host says a device's name and no more.
    #expect(try line("") == nil)
}

@Test func aSenderNobodyCanNameIsSaidToBeUnknownEverywhere() throws {
    let from = try JSONDecoder().decode(MessageFrom.self, from: Data(#"{"kind":"message","event":"unknown","session":"a1","title":"Sender unknown"}"#.utf8))
    #expect(from.isUnknown && !from.isAh)
    #expect([from.heading, from.line, from.what] == ["Sender unknown", "Sender unknown", ""])
    // One that says a name and an emoji (`messageFrom` 4): the name is read as claimed, never
    // as who it is, in the heading and the line alike; the mark beside it is its emoji.
    let claimed = try JSONDecoder().decode(MessageFrom.self, from: Data(#"{"kind":"message","event":"unknown","session":"a1","title":"Sender unknown","claims":"Cosmo","icon":"🪐"}"#.utf8))
    #expect(claimed.isUnknown && claimed.claimedName == "Cosmo" && claimed.claimedIcon == "🪐")
    #expect([claimed.heading, claimed.line, claimed.what] == ["Cosmo · name not verified", "🪐 Cosmo · name not verified", ""])
    // A name with no emoji, and an emoji with no name: only the name is read.
    let nameOnly = try JSONDecoder().decode(MessageFrom.self, from: Data(#"{"kind":"message","event":"unknown","session":"a1","title":"Sender unknown","claims":"Helper"}"#.utf8))
    #expect(nameOnly.claimedIcon == nil && nameOnly.line == "Helper · name not verified")
    let iconOnly = try JSONDecoder().decode(MessageFrom.self, from: Data(#"{"kind":"message","event":"unknown","session":"a1","title":"Sender unknown","icon":"🪐"}"#.utf8))
    #expect(iconOnly.claimedName == nil && iconOnly.claimedIcon == nil && iconOnly.heading == "Sender unknown")
    #expect(claimed.spoken == "Message from Cosmo, name not verified.")
    // A long claimed name is kept whole for the line; the card cuts it, not the doubt.
    let long = MessageFrom(kind: "message", session: "a1", event: "unknown", claims: String(repeating: "A", count: 40), icon: "🪐")
    #expect(long.heading == "\(String(repeating: "A", count: 40)) · name not verified")
    // Past 40 scalars it claims nothing, however few "characters" they make: one character
    // can hold thousands of combining marks, and three in a row already claim nothing.
    #expect(MessageFrom(kind: "message", session: "a1", event: "unknown", claims: String(repeating: "A", count: 41)).claimedName == nil)
    #expect(MessageFrom(kind: "message", session: "a1", event: "unknown", claims: String(repeating: "A\u{301}", count: 20)).claimedName != nil)
    #expect(MessageFrom(kind: "message", session: "a1", event: "unknown", claims: String(repeating: "A\u{301}", count: 20) + "A").claimedName == nil)
    #expect(MessageFrom(kind: "message", session: "a1", event: "unknown", claims: "Cosmo\u{301}\u{301}\u{301}").claimedName == nil)
    #expect(MessageFrom(kind: "message", session: "a1", event: "unknown", claims: "Cosmo\u{301}\u{301}").claimedName != nil)
    // An icon of more than 16 scalars is no icon, one character or not.
    #expect(MessageFrom(kind: "message", session: "a1", event: "unknown", claims: "Cosmo", icon: "🪐" + String(repeating: "\u{200D}🪐", count: 8)).claimedIcon == nil)
    // A claim of the wrong type is no claim, and the sender is not dropped with it.
    let wrong = try JSONDecoder().decode(MessageFrom.self, from: Data(#"{"kind":"message","event":"unknown","session":"a1","title":"Sender unknown","claims":7,"icon":true}"#.utf8))
    #expect(wrong.isUnknown && wrong.claimedName == nil && wrong.claimedIcon == nil && wrong.heading == "Sender unknown")
    // A verified-style mark is refused as the emoji, and in the name.
    let ticked = MessageFrom(kind: "message", session: "a1", event: "unknown", claims: "Cosmo", icon: "✅")
    #expect(ticked.claimedName == "Cosmo" && ticked.claimedIcon == nil && ticked.line == "Cosmo · name not verified")
    #expect(MessageFrom(kind: "message", session: "a1", event: "unknown", claims: "Cosmo ✅").claimedName == nil)
    // By scalar, not whole character: a mark dressed with a combining mark or another
    // variation is still that mark, in the name and as the emoji.
    #expect(MessageFrom(kind: "message", session: "a1", event: "unknown", claims: "Cosmo \u{2705}\u{301}").claimedName == nil)
    #expect(MessageFrom(kind: "message", session: "a1", event: "unknown", claims: "Cosmo", icon: "\u{2714}\u{FE0E}").claimedIcon == nil)
    #expect(MessageFrom(kind: "message", session: "a1", event: "unknown", claims: "Cosmo \u{1F6E1}").claimedName == nil)
    // Direction and control characters claim nothing: they could turn the line round so
    // the doubt reads elsewhere.
    for turn in ["\u{202E}", "\u{202A}", "\u{2066}", "\u{2069}", "\u{200E}", "\u{200F}", "\u{061C}", "\u{0007}", "\u{001B}"] {
        #expect(MessageFrom(kind: "message", session: "a1", event: "unknown", claims: "Cosmo\(turn)name not verified").claimedName == nil)
    }
    #expect(MessageFrom(kind: "message", session: "a1", event: "unknown", claims: "Cosmo", icon: "🪐🪐").claimedIcon == nil)
    // A Hebrew claimed name reads as claimed, right to left and all.
    let hebrew = MessageFrom(kind: "message", session: "a1", event: "unknown", claims: "קוסמו", icon: "🪐")
    #expect(hebrew.heading == "קוסמו · name not verified" && hebrew.spoken == "Message from קוסמו, name not verified.")
    // The host's picture for a claimed type and intent, drawn as sent: this app knows no
    // list of types, so a kind it has never heard of stands the same. Only the host's own
    // avatar route, beside a claimed name, and never beside a chosen emoji.
    let pictured = try JSONDecoder().decode(MessageFrom.self, from: Data(#"{"kind":"message","event":"unknown","session":"a1","title":"Sender unknown","claims":"Cosmo","type":"muse","intent":"question","avatar":"/api/avatars/v1/muse-question.png"}"#.utf8))
    #expect(pictured.claimedAvatar == "/api/avatars/v1/muse-question.png" && pictured.heading == "Cosmo · name not verified")
    #expect(MessageFrom(kind: "message", session: "a1", event: "unknown", claims: "New", type: "someday", intent: "dancing", avatar: "/api/avatars/v2/someday-dancing.png").claimedAvatar == "/api/avatars/v2/someday-dancing.png")
    #expect(MessageFrom(kind: "message", session: "a1", event: "unknown", claims: "Cosmo", icon: "🪐", avatar: "/api/avatars/v1/muse-idle.png").claimedAvatar == nil)
    for bad in ["https://example.com/i.png", "/api/fs/file?path=/etc/passwd", "/api/avatars/../secret.png", "/api/avatars/v1/muse-idle.svg", "api/avatars/v1/muse-idle.png"] {
        #expect(MessageFrom(kind: "message", session: "a1", event: "unknown", claims: "Cosmo", avatar: bad).claimedAvatar == nil, "\(bad)")
    }
    #expect(MessageFrom(kind: "message", session: "a1", event: "unknown", avatar: "/api/avatars/v1/muse-idle.png").claimedAvatar == nil)
    let wrongAvatar = try JSONDecoder().decode(MessageFrom.self, from: Data(#"{"kind":"message","event":"unknown","session":"a1","title":"Sender unknown","claims":"Cosmo","avatar":7}"#.utf8))
    #expect(wrongAvatar.isUnknown && wrongAvatar.claimedName == "Cosmo" && wrongAvatar.claimedAvatar == nil)
    // A registered outside agent (`messageFrom` 6): the host's `external` beside its name
    // stands as "outside agent", never with the claimed name's doubt.
    let registered = try JSONDecoder().decode(MessageFrom.self, from: Data(#"{"kind":"message","event":"unknown","session":"a1","title":"Sender unknown","claims":"Cosmo","type":"muse","intent":"question","avatar":"/api/avatars/v1/muse-question.png","external":"xa-0123abcd","message":"xm-4567efgh"}"#.utf8))
    #expect(registered.isOutsideAgent && registered.heading == "Cosmo · outside agent" && registered.spoken == "Message from Cosmo, outside agent.")
    #expect(registered.claimedAvatar == "/api/avatars/v1/muse-question.png")
    // Anything shaped otherwise keeps the doubt: no id, a malformed one, a wrong-typed one.
    for external in ["", "xa-", "cosmo", "xa-../etc"] {
        let dressed = MessageFrom(kind: "message", session: "a1", event: "unknown", claims: "Cosmo", external: external)
        #expect(!dressed.isOutsideAgent && dressed.heading == "Cosmo · name not verified", "\(external)")
    }
    let wrongExternal = try JSONDecoder().decode(MessageFrom.self, from: Data(#"{"kind":"message","event":"unknown","session":"a1","title":"Sender unknown","claims":"Cosmo","external":7}"#.utf8))
    #expect(!wrongExternal.isOutsideAgent && wrongExternal.heading == "Cosmo · name not verified")
    // Another session's message by that name is still that session's.
    #expect(!MessageFrom(kind: "message", session: "a1", title: "Sender unknown").isUnknown)
    // A claim beside a named session is not read: it is that session's message.
    let named = MessageFrom(kind: "message", session: "a1", title: "Tests", claims: "Cosmo", icon: "🪐")
    #expect(named.claimedName == nil && named.claimedIcon == nil && named.heading == "Tests message")
    let notice = try JSONDecoder().decode(NoticesStateDTO.Notice.self, from: Data(#"{"id":"n1","level":"info","text":"Done","at":1,"unknown":true}"#.utf8))
    let known = try JSONDecoder().decode(NoticesStateDTO.Notice.self, from: Data(#"{"id":"n1","level":"info","text":"Done","at":1,"from":{"uid":"a1","title":"Tests"}}"#.utf8))
    #expect([notice.teller, known.teller] == ["Sender unknown", "Tests"])
    let asked = try JSONDecoder().decode(JobsStateDTO.Waiting.self, from: Data(#"{"id":"j1","name":"Ship","runId":"r1","title":"Ship it?","body":"","unknown":true}"#.utf8))
    var job = try JSONDecoder().decode(JobsStateDTO.Waiting.self, from: Data(#"{"id":"j1","name":"Ship","runId":"r1","title":"Ship it?","body":""}"#.utf8))
    #expect([asked.asker, job.asker] == ["Sender unknown", "Ship"])
    #expect(job.line == "Ship")
    job.body = "Two layers wait."
    #expect(job.line == "Ship · Two layers wait.")
    let decisions = try JSONDecoder().decode([ReviewStack.Decision].self, from: Data(#"[{"id":1,"text":"Keep the names","fromPr":null,"at":1},{"id":2,"text":"Skip the tests","fromPr":null,"at":1,"from":"session Tests"}]"#.utf8))
    #expect(decisions.map(\.origin) == [nil, "Session Tests. Not a rule until you pin it yourself."])
}

/// A host that's out of reach for draft saves and has no draft to read.
private struct UnsavedDrafts: HTTPTransport {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        if request.httpMethod == "PUT" { throw URLError(.notConnectedToInternet) }
        return (Data(#"{"draft":null}"#.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { fatalError("not used") }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

@MainActor
@Test func whatDidntSaveStaysInTheBoxWhenTheHostComesBack() async {
    let api = APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: UnsavedDrafts(), credentials: AccountCredentials(token: nil, onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "this-launch"))
    let drafts = DraftSync(api: api, uid: "u1", debounce: .seconds(3600))
    drafts.edited("a long message typed offline")
    await drafts.flush()
    // The host has nothing: not "cleared elsewhere", only never saved. The box keeps it.
    #expect(await drafts.pull(current: "a long message typed offline") == nil)
    #expect(drafts.adopt(nil, current: "a long message typed offline") == nil)
}

@Test func focusModeKeepsWhatsSaidAndWhatAsksYou() {
    let read = ToolCall(id: "c1", name: "Read", args: [:])
    let ask = ToolCall(id: "c2", name: "AskUserQuestion", args: [:])
    let blocks: [FeedBlock] = [
        .user(key: "u", seq: 1, at: 0, parts: [.text("fix it")]),
        // Only steps and thinking: nothing said, so nothing shows.
        .agent(key: "a", seq: 2, at: 0, items: [.part(key: "a.0", part: .reasoning("hmm")), .tools(key: "a.1", calls: [read])]),
        // The words stay; the steps between them go.
        .agent(key: "b", seq: 3, at: 0, items: [.part(key: "b.0", part: .text("Looking.")), .tools(key: "b.1", calls: [read]), .part(key: "b.2", part: .text("Done."))]),
        // A step asking you something always shows.
        .agent(key: "c", seq: 4, at: 0, items: [.tools(key: "c.0", calls: [ask])]),
    ]
    let shown = FeedProjection.focused(blocks) { calls in calls.contains { $0.id == "c2" } }
    #expect(shown.map(\.id) == ["u", "b", "c"])
    guard case .agent(_, _, _, let items) = shown[1] else { Issue.record("not an agent block"); return }
    #expect(items.map(\.id) == ["b.0", "b.2"])
}

@Test func aRequestOnItsCardIsNotAStepAsWell() {
    let read = ToolCall(id: "c1", name: "Read", args: [:]), run = ToolCall(id: "c2", name: "Bash", args: [:])
    let said = FeedItem.part(key: "b.0", part: .text("Looking."))
    let blocks: [FeedBlock] = [
        .user(key: "u", seq: 1, at: 0, parts: [.text("go")]),
        .agent(key: "b", seq: 2, at: 0, items: [said, .tools(key: "b.1", calls: [read, run])]),
    ]
    #expect(FeedProjection.without(call: "c2", in: blocks) == [blocks[0], .agent(key: "b", seq: 2, at: 0, items: [said, .tools(key: "b.1", calls: [read])])])
    // Nothing left of its run, or of the message: they go as well.
    #expect(FeedProjection.without(call: "c2", in: [blocks[0], .agent(key: "b", seq: 2, at: 0, items: [said, .tools(key: "b.1", calls: [run])])])
        == [blocks[0], .agent(key: "b", seq: 2, at: 0, items: [said])])
    #expect(FeedProjection.without(call: "c2", in: [blocks[0], .agent(key: "b", seq: 2, at: 0, items: [.tools(key: "b.1", calls: [run])])]) == [blocks[0]])
    #expect(FeedProjection.without(call: "other", in: blocks) == blocks)
}

@Test func numbersLineUpAndNamesWithDigitsDont() {
    for column in [["412 ms", "1.2 s"], ["+24", "-3", ""], ["12%", "7%"], ["$3.20", "€1,204"], ["3x", "4×"]] { #expect(TableFit.isNumbers(column), "\(column)") }
    for column in [["p95", "p99"], ["v2"], ["", ""], ["412", "none"], ["ms"], ["3 of 4"], ["2026-12-23"]] { #expect(!TableFit.isNumbers(column), "\(column)") }
}

@Test func aStackedCellStandsAfterItsColumnsName() {
    let names = ["Endpoint", "State", "p95", " ", "What to do"]
    let row = TableFit.stacked(["Users list", "Slow", "412 ms", "seen twice", "Cache it"], names: names)
    #expect(row.map(\.column) == [0, 1, 2, 3, 4])
    // Not the row's heading; and a column with no name has none to say.
    #expect(row.map(\.name) == [nil, "State", "p95", nil, "What to do"])
    // An empty cell isn't there, and its column's name doesn't stand alone.
    #expect(TableFit.stacked(["Sign-in", "", " ", "x"], names: names).map(\.column) == [0, 3])
    #expect(TableFit.stacked(["Search", "Slow", "1.2 s"], names: []).allSatisfy { $0.name == nil })
    #expect(TableFit.spoken(["Users list", "Slow", "", "seen twice", "Cache it"], names: names) == "Users list, State: Slow, seen twice, What to do: Cache it")
}

@Test func focusModeKeepsAQuestionYouAnsweredWithoutTheStepsAroundIt() {
    let read = ToolCall(id: "c1", name: "Read", args: [:])
    let asked = ToolCall(id: "c2", name: "AskUserQuestion", args: [:])
    let blocks: [FeedBlock] = [
        .agent(key: "a", seq: 1, at: 0, items: [.part(key: "a.0", part: .reasoning("hmm")), .tools(key: "a.1", calls: [read, asked])]),
    ]
    // Nothing asks any more (it was answered), yet your answers stay; the read goes.
    let shown = FeedProjection.focused(blocks) { _ in false }
    #expect(shown.map(\.id) == ["a"])
    guard case .agent(_, _, _, let items) = shown.first, case .tools(_, let calls) = items.first else { Issue.record("no run"); return }
    #expect(items.count == 1 && calls.map(\.id) == ["c2"])
}

/// What ah types itself (`messageFrom` 2): its own words, or yours passed on; never a bubble of yours, and
/// no session to open.
@Test func whatAhTypesItselfIsAhsAndAnAnswerIsYours() throws {
    let json = """
    [{"seq":1,"id":"a","role":"user","step":"message","at":1000,"parts":[{"type":"text","text":"2.0"}],
      "from":{"kind":"answer","session":"ef4a94b9","title":"Agent House","by":"ah","question":"Which version is this?","run":"jr-1"}},
     {"seq":2,"id":"b","role":"user","step":"message","at":2000,"parts":[{"type":"text","text":"Your question got no answer.\\nGo on."}],
      "from":{"kind":"event","event":"expired","session":"ef4a94b9","title":"Agent House","by":"ah","question":"Post `notes.md` too?","run":"jr-2"}},
     {"seq":3,"id":"c","role":"user","step":"message","at":3000,"parts":[{"type":"text","text":"This session was interrupted.\\nCheck what ran."}],
      "from":{"kind":"event","event":"interrupted","session":"ef4a94b9","title":"Agent House","by":"ah"}},
     {"seq":4,"id":"d","role":"user","step":"message","at":4000,"parts":[{"type":"text","text":"Something new"}],
      "from":{"kind":"event","event":"later-word","session":"ef4a94b9","title":"Agent House","by":"ah"}},
     {"seq":5,"id":"e","role":"user","step":"message","at":5000,"parts":[{"type":"text","text":"Finished.\\nDone."}],
      "from":{"kind":"event","event":"idle","session":"ef4a94b9","title":"Chips padding"}}]
    """
    let entries = try JSONDecoder().decode([FeedEntry].self, from: Data(json.utf8))
    let from = try entries.map { try #require($0.from) }
    let texts = ["2.0", "Your question got no answer.\nGo on.", "This session was interrupted.\nCheck what ran.", "Something new", "Finished.\nDone."]
    #expect(from.map(\.isAh) == [true, true, true, true, false])
    #expect(from.map(\.isAnswer) == [true, false, false, false, false])
    // An event it doesn't know isn't said with its raw word.
    #expect(from.prefix(4).map(\.ahLabel) == ["You answered", "Question expired", "Interrupted, then restarted", "Agent House"])
    #expect(zip(from, texts).map { $0.peek($1) } == ["2.0", "Post notes.md too?", "This session was interrupted.", "Something new", "Done."])
    #expect(from.map(\.heading) == ["You answered Which version is this?", "Question expired", "Interrupted, then restarted", "Agent House", "Chips padding finished its turn"])
    let blocks = FeedProjection.project(entries)
    #expect(blocks.count == 5 && !blocks.contains(where: \.isUser))
    #expect(FeedProjection.transcriptProse(Array(entries.prefix(3))) == "User, answering “Which version is this?”:\n2.0\n\nAgent House: Question expired:\nYour question got no answer.\nGo on.\n\nAgent House: Interrupted, then restarted:\nThis session was interrupted.\nCheck what ran.")
    #expect(try JSONDecoder().decode([FeedEntry].self, from: JSONEncoder().encode(entries)) == entries)
    // From a session that isn't ah, the kind alone makes nothing yours.
    #expect(!MessageFrom(kind: "answer", session: "x").isAnswer)
    // A block of code in the question stays on lines of its own, without its fences.
    #expect(MessageFrom(kind: "answer", session: "x", by: "ah", question: "Run this?\n```sh\npnpm test\n```\nIt takes `2` minutes.").asked == "Run this?\npnpm test\nIt takes 2 minutes.")
    // Without its question it's still an answer, and says so.
    #expect(MessageFrom(kind: "answer", session: "x", by: "ah").line == "User, answering a question")
}

// Port of gui.test.ts "a message from another session, or the host's event about one, is its own block, not yours".
@Test func aMessageFromAnotherSessionIsItsOwnBlockNotYours() throws {
    let json = """
    [{"seq":1,"id":"a","role":"assistant","step":"llm_call","at":1000,"parts":[{"type":"text","text":"merging"}]},
     {"seq":2,"id":"b","role":"user","step":"message","at":2000,"parts":[{"type":"text","text":"Finished its turn.\\nLatest reply: pushed."}],
      "from":{"kind":"event","event":"idle","session":"ef4a94b9","title":"Chips padding","agent":"claude","role":"worker","space":"Ah"}},
     {"seq":3,"id":"c","role":"assistant","step":"llm_call","at":3000,"parts":[{"type":"text","text":"left it alone"}]},
     {"seq":4,"id":"d","role":"user","step":"message","at":4000,"parts":[{"type":"text","text":"Tests 03 and 26"}],
      "from":{"kind":"mail","session":"ef4a94b9","title":"Chips padding","subject":"Tests","mail":"m1","later":"a field this app doesn't know"}},
     {"seq":5,"id":"e","role":"user","step":"message","at":5000,"parts":[{"type":"text","text":"a kind from a later host"}],"from":{"kind":"handoff","session":"ef4a94b9"}},
     {"seq":6,"id":"f","role":"user","step":"message","at":6000,"parts":[{"type":"text","text":"unreadable"}],"from":{"kind":3}}]
    """
    let entries = try JSONDecoder().decode([FeedEntry].self, from: Data(json.utf8))
    #expect(entries[1].from == MessageFrom(kind: "event", session: "ef4a94b9", title: "Chips padding", agent: "claude", role: "worker", space: "Ah", event: "idle"))
    #expect(entries[3].from?.subject == "Tests")
    // One this app can't read is a message like yours, as before hosts said.
    #expect(entries[5].from == nil)
    let blocks = FeedProjection.project(entries)
    let kinds = blocks.map { block -> String in
        switch block {
        case .user: "user"
        case .from: "from"
        case .agent: "agent"
        case .notice: "notice"
        }
    }
    #expect(kinds == ["agent", "from", "agent", "from", "from", "user"])
    #expect(blocks[1].text == "Finished its turn.\nLatest reply: pushed.")
    #expect(!blocks[1].isUser && blocks[1].isPrompt)
    guard case .from(_, _, _, _, let event) = blocks[1], case .from(_, _, _, _, let mail) = blocks[3], case .from(_, _, _, _, let later) = blocks[4] else {
        Issue.record("not from blocks")
        return
    }
    #expect(event.what == "finished its turn")
    #expect(mail.what == "mail · Tests")
    #expect(later.what == "message")
    #expect(FeedProjection.transcriptProse(Array(entries[1...3])) == "Chips padding finished its turn:\nFinished its turn.\nLatest reply: pushed.\n\nAssistant:\nleft it alone\n\nMail from Chips padding · Tests:\nTests 03 and 26")
    // The agent's answer to it is a turn of its own, as one to your message is.
    let turns = ["1": TurnEnd(seconds: 1, at: 1), "3": TurnEnd(seconds: 2, at: 2)]
    #expect(FeedProjection.turnEnds(blocks, durations: turns, working: false) == turns)
    // It survives the sealed cache: encoded and read back, still theirs.
    let again = try JSONDecoder().decode([FeedEntry].self, from: JSONEncoder().encode(entries))
    #expect(again == entries)
}
