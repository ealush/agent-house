import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// The switcher's search (`apps/server/web/Switcher.tsx` parseQuery, filters and ranking).

private func session(_ uid: String, title: String, agent: String? = "claude", status: String = "idle", project: String = "ah", branch: String? = nil, model: String? = nil, host: String = "desk", activity: Double? = nil) throws -> SessionRow {
    var object: [String: Any] = ["id": "%\(uid)", "uid": uid, "name": title, "title": title, "statusSource": "hook", "project": project, "projectPath": "/p/\(project)", "status": status, "command": agent == nil ? "zsh" : "node"]
    if let agent { object["agent"] = agent }
    if let branch { object["branch"] = branch }
    if let model { object["model"] = model }
    if let activity { object["activity"] = activity }
    let dto = try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: object))
    return SessionRow(key: uid, host: host, isLocal: true, dto: dto)
}

private func past(_ ref: String, title: String, harness: String = "claude", project: String = "ah", at: Double) throws -> HistoryRow {
    let object: [String: Any] = ["ref": ref, "kind": "ended", "harness": harness, "title": title, "cwd": "/p", "project": project, "at": at]
    return HistoryRow(host: "desk", isLocal: true, dto: try JSONDecoder().decode(HistoryItemDTO.self, from: JSONSerialization.data(withJSONObject: object)))
}

@Test func scopedTokensBecomeFiltersAndTheRestIsText() {
    let q = SwitcherSearch.parse("h:Claude  fix   p:vest s:waiting m:opus in:chats role:user tests")
    #expect(q.text == "fix tests")
    #expect(q.host == "claude" && q.project == "vest" && q.status == "waiting" && q.model == "opus" && q.scope == "chats" && q.role == "user")
    #expect(SwitcherSearch.parse("x: http://a").text == "x: http://a", "an empty or unknown scope is just text")
    #expect(!SwitcherSearch.parse("").reachesHistory)
    #expect(!SwitcherSearch.parse("s:waiting").reachesHistory, "a status alone stays on live sessions")
    #expect(SwitcherSearch.parse("p:ah").reachesHistory)
}

@Test func liveSessionsFilterAndRankThenFollowTheSidebar() throws {
    let rows = [
        try session("a", title: "fix login", status: "waiting", branch: "auth"),
        try session("b", title: "flaky tests", agent: "codex", project: "vest"),
        try session("c", title: "shell", agent: nil),
    ]
    func keys(_ q: String, order: [String] = ["c", "b", "a"]) -> [String] { SwitcherSearch.live(rows, order: order, SwitcherSearch.parse(q)).map(\.key) }
    #expect(keys("") == ["c", "b", "a"], "empty: sidebar order")
    #expect(keys("h:codex") == ["b"])
    #expect(keys("h:zsh") == ["c"], "a shell matches its command")
    #expect(keys("s:wait") == ["a"])
    #expect(keys("p:vest tests") == ["b"])
    #expect(keys("auth") == ["a"], "the branch counts")
    #expect(keys("m:opus").isEmpty)
}

@Test func whatYouTypedIsInTheNameFirst() throws {
    // The web's test/searchFilter.test.ts has the same case. Of two alike, the sidebar's or the latest comes first.
    let chief = try session("chief", title: "Launch chief", project: "launch", activity: 100), elsewhere = try session("elsewhere", title: "Sort the harbour list", project: "chief-notes", activity: 200)
    let letters = try session("letters", title: "Cache headers in the edge function", project: "launch"), none = try session("none", title: "Write the docs", project: "launch")
    let rows = [none, letters, elsewhere, chief]
    #expect(CommandMatcher.fuzzy("chief", letters.title) > CommandMatcher.fuzzy("chief", chief.title), "letters alone say the opposite: hence the order")
    #expect(SwitcherSearch.live(rows, order: rows.map(\.key), SwitcherSearch.parse("chief")).map(\.key) == ["chief", "elsewhere", "letters"], "in its name, elsewhere, its letters alone")
    #expect(SwitcherSearch.live(rows, order: [], SwitcherSearch.parse("Chief LAUNCH")).first?.key == "chief", "every word, in any order and case")
    #expect(HistoryFilter.live(rows, SearchQuery(q: "chief")).map(\.key) == ["chief", "elsewhere"], "Search's list too, though the other is the latest")
    let history = [try past("claude:1", title: "Cache headers in the edge function", at: 20), try past("claude:2", title: "Launch chief", at: 10)]
    #expect(SwitcherSearch.past(history, SwitcherSearch.parse("chief")).map(\.dto.ref) == ["claude:2", "claude:1"])
}

@Test func historyJoinsOnlyOnceYouTypeAndRanksNewestAmongEquals() throws {
    let history = [try past("claude:1", title: "old login fix", at: 10), try past("claude:2", title: "new login fix", at: 20), try past("codex:3", title: "other", harness: "codex", at: 30)]
    #expect(SwitcherSearch.past(history, SwitcherSearch.parse("")).isEmpty)
    #expect(SwitcherSearch.past(history, SwitcherSearch.parse("login")).map(\.dto.ref) == ["claude:2", "claude:1"])
    #expect(SwitcherSearch.past(history, SwitcherSearch.parse("h:codex")).map(\.dto.ref) == ["codex:3"])
    #expect(SwitcherSearch.past(history, SwitcherSearch.parse("login s:waiting")).isEmpty, "ended rows aren't waiting")
    let live = try (0..<12).map { try session("s\($0)", title: "login \($0)") }
    let both = SwitcherSearch.results(live: live, order: [], history: history, SwitcherSearch.parse("login"))
    #expect(both.live.count == 12 && both.past.count == 2, "fourteen at most, together")
}

@Test func contentSearchWaitsForTwoLettersAndCarriesTheScopes() {
    #expect(SwitcherSearch.contentQuery(SwitcherSearch.parse("a p:ah")) == nil)
    let q = SwitcherSearch.contentQuery(SwitcherSearch.parse("retry logic in:chats role:user p:ah h:desk"))
    #expect(q == SearchQuery(q: "retry logic", scope: "chats", role: "user", project: "ah", host: "desk", model: nil, limit: 8))
    #expect(SwitcherSearch.contentQuery(SwitcherSearch.parse("retry in:everything"))?.scope == nil)
    let runs = SwitcherSearch.highlights("the \u{1}retry\u{2} loop")
    #expect(runs.map(\.text) == ["the ", "retry", " loop"])
    #expect(runs.map(\.marked) == [false, true, false])
}

@MainActor
@Test func contentMatchesSayWhenSearchIsOffOrIndexing() async {
    let off = SearchResponse(enabled: false, building: false, results: [], total: 0, tookMs: 1, notes: [])
    let content = SwitcherContent { _ in off }
    content.update("retry", debounce: .zero)
    await content.settle()
    #expect(content.note == "Content search is off (Settings → Search).")
    content.update("r", debounce: .zero)
    #expect(content.hits.isEmpty && content.note == nil, "under two letters, nothing")
    let building = SwitcherContent { _ in SearchResponse(enabled: true, building: true, results: [], total: 0, tookMs: 1, notes: []) }
    building.update("retry", debounce: .zero)
    await building.settle()
    #expect(building.note == "Indexing conversations…")
}

@MainActor
@Test func aSearchThatFailsKeepsTheLastMatchesAndSaysSo() async {
    struct Dropped: Error {}
    let hit = SearchHit(kind: "transcript", host: "desk", ref: nil, uid: "a", harness: "claude", harnessId: nil, title: "Retry flow", cwd: "", at: 0, matches: 1, excerpts: [])
    let calls = Counter()
    let content = SwitcherContent { _ in
        guard await calls.next() == 1 else { throw Dropped() }
        return SearchResponse(enabled: true, building: false, results: [hit], total: 1, tookMs: 1, notes: [])
    }
    content.update("retry", debounce: .zero)
    await content.settle()
    #expect(content.hits == [hit] && content.note == nil)
    content.update("retry f", debounce: .zero)
    await content.settle()
    #expect(content.hits == [hit], "a dropped search leaves what was found up")
    #expect(content.note == "Couldn’t search just now; these are from before.")
}

private actor Counter {
    private var n = 0
    func next() -> Int { n += 1; return n }
}

@Test func newSessionsStartInTheNewestProjectAndRememberSafeChoices() throws {
    var a = try JSONSerialization.jsonObject(with: JSONEncoder().encode(try session("a", title: "A", project: "web").dto)) as! [String: Any]
    a["activity"] = 10
    var b = try JSONSerialization.jsonObject(with: JSONEncoder().encode(try session("b", title: "B", project: "api").dto)) as! [String: Any]
    b["activity"] = 20
    let rows = try [a, b].map { SessionRow(key: $0["uid"] as! String, host: "desk", isLocal: true, dto: try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: $0))) }
    #expect(LaunchState.newestProject(rows) == "/p/api")
    #expect(LaunchState.newestProject([]) == nil)

    let preset = try JSONDecoder().decode(PresetDTO.self, from: Data(#"""
    {"id":"claude","name":"Claude Code","command":"claude","available":true,"defaultEffort":"medium",
     "modes":[{"id":"default","name":"Ask"},{"id":"plan","name":"Plan"},{"id":"dangerous","name":"Skip permissions","dangerous":true}],
     "models":[{"id":"opus","name":"Opus 5.5"},{"id":"sonnet","name":"Sonnet 5.5"}],
     "effort":{"levels":["low","medium","high"]},"modelArgs":["--model","{model}"]}
    """#.utf8))
    #expect(LaunchState.remembered(nil, preset: preset) == ("default", nil, "medium"))
    let plan = LaunchState.remembered(.init(mode: "plan", model: "sonnet", effort: "high"), preset: preset)
    #expect(plan == ("plan", "sonnet", "high"))
    let risky = LaunchState.remembered(.init(mode: "dangerous", model: "claude-opus-5-5", effort: "ultra"), preset: preset)
    #expect(risky == ("default", "claude-opus-5-5", "medium"), "a dangerous mode and an unknown effort aren't restored; a typed model id is")
}

@Test func onlyADangerousModeRaisesTheShield() throws {
    let preset = try JSONDecoder().decode(PresetDTO.self, from: Data(#"""
    {"id":"codex","name":"Codex","command":"codex","available":true,
     "modes":[{"id":"default","name":"Ask"},{"id":"auto","name":"Full auto"},{"id":"yolo","name":"Full access","dangerous":true}]}
    """#.utf8))
    func launched(_ mode: String?) throws -> LaunchState {
        var object: [String: Any] = ["id": "%1", "uid": "s1", "name": "S", "statusSource": "hook", "project": "ah", "projectPath": "/p/ah", "status": "idle", "command": "node", "agent": "codex"]
        if let mode { object["launchMode"] = mode }
        return LaunchState(preset: preset, session: try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: object)))
    }
    #expect(try launched("yolo").warning == "Codex runs with permission checks off")
    #expect(try launched("auto").warning == nil, "a mode that runs without asking but isn't flagged dangerous")
    #expect(try launched(nil).warning == nil, "launched with no mode: the default")
    #expect(LaunchState(preset: nil, session: nil).warning == nil)
}

@Test func eachModelComesBackWithItsOwnEffort() throws {
    let preset = try JSONDecoder().decode(PresetDTO.self, from: Data(#"""
    {"id":"claude","name":"Claude Code","command":"claude","available":true,"defaultEffort":"medium",
     "models":[{"id":"opus","name":"Opus 5.5","efforts":["low","medium","high","max"]},{"id":"haiku","name":"Haiku 5.5","efforts":["low","medium"]},{"id":"sonnet","name":"Sonnet 5.5"}],
     "effort":{"levels":["low","medium","high"]}}
    """#.utf8))
    var memory = LaunchState.remembering(nil, mode: "default", model: "opus", effort: "max")
    memory = LaunchState.remembering(memory, mode: "default", model: "sonnet", effort: nil)
    #expect(memory.efforts == ["opus": "max", "sonnet": "default"])
    #expect(LaunchState.remembered(memory, preset: preset) == ("default", "sonnet", nil), "the last start comes back, Default effort included")

    let chosen = memory.effortsByModel
    #expect(LaunchState.effort(for: "opus", preset: preset, chosen: chosen, current: nil) == "max", "a model brings back the effort it last started with")
    #expect(LaunchState.effort(for: "haiku", preset: preset, chosen: chosen, current: "low") == "low", "a model with nothing remembered keeps a level it takes")
    #expect(LaunchState.effort(for: "haiku", preset: preset, chosen: chosen, current: "high") == nil, "and drops one it doesn't")
    #expect(LaunchState.effort(for: "opus", preset: preset, chosen: ["opus": "ultra"], current: "high") == "high", "a remembered level the model no longer takes gives way")

    let legacy = DevicePreferences.LaunchMemory(mode: "default", model: "opus", effort: "high")
    #expect(legacy.effortsByModel == ["opus": "high"], "rows from before per-model memory keep their one effort")
    #expect(LaunchState.remembered(legacy, preset: preset) == ("default", "opus", "high"))
}

/// "Trust the folder automatically" is on until you turn it off, for that agent. What the older switch
/// left behind, a false written by every start that never touched it, turns nothing off.
@Test func theFolderIsTrustedUntilYouTurnItOff() throws {
    #expect(LaunchState.trusts(nil), "an agent never started")
    let older = try JSONDecoder().decode(DevicePreferences.self, from: Data(#"{"launchMemory":{"claude":{"mode":"plan","model":"opus","effort":"high","trust":false}}}"#.utf8))
    #expect(older.launchMemory["claude"]?.model == "opus", "the rest of the older row still counts")
    #expect(LaunchState.trusts(older.launchMemory["claude"]), "an old false is no choice")

    var preferences = older
    preferences.launchMemory["claude"] = LaunchState.trusting(preferences.launchMemory["claude"], false)
    // Kept through a start and the app's own next one; another agent's stays on.
    preferences.launchMemory["claude"] = LaunchState.remembering(preferences.launchMemory["claude"], mode: "default", model: "sonnet", effort: nil)
    let again = try JSONDecoder().decode(DevicePreferences.self, from: JSONEncoder().encode(preferences))
    #expect(!LaunchState.trusts(again.launchMemory["claude"]), "turned off, it stays off")
    #expect(again.launchMemory["claude"]?.model == "sonnet")
    #expect(LaunchState.trusts(again.launchMemory["codex"]))
    #expect(LaunchState.trusts(LaunchState.trusting(again.launchMemory["claude"], true)), "and on again")

    // Turned off before the agent was ever started: the rest opens at the agent's own defaults.
    let preset = try JSONDecoder().decode(PresetDTO.self, from: Data(#"{"id":"claude","name":"Claude Code","command":"claude","available":true,"defaultModel":"opus","defaultEffort":"medium","models":[{"id":"opus","name":"Opus 5.5","efforts":["low","medium"]}]}"#.utf8))
    let untouched = LaunchState.remembered(LaunchState.trusting(nil, false), preset: preset)
    #expect(untouched == LaunchState.remembered(nil, preset: preset))
}

@Test func sidebarBlockOrderIsKeptPerGrouping() throws {
    var order = DevicePreferences.GroupOrder()
    order.set(["api", "web"], multiHost: false)
    order.set(["desk", "laptop"], multiHost: true)
    #expect(order.saved(multiHost: false) == ["api", "web"])
    #expect(order.saved(multiHost: true) == ["desk", "laptop"])
    let moved = SessionOrdering.saveGroupMove(visible: ["web", "api", "infra"], saved: [], from: "infra", to: "web", after: false)
    #expect(moved == ["infra", "web", "api"])
    let decoded = try JSONDecoder().decode(DevicePreferences.self, from: Data(#"{"groupOrder":{"project":["b","a"],"host":[]}}"#.utf8))
    #expect(decoded.groupOrder.project == ["b", "a"])
}

@Test func foldedSidebarBlocksAreKeptOnTheDevice() throws {
    let older = try JSONDecoder().decode(DevicePreferences.self, from: Data(#"{"groupOrder":{"project":[],"host":[]}}"#.utf8))
    #expect(older.collapsedGroups.isEmpty, "rows from before folding open every block")
    var preferences = DevicePreferences()
    preferences.collapsedGroups = ["orbit-api", "desk"]
    let again = try JSONDecoder().decode(DevicePreferences.self, from: JSONEncoder().encode(preferences))
    #expect(again.collapsedGroups == ["orbit-api", "desk"])
}

// Siri, Shortcuts and quick actions (`ShortcutCatalog`, `QuickAction`).

private func shortcut(_ uid: String, _ title: String, status: String = "idle", project: String = "orbit-web", activity: Double = 0, host: String = "desk", showHost: Bool = false) throws -> ShortcutSession {
    let object: [String: Any] = ["id": "%\(uid)", "uid": uid, "name": title, "title": title, "statusSource": "hook", "project": project, "projectPath": "/p/\(project)",
                                 "status": status, "command": "node", "agent": "claude", "activity": activity]
    let dto = try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: object))
    return ShortcutSession(origin: "https://desk.example.ts.net", row: SessionRow(key: uid, host: host, isLocal: true, dto: dto), showHost: showHost)
}

@Test func siriNamesSessionsThatNeedYouFirstThenWorkingThenRecent() throws {
    let idleOld = try shortcut("a", "Release notes", activity: 10)
    let idleNew = try shortcut("b", "Users latency", project: "orbit-api", activity: 50)
    let working = try shortcut("c", "Welcome flow", status: "busy", activity: 5)
    let waiting = try shortcut("d", "Rotate API keys", status: "waiting", project: "orbit-infra", activity: 1)
    let ranked = ShortcutCatalog.ranked([idleOld, idleNew, working, waiting])
    #expect(ranked.map(\.key) == ["d", "c", "b", "a"])
    #expect(waiting.subtitle == "orbit-infra · needs you")
    #expect(try shortcut("e", "Docs", host: "mac", showHost: true).subtitle == "mac · orbit-web · idle", "with more than one host, the host reads first")

    // An id carries the host's origin and the session key, and comes back apart.
    #expect(waiting.id == "https://desk.example.ts.net#d")
    #expect(ShortcutSession.parse(waiting.id)! == ("https://desk.example.ts.net", "d"))
    #expect(ShortcutSession.parse("nohash") == nil && ShortcutSession.parse("#d") == nil)

    // Spoken names match loosely; filler words don't count against them.
    #expect(ShortcutCatalog.matching("the welcome flow session", in: ranked).first?.key == "c")
    #expect(ShortcutCatalog.matching("api", in: ranked).map(\.key).contains("b"))
    #expect(ShortcutCatalog.matching("", in: ranked).count == 4)
}

@Test func siriSaysWhatNeedsYouInASentence() throws {
    let a = try shortcut("a", "Rotate API keys", status: "waiting")
    let b = try shortcut("b", "Welcome flow", status: "waiting")
    let c = try shortcut("c", "Users latency", status: "waiting")
    let d = try shortcut("d", "Docs", status: "waiting")
    let busy = try shortcut("e", "Release notes", status: "busy")
    #expect(ShortcutCatalog.needsYouSummary([]) == "Nothing needs you.")
    #expect(ShortcutCatalog.needsYouSummary([busy]) == "Nothing needs you. One is working.")
    #expect(ShortcutCatalog.needsYouSummary([a, busy]) == "Rotate API keys needs you. One is working.")
    #expect(ShortcutCatalog.needsYouSummary([a, b]) == "2 sessions need you: Rotate API keys and Welcome flow.")
    #expect(ShortcutCatalog.needsYouSummary([a, b, c, d]) == "4 sessions need you: Rotate API keys, Welcome flow, Users latency and 1 more.")
    #expect(ShortcutCatalog.sentSummary(.delivered, title: "Docs") == "Sent to Docs.")
    #expect(ShortcutCatalog.sentSummary(.queued, title: "Docs") == "Queued for Docs; it goes in when the agent is free.")
}

@Test func quickActionsRunPaletteCommandsAndTheInboxCountsOnly() {
    #expect(QuickAction.allCases.map(\.command.rawValue) == ["new-session", "go-search", "go-inbox"])
    #expect(QuickAction.allCases.allSatisfy { action in CommandCatalog.all.contains { $0.id == action.command } }, "each runs a real command")
    #expect(QuickAction.inboxTitle(needsYou: 0) == "Inbox")
    #expect(QuickAction.inboxTitle(needsYou: 1) == "1 Needs You")
    #expect(QuickAction.inboxTitle(needsYou: 3) == "3 Need You")
}

@Test func aSnippetReadsWithoutItsMarkdownMarks() {
    let runs = SwitcherSearch.highlights("Going with **\u{1}Postgres\u{2}** for `sessions`")
    #expect(runs.map(\.text).joined() == "Going with Postgres for sessions")
    #expect(runs.first { $0.marked }?.text == "Postgres")
}

@Test func sessionsSortByProjectOrInOneList() throws {
    func row(_ uid: String, project: String, activity: Double, created: Double, pinned: Bool = false) throws -> SessionRow {
        var object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(try session(uid, title: uid, project: project).dto)) as! [String: Any]
        object["activity"] = activity
        object["createdAt"] = created
        object["pinned"] = pinned
        return SessionRow(key: uid, host: "desk", isLocal: true, dto: try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: object)))
    }
    let rows = [
        try row("a", project: "web", activity: 50, created: 1),
        try row("b", project: "api", activity: 90, created: 2),
        try row("c", project: "web", activity: 0, created: 70),
        try row("d", project: "api", activity: 10, created: 3, pinned: true),
    ]
    let byProject = SessionOrdering.sections(rows, multiHost: false, sort: .project)
    #expect(byProject.map(\.id) == ["web", "api"], "blocks per project, as before")
    let recent = SessionOrdering.sections(rows, multiHost: false, sort: .recent, order: .message)
    #expect(recent.map(\.id) == [SessionOrdering.recentSection], "one list, no blocks")
    #expect(recent.first?.rows.map(\.key) == ["d", "b", "c", "a"], "pins on top, then the latest active; one that never printed goes by its opening")
    #expect(SessionOrdering.sections([], multiHost: false, sort: .recent).isEmpty)
    let older = try JSONDecoder().decode(DevicePreferences.self, from: Data(#"{"inboxGrouping":"project"}"#.utf8))
    #expect(older.sessionSort == .project, "a device that never chose keeps the project blocks")
    #expect(!older.queueFolded, "the queue above the box starts open")
    let byHost = try JSONDecoder().decode(DevicePreferences.self, from: Data(#"{"inboxGrouping":"host"}"#.utf8))
    #expect(byHost.inboxGrouping == .project, "the Inbox by host was its blocks, which go per host with hosts")
    #expect(try JSONDecoder().decode(DevicePreferences.self, from: Data(#"{"inboxGrouping":"status"}"#.utf8)).inboxGrouping == .status)
}

@Test func theLatestMessageIsAnOrderForWhoeverChoosesIt() throws {
    func row(_ uid: String, status: String, activity: Double, said: Double? = nil, pinned: Bool = false) throws -> SessionRow {
        var object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(try session(uid, title: uid, project: "ah").dto)) as! [String: Any]
        object["status"] = status
        object["activity"] = activity
        object["createdAt"] = 1
        object["pinned"] = pinned
        if let said { object["reply"] = ["role": "assistant", "text": "done", "at": said * 1000] }
        return SessionRow(key: uid, host: "desk", isLocal: true, dto: try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: object)))
    }
    // Tmux says the agents all printed at 9000: their screens redrew together. Their
    // conversations say when each last said something.
    let rows = [
        try row("last-night", status: "idle", activity: 9000, said: 1000),
        try row("shell", status: "idle", activity: 5000),
        try row("this-morning", status: "attention", activity: 9000, said: 8000),
        try row("pinned", status: "idle", activity: 9000, said: 2000, pinned: true),
        try row("working", status: "busy", activity: 9500, said: 100),
        try row("working-pin", status: "busy", activity: 9400, pinned: true),
    ]
    #expect(rows[0].lastActive == 1000)
    #expect(rows[4].lastActive == 9500, "a working one is drawing its work: its output time is its own")
    #expect(SessionOrdering.sorted(rows, order: .message).map(\.key) == ["pinned", "working-pin", "working", "this-morning", "shell", "last-night"], "pins as arranged, the rest by its latest")
}

@Test func searchListsLiveAndPastSessionsAsTheQueryNarrowsThem() throws {
    let now = Date().timeIntervalSince1970
    func live(_ uid: String, project: String, host: String, active: Double) throws -> SessionRow {
        var object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(try session(uid, title: uid, project: project).dto)) as! [String: Any]
        object["activity"] = active
        object["createdAt"] = active - 600
        return SessionRow(key: uid, host: host, isLocal: host == "desk", dto: try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: object)))
    }
    func past(_ ref: String, project: String, host: String, at: Double) -> HistoryRow {
        HistoryRow(host: host, isLocal: host == "desk", dto: HistoryItemDTO(ref: ref, kind: .ended, harness: "claude", harnessId: nil, title: "Fix \(project)", cwd: "/code/\(project)", project: project, model: nil, at: at, pinned: false, worktree: nil, fork: nil))
    }
    let rows = [try live("a", project: "web", host: "desk", active: now - 60), try live("b", project: "api", host: "laptop", active: now - 3 * 86_400), try live("c", project: "web", host: "desk", active: now - 10)]
    let history = [past("x", project: "api", host: "desk", at: now - 3600), past("y", project: "web", host: "laptop", at: now - 9 * 86_400)]
    // Nothing typed: everything, the latest active first.
    #expect(HistoryFilter.live(rows, SearchQuery(q: "")).map(\.key) == ["c", "a", "b"])
    #expect(HistoryFilter.past(history, SearchQuery(q: "")).map(\.dto.ref) == ["x", "y"])
    #expect(HistoryFilter.live(rows, SearchQuery(q: "web")).map(\.key) == ["c", "a"])
    #expect(HistoryFilter.past(history, SearchQuery(q: "fix api")).map(\.dto.ref) == ["x"])
    // The chips narrow the lists too.
    #expect(HistoryFilter.live(rows, SearchQuery(q: "", host: "laptop")).map(\.key) == ["b"])
    #expect(HistoryFilter.past(history, SearchQuery(q: "", host: "laptop")).map(\.dto.ref) == ["y"])
    let pastDay = SearchQuery(q: "", from: (now - 86_400) * 1000)
    #expect(HistoryFilter.live(rows, pastDay).map(\.key) == ["c", "a"])
    #expect(HistoryFilter.past(history, pastDay).map(\.dto.ref) == ["x"])
}

@Test func searchsStatusChipKeepsTheSessionsInAnyOfThePickedStates() throws {
    func live(_ uid: String, _ status: String) throws -> SessionRow { try session(uid, title: uid, status: status, project: "web") }
    func past(_ ref: String, interrupted: Bool) -> HistoryRow {
        var dto = HistoryItemDTO(ref: ref, kind: .ended, harness: "claude", harnessId: nil, title: ref, cwd: "/code/web", project: "web", model: nil, at: 1, pinned: false, worktree: nil, fork: nil)
        if interrupted { dto.interrupted = InterruptedDTO(cause: "tmux_server", at: 1, incident: "tmux_server-1", lastStatus: "busy", midTurn: true) }
        return HistoryRow(host: "desk", isLocal: true, dto: dto)
    }
    let rows = [try live("asks", "waiting"), try live("runs", "busy"), try live("rests", "idle"), try live("done", "attention")]
    let history = [past("cut", interrupted: true), past("over", interrupted: false)]
    let all = SearchQuery(q: "")
    #expect(Set(HistoryFilter.live(rows, all).map(\.key)) == ["asks", "runs", "rests", "done"], "none picked: every one")
    #expect(HistoryFilter.live(rows, all, statuses: [.needsYou]).map(\.key) == ["asks"])
    #expect(Set(HistoryFilter.live(rows, all, statuses: [.working, .idle]).map(\.key)) == ["runs", "rests", "done"], "idle and done, as the Inbox has them")
    #expect(HistoryFilter.live(rows, all, statuses: [.interrupted]).isEmpty)
    #expect(HistoryFilter.past(history, all, statuses: [.interrupted]).map(\.dto.ref) == ["cut"])
    #expect(HistoryFilter.past(history, all, statuses: [.ended]).map(\.dto.ref) == ["over"])
    #expect(HistoryFilter.past(history, SearchQuery(q: "over"), statuses: [.interrupted]).isEmpty, "with the words, not instead of them")
    #expect(SessionStatusFilter.label([]) == "Any status")
    #expect(SessionStatusFilter.label([.interrupted, .working]) == "Working, Interrupted")
    #expect(SessionStatusFilter.label([.idle, .ended, .working]) == "3 statuses")
}

@Test func theInboxNarrowsToOneProjectOnAHost() throws {
    let rows = [try session("a", title: "Fix login", project: "web"), try session("b", title: "Rotate keys", project: "infra"), try session("c", title: "Other web", project: "web", host: "laptop")]
    let history = [HistoryRow(host: "desk", isLocal: true, dto: HistoryItemDTO(ref: "h", kind: .ended, harness: "claude", harnessId: nil, title: "Old", cwd: "/code/api", project: "api", model: nil, at: 0, pinned: false, worktree: nil, fork: nil))]
    let choices = InboxProject.choices(rows, history)
    #expect(choices == [InboxProject(host: "desk", name: "api"), InboxProject(host: "desk", name: "infra"), InboxProject(host: "desk", name: "web"), InboxProject(host: "laptop", name: "web")], "running and past, by name; one folder name on two hosts is two")
    let web = InboxProject(host: "desk", name: "web")
    #expect(rows.filter { web.holds($0) }.map(\.key) == ["a"])
    #expect(web.searchTerm(rows) == rows[0].dto.projectPath, "the index is asked by the project's path when a session knows it")
    #expect(InboxProject(host: "desk", name: "api").searchTerm(rows) == "api")
}

@Test func aNewSessionFromANarrowedInboxStartsInItsProject() throws {
    let rows = [try session("a", title: "Fix login", project: "web"), try session("b", title: "Peer", project: "infra", host: "laptop")]
    let remote = SessionRow(key: "laptop/b", host: "laptop", isLocal: false, dto: rows[1].dto)
    let history = [HistoryRow(host: "desk", isLocal: true, dto: HistoryItemDTO(ref: "h", kind: .ended, harness: "claude", harnessId: nil, title: "Old", cwd: "/code/api", project: "api", model: nil, at: 0, pinned: false, worktree: nil, fork: nil))]
    let live = [rows[0], remote]
    #expect(InboxProject(host: "desk", name: "web").place(live, history)! == ("/p/web", nil), "the project's folder, on the hub itself")
    #expect(InboxProject(host: "laptop", name: "infra").place(live, history)! == ("/p/infra", "laptop"), "a peer's project starts on the peer")
    #expect(InboxProject(host: "desk", name: "api").place(live, history)! == ("/code/api", nil), "only in History: where its conversation ran")
    #expect(InboxProject(host: "desk", name: "gone").place(live, history) == nil)
}

@Test func severalPicturesInAMessageSitInAPileUntilGridIsChosen() throws {
    let older = try JSONDecoder().decode(DevicePreferences.self, from: Data(#"{"inboxGrouping":"status"}"#.utf8))
    #expect(older.pictureLook == .stack, "a device that never chose sees the pile")
    var chosen = DevicePreferences()
    chosen.pictureLook = .grid
    let back = try JSONDecoder().decode(DevicePreferences.self, from: JSONEncoder().encode(chosen))
    #expect(back.pictureLook == .grid, "Grid is kept on this device")
    #expect(try JSONDecoder().decode(DevicePreferences.self, from: Data(#"{"pictureLook":"fan"}"#.utf8)).pictureLook == .stack, "one it doesn't know is the pile")
}

@Test func aModeOnlyARelaunchReachesStopsTheTurnOnAHostThatCan() throws {
    let preset = try JSONDecoder().decode(PresetDTO.self, from: Data(#"""
    {"id":"gemini","name":"Gemini","command":"agy","available":true,
     "modes":[{"id":"default","name":"Auto"},{"id":"yolo","name":"YOLO","dangerous":true}],
     "effort":{"levels":["low","high"]}}
    """#.utf8))
    func session(_ status: String, queued: Int = 0) throws -> SessionDTO {
        let object: [String: Any] = ["id": "%1", "uid": "s1", "name": "S", "statusSource": "screen", "project": "ah", "projectPath": "/p/ah", "status": status, "queued": queued, "command": "agy", "agent": "gemini"]
        return try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: object))
    }
    let waiting = try session("waiting")
    let launch = LaunchState(preset: preset, session: waiting)
    #expect(launch.relaunchPlan(.init(mode: "yolo"), session: waiting) == .waitUntilIdle, "an older host refuses it")
    guard case .relaunch(let change, let title, let body, let dangerous) = launch.relaunchPlan(.init(mode: "yolo"), session: waiting, stopsTurn: true) else {
        Issue.record("expected a relaunch")
        return
    }
    #expect(change == .init(mode: "yolo", interrupt: true))
    #expect(title == "Stop and Relaunch with YOLO mode?")
    #expect(body.contains("Gemini stops what it’s doing, restarts with the new setting and carries on"))
    #expect(dangerous)
    #expect(launch.relaunchPlan(.init(effort: "high"), session: waiting, stopsTurn: true) == .waitUntilIdle, "a model or effort waits for the turn")
    #expect(launch.relaunchPlan(.init(mode: "yolo"), session: try session("busy"), stopsTurn: true) != .waitUntilIdle)
    #expect(launch.relaunchPlan(.init(mode: "yolo"), session: try session("idle", queued: 1), stopsTurn: true) != .waitUntilIdle)
    guard case .relaunch(let idle, let plain, _, _) = launch.relaunchPlan(.init(mode: "yolo"), session: try session("idle"), stopsTurn: true) else {
        Issue.record("expected a relaunch")
        return
    }
    #expect(!idle.interrupt, "nothing to stop")
    #expect(plain == "Relaunch with YOLO mode?")
}

@Test func theSidebarGoesByYourLatestMessageOrTheLatestOrAsArrangedOnRequest() throws {
    func row(_ uid: String, said: Double?, role: String = "assistant", yours: Double? = nil, created: Double, order: Double? = nil, pinned: Bool = false, sends: Bool = true) throws -> SessionRow {
        var object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(try session(uid, title: uid, project: "web").dto)) as! [String: Any]
        object["activity"] = 1
        object["createdAt"] = created
        object["pinned"] = pinned
        if let order { object["order"] = order }
        if let said {
            var reply: [String: Any] = ["role": role, "text": "x", "at": said * 1000]
            if let yours { reply["userAt"] = yours * 1000 }
            object["reply"] = reply
        }
        return SessionRow(key: uid, host: "desk", isLocal: true, dto: try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: object)), hostSendsUserAt: sends)
    }
    let rows = [
        try row("old-but-yours", said: 500, yours: 400, created: 1, order: 1),
        try row("newest-answer", said: 900, yours: 100, created: 2, order: 2),
        try row("silent", said: nil, created: 600, order: 3),
        try row("pinned-quiet", said: 50, yours: 40, created: 3, order: 4, pinned: true),
        try row("said-last-by-you", said: 700, role: "user", created: 4, order: 5),
    ]
    func keys(_ order: DevicePreferences.SessionOrder, _ sort: DevicePreferences.SessionSort = .project) -> [String] {
        SessionOrdering.sections(rows, multiHost: false, sort: sort, order: order).flatMap(\.rows).map(\.key)
    }
    #expect(keys(.message) == ["pinned-quiet", "newest-answer", "said-last-by-you", "silent", "old-but-yours"], "the newest message first, pins on top; one that never spoke goes by its opening")
    #expect(keys(.yours) == ["pinned-quiet", "said-last-by-you", "old-but-yours", "newest-answer", "silent"], "when you last wrote: the host's userAt, else your message when it was the last; one you never wrote to at the end")
    #expect(keys(.manual) == ["pinned-quiet", "old-but-yours", "newest-answer", "silent", "said-last-by-you"], "as dragged")
    #expect(keys(.manual, .recent) == keys(.yours, .recent), "one list has nothing to arrange: it goes by your latest message")
    #expect(keys(.yours, .recent) == keys(.yours))
    #expect(SessionOrdering.sections(rows, multiHost: false).flatMap(\.rows).map(\.key) == keys(.manual), "without an order asked for, as before")

    // A host that doesn't send userAt is read without it, whatever an answer carries.
    let older = try row("older-host", said: 900, yours: 800, created: 5, sends: false)
    #expect(older.yourLatest == 5, "its answer was the last thing said, so there is nothing of yours to read: its opening")
    #expect(try row("sends", said: 900, yours: 800, created: 5).yourLatest == 800)
}

@Test func yourLatestMessageIsReadWhenAHostSendsItAndNothingBreaksWhenItDoesNot() throws {
    let both = try JSONDecoder().decode(SessionDTO.Reply.self, from: Data(#"{"role":"assistant","text":"done","at":9000,"userAt":4000}"#.utf8))
    #expect(both.userAt == 4000)
    let older = try JSONDecoder().decode(SessionDTO.Reply.self, from: Data(#"{"role":"assistant","text":"done","at":9000}"#.utf8))
    #expect(older.userAt == nil, "a host that predates it sends none")
    #expect(HubStore.sendsUserAt(nil) == false)
    #expect(DevicePreferences().sessionOrder == .yours, "no agent's message moves a row until you choose that")
    let saved = try JSONDecoder().decode(DevicePreferences.self, from: Data(#"{"sessionOrder":"yours","sessionSort":"recent"}"#.utf8))
    #expect(saved.sessionOrder == .yours && saved.sessionSort == .recent)
    #expect(try JSONDecoder().decode(DevicePreferences.self, from: Data(#"{"sessionOrder":"nonsense"}"#.utf8)).sessionOrder == .yours, "one this build can't read falls back to the default")
    func order(_ json: String) throws -> DevicePreferences.SessionOrder { try JSONDecoder().decode(DevicePreferences.self, from: Data(json.utf8)).sessionOrder }
    #expect(try order(#"{"sessionOrder":"message"}"#) == .yours, "what an older build wrote down unasked")
    #expect(try order(#"{"sessionOrder":"manual"}"#) == .manual)
    var chosen = DevicePreferences()
    chosen.sessionOrder = .message
    #expect(try JSONDecoder().decode(DevicePreferences.self, from: JSONEncoder().encode(chosen)).sessionOrder == .message, "chosen here, it stays")
}
