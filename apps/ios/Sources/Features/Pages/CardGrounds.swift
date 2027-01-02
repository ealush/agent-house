#if !targetEnvironment(macCatalyst)
import SwiftUI
import UIKit

/// A row's word to its list: which card it's on and where. Drawn by `CardGrounds`.
struct CardMark: UIViewRepresentable {
    let place: CardPlace
    let fill: Color
    /// Round the card, while the system asks for more contrast.
    let edge: Color?
    /// What the cards lie on.
    let page: Color

    func makeUIView(context: Context) -> CardMarkView { CardMarkView() }

    func updateUIView(_ view: CardMarkView, context: Context) {
        view.place = place
        view.fill = UIColor(fill)
        view.edge = edge.map { UIColor($0) }
        view.page = UIColor(page)
        view.grounds?.setNeedsLayout()
    }
}

final class CardMarkView: UIView {
    var place = CardPlace(0, of: 1, on: "")
    var fill = UIColor.clear
    var edge: UIColor?
    var page = UIColor.clear
    fileprivate weak var grounds: CardGrounds?
    fileprivate weak var cell: UICollectionViewCell?
    private var aside: NSKeyValueObservation?

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
    }

    required init?(coder: NSCoder) { nil }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        guard window != nil else { return }
        var above = superview
        while let view = above, !(view is UICollectionView) {
            if let found = view as? UICollectionViewCell { cell = found }
            above = view.superview
        }
        guard let list = above as? UICollectionView else { return }
        grounds = CardGrounds.of(list)
        grounds?.add(self)
        // A swipe moves the cell itself; the list tells no one.
        aside = cell?.layer.observe(\.position) { [weak self] _, _ in
            MainActor.assumeIsolated { if let self, let cell = self.cell { self.grounds?.moved(cell, page: self.page) } }
        }
    }
}

/// The grounds of a list's cards, one for each, behind the rows. A row drew its own piece of its card
/// before: while rows came and went, the list faded them on its own time, their pieces with them, and
/// the card fell apart. Here a card is one shape at every frame. It takes its new size on the very
/// animation the list moves its rows with, and rows that come or go are cut off at its edge.
final class CardGrounds: UIView {
    private struct Ground {
        let view: UIView
        /// What stands over the card (its heading), which it folds up to.
        weak var lead: UICollectionReusableView?
        /// The turn its last row left in.
        var left: Int?
        /// It goes by fading where it stands: its rows fade with it, and aren't cut.
        var fades = false
    }
    /// When each of a card's animations is over, by its layer's clock: ours to say. They're copies of the
    /// list's, and on a phone some never ended: the card stood off its rows by where it had come from, for good.
    private var ends: [ObjectIdentifier: [String: (ends: Double, atLast: Double)]] = [:]
    /// None of the list's own takes this long.
    static let longest = 1.5
    /// How long one may take in real time, whatever its layer's clock does. Only a test that slows its window gives more.
    var patience = CardGrounds.longest + 0.1

    /// The last of the list's animations that was under way: when it begins (0: not yet), and when it was first seen, in real time.
    private var latest: (begins: Double, seen: Double)?

    private let marks = NSHashTable<CardMarkView>.weakObjects()
    private var grounds: [CardName: Ground] = [:]
    /// Where a cell or a heading stands in the layout, and a row's card.
    private typealias Places = [ObjectIdentifier: (frame: CGRect, card: CardName?)]
    private var now: Places = [:]
    /// One change is looked at more than once: perhaps before the list has set it moving, and again when a
    /// row hears a moment late how many they are now. It's one turn, as long as the list's animation runs,
    /// and everything moves from where it stood when the turn began.
    private var turn = 0
    private var turning = false
    private var before: Places = [:]
    private var start: [CardName: CGRect] = [:]
    /// The cells cut off at their card's edge, held themselves: the list may give one to another row before
    /// the change is over, and its mark may be gone by then.
    private let cuts = NSHashTable<UICollectionViewCell>.weakObjects()
    private var size: NSKeyValueObservation?
    private var back: (any NSObjectProtocol)?
    private var sweeping = false
    /// The page beside a row that's swiped aside, over the row.
    private var margins: [ObjectIdentifier: (cell: () -> UICollectionViewCell?, view: UIView)] = [:]

    static func of(_ list: UICollectionView) -> CardGrounds {
        if let own = list.subviews.lazy.compactMap({ $0 as? CardGrounds }).first { return own }
        let own = CardGrounds(frame: .zero)
        own.isUserInteractionEnabled = false
        own.accessibilityElementsHidden = true
        own.layer.zPosition = -1
        list.insertSubview(own, at: 0)
        // A border's color doesn't follow the look by itself, as a view's ground does.
        own.registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (own: CardGrounds, _) in own.setNeedsLayout() }
        own.size = list.observe(\.contentSize) { [weak own] _, _ in MainActor.assumeIsolated { own?.setNeedsLayout() } }
        // What was moving as you left has long arrived when you're back.
        own.back = NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak own] _ in
            MainActor.assumeIsolated { own?.arrive() }
        }
        return own
    }

    fileprivate func add(_ mark: CardMarkView) {
        marks.add(mark)
        // Its cell may come from a row that was cut. If this one is to be, it's cut before it's drawn.
        if let cell = mark.cell { uncut(cell) }
        setNeedsLayout()
    }

    override func willMove(toSuperview list: UIView?) {
        super.willMove(toSuperview: list)
        if list == nil, let back { NotificationCenter.default.removeObserver(back); self.back = nil }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        UIView.performWithoutAnimation { settle() }
    }

    // MARK: A row swiped aside

    /// The list moves a swiped row as a whole, off its card and over the page. So a piece of the page lies
    /// over it there, at rest while the row moves: the words end at the card's edge, however fast it goes.
    /// It's only on the side the row leaves by; its actions are on the other.
    fileprivate func moved(_ cell: UICollectionViewCell, page: UIColor) {
        guard let list = superview, cell.superview === list else { return }
        let id = ObjectIdentifier(cell), side = Self.side(cell.frame.width, in: list), aside = cell.frame.minX - side
        guard abs(aside) > 0.5 else { return margins[id] == nil ? () : clear(id) }
        let view = margins[id]?.view ?? UIView()
        if margins[id] == nil {
            view.isUserInteractionEnabled = false
            view.accessibilityElementsHidden = true
            view.layer.zPosition = 1
            list.addSubview(view)
            margins[id] = ({ [weak cell] in cell }, view)
        }
        UIView.performWithoutAnimation {
            view.backgroundColor = page
            view.frame = CGRect(x: aside < 0 ? 0 : list.bounds.width - side, y: cell.frame.minY, width: side, height: cell.frame.height)
        }
    }

    /// The page's piece goes once its row is back in its place, or gone.
    private func clear(_ id: ObjectIdentifier) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in
            guard let self, let margin = margins[id] else { return }
            if let list = superview, let cell = margin.cell(), cell.superview === list, !cell.isHidden {
                let side = Self.side(cell.frame.width, in: list)
                if abs(cell.frame.minX - side) > 0.5 { return }
                if abs((cell.layer.presentation() ?? cell.layer).frame.minX - side) > 0.5 { return clear(id) }
            }
            margin.view.removeFromSuperview()
            margins[id] = nil
        }
    }

    // MARK: Where each card belongs

    private func settle() {
        guard let list = superview as? UICollectionView else { return }
        let cells = list.subviews.compactMap { $0 as? UICollectionViewCell }
        // Out of sight nothing moves: what's set moving there could still stand at its start when you're back.
        let away = window?.windowScene?.activationState == .background
        let spring = away ? nil : underWay(cells.map(\.layer))
        if !turning, spring == nil || spring?.beginTime == 0 {
            turning = true
            turn += 1
            before = now
            start = grounds.compactMapValues { $0.left == nil ? $0.view.frame : nil }
            DispatchQueue.main.async { [weak self] in self?.turning = false }
        }
        if spring != nil || Self.newest(cells.map(\.layer)) != nil { look() }
        margins.keys.forEach(clear)
        grounds.values.forEach { end($0.view) }
        // One that no longer comes or goes: the list has it for another row, or has put it away.
        for cell in cuts.allObjects where cell.superview !== list || Self.newest([cell.layer], "opacity") == nil { uncut(cell) }
        let rows = marks.allObjects.filter { $0.cell?.superview === list && $0.window != nil }
        // Where the layout has them: while a change is coming in, the views themselves may still stand where they were.
        var after: Places = [:]
        // Asked of the list once a cell: this runs for every row that scrolls in.
        var paths: [ObjectIdentifier: IndexPath] = [:], visible: [Int: Set<Int>] = [:]
        for cell in cells {
            guard let path = list.indexPath(for: cell), let frame = Self.frame(path, in: list) else { continue }
            after[ObjectIdentifier(cell)] = (frame, nil)
            paths[ObjectIdentifier(cell)] = path
            visible[path.section, default: []].insert(path.item)
        }
        let heading = UICollectionView.elementKindSectionHeader
        for path in list.indexPathsForVisibleSupplementaryElements(ofKind: heading) {
            guard let view = list.supplementaryView(forElementKind: heading, at: path), let frame = list.collectionViewLayout.layoutAttributesForSupplementaryView(ofKind: heading, at: path)?.frame else { continue }
            after[ObjectIdentifier(view)] = (frame, nil)
        }

        var shown: [CardName: (rect: CGRect, lead: UICollectionReusableView?, rows: [CardMarkView])] = [:]
        var held: [CardName: [(row: CardMarkView, path: IndexPath)]] = [:]
        for row in rows {
            guard let cell = row.cell, let path = paths[ObjectIdentifier(cell)] else { continue }
            after[ObjectIdentifier(cell)]?.card = row.place.card
            held[row.place.card, default: []].append((row, path))
        }
        for (name, own) in held {
            let section = own[0].path.section, on = own.filter { $0.path.section == section }
            let items = Self.extent(on.map { ($0.path.item, $0.row.place.index, $0.row.place.count) }, of: list.numberOfItems(inSection: section), visible: visible[section] ?? [])
            guard let top = Self.frame(IndexPath(item: items.lowerBound, section: section), in: list),
                  let bottom = Self.frame(IndexPath(item: items.upperBound, section: section), in: list) else { continue }
            // As wide as its rows, and where they are at rest: one may be swiped aside.
            let rect = CGRect(x: Self.side(top.width, in: list), y: top.minY, width: top.width, height: bottom.maxY - top.minY)
            let lead = items.lowerBound > 0 ? list.cellForItem(at: IndexPath(item: items.lowerBound - 1, section: section)) : list.supplementaryView(forElementKind: heading, at: IndexPath(item: 0, section: section))
            shown[name] = (rect, lead, own.map(\.row))
        }
        now = after

        for (name, card) in shown {
            let known = grounds[name], view = known?.view ?? Self.ground()
            if known == nil { addSubview(view) }
            // One that was on its way out goes on from where it is.
            var from = start[name] ?? (known?.left == nil ? nil : known?.view.frame)
            // Rows from the group's other card, which the open request parts from this one.
            for row in card.rows {
                guard let cell = row.cell, let old = before[ObjectIdentifier(cell)], let card = old.card, card.group == name.group, card != name else { continue }
                from = from?.union(old.frame) ?? old.frame
            }
            from = from ?? Self.arrival(card.rect, rows: card.rows, lead: card.lead, before: before)
            move(view, from: from ?? card.rect, to: card.rect, spring)
            view.isHidden = false
            view.layer.opacity = 1
            view.layer.removeAnimation(forKey: "opacity")
            if from == nil, let spring { fade(view, from: 0, to: 1, spring) }
            view.backgroundColor = card.rows[0].fill
            view.layer.borderWidth = card.rows[0].edge == nil ? 0 : 1
            view.layer.borderColor = card.rows[0].edge?.resolvedColor(with: traitCollection).cgColor
            grounds[name] = Ground(view: view, lead: card.lead)
        }
        for (name, ground) in grounds where held[name] == nil && (ground.left ?? turn) == turn {
            grounds[name]?.left = turn
            let lead = ground.lead.flatMap { after[ObjectIdentifier($0)]?.frame }, joins = held.keys.contains { $0.group == name.group }
            grounds[name]?.fades = lead == nil && !joins
            leave(ground.view, from: start[name] ?? ground.view.frame, lead: lead, joins: joins, spring)
        }
        if let spring { cut(rows, spring) }
        if spring != nil || grounds.values.contains(where: { $0.left != nil }) { sweep(after: 0.5) }
    }

    /// The items a card stands on, by those of its rows the list has on screen: where each is, and which of
    /// how many it was last told to be. While rows come and go that can be old, for the rows that stay hear
    /// it when the list is at rest again. So a row is believed where what's on screen agrees with it. Else
    /// the card is what's on screen of it, and runs on where its next item is out of sight.
    static func extent(_ rows: [(item: Int, index: Int, count: Int)], of items: Int, visible: Set<Int>) -> ClosedRange<Int> {
        let own = Set(rows.map(\.item)), others = visible.subtracting(own)
        var low = own.min() ?? 0, high = own.max() ?? 0
        // At rest every row says the same, so there's one to look at.
        let told = Set(rows.compactMap { row -> ClosedRange<Int>? in
            let first = row.item - row.index, last = first + row.count - 1
            return first >= 0 && last < items && first <= low && last >= high ? first...last : nil
        })
        if let widest = told.filter({ told in !others.contains { told.contains($0) } }).max(by: { $0.count < $1.count }) { return widest }
        while low > 0, !visible.contains(low - 1) { low -= 1 }
        while high < items - 1, !visible.contains(high + 1) { high += 1 }
        return low...high
    }

    /// Where a card that wasn't there comes from: with its rows, or out of its heading. Nil for one
    /// that's new altogether.
    private static func arrival(_ rect: CGRect, rows: [CardMarkView], lead: UICollectionReusableView?, before: Places) -> CGRect? {
        for row in rows {
            if let cell = row.cell, let moved = newest([cell.layer], "position"), moved.isAdditive, let shift = (moved.fromValue as? NSValue)?.cgPointValue {
                return rect.offsetBy(dx: 0, dy: shift.y)
            }
        }
        guard let lead, let old = before[ObjectIdentifier(lead)]?.frame else { return nil }
        return CGRect(x: rect.minX, y: old.maxY, width: rect.width, height: 0)
    }

    /// A card none of whose rows are left: folded up to its heading, or gone with it. One whose rows
    /// joined the group's other card is that one now.
    private func leave(_ view: UIView, from old: CGRect, lead: CGRect?, joins: Bool, _ spring: CAAnimation?) {
        view.isHidden = joins || spring == nil
        guard let spring, !joins else { return }
        if let lead {
            move(view, from: old, to: CGRect(x: old.minX, y: lead.maxY, width: old.width, height: 0), spring)
        }
        // Folded up, it's seen till it arrives, and gone then: `sweep` comes later.
        view.layer.opacity = 0
        fade(view, from: 1, to: lead == nil ? 0 : 1, spring)
    }

    /// From the list's edge to a row as wide as this, at rest: the same on both sides.
    private static func side(_ width: CGFloat, in list: UIView) -> CGFloat { (list.bounds.width - width) / 2 }

    private static func frame(_ path: IndexPath, in list: UICollectionView) -> CGRect? {
        list.collectionViewLayout.layoutAttributesForItem(at: path)?.frame
    }

    // MARK: Getting there

    private static func ground() -> UIView {
        let view = UIView()
        view.layer.cornerRadius = Corner.card
        view.layer.cornerCurve = .continuous
        return view
    }

    /// On top of what's under way, as the list's own: a fold turned round halfway goes on from where it is.
    private func move(_ view: UIView, from: CGRect, to: CGRect, _ spring: CAAnimation?) {
        view.frame = to
        let keys = (position: "position-\(turn)", size: "size-\(turn)")
        guard let spring, from != to else {
            view.layer.removeAnimation(forKey: keys.position)
            view.layer.removeAnimation(forKey: keys.size)
            return
        }
        for key in [keys.position, keys.size] { ends(view, key, spring) }
        view.layer.add(Self.like(spring, "position", from: NSValue(cgPoint: CGPoint(x: from.midX - to.midX, y: from.midY - to.midY)), to: NSValue(cgPoint: .zero)), forKey: keys.position)
        view.layer.add(Self.like(spring, "bounds.size", from: NSValue(cgSize: CGSize(width: from.width - to.width, height: from.height - to.height)), to: NSValue(cgSize: .zero)), forKey: keys.size)
    }

    /// Rows that come or go stand where they'll be, or were. Only what's uncovered of them is seen: down
    /// to the next row that stays on their card, or else to the card's edge.
    private func cut(_ rows: [CardMarkView], _ spring: CAAnimation) {
        for row in rows {
            guard let cell = row.cell, let card = grounds[row.place.card], !card.fades else { continue }
            let ground = card.view
            let id = ObjectIdentifier(cell), was = before[id]?.frame, stands = now[id]?.frame
            guard (was == nil) != (stands == nil), Self.newest([cell.layer], "opacity") != nil, let own = stands ?? was else { continue }
            // The rows that stay, by where they stood and where they go.
            let stay = rows.compactMap { other -> (cell: UICollectionViewCell, was: CGFloat, now: CGFloat)? in
                guard other.place.card == row.place.card, let cell = other.cell, let was = before[ObjectIdentifier(cell)]?.frame.minY, let now = now[ObjectIdentifier(cell)]?.frame.minY else { return nil }
                return (cell, was, now)
            }
            let mask = CALayer()
            mask.backgroundColor = UIColor.black.cgColor
            var frame = ground.frame
            if let next = stay.filter({ (stands == nil ? $0.was : $0.now) > own.minY }).min(by: { $0.now < $1.now }) {
                frame.size.height = max(0, next.now - frame.minY)
                var moves = (next.cell.layer.animationKeys() ?? []).compactMap { next.cell.layer.animation(forKey: $0) as? CABasicAnimation }.filter { $0.keyPath == "position" && $0.isAdditive && $0.beginTime != 0 && $0.beginTime != spring.beginTime }
                    .compactMap { move in (move.fromValue as? NSValue).map { (move as CAAnimation, $0.cgPointValue.y) } }
                moves.append((spring, next.was - next.now))
                for (index, (move, shift)) in moves.enumerated() {
                    mask.add(Self.like(move, "position", from: NSValue(cgPoint: CGPoint(x: 0, y: shift / 2)), to: NSValue(cgPoint: .zero)), forKey: "position-\(index)")
                    mask.add(Self.like(move, "bounds.size", from: NSValue(cgSize: CGSize(width: 0, height: shift)), to: NSValue(cgSize: .zero)), forKey: "size-\(index)")
                }
            } else {
                mask.cornerRadius = Corner.card
                mask.cornerCurve = .continuous
                for key in ground.layer.animationKeys() ?? [] { ground.layer.animation(forKey: key).map { mask.add($0, forKey: key) } }
            }
            mask.frame = frame.offsetBy(dx: -own.minX, dy: -own.minY)
            cell.layer.mask = mask
            cuts.add(cell)
        }
    }

    private func uncut(_ cell: UICollectionViewCell) {
        guard cuts.contains(cell) else { return }
        cell.layer.mask = nil
        cuts.remove(cell)
    }

    /// Once nothing moves any more: the cuts and the cards that left are taken away.
    private func sweep(after delay: Double) {
        guard !sweeping else { return }
        sweeping = true
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self else { return }
            sweeping = false
            grounds.values.forEach { self.end($0.view) }
            guard !grounds.values.contains(where: { $0.view.layer.animationKeys()?.isEmpty == false }) else { return sweep(after: 0.1) }
            cuts.allObjects.forEach(uncut)
            for (name, ground) in grounds where ground.left != nil {
                ends[ObjectIdentifier(ground.view)] = nil
                ground.view.removeFromSuperview()
                grounds[name] = nil
            }
        }
    }

    /// Notes when an animation that's put on now is over, whatever it says itself.
    private func ends(_ view: UIView, _ key: String, _ spring: CAAnimation) {
        let layer = view.layer, now = layer.convertTime(CACurrentMediaTime(), from: nil)
        // `beginTime` is 0 for one just added: it begins now.
        let begins = spring.beginTime == 0 ? now : min(spring.beginTime, now)
        ends[ObjectIdentifier(view), default: [:]][key] = (begins + min(spring.duration, Self.longest) + 0.1, CACurrentMediaTime() + patience)
    }

    /// Takes a card's animations off once they're over: it stands where the layout has it.
    private func end(_ view: UIView) {
        let id = ObjectIdentifier(view), now = view.layer.convertTime(CACurrentMediaTime(), from: nil)
        for key in view.layer.animationKeys() ?? [] {
            // Its layer's clock can stop, slow down or go back, and its end never come: real time has the last word.
            if let own = ends[id]?[key], own.ends > now, own.atLast > CACurrentMediaTime() { continue }
            view.layer.removeAnimation(forKey: key)
            ends[id]?[key] = nil
        }
    }

    /// Every card and row where it belongs, at once.
    private func arrive() {
        for ground in grounds.values { ground.view.layer.removeAllAnimations() }
        ends = [:]
        cuts.allObjects.forEach(uncut)
        setNeedsLayout()
    }

    // MARK: For the developer log

    static var log = ClientLog.shared
    private var looking = false
    private var told: Set<String> = [], unbegun: Set<String> = []

    /// On a phone some of the list's animations never ended (2026-12-25), and none has in the simulator. Two
    /// seconds after a change the log says which still stand, once each: no names, only how they're set.
    private func look() {
        guard !looking, Self.log.isOn else { return }
        looking = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in
            guard let self else { return }
            looking = false
            guard let list = superview else { return }
            let layers = list.subviews.compactMap { view in (view as? UICollectionReusableView).map { ($0 is UICollectionViewCell ? "row" : "heading", $0.layer) } } + grounds.values.map { ("card", $0.view.layer) }
            var standing: Set<String> = [], waiting: Set<String> = []
            for (what, layer) in layers {
                let now = layer.convertTime(CACurrentMediaTime(), from: nil)
                for key in layer.animationKeys() ?? [] {
                    guard let move = layer.animation(forKey: key) else { continue }
                    let id = "\(ObjectIdentifier(layer)) \(key)", began = now - move.beginTime
                    if move.beginTime == 0 { waiting.insert(id) }
                    // One with no start yet is new, unless it had none at the last look either.
                    let late = move.beginTime == 0 ? unbegun.contains(id) : began < -0.5 || began > min(move.duration, Self.longest) + 0.5
                    guard late else { continue }
                    standing.insert(id)
                    guard !told.contains(id), standing.count <= 5 else { continue }
                    Self.log.event("animation", Self.fields(move, key, on: what, layer, began: began))
                }
            }
            told = standing
            unbegun = waiting
        }
    }

    private static func fields(_ move: CAAnimation, _ key: String, on what: String, _ layer: CALayer, began: Double) -> [String: JSONValue] {
        func number(_ value: Double) -> JSONValue { value.isFinite ? .number((value * 1000).rounded() / 1000) : .string("\(value)") }
        // A layer above that's stopped, or whose clock was moved, holds everything under it.
        var above: [String] = [], next: CALayer? = layer
        while let one = next {
            if one.speed != 1 || one.timeOffset != 0 || one.beginTime != 0 { above.append("\(one.delegate.map { String(describing: type(of: $0)).prefix(40) } ?? "layer") speed \(one.speed) offset \(one.timeOffset) begin \(one.beginTime)") }
            next = one.superlayer
        }
        return [
            "on": .string(what), "key": .string(key), "path": .string((move as? CAPropertyAnimation)?.keyPath ?? "\(type(of: move))"),
            "beganSec": move.beginTime == 0 ? .string("not yet") : number(began), "durationSec": number(move.duration), "speed": number(Double(move.speed)),
            "offsetSec": number(move.timeOffset), "repeats": number(Double(move.repeatCount)), "fill": .string(move.fillMode.rawValue), "goes": .bool(move.isRemovedOnCompletion),
            "offY": number(Double((layer.presentation() ?? layer).position.y - layer.position.y)),
            "clocks": .string(above.joined(separator: "; ")), "scene": .number(Double(UIApplication.shared.applicationState.rawValue)),
        ]
    }

    // MARK: The list's own animation

    /// The change these are moving with now. One that's stuck stays in the list long after its change is over, and
    /// each look at the cards took it for one: they set off again from where they had stood before it.
    private func underWay(_ layers: [CALayer]) -> CABasicAnimation? {
        let now = CACurrentMediaTime()
        guard let move = Self.newest(layers, current: true) else { latest = nil; return nil }
        if move.beginTime == 0 {
            latest = (0, now)
        } else if latest?.begins != move.beginTime {
            // One seen before it had a start is the one that has it now.
            latest = (move.beginTime, latest?.begins == 0 ? latest?.seen ?? now : now)
        }
        // As for a card's own: its layer's clock may stand, and real time has the last word.
        return now < (latest?.seen ?? now) + patience ? move : nil
    }

    /// Whether one is over by the measure of a card's own, though the list still has it. One that would begin later
    /// than any of the list's lasts is stuck too: its layer's clock went back.
    private static func isOver(_ move: CAAnimation, on layer: CALayer) -> Bool {
        guard move.beginTime != 0 else { return false }
        let now = layer.convertTime(CACurrentMediaTime(), from: nil)
        return now > move.beginTime + min(move.duration, longest) + 0.1 || move.beginTime > now + longest
    }

    /// The animation the list set these moving with last: one just added has no start yet, one on its way
    /// says when that was, and a copy of it runs in step. `current`: of those that aren't over.
    private static func newest(_ layers: [CALayer], _ keyPath: String? = nil, current: Bool = false) -> CABasicAnimation? {
        var newest: CABasicAnimation?
        for layer in layers {
            for key in layer.animationKeys() ?? [] {
                guard let move = layer.animation(forKey: key) as? CABasicAnimation, let path = move.keyPath, keyPath.map({ $0 == path }) ?? (path == "position" || path == "opacity") else { continue }
                if move.beginTime == 0 { return move }
                if current, isOver(move, on: layer) { continue }
                if move.beginTime > newest?.beginTime ?? 0 { newest = move }
            }
        }
        return newest
    }

    private static func like(_ spring: CAAnimation, _ keyPath: String, from: NSValue, to: NSValue) -> CAAnimation {
        guard let move = spring.copy() as? CABasicAnimation else { return spring }
        move.delegate = nil
        move.keyPath = keyPath
        move.isAdditive = true
        move.fromValue = from
        move.toValue = to
        move.byValue = nil
        // It runs once, and past its end nothing of it is left.
        move.fillMode = .removed
        move.isRemovedOnCompletion = true
        move.repeatCount = 0
        move.autoreverses = false
        move.speed = 1
        move.timeOffset = 0
        return move
    }

    private func fade(_ view: UIView, from: Double, to: Double, _ spring: CAAnimation) {
        ends(view, "opacity", spring)
        let move = Self.like(spring, "opacity", from: from as NSNumber, to: to as NSNumber)
        (move as? CABasicAnimation)?.isAdditive = false
        view.layer.add(move, forKey: "opacity")
    }
}
#endif
