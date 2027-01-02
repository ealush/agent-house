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

// What needs you in one Space's Inbox: only what belongs there, of every kind; everything in the whole
// Inbox, and a count beside each Space so nothing gets lost. All names made up.

private final class DeskHost: HTTPTransport, @unchecked Sendable {
    private let status: Int
    init(status: Int = 200) { self.status = status }
    private let lock = NSLock()
    private var kept: [(path: String, body: Data)] = []
    var sent: [(path: String, body: Data)] { lock.withLock { kept } }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        lock.withLock { kept.append((request.url!.path, request.httpBody ?? Data())) }
        return (Data("{}".utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }
    func upload(for request: URLRequest, fromFile file: URL) async throws -> (Data, HTTPURLResponse) { fatalError("not used") }
    func upload(for request: URLRequest, body: UploadBody, progress: @escaping @Sendable (Double) -> Void) async throws -> (Data, HTTPURLResponse) { fatalError("not used") }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { fatalError("not used") }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

private let orchard = InboxProject(host: "desk", name: "Orchard"), garden = InboxProject(host: "desk", name: "Garden")

private func window(_ uid: String, _ status: String, space: String?) -> String {
    #"{"id":"%\#(uid)","uid":"\#(uid)","name":"\#(uid)","statusSource":"hook","project":"p","projectPath":"/p","status":"\#(status)"\#(space.map { #","space":"\#($0)""# } ?? "")}"#
}

private func past(_ ref: String, space: String?, cutOff: Bool? = nil) -> String {
    let interrupted = cutOff.map { #","interrupted":{"cause":"tmux_server","at":100,"lastSeenAt":90,"incident":"stop-1","lastStatus":"busy","midTurn":\#($0)}"# } ?? ""
    return #"{"ref":"\#(ref)","kind":"ended","harness":"claude","harnessId":"c-\#(ref)","title":"\#(ref)","cwd":"~/p","project":"p","model":null,"at":100,"pinned":false,"worktree":null,"fork":null\#(space.map { #","space":"\#($0)""# } ?? "")\#(interrupted)}"#
}

private func question(_ run: String, from uid: String?) -> String {
    #"{"id":"j-\#(run)","name":"q","runId":"\#(run)","title":"\#(run)?","body":"","options":["Yes","No"]\#(uid.map { #","from":{"uid":"\#($0)","title":"\#($0)"}"# } ?? "")}"#
}

private func notice(_ id: String, from uid: String?) -> String {
    #"{"id":"\#(id)","level":"info","text":"\#(id)","at":100\#(uid.map { #","from":{"uid":"\#($0)","title":"\#($0)"}"# } ?? "")}"#
}

/// Two Spaces and a session in none, on a host that works out the Space of each (`spaces` 3).
@MainActor private func desk(windows: [String] = [], history: [String] = [], questions: [String] = [], notices: [String] = [], cutOff: Int = 0, midTurn: Int = 0, more: String = "") throws -> HubStore {
    let all = [window("apples", "idle", space: "Orchard"), window("beans", "idle", space: "Garden"), window("loose", "idle", space: nil)] + windows
    let incidents = cutOff == 0 ? "" : #"{"id":"stop-1","cause":"tmux_server","at":100,"count":\#(cutOff),"midTurn":\#(midTurn)}"#
    let json = """
    {"api":\(HubStateDTO.supportedAPIVersion),"hostname":"desk","features":{"spaces":3,"jobs":3,"askUser":1,"notices":1,"interruptions":2},
     "windows":[\(all.joined(separator: ","))],"history":[\(history.joined(separator: ","))],
     "jobs":{"next":[],"running":[],"waiting":[\(questions.joined(separator: ","))],"uncertain":[]},
     "notices":{"count":\(notices.count),"open":[\(notices.joined(separator: ","))]},
     "interruptions":{"count":\(cutOff),"midTurn":\(midTurn),"incidents":[\(incidents)]}\(more)}
    """
    let state = try JSONDecoder().decode(HubStateDTO.self, from: Data(json.utf8))
    let hub = HubStore(api: APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: DeskHost(), credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPad", client: "c")))
    hub.useCache(HubStore.StateCache(load: { state }, store: { _ in }))
    return hub
}

@MainActor
@Test func aQuestionIsInItsOwnSpaceAndInTheWholeInboxButInNoOther() throws {
    let hub = try desk(questions: [question("Ship", from: "apples")])
    #expect(hub.needs.narrowed(to: orchard).decisions.map(\.runId) == ["Ship"])
    #expect(hub.needs.narrowed(to: garden).decisions.isEmpty, "it's another Space's")
    #expect(hub.needs.narrowed(to: .outside).decisions.isEmpty)
    #expect(hub.needs.narrowed(to: nil).decisions.map(\.runId) == ["Ship"])
    #expect(hub.needs.counts == [orchard: 1], "counted beside its Space, though no session there waits")
    #expect(hub.needsYou == 1)
    #expect(hub.needsYou == hub.needs.count)
}

@MainActor
@Test func aQuestionsSessionIsFoundInHistoryOnceItHasEnded() throws {
    let hub = try desk(history: [past("plums", space: "Orchard"), past("stray", space: nil)], questions: [question("Pick", from: "plums"), question("Sweep", from: "stray"), question("Rake", from: "loose")])
    #expect(hub.needs.narrowed(to: orchard).decisions.map(\.runId) == ["Pick"])
    #expect(hub.needs.narrowed(to: garden).decisions.isEmpty)
    #expect(hub.needs.narrowed(to: .outside).decisions.map(\.runId) == ["Sweep", "Rake"])
}

@MainActor
@Test func whatCantBePlacedIsInTheWholeInboxAlone() throws {
    let hub = try desk(questions: [question("Nightly", from: nil), question("Lost", from: "nobody-knows")], notices: [notice("n-lost", from: nil)])
    for space in [orchard, garden, .outside] {
        #expect(hub.needs.narrowed(to: space).count == 0, "\(space.title)")
        #expect(hub.needs.narrowed(to: space).notices == nil, "\(space.title)")
    }
    #expect(hub.needs.narrowed(to: nil).decisions.map(\.runId) == ["Nightly", "Lost"])
    #expect(hub.needs.counts.isEmpty)
    #expect(hub.needsYou == 2, "the badge keeps the total")
}

@MainActor
@Test func aSessionsOwnRequestIsItsSpacesAndCountsWithTheQuestions() throws {
    let hub = try desk(windows: [window("pears", "waiting", space: "Orchard"), window("peas", "waiting", space: "Garden")], questions: [question("Ship", from: "apples")])
    #expect(hub.needs.narrowed(to: orchard).asks.map(\.uid) == ["pears"])
    #expect(hub.needs.narrowed(to: orchard).count == 2)
    #expect(hub.needs.counts == [orchard: 2, garden: 1])
    let block = try #require(SessionOrdering.sections(hub.rows, multiHost: false).first { $0.id == "Orchard" })
    #expect(hub.needsYou(in: block, hub.needs) == 2, "its block in the sidebar says the same")
}

@MainActor
@Test func whatAnAgentToldYouIsInItsSessionsSpace() throws {
    let hub = try desk(notices: [notice("ripe", from: "apples"), notice("dry", from: "beans")])
    #expect(hub.needs.narrowed(to: orchard).notices?.open.map(\.id) == ["ripe"])
    #expect(hub.needs.narrowed(to: orchard).notices?.count == 1)
    #expect(hub.needs.narrowed(to: .outside).notices == nil)
    #expect(hub.needs.narrowed(to: nil).notices?.open.map(\.id) == ["ripe", "dry"])
    #expect(hub.needs.count == 0, "a notice asks nothing")
}

@MainActor
@Test func sessionsCutOffTogetherShowInASpaceAsThatSpacesOwn() throws {
    let hub = try desk(history: [past("plums", space: "Orchard", cutOff: true), past("figs", space: "Orchard", cutOff: false), past("kale", space: "Garden", cutOff: true)], cutOff: 3, midTurn: 2)
    let here = try #require(hub.needs.narrowed(to: orchard).interrupted.first)
    #expect(here.title == "2 sessions were interrupted")
    #expect(here.incident.midTurn == 1)
    #expect(Set(here.sessions.map(\.dto.ref)) == ["plums", "figs"])
    #expect(Set(here.only ?? []) == ["plums", "figs"])
    #expect(hub.needs.narrowed(to: garden).interrupted.first?.title == "kale was interrupted")
    #expect(hub.needs.narrowed(to: .outside).interrupted.isEmpty)
    let all = try #require(hub.needs.narrowed(to: nil).interrupted.first)
    #expect(all.incident.count == 3)
    #expect(all.only == nil, "all of them")
    #expect(hub.needs.counts == [orchard: 1, garden: 1])
    #expect(hub.needsYou == 1)
}

@MainActor
@Test func restoringOrDismissingInASpaceNamesThatSpacesSessionsOnly() async throws {
    let hub = try desk(history: [past("plums", space: "Orchard", cutOff: true), past("figs", space: "Orchard", cutOff: true), past("kale", space: "Garden", cutOff: true)], cutOff: 3, midTurn: 3)
    let host = DeskHost()
    let model = InterruptionsModel(api: APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPad", client: "c")))
    let here = try #require(hub.needs.narrowed(to: orchard).interrupted.first), there = try #require(hub.needs.narrowed(to: garden).interrupted.first)
    await model.dismiss(here)
    await model.restoreAll(there)
    await model.dismiss(try #require(hub.needs.interrupted.first))
    let sent = try host.sent.map { ($0.path, try #require(try JSONSerialization.jsonObject(with: $0.body) as? [String: Any])) }
    #expect(sent.map(\.0) == ["/api/interruptions/dismiss", "/api/interruptions/restore", "/api/interruptions/dismiss"])
    #expect(sent.map { $0.1["incident"] as? String } == ["stop-1", "stop-1", "stop-1"])
    #expect(sent.map { ($0.1["uids"] as? [String]).map(Set.init) } == [["plums", "figs"], ["kale"], nil], "the whole Inbox's names none: all of them")
}

@MainActor
@Test func aSpacesPartOfAnIncidentIsACardOfItsOwn() throws {
    let hub = try desk(history: [past("plums", space: "Orchard", cutOff: true), past("figs", space: "Orchard", cutOff: true)], cutOff: 2, midTurn: 2)
    let here = try #require(hub.needs.narrowed(to: orchard).interrupted.first), all = try #require(hub.needs.interrupted.first)
    // The Space goes, or you leave it, and the card means all of them: it's another card, whose buttons wait to be read.
    #expect(here.id != all.id)
    #expect(all.id == "stop-1")
    // Every one of them is here, and they're still named: another Space's can join the incident any moment.
    #expect(Set(here.only ?? []) == ["plums", "figs"])
}

@MainActor
@Test func whatOneSpacesCardDidIsntSaidOnTheOthers() async throws {
    let hub = try desk(history: [past("plums", space: "Orchard", cutOff: true), past("kale", space: "Garden", cutOff: true)], cutOff: 2, midTurn: 2)
    let here = try #require(hub.needs.narrowed(to: orchard).interrupted.first), there = try #require(hub.needs.narrowed(to: garden).interrupted.first)
    let host = DeskHost(status: 500)
    let model = InterruptionsModel(api: APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPad", client: "c")))
    await model.restoreAll(here)
    #expect(model.errors[here.id] != nil)
    #expect(model.errors[there.id] == nil)
}

@Test func aSpaceWhoseSessionsAhGaveUpOnDoesntSayTheyreOnTheirWay() throws {
    func row(_ ref: String, _ space: String, failed: Bool) throws -> HistoryRow {
        var json = past(ref, space: space, cutOff: true)
        if failed { json = json.replacingOccurrences(of: #""midTurn":true}"#, with: #""midTurn":true,"failed":{"at":110,"error":"no such folder"}}"#) }
        return HistoryRow(host: "desk", isLocal: true, dto: try JSONDecoder().decode(HistoryItemDTO.self, from: Data(json.utf8)), hostPlacesSpaces: true)
    }
    let whole = InterruptedIncident(incident: InterruptionsStateDTO.Incident(id: "stop-1", cause: "tmux_server", at: 100, count: 2, midTurn: 2, reviving: true), sessions: [try row("plums", "Orchard", failed: true), try row("kale", "Garden", failed: false)])
    #expect(whole.part(of: orchard)?.incident.reviving == false)
    #expect(whole.part(of: garden)?.incident.reviving == true)
}

@MainActor
@Test func aHostsBlockInOneSpaceCountsThatSpacesOwn() throws {
    // Grouped by host and narrowed to Orchard: one needs you there, two in Garden.
    let hub = try desk(windows: [window("pears", "waiting", space: "Orchard"), window("peas", "waiting", space: "Garden"), window("leeks", "waiting", space: "Garden")], more: #","hosts":[{"name":"desk","self":true,"online":true},{"name":"shed","self":false,"online":true}]"#)
    try #require(hub.multiHost)
    let block = SessionOrdering.Section(id: "desk", rows: hub.rows.filter { orchard.holds($0) })
    #expect(hub.needsYou(in: block, hub.needs.narrowed(to: orchard)) == 1)
    #expect(hub.needsYou(in: block, hub.needs) == 3, "the sidebar's, which holds them all")
}

@MainActor
@Test func theInboxOpenedByNameShowsWhatNeedsYouInEverySpace() throws {
    let services = AppServices(
        database: try AppDatabase(directory: testFolder.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(),
        transport: DeskHost(), device: DeviceDescriptor(name: "iPad", client: DeviceDescriptor.newClientID()), allowLoopback: true
    )
    let scene = SceneModel(sceneID: "spaces", app: AppModel(services: services))
    scene.restore(copyingNewest: false)
    scene.openSpace(orchard)
    scene.inboxShowsNotes = true
    #expect(scene.inboxProject == orchard)
    // An alert, a link, "3 Need You" on the home screen.
    scene.go(Place(.inbox))
    #expect(scene.route == .inbox)
    #expect(scene.inboxProject == nil, "a Space you were in could leave it out")
    #expect(!scene.inboxShowsNotes)
    // Its tab, or closing a session, goes back to where you were.
    scene.openSpace(garden)
    scene.showInbox()
    #expect(scene.inboxProject == garden)
}

@MainActor
@Test func theSidebarShowsTheChosenSpaceAndTheSwitcherEverySession() throws {
    let origin = "https://desk.example.ts.net"
    let services = AppServices(
        database: try AppDatabase(directory: testFolder.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(),
        transport: DeskHost(), device: DeviceDescriptor(name: "iPad", client: DeviceDescriptor.newClientID()), allowLoopback: true
    )
    try services.accounts.save(Account(origin: origin, hostname: "desk", deviceId: "d", label: "iPad", enrolledAt: 1, lastUsedAt: 1))
    try services.vault.save(NativeCredential(token: "t", sessionId: "s", deviceId: "d", expiresAt: 4e12, idleHours: 24), origin: origin)
    let scene = SceneModel(sceneID: "list", app: AppModel(services: services))
    let windows = [window("pears", "idle", space: "Orchard"), window("peas", "idle", space: "Garden"), window("plums", "busy", space: "Orchard"), window("mail", "idle", space: nil)]
    let state = try JSONDecoder().decode(HubStateDTO.self, from: Data(#"{"api":\#(HubStateDTO.supportedAPIVersion),"hostname":"desk","features":{"spaces":3},"windows":[\#(windows.joined(separator: ","))],"history":[]}"#.utf8))
    try #require(scene.hub).useCache(HubStore.StateCache(load: { state }, store: { _ in }))
    func shown() -> [String] { scene.shownSidebarSections.flatMap(\.rows).map(\.dto.uid).sorted() }
    #expect(shown() == ["mail", "pears", "peas", "plums"])
    #expect(!scene.isUnheaded(scene.shownSidebarSections), "three blocks, told apart by their names")

    scene.inboxProject = orchard
    #expect(shown() == ["pears", "plums"])
    #expect(scene.isUnheaded(scene.shownSidebarSections), "the list's heading has the Space's name")
    #expect(Set(scene.cycleOrder) == Set(scene.shownSidebarSections.flatMap(\.rows).map(\.key)), "next and previous go through what's in the list")
    #expect(scene.sidebarOrder.count == 4, "the switcher has the others")
    // Folded in the list of all, where it has a heading to open it by.
    scene.toggleGroup("Orchard")
    #expect(scene.numberedSessions.count == 2)
    scene.inboxProject = nil
    #expect(scene.numberedSessions.map(\.dto.uid).sorted() == ["mail", "peas"])

    // A phone has no sidebar: next and previous go through all of them, as before.
    scene.inboxProject = orchard
    scene.narrow = true
    #expect(shown().count == 4)
}

/// Its menu's Show: those that work alone, a Chief's workers without opening them. One that ends stays until you choose
/// again, one that starts joins; ⌘1–⌘9 go by the rows, next and previous session by the whole list.
@MainActor
@Test func theSidebarsFilterShowsThoseThatWorkAndKeepsWhatItShowed() throws {
    let (app, scene) = try deskScene()
    defer { withExtendedLifetime(app) {} }
    func host(_ windows: [String]) throws {
        let state = try JSONDecoder().decode(HubStateDTO.self, from: Data(#"{"api":\#(HubStateDTO.supportedAPIVersion),"hostname":"desk","features":{"spaces":3},"windows":[\#(windows.joined(separator: ","))],"history":[]}"#.utf8))
        try #require(scene.hub).useCache(HubStore.StateCache(load: { state }, store: { _ in }))
        scene.joinSidebarPick()
    }
    func listed() -> [String] { scene.listedSidebarSections.flatMap(\.rows).map(\.dto.uid).sorted() }
    try host([window("pears", "busy", space: "Orchard"), window("plums", "idle", space: "Orchard"), window("peas", "busy", space: "Garden")])
    #expect(listed() == ["pears", "peas", "plums"])
    #expect(StandingCount.of(scene.shownSidebarSections.flatMap(\.rows)).first == StandingCount(standing: .working, count: 2))

    scene.pickInSidebar(.working)
    #expect(listed() == ["pears", "peas"])
    #expect(scene.numberedSessions.map(\.dto.uid).sorted() == ["pears", "peas"], "⌘1 is the first you see")
    #expect(Set(scene.cycleOrder).count == 3, "next and previous session go through all of them")

    try host([window("pears", "idle", space: "Orchard"), window("plums", "busy", space: "Orchard"), window("peas", "busy", space: "Garden")])
    #expect(listed() == ["pears", "peas", "plums"], "the one that ended stays, the one that began joins")
    #expect(FilteredWords(.working, shown: scene.listedSidebarSections.flatMap(\.rows)).changed == "1 changed")
    scene.inboxProject = orchard
    #expect(listed() == ["pears", "plums"], "within the chosen Space")
    scene.pickInSidebar(.working)
    #expect(listed() == ["pears", "plums"], "the same again changes nothing")

    scene.inboxProject = nil
    scene.pickInSidebar(.held)
    #expect(listed().isEmpty)
    scene.pickInSidebar(nil)
    #expect(listed().count == 3)
}

/// Beside the sidebar the Inbox has no lists: the Chiefs in their cards, in every Space, and those at work. One that
/// stops under a finger stands until that's gone, as it is now.
@MainActor
@Test func theInboxBesideTheSidebarHasTheChiefsAndThoseAtWork() throws {
    let (app, scene) = try deskScene()
    defer { withExtendedLifetime(app) {} }
    #expect(scene.sidebarBesideInbox)
    let hub = try #require(scene.hub), page = SteadyPage()
    func host(_ windows: [String]) throws {
        let state = try JSONDecoder().decode(HubStateDTO.self, from: Data(#"{"api":\#(HubStateDTO.supportedAPIVersion),"hostname":"desk","features":{"spaces":3,"supervision":1},"windows":[\#(windows.joined(separator: ","))],"history":[]}"#.utf8))
        hub.useCache(HubStore.StateCache(load: { state }, store: { _ in }))
    }
    func shown(_ project: InboxProject? = nil) -> InboxSections { page.drawn(hub.inbox(narrow: false, project: project, boxed: true), on: project) }
    let head = chief("head", space: "Orchard")
    try host([head, window("pears", "busy", space: "Orchard"), window("plums", "idle", space: "Orchard"), window("peas", "busy", space: "Garden")])
    #expect(shown().leads.map(\.uid) == ["head"])
    #expect(hub.inbox(narrow: false).leads.isEmpty, "with the sidebar away the Chief is in the list, as before")
    #expect(page.atWork(shown()).map(\.uid).sorted() == ["pears", "peas"])
    #expect(page.atWork(shown(orchard)).map(\.uid) == ["pears"])

    page.still.touch(shown())
    try host([head, window("pears", "idle", space: "Orchard"), window("plums", "busy", space: "Orchard"), window("peas", "busy", space: "Garden")])
    let held = page.atWork(shown())
    #expect(held.map(\.uid).sorted() == ["pears", "peas"])
    #expect(held.first { $0.uid == "pears" }?.dto.status == .idle, "it stands, and says that it's done")
    page.still.letGo()
    #expect(page.atWork(shown()).map(\.uid).sorted() == ["peas", "plums"])

    // The filter is the sidebar's: one chosen with the sidebar away isn't in the title.
    scene.inboxPage.choose(.working, of: shown())
    #expect(scene.inboxFilter == nil)
    scene.narrow = true
    #expect(scene.inboxFilter == .working && !scene.sidebarBesideInbox)
}

@Test func aSessionAtWorkSaysWhatItDoesNow() throws {
    func dto(_ status: String, _ more: String) throws -> SessionDTO { try JSONDecoder().decode(SessionDTO.self, from: Data((window("pears", status, space: nil).dropLast() + more + "}").utf8)) }
    let testing = try #require(SessionSnippet.now(dto("busy", #","detail":"$ pnpm test""#)))
    #expect(testing.words == "$ pnpm test" && testing.code)
    #expect(SessionSnippet.now(try dto("busy", #","detail":"Reading Inbox.tsx""#))?.code == false)
    #expect(SessionSnippet.now(try dto("idle", #","detail":"$ pnpm test""#)) == nil, "what it did last isn't what it does")
    #expect(SessionSnippet.now(try dto("busy", "")) == nil)
}

/// Every row has a second line: what it asks or last said, and with nothing yet what runs there.
@Test func aSidebarsRowSaysWhatRunsThereUntilSomethingIsSaid() throws {
    func dto(_ more: String) throws -> SessionDTO { try JSONDecoder().decode(SessionDTO.self, from: Data((window("pears", "idle", space: nil).dropLast() + more + "}").utf8)) }
    #expect(SessionSnippet.doing(try dto("")) == "p", "a shell's folder: its name may be just Shell")
    #expect(SessionSnippet.doing(try dto(#","panes":3"#)) == "3 panes")
    #expect(SessionSnippet.doing(try dto(#","agent":"claude","model":"claude-haiku-4-5-20251001""#)) == "Claude · Haiku 4.5")
    #expect(SessionSnippet.doing(try dto(#","agent":"claude","draft":{"text":"and the tests","at":1,"rev":1}"#)) == "Draft: and the tests")
}

@Test func aQuestionsAlertOpensTheInboxAtThatQuestion() {
    // Its address is `/#jobs`: read as a session's id, it opened a session that doesn't exist.
    for page in ["jobs", "interrupted", "sessions", "inbox"] {
        if case .inbox = DeepLink(route: "/#\(page)", host: "desk") {} else { Issue.record("\(page) isn't the Inbox") }
        #expect(Place(hash: "#\(page)").route == .inbox, "\(page)")
    }
    #expect(PushPayload.question(alert: "job-jb-1a2b") == "jb-1a2b")
    #expect(PushPayload.question(alert: "1a2b3c4d") == nil, "a session's alert")
}

@Test func aReviewIsWhereSessionsOfItsRepositoryAre() throws {
    let spaces = [SpaceDTO(name: "Orchard", kind: .space, projects: ["~/code/press"])]
    func place(_ root: String, placing: Bool = true, _ spaces: [SpaceDTO]?) -> InboxProject? {
        SpaceNeeds.place(project: root, host: "desk", placing: placing, spaces: spaces, home: "/home/me")
    }
    #expect(place("/home/me/code/press", spaces) == orchard)
    #expect(place("/home/me/code/shed", spaces) == .outside, "its project is in no Space")
    #expect(place("/home/me/code/press", nil) == nil, "not before the host's Spaces are read")
    #expect(place("/home/me/code/press", placing: false, nil) == InboxProject(host: "desk", name: "press"), "an older host's project")

    func alert(_ stack: String, _ pr: Int) -> ReviewStateDTO.Alert { ReviewStateDTO.Alert(kind: .ready, stackId: stack, stackTitle: stack, pr: pr, role: "F1", title: "t", at: 1) }
    func branch(_ repo: String, _ stack: String, _ pr: Int) -> ReviewStateDTO.Branch { ReviewStateDTO.Branch(repo: repo, branch: "b\(pr)", stackId: stack, pr: pr, role: "F1", stackTitle: stack) }
    let needs = SpaceNeeds(reviews: [alert("s1", 1), alert("s2", 2), alert("s3", 3)], branches: [branch("Acme/Press", "s1", 1), branch("acme/shed", "s2", 2), branch("acme/unknown", "s3", 3)],
                           repos: ["acme/press": orchard, "acme/shed": .outside])
    #expect(needs.narrowed(to: orchard).reviews.map(\.pr) == [1])
    #expect(needs.narrowed(to: garden).reviews.isEmpty)
    #expect(needs.narrowed(to: .outside).reviews.map(\.pr) == [2])
    #expect(needs.narrowed(to: nil).reviews.map(\.pr) == [1, 2, 3], "one whose repository isn't here too")
    #expect(needs.counts == [orchard: 1, .outside: 1])
}

@Test func aReviewIsWhereTheHostSaysItsProjectIs() throws {
    func alert(_ pr: Int, _ more: String) throws -> ReviewStateDTO.Alert {
        try JSONDecoder().decode(ReviewStateDTO.Alert.self, from: Data(#"{"kind":"ready","stackId":"s","stackTitle":"s","pr":\#(pr),"role":"F1","title":"t","at":1\#(more)}"#.utf8))
    }
    let alerts = [try alert(1, #","project":"press","space":"Orchard""#), try alert(2, #","project":"shed""#), try alert(3, #","project":"shed","space":null"#), try alert(4, "")]
    // The repository's place is for a host that doesn't say.
    let branches = alerts.map { ReviewStateDTO.Branch(repo: "acme/press", branch: "b\($0.pr)", stackId: "s", pr: $0.pr, role: "F1", stackTitle: "s") }
    let needs = SpaceNeeds(reviews: alerts, host: "desk", placing: true, branches: branches, repos: ["acme/press": garden])
    #expect(needs.narrowed(to: orchard).reviews.map(\.pr) == [1])
    #expect(needs.narrowed(to: .outside).reviews.map(\.pr) == [2, 3])
    #expect(needs.narrowed(to: garden).reviews.map(\.pr) == [4])
    #expect(needs.counts == [orchard: 1, .outside: 2, garden: 1])
}

@Test func aSessionIdMeansItsOwnHostsSessionOnly() throws {
    func row(_ host: String, local: Bool, _ space: String) throws -> SessionRow {
        SessionRow(key: local ? "same" : "\(host)/same", host: host, isLocal: local, dto: try JSONDecoder().decode(SessionDTO.self, from: Data(window("same", "idle", space: space).utf8)), hostPlacesSpaces: true)
    }
    let asked = try JSONDecoder().decode(JobsStateDTO.Waiting.self, from: Data(question("Ship", from: "same").utf8))
    let shed = InboxProject(host: "shed", name: "Orchard")
    let both = SpaceNeeds(decisions: [asked], sessions: [try row("shed", local: false, "Orchard"), try row("desk", local: true, "Garden")])
    #expect(both.narrowed(to: garden).decisions.count == 1)
    #expect(both.narrowed(to: shed).decisions.isEmpty)
    #expect(both.narrowed(to: orchard).decisions.isEmpty)
    let elsewhere = SpaceNeeds(decisions: [asked], sessions: [try row("shed", local: false, "Orchard")])
    #expect(elsewhere.counts.isEmpty, "the other host's session isn't the one that asked")
    #expect(both.placed == 1, "on the hub's own block")
    #expect(elsewhere.placed == 0)
}

@Test func theMenuSaysHowManyNeedYouInWords() {
    #expect(SpaceNeeds.words(0) == nil)
    #expect(SpaceNeeds.words(1) == "1 needs you")
    #expect(SpaceNeeds.words(3) == "3 need you")
    #expect(SpaceNeeds.elsewhere(2) == "2 need you elsewhere")
    #expect(SpaceNeeds.elsewhere(0) == nil, "nothing to lead to")
}

// The Inbox beside an open session (docs/spec/04-session.md, VIEW-21).

private func chief(_ uid: String, space: String) -> String {
    window(uid, "idle", space: space).replacingOccurrences(of: #""statusSource":"hook""#, with: #""statusSource":"hook","supervision":{"role":"chief","space":"\#(space)"}"#)
}

@MainActor
@Test func theInboxBesideASessionHasWhatTheOthersNeed() throws {
    let hub = try desk(windows: [window("pears", "waiting", space: "Orchard"), window("peas", "waiting", space: "Garden"), chief("head", space: "Orchard")], questions: [question("Ship", from: "apples")], notices: [notice("n", from: "beans")])
    let waits = hub.needs(beside: "pears", in: nil)
    #expect(waits.asks.map(\.uid) == ["peas"], "what the open one asks is in its conversation")
    #expect(waits.count == 2, "the other session and the question")
    #expect(hub.needs(beside: "apples", in: nil).count == 3)
    #expect(hub.needs(beside: "pears", in: orchard).count == 1 && hub.needs(beside: "pears", in: orchard).notices == nil)
    #expect(hub.needs(beside: "pears", in: garden).asks.map(\.uid) == ["peas"])
    #expect(hub.chiefs(beside: "pears", in: nil).leads.map(\.uid) == ["head"])
    #expect(hub.chiefs(beside: "pears", in: garden).leads.isEmpty)
    #expect(hub.chiefs(beside: "head", in: nil).leads.isEmpty, "an open Chief has no card beside itself")
}

/// A wide window on that desk.
@MainActor private func deskScene() throws -> (AppModel, SceneModel) {
    let origin = "https://desk.example.ts.net"
    let services = AppServices(
        database: try AppDatabase(directory: testFolder.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(),
        transport: DeskHost(), device: DeviceDescriptor(name: "iPad", client: DeviceDescriptor.newClientID()), allowLoopback: true
    )
    try services.accounts.save(Account(origin: origin, hostname: "desk", deviceId: "d", label: "iPad", enrolledAt: 1, lastUsedAt: 1))
    try services.vault.save(NativeCredential(token: "t", sessionId: "s", deviceId: "d", expiresAt: 4e12, idleHours: 24), origin: origin)
    let app = AppModel(services: services), scene = SceneModel(sceneID: "beside", app: app)
    let windows = [window("apples", "idle", space: "Orchard"), window("beans", "idle", space: "Garden")]
    let state = try JSONDecoder().decode(HubStateDTO.self, from: Data(#"{"api":\#(HubStateDTO.supportedAPIVersion),"hostname":"desk","features":{"spaces":3},"windows":[\#(windows.joined(separator: ","))],"history":[]}"#.utf8))
    try #require(scene.hub).useCache(HubStore.StateCache(load: { state }, store: { _ in }))
    return (app, scene)
}

@MainActor
@Test func theInboxBesideASessionStaysFromOneToTheNext() throws {
    let (app, scene) = try deskScene()
    defer { withExtendedLifetime(app) {} }
    scene.open("apples")
    let first = try #require(scene.session("apples"))
    #expect(scene.isAvailable("panel-inbox"))
    scene.perform("panel-inbox")
    #expect(first.panel == .inbox && scene.inboxBeside)
    scene.open("beans")
    let second = try #require(scene.session("beans"))
    #expect(second.panel == .inbox && first.panel == nil)
    scene.perform("toggle-panel")
    #expect(second.panel == nil && !scene.inboxBeside, "closed there, it's closed")
    scene.open("apples")
    #expect(scene.session("apples")?.panel == nil && !scene.inboxBeside)
    scene.open("beans")
    scene.perform("toggle-panel")
    #expect(scene.session("beans")?.panel == .inbox, "opened again where it was")
    // Another panel is its session's own, and stays behind.
    scene.perform("panel-files")
    #expect(scene.session("beans")?.panel == .files)
    scene.open("apples")
    #expect(scene.session("apples")?.panel == nil)
}

@MainActor
@Test func aPhoneHasNoInboxPanel() throws {
    let (app, scene) = try deskScene()
    defer { withExtendedLifetime(app) {} }
    scene.open("apples")
    let session = try #require(scene.session("apples"))
    session.panel = .inbox
    scene.narrow = true
    #expect(!scene.isAvailable("panel-inbox") && scene.shownPanel(of: session) == nil && scene.needsBeside(session) == 0)
    #expect(!SceneSnapshot.Panel.offered(session, narrow: true).contains(.inbox))
    #expect(scene.menuTitle("toggle-panel") == "Show Side Panel")
    scene.narrow = false
    #expect(scene.shownPanel(of: session) == .inbox, "there again in a wide window")
}
