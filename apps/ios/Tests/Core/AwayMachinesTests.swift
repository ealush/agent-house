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

// A machine that goes offline goes from the lists with its sessions, whatever it was saying as it went.

/// A host the test speaks for: what it says is with the hub before `say` returns.
private final class Voice: StateSource, @unchecked Sendable {
    private let lock = NSLock()
    private var listener: AsyncStream<StateUpdate>.Continuation?
    private var events: [String] = []
    private var held: CheckedContinuation<Void, Never>?
    private let holds: Bool
    /// `holds`: whoever asks for its updates waits until `letGo`.
    init(holds: Bool = false) { self.holds = holds }

    var log: [String] { lock.withLock { events } }
    var isAsked: Bool { lock.withLock { held != nil } }
    var isHeard: Bool { lock.withLock { listener != nil && events.contains("start") } }
    func say(_ state: HubStateDTO?, _ phase: ConnectionPhase) { _ = lock.withLock { listener }?.yield(StateUpdate(state: state, phase: phase)) }
    func letGo() { lock.withLock { let waiting = held; held = nil; return waiting }?.resume() }

    func updates() async -> AsyncStream<StateUpdate> {
        if holds { await withCheckedContinuation { waiting in lock.withLock { held = waiting } } }
        let (stream, continuation) = AsyncStream<StateUpdate>.makeStream(bufferingPolicy: .bufferingNewest(1))
        // As a real one begins: nothing known yet.
        continuation.yield(StateUpdate(state: nil, phase: .connecting))
        // Nobody listens any more.
        continuation.onTermination = { [weak self] _ in self?.note("left") }
        lock.withLock { listener = continuation }
        return stream
    }
    private func note(_ event: String) { lock.withLock { events.append(event) } }
    func start() async { note("start") }
    func stop() async { note("stop") }
    func resync() async {}
    func wake(_ turn: Int) async {}
    func rest(_ turn: Int) async {}
    func refresh() async {}
    var isQuiet: Bool { false }
}

private func list(_ name: String, _ uids: [String], macOnline: Bool = true) throws -> HubStateDTO {
    let windows = uids.map { #"{"id":"@\#($0)","uid":"\#($0)","name":"\#($0)","title":"\#($0)","statusSource":"hook","project":"app","projectPath":"~/code/app","status":"idle","activity":1,"agent":"claude"}"# }
    let hosts = #"[{"name":"box","self":\#(name == "box"),"online":true},{"name":"mac","self":\#(name == "mac"),"online":\#(macOnline)}]"#
    return try JSONDecoder().decode(HubStateDTO.self, from: Data(#"{"api":28,"hostname":"\#(name)","windows":[\#(windows.joined(separator: ","))],"history":[],"hosts":\#(hosts)}"#.utf8))
}

private struct Unasked: HTTPTransport {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) { throw URLError(.cannotConnectToHost) }
    func upload(for request: URLRequest, body: UploadBody, progress: @escaping @Sendable (Double) -> Void) async throws -> (Data, HTTPURLResponse) { throw URLError(.cannotConnectToHost) }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.cannotConnectToHost) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

/// A hub whose hosts are voices: the first is its own host's, each after it a machine's as the hub begins to hear it.
@MainActor
private final class Voices {
    private(set) var all: [Voice] = []
    var holdsMachines = false
    private(set) var hub: HubStore!
    init() {
        let api = APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: Unasked(), credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c"))
        hub = HubStore(api: api) { [unowned self] _ in
            let voice = Voice(holds: self.holdsMachines && !self.all.isEmpty)
            self.all.append(voice)
            return voice
        }
    }
}

/// Everything that waits for the main actor now has had its turn.
@MainActor
private func turns() async { for _ in 0..<50 { await Task.yield() } }

@MainActor
private func soon(_ what: Comment, _ done: () -> Bool) async {
    for _ in 0..<1000 where !done() { try? await Task.sleep(for: .milliseconds(10)) }
    #expect(done(), what)
}

// Its host stops seeing it in the moment its own stream drops, which says so with the last list it had. The host's word was first; the
// machine's was already on its way, and put its sessions back for good.
@MainActor
@Test(arguments: [false, true])
func aMachineThatGoesTakesItsSessionsWithIt(hubStops: Bool) async throws {
    let voices = Voices(), hub = voices.hub!
    let on = try list("box", ["a"]), off = try list("box", ["a"], macOnline: false), mac = try list("mac", ["b"])
    var box: Voice!
    for round in 1...20 {
        if round == 1 || hubStops {
            hub.start()
            box = voices.all.last!
            await soon("the hub listens") { box.isHeard && hub.hub.state == nil }
        }
        let before = voices.all.count
        box.say(on, .live)
        await soon("mac is asked") { voices.all.count == before + 1 && voices.all.last!.isHeard }
        let machine = voices.all.last!
        machine.say(mac, .live)
        await soon("mac is heard") { hub.row("mac/b") != nil }
        await turns()

        // One after the other with nothing between them: both wait for the main actor, in this order.
        if hubStops {
            machine.say(mac, .offline("host mac is offline"))
            hub.stop()
        } else {
            box.say(off, .live)
            machine.say(mac, .offline("host mac is offline"))
            await soon("box says that it's gone") { !hub.hosts.contains { $0.name == "mac" && $0.online } }
        }
        await turns()
        #expect(hub.row("mac/b") == nil && hub.peers["mac"] == nil, "round \(round)")
        await soon("its stream is stopped") { machine.log.contains("stop") }
    }
    hub.stop()
}

// Gone before its stream was begun: it isn't begun any more, or it would ask an absent machine for ever.
@MainActor
@Test func aMachineThatGoesBeforeItIsHeardIsNotAskedAnyMore() async throws {
    let voices = Voices(), hub = voices.hub!
    voices.holdsMachines = true
    hub.start()
    await soon("the hub listens") { voices.all.first?.isHeard == true }
    voices.all[0].say(try list("box", ["a"]), .live)
    await soon("mac is about to be asked") { voices.all.count == 2 && voices.all[1].isAsked }
    voices.all[0].say(try list("box", ["a"], macOnline: false), .live)
    await soon("and stopped") { voices.all[1].log.contains("stop") }
    voices.all[1].letGo()
    await soon("nobody listens to it any more") { voices.all[1].log.contains("left") }
    #expect(!voices.all[1].log.contains("start"), "\(voices.all[1].log)")
    hub.stop()
}
