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

/// A host that answers as things are when it's asked, and whose answers can be held on their way back.
private actor SlowHost {
    enum Kind { case read, move }
    private(set) var queued = ["a", "b", "c"]
    private var refuses = false
    private(set) var removed: [String] = []
    private var holding: Set<Kind> = []
    private var held: [(kind: Kind, go: CheckedContinuation<Void, Never>)] = []

    func hold(_ kinds: Set<Kind>) { holding = kinds }
    func waiting(_ kind: Kind) -> Int { held.count { $0.kind == kind } }
    /// The oldest one held goes on its way.
    func letGo(_ kind: Kind) {
        guard let at = held.firstIndex(where: { $0.kind == kind }) else { return }
        held.remove(at: at).go.resume()
    }

    private var list: Data {
        Data("[\(queued.map { #"{"id":"\#($0)","text":"say \#($0)","enter":true,"at":2}"# }.joined(separator: ","))]".utf8)
    }
    private func answer(_ kind: Kind) async -> Data {
        let now = list
        if holding.contains(kind) { await withCheckedContinuation { held.append((kind, $0)) } }
        return now
    }

    func read() async -> Data { await answer(.read) }
    func move(_ id: String, to: Int) async -> Data? {
        if refuses { return nil }
        if let from = queued.firstIndex(of: id) { queued.insert(queued.remove(at: from), at: min(to, queued.count)) }
        return await answer(.move)
    }
    func add(_ id: String) { queued.append(id) }
    func refuse() { refuses = true }
    func remove(_ id: String) {
        queued.removeAll { $0 == id }
        removed.append(id)
    }
}

private struct SlowTransport: HTTPTransport {
    let host: SlowHost

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let url = request.url!
        let ok = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
        if url.path.hasSuffix("/move") {
            let body = (try? JSONSerialization.jsonObject(with: request.httpBody ?? Data())) as? [String: Any]
            if let order = await host.move(url.deletingLastPathComponent().lastPathComponent, to: body?["to"] as? Int ?? 0) { return (order, ok) }
            return (Data(#"{"error":"that message is no longer queued"}"#.utf8), HTTPURLResponse(url: url, statusCode: 404, httpVersion: nil, headerFields: nil)!)
        }
        if request.httpMethod == "DELETE" {
            await host.remove(url.lastPathComponent)
            return (Data(#"{"ok":true,"removed":1}"#.utf8), ok)
        }
        return (await host.read(), ok)
    }

    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { fatalError("not used") }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

@MainActor
private func slowQueue() async -> (SlowHost, QueueModel) {
    let host = SlowHost()
    let api = APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: SlowTransport(host: host), credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c"))
    let queue = QueueModel(api: api, outbox: Outbox(), uid: "u1", key: "u1")
    await queue.load()
    return (host, queue)
}

/// The tray reads its queue every three seconds: a read that set out before your move has the old
/// order, and put it back under your finger until the move was answered. Remove then took another message.
@MainActor
@Test func aReadFromBeforeYourMoveDoesntPutTheOldOrderBack() async throws {
    let (host, queue) = await slowQueue()
    await host.hold([.read, .move])
    let poll = Task { await queue.load() }
    await eventually("the read is on its way") { await host.waiting(.read) == 1 }
    let move = Task { await queue.move("c", to: 0) }
    await eventually("so is the move") { await host.waiting(.move) == 1 }
    #expect(queue.items.map(\.id) == ["c", "a", "b"], "shown at once")

    await host.letGo(.read)
    await poll.value
    #expect(queue.items.map(\.id) == ["c", "a", "b"], "and it stays")

    await host.hold([])
    await host.letGo(.move)
    await move.value
    #expect(queue.items.map(\.id) == ["c", "a", "b"])
    await queue.cancel(queue.items[0])
    #expect(await host.removed == ["c"])
    #expect(queue.items.map(\.id) == ["a", "b"])
}

/// Two moves, one right after the other: neither the first one's answer nor the read after it knows the second.
@MainActor
@Test func theAnswerToYourFirstMoveDoesntUndoYourSecond() async throws {
    let (host, queue) = await slowQueue()
    await host.hold([.read, .move])
    let first = Task { await queue.move("c", to: 0) }
    await eventually("the first is on its way") { await host.waiting(.move) == 1 }
    await host.letGo(.move)
    await eventually("answered, it reads the queue") { await host.waiting(.read) == 1 }
    let second = Task { await queue.move("b", to: 0) }
    await eventually("the second is on its way") { await host.waiting(.move) == 1 }
    await host.letGo(.read)
    await first.value
    #expect(queue.items.map(\.id) == ["b", "c", "a"], "a read from before the second")

    let third = Task { await queue.move("a", to: 0) }
    await eventually("the third too") { await host.waiting(.move) == 2 }
    await host.letGo(.move)
    await eventually("the second is answered") { await host.waiting(.read) == 1 }
    #expect(queue.items.map(\.id) == ["a", "b", "c"], "the second's answer")

    await host.hold([])
    await host.letGo(.move)
    await host.letGo(.read)
    await second.value
    await third.value
    #expect(queue.items.map(\.id) == ["a", "b", "c"])
}

/// Who is there is never held back by a move on its way, only the order is yours.
@MainActor
@Test func whatComesAndGoesDuringAMoveShowsAtOnceInYourOrder() async throws {
    let (host, queue) = await slowQueue()
    await host.hold([.move])
    let move = Task { await queue.move("c", to: 0) }
    await eventually("the move is on its way") { await host.waiting(.move) == 1 }

    // Its row stayed, and pressed again just as the rows closed up, the press took out the next one.
    await queue.cancel(queue.items[1])
    #expect(await host.removed == ["a"])
    #expect(queue.items.map(\.id) == ["c", "b"], "the one you removed is gone")
    await host.add("d")
    await queue.load()
    #expect(queue.items.map(\.id) == ["c", "b", "d"], "another one's here")

    // The move's answer was written before all that; no row comes back, not even until the read after it.
    await host.hold([.read])
    await host.letGo(.move)
    await eventually("answered, it reads the queue") { await host.waiting(.read) == 1 }
    #expect(queue.items.map(\.id) == ["c", "b", "d"])
    await host.letGo(.read)
    await move.value
    #expect(queue.items.map(\.id) == ["c", "b", "d"])
}

/// Edited and queued again while a move is on its way, it still goes back where it was.
@MainActor
@Test func aMessageGoesBackToItsPlaceDuringAMove() async throws {
    let (host, queue) = await slowQueue()
    await host.hold([.move])
    let move = Task { await queue.move("b", to: 0) }
    await eventually("the move is on its way") { await host.waiting(.move) == 1 }
    await host.hold([])
    await host.add("d")
    await queue.place("d", before: "a")
    #expect(await host.queued == ["b", "d", "a", "c"])
    #expect(queue.items.map(\.id) == ["b", "d", "a", "c"])
    await host.letGo(.move)
    await move.value
    #expect(queue.items.map(\.id) == ["b", "d", "a", "c"])
}

@MainActor
@Test func aMoveTheHostRefusesGoesBackAndSaysWhy() async throws {
    let (host, queue) = await slowQueue()
    await host.refuse()
    await queue.move("c", to: 0)
    #expect(queue.items.map(\.id) == ["a", "b", "c"])
    #expect(queue.error == "Couldn’t reorder the queue: that message is no longer queued")
}

/// A drag in the queue's panel, open while the queue changes under it: its places are those of the list as it was drawn.
@MainActor
@Test func aRowLetGoOfInThePanelGoesByWhatItIsNotByItsPlace() async throws {
    let (host, queue) = await slowQueue()
    var drawn = queue.items
    // "c" before "b", and "a" went in meanwhile: there's no third place any more.
    await host.remove("a")
    await queue.load()
    await queue.drop(2, before: 1, of: drawn)
    #expect(await host.queued == ["c", "b"])
    #expect(queue.items.map(\.id) == ["c", "b"])

    // "d" before "b", and another device put it in another order: "b" is second now, where "c" was.
    await host.add("d")
    await queue.load()
    drawn = queue.items
    #expect(drawn.map(\.id) == ["c", "b", "d"])
    _ = await host.move("b", to: 0)
    await queue.load()
    await queue.drop(2, before: 1, of: drawn)
    #expect(await host.queued == ["d", "b", "c"])

    // The one in hand has gone, or it's let go of where it was: nothing moves.
    drawn = queue.items
    await host.remove("b")
    await queue.load()
    await queue.drop(1, before: 0, of: drawn)
    await queue.drop(2, before: 3, of: drawn)
    #expect(await host.queued == ["d", "c"])
    #expect(queue.error == nil)
}

@MainActor
@Test(arguments: [(0, 3, "bca"), (2, 0, "cab"), (0, 2, "bac"), (1, 1, "abc"), (1, 2, "abc")])
func aRowLetGoOfWithNothingChangedGoesWhereItWasDropped(from: Int, to: Int, order: String) async throws {
    let (host, queue) = await slowQueue()
    await queue.drop(from, before: to, of: queue.items)
    #expect(await host.queued.joined() == order)
}
