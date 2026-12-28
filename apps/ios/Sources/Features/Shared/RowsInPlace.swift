import SwiftUI
import UIKit

/// A net under a list whose order changes by itself: a while after each change, and as the app comes back, every row in
/// sight stands where the list has its place, or the list is laid out anew, without animation. (On an iPad a row was seen
/// to stay on another's place for minutes, both names on one line and an empty line under them.)
/// Behind the list it's for: `.background { RowsInPlace(order: …) }`.
struct RowsInPlace: UIViewRepresentable {
    let order: [[String]]

    func makeUIView(context: Context) -> Keeper { Keeper(order: order) }
    func updateUIView(_ view: Keeper, context: Context) {
        guard view.order != order else { return }
        view.order = order
        view.lookSoon()
    }

    final class Keeper: UIView {
        var order: [[String]]
        /// Longer than any of the list's own animations.
        static let after: TimeInterval = 0.6
        private var look: Task<Void, Never>?

        init(order: [[String]]) {
            self.order = order
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            NotificationCenter.default.addObserver(self, selector: #selector(lookSoon), name: UIApplication.didBecomeActiveNotification, object: nil)
        }

        required init?(coder: NSCoder) { fatalError() }

        @objc func lookSoon() {
            look?.cancel()
            look = Task { [weak self] in
                // Not under a finger: it looks again once that's gone.
                for _ in 0..<20 {
                    try? await Task.sleep(for: .seconds(Self.after))
                    guard !Task.isCancelled, let self else { return }
                    guard let list else { return }
                    if list.isTracking || list.isDecelerating || list.hasActiveDrag || list.hasActiveDrop { continue }
                    RowsInPlace.putRight(list)
                    return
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

    /// The rows in sight that don't stand in their place, or are drawn beside it with nothing on its way.
    static func astray(in list: UICollectionView) -> [(cell: UICollectionViewCell, place: UICollectionViewLayoutAttributes)] {
        list.visibleCells.compactMap { cell in
            guard let path = list.indexPath(for: cell), let place = list.layoutAttributesForItem(at: path) else { return nil }
            let drawn = cell.layer.presentation()?.position.y ?? cell.center.y
            return abs(cell.center.y - place.center.y) > 1 || abs(drawn - place.center.y) > 1 ? (cell, place) : nil
        }
    }

    /// Whether anything had to be put right.
    @discardableResult static func putRight(_ list: UICollectionView) -> Bool {
        let astray = astray(in: list)
        guard !astray.isEmpty else { return false }
        UIView.performWithoutAnimation {
            for (cell, place) in astray {
                cell.layer.removeAllAnimations()
                cell.center = place.center
            }
            list.collectionViewLayout.invalidateLayout()
            list.layoutIfNeeded()
            // The frame is right again and the list still holds another: every row afresh.
            if list.visibleCells.contains(where: { cell in list.indexPath(for: cell).flatMap(list.layoutAttributesForItem)?.center.y != cell.center.y }) {
                list.reloadData()
                list.layoutIfNeeded()
            }
        }
        return true
    }
}
