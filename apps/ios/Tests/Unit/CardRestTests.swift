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
        try await Task.sleep(for: .milliseconds(600))
        func find(_ view: UIView) -> UICollectionView? { view as? UICollectionView ?? view.subviews.lazy.compactMap(find).first }
        let list = try #require(find(window))
        let endless = CABasicAnimation(keyPath: "position")
        endless.fromValue = NSValue(cgPoint: .zero)
        endless.toValue = NSValue(cgPoint: .zero)
        endless.isAdditive = true
        endless.duration = 1e6
        endless.fillMode = .both
        endless.isRemovedOnCompletion = false
        for cell in list.visibleCells { cell.layer.add(endless, forKey: "endless") }
        shown.held = ["held", "one more"]
        try await Task.sleep(for: .milliseconds(leaving ? 100 : 2200))
        if leaving {
            NotificationCenter.default.post(name: UIApplication.willEnterForegroundNotification, object: nil)
            // The headings too, which aren't among `visibleCells`: the cards go with whatever of the list still moves.
            for view in list.subviews where view is UICollectionReusableView { view.layer.removeAllAnimations() }
            try await Task.sleep(for: .milliseconds(60))
        }
        let bad = try faults(window, leaving ? "back" : "later")
        #expect(bad.isEmpty, "\(bad.joined(separator: "\n"))")
    }

    enum Clock: CaseIterable { case stopped, stopsOnTheWay, slowsDown, goesBack }

    /// A layer above whose clock stops, slows down or goes back holds what's moving under it, and its end never comes.
    @Test(arguments: Clock.allCases) func aCardArrivesThoughTheClockAboveItStops(clock: Clock) async throws {
        let shown = Shown()
        shown.held = ["held"]; shown.working = ["d", "f"]; shown.quiet = ["quiet"]
        let window = try page(shown)
        defer { window.isHidden = true }
        try await Task.sleep(for: .milliseconds(600))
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
        try await Task.sleep(for: .milliseconds(2200))
        let bad = try faults(window, "\(clock)")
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

    @Test(arguments: [900, 60]) func cardsLieUnderTheirRowsWhateverSpaceIsShown(pause: Int) async throws {
        let shown = Shown()
        shown.held = ["held"]; shown.working = ["d", "f", "g"]; shown.quiet = ["quiet"]
        let window = try page(shown)
        defer { window.isHidden = true }
        try await Task.sleep(for: .milliseconds(600))
        var bad = try faults(window, "at first")
        let steps: [(String?, [String], [String], [String])] = [
            ("Elm", ["held"], ["one", "two"], ["quiet"]), ("Birch", [], ["pine"], []), (nil, ["held"], ["d", "f", "g", "pine"], ["quiet"]),
            ("Boats", ["chief"], ["d", "f", "g"], []), ("Boats", [], ["chief", "d", "f", "g"], []), (nil, [], ["chief", "d", "f", "g", "pine"], ["quiet"]),
        ]
        for (index, step) in steps.enumerated() {
            (shown.space, shown.held, shown.working, shown.quiet) = step
            try await Task.sleep(for: .milliseconds(pause))
            if pause == 900 { bad += try faults(window, "step \(index) \(step.0 ?? "Inbox")") }
        }
        try await Task.sleep(for: .milliseconds(1500))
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
