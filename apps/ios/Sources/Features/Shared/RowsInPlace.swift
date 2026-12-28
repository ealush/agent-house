import SwiftUI
import UIKit

/// A net under a list whose rows move by themselves: a while after what moves them, and as the app comes back, a row in
/// sight that stays anywhere but where the list has its place is put there, without animation. (On an iPad a row was
/// seen to stay on another's place for minutes, both names on one line and an empty line under them.)
/// Behind the list it's for: `.background { RowsInPlace(after: …) }`.
struct RowsInPlace: UIViewRepresentable {
    /// What moves the rows: their order, what's folded, what stands over them. (The list's size it sees itself.)
    let after: [[String]]

    func makeUIView(context: Context) -> Keeper { Keeper(after: after) }
    func updateUIView(_ view: Keeper, context: Context) {
        guard view.after != after else { return }
        view.after = after
        view.lookSoon()
    }

    final class Keeper: UIView {
        var after: [[String]]
        /// Longer than any of the list's own animations; and between two looks.
        static let rest: TimeInterval = 0.6, between: TimeInterval = 0.3
        private var look: Task<Void, Never>?
        private var size: CGSize?

        init(after: [[String]]) {
            self.after = after
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            NotificationCenter.default.addObserver(self, selector: #selector(lookSoon), name: UIApplication.didBecomeActiveNotification, object: nil)
        }

        required init?(coder: NSCoder) { fatalError() }

        /// Turned, or beside another width.
        override func layoutSubviews() {
            super.layoutSubviews()
            if let size, size != bounds.size { lookSoon() }
            size = bounds.size
        }

        @objc func lookSoon() {
            look?.cancel()
            look = Task { [weak self] in
                var before: [Astray] = [], wait = Self.rest
                for _ in 0..<40 {
                    try? await Task.sleep(for: .seconds(wait))
                    guard !Task.isCancelled, let self, let list else { return }
                    // Not under a finger: it looks again once that's gone.
                    if list.isTracking || list.isDecelerating || list.hasActiveDrag || list.hasActiveDrop { (before, wait) = ([], Self.rest); continue }
                    let now = RowsInPlace.astray(in: list)
                    if now.isEmpty { return }
                    // On its way it's elsewhere at each look; one that stays is at the same wrong place.
                    let stays = now.filter { row in before.contains { $0.cell === row.cell && abs($0.drawn - row.drawn) <= 1 && abs($0.place.center.y - row.place.center.y) <= 1 } }
                    if !stays.isEmpty { return RowsInPlace.putRight(stays, in: list) }
                    (before, wait) = (now, Self.between)
                }
            }
        }

        /// The list this lies behind: the nearest one that covers it.
        private var list: UICollectionView? {
            var up = superview
            while let view = up {
                if let found = Self.list(in: view), found.convert(found.bounds, to: nil).intersects(convert(bounds, to: nil)) { return found }
                up = view.superview
            }
            return nil
        }

        private static func list(in view: UIView) -> UICollectionView? {
            (view as? UICollectionView) ?? view.subviews.lazy.compactMap(list).first
        }
    }

    /// A row that isn't where the list has its place: where it's drawn now, and where it belongs.
    struct Astray { let cell: UICollectionViewCell, drawn: CGFloat, place: UICollectionViewLayoutAttributes }

    /// Those in sight, one on its way among them; not one that's swiped open.
    static func astray(in list: UICollectionView) -> [Astray] {
        list.visibleCells.compactMap { cell in
            guard !cell.configurationState.isSwiped, let path = list.indexPath(for: cell), let place = list.layoutAttributesForItem(at: path) else { return nil }
            let drawn = cell.layer.presentation()?.position.y ?? cell.center.y
            return abs(cell.center.y - place.center.y) > 1 || abs(drawn - place.center.y) > 1 ? Astray(cell: cell, drawn: drawn, place: place) : nil
        }
    }

    static func putRight(_ rows: [Astray], in list: UICollectionView) {
        UIView.performWithoutAnimation {
            for row in rows {
                row.cell.layer.removeAllAnimations()
                row.cell.center = row.place.center
            }
            list.collectionViewLayout.invalidateLayout()
            list.layoutIfNeeded()
        }
    }
}
