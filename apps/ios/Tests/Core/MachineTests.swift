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

// One House (docs/spec/20-one-house.md): which machine New session opens on and where, the
// agents it offers there, a start that's never made twice, and moving a session to another machine.

private let machinesJSON = #"""
[{"id":"h-box","name":"box","kind":"local","os":"linux","online":true,"lastSeenAt":null,"draining":false,"problem":null},
 {"id":"h-mac","name":"mac","kind":"runner","os":"darwin","online":true,"lastSeenAt":null,"draining":false,"problem":null,"agents":["claude","codex","shell"],"roots":["~/code","~/work"]},
 {"id":"h-nas","name":"nas","kind":"runner","os":"linux","online":false,"lastSeenAt":1790000000,"draining":false,"problem":null,"agents":["claude"],"roots":["/srv/code"]}]
"""#

private func state(_ hosts: String? = machinesJSON, version: Int? = 4, brings: Bool = false, windows: String = "[]", history: String = "[]") throws -> HubStateDTO {
    let features = version.map { #","features":{"multiHostExecution":\#($0)\#(brings ? #","moveWork":1"# : "")}"# } ?? ""
    let listed = hosts.map { #","executionHosts":\#($0)"# } ?? ""
    return try JSONDecoder().decode(HubStateDTO.self, from: Data(#"{"api":28,"hostname":"box","windows":\#(windows),"history":\#(history)\#(features)\#(listed)}"#.utf8))
}

private func machines(version: Int = 4, brings: Bool = false) throws -> Machines { try #require(Machines(state(version: version, brings: brings))) }

private func session(_ uid: String, status: String = "idle", agent: String? = "claude", host: String? = nil, online: Bool = true, path: String = "~/code/app", activity: Double = 1) -> String {
    let there = host.map { #","host":{"id":"\#($0)","name":"mac","online":\#(online),"lastSeenAt":null}"# } ?? ""
    let runs = agent.map { #","agent":"\#($0)""# } ?? ""
    return #"{"id":"@\#(uid)","uid":"\#(uid)","name":"\#(uid)","statusSource":"hook","project":"app","projectPath":"\#(path)","status":"\#(status)","activity":\#(activity)\#(runs)\#(there)}"#
}

private func row(_ json: String, isLocal: Bool = true) throws -> SessionRow {
    SessionRow(key: "k", host: isLocal ? "box" : "peer", isLocal: isLocal, dto: try JSONDecoder().decode(SessionDTO.self, from: Data(json.utf8)))
}

private func preset(_ id: String, available: Bool = true, hidden: Bool = false) throws -> PresetDTO {
    try JSONDecoder().decode(PresetDTO.self, from: JSONSerialization.data(withJSONObject: ["id": id, "name": id, "command": id == "shell" ? "" : id, "available": available, "hidden": hidden]))
}

// MARK: What the host says

@Test func theMachinesAndWhereEachSessionRunsDecode() throws {
    let windows = "[\(session("a")),\(session("b", host: "h-mac", online: false))]"
    let history = #"[{"ref":"c","kind":"ended","harness":"codex","title":"Old","host":{"id":"h-mac","name":"mac","online":true,"lastSeenAt":null}},{"ref":"d","kind":"ended","harness":"codex","title":"Here","host":null}]"#
    let state = try state(windows: windows, history: history)
    let mac = try #require(state.executionHosts?.first { $0.id == "h-mac" })
    #expect(mac.agents == ["claude", "codex", "shell"] && mac.roots == ["~/code", "~/work"])
    #expect(state.executionHosts?.first?.agents == nil, "the hub lists none")
    #expect(state.windows[0].host == nil)
    #expect(state.windows[1].host == SessionHostDTO(id: "h-mac", name: "mac", online: false))
    #expect(state.history[0].host?.name == "mac" && state.history[1].host == nil)
    // Kept in the sealed list too.
    let kept = try JSONDecoder().decode(HubStateDTO.self, from: JSONEncoder().encode(state))
    #expect(kept == state)
}

@Test func anOlderHostOrOneAloneHasNoMachinesToChooseFrom() throws {
    let older = try state(nil, version: nil, windows: "[\(session("a"))]")
    #expect(older.executionHosts == nil && older.windows[0].host == nil)
    #expect(Machines(older) == nil)
    #expect(Machines(try state("null")) == nil, "only the hub")
    #expect(Machines(try state(version: 2)) == nil, "it can't say what each can run")
    #expect(Machines(nil) == nil)
    let odd = try state(#"{"soon":true}"#)
    #expect(odd.executionHosts == nil, "a list it can't read is left out, never the state")
    let three = try machines(version: 3)
    #expect(three.all.map(\.name) == ["box", "mac", "nas"] && !three.moves)
    #expect(try machines().moves)
}

@Test func withItsMachineGoneTheresStillTheHubToChoose() throws {
    for left in [try state("null"), try state(#"[{"id":"h-box","name":"box","kind":"local","online":true}]"#)] {
        #expect(Machines(left) == nil, "with none picked, there's no choice to make")
        let last = try #require(Machines(left, chosen: "h-mac"), "the last machine left with it picked")
        #expect(last.all.map(\.name) == ["box"] && last.hub.takesSessions && last.joinedMachine("h-mac") == nil)
    }
    #expect(Machines(try state(version: 2), chosen: "h-mac") == nil)
    #expect(try Machines(state(), chosen: "h-gone") == machines(), "others are left: those, as ever")
}

@Test func aPatchReplacesAndClearsTheMachines() throws {
    var reducer = HubStateReducer()
    let whole = String(decoding: try JSONEncoder().encode(state()), as: UTF8.self)
    try reducer.apply(ServerSentEvent(name: "state", data: whole))
    #expect(reducer.state?.executionHosts?.count == 3)
    try reducer.apply(ServerSentEvent(name: "patch", data: #"{"home":"/home/me"}"#))
    #expect(reducer.state?.executionHosts?.count == 3, "left out: as it was")
    try reducer.apply(ServerSentEvent(name: "patch", data: #"{"executionHosts":[{"id":"h-mac","name":"mini","kind":"runner","online":false}]}"#))
    #expect(reducer.state?.executionHosts?.map(\.name) == ["mini"])
    try reducer.apply(ServerSentEvent(name: "patch", data: #"{"executionHosts":null}"#))
    #expect(reducer.state?.executionHosts == nil)
}

@Test func aMachineSaysWhyItTakesNoSessions() throws {
    let all = try machines()
    let mac = try #require(all.machine("h-mac")), nas = try #require(all.machine("h-nas"))
    #expect(mac.takesSessions && mac.stateWord == nil && mac.stateLine == nil)
    #expect(!nas.takesSessions && nas.stateWord == "Unavailable" && nas.stateLine == "nas is unavailable")
    let draining = ExecutionHostDTO(id: "d", name: "old", kind: "runner", online: true, draining: true)
    #expect(!draining.takesSessions && draining.stateWord == "Draining")
    #expect(all.machine(nil)?.name == "box" && all.joinedMachine("h-box") == nil && all.machine("gone") == nil)
}

// MARK: Where New session opens

@Test func itOpensOnTheMachineLastUsedWithItsFolderThere() throws {
    let all = try machines()
    let used = ProjectMachinesDTO(last: "h-mac", folders: ["h-mac": "~/work/app", "h-box": "~/code/app"])
    #expect(MachineChoice.opening("~/code/app", machines: all, project: used) == MachineChoice(machine: "h-mac", folder: "~/work/app"))
    let here = ProjectMachinesDTO(last: "h-box", folders: ["h-mac": "~/work/app", "h-box": "~/code/app"])
    #expect(MachineChoice.opening("~/code/app", machines: all, project: here) == MachineChoice(machine: nil, folder: "~/code/app"))
    #expect(MachineChoice.opening("~/work/app", machines: all, project: here) == MachineChoice(machine: nil, folder: "~/code/app"), "the other machine's path, as the hub has it")
    #expect(MachineChoice.opening("~/a", machines: all, project: nil) == MachineChoice(machine: nil, folder: "~/a"), "no answer")
    #expect(MachineChoice.opening("~/a", machines: all, project: ProjectMachinesDTO()) == MachineChoice(machine: nil, folder: "~/a"), "never started one there")
    #expect(MachineChoice.opening("~/a", machines: all, project: ProjectMachinesDTO(last: "gone")).machine == nil)
}

@Test func aMachineThatCantTakeItIsntPickedAndThatsSaid() throws {
    let all = try machines()
    let away = MachineChoice.opening("~/code/app", machines: all, project: ProjectMachinesDTO(last: "h-nas", folders: ["h-nas": "/srv/code/app"]))
    #expect(away.machine == nil && away.folder == "~/code/app")
    #expect(away.note == "nas is unavailable. This starts on box.")
    let used = ProjectMachinesDTO(last: "h-mac", folders: ["h-mac": "~/code/app"])
    let files = MachineChoice.opening("~/code/app", machines: all, project: used, holdsFiles: true)
    #expect(files.machine == nil && files.note == "Files can’t go to mac yet. This starts on box.")
    let agent = MachineChoice.opening("~/code/app", machines: all, project: used, lacks: { _ in "Gemini" })
    #expect(agent.machine == nil && agent.note == "mac doesn’t have Gemini. This starts on box.")
}

@Test func aProjectOnlySeenOnAnotherMachineOpensThere() throws {
    let all = try machines()
    let there = try row(session("w", host: "h-mac", path: "~/code/app", activity: 5))
    #expect(MachineChoice.seen("~/code/app", rows: [there]) == "h-mac")
    #expect(MachineChoice.seen("~/code/app", rows: [there, try row(session("x", path: "~/code/app"))]) == nil, "the hub has it too")
    #expect(MachineChoice.seen("~/code/other", rows: [there]) == nil)
    #expect(MachineChoice.opening("~/code/app", machines: all, project: ProjectMachinesDTO(), seenOn: "h-mac") == MachineChoice(machine: "h-mac", folder: "~/code/app"))
    #expect(MachineChoice.opening("~/code/app", machines: all, project: ProjectMachinesDTO(last: "h-box"), seenOn: "h-mac").machine == nil, "your own last start decides")
}

@Test func changingTheMachineFindsTheFolderThere() throws {
    let all = try machines()
    let mac = try #require(all.machine("h-mac"))
    #expect(MachineChoice.folder(on: mac, from: "~/code/app", folders: ["h-mac": "~/work/app"]) == "~/work/app")
    #expect(MachineChoice.folder(on: mac, from: "~/code/app", folders: [:]) == "~/code/app", "inside a folder it may start in")
    #expect(MachineChoice.folder(on: mac, from: "~/code", folders: [:]) == "~/code")
    for elsewhere in ["~/codes/app", "/home/me/code/app", "~/code/../secret", "~"] {
        #expect(MachineChoice.folder(on: mac, from: elsewhere, folders: [:]) == "~/code", "\(elsewhere)")
    }
    #expect(MachineChoice.folder(on: all.hub, from: "~/code", folders: [:]) == "~/code", "the hub has no such limit")
    // Straight back: the folder it was, not the stand-in.
    let before = MachineChoice.Before(machine: "h-box", folder: "/srv/site", became: "~/code")
    #expect(MachineChoice.folder(on: all.hub, from: "~/code", folders: [:], before: before) == "/srv/site")
    #expect(MachineChoice.folder(on: all.hub, from: "~/code/app", folders: [:], before: before) == "~/code/app", "another folder chosen since")
}

@Test func aMachineOffersTheAgentsItCanRun() throws {
    let all = [try preset("shell"), try preset("claude"), try preset("codex", available: false), try preset("gemini"), try preset("muse", hidden: true)]
    #expect(MachineChoice.presets(all, on: nil).map(\.id) == ["shell", "claude", "gemini"])
    let mac = try machines().machine("h-mac")
    #expect(MachineChoice.presets(all, on: mac).map(\.id) == ["shell", "claude", "codex"], "codex too, which the hub itself can't run")
    #expect(MachineChoice.presets(all, on: try machines().hub).map(\.id) == ["shell", "claude", "gemini"])
}

private func read(_ json: String) throws -> PresetDTO { try JSONDecoder().decode(PresetDTO.self, from: Data(json.utf8)) }
private let hubClaude = #"{"id":"claude","name":"Claude Code","command":"claude","available":true,"switchModel":"/model {model}","modelArgs":["--model"],"defaultModel":"opus","models":[{"id":"opus","name":"Opus","isDefault":true},{"id":"fable","name":"Fable"}],"effort":{"levels":["low","high","max"]},"modes":[{"id":"default","name":"Ask"},{"id":"yolo","name":"Skip Permissions","dangerous":true}]}"#
private let macClaude = #"{"id":"claude","name":"Claude Code","command":"claude","version":"2.0.0","available":true,"modelArgs":[],"defaultModel":"sonnet","models":[{"id":"sonnet","name":"Sonnet","isDefault":true},{"id":"opus","name":"Opus","efforts":["low"]}],"effort":{"levels":["low","high"]},"modes":[{"id":"default","name":"Ask"}]}"#

@Test func aMachineOffersItsOwnModelsAndModes() throws {
    let listed = #"[{"id":"h-box","name":"box","kind":"local","online":true},{"id":"h-mac","name":"mac","kind":"runner","online":true,"agents":["claude","pi","odd"],"roots":[],"presets":[\#(macClaude),{"id":"pi","name":"Pi","command":"pi","available":true,"hidden":true},{"id":"odd"},{"id":"codex","name":"Codex","command":"codex","available":false}]}]"#
    let state = try state(listed)
    let mac = try #require(state.executionHosts?.last)
    #expect(mac.presets?.list.map(\.id) == ["claude", "pi", "codex"], "one that can't be read is left out alone")
    let offered = MachineChoice.presets([try read(hubClaude), try preset("muse")], on: mac)
    #expect(offered.map(\.id) == ["claude"], "not one hidden, nor one that isn't installed")
    let claude = try #require(offered.first)
    #expect(claude.models?.map(\.id) == ["sonnet", "opus"] && claude.modes?.count == 1 && claude.defaultModel == "sonnet" && claude.version == "2.0.0")
    #expect(claude.switchModel == "/model {model}", "switched as the hub switches it")
    #expect(try JSONDecoder().decode(HubStateDTO.self, from: JSONEncoder().encode(state)) == state, "kept in the sealed list")
}

@Test func whatWasChosenGoesAlongToAMachineThatHasIt() throws {
    let here = try read(hubClaude), there = try read(macClaude)
    func fit(_ mode: String, _ model: String?, _ effort: String?) -> (mode: String, model: String?, effort: String?, lacks: [String]) {
        LaunchState.fitting(mode: mode, model: model, effort: effort, before: here, preset: there, hub: here)
    }
    let gone = fit("yolo", "fable", "max")
    #expect(gone.mode == "default" && gone.model == "sonnet" && gone.effort == nil && gone.lacks == ["Skip Permissions", "Fable", "max effort"])
    let ours = fit("default", "opus", nil)
    #expect(ours.model == "sonnet" && ours.lacks.isEmpty, "the hub's own default gives way to the one there")
    let typed = fit("default", "claude-opus-9-exact", "high")
    #expect(typed.model == "claude-opus-9-exact" && typed.effort == "high" && typed.lacks.isEmpty)
    let back = LaunchState.fitting(mode: "default", model: "opus", effort: "low", before: there, preset: here, hub: here)
    #expect(back.model == "opus" && back.effort == "low" && back.lacks.isEmpty)
    #expect(MachineChoice.lackingNote("Claude Code", on: "mac", lacks: gone.lacks) == "Claude Code on mac doesn’t have Skip Permissions or Fable or max effort: its own default is used.")
    #expect(MachineChoice.lackingNote("Claude Code", on: "mac", lacks: []) == nil)
    // Remembered from the hub's list, it isn't a model typed by hand there.
    let memory = LaunchState.remembering(nil, mode: "default", model: "fable", effort: nil)
    #expect(LaunchState.remembered(memory, preset: there, hub: here).model == "sonnet")
    #expect(LaunchState.remembered(memory, preset: here).model == "fable")
}

// MARK: Starting once

@Test func aStartOnAMachineIsNamedAndAskedAgainByTheSameName() throws {
    var attempt = LaunchAttempt()
    var made = 0
    let fresh = { made += 1; return "id-\(made)" }
    var here = NewSessionRequest(preset: "claude", cwd: "~/a", session: "main", label: "")
    let plain = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(attempt.name(here, fresh: fresh))) as? [String: Any])
    #expect(plain["placement"] == nil && plain["requestId"] as? String == "id-1", "on the hub itself too")
    attempt.ended(.transport("timed out"))
    #expect(attempt.name(here, fresh: fresh).requestId == "id-1")
    attempt.ended(nil)
    made = 0

    here.placement = .init(hostId: "h-mac")
    let first = attempt.name(here, fresh: fresh)
    #expect(first.requestId == "id-1")
    let body = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(first)) as? [String: Any])
    #expect((body["placement"] as? [String: String]) == ["hostId": "h-mac"] && body["requestId"] as? String == "id-1")

    attempt.ended(.server(status: 504, message: "mac stopped answering"))
    #expect(attempt.name(here, fresh: fresh).requestId == "id-1", "it may have started: the same one")
    attempt.ended(.transport("timed out"))
    #expect(attempt.name(here, fresh: fresh).requestId == "id-1")
    var other = here
    other.cwd = "~/b"
    #expect(attempt.name(other, fresh: fresh).requestId == "id-2", "another start")
    attempt.ended(.server(status: 503, message: "mac is unavailable. Nothing was started."))
    #expect(attempt.name(other, fresh: fresh).requestId == "id-3", "it was refused: a new one")
    attempt.ended(nil)
    #expect(attempt.unsettled == nil)
}

@Test func aStartThatMayHaveHappenedIsntCalledFailed() {
    let slow = APIError.server(status: 504, message: "mac stopped answering while starting this.")
    #expect(LaunchAttempt.words(.conflict("no"), once: false) == "Couldn’t start it: no")
    #expect(LaunchAttempt.words(slow, once: false) == "Couldn’t start it: mac stopped answering while starting this.", "a host that may start a second one")
    #expect(LaunchAttempt.words(.conflict("mac is draining"), once: true) == "Couldn’t start it: mac is draining")
    #expect(LaunchAttempt.words(slow, once: true) == "mac stopped answering while starting this.")
    #expect(LaunchAttempt.words(.transport("The request timed out."), once: true).hasSuffix("sending again won’t start a second one."))
}

@Test func aHostSaysWhetherItJoinsAStartAskedTwice() throws {
    func joins(_ features: String, named: Bool = true, machine: Bool = false) throws -> Bool {
        let state = try JSONDecoder().decode(HubStateDTO.self, from: Data(#"{"api":28,"hostname":"box","windows":[],"history":[],"features":{\#(features)}}"#.utf8))
        var request = NewSessionRequest(preset: "claude", cwd: "~/a", session: "", label: "")
        if named { request.requestId = "id-1" }
        if machine { request.placement = .init(hostId: "h-mac") }
        return HubStore.joins(request, state)
    }
    let setup = #""checkoutSetup":1"#
    let older = try joins(""), joined = try joins(setup), nameless = try joins(setup, named: false), there = try joins("", machine: true)
    #expect(!older, "it may start a second one")
    #expect(joined)
    #expect(!nameless)
    #expect(there, "a joined machine's always was")
}

/// A hub that may or may not have started what it was asked to: the starts it was asked for.
private final class Starts: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var asked: [String?] = []
    var ids: [String?] { lock.withLock { asked } }
    var status = 504

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        func answer(_ status: Int, _ body: String) -> (Data, HTTPURLResponse) {
            (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
        }
        guard request.url?.path == "/api/windows", request.httpMethod == "POST" else { return answer(404, #"{"error":"not found"}"#) }
        let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        lock.withLock { asked.append(body?["requestId"] as? String) }
        return status == 201 ? answer(201, #"{"id":"@9","uid":"new\#(ids.count)"}"#) : answer(status, #"{"error":"mac stopped answering while starting this.","code":"launch_uncertain"}"#)
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw APIError.transport("no stream") }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

@MainActor
@Test func aNewShellPressedAgainAsksAboutTheSameOne() async throws {
    let host = Starts(), origin = "https://box.example.ts.net"
    let services = AppServices(
        database: try AppDatabase(directory: testFolder.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(),
        transport: host, device: DeviceDescriptor(name: "Mac", client: DeviceDescriptor.newClientID()), allowLoopback: true)
    try services.accounts.save(Account(origin: origin, hostname: "box", deviceId: "d", label: "Mac", enrolledAt: 1, lastUsedAt: 1))
    try services.vault.save(NativeCredential(token: "t", sessionId: "s", deviceId: "d", expiresAt: 4e12, idleHours: 24), origin: origin)
    let scene = SceneModel(sceneID: "shells", app: AppModel(services: services))
    let there = try state(windows: "[\(session("b", host: "h-mac"))]")
    try #require(scene.hub).useCache(HubStore.StateCache(load: { there }, store: { _ in }))
    scene.workspace.splitFrom("b", .horizontal)

    await scene.newShell(into: [.second])
    await scene.newShell(into: [.second])
    #expect(host.ids.count == 2 && host.ids[0] != nil && host.ids[0] == host.ids[1], "nobody knows what came of the first: not a second shell")
    await scene.newShell(into: [.first])
    #expect(host.ids[2] != host.ids[0], "another pane's is another shell")
    host.status = 201
    await scene.newShell(into: [.second])
    #expect(host.ids[3] == host.ids[0] && scene.workspace.focusedKey == "new4")
    await scene.newShell(into: [.second])
    #expect(host.ids[4] != host.ids[0], "that one's open: the next is a new one")
}

// MARK: Rows

@Test func aRowSaysItsMachineAndWhenItsAway() throws {
    let here = try row(session("a")), there = try row(session("b", host: "h-mac")), away = try row(session("c", host: "h-mac", online: false))
    #expect(here.place(multiHost: false) == nil && here.place(multiHost: true) == "box")
    #expect(there.place(multiHost: false) == "mac" && there.place(multiHost: true) == "mac")
    #expect(!here.unavailable && !there.unavailable && away.unavailable)
}

// MARK: Moving

@Test func onlySomeSessionsCanMove() throws {
    let all = try machines()
    #expect(MoveRules.offered(try row(session("a")), machines: all))
    #expect(MoveRules.offered(try row(session("a", host: "h-mac")), machines: all), "and back to the hub")
    #expect(!MoveRules.offered(try row(session("a", host: "h-mac", online: false)), machines: all), "its machine isn't there to take it from")
    #expect(!MoveRules.offered(try row(session("a", agent: "gemini")), machines: all))
    #expect(!MoveRules.offered(try row(session("a", agent: nil)), machines: all), "a shell")
    #expect(!MoveRules.offered(try row(session("a"), isLocal: false), machines: all), "a peer's")
    #expect(!MoveRules.offered(try row(session("a")), machines: try machines(version: 3)), "a host that can't move one")
    #expect(!MoveRules.offered(try row(session("a")), machines: nil))

    func past(_ kind: String, harness: String = "codex") throws -> HistoryRow {
        HistoryRow(host: "box", isLocal: true, dto: try JSONDecoder().decode(HistoryItemDTO.self, from: Data(#"{"ref":"c","kind":"\#(kind)","harness":"\#(harness)","title":"Old"}"#.utf8)))
    }
    #expect(MoveRules.offered(try past("ended"), machines: all))
    #expect(!MoveRules.offered(try past("saved"), machines: all), "never a session of ah's")
    #expect(!MoveRules.offered(try past("ended", harness: "shell"), machines: all))
}

/// Open on another device, or behind the sheet: it's on neither machine for a while, and was called ended.
@MainActor @Test func aSessionOnItsWaySaysWhereToAndOffersNothing() throws {
    let hub = HubStore(api: APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: MovingHost(), credentials: AccountCredentials(token: nil, onRejected: {}), device: DeviceDescriptor(name: "iPad", client: "c")))
    func says(_ state: HubStateDTO) { hub.useCache(HubStore.StateCache(load: { state }, store: { _ in })) }
    let page = SessionModel(key: "s", hub: hub, outbox: Outbox(), surface: .gui)
    func past(_ moving: String) -> String { #"[{"ref":"s","kind":"ended","harness":"claude","title":"Users latency"\#(moving)}]"# }
    func box() -> String { ComposerModel.placeholder(isShell: false, working: false, queued: 0, touchOnly: true, agent: "Claude Code", ended: !page.isLive, onItsWay: page.onItsWay) }

    says(try state(windows: "[\(session("s"))]"))
    #expect(page.isLive && page.onItsWay == nil)

    says(try state(history: past(#","moving":{"to":"studio"}"#)))
    #expect(page.onItsWay == "Moving to studio…" && box() == "Moving to studio…")
    let row = try #require(page.history)
    #expect(!MoveRules.offered(row, machines: try machines()), "nor moved twice")
    #expect(try JSONDecoder().decode(HistoryItemDTO.self, from: JSONEncoder().encode(row.dto)).moving?.to == "studio", "kept in the sealed list too")

    // There, or back where it was: gone by itself. One that had ended has ended.
    says(try state(windows: "[\(session("s", host: "h-mac"))]"))
    #expect(page.isLive && page.onItsWay == nil)
    for ended in ["", #","moving":null"#] {
        says(try state(history: past(ended)))
        #expect(page.onItsWay == nil && box() == "Message to resume" && page.history != nil)
    }
}

@Test func aSessionAtWorkWaitsToMove() {
    #expect(MoveRules.wait(.busy) != nil && MoveRules.wait(.waiting) != nil)
    #expect(MoveRules.wait(.idle) == nil && MoveRules.wait(.attention) == nil && MoveRules.wait(nil) == nil)
}

/// A host that previews and makes moves, and answers for a joined machine's folders.
private final class MovingHost: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private(set) var requests: [(line: String, body: [String: Any])] = []
    var cwd: Any = "~/code/app"
    var requirements: [[String: Any]] = [["code": "dirty", "blocking": false, "message": "2 files aren’t committed. They stay behind."]]
    var refuse: (status: Int, message: String)?
    /// Something else to know turns up as it's moved, as on a host with `moveAccepted`.
    var turnsUp: [String: Any]?
    var lost = false
    /// The names in its unfinished work that look like secrets; nil: a host that doesn't bring work.
    var secrets: [String]?

    var bodies: [[String: Any]] { lock.withLock { requests.map(\.body) } }
    var lines: [String] { lock.withLock { requests.map(\.line) } }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        let path = request.url!.path
        lock.withLock { requests.append(("\(request.httpMethod ?? "GET") \(path)\(request.url!.query.map { "?\($0)" } ?? "")", body)) }
        func ok(_ object: Any, status: Int = 200) -> (Data, HTTPURLResponse) {
            (try! JSONSerialization.data(withJSONObject: object), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
        }
        if path.hasSuffix("/projects") { return ok(["~/code/app"]) }
        if path.hasSuffix("/dir") { return ok(["state": "dir", "root": "~/code", "git": true, "hasHead": true]) }
        if path.hasSuffix("/list") { return ok(["path": "~/code", "parent": NSNull(), "entries": [], "roots": ["~/code"]]) }
        if path.hasSuffix("/complete") { return ok(["a.md"]) }
        if path.hasSuffix("/last") { return ok(["last": "h-mac", "folders": ["h-mac": "~/work/app"]]) }
        let to = body["hostId"] as? String ?? ""
        if body["preview"] as? Bool == true {
            var plan: [String: Any] = ["ok": !requirements.contains { $0["blocking"] as? Bool == true }, "hostId": to, "host": "mac", "cwd": body["cwd"] ?? cwd, "requirements": requirements]
            if let secrets {
                if body["bring"] != nil, body["cwd"] == nil {
                    plan["work"] = ["goes": "2 files go.", "stays": "A copy stays.", "secrets": secrets.map { ["path": $0, "in": "file"] }, "tick": true]
                } else {
                    plan["goes"] = "Only the conversation goes."
                    plan["stays"] = "2 changes stay."
                }
            }
            return ok(plan)
        }
        if lost { throw URLError(.timedOut) }
        if let new = turnsUp {
            turnsUp = nil
            requirements.append(new)
            return ok(["error": "Confirm first: \(new["message"]!)", "code": "needs_confirmation", "requirements": requirements], status: 409)
        }
        if let refuse { return ok(["error": refuse.message, "code": "session_busy"], status: refuse.status) }
        return ok(["uid": "u1", "hostId": to, "cwd": "~/code/app", "resumed": true, "id": "@900001"])
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { fatalError("not used") }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

private func client(_ host: MovingHost) -> APIClient {
    APIClient(origin: URL(string: "https://box.tail.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c"))
}

@Test func aJoinedMachinesFoldersAreAskedOfTheHubByItsId() async throws {
    let host = MovingHost()
    let api = client(host)
    #expect(try await api.projectMachines(cwd: "~/code/app") == ProjectMachinesDTO(last: "h-mac", folders: ["h-mac": "~/work/app"]))
    #expect(try await api.projects(on: "h-mac") == ["~/code/app"])
    #expect(try await api.dir("~/code", on: "h-mac").root == "~/code")
    #expect(try await api.list(path: nil, hidden: true, on: "h-mac").path == "~/code")
    #expect(try await api.folderFiles("~/code", query: "a", on: "h-mac") == ["a.md"])
    _ = try await api.projects(on: nil)
    #expect(host.lines == [
        "GET /api/hosts/last?cwd=~/code/app", "GET /api/hosts/h-mac/projects", "GET /api/hosts/h-mac/dir?path=~/code",
        "GET /api/hosts/h-mac/list?hidden=1", "GET /api/hosts/h-mac/complete?dir=~/code&q=a", "GET /api/projects",
    ])
}

@MainActor
@Test func aMoveIsPreviewedThenMadeWithWhatWasShownAccepted() async throws {
    let host = MovingHost()
    let move = MoveModel(uid: "u1", agent: "codex", from: nil, machines: try machines(), api: client(host), door: .open)
    #expect(move.destinations.map(\.name) == ["mac", "nas"], "not where it is")
    #expect(move.destination == "h-mac")
    #expect(!move.canMove, "not before the host has said what it does")
    await move.refresh()
    #expect(host.lines == ["POST /api/sessions/u1/move"])
    #expect(host.bodies[0]["preview"] as? Bool == true && host.bodies[0]["hostId"] as? String == "h-mac" && host.bodies[0]["cwd"] == nil)
    #expect(move.plan?.cwd == "~/code/app" && move.plan?.requirements.first?.message.hasPrefix("2 files") == true)
    #expect(move.canMove)

    move.folder = "~/work/app"
    #expect(move.plan == nil && !move.canMove, "another folder: asked again")
    await move.refresh()
    let moved = await move.move()
    #expect(moved?.uid == "u1" && moved?.resumed == true)
    let sent = try #require(host.bodies.last)
    #expect(sent["preview"] == nil && sent["cwd"] as? String == "~/work/app" && sent["acceptWarnings"] as? Bool == true)
    #expect(sent["accepted"] == nil, "an older host gives them no marks")
}

/// Accepted is what was on screen: what turns up on the way is shown and asked for anew, and never
/// accepted by a tap that was meant for the list before it.
@MainActor
@Test func aMoveAcceptsTheWarningsThatWereShownAndNoOther() async throws {
    let host = MovingHost()
    host.requirements = [["code": "uncommitted_changes", "blocking": false, "message": "2 files stay behind.", "state": "uncommitted_changes:aa"]]
    let move = MoveModel(uid: "u1", agent: "codex", from: nil, machines: try machines(), api: client(host), settle: .milliseconds(60), door: .open)
    await move.refresh()
    host.turnsUp = ["code": "commit_differs", "blocking": false, "message": "app here is a commit behind.", "state": "commit_differs:bb"]
    #expect(await move.move() == nil)
    #expect(host.bodies[1]["accepted"] as? [String] == ["uncommitted_changes:aa"])
    #expect(host.bodies.count == 3 && host.bodies[2]["preview"] as? Bool == true, "asked what it would do now, and not moved")
    #expect(move.asksAgain && move.moveError == "Confirm first: app here is a commit behind.")
    #expect(move.plan?.requirements.map(\.code) == ["uncommitted_changes", "commit_differs"])

    #expect(!move.canMove, "the second of two quick taps")
    #expect(await move.move() == nil && host.bodies.count == 3)
    try await comes("the list has been up for its moment") { !move.settling }
    #expect(await move.move()?.uid == "u1")
    #expect(host.bodies[3]["accepted"] as? [String] == ["uncommitted_changes:aa", "commit_differs:bb"])
    #expect(!move.asksAgain && move.moveError == nil)
}

/// What it does can change under a finger that is on its way to Move.
@MainActor
@Test func aPressThatCameBeforeItsPlanMovesNothing() async throws {
    let host = MovingHost()
    let move = MoveModel(uid: "u1", agent: "codex", from: nil, machines: try machines(), api: client(host))
    await move.refresh()
    #expect(move.list == 1)
    let now = ProcessInfo.processInfo.systemUptime
    _ = move.door.asks("1")
    #expect(await move.move() == nil && host.bodies.count == 1, "not on screen yet")
    move.door.drawn(at: now)
    #expect(await move.move() == nil && host.bodies.count == 1, "nor for a moment")
    await move.refresh()
    #expect(move.list == 1, "the same again is the same list")
    move.folder = "~/work/app"
    await move.refresh()
    #expect(move.list == 2)
    _ = move.door.asks("2")
    move.door.drawn(at: now - 5)
    #expect(await move.move()?.uid == "u1")
}

/// Once it's gone the sheet only has to close: it doesn't show its form again meanwhile, nor that
/// the session, at work on the other machine by then, can't be moved.
@MainActor
@Test func aMoveThatWentIsOverWithoutAskingAgain() async throws {
    let host = MovingHost()
    let move = MoveModel(uid: "u1", agent: "codex", from: nil, machines: try machines(), api: client(host), door: .open)
    await move.refresh()
    #expect(await move.move() != nil)
    #expect(move.moving && !move.canMove, "still what's on screen as it closes")
    await move.refresh()
    #expect(await move.move() == nil && host.bodies.count == 2, "and nothing more is asked")

    // One that didn't go can be tried again.
    host.refuse = (409, "It’s working.")
    let again = MoveModel(uid: "u1", agent: "codex", from: nil, machines: try machines(), api: client(host), door: .open)
    await again.refresh()
    #expect(await again.move() == nil && !again.moving && again.canMove)
}

private func ticked(_ body: [String: Any]?) -> [String]? { (body?["bring"] as? [String: Any])?["secrets"] as? [String] }

/// Its unfinished work goes unless you say not, and of what looks like a secret in it only what you
/// ticked: nothing goes by a plan that was made for another answer.
@MainActor
@Test func aMoveBringsUnfinishedWorkAndOnlyTheSecretsTicked() async throws {
    let host = MovingHost()
    host.secrets = ["deploy.pem", "old.key"]
    host.requirements = [["code": "work_travels", "blocking": false, "message": "2 files go with it.", "state": "work_travels:aa", "told": true]]
    let move = MoveModel(uid: "u1", agent: "codex", from: nil, machines: try machines(brings: true), api: client(host), door: .open)
    #expect(move.source == "box" && !move.offersWork, "not before there's known to be any")
    await move.refresh()
    #expect(ticked(host.bodies[0]) == [], "asked for, and no secret from the start")
    #expect(move.offersWork && move.canMove && move.plan?.short?.goes == "2 files go." && move.plan?.untold.isEmpty == true)

    let secrets = try #require(move.plan?.work?.secrets)
    move.tick(secrets[0], true)
    #expect(move.plan != nil && !move.canMove, "still on screen, and nothing goes by it")
    #expect(await move.move() == nil && host.bodies.count == 1)
    await move.refresh()
    #expect(ticked(host.bodies[1]) == ["deploy.pem"] && move.canMove)

    move.bring = false
    #expect(!move.canMove)
    await move.refresh()
    #expect(host.bodies[2]["bring"] == nil, "said not to: its work isn't asked for")
    #expect(move.offersWork && move.canMove && move.plan?.short?.stays == "2 changes stay.", "it can still be turned on")

    move.bring = true
    // One that's gone meanwhile isn't ticked any more, and the plan is asked for again without it.
    host.secrets = ["old.key"]
    await move.refresh()
    #expect(move.ticked.isEmpty && !move.canMove)
    await move.refresh()
    #expect(await move.move()?.uid == "u1")
    #expect(ticked(host.bodies.last) == [] && host.bodies.last?["preview"] == nil && host.bodies.last?["accepted"] as? [String] == ["work_travels:aa"])
}

/// What the two sentences don't say, as a secret in a commit that goes along, needs its own yes,
/// and a yes to one plan isn't a yes to the next.
@MainActor
@Test func whatTheSentencesDontSayIsAgreedToByItself() async throws {
    let host = MovingHost()
    host.secrets = []
    host.requirements = [["code": "secrets_committed", "blocking": false, "message": "Commits have what looks like a secret in old.key.", "state": "secrets_committed:aa"]]
    let move = MoveModel(uid: "u1", agent: "codex", from: nil, machines: try machines(brings: true), api: client(host), settle: .milliseconds(1), door: .open)
    await move.refresh()
    #expect(move.plan?.asks == true && !move.canMove)
    #expect(await move.move() == nil && host.bodies.count == 1)
    move.agreed = true
    #expect(move.canMove)
    host.turnsUp = ["code": "work_shared", "blocking": false, "message": "b works in the same folder.", "state": "work_shared:bb"]
    #expect(await move.move() == nil && move.asksAgain)
    try await comes("the list has been up for its moment") { !move.settling }
    #expect(!move.agreed && !move.canMove, "another plan: asked anew")
    move.agreed = true
    #expect(await move.move()?.uid == "u1")
    #expect(host.bodies.last?["accepted"] as? [String] == ["secrets_committed:aa", "work_shared:bb"])
}

/// A folder of your own takes no work, and a host from before it is never asked to.
@MainActor
@Test func workIsOfferedOnlyWhereItCanGo() async throws {
    let host = MovingHost()
    host.secrets = []
    let move = MoveModel(uid: "u1", agent: "codex", from: nil, machines: try machines(brings: true), api: client(host), door: .open)
    await move.refresh()
    #expect(move.offersWork)
    move.folder = "~/work/app"
    await move.refresh()
    #expect(!move.offersWork && move.plan?.short?.goes == "Only the conversation goes.")
    move.folder = nil
    await move.refresh()
    #expect(move.offersWork)

    let older = MovingHost()
    let plain = MoveModel(uid: "u1", agent: "codex", from: nil, machines: try machines(), api: client(older), door: .open)
    await plain.refresh()
    #expect(older.bodies[0]["bring"] == nil && !plain.offersWork && plain.plan?.short == nil && plain.plan?.untold.count == 1)
    #expect(await plain.move() != nil && older.bodies[1]["bring"] == nil)
}

@Test func aSecretsNameHidesNothing() {
    #expect(MovePlanDTO.Work.Secret(path: "deploy/kéy 日本.pem").shown == "deploy/kéy 日本.pem")
    #expect(MovePlanDTO.Work.Secret(path: "a\u{202E}mep.txt\n\u{200B}").shown == "a\u{FFFD}mep.txt\u{FFFD}\u{FFFD}")
}

@MainActor
@Test func aMoveWithSomethingInTheWayOrNoFolderCantGo() async throws {
    let host = MovingHost()
    host.requirements = [["code": "no_agent", "blocking": true, "message": "mac doesn’t have Codex."]]
    let move = MoveModel(uid: "u1", agent: "codex", from: nil, machines: try machines(), api: client(host), door: .open)
    await move.refresh()
    #expect(!move.canMove)
    #expect(await move.move() == nil && host.bodies.count == 1, "nothing was asked")
    host.requirements = []
    host.cwd = NSNull()
    await move.refresh()
    #expect(move.plan?.cwd == nil && !move.canMove, "a folder has to be chosen")
}

@MainActor
@Test func aRefusedMoveSaysWhyAndAsksAgainWhatItWouldDo() async throws {
    let host = MovingHost()
    host.refuse = (409, "it’s working: wait until it’s done, or stop it, then move it")
    let move = MoveModel(uid: "u1", agent: "claude", from: "h-mac", machines: try machines(), api: client(host), door: .open)
    #expect(move.destinations.map(\.name) == ["box", "nas"] && move.destination == "h-box")
    await move.refresh()
    #expect(await move.move() == nil)
    #expect(move.moveError == "it’s working: wait until it’s done, or stop it, then move it")
    #expect(host.bodies.last?["preview"] as? Bool == true)
    #expect(move.canMove && !move.moving, "it can be tried again")
}

/// The move may well have gone: a new preview would only say it's there already, so what was
/// shown stands and the same move is asked for again.
@MainActor
@Test func aMoveWhoseAnswerIsLostIsAskedForAgain() async throws {
    let host = MovingHost()
    let move = MoveModel(uid: "u1", agent: "claude", from: nil, machines: try machines(), api: client(host), door: .open)
    await move.refresh()
    host.lost = true
    #expect(await move.move() == nil)
    #expect(move.moveError?.hasSuffix("trying again is safe.") == true && move.canMove)
    #expect(host.bodies.last?["preview"] == nil, "no second preview")
    #expect(move.arrived(on: "h-mac") && !move.arrived(on: "h-box") && !move.arrived(on: nil), "its row says when it got there")
    host.lost = false
    #expect(await move.move()?.hostId == "h-mac")
}
