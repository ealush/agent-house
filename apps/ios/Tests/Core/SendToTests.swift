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

/// box, and mac behind it: each lists what runs there when it's asked, and has no live stream.
private final class House: HTTPTransport, @unchecked Sendable {
    struct Now {
        /// What runs on each; nil: it doesn't answer.
        var box: [String]? = ["a"], mac: [String]? = ["b"]
        /// Whether box sees mac.
        var macOnline = true
        /// A send's answer is lost.
        var losesAnswers = false
        var sent: [(path: String, id: String?)] = []
        var macAsked = 0
    }
    private let lock = NSLock()
    private var kept = Now()
    var now: Now { get { lock.withLock { kept } } set { lock.withLock { kept = newValue } } }

    static func list(_ name: String, _ uids: [String], macOnline: Bool) -> Data {
        let windows = uids.map { #"{"id":"@\#($0)","uid":"\#($0)","name":"\#($0)","title":"\#($0)","statusSource":"hook","project":"app","projectPath":"~/code/app","status":"idle","activity":1,"agent":"claude"}"# }
        let hosts = #"[{"name":"box","self":\#(name == "box"),"online":true},{"name":"mac","self":\#(name == "mac"),"online":\#(macOnline)}]"#
        return Data(#"{"api":28,"hostname":"\#(name)","windows":[\#(windows.joined(separator: ","))],"history":[],"hosts":\#(hosts)}"#.utf8)
    }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        func answer(_ status: Int, _ body: Data) -> (Data, HTTPURLResponse) { (body, HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!) }
        let path = request.url!.path, far = path.hasPrefix("/h/mac/")
        let now = lock.withLock {
            if path == "/h/mac/api/state" { kept.macAsked += 1 }
            if path.hasSuffix("/send") {
                let body = (try? JSONSerialization.jsonObject(with: request.httpBody ?? Data())) as? [String: Any]
                kept.sent.append((path, body?["id"] as? String))
            }
            return kept
        }
        guard now.box != nil else { throw URLError(.cannotConnectToHost) }
        // As the host says it (`peers.get`): one it doesn't see is offline.
        if far, !now.macOnline || now.mac == nil { return answer(502, Data(#"{"error":"host mac is offline"}"#.utf8)) }
        if path.hasSuffix("/api/state") { return answer(200, Self.list(far ? "mac" : "box", (far ? now.mac : now.box) ?? [], macOnline: now.macOnline)) }
        if path.hasSuffix("/send") {
            if now.losesAnswers { throw URLError(.networkConnectionLost) }
            return answer(200, Data(#"{"outcome":"delivered","windowId":"@1","resumed":false,"queued":0}"#.utf8))
        }
        return answer(404, Data("{}".utf8))
    }
    func upload(for request: URLRequest, body: UploadBody, progress: @escaping @Sendable (Double) -> Void) async throws -> (Data, HTTPURLResponse) { try await data(for: request) }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.cannotConnectToHost) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

/// The app's hub on that house, once it has heard from both.
@MainActor
private func hub(_ house: House) async -> HubStore {
    let hub = HubStore(api: APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: house, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c")))
    hub.start()
    await eventually("both have said what runs there") { hub.row("a") != nil && hub.row("mac/b") != nil }
    return hub
}

/// `change`, and the app asks again until it sees it.
@MainActor
private func after(_ what: Comment, in house: House, _ hub: HubStore, _ change: (inout House.Now) -> Void, sees: () -> Bool) async {
    change(&house.now)
    hub.refresh()
    hub.refresh(host: "mac")
    await eventually(what, sees)
}

// The session it was going to ended while the sheet was open.
@MainActor
@Test(arguments: ["b", "mac/b"])
func aSessionThatEndedMeanwhileIsSaidNotSwappedForANewOne(key: String) async throws {
    let house = House()
    house.now.box = ["a", "b"]
    let hub = await hub(house)
    defer { hub.stop() }
    let model = SendToModel(hub: hub)
    model.text = "The plan so far"
    model.target = .session(key)
    #expect(model.canSend && !model.pickedEnded)
    await after("it ends", in: house, hub, { if key == "b" { $0.box = ["a"] } else { $0.mac = [] } }) { hub.row(key) == nil }

    #expect(model.pickedEnded, "the sheet says so by itself")
    #expect(await model.send() == .stays, "no new session was asked for")
    #expect(model.error == "“b” has ended. Choose where this goes.")
    #expect(model.text == "The plan so far" && model.target == .unchosen && !model.canSend)
    #expect(await model.send() == .stays)
    #expect(house.now.sent.isEmpty)

    model.target = .session("a")
    #expect(model.error == nil && model.canSend)
    #expect(await model.send() == .sent(queued: false, title: "a"))
    #expect(house.now.sent.map(\.path) == ["/api/sessions/a/send"])
}

// A machine that's away takes its rows out of every list. Its sessions haven't ended: the choice stays, Send says what the host
// says, and once the machine is back it goes there, as the same message.
@MainActor
@Test func aMachineThatIsAwayHasNotEndedItsSessions() async throws {
    let house = House(), hub = await hub(house)
    defer { hub.stop() }
    let model = SendToModel(hub: hub)
    model.text = "The plan so far"
    model.target = .session("mac/b")
    func stays(_ when: Comment) {
        model.look()
        #expect(!model.pickedEnded && model.target == .session("mac/b") && model.canSend, when)
        #expect(model.away?.key == "mac/b" && model.away?.name == "b · mac", when)
    }
    await after("box loses sight of it", in: house, hub, { $0.macOnline = false }) { hub.row("mac/b") == nil }
    stays("away")
    #expect(await model.send() == .stays, "not a new session's")
    #expect(model.error == "host mac is offline" && model.target == .session("mac/b") && model.text == "The plan so far")

    let asked = house.now.macAsked
    await after("box sees it again, and it hasn't answered", in: house, hub, { $0.macOnline = true; $0.mac = nil }) { house.now.macAsked > asked }
    #expect(hub.row("mac/b") == nil)
    stays("back, and not heard from")

    await after("it answers", in: house, hub, { $0.mac = ["b"] }) { hub.row("mac/b") != nil }
    #expect(model.away == nil && !model.pickedEnded && model.target == .session("mac/b"))
    #expect(await model.send() == .sent(queued: false, title: "b"))
    let sent = house.now.sent
    #expect(sent.map(\.path) == ["/h/mac/api/sessions/b/send", "/h/mac/api/sessions/b/send"])
    #expect(sent[0].id != nil && sent[0].id == sent[1].id)
}

// Away, and back without it: then its own list says so.
@MainActor
@Test func aSessionThatEndedWhileItsMachineWasAwayIsSaidOnceItIsBack() async throws {
    let house = House(), hub = await hub(house)
    defer { hub.stop() }
    let model = SendToModel(hub: hub)
    model.text = "The plan so far"
    model.target = .session("mac/b")
    await after("box loses sight of it", in: house, hub, { $0.macOnline = false }) { hub.row("mac/b") == nil }
    #expect(!model.pickedEnded)
    await after("it's back without it", in: house, hub, { $0.macOnline = true; $0.mac = [] }) { model.pickedEnded }
    model.look()
    #expect(model.target == .unchosen && model.error == "“b” has ended. Choose where this goes.")
}

// The connection to the host itself: lost, and begun again.
@MainActor
@Test(arguments: ["a", "mac/b"])
func aLostConnectionEndsNothing(key: String) async throws {
    let house = House(), hub = await hub(house)
    defer { hub.stop() }
    let model = SendToModel(hub: hub)
    model.text = "The plan so far"
    model.target = .session(key)
    func stays(_ when: Comment) { model.look(); #expect(model.target == .session(key) && model.error == nil && model.canSend, when) }
    await after("box can't be reached", in: house, hub, { $0.box = nil }) { hub.hub.phase.isLost }
    stays("lost")
    // Every other machine is forgotten with the connection, and asked again with the next.
    hub.stop()
    stays("stopped")
    house.now.box = ["a"]
    hub.start()
    stays("begun again")
    await eventually("it's heard from again") { hub.row(key) != nil && !hub.hub.phase.isLost }
    stays("back")
    #expect(await model.send() == .sent(queued: false, title: String(key.suffix(1))))
}

// Last time's list, shown until the host answers, decides nothing.
@MainActor
@Test func lastTimesListEndsNothing() throws {
    let hub = HubStore(api: APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: House(), credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c")))
    let old = try JSONDecoder().decode(HubStateDTO.self, from: House.list("box", ["c"], macOnline: true))
    hub.useCache(HubStore.StateCache(load: { old }, store: { _ in }))
    #expect(hub.row("c") != nil && hub.row("a") == nil)
    #expect(!hub.hasEnded("a") && !hub.hasEnded("c") && !hub.hasEnded("mac/b"))
}

@MainActor
@Test func aNewSessionIsOnlyWhatWasChosen() async throws {
    let house = House(), hub = await hub(house)
    defer { hub.stop() }
    let model = SendToModel(hub: hub)
    model.text = "The plan so far"
    #expect(await model.send() == .new)
    model.target = .session("a")
    await after("it ends", in: house, hub, { $0.box = [] }) { hub.row("a") == nil }
    model.look()
    #expect(model.target == .unchosen && !model.canSend, "said as it ends, before Send")
    model.target = .new
    #expect(await model.send() == .new)
}

@MainActor
@Test func sentAgainAfterALostAnswerItsTheSameMessage() async throws {
    let house = House(), hub = await hub(house)
    defer { hub.stop() }
    let model = SendToModel(hub: hub)
    model.text = "The plan so far"
    model.target = .session("a")
    house.now.losesAnswers = true
    #expect(await model.send() == .stays)
    #expect(model.error != nil && model.canSend && model.text == "The plan so far")
    house.now.losesAnswers = false
    #expect(await model.send() == .sent(queued: false, title: "a"))
    let ids = house.now.sent.map(\.id)
    #expect(ids.count == 2 && ids[0] != nil && ids[0] == ids[1])
}
