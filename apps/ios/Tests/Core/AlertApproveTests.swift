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

// Approve on an alert or a Live Activity answers without opening anything: it stands only beside
// words that say all a yes would do (`packages/protocol/approve.json` holds the cases, for the host too).

private func session(_ ask: [String: Any], detail: String?, status: String = "waiting", askId: String? = "p1", project: String = "infra") throws -> SessionDTO {
    var object: [String: Any] = ["id": "@1", "uid": "u1", "name": "keys", "title": "Rotate keys", "statusSource": "hook", "project": project, "projectPath": "/p/infra", "status": status, "command": "claude", "agent": "claude", "answerable": true, "ask": ask]
    if let askId { object["askId"] = askId }
    if let detail { object["detail"] = detail }
    return try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: object))
}

/// A command as the host sends it: drawn under its heading, named beside it, and its line where that's proven.
private func runs(_ command: String, whole: Bool = false) throws -> SessionDTO {
    let rows = command.components(separatedBy: "\n").map { "  \($0)" }.joined(separator: "\n")
    var ask: [String: Any] = ["kind": "command", "text": "Bash command\n\(rows)\nDo you want to proceed?", "cut": false]
    if whole { ask["whole"] = "Wants to run \(command)" }
    return try session(ask, detail: "$ \(command)")
}

/// The dialogs the host is tested on (`apps/server/server/askLine.test.ts`), as it sends each of them.
@Test func theAppPutsApproveWhereItsHostDoesAndNowhereElse() throws {
    struct Case: Decodable {
        struct Sent: Decodable { let ask: AskDTO; let detail: String? }
        let name: String, approve: Bool, project: String, session: Sent, alert: String
    }
    let file = (0..<5).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }.appendingPathComponent("packages/protocol/approve.json")
    let cases = try JSONDecoder().decode([Case].self, from: Data(contentsOf: file))
    #expect(cases.count > 50 && cases.contains { $0.approve })
    for one in cases {
        var dto = try session(["kind": "tool", "text": ""], detail: nil, project: one.project)
        (dto.ask, dto.detail) = (one.session.ask, one.session.detail)
        let asks = AlertWatcher.asks(dto)
        #expect(asks.whole == one.approve, "\(one.name): \(asks.line)")
        // Word for word where it has Approve; elsewhere the two may put it differently.
        if one.approve { #expect(asks.line == one.alert, "\(one.name)") }
        // An Approve that comes anyway (an older host's) sends nothing.
        let yes = NotificationPlan.answer(origin: "o", key: "u1", approve: true, prompt: "p1"), link = DeepLink(route: "u1", host: "box")
        #expect((NotificationResponses.checked(yes, shown: one.alert, asks: dto, link: link) == yes) == one.approve, "\(one.name)")
    }
}

@Test func aHostsWordForALineIsHeldToTheSameRules() throws {
    func whole(_ line: String, detail: String? = "$ ls", _ change: [String: Any] = [:]) throws -> Bool {
        let ask: [String: Any] = ["kind": "command", "text": "Bash command\n  ls\nDo you want to proceed?", "cut": false, "whole": line]
        let dto = try session(ask.merging(change) { $1 }, detail: detail)
        return AskParts.said(dto.ask, detail: dto.detail).whole
    }
    #expect(try whole("Wants to run ls"))
    #expect(try whole("The general-purpose agent wants to run ls"))
    #expect(try !whole("Wants to run ls", detail: "$ rm -rf ./data"))
    #expect(try !whole("Wants to run ls", detail: nil))
    #expect(try !whole("Only looks, wants to run ls"))
    #expect(try !whole("Wants to run ls", ["cut": true]))
    #expect(try !whole("Wants to run ls", ["kind": "tool"]))
    let long = String(repeating: "x", count: 48)
    #expect(try !whole("Wants to run \(long)", detail: "$ \(long)"))
    let old = try runs("pnpm test")
    #expect(!AskParts.said(old.ask, detail: old.detail).whole, "a host that sends no such line")
}

@Test func theAppsOwnAlertsAndActivitiesApproveOnlyWhatTheySay() throws {
    let start = Date()
    func alert(_ dto: SessionDTO) throws -> AlertWatcher.Alert? {
        var watcher = AlertWatcher()
        func row(_ dto: SessionDTO) -> SessionRow { SessionRow(key: "u1", host: "box", isLocal: true, dto: dto) }
        _ = watcher.observe(origin: "h", rows: [row(try session(["kind": "command", "text": "ls"], detail: nil, status: "busy"))], now: start)
        return watcher.observe(origin: "h", rows: [row(dto)], now: start.addingTimeInterval(40)).first
    }
    let whole = try runs("pnpm test", whole: true), more = try runs("git status\nrm -rf ./data")
    #expect(try alert(whole)?.answerable == true)
    #expect(try alert(more)?.answerable == false)
    #expect(SessionActivityRules.state(of: whole, since: 9, privatePreview: false).approvable)
    let shown = SessionActivityRules.state(of: more, since: 9, privatePreview: false)
    #expect(!shown.approvable && shown.prompt == nil)
    #expect(!SessionActivityRules.state(of: whole, since: 9, privatePreview: true).approvable, "a private one says nothing of it")
}

/// What the host pushes (`server/apns.ts activityState`): apps before `whole` cut the line at two rows,
/// so `answerable` is never set for them.
@Test func aLiveActivityOffersApproveOnlyOverALineThatIsWhole() throws {
    func state(_ json: String) throws -> SessionActivityState { try JSONDecoder().decode(SessionActivityState.self, from: Data(json.utf8)) }
    let whole = try state(#"{"phase":"waiting","detail":"Wants to run pnpm test","answerable":false,"whole":true,"prompt":"p1","since":9}"#)
    #expect(whole.approvable && whole.prompt == "p1")
    #expect(try !state(#"{"phase":"waiting","detail":"Wants to run git status … and more","answerable":false,"since":9}"#).approvable)
    #expect(try !state(#"{"phase":"waiting","detail":null,"answerable":false,"whole":true,"since":9}"#).approvable, "it says nothing")
    #expect(try !state(#"{"phase":"working","detail":"Reading","answerable":false,"whole":true,"since":9}"#).approvable)
    #expect(try !state(#"{"phase":"waiting","detail":"Wants to run pnpm test","answerable":true,"since":9}"#).approvable, "an older host's: nothing proves it")
}

@Test func anOlderHostsApproveIsSentOnlyIfItsAlertSaidAllOfIt() throws {
    let link = DeepLink(route: "u1", host: "box")
    let yes = NotificationPlan.answer(origin: "o", key: "u1", approve: true, prompt: "p1")
    let opened = NotificationPlan.openInstead(link, origin: "o", .partly)
    func checked(_ shown: String, _ dto: SessionDTO?, _ plan: NotificationPlan? = nil) -> NotificationPlan { NotificationResponses.checked(plan ?? yes, shown: shown, asks: dto, link: link) }
    let whole = try runs("pnpm test", whole: true), more = try runs("git status\nrm -rf ./data")
    #expect(checked("infra · Wants to run pnpm test", whole) == yes)
    #expect(checked("infra · Wants to run git status", more) == opened)
    #expect(checked("", whole) == opened, "a private alert")
    #expect(checked("infra · Wants to run ls · Wants to run pnpm test", whole) == opened, "a forwarded one, with a note before it")
    #expect(checked("infra · Wants to run pnpm test", try runs("pnpm test")) == opened, "nothing proves it")
    #expect(checked("infra · Wants to run pnpm test", nil, .answer(origin: "o", key: "u1", approve: true, prompt: nil)) == .openInstead(link, origin: "o", .over), "nobody knows for what")
    let no = NotificationPlan.answer(origin: "o", key: "u1", approve: false, prompt: "p1")
    #expect(checked("infra · Wants to run git status", more, no) == no, "a no does nothing nobody read")
    // Nobody read what it would answer now: not sent, even to a host that would refuse it.
    #expect(checked("infra · Wants to run pnpm test", nil) == .openInstead(link, origin: "o", .over))
    #expect(checked("infra · Wants to run ls", try session(["kind": "command", "text": "ls"], detail: nil, askId: "p2")) == .openInstead(link, origin: "o", .changed))
    #expect(checked("infra · Wants to run pnpm test", try session(["kind": "command", "text": "ls"], detail: nil, status: "busy")) == .openInstead(link, origin: "o", .over))
    // An alert that named no request answers the one that was read.
    #expect(checked("infra · Wants to run pnpm test", whole, .answer(origin: "o", key: "u1", approve: true, prompt: nil)) == yes)
    for doubt in [NotificationPlan.Doubt.partly, .changed, .over] {
        #expect(NotificationResponses.failure(.openInstead(link, origin: "o", doubt), error: nil, hostname: "box")?.title == "Nothing was sent")
    }
}

/// A press on a Live Activity: its line has no project before it, and is held to the same.
@Test func aLiveActivitysApproveIsSentOnlyForTheRequestItSaidWhole() throws {
    let whole = try runs("pnpm test", whole: true)
    func press(_ shown: String?, _ dto: SessionDTO?, prompt: String? = "p1") -> NotificationPlan.Doubt? { NotificationResponses.doubt(dto, prompt: prompt, shown: shown, as: { AskParts.said($0.ask, detail: $0.detail) }) }
    #expect(press("Wants to run pnpm test", whole) == nil)
    #expect(press("Wants to run pnpm test", whole, prompt: nil) == nil)
    #expect(press(nil, whole) == .partly)
    #expect(press("Wants to run pnpm", whole) == .partly)
    #expect(press("Wants to run pnpm test", try runs("pnpm test")) == .partly, "nothing proves it")
    #expect(press("Wants to run pnpm test", whole, prompt: "p2") == .changed)
    #expect(press("Wants to run pnpm test", nil) == .over)
    #expect(press("Wants to run pnpm test", nil, prompt: nil) == .over)
    let ask: [String: Any] = ["kind": "command", "text": "Bash command\n  pnpm test\nDo you want to proceed?", "cut": false, "whole": "Wants to run pnpm test"]
    #expect(press("Wants to run pnpm test", try session(ask, detail: "$ pnpm test", askId: nil), prompt: nil) == .unnamed, "its host couldn't tell the next one from it")
}

/// A host that answers with its state and counts who asked.
private final class Stated: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var asked: [String] = []
    var paths: [String] { lock.withLock { asked } }
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        lock.withLock { asked.append(request.url!.path) }
        let window = #"{"id":"@1","uid":"u1","name":"keys","title":"Rotate keys","statusSource":"hook","project":"infra","projectPath":"/p","status":"waiting","command":"claude","agent":"claude","answerable":true,"askId":"p1","detail":"$ ls","ask":{"kind":"command","text":"ls","cut":false}}"#
        let state = #"{"api":28,"hostname":"box","windows":[\#(window)],"history":[],"presets":[],"features":{}}"#
        return (Data(state.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { fatalError("not used") }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

@MainActor
@Test func anAppJustLaunchedAsksTheHostWhatASessionAsks() async throws {
    let host = Stated()
    let hub = HubStore(api: APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c")))
    let dto = try await hub.asked("u1", prompt: "p1")
    #expect(dto?.askId == "p1" && dto?.detail == "$ ls")
    #expect(host.paths == ["/api/state"])
    #expect(try await hub.asked("gone", prompt: "p1") == nil)
}
