#if canImport(UIKit) && !targetEnvironment(macCatalyst)
import SwiftUI
import UIKit

/// The ground of a small card that points at something (`UIPopoverPresentationController.popoverBackgroundViewClass`): the
/// card and its arrow in one shape, with one line round both and a shadow under it. The system's own is a tone alone,
/// and on a page of nearly the same tone it's hard to see where it ends.
final class FloatBackground: UIPopoverBackgroundView {
    /// UIKit makes the view itself: the theme of the card about to open.
    static var theme: Theme?

    private static let arrow = CGSize(width: 24, height: 11)
    private let theme: Theme
    private let shape = CAShapeLayer()
    private var offset: CGFloat = 0
    private var direction: UIPopoverArrowDirection = .up

    override init(frame: CGRect) {
        theme = Self.theme ?? Theme(palette: .dark, followsSystem: true)
        super.init(frame: frame)
        overrideUserInterfaceStyle = theme.interfaceStyle
        layer.addSublayer(shape)
        shape.lineWidth = 1
        // The system lays a wide one round a popover with a ground of its own: this one is close, and half as strong.
        layer.shadowOpacity = 0.5
        layer.shadowRadius = 14
        layer.shadowOffset = CGSize(width: 0, height: 6)
        paint()
        registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitAccessibilityContrast.self]) { (view: FloatBackground, _) in view.paint() }
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError("not in a storyboard") }

    override class func contentViewInsets() -> UIEdgeInsets { .zero }
    override class func arrowHeight() -> CGFloat { arrow.height }
    override class func arrowBase() -> CGFloat { arrow.width }
    override var arrowOffset: CGFloat { get { offset } set { offset = newValue; setNeedsLayout() } }
    override var arrowDirection: UIPopoverArrowDirection { get { direction } set { direction = newValue; setNeedsLayout() } }

    /// Layers keep the color they were given: again with the system's light or dark, and Increase Contrast.
    private func paint() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        shape.fillColor = theme.float(\.ground).resolvedColor(with: traitCollection).cgColor
        shape.strokeColor = theme.floatLine.resolvedColor(with: traitCollection).cgColor
        layer.shadowColor = UIColor(theme.shadow).resolvedColor(with: traitCollection).cgColor
        CATransaction.commit()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let outer = Self.outline(bounds, arrow: direction, offset: offset, inset: 0), line = Self.outline(bounds, arrow: direction, offset: offset, inset: 0.5)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        shape.frame = bounds
        shape.path = line
        layer.shadowPath = outer
        CATransaction.commit()
    }

    /// The card and its arrow, up or down; without one, the card alone.
    static func outline(_ bounds: CGRect, arrow direction: UIPopoverArrowDirection, offset: CGFloat, inset: CGFloat) -> CGPath {
        let up = direction == .up, down = direction == .down
        let card = CGRect(x: bounds.minX, y: bounds.minY + (up ? arrow.height : 0), width: bounds.width, height: bounds.height - (up || down ? arrow.height : 0)).insetBy(dx: inset, dy: inset)
        guard card.width > 0, card.height > 0 else { return CGMutablePath() }
        let radius = min(Corner.card - inset, card.width / 2, card.height / 2)
        let path = CGMutablePath(), half = arrow.width / 2
        let tip = min(max(bounds.midX + offset, card.minX + radius + half), max(card.minX + radius + half, card.maxX - radius - half))
        path.move(to: CGPoint(x: card.minX + radius, y: card.minY))
        if up {
            path.addLine(to: CGPoint(x: tip - half, y: card.minY))
            path.addArc(tangent1End: CGPoint(x: tip, y: bounds.minY + inset), tangent2End: CGPoint(x: tip + half, y: card.minY), radius: 3)
            path.addLine(to: CGPoint(x: tip + half, y: card.minY))
        }
        path.addArc(tangent1End: CGPoint(x: card.maxX, y: card.minY), tangent2End: CGPoint(x: card.maxX, y: card.maxY), radius: radius)
        path.addArc(tangent1End: CGPoint(x: card.maxX, y: card.maxY), tangent2End: CGPoint(x: card.minX, y: card.maxY), radius: radius)
        if down {
            path.addLine(to: CGPoint(x: tip + half, y: card.maxY))
            path.addArc(tangent1End: CGPoint(x: tip, y: bounds.maxY - inset), tangent2End: CGPoint(x: tip - half, y: card.maxY), radius: 3)
            path.addLine(to: CGPoint(x: tip - half, y: card.maxY))
        }
        path.addArc(tangent1End: CGPoint(x: card.minX, y: card.maxY), tangent2End: CGPoint(x: card.minX, y: card.minY), radius: radius)
        path.addArc(tangent1End: CGPoint(x: card.minX, y: card.minY), tangent2End: CGPoint(x: card.maxX, y: card.minY), radius: radius)
        path.closeSubpath()
        return path
    }
}
#endif
