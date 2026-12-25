#if !SWIFT_PACKAGE && canImport(UIKit) && !targetEnvironment(macCatalyst)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

@MainActor @Observable private final class Groups {
    var all: [(name: String, rows: [String])] = []
}

private struct GroupsList: View {
    let groups: Groups
    var body: some View {
        List {
            ForEach(groups.all, id: \.name) { group in
                Section {
                    ForEach(group.rows, id: \.self) { row in
                        Text(row).frame(maxWidth: .infinity, minHeight: 60, alignment: .leading)
                            .inboxRow(place(group.rows.firstIndex(of: row) ?? 0, of: group.rows.count, on: group.name))
                    }
                } header: {
                    CardHeading(title: group.name).cardHeading()
                }
                .flatSection()
            }
        }
        .modifier(FlatListStyle())
        .listSectionSpacing(0)
        .modifier(InboxCards(on: true))
    }
}

private func place(_ index: Int, of count: Int, on group: String) -> CardPlace { CardPlace(index, of: count, on: group) }

/// One frame of the list: where its cards are, read off the screen down a column just inside their
/// left edge, which no word or line reaches, and what's wrong with them.
private struct Shot {
    var cards: [ClosedRange<Int>] = []
    var faults: [String] = []
    /// Taken while rows or cards were on their way.
    var moving = false
    /// In whole rows' heights: the column just clips the round corners.
    var heights: [Int] { cards.map { ($0.count + 4) / 10 * 10 } }
}

/// The list in a window of its own, changed and looked at while it moves. What moves in it runs slower than
/// in the app, by as much as this machine is slow at looking.
@MainActor private final class Stage {
    let groups = Groups()
    private let window: UIWindow
    private let size = CGSize(width: 402, height: 900)
    private let still: Bool
    /// How long the last ones took.
    private var pictures: [Double] = []

    init(_ groups: [(String, [String])], still: Bool = false, slowed: Bool = true) async throws {
        self.still = still
        self.groups.all = groups.map { (name: $0.0, rows: $0.1) }
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        window = UIWindow(windowScene: scene)
        window.frame = CGRect(origin: .zero, size: size)
        window.overrideUserInterfaceStyle = .light
        window.rootViewController = UIHostingController(rootView: GroupsList(groups: self.groups).ignoresSafeArea())
        window.isHidden = false
        window.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(400))
        if slowed, !still { try await slow() }
    }

    /// Timed before anything moves, so that a fold's first pictures are close together too.
    private func slow() async throws {
        let start = CACurrentMediaTime()
        for _ in 0..<5 {
            _ = try shot()
            try await Task.sleep(for: .milliseconds(6))
        }
        pace((CACurrentMediaTime() - start) / 5)
    }

    /// Ninety pictures for each second of a fold, however long a `picture` takes, and half as fast as in the
    /// app at the most. A machine can get busy halfway: then it goes on slower from where it is, and faster again
    /// after that. By what the last five usually took: one picture that hangs says nothing about the next. Slowed,
    /// never stopped: the list ends a fold when its animations end.
    func pace(_ picture: Double) {
        pictures = Array((pictures + [picture]).suffix(5))
        let usual = pictures.sorted()[(pictures.count - 1) / 2]
        let layer = window.layer, speed = Float(min(0.5, max(0.02, 1 / (90 * usual))))
        guard abs(speed - layer.speed) > layer.speed * 0.2 else { return }
        // Slowed here on purpose: a fold may take as long as it does.
        if let list { CardGrounds.of(list).patience = 60 }
        let now = CACurrentMediaTime(), here = clock
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        layer.timeOffset = here
        layer.beginTime = layer.superlayer?.convertTime(now, from: nil) ?? now
        layer.speed = speed
        CATransaction.commit()
    }

    var speed: Float { window.layer.speed }

    /// The time in the window, in which its animations run.
    private var clock: Double { window.layer.convertTime(CACurrentMediaTime(), from: nil) }

    private var moving: Bool {
        guard let list else { return false }
        let grounds = list.subviews.filter { $0 is CardGrounds }.flatMap(\.subviews)
        return (grounds + list.subviews.filter { $0 is UICollectionViewCell }).contains { $0.layer.animationKeys()?.isEmpty == false }
    }

    func close() { window.isHidden = true }

    func change(_ name: String, to rows: [String]) {
        withAnimation(still ? nil : .snappy(duration: 0.2)) {
            for index in groups.all.indices where groups.all[index].name == name { groups.all[index].rows = rows }
        }
    }

    var list: UICollectionView? {
        func find(_ view: UIView) -> UICollectionView? { view as? UICollectionView ?? view.subviews.lazy.compactMap(find).first }
        return find(window)
    }
    /// The cells that are cut off, and those of them that neither come nor go and yet lack something. One
    /// that has faded away is out of sight, and one that has arrived is whole: on a busy machine either can
    /// keep its cut a moment longer, till the list and the card have tidied up.
    var cut: (all: Int, wrongly: Int) {
        let cut = list?.subviews.filter { $0 is UICollectionViewCell && !$0.isHidden && $0.layer.mask != nil } ?? []
        return (cut.count, cut.filter { cell in
            let fades = (cell.layer.animationKeys() ?? []).contains { (cell.layer.animation(forKey: $0) as? CABasicAnimation)?.keyPath == "opacity" }
            guard !fades, (cell.layer.presentation() ?? cell.layer).opacity > 0, let mask = cell.layer.mask else { return false }
            return !(mask.presentation() ?? mask).frame.insetBy(dx: -0.5, dy: -0.5).contains(cell.bounds)
        }.count)
    }

    func scroll(by distance: CGFloat) {
        guard let list else { return }
        let most = max(0, list.contentSize.height - list.bounds.height)
        list.contentOffset.y = min(max(0, list.contentOffset.y + distance), most)
        list.layoutIfNeeded()
    }

    /// Every frame of a change, till it has come to rest and a little after; or of its next `seconds`, by its
    /// own clock. Twenty seconds of ours are the most it gets.
    func film(_ seconds: Double? = nil) async throws -> [Shot] {
        var shots: [Shot] = [], moved = false, resting = 0
        let start = clock, end = CACurrentMediaTime() + 20
        var last = CACurrentMediaTime()
        while CACurrentMediaTime() < end {
            let moving = moving
            var frame = try shot()
            frame.moving = moving
            shots.append(frame)
            moved = moved || moving
            resting = moving ? 0 : resting + 1
            if let seconds { if clock - start >= seconds { return shots } } else if moved, resting >= 10 { return shots }
            try await Task.sleep(for: .milliseconds(6))
            if !still { pace(CACurrentMediaTime() - last) }
            last = CACurrentMediaTime()
        }
        Issue.record(moved ? "it never came to rest" : "it never moved")
        return shots
    }

    /// The window's color at a point, as it's on screen.
    func color(_ x: Int, _ y: Int) throws -> [Int] {
        let context = try #require(CGContext(data: nil, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.translateBy(x: CGFloat(-x), y: CGFloat(y) + 1)
        context.scaleBy(x: 1, y: -1)
        window.layoutIfNeeded()
        window.layer.render(in: context)
        let pixel = try #require(context.data).bindMemory(to: UInt8.self, capacity: 4)
        return (0..<3).map { Int(pixel[$0]) }
    }

    func shot() throws -> Shot {
        let width = Int(size.width), height = Int(size.height)
        let context = try #require(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.translateBy(x: 0, y: size.height)
        context.scaleBy(x: 1, y: -1)
        // The layers as they stand at this moment, on their way or not.
        (window.layer.presentation() ?? window.layer).render(in: context)
        let pixels = try #require(context.data).bindMemory(to: UInt8.self, capacity: width * height * 4)
        // In the light look a card is white, and the page under it 237.
        func white(_ x: Int, _ y: Int) -> Bool { let at = (y * width + x) * 4; return min(pixels[at], pixels[at + 1], pixels[at + 2]) >= 250 }
        func page(_ x: Int, _ y: Int) -> Bool { let at = (y * width + x) * 4; return pixels[at] <= 240 }
        let edge = Int(InboxView.cardSide), inside = edge + 14, corner = Int(Corner.card)
        var shot = Shot(), top: Int?
        for y in 0..<height {
            if white(inside, y) { if top == nil { top = y } } else {
                if let start = top { shot.cards.append(start...(y - 1)); top = nil }
                // A card's edge can blend one row of pixels, not two.
                if y < height - 1, !page(inside, y), !page(inside, y + 1), !white(inside, y + 1) { shot.faults.append("half a card's color at \(y)") }
            }
        }
        if let top { shot.cards.append(top...(height - 1)) }
        for card in shot.cards where card.count > 2 * corner + 4 {
            // Its sides run straight from one round corner to the other, and its corners are round.
            for y in (card.lowerBound + corner)...(card.upperBound - corner) where !white(edge + 1, y) { shot.faults.append("a notch at \(y) in \(card)"); break }
            if white(edge + 1, card.lowerBound + 1) { shot.faults.append("square on top: \(card)") }
            if card.upperBound < height - 1, white(edge + 1, card.upperBound - 1) { shot.faults.append("square below: \(card)") }
        }
        return shot
    }
}

@MainActor private func whole(_ shots: [Shot], cards: ClosedRange<Int>, _ what: String) {
    let moving = shots.filter(\.moving).count
    #expect(moving > 12, "\(what): \(moving) frames of it moving are too few to say anything")
    let bad = shots.enumerated().filter { !$0.element.faults.isEmpty || !cards.contains($0.element.cards.count) }
    #expect(bad.isEmpty, "\(what): \(bad.count) of \(shots.count) frames, first \(bad.first.map { "\($0.offset): \($0.element.cards) \($0.element.faults.prefix(3))" } ?? "")")
    #expect(Set(shots.map { $0.cards.map(\.upperBound) }).count > 3, "\(what): its edge travels")
}

private let family = ["chief", "team"], workers = (1...5).map { "worker \($0)" }

@Suite(.serialized, .enabled(if: !MacCheck.on)) @MainActor struct CardFoldTests {
    @Test func aCardStaysWholeWhileItsWorkersComeAndGo() async throws {
        for (after, below) in [([], []), (["other"], []), ([], ["one", "two"]), (["other"], ["one", "two"])] as [([String], [String])] {
            let stage = try await Stage([("Working", family + after)] + (below.isEmpty ? [] : [("Quiet", below)]))
            defer { stage.close() }
            let cards = below.isEmpty ? 1...1 : 2...2
            stage.change("Working", to: family + workers + after)
            whole(try await stage.film(), cards: cards, "opening, \(after) after it, \(below) below")
            stage.change("Working", to: family + after)
            whole(try await stage.film(), cards: cards, "closing, \(after) after it, \(below) below")
        }
    }

    @Test func aFoldTurnedRoundHalfwayIsStillACard() async throws {
        let stage = try await Stage([("Working", family), ("Quiet", ["one"])])
        defer { stage.close() }
        var shots: [Shot] = []
        for step in 0..<5 {
            stage.change("Working", to: step.isMultiple(of: 2) ? family + workers : family)
            shots += try await stage.film(0.11)
        }
        shots += try await stage.film()
        whole(shots, cards: 2...2, "turned round")
        let last = try #require(shots.last)
        #expect(last.heights == [420, 60], "it ends as the last tap left it: \(last.cards)")
    }

    /// Cells are used again while the card moves: none keeps the cut of the row it was.
    @Test func aRowScrolledInDuringAFoldIsntCut() async throws {
        let many = (1...16).map { "worker \($0)" }, quiet = (1...40).map { "quiet \($0)" }
        // As fast as in the app: what's looked at is what the list does with its cells, at any moment.
        let stage = try await Stage([("Working", family + many), ("Quiet", quiet)], slowed: false)
        defer { stage.close() }
        var most = 0, during = 0, after = 0
        for step in 0..<6 {
            stage.change("Working", to: step.isMultiple(of: 2) ? family : family + many)
            for _ in 0..<8 {
                try await Task.sleep(for: .milliseconds(12))
                stage.scroll(by: step % 4 < 2 ? 220 : -220)
                most = max(most, stage.cut.all)
                during = max(during, stage.cut.wrongly)
            }
        }
        #expect(most > 0, "no row was ever cut, so this says nothing")
        #expect(during == 0, "while it moves, \(during) cells cut that neither come nor go")
        try await Task.sleep(for: .milliseconds(1200))
        // Through the whole list and back: cells the list had put away come out again.
        for step in 0..<40 {
            after = max(after, stage.cut.all)
            stage.scroll(by: step < 20 ? 300 : -300)
            try await Task.sleep(for: .milliseconds(12))
        }
        #expect(after == 0, "\(after) cells still cut at rest")
        #expect(try stage.shot().faults.isEmpty)
    }

    @Test func rowsComeAndGoAtBothEndsOfACard() async throws {
        let stage = try await Stage([("Working", ["a", "b"]), ("Quiet", ["c", "d"])])
        defer { stage.close() }
        stage.change("Working", to: ["new", "a", "b"])
        whole(try await stage.film(), cards: 2...2, "one more on top")
        stage.change("Working", to: ["new", "a"])
        whole(try await stage.film(), cards: 2...2, "the last one ended")
        stage.change("Working", to: ["a"])
        whole(try await stage.film(), cards: 2...2, "the first one ended")
        withAnimation(.snappy(duration: 0.2)) { stage.groups.all = [(name: "Working", rows: ["a", "d"]), (name: "Quiet", rows: ["c"])] }
        whole(try await stage.film(), cards: 2...2, "one went from Quiet to Working")
    }

    @Test func aGroupFoldsUpToItsHeading() async throws {
        let stage = try await Stage([("Working", ["a"]), ("Quiet", ["b", "c", "d"])])
        defer { stage.close() }
        stage.change("Quiet", to: [])
        let folding = try await stage.film()
        whole(folding, cards: 1...2, "folding")
        // A film ends with ten pictures at rest.
        let left = folding.suffix(10).filter { $0.cards.count != 1 }.count
        #expect(left == 0, "folded up, the card is gone at once: still there in \(left) of 10")
        stage.change("Quiet", to: ["b", "c", "d"])
        whole(try await stage.film(), cards: 1...2, "unfolding")
        #expect(try stage.shot().heights == [60, 180])
    }

    /// At GitHub one picture hung, and the rest of the film ran at a fiftieth of its speed: it never ended.
    @Test func aFilmKeepsItsPaceWhenOnePictureHangs() async throws {
        let stage = try await Stage([("Working", family)], slowed: false)
        defer { stage.close() }
        for _ in 0..<5 { stage.pace(0.03) }
        let speed = stage.speed
        #expect(speed > 0.3 && speed < 0.5)
        stage.pace(2)
        #expect(stage.speed == speed, "one that hangs")
        for _ in 0..<4 { stage.pace(0.1) }
        #expect(stage.speed < 0.15, "a machine that is slow now")
        for _ in 0..<4 { stage.pace(0.03) }
        #expect(stage.speed > 0.3, "and no longer")
    }

    @Test func withoutMotionTheCornersAreRightAtOnce() async throws {
        let stage = try await Stage([("Working", family), ("Quiet", ["one"])], still: true)
        defer { stage.close() }
        stage.change("Working", to: family + workers)
        let shots = try await stage.film(0.4)
        #expect(shots.allSatisfy { $0.faults.isEmpty && $0.cards.count == 2 })
        #expect(Set(shots.map(\.heights)).isSubset(of: [[120, 60], [420, 60]]), "folded, then open, and nothing between: \(Set(shots.map(\.heights)))")
    }

    /// A row swiped aside, as the list does it: the whole cell moves. Beside the card is the page.
    @Test(arguments: [-70.0, 70]) func aSwipedRowEndsAtItsCardsEdge(by distance: CGFloat) async throws {
        let stage = try await Stage([("Working", family), ("Quiet", ["one"])])
        defer { stage.close() }
        let list = try #require(stage.list)
        let cell = try #require(list.visibleCells.first { $0.frame.height == 60 })
        // Ink from one end of the row to the other, as far as any words could run.
        let ink = UIView(frame: cell.bounds)
        ink.backgroundColor = .black
        cell.addSubview(ink)
        // The list puts what a swipe can do beside the row, from the cell's own edges: they're the card's.
        let side = InboxView.cardSide
        #expect(cell.frame.minX == side && cell.frame.maxX == list.bounds.width - side, "a row is as wide as its card")
        let row = Int(cell.convert(cell.bounds, to: nil).midY), beside = distance < 0 ? 8 : 394, on = distance < 0 ? 24 : 378
        let page = try stage.color(beside, 890)
        for part in [0.2, 0.5, 1] {
            cell.frame.origin.x = side + distance * part
            #expect(try stage.color(beside, row) == page, "\(distance * part) aside")
            #expect(try stage.color(on, row) == [0, 0, 0], "on its card it's all there")
        }
        let pieces = list.subviews.filter { $0.layer.zPosition == 1 && $0.frame.width == side }
        pieces.forEach { $0.isHidden = true }
        #expect(try stage.color(beside, row) == [0, 0, 0], "the ink is there to be hidden")
        pieces.forEach { $0.isHidden = false }
        cell.frame.origin.x = side
        ink.removeFromSuperview()
        try await Task.sleep(for: .milliseconds(800))
        #expect(!list.subviews.contains { $0.layer.zPosition == 1 && $0.frame.width == side }, "nothing of it stays")
    }
}
#endif
