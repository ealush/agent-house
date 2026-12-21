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

// Settings → Hosts (docs/spec/20-one-house.md, HSE-7): the machines of a House, changing one,
// and adding one with a code nobody keeps.

/// A hub with the machines it's given.
private final class House: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var seen: [(line: String, body: [String: Any])] = []
    var machines: [[String: Any]] = [
        ["id": "h-box", "name": "box", "kind": "local", "os": "linux", "online": true, "lastSeenAt": NSNull(), "draining": false, "problem": NSNull(), "createdAt": 1, "version": NSNull(), "features": [:], "agents": [], "roots": []],
        ["id": "h-mac", "name": "mac", "kind": "runner", "os": "darwin", "online": true, "lastSeenAt": NSNull(), "draining": false, "problem": NSNull(), "createdAt": 2, "version": "5e0367f", "features": ["multiHostExecution": 4],
         "agents": [["id": "shell", "name": "Shell", "available": true], ["id": "claude", "name": "Claude Code", "available": true], ["id": "codex", "name": "Codex", "available": false]], "roots": ["~/code"]],
    ]
    var refuse: (status: Int, body: [String: Any])?
    var summary: [String: Any]?

    var lines: [String] { lock.withLock { seen.map(\.line) } }
    var bodies: [[String: Any]] { lock.withLock { seen.map(\.body) } }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        let path = request.url!.path, method = request.httpMethod ?? "GET"
        lock.withLock { seen.append(("\(method) \(path)\(request.url!.query.map { "?\($0)" } ?? "")", body)) }
        func answer(_ object: Any, status: Int = 200) -> (Data, HTTPURLResponse) {
            (try! JSONSerialization.data(withJSONObject: object), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
        }
        if let refuse { return answer(refuse.body, status: refuse.status) }
        switch (method, path) {
        case ("GET", "/api/hosts"): return answer(["hosts": machines].merging(summary.map { ["summary": $0] } ?? [:]) { _, new in new })
        case ("POST", "/api/harnesses/check"): return answer(["agents": [], "suggestions": []])
        case ("POST", "/api/hosts/pair"): return answer(["code": "4821-7730", "ttlMinutes": 10])
        case ("POST", _): return answer(["ok": true, "ms": 12])
        case ("DELETE", _): return answer(["ok": true, "processesStopped": false])
        case ("PATCH", _):
            var machine = machines.first { path.hasSuffix($0["id"] as! String) }!
            machine.merge(body) { _, new in new }
            return answer(machine)
        default: return answer(["error": "not found"], status: 404)
        }
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { fatalError("not used") }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

private func client(_ house: House) -> APIClient {
    APIClient(origin: URL(string: "https://box.tail.ts.net")!, transport: house, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c"))
}

private func state(_ version: Int?) throws -> HubStateDTO {
    let features = version.map { #","features":{"multiHostExecution":\#($0)}"# } ?? ""
    return try JSONDecoder().decode(HubStateDTO.self, from: Data(#"{"api":28,"hostname":"box","windows":[],"history":[]\#(features)}"#.utf8))
}

private func row(_ uid: String, host: String? = nil, isLocal: Bool = true) throws -> SessionRow {
    let there = host.map { #","host":{"id":"\#($0)","name":"mac","online":true}"# } ?? ""
    let json = #"{"id":"@\#(uid)","uid":"\#(uid)","name":"\#(uid)","statusSource":"hook","project":"app","projectPath":"~/app","status":"idle","activity":1\#(there)}"#
    return SessionRow(key: uid, host: isLocal ? "box" : "peer", isLocal: isLocal, dto: try JSONDecoder().decode(SessionDTO.self, from: Data(json.utf8)))
}

@Test func hostsAreOfferedByAHubAloneAndNotByAnOlderOne() throws {
    #expect(Machines.managed(try state(2)), "that's how the first machine is added")
    #expect(Machines(try state(2)) == nil)
    for older in [try state(1), try state(nil), nil] { #expect(!Machines.managed(older)) }
}

@MainActor
@Test func thePageListsTheHubAndTheMachinesThatJoinedIt() async throws {
    let house = House()
    house.machines.reverse()
    house.machines.append(["id": "h-odd", "name": "odd", "kind": "soon", "online": true])
    let model = HostsModel(api: client(house))
    await model.load(endpoint: try HostEndpoint("https://box.tail.ts.net"))
    #expect(model.loaded && model.error == nil)
    #expect(model.machines.map(\.name) == ["box", "mac"], "the hub first; a kind it doesn't know is left out")
    #expect(model.address?.absoluteString == "https://box.tail.ts.net")
    let mac = try #require(model.machine("h-mac"))
    #expect(HouseRules.agents(mac).map(\.name) == ["Claude Code"], "what it can run, shells aside")
    #expect(HouseRules.system(mac.os) == "macOS" && HouseRules.status(mac) == "Online" && HouseRules.lastSeen(mac) == nil)
}

@MainActor
@Test func whatKeepsAMachineOutOfStepIsShownAndItsAgentsAreCheckedAgain() async throws {
    let house = House()
    let model = HostsModel(api: client(house))
    await model.load(endpoint: nil)
    #expect(model.summary == nil && model.machine("h-mac")?.attention == nil, "an older hub says nothing of it")
    house.machines[1]["attention"] = [["kind": "agent", "text": "Codex isn’t installed there."]]
    house.summary = ["attention": 1, "text": "mac needs attention."]
    await model.load(endpoint: nil)
    #expect(model.summary?.text == "mac needs attention." && model.machine("h-mac")?.attention?.map(\.text) == ["Codex isn’t installed there."])

    let hub = { (version: Int) in try JSONDecoder().decode(HubStateDTO.self, from: Data(#"{"api":28,"hostname":"box","windows":[],"history":[],"features":{"hostPresets":\#(version)}}"#.utf8)) }
    #expect(!HouseRules.checksAgents(try #require(model.machine("h-mac")), state: try hub(3)), "its ah is too old")
    house.machines[1]["features"] = ["hostPresets": 2]
    house.machines[1]["attention"] = [[String: Any]]()
    house.summary = ["attention": 0, "text": "All in step."]
    let mac = try #require(model.machine("h-mac"))
    await model.checkAgents(mac)
    #expect(Array(house.lines.suffix(2)) == ["POST /api/harnesses/check?host=h-mac", "GET /api/hosts"])
    #expect(model.summary?.attention == 0 && model.machine("h-mac")?.attention?.isEmpty == true && model.checking == nil)
    #expect(HouseRules.checksAgents(try #require(model.machine("h-mac")), state: try hub(2)))
    #expect(!HouseRules.checksAgents(try #require(model.machine("h-mac")), state: try hub(1)))
    #expect(!HouseRules.checksAgents(try #require(model.machine("h-box")), state: try hub(3)), "the hub's are in Settings → Agents")
}

@Test func aMachineAwaySaysWhenItWasLastThere() {
    let away = HouseHostDTO(id: "a", name: "nas", kind: "runner", online: false, lastSeenAt: 1_790_000_000, draining: true)
    #expect(HouseRules.status(away) == "Unavailable", "away says more than draining")
    #expect(HouseRules.lastSeen(away) == Date(timeIntervalSince1970: 1_790_000_000))
    #expect(HouseRules.status(HouseHostDTO(id: "b", name: "b", kind: "runner", online: true, draining: true)) == "Draining")
    #expect(HouseRules.system("linux") == "Linux" && HouseRules.system("freebsd") == "freebsd" && HouseRules.system(nil) == nil)
}

@Test func theSessionsOnAMachineAreTheHubsOwnList() throws {
    let rows = [try row("a"), try row("b", host: "h-mac"), try row("c", host: "h-mac"), try row("d", isLocal: false)]
    let box = HouseHostDTO(id: "h-box", name: "box", kind: "local", online: true), mac = HouseHostDTO(id: "h-mac", name: "mac", kind: "runner", online: true)
    #expect(HouseRules.sessions(on: box, rows: rows) == 1, "not a peer's")
    #expect(HouseRules.sessions(on: mac, rows: rows) == 2)
    #expect(HouseRules.removal(mac, sessions: 2).hasPrefix("Its 2 running sessions keep running there, but this host no longer sees them."))
    #expect(HouseRules.removal(mac, sessions: 1).hasPrefix("Its running session keeps running there"))
    #expect(HouseRules.sessionWords(0) == "No sessions" && HouseRules.sessionWords(1) == "1 session")
}

@MainActor
@Test func aMachineIsRenamedPausedTestedAndLetGo() async throws {
    let house = House()
    let model = HostsModel(api: client(house))
    await model.load(endpoint: nil)
    let asked = house.lines.count
    await model.rename(try #require(model.machine("h-mac")), to: "  ")
    await model.rename(try #require(model.machine("h-mac")), to: "mac")
    #expect(house.lines.count == asked, "nothing to change")
    await model.rename(try #require(model.machine("h-mac")), to: " studio ")
    #expect(model.machine("h-mac")?.name == "studio")
    #expect(house.bodies.last?["name"] as? String == "studio" && house.bodies.last?["draining"] == nil)
    await model.setDraining(try #require(model.machine("h-mac")), true)
    #expect(model.machine("h-mac")?.draining == true && house.bodies.last?["draining"] as? Bool == true && house.bodies.last?["name"] == nil)
    await model.test(try #require(model.machine("h-mac")))
    #expect(model.answers["h-mac"] == .answered(12))
    let mac = try #require(model.machine("h-mac"))
    #expect(await model.remove(mac))
    #expect(model.machines.map(\.name) == ["box"])
    #expect(Array(house.lines.suffix(4)) == ["PATCH /api/hosts/h-mac", "PATCH /api/hosts/h-mac", "POST /api/hosts/h-mac/test", "DELETE /api/hosts/h-mac"])
}

@MainActor
@Test func whatTheHostSaysWhenItCantIsShown() async throws {
    let house = House()
    let model = HostsModel(api: client(house))
    await model.load(endpoint: nil)
    let mac = try #require(model.machine("h-mac"))
    house.refuse = (503, ["error": "mac is unavailable", "code": "host_unavailable"])
    await model.test(mac)
    #expect(model.answers["h-mac"] == .failed("mac is unavailable"))
    #expect(await !model.remove(mac))
    #expect(model.error == "mac is unavailable" && model.machines.count == 2, "still there")
}

@Test func thePageIsReadAgainWhenAMachineJoinsOrChanges() throws {
    func listed(_ json: String) throws -> HubStateDTO {
        try JSONDecoder().decode(HubStateDTO.self, from: Data(#"{"api":28,"hostname":"box","windows":[],"history":[],"executionHosts":\#(json)}"#.utf8))
    }
    let alone = HouseRules.changes(try state(4))
    let two = HouseRules.changes(try listed(#"[{"id":"a","name":"box","kind":"local","online":true},{"id":"b","name":"mac","kind":"runner","online":true}]"#))
    let away = HouseRules.changes(try listed(#"[{"id":"a","name":"box","kind":"local","online":true},{"id":"b","name":"mac","kind":"runner","online":false,"lastSeenAt":5}]"#))
    #expect(alone == "" && two != alone && away != two)
    // Updated and connected again before it was ever seen to be away.
    func connected(_ n: Int) throws -> String {
        HouseRules.changes(try listed(#"[{"id":"b","name":"mac","kind":"runner","online":true,"connection":\#(n)}]"#))
    }
    #expect(try connected(3) != connected(4))
}

@MainActor
@Test func addingAMachineShowsItsCommandUntilItJoins() async throws {
    let house = House()
    let api = client(house)
    let there = [HouseHostDTO(id: "h-box", name: "box", kind: "local", online: true)]
    let model = AddMachineModel(api: api, machines: there)
    let now = Date(timeIntervalSince1970: 1_000)
    await model.ask(address: URL(string: "https://box.tail.ts.net/")!, now: now)
    #expect(model.command == "ah join https://box.tail.ts.net 4821-7730")
    #expect(model.minutes == 10 && !model.expired(at: now.addingTimeInterval(599)) && model.expired(at: now.addingTimeInterval(600)))
    #expect(house.lines == ["POST /api/hosts/pair"], "the code is in no address")
    model.seen(there)
    #expect(model.joined == nil && model.command != nil)
    model.seen(there + [HouseHostDTO(id: "h-new", name: "studio", kind: "runner", online: true)])
    #expect(model.joined?.name == "studio" && model.command == nil, "joined: the code is gone")
}

@MainActor
@Test func theCodeGoesWhenTheSheetCloses() async throws {
    let model = AddMachineModel(api: client(House()), machines: [])
    await model.ask(address: URL(string: "https://box.tail.ts.net")!)
    #expect(model.command != nil)
    model.close()
    #expect(model.command == nil && model.until == nil)
    await model.ask(address: URL(string: "https://box.tail.ts.net")!)
    #expect(model.command == nil, "an answer that comes after it closed isn't kept")
}

@MainActor
@Test func aCodeThatRanOutIsForgotten() async throws {
    let model = AddMachineModel(api: client(House()), machines: [])
    let address = URL(string: "https://box.tail.ts.net")!, now = Date(timeIntervalSince1970: 1_000)
    await model.ask(address: address, now: now)
    model.runOut(at: now.addingTimeInterval(599))
    #expect(model.command != nil && !model.ranOut)
    model.runOut(at: now.addingTimeInterval(600))
    #expect(model.command == nil && model.until == nil && model.ranOut, "only that it ran out is kept")
    await model.ask(address: address, now: now.addingTimeInterval(700))
    #expect(model.command != nil && !model.ranOut)
    model.close()
    model.runOut(at: now.addingTimeInterval(9_000))
    #expect(model.command == nil && !model.ranOut)
}

@MainActor
@Test func aJoinedMachineSaysToPairWithItsHub() async {
    let house = House()
    house.refuse = (409, ["error": "this machine is a host of another House: pair with its hub", "code": "host_not_hub"])
    let model = AddMachineModel(api: client(house), machines: [])
    await model.ask(address: URL(string: "https://box.tail.ts.net")!)
    #expect(model.command == nil && model.error == "this machine is a host of another House: pair with its hub")
}
