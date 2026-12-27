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

// Reading back on a host that's slow, fails or goes away: who asks for the page before, and where the view may be put.

private let start = Date(timeIntervalSince1970: 1_800_000_000)

private func connected() -> OlderPages {
    var pages = OlderPages()
    pages.connection(live: true, losses: 0)
    return pages
}

/// A finger moving near the top asks at every step.
private func steps(_ pages: inout OlderPages, at now: Date, answer: OlderPages.Answer) -> Int {
    var asked = 0
    for _ in 0..<100 where pages.nearTop(hasOlder: true, now: now) {
        asked += 1
        pages.answered(answer, to: pages.request, now: now)
    }
    return asked
}

@Test func withoutAConnectionNothingIsAskedOrSaysItLoads() {
    var pages = OlderPages()
    let asked1 = steps(&pages, at: start, answer: .added)
    #expect(asked1 == 0)
    let pressed = pages.pressed(hasOlder: true)
    #expect(!pressed)
    #expect(pages.phase.words(live: false) == "Earlier messages")
    #expect(OlderPages.Phase.failed.words(live: false) == "Earlier messages")
    // Back: by itself, once, and one at a time.
    pages.connection(live: true, losses: 0)
    let once = pages.nearTop(hasOlder: true, now: start)
    #expect(once)
    #expect(pages.phase.words(live: true) == "Loading…")
    let twice = pages.nearTop(hasOlder: true, now: start), byHand = pages.pressed(hasOlder: true)
    #expect(!twice && !byHand)
}

@Test func onePageThatFailsIsAskedForOnceADragAndLessAndLessOften() {
    var pages = connected(), now = start
    for pause in OlderPages.pauses + [30, 30] {
        pages.dragBegan()
        let asked2 = steps(&pages, at: now, answer: .failed)
        #expect(asked2 == 1)
        #expect(pages.phase.words(live: true) == "Couldn’t load earlier messages. Try again")
        // The same finger, however long; another one, too soon.
        let asked3 = steps(&pages, at: now + 100, answer: .failed)
        #expect(asked3 == 0)
        pages.dragBegan()
        let asked4 = steps(&pages, at: now + pause - 0.1, answer: .failed)
        #expect(asked4 == 0)
        now += pause
    }
    // By hand there is no pause, and one that went well starts over.
    let pressed = pages.pressed(hasOlder: true)
    #expect(pressed)
    pages.answered(.added, to: pages.request, now: now)
    let next = pages.nearTop(hasOlder: true, now: now)
    #expect(next)
}

@Test func aConnectionThatComesBackForgetsWhatFailedWithoutIt() {
    var pages = connected()
    let asked5 = steps(&pages, at: start, answer: .failed)
    #expect(asked5 == 1)
    pages.connection(live: false, losses: 0)
    let asked6 = steps(&pages, at: start + 100, answer: .failed)
    #expect(asked6 == 0)
    pages.connection(live: true, losses: 0)
    #expect(pages.phase == .idle)
    let back = steps(&pages, at: start, answer: .notAsked)
    #expect(back == 1)
    // Told again that it's connected, nothing starts over.
    pages.connection(live: true, losses: 0)
    let asked7 = steps(&pages, at: start, answer: .added)
    #expect(asked7 == 0)
}

/// The connection goes with a request out, which hangs, and fails only once it's been back a while.
@Test(arguments: [true, false]) func aRequestThatHungOnAConnectionThatWentCountsForNothing(_ seenGone: Bool) {
    var pages = connected()
    let first = pages.nearTop(hasOlder: true, now: start), hung = pages.request
    #expect(first && pages.phase == .loading)
    // Gone and back: within one update too, which never shows it gone.
    if seenGone {
        pages.connection(live: false, losses: 1)
        #expect(pages.phase.words(live: false) == "Earlier messages")
        let without = pages.nearTop(hasOlder: true, now: start)
        #expect(!without)
    }
    pages.connection(live: true, losses: 1)
    let again = pages.nearTop(hasOlder: true, now: start)
    #expect(again)
    pages.answered(.failed, to: hung, now: start)
    #expect(pages.phase == .loading)
    pages.answered(.added, to: pages.request, now: start)
    #expect(pages.phase == .idle)
    // Failing before the page that follows is asked for, it's no matter either.
    var late = connected()
    let out = late.nearTop(hasOlder: true, now: start), old = late.request
    late.connection(live: true, losses: 1)
    late.answered(.failed, to: old, now: start)
    let once = steps(&late, at: start, answer: .notAsked)
    #expect(out && once == 1)
}

/// Pages of steps that fold into a line leave the view at the top: a few go in, until another drag.
@Test func aViewThatStaysAtTheTopReadsInAFewPages() {
    var pages = connected()
    let atRest = steps(&pages, at: start, answer: .added), more = steps(&pages, at: start + 100, answer: .added)
    #expect(atRest == OlderPages.few && more == 0)
    pages.dragBegan()
    let dragged = steps(&pages, at: start, answer: .added)
    #expect(dragged == OlderPages.few)
    // Pages with something to read take it away from there, as far as a fling goes.
    for _ in 0..<20 {
        pages.awayFromTop()
        let next = pages.nearTop(hasOlder: true, now: start)
        #expect(next)
        pages.answered(.added, to: pages.request, now: start)
    }
}

@Test func anEmptyPageIsntAskedForAtEveryStep() {
    var pages = connected()
    let asked8 = steps(&pages, at: start, answer: .nothing)
    #expect(asked8 == 1 && pages.phase == .idle)
    var last = connected()
    let asked = last.nearTop(hasOlder: false, now: start)
    #expect(!asked)
}

/// The words stay under a finger that has pulled them past an edge, whatever is laid out again.
@Test func whatIsPastAnEdgeStaysThereWhileItMoves() {
    var place = TranscriptPlacement(height: 800, top: 60, bottom: 80, content: 900)
    #expect(place.minOffset == -60 && place.maxOffset == 180)
    for now: CGFloat in [-76, -200, 196, 300, 0] {
        // The row at the content's top, as far below the bar as it's drawn.
        let fromTop = 12 - now - 60
        #expect(place.offset(rowTop: 12, fromTop: fromTop, moving: now) == now)
        // At rest it's put back at the edge.
        #expect(place.offset(rowTop: 12, fromTop: fromTop) == min(max(now, -60), 180))
    }
    // A page of 1,000 goes in above: the same row, as far below the bar.
    place.content = 1900
    #expect(place.offset(rowTop: 1012, fromTop: 28, moving: -76) == 924)
    // A conversation shorter than its room, held down by the box: one edge, pulled past it either way.
    let short = TranscriptPlacement(height: 800, top: 60, bottom: 80, content: 300)
    #expect(short.minOffset == short.maxOffset)
    #expect(short.offset(rowTop: 12, fromTop: 12 - (short.minOffset - 40) - 60, moving: short.minOffset - 40) == short.minOffset - 40)
}

/// A host whose stream opens with one entry, and whose pages before it come when they're let go.
private final class SlowHost: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var waiting: [CheckedContinuation<Void, Never>] = []
    private var count = 0
    private var stream: AsyncThrowingStream<Data, any Error>.Continuation?
    var fails = false
    var asked: Int { lock.withLock { count } }

    static func entry(_ seq: Int) -> String { #"{"seq":\#(seq),"id":"\#(seq)","role":"user","step":"message","at":1,"parts":[{"type":"text","text":"m\#(seq)"}]}"# }
    static func snapshot(_ seq: Int, _ reason: String = "initial") -> Data {
        Data("event: snapshot\ndata: {\"type\":\"snapshot\",\"reason\":\"\(reason)\",\"harness\":\"claude\",\"entries\":[\(entry(seq))],\"floor\":0,\"head\":\(seq),\"hasOlder\":true}\n\n".utf8)
    }

    func letGo() { lock.withLock { let all = waiting; waiting = []; return all }.forEach { $0.resume() } }
    func send(_ data: Data) { lock.withLock { stream }?.yield(data) }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let query = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
        guard query.contains(where: { $0.name == "before" && Int($0.value ?? "") != nil }) else { throw URLError(.timedOut) }
        await withCheckedContinuation { go in lock.withLock { count += 1; waiting.append(go) } }
        if fails { throw URLError(.timedOut) }
        return (Data(#"{"entries":[\#(Self.entry(5))],"hasOlder":true}"#.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) {
        let (stream, continuation) = AsyncThrowingStream<Data, any Error>.makeStream()
        continuation.yield(Self.snapshot(9))
        lock.withLock { self.stream = continuation }
        return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "text/event-stream"])!, stream)
    }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

private func feed(_ host: any HTTPTransport) async throws -> FeedStream {
    let api = APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c"))
    let feed = FeedStream(api: api, ref: "s", agent: "claude")
    #expect(try await feed.loadOlder() == .notAsked)
    await feed.start()
    try await comes("the stream is live") { await feed.current.status == .live }
    return feed
}

/// Its first connection hears late that it's over, as on a device that's behind; the next is up by then.
private final class LateHost: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var opened = 0
    private var said = false
    private var ending: CheckedContinuation<Void, Never>?
    private var second: AsyncThrowingStream<Data, any Error>.Continuation?
    var connections: Int { lock.withLock { opened } }
    var firstIsOpen: Bool { lock.withLock { ending != nil } }

    func endTheFirst() { lock.withLock { defer { ending = nil }; return ending }?.resume() }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) { throw URLError(.timedOut) }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) {
        let isFirst = lock.withLock { opened += 1; return opened == 1 }
        let head = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "text/event-stream"])!
        guard isFirst else {
            let (stream, continuation) = AsyncThrowingStream<Data, any Error>.makeStream()
            continuation.yield(SlowHost.snapshot(9))
            lock.withLock { second = continuation }
            return (head, stream)
        }
        return (head, AsyncThrowingStream(unfolding: { [self] in
            if lock.withLock({ defer { said = true }; return !said }) { return SlowHost.snapshot(9) }
            await withCheckedContinuation { go in lock.withLock { ending = go } }
            return nil
        }))
    }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

/// The end of a connection that was given up says nothing about the one that took its place: it read
/// "Connecting…" till the next message came, and no page before was asked for.
@Test func aConnectionThatEndsLateDoesNotTakeTheNextOneDown() async throws {
    let host = LateHost(), feed = try await feed(host)
    try await comes("the first connection, held open") { host.firstIsOpen }
    await feed.resync()
    try await comes("the second connection") { await feed.current.status == .live }
    let up = await feed.current
    #expect(host.connections == 2)
    host.endTheFirst()
    // Time for it to be heard: too little could only hide a fault, never make one up.
    try await Task.sleep(for: .milliseconds(200))
    let later = await feed.current
    #expect(later.status == .live && later.losses == up.losses)
    await feed.stop()
    #expect(await feed.current.status == .connecting, "stopped, it isn't live")
    await feed.close()
}

private final class Asking: @unchecked Sendable {
    private let lock = NSLock()
    private var asked = 0
    var count: Int { lock.withLock { asked } }
    func one() { lock.withLock { asked += 1 } }
}

private extension FeedStream {
    /// Says it asks and asks, in one turn of the feed's own: a page that comes after the word finds it waiting.
    func loadOlder(saying asking: Asking) async throws -> OlderPages.Answer {
        asking.one()
        return try await loadOlder()
    }
}

/// The limit: a second page asked for would wait for a host that has let go already.
@Test(.timeLimit(.minutes(1))) func whoeverAsksForThePageBeforeMeanwhileWaitsForTheSameOne() async throws {
    let host = SlowHost(), feed = try await feed(host)
    let asking = Asking()
    async let one = feed.loadOlder(saying: asking)
    async let two = feed.loadOlder(saying: asking)
    try await comes("both asked, and the host heard") { asking.count == 2 && host.asked > 0 }
    host.letGo()
    let answers = try await [one, two]
    #expect(answers == [.added, .added] && host.asked == 1)
    #expect(await feed.current.entries.map(\.seq) == [5, 9])
    // One that fails leaves the way free for the next.
    host.fails = true
    let bad = Task { try await feed.loadOlder() }
    try await comes("page request 2 reaches the host") { host.asked == 2 }
    host.letGo()
    await #expect(throws: (any Error).self) { _ = try await bad.value }
    host.fails = false
    async let good = feed.loadOlder()
    try await comes("page request 3 reaches the host") { host.asked == 3 }
    host.letGo()
    #expect(try await good == .added)
    await feed.close()
}

@Test func aPageThatHangsOnAConnectionThatWentHoldsUpNoOther() async throws {
    let host = SlowHost(), feed = try await feed(host)
    let hung = Task { try await feed.loadOlder() }
    try await comes("page request 1 reaches the host") { host.asked == 1 }
    await feed.resync()
    try await comes("the stream is live") { await feed.current.status == .live }
    let next = Task { try await feed.loadOlder() }
    try await comes("page request 2 reaches the host") { host.asked == 2 }
    host.letGo()
    #expect(try await next.value == .added)
    _ = try await hung.value
    #expect(await feed.current.entries.map(\.seq) == [5, 9])
    await feed.close()
}

@Test func aPageForATranscriptThatWasReplacedMeanwhileStaysOut() async throws {
    let host = SlowHost(), feed = try await feed(host)
    async let late = feed.loadOlder()
    try await comes("page request 1 reaches the host") { host.asked == 1 }
    host.send(SlowHost.snapshot(400, "rotated"))
    try await comes("the new copy shows") { await feed.current.entries.map(\.seq) == [400] }
    host.letGo()
    #expect(try await late == .notAsked)
    #expect(await feed.current.entries.map(\.seq) == [400])
    await feed.close()
}

/// A host whose every connection stays open until the test ends it, whoever let go of it meanwhile.
private final class HeldHost: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var ends: [Int: CheckedContinuation<Void, Never>] = [:]
    private var count = 0
    var opened: Int { lock.withLock { count } }
    func isHeld(_ which: Int) -> Bool { lock.withLock { ends[which] != nil } }
    func end(_ which: Int) { lock.withLock { ends.removeValue(forKey: which) }?.resume() }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) { throw URLError(.timedOut) }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) {
        let which = lock.withLock { count += 1; return count }, said = Said()
        let stream = AsyncThrowingStream<Data, any Error>(unfolding: { [self] in
            if said.first() { return SlowHost.snapshot(9) }
            await withCheckedContinuation { go in lock.withLock { ends[which] = go } }
            return nil
        })
        return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "text/event-stream"])!, stream)
    }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
    private final class Said: @unchecked Sendable {
        private let lock = NSLock()
        private var done = false
        func first() -> Bool { lock.withLock { defer { done = true }; return !done } }
    }
}

/// Coming back lets go of the old connection. On a busy device its end came in after the new one was live, and
/// the session said "Connecting…", with no page before it, until the host happened to send all of it again.
@Test func aConnectionLetGoOfDoesNotSayTheNewOneIsLost() async throws {
    let host = HeldHost()
    let api = APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c"))
    let feed = FeedStream(api: api, ref: "s", agent: "claude")
    await feed.start()
    try await comes("the first connection, held open") { await feed.current.status == .live && host.isHeld(1) }
    await feed.resync()
    try await comes("the second connection, held open") { await feed.current.status == .live && host.isHeld(2) }
    host.end(1)
    // Time for that end to come in; there is nothing to wait for when it says nothing.
    for _ in 0..<40 where await feed.current.status == .live { try await Task.sleep(for: .milliseconds(5)) }
    #expect(await feed.current.status == .live)
    #expect(await feed.current.losses == 1, "the old one, once")
    // The new one's own end does say so.
    host.end(2)
    try await comes("the new one's own end") { await feed.current.losses == 2 }
    await feed.close()
    try await comes("a third connection held, or none") { host.opened == 2 || host.isHeld(3) }
    host.end(3)
}
