#if !SWIFT_PACKAGE && canImport(UIKit)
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
    /// In whole rows' heights: the column just clips the round corners.
    var heights: [Int] { cards.map { ($0.count + 4) / 10 * 10 } }
}

/// The list in a window of its own, changed and looked at while it moves.
@MainActor private final class Stage {
    let groups = Groups()
    private let window: UIWindow
    private let size = CGSize(width: 402, height: 900)
    private let still: Bool

    init(_ groups: [(String, [String])], still: Bool = false) async throws {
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
            let row = cell.bounds.insetBy(dx: InboxView.cardSide, dy: 0)
            return !(mask.presentation() ?? mask).frame.insetBy(dx: -0.5, dy: -0.5).contains(row)
        }.count)
    }

    func scroll(by distance: CGFloat) {
        guard let list else { return }
        let most = max(0, list.contentSize.height - list.bounds.height)
        list.contentOffset.y = min(max(0, list.contentOffset.y + distance), most)
        list.layoutIfNeeded()
    }

    /// Every frame of the next `seconds`.
    func film(_ seconds: Double) async throws -> [Shot] {
        var shots: [Shot] = []
        let end = CACurrentMediaTime() + seconds
        while CACurrentMediaTime() < end {
            shots.append(try shot())
            try await Task.sleep(for: .milliseconds(6))
        }
        return shots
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
    #expect(shots.count > 12, "\(what): \(shots.count) frames are too few to say anything")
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
            whole(try await stage.film(0.6), cards: cards, "opening, \(after) after it, \(below) below")
            stage.change("Working", to: family + after)
            whole(try await stage.film(0.6), cards: cards, "closing, \(after) after it, \(below) below")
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
        shots += try await stage.film(0.7)
        whole(shots, cards: 2...2, "turned round")
        let last = try #require(shots.last)
        #expect(last.heights == [420, 60], "it ends as the last tap left it: \(last.cards)")
    }

    /// Cells are used again while the card moves: none keeps the cut of the row it was.
    @Test func aRowScrolledInDuringAFoldIsntCut() async throws {
        let many = (1...16).map { "worker \($0)" }, quiet = (1...40).map { "quiet \($0)" }
        let stage = try await Stage([("Working", family + many), ("Quiet", quiet)])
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
        whole(try await stage.film(0.6), cards: 2...2, "one more on top")
        stage.change("Working", to: ["new", "a"])
        whole(try await stage.film(0.6), cards: 2...2, "the last one ended")
        stage.change("Working", to: ["a"])
        whole(try await stage.film(0.6), cards: 2...2, "the first one ended")
        withAnimation(.snappy(duration: 0.2)) { stage.groups.all = [(name: "Working", rows: ["a", "d"]), (name: "Quiet", rows: ["c"])] }
        whole(try await stage.film(0.6), cards: 2...2, "one went from Quiet to Working")
    }

    @Test func aGroupFoldsUpToItsHeading() async throws {
        let stage = try await Stage([("Working", ["a"]), ("Quiet", ["b", "c", "d"])])
        defer { stage.close() }
        stage.change("Quiet", to: [])
        whole(try await stage.film(0.6), cards: 1...2, "folding")
        #expect(try stage.shot().cards.count == 1)
        stage.change("Quiet", to: ["b", "c", "d"])
        whole(try await stage.film(0.6), cards: 1...2, "unfolding")
        #expect(try stage.shot().heights == [60, 180])
    }

    @Test func withoutMotionTheCornersAreRightAtOnce() async throws {
        let stage = try await Stage([("Working", family), ("Quiet", ["one"])], still: true)
        defer { stage.close() }
        stage.change("Working", to: family + workers)
        let shots = try await stage.film(0.4)
        #expect(shots.allSatisfy { $0.faults.isEmpty && $0.cards.count == 2 })
        #expect(Set(shots.map(\.heights)).isSubset(of: [[120, 60], [420, 60]]), "folded, then open, and nothing between: \(Set(shots.map(\.heights)))")
    }
}
#endif
