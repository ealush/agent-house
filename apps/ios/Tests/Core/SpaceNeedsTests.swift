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
    private let lock = NSLock()
    private var kept: [(path: String, body: Data)] = []
    var sent: [(path: String, body: Data)] { lock.withLock { kept } }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        lock.withLock { kept.append((request.url!.path, request.httpBody ?? Data())) }
        return (Data("{}".utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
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
@MainActor private func desk(windows: [String] = [], history: [String] = [], questions: [String] = [], notices: [String] = [], cutOff: Int = 0, midTurn: Int = 0) throws -> HubStore {
    let all = [window("apples", "idle", space: "Orchard"), window("beans", "idle", space: "Garden"), window("loose", "idle", space: nil)] + windows
    let incidents = cutOff == 0 ? "" : #"{"id":"stop-1","cause":"tmux_server","at":100,"count":\#(cutOff),"midTurn":\#(midTurn)}"#
    let json = """
    {"api":\(HubStateDTO.supportedAPIVersion),"hostname":"desk","features":{"spaces":3,"jobs":3,"askUser":1,"notices":1,"interruptions":2},
     "windows":[\(all.joined(separator: ","))],"history":[\(history.joined(separator: ","))],
     "jobs":{"next":[],"running":[],"waiting":[\(questions.joined(separator: ","))],"uncertain":[]},
     "notices":{"count":\(notices.count),"open":[\(notices.joined(separator: ","))]},
     "interruptions":{"count":\(cutOff),"midTurn":\(midTurn),"incidents":[\(incidents)]}}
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
    let host = DeskHost()
    let model = InterruptionsModel(api: APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPad", client: "c")))
    await model.dismiss("stop-1", only: ["plums", "figs"])
    await model.restoreAll("stop-1", only: ["kale"])
    await model.dismiss("stop-1")
    let sent = try host.sent.map { ($0.path, try #require(try JSONSerialization.jsonObject(with: $0.body) as? [String: Any])) }
    #expect(sent.map(\.0) == ["/api/interruptions/dismiss", "/api/interruptions/restore", "/api/interruptions/dismiss"])
    #expect(sent.map { $0.1["incident"] as? String } == ["stop-1", "stop-1", "stop-1"])
    #expect(sent.map { $0.1["uids"] as? [String] } == [["plums", "figs"], ["kale"], nil], "the whole Inbox's names none: all of them")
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
}
