#if !SWIFT_PACKAGE && canImport(UIKit) && !targetEnvironment(macCatalyst)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

@MainActor @Observable private final class Shown {
    var space: String?
    var held: [String] = []
    var working: [String] = []
    var quiet: [String] = []
}

/// A box that comes a moment after its row, as a Chief's does once its session is open.
private struct LateBox: View {
    @State private var open = false
    var body: some View {
        Group {
            if open { Color.gray.frame(height: 45) } else { Color.clear.frame(height: 0) }
        }
        .task { open = true }
    }
}

private struct Page: View {
    let shown: Shown
    var body: some View {
        List {
            Section {
                Text(shown.space ?? "Inbox").font(.largeTitle).listRowBackground(Color.clear).listRowSeparator(.hidden)
            }
            if let space = shown.space {
                Section {
                    InboxLead()
                    ForEach([space], id: \.self) { chief in
                        VStack(alignment: .leading, spacing: 6) { Text(chief); LateBox() }
                            .inboxRow(CardPlace(0, of: 1, on: "chiefs"), air: 8)
                    }
                }
                .cardSection()
            }
            group("Held up", shown.held)
            group("Working", shown.working)
            group("Quiet", shown.quiet)
        }
        .modifier(FlatListStyle())
        .listSectionSpacing(0)
        .modifier(InboxCards(on: true))
        .animation(.snappy(duration: 0.35), value: shown.held + ["|"] + shown.working + ["|"] + shown.quiet)
        .animation(.snappy(duration: 0.3), value: shown.space)
    }

    @ViewBuilder private func group(_ name: String, _ rows: [String]) -> some View {
        if !rows.isEmpty {
            Section {
                ForEach(rows, id: \.self) { row in
                    Text(row).frame(maxWidth: .infinity, minHeight: 60, alignment: .leading)
                        .inboxRow(CardPlace(rows.firstIndex(of: row) ?? 0, of: rows.count, on: name))
                }
            } header: {
                CardHeading(title: name, count: rows.count).cardHeading()
            }
            .flatSection()
        }
    }
}

/// The display's frames, counted.
@MainActor private final class Frames: NSObject {
    private var left = 0
    private var done: CheckedContinuation<Void, Never>?

    func pass(_ count: Int) async {
        left = count
        let link = CADisplayLink(target: self, selector: #selector(tick))
        link.add(to: .main, forMode: .common)
        await withCheckedContinuation { done = $0 }
        link.invalidate()
    }

    @objc private func tick() {
        left -= 1
        if left <= 0 { done?.resume(); done = nil }
    }
}

/// Once nothing moves, every card lies exactly under its rows.
@Suite(.serialized, .enabled(if: !MacCheck.on)) @MainActor struct CardRestTests {
    private func faults(_ window: UIWindow, _ what: String) throws -> [String] {
        func find(_ view: UIView) -> UICollectionView? { view as? UICollectionView ?? view.subviews.lazy.compactMap(find).first }
        func marks(_ view: UIView) -> [CardMarkView] { (view as? CardMarkView).map { [$0] } ?? view.subviews.flatMap(marks) }
        let list = try #require(find(window))
        var rows: [CardName: CGRect] = [:]
        for cell in list.visibleCells { for mark in marks(cell) { rows[mark.place.card] = rows[mark.place.card]?.union(cell.frame) ?? cell.frame } }
        let grounds = list.subviews.compactMap { $0 as? CardGrounds }.flatMap(\.subviews).filter { !$0.isHidden && $0.layer.opacity > 0 && $0.frame.height > 0 }
        func now(_ view: UIView) -> CGRect { (view.layer.presentation() ?? view.layer).frame }
        var bad: [String] = []
        for (name, rect) in rows where !grounds.contains(where: { abs(now($0).minY - rect.minY) < 1 && abs(now($0).maxY - rect.maxY) < 1 }) {
            let cards = grounds.map { view in
                let moves = (view.layer.animationKeys() ?? []).compactMap { key in view.layer.animation(forKey: key).map { move in "\(key): \(move) begin \(move.beginTime) lasts \(move.duration) fill \(move.fillMode.rawValue) goes \(move.isRemovedOnCompletion)" } }
                return "model \(view.frame) shown \(now(view)) moves \(moves)"
            }
            bad.append("\(what): \(name) rows \(rect); cards \(cards.joined(separator: " | "))")
        }
        if grounds.count != rows.count { bad.append("\(what): \(grounds.count) cards for \(rows.count) groups") }
        return bad
    }

    private func list(in window: UIWindow) throws -> UICollectionView {
        try #require(Self.find(window))
    }

    private static func find(_ view: UIView) -> UICollectionView? { view as? UICollectionView ?? view.subviews.lazy.compactMap(find).first }

    /// Until the cards are there and at rest: ten looks on end at which none has an animation left and nothing has changed its place,
    /// however slow the machine. A card's own always end, and as late as the list's; the list's may not (that's what's tested), so they
    /// aren't asked. Cards that never come to rest are a failure of their own, which says what was seen.
    private func settle(_ window: UIWindow, _ what: String, within limit: Duration = .seconds(30)) async throws {
        let clock = ContinuousClock(), end = clock.now + limit
        var last: [CGRect] = [], still = 0
        while still < 10 {
            try await Task.sleep(for: .milliseconds(50))
            let list = Self.find(window)
            let cards: [UIView] = list?.subviews.compactMap { $0 as? CardGrounds }.flatMap(\.subviews) ?? []
            let rows: [CGRect] = list?.visibleCells.map(\.frame) ?? []
            let places: [CGRect] = cards.map { ($0.layer.presentation() ?? $0.layer).frame } + rows
            let moving = cards.contains { $0.layer.animationKeys()?.isEmpty == false }
            still = !cards.isEmpty && !moving && places == last ? still + 1 : 0
            last = places
            if clock.now > end {
                let seen: [String] = cards.map { "at \($0.frame) shown \(($0.layer.presentation() ?? $0.layer).frame) moved by \($0.layer.animationKeys() ?? [])" }
                Issue.record("\(what): the cards aren't at rest after \(limit): \(seen.isEmpty ? "none there" : seen.joined(separator: " | "))")
                throw CancellationError()
            }
        }
    }

    /// The cards are looked at again, as for every row that comes in or is drawn anew. Nothing has changed, so nothing moves.
    private func lookedAtAgain(_ window: UIWindow, _ what: String) throws -> [String] {
        for case let cards as CardGrounds in try list(in: window).subviews { cards.setNeedsLayout(); cards.layoutIfNeeded() }
        CATransaction.flush()
        return try faults(window, "\(what), looked at again")
    }

    /// Until what's been set is on the screen: laid out and sent now, and drawn once the display has asked for the frame after.
    private func drawn() async {
        CATransaction.flush()
        let frames = Frames()
        await frames.pass(2)
    }

    /// One that moves nothing, and never ends.
    private func endless(begins: CFTimeInterval = 0) -> CAAnimation {
        let move = CABasicAnimation(keyPath: "position")
        move.fromValue = NSValue(cgPoint: .zero)
        move.toValue = NSValue(cgPoint: .zero)
        move.isAdditive = true
        move.beginTime = begins
        move.duration = 1e6
        move.fillMode = .both
        move.isRemovedOnCompletion = false
        return move
    }

    private func page(_ shown: Shown) throws -> UIWindow {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        window.rootViewController = UIHostingController(rootView: Page(shown: shown))
        window.isHidden = false
        return window
    }

    /// On a phone some of the list's animations never ended (2026-12-25), and what the cards had of them held
    /// each where it had come from: "Working" stood its heading's height over its rows for good.
    @Test(arguments: [false, true]) func aCardArrivesThoughTheListsAnimationNeverEnds(leaving: Bool) async throws {
        let shown = Shown()
        shown.held = ["held"]; shown.working = ["d", "f"]; shown.quiet = ["quiet"]
        let window = try page(shown)
        defer { window.isHidden = true }
        try await settle(window, "at first")
        let list = try list(in: window)
        for cell in list.visibleCells { cell.layer.add(endless(), forKey: "endless") }
        shown.held = ["held", "one more"]
        if leaving {
            try await Task.sleep(for: .milliseconds(100))
            NotificationCenter.default.post(name: UIApplication.willEnterForegroundNotification, object: nil)
            // The headings too, which aren't among `visibleCells`: the cards go with whatever of the list still moves.
            for view in list.subviews where view is UICollectionReusableView { view.layer.removeAllAnimations() }
            try await Task.sleep(for: .milliseconds(60))
        } else {
            // The change is in the list first.
            try await Task.sleep(for: .milliseconds(100))
            try await settle(window, "later")
        }
        var bad = try faults(window, leaving ? "back" : "later")
        bad += try lookedAtAgain(window, leaving ? "back" : "later")
        #expect(bad.isEmpty, "\(bad.joined(separator: "\n"))")
    }

    /// The cards stood off their rows again and again as you scrolled: each row that came in set them going from their old places.
    @Test func theCardsStayUnderTheirRowsWhileYouScrollPastAnAnimationThatNeverEnds() async throws {
        let shown = Shown()
        shown.held = ["held"]; shown.working = ["d", "f"]; shown.quiet = (1...40).map { "quiet \($0)" }
        let window = try page(shown)
        defer { window.isHidden = true }
        try await settle(window, "at first")
        let list = try list(in: window)
        for cell in list.visibleCells { cell.layer.add(endless(), forKey: "endless") }
        shown.held = ["held", "one more"]
        try await Task.sleep(for: .milliseconds(100))
        try await settle(window, "once one more is there")
        let first = Set(list.indexPathsForVisibleItems)
        var bad: [String] = []
        for step in 1...30 {
            list.contentOffset.y += 12
            try await Task.sleep(for: .milliseconds(20))
            CATransaction.flush()
            for card in list.subviews.compactMap({ $0 as? CardGrounds }).flatMap(\.subviews) {
                let now = (card.layer.presentation() ?? card.layer).frame
                if abs(now.minY - card.frame.minY) > 1 || abs(now.maxY - card.frame.maxY) > 1 { bad.append("\(step * 12) pt on: a card at \(card.frame) shown \(now)") }
            }
        }
        #expect(!Set(list.indexPathsForVisibleItems).subtracting(first).isEmpty, "no row came in")
        #expect(bad.isEmpty, "\(bad.count) times off: \(bad.prefix(4).joined(separator: "\n"))")
    }

    /// A change that comes while one is stuck still moves the cards, each with its rows, and looking again on the way changes nothing.
    @Test(arguments: [true, false]) func aChangeMovesTheCardsWithTheirRowsWhileAnotherAnimationIsStuck(stuck: Bool) async throws {
        let shown = Shown()
        shown.held = ["held"]; shown.working = ["d", "f"]; shown.quiet = ["quiet"]
        let window = try page(shown)
        defer { window.isHidden = true }
        try await settle(window, "at first")
        let list = try list(in: window)
        // Set going long ago, and at a tenth of the speed from here on: there's time to look.
        window.layer.speed = 0.1
        for case let cards as CardGrounds in list.subviews { cards.patience *= 10 }
        if stuck { for cell in list.visibleCells { cell.layer.add(endless(begins: cell.layer.convertTime(CACurrentMediaTime(), from: nil) - 100), forKey: "endless") } }
        CATransaction.flush()
        shown.held = ["held", "one more"]
        // Asked in the very moment of the change, before a frame of it, a card can answer with where it's going.
        await drawn()
        var bad: [String] = [], ways: Set<Int> = []
        for look in 1...20 {
            try await Task.sleep(for: .milliseconds(50))
            for again in [false, true] {
                if again { for case let cards as CardGrounds in list.subviews { cards.setNeedsLayout(); cards.layoutIfNeeded() } }
                CATransaction.flush()
                func now(_ view: UIView) -> CGRect { (view.layer.presentation() ?? view.layer).frame }
                func marks(_ view: UIView) -> [CardMarkView] { (view as? CardMarkView).map { [$0] } ?? view.subviews.flatMap(marks) }
                let rows = list.visibleCells.filter { cell in marks(cell).contains { $0.place.card.group == "Working" } }
                let shownRows = rows.map(now).reduce(CGRect.null) { $0.union($1) }, rest = rows.map(\.frame).reduce(CGRect.null) { $0.union($1) }
                let card = try #require(list.subviews.compactMap { $0 as? CardGrounds }.flatMap(\.subviews).first { abs($0.frame.minY - rest.minY) < 1 && abs($0.frame.maxY - rest.maxY) < 1 }, "no card for the rows at \(rest)")
                if abs(now(card).minY - shownRows.minY) > 1.5 || abs(now(card).maxY - shownRows.maxY) > 1.5 { bad.append("look \(look)\(again ? " again" : ""): the card \(now(card)), its rows \(shownRows)") }
                ways.insert(Int((shownRows.minY - rest.minY).rounded()))
            }
        }
        #expect(ways.count > 4, "the rows never seen on their way: \(ways.sorted())")
        #expect(bad.isEmpty, "\(bad.joined(separator: "\n"))")
        try await settle(window, "at the end")
        bad = try faults(window, "at the end")
        #expect(bad.isEmpty, "\(bad.joined(separator: "\n"))")
    }

    enum Clock: CaseIterable { case stopped, stopsOnTheWay, slowsDown, goesBack }

    /// A layer above whose clock stops, slows down or goes back holds what's moving under it, and its end never comes.
    @Test(arguments: Clock.allCases) func aCardArrivesThoughTheClockAboveItStops(clock: Clock) async throws {
        let shown = Shown()
        shown.held = ["held"]; shown.working = ["d", "f"]; shown.quiet = ["quiet"]
        let window = try page(shown)
        defer { window.isHidden = true }
        try await settle(window, "at first")
        let above = try #require(window.rootViewController?.view.layer)
        func run(at speed: Float) {
            let now = CACurrentMediaTime()
            above.timeOffset = now * Double(1 - speed)
            above.speed = speed
        }
        if clock == .stopped { run(at: 0) }
        shown.held = ["held", "one more"]
        try await Task.sleep(for: .milliseconds(60))
        switch clock {
        case .stopped: break
        case .stopsOnTheWay: run(at: 0)
        case .slowsDown: run(at: 0.01)
        case .goesBack: above.timeOffset = -1000
        }
        try await Task.sleep(for: .milliseconds(100))
        try await settle(window, "\(clock)")
        var bad = try faults(window, "\(clock)")
        bad += try lookedAtAgain(window, "\(clock)")
        #expect(bad.isEmpty, "\(bad.joined(separator: "\n"))")
    }

    /// Why they don't end isn't known: the device's log says what such an animation is like, once each.
    @Test func theLogSaysWhichAnimationDidntEnd() async throws {
        let log = ClientLog(file: nil, defaults: nil), before = CardGrounds.log
        log.set(true)
        CardGrounds.log = log
        defer { CardGrounds.log = before }
        let shown = Shown()
        shown.held = ["held"]; shown.working = ["d", "f"]
        let window = try page(shown)
        defer { window.isHidden = true }
        try await Task.sleep(for: .milliseconds(600))
        shown.held = ["held", "one more"]
        try await Task.sleep(for: .milliseconds(2600))
        #expect(log.entries().filter { $0.kind == "animation" }.isEmpty)
        func find(_ view: UIView) -> UICollectionView? { view as? UICollectionView ?? view.subviews.lazy.compactMap(find).first }
        let cell = try #require(find(window)?.visibleCells.first)
        let endless = CABasicAnimation(keyPath: "position")
        endless.fromValue = NSValue(cgPoint: CGPoint(x: 0, y: -45))
        endless.toValue = NSValue(cgPoint: .zero)
        endless.isAdditive = true
        endless.duration = 0.3
        endless.fillMode = .both
        endless.isRemovedOnCompletion = false
        endless.beginTime = cell.layer.convertTime(CACurrentMediaTime(), from: nil) + 1e6
        cell.layer.add(endless, forKey: "endless")
        for more in ["two more", "three more"] {
            shown.held.append(more)
            try await Task.sleep(for: .milliseconds(2300))
        }
        let told = log.entries().filter { $0.kind == "animation" }
        #expect(told.count == 1)
        #expect(told.first?.fields["on"] == .string("row") && told.first?.fields["key"] == .string("endless") && told.first?.fields["fill"] == .string("both"))
        #expect((told.first?.fields["beganSec"]?.number ?? 0) < -900_000 && (told.first?.fields["offY"]?.number ?? 0) == -45)
    }

    /// Each change once the one before is over, and all of them on top of each other; that at a tenth of the speed too, as on a machine
    /// that's far behind.
    @Test(arguments: [(true, 1), (false, 1), (false, 0.1)] as [(Bool, Float)])
    func cardsLieUnderTheirRowsWhateverSpaceIsShown(oneByOne: Bool, speed: Float) async throws {
        let shown = Shown()
        shown.held = ["held"]; shown.working = ["d", "f", "g"]; shown.quiet = ["quiet"]
        let window = try page(shown)
        defer { window.isHidden = true }
        try await settle(window, "at first")
        var bad = try faults(window, "at first")
        window.layer.speed = speed
        for case let cards as CardGrounds in try list(in: window).subviews { cards.patience = cards.patience / Double(speed) }
        let steps: [(String?, [String], [String], [String])] = [
            ("Elm", ["held"], ["one", "two"], ["quiet"]), ("Birch", [], ["pine"], []), (nil, ["held"], ["d", "f", "g", "pine"], ["quiet"]),
            ("Boats", ["chief"], ["d", "f", "g"], []), ("Boats", [], ["chief", "d", "f", "g"], []), (nil, [], ["chief", "d", "f", "g", "pine"], ["quiet"]),
        ]
        for (index, step) in steps.enumerated() {
            (shown.space, shown.held, shown.working, shown.quiet) = step
            try await Task.sleep(for: .milliseconds(60))
            guard oneByOne else { continue }
            try await settle(window, "step \(index) \(step.0 ?? "Inbox")")
            bad += try faults(window, "step \(index) \(step.0 ?? "Inbox")")
        }
        try await settle(window, "at the end")
        bad += try faults(window, "at the end")
        #expect(bad.isEmpty, "\(bad.joined(separator: "\n"))")
    }
}

/// The title is there at once, its chevron after it: on "Meadow" it stood where "Elm" had it.
@Suite(.serialized, .enabled(if: !MacCheck.on)) @MainActor struct InboxTitleTests {
    @Observable final class Chosen { var space: String? = "Elm" }

    private struct Title: View {
        let chosen: Chosen, scene: SceneModel, hub: HubStore
        var body: some View {
            List {
                HStack(spacing: 12) {
                    InboxTitle(scene: scene, hub: hub, project: chosen.space.map { InboxProject(host: "box", name: $0) }, summary: chosen.space == "Meadow" ? "" : "Nothing needs you.")
                    InboxListSwitch(showsNotes: .constant(false))
                }
                .listRowBackground(Color.clear)
            }
            .listStyle(.grouped)
        }
    }

    @Test func theChevronStandsAfterTheNameWhateverSpaceComesNext() async throws {
        let host = NoHostAtAll(), device = DeviceDescriptor(name: "phone", client: "c")
        let hub = HubStore(api: APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: device))
        let scene = SceneModel(sceneID: "title", app: AppModel(services: AppServices(
            database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
            vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(), transport: host, device: device, allowLoopback: true)))
        let chosen = Chosen()
        let windows = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: windows)
        window.frame = CGRect(x: 0, y: 0, width: 402, height: 300)
        window.overrideUserInterfaceStyle = .light
        window.rootViewController = UIHostingController(rootView: Title(chosen: chosen, scene: scene, hub: hub))
        window.isHidden = false
        defer { window.isHidden = true }
        try await Task.sleep(for: .milliseconds(600))
        func ink() throws -> (word: Int, chevron: Int) {
            try ends(UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: false) })
        }
        let names = ["Meadow", "Birch", "paper-boats", "Elm", "Meadow"]
        var rests: [String: (word: Int, chevron: Int)] = [:]
        for name in names {
            chosen.space = name
            try await Task.sleep(for: .milliseconds(400))
            rests[name] = try ink()
        }
        chosen.space = "Birch"
        try await Task.sleep(for: .milliseconds(400))
        for name in names {
            // The list takes three seconds over it here: whatever it moves is still near its start.
            withAnimation(.snappy(duration: 3)) { chosen.space = name }
            try await Task.sleep(for: .milliseconds(150))
            let now = try ink(), rest = try #require(rests[name])
            #expect(rest.word > 40 && rest.chevron > rest.word && now == rest, "\(name): its letters end at \(now.word) and the chevron follows at \(now.chevron); at rest at \(rest.word) and \(rest.chevron)")
        }
    }

    /// The name's dark letters are thick; the chevron is a separate run of the accent after the name's own dot.
    private func ends(_ picture: UIImage) throws -> (word: Int, chevron: Int) {
        let image = try #require(picture.cgImage), width = 402, height = 300
        let context = try #require(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        let pixels = try #require(context.data).bindMemory(to: UInt8.self, capacity: width * height * 4)
        var dark = Set<Int>(), pink = Set<Int>()
        for y in 0..<height { for x in 0..<230 {
            let at = (y * width + x) * 4, r = Int(pixels[at]), g = Int(pixels[at + 1]), b = Int(pixels[at + 2])
            if r < 50, g < 50, b < 60 { dark.insert(x) }
            if r > 150, g < 110, b < 150, r - g > 80 { pink.insert(x) }
        } }
        return (dark.max() ?? 0, pink.min() ?? 0)
    }
}

private struct NoHostAtAll: HTTPTransport {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) { throw URLError(.cannotConnectToHost) }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.cannotConnectToHost) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}
#endif
