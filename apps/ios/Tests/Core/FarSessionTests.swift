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

// A session on another machine of a House (docs/spec/20-one-house.md): what works for it by what
// the host carries (`multiHostExecution` 5, 6, 7), its files on its own machine and never taken
// for the host's, and the pages that can be about another machine.

private let mac = SessionHostDTO(id: "h-mac", name: "mac", online: true)
private let nas = SessionHostDTO(id: "h-nas", name: "nas", online: true)

/// A House of box (the hub), mac and nas; `far` runs on mac, `here` on box.
private func house(_ version: Int) throws -> HubStateDTO {
    let there = #","host":{"id":"h-mac","name":"mac","online":true,"lastSeenAt":null}"#
    func window(_ uid: String, _ host: String = "") -> String {
        #"{"id":"@\#(uid)","uid":"\#(uid)","name":"\#(uid)","title":"\#(uid)","statusSource":"hook","project":"app","projectPath":"~/code/\#(uid)","status":"idle","activity":1,"agent":"claude","feed":"claude","branch":"main","space":"App"\#(host)}"#
    }
    func past(_ ref: String, _ host: String = "") -> String {
        #"{"ref":"\#(ref)","kind":"ended","harness":"codex","title":"\#(ref)","cwd":"~/old/\#(ref)","project":"old"\#(host)}"#
    }
    let machines = #"[{"id":"h-box","name":"box","kind":"local","online":true},{"id":"h-mac","name":"mac","kind":"runner","online":true,"agents":["claude"],"roots":["~/code"]},{"id":"h-nas","name":"nas","kind":"runner","online":false,"agents":["claude"]}]"#
    let json = #"{"api":28,"hostname":"box","windows":[\#(window("far", there)),\#(window("here"))],"history":[\#(past("old-far", there)),\#(past("old-here"))],"presets":[{"id":"claude","name":"Claude Code","command":"claude","available":false},{"id":"codex","name":"Codex","command":"codex","available":true}],"features":{"multiHostExecution":\#(version)},"executionHosts":\#(machines)}"#
    return try JSONDecoder().decode(HubStateDTO.self, from: Data(json.utf8))
}

/// A host that takes uploads and gives files back, counting what it was asked and for which machine.
private final class FileHouse: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var asked: [String] = []
    var lines: [String] { lock.withLock { asked } }
    /// Uploads that are refused, by the machine they're for.
    var refused: Set<String> = []
    /// What's on each machine ("-" the host itself); nil: whatever is asked for.
    var files: [String: Set<String>]?
    /// Machines that don't answer about their files.
    var away: Set<String> = []
    var draft: String?
    /// What its live stream says.
    var live: String?
    /// What each of its machines announces, by id.
    var announces: [String: [String: Int]] = [:]

    private func take(_ request: URLRequest) -> (path: String, query: [String: String]) {
        let parts = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)!
        let query = Dictionary((parts.queryItems ?? []).map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { a, _ in a })
        lock.withLock { asked.append("\(request.httpMethod ?? "GET") \(parts.path) \(query["host"] ?? "-") \(query["name"] ?? query["path"] ?? "")") }
        return (parts.path, query)
    }
    private func answer(_ request: URLRequest, _ status: Int, _ body: String) -> (Data, HTTPURLResponse) {
        (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (path, query) = take(request)
        switch path {
        case "/api/upload":
            let machine = query["host"] ?? "box"
            if refused.contains(machine) { return answer(request, 503, #"{"error":"mac isn’t connected","code":"host_unavailable"}"#) }
            return answer(request, 201, #"{"path":"/\#(machine)/.cache/ah/uploads/\#(query["name"] ?? "")","bytes":3}"#)
        case "/api/hosts":
            let hosts = announces.keys.sorted().map { id in
                ["id": id, "name": id, "kind": "runner", "online": true, "features": announces[id] ?? [:]] as [String: Any]
            }
            return answer(request, 200, String(decoding: try JSONSerialization.data(withJSONObject: ["hosts": hosts]), as: UTF8.self))
        case "/api/worktrees": return answer(request, 200, "[]")
        case "/api/prompts": return answer(request, 200, "[]")
        case let p where p.hasSuffix("/send"): return answer(request, 200, #"{"outcome":"delivered","windowId":"@1","resumed":false,"queued":0}"#)
        case let p where p.hasSuffix("/draft"): 
            guard let draft, request.httpMethod == "GET" else { return answer(request, 200, #"{"draft":null}"#) }
            return answer(request, 200, #"{"draft":{"text":"\#(draft)","device":"iPhone","client":"other","at":1}}"#)
        default: return answer(request, 404, #"{"error":"not found"}"#)
        }
    }
    func upload(for request: URLRequest, body: UploadBody, progress: @escaping @Sendable (Double) -> Void) async throws -> (Data, HTTPURLResponse) { try await data(for: request) }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) {
        let (_, query) = take(request), machine = query["host"] ?? "-"
        let status = away.contains(machine) ? 503 : files.map { $0[machine]?.contains(query["path"] ?? "") == true } ?? true ? 200 : 404
        if let live, request.url?.path == "/api/events" {
            let ok = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
            return (ok, AsyncThrowingStream { $0.yield(Data("event: state\ndata: \(live)\n\n".utf8)) })
        }
        let ok = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
        return (ok, AsyncThrowingStream { $0.yield(Data((status == 200 ? "abc" : #"{"error":"no"}"#).utf8)); $0.finish() })
    }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

private func client(_ host: FileHouse = FileHouse()) -> APIClient {
    APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPad", client: "c"))
}

@MainActor
private func hub(_ version: Int, host: FileHouse = FileHouse()) throws -> HubStore {
    let hub = HubStore(api: client(host))
    let state = try house(version)
    hub.useCache(HubStore.StateCache(load: { state }, store: { _ in }))
    return hub
}

@MainActor
private func session(_ key: String, _ hub: HubStore) -> SessionModel { SessionModel(key: key, hub: hub, outbox: Outbox(), surface: .gui) }

@MainActor
private func settle(_ done: () -> Bool) async throws {
    for _ in 0..<400 where !done() { try await Task.sleep(for: .milliseconds(5)) }
}

// MARK: What works

@Test func whatWorksOnAnotherMachineIsWhatTheHostCarries() throws {
    let four = MachineReach(mac, on: try house(4)), five = MachineReach(mac, on: try house(5)), six = MachineReach(mac, on: try house(6))
    #expect(!four.actions && !four.files && !four.isHere)
    #expect(five.actions && !five.files)
    #expect(six.actions && six.files && !six.isHere && !six.reviews, "a host that can't tell which clone of its own a session there works in")
    #expect(four.noFiles == "Files can’t go to mac yet" && six.noFiles == nil)
    #expect(MachineReach(mac, on: try house(9)).reviews, "and one that can")
    // The host's own work as ever, on any version.
    for version in [1, 4, 7, 9] { #expect(MachineReach(nil, on: try house(version)) == .here) }
    #expect(MachineReach.here.actions && MachineReach.here.files && MachineReach.here.isHere)
    #expect(!MachineReach.unknown.actions && !MachineReach.unknown.files && !MachineReach.unknown.isHere)
}

@Test func aPanelIsThereWhenTheHostCanShowIt() throws {
    func panels(_ reach: MachineReach) -> Set<SceneSnapshot.Panel> { Set(SceneSnapshot.Panel.allCases.filter { $0.works(reach) }) }
    let all = Set(SceneSnapshot.Panel.allCases)
    #expect(panels(.here) == all)
    #expect(panels(MachineReach(mac, on: try house(4))) == [.inbox, .diff, .queue])
    #expect(panels(MachineReach(mac, on: try house(5))) == all.subtracting([.files, .stack]))
    #expect(panels(MachineReach(mac, on: try house(6))) == all.subtracting([.stack]))
    #expect(panels(MachineReach(mac, on: try house(9))) == all)
}

@MainActor
@Test func aSessionKnowsItsMachineAndDropsAPanelItCantShow() throws {
    let older = session("far", try hub(4))
    #expect(older.reach.machine?.id == "h-mac" && older.composer.machine == "h-mac")
    older.panel = .snapshots
    #expect(older.panel == nil, "a window restored with one opens without it")
    older.panel = .diff
    #expect(older.panel == .diff)
    let newer = session("far", try hub(6))
    newer.panel = .files
    #expect(newer.panel == .files && newer.filesAPI.machine == "h-mac")
    let here = session("here", try hub(4))
    here.panel = .snapshots
    #expect(here.panel == .snapshots && here.reach == .here && here.filesAPI.machine == nil)
    // An ended one too, from its record.
    #expect(session("old-far", try hub(5)).reach.actions)
    #expect(session("old-far", try hub(4)).reach.machine?.name == "mac")
}

@Test func withoutARestartOnlyWhatChangesLiveIsOffered() throws {
    func preset(_ extra: String) throws -> PresetDTO {
        try JSONDecoder().decode(PresetDTO.self, from: Data(#"{"id":"claude","name":"Claude","command":"claude","available":true,"models":[{"id":"fable","name":"Fable"},{"id":"opus","name":"Opus"}],"effort":{"levels":["low","high"]},"modes":[{"id":"default","name":"Ask","args":""},{"id":"plan","name":"Plan","args":""}]\#(extra)}"#.utf8))
    }
    let running = try #require(house(4).windows.first)
    let fixed = LaunchState(preset: try preset(""), session: running, restarts: false)
    #expect(fixed.preset?.models == nil && fixed.levels.isEmpty && fixed.preset?.effort == nil)
    #expect(fixed.preset?.modes?.map(\.id) == ["default"], "the one it's in stays said")
    let live = LaunchState(preset: try preset(#","switchModel":"/model {id}","switchEffort":"/effort {id}","modeCycle":{"key":"BTab"}"#), session: running, restarts: false)
    #expect(live.preset?.models?.count == 2 && live.levels == ["low", "high"] && live.preset?.modes?.count == 2)
    #expect(LaunchState(preset: try preset(""), session: running).preset?.models?.count == 2, "and all of it where it can be relaunched")
}

// MARK: Files

@MainActor
@Test func theSamePathOnTwoMachinesIsTwoFiles() async throws {
    let house = FileHouse()
    var reach = MachineReach.here
    let folder = testFolder.appendingPathComponent("FarSessionTests-\(UUID().uuidString)", isDirectory: true)
    let store = HostFileStore(api: client(house), folder: folder, reach: { reach })
    let shot = "/home/me/.cache/ah/uploads/2026-12-01T10-00-00-000Z-shot.png"
    let here = try #require(await store.local(shot))
    #expect(store.has(shot) && store.size(of: shot) == 3)
    reach = MachineReach(mac, on: try AgentHouse.six())
    #expect(!store.has(shot) && store.size(of: shot) == nil, "moved to another machine: not that machine's file")
    let there = try #require(await store.local(shot))
    #expect(here != there)
    #expect(house.lines.filter { $0.contains("shot.png") }.map { String($0.split(separator: " ")[2]) } == ["-", "h-mac"])
    // Where the host can't read them, none is fetched; one that came inline still shows.
    reach = MachineReach(mac, on: try AgentHouse.five())
    #expect(await store.local(shot) == nil)
    #expect(await store.local("data:image/png;base64,iVBORw0KGgo=") != nil)
    #expect(house.lines.count == 2)
}

/// The versions by name: a `try` inside an autoclosure doesn't read.
private enum AgentHouse {
    static func five() throws -> HubStateDTO { try house(5) }
    static func six() throws -> HubStateDTO { try house(6) }
}

@Test func aPictureIsKeptByWhereItIs() {
    let api = client()
    let places = [api.place, api.on("h-mac").place, api.on("h-nas").place, api.peer("mac").place]
    #expect(Set(places.map { PictureKey.of("/p/a.png", in: $0) }).count == 4)
    #expect(api.on("h-mac").on(nil).place == api.place)
    #expect(PictureKey.of("data:image/png;base64,AA==", in: api.on("h-mac").place) == PictureKey.of("data:image/png;base64,AA==", in: api.place), "one that came inline is the same anywhere")
}

@MainActor
@Test func aMentionIsLookedForOnItsMachine() async throws {
    let six = MachineReach(mac, on: try house(6)), five = MachineReach(mac, on: try house(5))
    var reach = MachineReach.here
    let files = MentionFiles(reach: { reach }) { place in
        let name = place.machine == nil ? "here.md" : "there.md"
        return try JSONDecoder().decode([FsEntry].self, from: Data(#"[{"name":"\#(name)","path":"/p/\#(name)","type":"file","size":1,"mtime":0}]"#.utf8))
    }
    _ = files.exists("/p/here.md")
    try await settle { files.exists("/p/here.md") != nil }
    #expect(files.exists("/p/here.md") == true && files.exists("/p/there.md") == false)
    reach = six
    #expect(files.exists("/p/there.md") == nil, "not answered from the other machine's folder")
    try await settle { files.exists("/p/there.md") != nil }
    #expect(files.exists("/p/there.md") == true && files.exists("/p/here.md") == false)
    reach = five
    #expect(files.exists("/p/there.md") == false, "nothing opens where files can't be read")
}

@Test func withNoFilesToReadALinkToOneIsItsWords() {
    let blocks: [MarkdownBlock] = [.paragraph([.link(text: [.text("the plan")], url: "/home/me/PLAN.md"), .text(" and "), .link(text: [.text("docs")], url: "https://example.com")])]
    guard case .paragraph(let inlines) = Markdown.withoutFileLinks(blocks)[0] else { Issue.record("a paragraph"); return }
    #expect(inlines == [.text("the plan"), .text(" and "), .link(text: [.text("docs")], url: "https://example.com")])
}

// MARK: Attachments

@MainActor
private func box(_ house: FileHouse) -> ComposerModel {
    ComposerModel(api: client(house), outbox: Outbox(), key: "far", uid: "far", isShell: false, draftDebounce: .seconds(3600))
}

@MainActor
@Test func anAttachmentGoesToTheMachineAndAgainToTheNextOne() async throws {
    let house = FileHouse(), box = box(house)
    #expect(!box.place(on: "h-mac"))
    await box.attach(name: "a.txt", data: Data("abc".utf8), image: false)
    #expect(box.attachments.first?.path == "/h-mac/.cache/ah/uploads/a.txt")
    // Another machine chosen: copied from the one it was on.
    #expect(!box.place(on: "h-nas") && box.attachments.first?.path == nil)
    try await settle { box.attachments.first?.path != nil }
    #expect(box.attachments.first?.path == "/h-nas/.cache/ah/uploads/a.txt")
    #expect(house.lines == ["POST /api/upload h-mac a.txt", "GET /api/fs/file h-mac /h-mac/.cache/ah/uploads/a.txt", "POST /api/upload h-nas a.txt"])
    // Back on the host, the same way; and nothing's done for the machine it's on already.
    #expect(!box.place(on: nil))
    try await settle { box.attachments.first?.path != nil }
    #expect(box.attachments.first?.path == "/box/.cache/ah/uploads/a.txt")
    #expect(!box.place(on: nil) && house.lines.count == 5)
    #expect(box.text.contains("@a.txt"), "its chip never moved")
}

@MainActor
@Test func whereFilesCantGoTheyreLetGoAndThatsSaid() async {
    let house = FileHouse(), box = box(house)
    await box.attach(name: "a.txt", data: Data("abc".utf8), image: false)
    box.text += "look"
    #expect(box.place(on: "h-mac", takesFiles: false))
    #expect(box.attachments.isEmpty && box.text.contains("look") && !box.text.contains("a.txt"))
    #expect(!box.place(on: "h-nas", takesFiles: false), "nothing left to let go")
    #expect(house.lines.count == 1)
}

@MainActor
@Test func newSessionsFilesArriveInTheSessionWithTheirMachine() async {
    let house = FileHouse(), first = box(house), session = box(house)
    _ = first.place(on: "h-mac")
    await first.attach(name: "a.txt", data: Data("abc".utf8), image: false)
    session.adopt(attachmentsOf: first)
    // The session's row comes and says the same machine: nothing goes up twice.
    #expect(!session.place(on: "h-mac"))
    #expect(session.attachments.first?.path == "/h-mac/.cache/ah/uploads/a.txt" && house.lines.count == 1)
}

/// A draft with a picture, as the host keeps it: where the picture is, in the words.
private let drawn = "/h-mac/.cache/ah/uploads/2026-12-01T10-00-00-000Z-shot.png"

@MainActor
@Test func aDraftOpenedBeforeItsSessionsRowKeepsItsFiles() async throws {
    let house = FileHouse(), box = box(house)
    house.files = ["h-mac": [drawn]]
    house.draft = "Look at \(drawn) please"
    box.houseMachines = { [nil, "h-mac", "h-nas"] }
    await box.open()
    #expect(box.attachments.first?.path == drawn)
    await box.attach(name: "b.txt", data: Data("abc".utf8), image: false)
    house.files?["-"] = ["/box/.cache/ah/uploads/b.txt"]
    // The row comes: its session is on mac, and so is the draft's picture. What was attached meanwhile isn't.
    #expect(!box.place(on: "h-mac"))
    try await settle { box.attachments.count == 2 && box.attachments.allSatisfy { $0.path?.hasPrefix("/h-mac/") == true } && box.attachments.first?.unplaced == false }
    #expect(box.attachments.map(\.path) == [drawn, "/h-mac/.cache/ah/uploads/b.txt"])
    #expect(box.takeEvents().isEmpty)
    #expect(box.draftText.contains("Look at \(drawn)") && !house.lines.contains { $0.contains("GET /api/fs/file - \(drawn)") }, "never taken for the host's")
}

@MainActor
@Test func aDraftsFilesOnTheMachineItsSessionLeftAreFoundThere() async throws {
    let house = FileHouse(), box = box(house)
    house.files = ["h-mac": [drawn]]
    house.draft = "Look at \(drawn) please"
    box.houseMachines = { [nil, "h-mac", "h-nas"] }
    _ = box.place(on: "h-nas")
    await box.open()
    try await settle { box.attachments.first?.path?.hasPrefix("/h-nas/") == true }
    #expect(box.attachments.first?.path?.hasPrefix("/h-nas/") == true, "moved with nobody's box open to bring them: copied from where they are")
    // Moved again, with the box open: from there, as ever.
    let path = try #require(box.attachments.first?.path)
    house.files?["h-nas"] = [path]
    _ = box.place(on: nil)
    try await settle { box.attachments.first?.path?.hasPrefix("/box/") == true }
    #expect(box.attachments.first?.path?.hasPrefix("/box/") == true && box.takeEvents().isEmpty)
}

@MainActor
@Test func aDraftsFileThatCantBeFoundStaysAsWritten() async throws {
    for away in [[], ["h-nas"]] as [Set<String>] {
        let house = FileHouse(), box = box(house)
        house.files = away.isEmpty ? [:] : ["h-mac": [drawn]]
        house.away = away
        house.draft = "Look at \(drawn) please"
        box.houseMachines = { [nil, "h-mac", "h-nas"] }
        _ = box.place(on: "h-nas")
        await box.open()
        let asked = away.isEmpty ? 3 : 1
        try await settle { house.lines.count { $0.contains("/api/fs/file") } >= asked }
        try await Task.sleep(for: .milliseconds(50))
        #expect(box.attachments.first?.path == drawn && box.takeEvents().isEmpty)
        #expect(house.lines.count { $0.contains("/api/fs/file") } == asked, "nothing is guessed while its machine is away")
        #expect(!house.lines.contains { $0.contains("/api/upload") })
    }
    // With only the host there's nowhere else to look, and nothing is asked.
    let house = FileHouse(), box = box(house)
    house.draft = "Look at \(drawn) please"
    _ = box.place(on: nil)
    await box.open()
    #expect(box.attachments.first?.path == drawn && !house.lines.contains { $0.contains("/api/fs/file") })
}

@MainActor
@Test func whatASessionByUidCanTakeIsByItsMachine() throws {
    let older = try hub(5), hub = try hub(6)
    #expect(hub.reach(session: "far", host: nil).machine?.id == "h-mac" && hub.reach(session: "old-far", host: nil).machine?.id == "h-mac")
    #expect(hub.reach(session: "here", host: nil) == .here && hub.reach(session: "gone", host: nil) == .here)
    #expect(!older.reach(session: "far", host: nil).files)
    #expect(session("far", hub).composer.houseMachines() == [nil, "h-mac", "h-nas"])
    #expect(session("far", older).composer.houseMachines().isEmpty, "a host that carries no files")
}

@MainActor
@Test func aNotesFilesAreCopiedToTheMachineItGoesTo() async throws {
    let house = FileHouse(), box = box(house)
    _ = box.place(on: "h-mac")
    box.compose("Read /box/.cache/ah/uploads/2026-12-01T10-00-00-000Z-spec.md first", fromHost: true)
    try await settle { box.attachments.first?.path != nil }
    #expect(box.attachments.first?.path?.hasPrefix("/h-mac/") == true)
    #expect(house.lines.first?.hasPrefix("GET /api/fs/file - /box/") == true, "read off the host that keeps the note")
    // One of its own messages coming back is there already.
    let count = house.lines.count
    box.compose("Read /h-mac/.cache/ah/uploads/2026-12-01T10-00-00-000Z-b.md")
    #expect(house.lines.count == count)
}

@MainActor
@Test func aNoteSentToAnotherMachineTakesItsFilesAlong() async throws {
    let database = try AppDatabase(directory: testFolder.appendingPathComponent(UUID().uuidString))
    let notes = NotesModel(repository: NoteRepository(database: database), outbox: Outbox(), saveDelay: .milliseconds(10), syncDelay: .seconds(3600))
    let note = notes.create(title: "Spec", markdown: "See /box/.cache/ah/uploads/2026-12-01T10-00-00-000Z-shot.png", syncOrigin: nil)
    let house = FileHouse()
    func send(_ reach: MachineReach, asFile: Bool) async -> NoteHandoff.Outcome {
        await NoteHandoff.send(note.id, to: .init(key: "far", ref: "far", title: "Far", host: nil, live: true, reach: reach), notes: notes, api: client(house), hostKeepsNotes: false, reachable: true, asFile: asFile, origin: "o").0
    }
    #expect(await send(MachineReach(mac, on: try AgentHouse.six()), asFile: false) == .delivered(resumed: false))
    #expect(house.lines.prefix(2).map { $0.split(separator: " ").prefix(3).joined(separator: " ") } == ["GET /api/fs/file -", "POST /api/upload h-mac"])
    #expect(await send(MachineReach(mac, on: try AgentHouse.five()), asFile: true) == .failed("Files can’t go to mac yet"))
}

// MARK: Finding it

@MainActor
@Test func aSearchResultOnAnotherMachineOpensTheHubsSession() throws {
    let hub = try hub(7)
    func hit(_ json: String) throws -> SearchHit {
        try JSONDecoder().decode(SearchHit.self, from: Data(#"{"kind":"transcript","harness":"claude","harnessId":null,"title":"t","cwd":"","at":0,"matches":1,"excerpts":[],\#(json)}"#.utf8))
    }
    let running = hub.session(of: try hit(#""host":"mac","hostId":"h-mac","ref":null,"uid":"far""#))
    #expect(running.live?.key == "far")
    let ended = hub.session(of: try hit(#""host":"mac","hostId":"h-mac","ref":null,"uid":"old-far""#))
    #expect(ended.live == nil && ended.ended == "old-far", "not a peer's “mac/old-far”")
    // A peer's is the peer's, as before; so is one of the host's own.
    #expect(hub.session(of: try hit(#""host":"mac","ref":"x","uid":null"#)).ended == "mac/x")
    #expect(hub.session(of: try hit(#""host":"box","ref":null,"uid":"here""#)).live?.key == "here")
}

@MainActor
@Test func aMachinesNameFindsItsSessions() throws {
    let hub = try hub(7)
    #expect(SwitcherSearch.live(hub.rows, order: [], SwitcherSearch.parse("h:mac")).map(\.uid) == ["far"])
    #expect(SwitcherSearch.past(hub.history, SwitcherSearch.parse("h:mac")).map(\.dto.ref) == ["old-far"])
    #expect(HistoryFilter.live(hub.rows, SearchQuery(q: "mac")).map(\.uid) == ["far"])
    #expect(HistoryFilter.past(hub.history, SearchQuery(q: "mac")).map(\.dto.ref) == ["old-far"])
    #expect(SwitcherSearch.live(hub.rows, order: [], SwitcherSearch.parse("h:box")).count == 2, "both are the hub's")
}

@MainActor
@Test func aSpacesFoldersAreTheHostsOwn() throws {
    let hub = try hub(7)
    let space = InboxProject(host: "box", name: "App")
    #expect(hub.rows.first?.uid == "far" && hub.rows.allSatisfy { space.holds($0) })
    #expect(space.place(hub.rows, hub.history)?.cwd == "~/code/here")
    #expect(space.place(hub.rows.filter { $0.uid == "far" }, [])?.cwd == "~/code/far", "with none here, New session starts from the one there")
    #expect(SpacePortalLogic.resolveSpacePath(project: space, space: nil, rows: hub.rows, history: [], home: "/home/me") == "/home/me/code/here")
    #expect(SpacePlacement.knownProjects(rows: hub.rows, history: hub.history, host: "box", spacesRoot: nil, home: "/home/me").allSatisfy { !$0.contains("far") })
}

@MainActor
@Test func goingOnInAnotherAgentOffersTheOnesOnItsMachine() throws {
    let hub = try hub(7)
    #expect(hub.presets(for: session("far", hub)).map(\.id) == ["claude"], "mac has no codex")
    #expect(hub.presets(for: session("here", hub)).map(\.id) == ["codex"], "and box no claude")
}

// MARK: Pages about a machine

@Test func thePagesOfferMachinesFromSevenOn() throws {
    #expect(Machines.pages(try house(6)) == nil)
    let seven = try #require(Machines.pages(house(7)))
    #expect(seven.all.map(\.name) == ["box", "mac", "nas"] && seven.machine(nil)?.name == "box")
    #expect(seven.machine("h-gone") == nil, "one that left: the page goes back to the host")
}

@MainActor
@Test func anotherMachinesWorktreesReplaceTheLastOnes() async {
    let house = FileHouse()
    let model = WorktreesModel(api: client(house))
    await model.load()
    #expect(model.loaded && model.machine == nil)
    model.show("h-mac")
    #expect(!model.loaded && model.machine == "h-mac" && model.trees.isEmpty)
    await model.load()
    model.show(nil)
    await model.load()
    #expect(house.lines.map { String($0.split(separator: " ")[2]) } == ["-", "h-mac", "-"])
}

private func tree(_ path: String) throws -> WorktreeInfo {
    try JSONDecoder().decode(WorktreeInfo.self, from: Data(#"{"path":"\#(path)","repo":"/r","branch":"fix","head":"abc","dirty":0,"ahead":0,"live":[],"sessions":[],"orphan":false,"sizeBytes":1,"sizePartial":false,"sizeTooLarge":false,"lastActivityAt":1}"#.utf8))
}

@MainActor
@Test func aWorktreeIsRemovedOnTheMachineItWasAskedAbout() async throws {
    let house = FileHouse()
    let model = WorktreesModel(api: client(house))
    model.show("h-mac")
    let asked = (tree: try tree("/w/fix"), machine: model.machine)
    // mac leaves the House with the question up: the page is the host's again.
    model.show(nil)
    await model.remove(asked.tree, on: asked.machine, force: false)
    #expect(house.lines.count == 1 && house.lines.first?.hasPrefix("DELETE /api/worktrees h-mac") == true, "never the host's checkout at the same path")
    #expect(model.error == nil, "not this page's")
    await model.remove(asked.tree, on: model.machine, force: false)
    #expect(house.lines.dropFirst().first?.hasPrefix("DELETE /api/worktrees -") == true)
}

@MainActor
@Test func aWorktreesShellAskedForAgainIsTheSameOne() throws {
    let model = WorktreesModel(api: client())
    let a = try tree("/w/a"), b = try tree("/w/b")
    var here = model.shell(in: a, session: "main")
    #expect(here.requestId != nil, "every start has its name")
    here.requestId = nil
    #expect(here == NewSessionRequest(preset: "shell", cwd: "/w/a", session: "main", label: "fix"))
    model.shellEnded(in: a, nil)
    model.show("h-mac")
    let first = model.shell(in: a, session: "main")
    #expect(first.placement?.hostId == "h-mac" && first.session.isEmpty && first.requestId != nil)
    model.shellEnded(in: a, .transport("timed out"))
    #expect(model.shell(in: b, session: "main").requestId != first.requestId)
    #expect(model.shell(in: a, session: "main") == first, "it may have started: not a second one")
    model.shellEnded(in: a, nil)
    #expect(model.shell(in: a, session: "main").requestId != first.requestId)
}

@MainActor
@Test func subagentsAreOfferedWhereTheHostReadsThem() async throws {
    func hub(_ version: Int) async throws -> HubStore {
        var state = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(house(version))) as? [String: Any])
        state["features"] = ["multiHostExecution": version, "subagents": 1]
        state["windows"] = (state["windows"] as? [[String: Any]])?.map { $0.merging(["subagents": ["total": 1, "active": 1, "completed": 0, "failed": 0, "rev": "a"]]) { a, _ in a } }
        let host = FileHouse()
        host.live = String(decoding: try JSONSerialization.data(withJSONObject: state), as: UTF8.self)
        let hub = HubStore(api: client(host))
        hub.start()
        try await settle { hub.hub.state != nil }
        return hub
    }
    let four = try await hub(4), five = try await hub(5)
    defer { four.stop(); five.stop() }
    for key in ["far", "old-far"] {
        #expect(!session(key, four).hasSubagentsEntry && !session(key, four).hostReadsSubagents, "\(key): an entry that could only say it can't")
        #expect(session(key, five).hasSubagentsEntry)
    }
    #expect(session("here", four).hasSubagentsEntry && session("old-here", four).hasSubagentsEntry, "the host's own as ever")
}

@MainActor
@Test func anotherMachinesUsageReplacesTheLastOnes() async {
    let house = FileHouse()
    let model = UsageModel(api: client(house))
    model.show("h-mac")
    await model.load()
    #expect(!model.loaded && model.error != nil)
    #expect(Set(house.lines.map { String($0.split(separator: " ")[2]) }) == ["h-mac"], "every report is that machine's")
    model.show(nil)
    #expect(model.error == nil && model.machine == nil)
}

/// Loses the answers to forks, as a phone that went through a tunnel does.
private final class ForkHouse: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var bodies: [[String: String]] = []
    private var statuses: [Int]
    var asked: [[String: String]] { lock.withLock { bodies } }
    init(_ statuses: [Int]) { self.statuses = statuses }
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let status = lock.withLock { () -> Int in
            bodies.append((try? JSONDecoder().decode([String: String].self, from: request.httpBody ?? Data())) ?? [:])
            return statuses.removeFirst()
        }
        if status == 0 { throw URLError(.networkConnectionLost) }
        let body = status == 200 ? #"{"uid":"f","id":"@9","harnessId":"h","worktree":"~/w","branch":"b","base":"main"}"# : #"{"error":"no"}"#
        return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }
    func upload(for request: URLRequest, body: UploadBody, progress: @escaping @Sendable (Double) -> Void) async throws -> (Data, HTTPURLResponse) { try await data(for: request) }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.unsupportedURL) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

@MainActor @Test func aForkWhoseAnswerWasLostIsAskedAboutAndNotMadeAgain() async throws {
    let house = ForkHouse([0, 504, 200, 200, 409, 200])
    let api = APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: house, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPad", client: "c"))
    let session = SessionModel(key: "far", hub: HubStore(api: api), outbox: Outbox(), surface: .gui)
    for _ in 0..<2 { #expect(await session.fork(ForkRequest(name: "Try B")) == nil) }
    #expect(await session.fork(ForkRequest(name: "Try B"))?.uid == "f")
    // It's settled: the same again is another, and so is one that was refused, or other words.
    _ = await session.fork(ForkRequest(name: "Try B"))
    _ = await session.fork(ForkRequest(name: "Try C"))
    _ = await session.fork(ForkRequest(name: "Try C"))
    let ids = house.asked.map { $0["requestId"] ?? "" }
    #expect(ids.allSatisfy { !$0.isEmpty } && ids[0] == ids[1] && ids[1] == ids[2])
    #expect(Set(ids).count == 4)
}

// MARK: Which request a message answers

/// A host that doesn't read the name is sent the message as it always was. One that hasn't said what it reads yet may.
@MainActor
@Test func aMessageNamesItsRequestOnlyToAHostThatReadsIt() async throws {
    func hub(_ version: Int) async throws -> HubStore {
        var state = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(house(9))) as? [String: Any])
        state["features"] = ["multiHostExecution": 9, "answerOnce": version]
        let host = FileHouse()
        host.live = String(decoding: try JSONSerialization.data(withJSONObject: state), as: UTF8.self)
        let hub = HubStore(api: client(host))
        hub.start()
        try await settle { hub.hub.state != nil }
        return hub
    }
    let newer = try await hub(2), older = try await hub(1)
    defer { newer.stop(); older.stop() }
    #expect(newer.named("a1", for: "s") == "a1" && newer.named(nil, for: "s") == nil)
    #expect(older.named("a1", for: "s") == nil)
    #expect(HubStore(api: client(FileHouse())).named("a1", for: "s") == "a1")
}

// MARK: Trust

/// Each machine answers its own agents' folder-trust question: what the hub does says nothing of an
/// older machine that joined it, nor the other way round.
@MainActor
@Test func whetherANewProjectAsksOnceGoesByTheMachineItStartsOn() async throws {
    func hub(asksOnce: Bool, machines: [String: [String: Int]]) async throws -> HubStore {
        var state = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(house(9))) as? [String: Any])
        state["features"] = asksOnce ? ["multiHostExecution": 9, "trustOnce": 1] : ["multiHostExecution": 9]
        let host = FileHouse()
        host.live = String(decoding: try JSONSerialization.data(withJSONObject: state), as: UTF8.self)
        host.announces = machines
        let hub = HubStore(api: client(host))
        hub.start()
        try await settle { hub.hub.state != nil }
        return hub
    }
    let newer = try await hub(asksOnce: true, machines: ["h-mac": [:]])
    let older = try await hub(asksOnce: false, machines: ["h-mac": ["trustOnce": 1], "h-nas": [:]])
    defer { newer.stop(); older.stop() }
    #expect(newer.trustsOnce(host: nil, machine: nil) && !older.trustsOnce(host: nil, machine: nil))
    #expect(!older.trustsOnce(host: nil, machine: "h-mac"), "not said before it's known")
    await newer.readMachines()
    await older.readMachines()
    #expect(!newer.trustsOnce(host: nil, machine: "h-mac"), "an older machine of a newer hub")
    #expect(older.trustsOnce(host: nil, machine: "h-mac") && !older.trustsOnce(host: nil, machine: "h-nas"))
}
