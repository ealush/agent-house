import Foundation
import Testing
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// Updating the hub's host from GitHub (`HostUpdater`, `apps/server/server/update.ts`): the
// app sends what it gates on, says what the host answers (a refusal, a failed build's log,
// already current), and after an update waits to see the host run what it built.

/// A host that answers the version and update routes as told, and keeps what it was sent.
private actor UpdateHost {
    var commit = "aaaaaaaa11111111"
    var update: (status: Int, body: String) = (200, "")
    var restartsAfter = 0
    /// Extra fields of the check's answer and the version's (a host that records what it runs), as JSON members.
    var checkExtra = ""
    var versionExtra = ""
    var behind = 3
    struct Sent: Decodable { let check: Bool?; let requires: [String: Int]; let house: Bool? }
    /// On a hub: the House as each next version answer says it (the last one stays).
    var houses: [String] = []
    private(set) var sent: [Sent] = []
    private var versionAsks = 0

    func answer(_ request: URLRequest) -> (Int, String) {
        switch (request.httpMethod ?? "GET", request.url!.path) {
        case ("GET", "/api/system/version"):
            versionAsks += 1
            // Down while it restarts, for `restartsAfter` asks.
            if versionAsks <= restartsAfter { return (502, #"{"error":"bad gateway"}"#) }
            let house = houses.count > 1 ? houses.removeFirst() : houses.first ?? ""
            return (200, #"{"api":28,"commit":"\#(commit)","branch":"main","committedAt":"2026-11-28T10:00:00+00:00","subject":"what runs","clean":true,"appReleases":["1.0","1.1"]\#(versionExtra)\#(house)}"#)
        case ("POST", "/api/system/update"):
            guard let body = try? JSONDecoder().decode(Sent.self, from: request.httpBody ?? Data()) else { return (400, #"{"error":"bad body"}"#) }
            sent.append(body)
            if body.check == true {
                return (200, #"{"current":{"commit":"\#(commit)","branch":"main","committedAt":"2026-11-28T10:00:00+00:00","subject":"what runs","clean":true,"appReleases":["1.0"]},"target":{"commit":"bbbbbbbb22222222","committedAt":"2026-11-28T12:00:00+00:00","subject":"newer"},"behind":\#(behind),"missing":[]\#(checkExtra)}"#)
            }
            return update
        default:
            return (404, #"{"error":"not found"}"#)
        }
    }

    func set(behind: Int, check: String = "", version: String = "") {
        self.behind = behind
        checkExtra = check
        versionExtra = version
    }

    func set(houses: [String]) { self.houses = houses }

    func set(update: (Int, String), restartsAfter: Int = 0, thenCommit: String? = nil) {
        self.update = update
        self.restartsAfter = restartsAfter
        versionAsks = 0
        if let thenCommit { commit = thenCommit }
    }
}

private struct UpdateTransport: HTTPTransport {
    let host: UpdateHost
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (status, body) = await host.answer(request)
        return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }
    func upload(for request: URLRequest, fromFile file: URL) async throws -> (Data, HTTPURLResponse) { fatalError("not used") }
    func upload(for request: URLRequest, body: UploadBody, progress: @escaping @Sendable (Double) -> Void) async throws -> (Data, HTTPURLResponse) { fatalError("not used") }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { fatalError("not used") }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

@MainActor
private func updater(_ host: UpdateHost, requires: [String: Int] = ["notes": 2, "spaces": 3]) -> HostUpdater {
    let api = APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: UpdateTransport(host: host), credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c"))
    return HostUpdater(api: api, requires: requires, restartTries: 5, pause: { _ in })
}

@MainActor
@Test func theHostSaysWhatItRunsAndAChecksSaysWhatGitHubHasSendingWhatThisAppNeeds() async throws {
    let host = UpdateHost()
    let model = updater(host)
    await model.loadVersion()
    #expect(model.version?.short == "aaaaaaaa")
    #expect(model.version?.appReleases == ["1.0", "1.1"])
    await model.lookForUpdate()
    #expect(model.phase == .idle)
    #expect(model.check?.behind == 3)
    #expect(model.check?.target.subject == "newer")
    let sent = try #require(await host.sent.last)
    #expect(sent.check == true)
    #expect(sent.requires == ["notes": 2, "spaces": 3])
}

@MainActor
@Test func anUpdateSendsWhatThisAppNeedsAndWaitsToSeeTheHostRunWhatItBuilt() async throws {
    let host = UpdateHost()
    let model = updater(host)
    await host.set(update: (200, #"{"ok":true,"updated":true,"from":"aaaaaaaa11111111","to":"bbbbbbbb22222222","restarting":true}"#), restartsAfter: 2, thenCommit: "bbbbbbbb22222222")
    await model.update()
    #expect(model.phase == .idle)
    #expect(model.version?.commit == "bbbbbbbb22222222")
    #expect(model.error == nil && model.buildLog == nil)
    let sent = try #require(await host.sent.last)
    #expect(sent.check == nil)
    #expect(sent.requires == ["notes": 2, "spaces": 3])
}

@MainActor
@Test func anUpdateThatFindsTheHostCurrentSaysSoAndNothingRestarts() async {
    let host = UpdateHost()
    let model = updater(host)
    await host.set(update: (200, #"{"ok":true,"updated":false,"from":"aaaaaaaa11111111","to":"aaaaaaaa11111111","restarting":false}"#))
    await model.update()
    #expect(model.phase == .idle)
    #expect(model.alreadyCurrent)
}

@MainActor
@Test func aFailedBuildKeepsItsLogAndARefusalItsReason() async {
    let host = UpdateHost()
    let model = updater(host)
    await host.set(update: (500, #"{"error":"ERR_PNPM_OUTDATED_LOCKFILE build-broke","code":"build_failed"}"#))
    await model.update()
    #expect(model.phase == .idle)
    #expect(model.buildLog?.contains("build-broke") == true)
    #expect(model.error == nil)

    await host.set(update: (409, #"{"error":"No server on GitHub serves this app yet: main lacks spaces 3.","code":"no_matching_server"}"#))
    await model.update()
    #expect(model.buildLog == nil)
    #expect(model.error == "No server on GitHub serves this app yet: main lacks spaces 3.")
}

@MainActor
@Test func theHubCallsItsHostBehindByWhatItLacksOfThisApp() throws {
    let api = APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: UpdateTransport(host: UpdateHost()), credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c"))
    let hub = HubStore(api: api)
    // Before the host answers: nothing to say.
    #expect(hub.hostBehind.isEmpty)
    #expect(hub.hostUpdate.requires == AppProtocol.requires)
}

// 2026-12-02: a host whose checkout was pulled by hand, unbuilt and not restarted, ran old code
// while its check said "Up to date with GitHub.". A host that records what it runs (#429) says
// so (`running`) and why the checkout as it is needs building (`rebuild`); one from before doesn't.
@MainActor
@Test func aCheckWithNothingBehindButARebuildSaysWhyAndWhatRuns() async throws {
    let host = UpdateHost()
    let model = updater(host)
    let running = #","running":{"commit":"9999999933333333","startedAt":"2026-12-02T12:44:00.000Z"}"#
    await host.set(behind: 0, check: running + #","rebuild":{"code":"checkout_moved","message":"The host runs 99999999, but its checkout is at aaaaaaaa: it moved without a build and a restart. Updating builds it and restarts into it."}"#, version: running)
    await model.loadVersion()
    #expect(model.version?.running == HostRunning(commit: "9999999933333333", startedAt: "2026-12-02T12:44:00.000Z"))
    #expect(model.version?.running?.short == "99999999")
    await model.lookForUpdate()
    let check = try #require(model.check)
    #expect(check.rebuild?.code == "checkout_moved")
    #expect(check.running?.commit == "9999999933333333")
    // The check's `current` is the checkout alone: what runs stays what the version said, and the check.
    #expect(model.version?.commit == "aaaaaaaa11111111")
    #expect(model.version?.running?.commit == "9999999933333333", "a check keeps what runs")
    #expect(check.summary.hasPrefix("The host runs 99999999, but its checkout is at aaaaaaaa"))
    #expect(!check.summary.contains("Up to date"))
}

@MainActor
@Test func aHostFromBeforeSaysNeitherAndReadsAsBefore() async throws {
    let host = UpdateHost()
    let model = updater(host)
    await host.set(behind: 0)
    await model.loadVersion()
    #expect(model.version?.running == nil)
    await model.lookForUpdate()
    let check = try #require(model.check)
    #expect(check.rebuild == nil && check.running == nil)
    #expect(check.summary == "Up to date with GitHub.")
    await host.set(behind: 2)
    await model.lookForUpdate()
    #expect(model.check?.summary == "GitHub’s main is 2 commits ahead: bbbbbbbb, “newer”.")
}

@MainActor
@Test func whatGitHubHasComesFirstThenWhatNeedsBuilding() async throws {
    let host = UpdateHost()
    let model = updater(host)
    await host.set(behind: 1, check: #","rebuild":{"code":"checkout_moved","message":"The host runs 99999999."}"#)
    await model.lookForUpdate()
    #expect(model.check?.summary == "GitHub’s main is 1 commit ahead: bbbbbbbb, “newer”.")
    await host.set(behind: 0, check: #","rebuild":{"code":"build_older","message":"The host’s page was built before its checkout last moved to aaaaaaaa. Updating builds it again and restarts."}"#)
    await model.lookForUpdate()
    #expect(model.check?.summary.hasPrefix("The host’s page was built before") == true)
}

/// One other machine on the hub's Version, at `phase` of the House update to `to`.
private func houseAnswer(to: String, hub: String = "updated", machines: [(name: String, commit: String, phase: String?, online: Bool)]) -> String {
    let rows = machines.map { m in
        let update = m.phase.map { #"{"phase":"\#($0)","at":1,"reason":null,"code":null}"# } ?? "null"
        return #"{"id":"h-\#(m.name)","name":"\#(m.name)","online":\#(m.online),"os":"darwin","commit":"\#(m.commit)","version":"\#(m.commit.prefix(8))","updates":true,"update":\#(update)}"#
    }
    return #","house":{"to":"\#(to)","startedAt":1,"hub":"\#(hub)"},"hosts":[\#(rows.joined(separator: ","))]"#
}

@MainActor
@Test func onAHubTheUpdateCoversTheHouseAndIsFollowedUntilEveryMachineHereSaid() async throws {
    let host = UpdateHost()
    let model = updater(host)
    let to = "bbbbbbbb22222222"
    // Before: one machine here behind, one away. Then the hub back on it, and each machine in turn.
    await host.set(houses: [
        houseAnswer(to: to, machines: [("mini", "aaaaaaaa11111111", nil, true), ("laptop", "aaaaaaaa11111111", nil, false)]),
        houseAnswer(to: to, hub: "updating", machines: [("mini", "aaaaaaaa11111111", "waiting", true), ("laptop", "aaaaaaaa11111111", "waiting", false)]),
        houseAnswer(to: to, machines: [("mini", "aaaaaaaa11111111", "asked", true), ("laptop", "aaaaaaaa11111111", "waiting", false)]),
        houseAnswer(to: to, machines: [("mini", "aaaaaaaa11111111", "updating", true), ("laptop", "aaaaaaaa11111111", "waiting", false)]),
        houseAnswer(to: to, machines: [("mini", to, "updated", true), ("laptop", "aaaaaaaa11111111", "waiting", false)]),
    ])
    await model.loadVersion()
    #expect(model.others.map(\.name) == ["mini", "laptop"])
    await model.lookForUpdate()
    #expect(model.others.count == 2, "a check keeps the House the version said")
    #expect(model.behindHere == 2)
    await host.set(update: (200, #"{"ok":true,"updated":true,"from":"aaaaaaaa11111111","to":"\#(to)","restarting":true}"#), thenCommit: to)
    await model.update(house: true)
    #expect(model.phase == .idle)
    let sent = try #require(await host.sent.last)
    #expect(sent.house == true)
    #expect(model.version?.hosts?.first?.update?.phase == "updated", "followed until the machine here said; the one away isn't waited for")
    #expect(!HostUpdater.houseBusy(model.version))
    #expect(model.version?.hosts?.last?.update?.phase == "waiting")
}

@MainActor
@Test func aHostAloneSendsNoHouse() async throws {
    let host = UpdateHost()
    let model = updater(host)
    await host.set(update: (200, #"{"ok":true,"updated":false,"from":"aaaaaaaa11111111","to":"aaaaaaaa11111111","restarting":false}"#))
    await model.loadVersion()
    #expect(model.others.isEmpty)
    await model.update()
    #expect(try #require(await host.sent.last).house == nil)
    #expect(model.alreadyCurrent)
}
