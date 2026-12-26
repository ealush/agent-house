#if !SWIFT_PACKAGE && canImport(UIKit)
import Foundation
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

// Leaving a conversation and coming back opens it where you were, in the middle of a long message too.

private final class QuietHost: HTTPTransport, @unchecked Sendable {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        (Data("{}".utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.unsupportedURL) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

private func said(_ seq: Int, paragraphs: Int) -> FeedBlock {
    let text = (1...paragraphs).map { "Paragraph \($0) of message \(seq), long enough to take a line or two on any screen it is read on." }.joined(separator: "\n\n")
    return .agent(key: "m\(seq)", seq: seq, at: 0, items: [.part(key: "m\(seq).0", part: .text(text))])
}

/// A conversation in a window, no host behind it.
@MainActor
struct Reader {
    let session: SessionModel
    let scene: SceneModel
    /// In the app's own scene where it's there, so UIKit lays it out by itself, once a frame.
    let window: UIWindow = {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        let window = scene.map { UIWindow(windowScene: $0) } ?? UIWindow()
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 800)
        return window
    }()
    let blocks: [FeedBlock]

    init(_ blocks: [FeedBlock]) throws {
        let host = QuietHost()
        let device = DeviceDescriptor(name: "iPad", client: "c")
        let api = APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: device)
        session = SessionModel(key: "s", hub: HubStore(api: api), outbox: Outbox(), surface: .gui)
        scene = SceneModel(sceneID: "reading", app: AppModel(services: AppServices(
            database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
            vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(), transport: host, device: device, allowLoopback: true
        )))
        self.blocks = blocks
    }

    /// The conversation opened, its rows drawn and measured. `first`: what came before the rest;
    /// `news`: what was said since it was last open.
    func open(first: [FeedBlock]? = nil, news: [FeedBlock] = []) async throws -> TranscriptController {
        let controller = TranscriptController(session: session, scene: scene, scroll: TranscriptScroll())
        window.rootViewController = controller
        window.isHidden = false
        controller.setInsets(top: 60, bottom: 80)
        if let first {
            controller.update(TranscriptContent(blocks: first))
            try await settle()
        }
        controller.update(TranscriptContent(blocks: blocks + news))
        try await settle()
        return controller
    }

    func settle() async throws {
        for _ in 0..<10 {
            window.layoutIfNeeded()
            try await Task.sleep(for: .milliseconds(50))
        }
    }

    func view(_ controller: TranscriptController) throws -> UICollectionView {
        try #require(controller.view.subviews.compactMap { $0 as? UICollectionView }.first)
    }

    /// Up from the end by `distance`, as a finger leaves it.
    func readBack(_ controller: TranscriptController, by distance: CGFloat) async throws {
        let list = try view(controller)
        // In steps, as a scroll goes: every row on the way is drawn.
        for _ in 0..<10 {
            list.contentOffset.y -= distance / 10
            controller.scrollViewDidEndDecelerating(list)
            try await settle()
        }
    }

    /// Where the view is in the message in the middle of it: the message, and how far into it.
    func place(_ controller: TranscriptController) throws -> (path: IndexPath, into: CGFloat) {
        let list = try view(controller)
        let middle = CGPoint(x: list.bounds.midX, y: list.bounds.midY)
        let path = try #require(list.indexPathForItem(at: middle))
        return (path, middle.y - (try #require(list.layoutAttributesForItem(at: path))).frame.minY)
    }
}

enum Since: CaseIterable, Sendable {
    /// The conversation as it was; its end in first, the rest after; with a message more.
    case nothing, endFirst, aMessage
}

@MainActor
@Test(arguments: Since.allCases)
func aConversationOpensAgainWhereYouWereInALongMessage(_ since: Since) async throws {
    // Forty paragraphs, then enough after them that the long one isn't drawn at the end.
    let reader = try Reader([said(1, paragraphs: 2), said(2, paragraphs: 40)] + (3...22).map { said($0, paragraphs: 2) })
    let first = try await reader.open()
    let list = try reader.view(first)
    let after = try #require(list.layoutAttributesForItem(at: IndexPath(item: 2, section: 0))).frame.minY
    try await reader.readBack(first, by: list.contentOffset.y - after + 1500)
    let left = try reader.place(first)
    #expect(left.path.item == 1 && left.into > 400, "not in the middle of the long message: \(left)")

    let back = try await reader.open(first: since == .endFirst ? Array(reader.blocks.suffix(4)) : nil, news: since == .aMessage ? [said(23, paragraphs: 6)] : [])
    let found = try reader.place(back)
    #expect(found.path == left.path)
    #expect(abs(found.into - left.into) < 3, "left \(left.into) into it, back at \(found.into)")
}

@MainActor
@Test(arguments: [false, true])
func aConversationLeftAtItsEndOpensAtItsEnd(_ news: Bool) async throws {
    let reader = try Reader([said(1, paragraphs: 40), said(2, paragraphs: 2)])
    let first = try await reader.open()
    // Up a little and back down, as one looks for something.
    try await reader.readBack(first, by: 600)
    try await reader.readBack(first, by: -900)
    let list = try reader.view(try await reader.open(news: news ? [said(3, paragraphs: 30)] : []))
    #expect(abs(list.contentOffset.y - (list.contentSize.height + list.contentInset.bottom - list.bounds.height)) < 1)
}

/// Something comes in under a finger that rests at the end. Lifted, the end is gone to; dragged up and let
/// go, the fling has the view until it's done: nothing puts it anywhere on the way.
@MainActor
@Test(arguments: [false, true])
func whatComesInUnderAFingerWaitsForIt(_ drags: Bool) async throws {
    let reader = try Reader((1...22).map { said($0, paragraphs: 2) })
    let controller = try await reader.open(), list = try reader.view(controller)
    func below() -> CGFloat { list.contentSize.height + list.contentInset.bottom - list.bounds.height - list.contentOffset.y }
    #expect(abs(below()) < 1, "not at the end: \(below()) below")
    controller.hold(.resting)
    controller.update(TranscriptContent(blocks: reader.blocks + [said(23, paragraphs: 6)]))
    try await reader.settle()
    #expect(below() > 100, "it moved under the finger: \(below()) below")
    guard drags else {
        controller.hold(nil)
        try await reader.settle()
        #expect(abs(below()) < 1, "lifted, the end is still \(below()) below")
        return
    }
    controller.hold(.dragging)
    for _ in 0..<6 { list.contentOffset.y -= 60 }
    try await reader.settle()
    let left = list.contentOffset.y
    var placed = 0
    controller.placed = { placed += 1 }
    controller.hold(.gone)
    try await reader.settle()
    #expect(placed == 0, "put in its place \(placed) times in the middle of a fling")
    controller.hold(nil)
    controller.scrollViewDidEndDecelerating(list)
    #expect(abs(list.contentOffset.y - left) < 1, "let go at \(left), at rest at \(list.contentOffset.y)")
}

enum PageIn: CaseIterable, Sendable {
    /// In the middle of a fling; as it has stopped, before anything says so; once it's at rest.
    case flinging, stopping, resting
}

enum Seam: CaseIterable, Sendable {
    /// The page ends with a turn of its own; or in the turn the rest began with, which grows at its
    /// top; or that, the turn having been carried on by a page before.
    case between, joined, joinedAgain
}

/// An older page goes in above while you fling up through the conversation: what's on screen stays
/// where it is, a turn longer than the screen running through the top of it too.
@MainActor
@Test(arguments: PageIn.allCases, Seam.allCases)
func aPageGoingInAboveMovesNothing(_ moment: PageIn, _ seam: Seam) async throws {
    func turn(_ seq: Int, from: Int = 1, to: Int = 12, key: Int? = nil) -> FeedBlock {
        .agent(key: "m\(key ?? seq)", seq: key ?? seq, at: 0, items: (from...to).map {
            .part(key: "m\(seq).\($0)", part: .text("Step \($0) of turn \(seq), long enough to take a line or two on any screen it is read on."))
        })
    }
    func asked(_ seq: Int) -> FeedBlock { .user(key: "m\(seq)", seq: seq, at: 0, parts: [.text("Turn \(seq): carry on.")]) }
    func content(_ blocks: [FeedBlock]) -> TranscriptContent {
        var content = TranscriptContent(blocks: blocks)
        content.hasOlder = true
        return content
    }
    let older: [FeedBlock] = (1...6).flatMap { [asked($0 * 10), turn($0 * 10 + 1)] }
    let rest: [FeedBlock] = (8...10).flatMap { [asked($0 * 10), turn($0 * 10 + 1)] }
    let before = [seam == .between ? turn(75, to: 30) : turn(71, from: 7, to: 36, key: 75)] + rest
    let after = older + [asked(70)] + (seam == .between ? [turn(71), turn(75, to: 30)] : [turn(71, to: 36)]) + rest

    for up in stride(from: CGFloat(0), through: 1500, by: 150) {
        let reader = try Reader(before)
        let controller = TranscriptController(session: reader.session, scene: reader.scene, scroll: TranscriptScroll())
        reader.window.rootViewController = controller
        reader.window.isHidden = false
        controller.setInsets(top: 60, bottom: 80)
        if seam == .joinedAgain {
            controller.update(content([turn(71, from: 30, to: 36, key: 78)] + rest))
            try await reader.settle()
        }
        controller.update(content(before))
        try await reader.settle()
        let list = try reader.view(controller)
        // Where the first message below the seam is on the screen: row 2 (after the button for earlier
        // ones and the turn at the seam), counted from the end once there's more above it.
        func below(_ blocks: [FeedBlock]) throws -> CGFloat {
            let row = 1 + blocks.count - rest.count
            return try #require(list.layoutAttributesForItem(at: IndexPath(item: row, section: 0))).frame.minY - list.contentOffset.y
        }
        controller.hold(.dragging)
        // Up until the seam's message is `up` below the top.
        let top = -list.contentInset.top
        while try below(before) < up, list.contentOffset.y > top { list.contentOffset.y = max(top, list.contentOffset.y - 40); list.layoutIfNeeded() }
        controller.hold(.gone)
        for _ in 0..<5 { list.contentOffset.y = max(top, list.contentOffset.y - 8); list.layoutIfNeeded() }
        if moment != .flinging { controller.hold(nil) }
        if moment == .resting { controller.scrollViewDidEndDecelerating(list) }
        let was = try below(before), held = controller.diagnostics?.anchor ?? ""
        controller.update(content(after))
        list.layoutIfNeeded()
        let laid = try below(after)
        // The rows that came in measure themselves; the fling goes on over them, also between a row's
        // new height and the layout that follows. Where they're drawn counts: after the layout.
        var last = laid, jumps: [Int] = []
        for _ in 0..<12 {
            if moment == .flinging { list.contentOffset.y -= 4 }
            list.layoutIfNeeded()
            try await Task.sleep(for: .milliseconds(20))
            if moment == .flinging { list.contentOffset.y -= 4 }
            list.layoutIfNeeded()
            let now = try below(after), moved = now - last - (moment == .flinging ? 8 : 0)
            if abs(moved) > 1 { jumps.append(Int(moved)) }
            last = now
        }
        #expect(abs(laid - was) < 1 && jumps.isEmpty, "seam \(Int(up)) down, held \(held): was at \(Int(was)), \(Int(laid)) with the page in, then jumps \(jumps); \(controller.diagnostics.map { "\($0)" } ?? "")")
        #expect(!controller.scroll.unseen, "seam \(Int(up)) down: an older page isn't news")
    }
}

/// Where you are is told from the list's own layout, to the views around it (the rail, the way down), and nothing
/// is read there that is told: UIKit lays a view out again when something its layout read changes, so the list
/// laid itself out once more for every place it told.
@MainActor
@Test func tellingWhereYouAreLaysNothingOut() async throws {
    let reader = try Reader((1...30).map { said($0, paragraphs: 3) })
    let controller = try await reader.open(), list = try reader.view(controller)
    // Up a few messages and let go. Each step in a turn of its own, as frames are: past several messages in one,
    // UIKit called it a loop and stopped following what the layout read.
    func step(_ by: CGFloat) async throws {
        list.contentOffset.y -= by
        list.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(20))
    }
    controller.hold(.gone)
    for _ in 0..<20 { try await step(80) }
    // And a little on, past no message: on the way, that isn't told.
    var rail = reader.scene.scrollAnchors["s"]
    repeat {
        rail = reader.scene.scrollAnchors["s"]
        try await step(5)
    } while reader.scene.scrollAnchors["s"] != rail
    try await reader.settle()
    let laid = controller.layouts
    #expect(rail?.seq != nil && !controller.scroll.atBottom)
    // At rest: how far into the message you are is told, and nothing moved.
    controller.hold(nil)
    controller.scrollViewDidEndDecelerating(list)
    #expect(reader.scene.scrollAnchors["s"] != rail)
    list.layoutIfNeeded()
    #expect(controller.layouts == laid, "coming to rest laid it out again")
    // The list beside this one tells its own place.
    reader.scene.scrollAnchors["another"] = .init(seq: 1, offset: 0)
    list.layoutIfNeeded()
    #expect(controller.layouts == laid, "another session's place laid it out again")
    controller.scroll.tell { $0.unseen = true }
    list.layoutIfNeeded()
    #expect(controller.scroll.unseen && controller.layouts == laid, "news below laid it out again")
}

/// A turn with a thought that folds, long once it's open.
private func thought(_ seq: Int, lines: Int) -> FeedBlock {
    let text = (1...lines).map { "Line \($0) of what it thought about before it said anything at all." }.joined(separator: "\n\n")
    return .agent(key: "m\(seq)", seq: seq, at: 0, items: [.part(key: "m\(seq).0", part: .reasoning(text)), .part(key: "m\(seq).1", part: .text("Said after it."))])
}

extension Reader {
    /// What a tap on the row's fold does to the list: it says it will, then draws at another height.
    func resize(_ controller: TranscriptController, row: Int, to height: CGFloat) async throws {
        controller.resize(row: row, to: height)
        try await settle()
    }

    /// How far under the bar a row's top is, and how far below what's in view the end is.
    func sits(_ controller: TranscriptController, row: Int) throws -> (top: CGFloat, below: CGFloat) {
        let list = try view(controller)
        let frame = try #require(list.layoutAttributesForItem(at: IndexPath(item: row, section: 0))).frame
        let end = list.contentSize.height + list.contentInset.bottom - list.bounds.height
        return (frame.minY - list.contentOffset.y, end - list.contentOffset.y)
    }

    func height(_ controller: TranscriptController, row: Int) throws -> CGFloat {
        try #require(try view(controller).layoutAttributesForItem(at: IndexPath(item: row, section: 0))).frame.height
    }
}

@MainActor
@Test func whatYouUnfoldAtTheEndStaysWhereYouTappedIt() async throws {
    let reader = try Reader((1...8).map { said($0, paragraphs: 3) } + [thought(9, lines: 30)])
    let controller = try await reader.open()
    let before = try reader.sits(controller, row: 8), folded = try reader.height(controller, row: 8)
    #expect(abs(before.below) < 1 && controller.scroll.atBottom)

    // Open: its heading is where it was, and the rest went down.
    try await reader.resize(controller, row: 8, to: folded + 1500)
    let open = try reader.sits(controller, row: 8)
    #expect(abs(open.top - before.top) < 1, "tapped at \(before.top), now at \(open.top)")
    #expect(abs(open.below - 1500) < 1)
    #expect(!controller.scroll.atBottom, "the way down shows")
    // The end is where you'd come back to, not the row that was open.
    #expect(reader.scene.scrollAnchors["s"]?.seq == nil)

    // Folded: the end again, and what comes is followed.
    try await reader.resize(controller, row: 8, to: folded)
    let back = try reader.sits(controller, row: 8)
    #expect(abs(back.top - before.top) < 1 && abs(back.below) < 1)
    #expect(controller.scroll.atBottom)
    controller.update(TranscriptContent(blocks: reader.blocks + [said(10, paragraphs: 4)]))
    try await reader.settle()
    #expect(abs(try reader.sits(controller, row: 9).below) < 1)
}

@MainActor
@Test func aMessageWhileSomethingIsUnfoldedMovesNothing() async throws {
    let reader = try Reader((1...8).map { said($0, paragraphs: 3) } + [thought(9, lines: 30)])
    let controller = try await reader.open()
    let folded = try reader.height(controller, row: 8)
    try await reader.resize(controller, row: 8, to: folded + 1500)
    let open = try reader.sits(controller, row: 8)
    controller.update(TranscriptContent(blocks: reader.blocks + [said(10, paragraphs: 12)]))
    try await reader.settle()
    #expect(abs(try reader.sits(controller, row: 8).top - open.top) < 1)
    #expect(controller.scroll.unseen, "it's said that there's more below")
}

@MainActor
@Test func aLineUnfoldedAtTheEndIsStillFollowed() async throws {
    let reader = try Reader((1...8).map { said($0, paragraphs: 3) } + [thought(9, lines: 1)])
    let controller = try await reader.open()
    let before = try reader.sits(controller, row: 8), folded = try reader.height(controller, row: 8)
    try await reader.resize(controller, row: 8, to: folded + 30)
    #expect(abs(try reader.sits(controller, row: 8).top - before.top) < 1)
    #expect(controller.scroll.atBottom, "the end is within reach")
    controller.update(TranscriptContent(blocks: reader.blocks + [said(10, paragraphs: 12)]))
    try await reader.settle()
    #expect(abs(try reader.sits(controller, row: 9).below) < 1)
}

@MainActor
@Test func whatYouUnfoldReadingBackStaysWhereYouTappedIt() async throws {
    // A long turn whose top is over the bar, with the next one's top in view under it.
    let reader = try Reader([said(1, paragraphs: 6), said(2, paragraphs: 20)] + (3...12).map { said($0, paragraphs: 3) })
    let controller = try await reader.open()
    let list = try reader.view(controller)
    let next = try #require(list.layoutAttributesForItem(at: IndexPath(item: 2, section: 0))).frame.minY
    try await reader.readBack(controller, by: list.contentOffset.y - next + 400)
    let before = try reader.sits(controller, row: 1), height = try reader.height(controller, row: 1)
    #expect(before.top < 0)
    try await reader.resize(controller, row: 1, to: height + 600)
    #expect(abs(try reader.sits(controller, row: 1).top - before.top) < 1)
    try await reader.resize(controller, row: 1, to: height)
    #expect(abs(try reader.sits(controller, row: 1).top - before.top) < 1)
    #expect(!controller.scroll.atBottom, "folding while reading back doesn't take you to the end")
}

enum Past: CaseIterable, Sendable {
    /// Pulled down at the top, or up at the end, of a conversation taller than the screen; or of one shorter.
    case top, end, topOfAShortOne, endOfAShortOne
}

/// The transcript is told something (the connection goes, the agent sets to work) while a finger has it past an
/// edge, or while it springs back: the words stay where they are.
@MainActor
@Test(arguments: Past.allCases, [TranscriptController.Finger.dragging, .gone])
func whatComesInPastAnEdgeMovesNothing(_ past: Past, _ finger: TranscriptController.Finger) async throws {
    let short = past == .topOfAShortOne || past == .endOfAShortOne, up = past == .end || past == .endOfAShortOne
    let reader = try Reader((1...(short ? 1 : 12)).map { said($0, paragraphs: 2) })
    let controller = try await reader.open(), list = try reader.view(controller)
    controller.hold(finger)
    // Up there as a finger goes, not in one leap: the rows on the way are measured as they come into view.
    while !up, list.contentOffset.y > -list.contentInset.top {
        list.contentOffset.y = max(-list.contentInset.top, list.contentOffset.y - 120)
        list.layoutIfNeeded()
    }
    // The message at that edge, on the screen.
    func words() throws -> CGFloat {
        let row = IndexPath(item: up ? reader.blocks.count - 1 : 0, section: 0)
        return try #require(list.layoutAttributesForItem(at: row)).frame.minY - list.contentOffset.y
    }
    let top = -list.contentInset.top, end = max(top, list.contentSize.height + list.contentInset.bottom - list.bounds.height)
    for edge in stride(from: CGFloat(4), through: 160, by: 12) {
        let at = up ? end + edge : top - edge
        list.contentOffset.y = at
        list.layoutIfNeeded()
        let was = try words()
        for n in 0..<4 {
            var content = TranscriptContent(blocks: reader.blocks)
            content.live = n % 2 == 0
            if n > 1 { content.working = .init(since: 1, queued: 0, hardwareKeyboard: false, steps: nil) }
            controller.update(content)
            list.layoutIfNeeded()
            try await Task.sleep(for: .milliseconds(20))
            list.layoutIfNeeded()
            #expect(abs(list.contentOffset.y - at) <= 0.5, "\(Int(edge)) past: update \(n) moved it by \(list.contentOffset.y - at)")
            let now = try words()
            #expect(abs(now - was) <= 0.5, "\(Int(edge)) past: update \(n) moved the words by \(now - was)")
        }
        controller.update(TranscriptContent(blocks: reader.blocks))
        list.layoutIfNeeded()
    }
    controller.hold(nil)
}

/// The page before comes in under a finger, in a conversation that's hardly taller than the screen: its end is in
/// reach all the while, and what's under the finger stays there all the same.
@MainActor
@Test(arguments: [TranscriptController.Finger.resting, .dragging, .gone], [1, 3, 4])
func aPageGoingInAboveAConversationAsTallAsTheScreenMovesNothing(_ finger: TranscriptController.Finger, _ messages: Int) async throws {
    let reader = try Reader((11..<(11 + messages)).map { said($0, paragraphs: 4) })
    let controller = try await reader.open(), list = try reader.view(controller)
    func content(_ blocks: [FeedBlock]) -> TranscriptContent {
        var content = TranscriptContent(blocks: blocks)
        content.hasOlder = true
        return content
    }
    controller.update(content(reader.blocks))
    try await reader.settle()
    func last(_ blocks: Int) throws -> CGFloat {
        try #require(list.layoutAttributesForItem(at: IndexPath(item: blocks, section: 0))).frame.minY - list.contentOffset.y
    }
    controller.hold(finger)
    if finger != .resting {
        let from = list.contentOffset.y
        for step in 1...8 { list.contentOffset.y = from - CGFloat(step) * 4; list.layoutIfNeeded() }
    }
    let was = try last(messages)
    let blocks = (1...6).map { said($0, paragraphs: 5) } + reader.blocks
    controller.update(content(blocks))
    var most: CGFloat = 0
    for _ in 0..<12 {
        list.layoutIfNeeded()
        most = max(most, abs(try last(blocks.count) - was))
        try await Task.sleep(for: .milliseconds(20))
    }
    #expect(most <= 0.5, "\(messages) messages: the last one moved by \(most); \(controller.diagnostics.map { "\($0)" } ?? "")")
    controller.hold(nil)
}

/// The page before is from the day before: the first message gets its day over it, and stays where it was.
@MainActor
@Test(arguments: [false, true]) func aDayOverTheFirstMessageMovesNothing(_ resting: Bool) async throws {
    let reader = try Reader((11...16).map { said($0, paragraphs: 3) })
    let controller = try await reader.open(), list = try reader.view(controller)
    var content = TranscriptContent(blocks: reader.blocks)
    content.hasOlder = true
    controller.update(content)
    try await reader.settle()
    controller.hold(.dragging)
    while list.contentOffset.y > -list.contentInset.top {
        list.contentOffset.y = max(-list.contentInset.top, list.contentOffset.y - 60)
        list.layoutIfNeeded()
    }
    controller.hold(resting ? .resting : nil)
    // Where the first message ends: its words hang from there.
    func end(_ row: Int) throws -> CGFloat {
        try #require(list.layoutAttributesForItem(at: IndexPath(item: row, section: 0))).frame.maxY - list.contentOffset.y
    }
    let was = try end(1), first = try #require(reader.blocks.first)
    content = TranscriptContent(blocks: (1...4).map { said($0, paragraphs: 5) } + reader.blocks)
    content.hasOlder = true
    content.dayBreaks = [first.id: 1_796_079_900_000]
    controller.update(content)
    var most: CGFloat = 0
    for _ in 0..<12 {
        list.layoutIfNeeded()
        most = max(most, abs(try end(5) - was))
        try await Task.sleep(for: .milliseconds(20))
    }
    #expect(most <= 0.5, "the first message moved by \(most); \(controller.diagnostics.map { "\($0)" } ?? "")")
    controller.hold(nil)
}

/// What the UI tests go by (`Watched`) sees words that move, and only those.
@MainActor
@Test func theWatcherSeesTheWordsMove() async throws {
    func turn(_ from: Int) -> FeedBlock {
        .agent(key: "m\(from)", seq: from, at: 0, items: (from...20).map {
            .part(key: "m20.\($0)", part: .text("Step \($0), long enough to take a line or two on any screen it is read on, whatever its text size."))
        })
    }
    let rest = (21...26).map { said($0, paragraphs: 3) }
    let reader = try Reader([turn(18)] + rest)
    let controller = try await reader.open(), list = try reader.view(controller)
    controller.hold(.dragging)
    while list.contentOffset.y > -list.contentInset.top {
        list.contentOffset.y = max(-list.contentInset.top, list.contentOffset.y - 60)
        list.layoutIfNeeded()
    }
    // A page that carries on the turn at the top, under a finger at rest: the row grows, its words stay.
    controller.hold(.resting)
    controller.seeWords()
    let row = try #require(list.layoutAttributesForItem(at: IndexPath(item: 0, section: 0))).frame.height
    controller.update(TranscriptContent(blocks: [turn(8)] + rest))
    for _ in 0..<10 {
        list.layoutIfNeeded()
        controller.seeWords()
        try await Task.sleep(for: .milliseconds(20))
    }
    let grown = try #require(list.layoutAttributesForItem(at: IndexPath(item: 0, section: 0))).frame.height
    #expect(grown > row + 100, "the page added nothing to the turn")
    #expect(controller.pull?.back == 0 && controller.pull?.lost == 0 && controller.pull?.frames == 10, "\(controller.pull.map { "\($0)" } ?? "nothing seen")")

    // At rest, a line that comes in under the words pushes them up, in a row whose end stays: what a turn's time did.
    controller.hold(nil)
    controller.seeWords()
    controller.seeWords()
    let still = try #require(controller.rest)
    #expect(still.back == 0 && still.frames == 1)
    list.contentOffset.y += 22
    controller.seeWords()
    let moved = try #require(controller.rest)
    #expect(moved.back == 1 && abs(moved.most - 22) < 0.5, "\(moved)")
}

/// A page that's in and not laid out yet is on no frame: one look at it is skipped, and counted as that. Words that
/// aren't there at the next look are lost, whether the page is laid out by then or still isn't.
@MainActor
@Test(arguments: [nil, false, true]) func theWatcherSkipsOneLookAtAPageNotLaidOut(_ goneLaidOut: Bool?) async throws {
    let rest = (21...26).map { said($0, paragraphs: 2) }
    let reader = try Reader(rest)
    let controller = try await reader.open(), list = try reader.view(controller)
    list.contentOffset.y = -list.contentInset.top
    list.layoutIfNeeded()
    controller.seeWords()
    controller.seeWords()
    func saw(_ frames: Int, skipped: Int, lost: Int, _ when: String) {
        let seen = controller.rest
        #expect(seen?.frames == frames && seen?.skipped == skipped && seen?.lost == lost && seen?.back == 0, "\(when): \(seen.map { "\($0)" } ?? "nothing seen")")
    }
    saw(1, skipped: 0, lost: 0, "at rest")
    controller.update(TranscriptContent(blocks: (7...20).map { said($0, paragraphs: 3) } + rest))
    try #require(list.layer.needsLayout(), "the page was laid out at once: this says nothing")
    controller.seeWords()
    saw(1, skipped: 1, lost: 0, "a page in, not laid out")
    switch goneLaidOut {
    case nil:
        list.layoutIfNeeded()
        controller.seeWords()
        saw(2, skipped: 1, lost: 0, "laid out")
        // Later gone from a list that is laid out, a layout due again or not.
        for cell in list.visibleCells { cell.isHidden = true }
        controller.seeWords()
        saw(2, skipped: 1, lost: 1, "gone")
        list.setNeedsLayout()
        controller.seeWords()
        saw(2, skipped: 1, lost: 2, "gone, a layout due")
    case false?:
        controller.seeWords()
        saw(1, skipped: 1, lost: 1, "still not laid out")
        controller.seeWords()
        saw(1, skipped: 1, lost: 2, "and again")
    case true?:
        list.layoutIfNeeded()
        for cell in list.visibleCells { cell.isHidden = true }
        controller.seeWords()
        saw(1, skipped: 1, lost: 1, "laid out without them")
    }
}

/// What the watcher can't tell: an empty frame on the screen, and a page in right after it, before the look. That one
/// look passes for a skipped one, and the next doesn't. So the UI tests allow only a few (`EarlierMessagesUITests`).
@MainActor
@Test func anEmptyFrameJustBeforeAPagePassesForOneSkippedLook() async throws {
    let rest = (21...26).map { said($0, paragraphs: 2) }
    let reader = try Reader(rest)
    let controller = try await reader.open(), list = try reader.view(controller)
    list.contentOffset.y = -list.contentInset.top
    list.layoutIfNeeded()
    controller.seeWords()
    controller.seeWords()
    try #require(controller.rest?.frames == 1 && controller.rest?.lost == 0)
    // Laid out and drawn without the words.
    for cell in list.visibleCells { cell.isHidden = true }
    controller.update(TranscriptContent(blocks: (7...20).map { said($0, paragraphs: 3) } + rest))
    try #require(list.layer.needsLayout(), "the page was laid out at once: this says nothing")
    controller.seeWords()
    #expect(controller.rest?.skipped == 1 && controller.rest?.lost == 0, "\(controller.rest.map { "\($0)" } ?? "nothing seen")")
    controller.seeWords()
    #expect(controller.rest?.skipped == 1 && controller.rest?.lost == 1, "\(controller.rest.map { "\($0)" } ?? "nothing seen")")
}

/// The button over the oldest message is as tall in every state, and at the usual text size a line, as ever.
@MainActor
@Test(arguments: [DynamicTypeSize.large, .xxxLarge, .accessibility5]) func theButtonForEarlierMessagesKeepsItsHeight(_ size: DynamicTypeSize) {
    func height(_ view: some View) -> CGFloat {
        UIHostingController(rootView: view.environment(\.dynamicTypeSize, size)).sizeThatFits(in: CGSize(width: 358, height: CGFloat.greatestFiniteMagnitude)).height
    }
    let states: [(OlderPages.Phase, Bool)] = [(.idle, true), (.loading, true), (.failed, true), (.idle, false), (.failed, false)]
    let heights = states.map { height(EarlierMessagesButton(phase: $0.0, live: $0.1) {}) }
    #expect(Set(heights).count == 1, "\(heights)")
    let line = height(Button {} label: { Label(OlderPages.Phase.idleWords, systemImage: "arrow.up").font(.ah(.footnote)) }.buttonStyle(.bordered))
    if size == .large { #expect(heights[0] == line, "\(heights[0]) tall, a line is \(line)") }
}
#endif
