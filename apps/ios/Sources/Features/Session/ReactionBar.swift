import UIKit

/// The reactions to a block of a reply (VIEW-5), over it: a swipe left on the block lets go here
/// (`TranscriptCell`). A glass pill of `Reaction.all`, the block lit under it; one tapped is sent
/// at once (the block quoted, the reaction under it), a touch anywhere else puts them away, as
/// does scrolling the transcript (`TranscriptController`).
///
/// Laid over the whole window, so a touch anywhere is its: the touch that puts the pill away does
/// only that, as a menu's does.
@MainActor
final class ReactionOverlay: UIView {
    private static let size = CGSize(width: 44, height: 44)
    private static let inset: CGFloat = 5

    private let bar = UIView()
    /// Where the pill stands open, and what of it is there as it opens and closes: its end at the block's start.
    private let open: CGRect
    private var folded: CGRect { CGRect(x: open.minX, y: open.minY, width: open.height, height: open.height) }
    private let glass = UIVisualEffectView(effect: UIGlassEffect())
    private let wash = UIView()
    private var buttons: [UIButton] = []
    private let pick: (Reaction) -> Void
    private let gone: () -> Void
    private(set) var isDismissed = false

    /// `block`: where the block is, in the window; `room`: what of the transcript shows, in the window.
    init(in window: UIWindow, block: CGRect, room: CGRect, theme: Theme, pick: @escaping (Reaction) -> Void, gone: @escaping () -> Void) {
        self.pick = pick
        self.gone = gone
        let width = Self.size.width * CGFloat(Reaction.all.count) + Self.inset * 2
        let height = Self.size.height + Self.inset * 2
        // Over the block, at its start; under it when there's no room above.
        let x = min(max(block.minX - 4, room.minX + 8), room.maxX - width - 8)
        let above = block.minY - height - 8
        let y = above >= room.minY + 4 ? above : min(block.maxY + 8, room.maxY - height - 4)
        open = CGRect(x: x, y: y, width: width, height: height)
        super.init(frame: window.bounds)
        autoresizingMask = [.flexibleWidth, .flexibleHeight]
        accessibilityViewIsModal = true

        // The block lit, as the web's `.reacting`: a wash a little past its words.
        wash.frame = block.insetBy(dx: -6, dy: -3)
        wash.backgroundColor = theme.uiAccent.withAlphaComponent(0.14)
        wash.layer.cornerRadius = 8
        wash.layer.cornerCurve = .continuous
        wash.isUserInteractionEnabled = false
        wash.alpha = 0
        addSubview(wash)

        bar.frame = open
        let ground = GlassGroundView(frame: bar.bounds)
        ground.paint(theme)
        glass.frame = bar.bounds
        glass.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        glass.contentView.cornerConfiguration = .capsule()
        glass.cornerConfiguration = .capsule()
        ground.lie(on: glass)
        bar.addSubview(glass)
        bar.accessibilityLabel = "React"
        bar.accessibilityIdentifier = "reactions"
        addSubview(bar)

        for (i, reaction) in Reaction.all.enumerated() {
            var config = UIButton.Configuration.plain()
            config.attributedTitle = AttributedString(reaction.emoji, attributes: AttributeContainer([.font: UIFont.systemFont(ofSize: 28)]))
            config.contentInsets = .zero
            let button = UIButton(configuration: config, primaryAction: UIAction { [weak self] _ in self?.picked(reaction, at: i) })
            button.frame = CGRect(x: Self.inset + Self.size.width * CGFloat(i), y: Self.inset, width: Self.size.width, height: Self.size.height)
            button.accessibilityLabel = reaction.words
            button.accessibilityIdentifier = "reaction-\(reaction.label)"
            button.largeContentTitle = reaction.words
            button.showsLargeContentViewer = true
            button.addInteraction(UILargeContentViewerInteraction())
            // Pressed, it grows under the finger, as a reaction in Messages does.
            button.configurationUpdateHandler = { button in
                let pressed = button.isHighlighted
                UIView.animate(springDuration: 0.25, bounce: 0.4) {
                    button.transform = pressed && !ReducedMotion.isOn ? CGAffineTransform(scaleX: 1.3, y: 1.3) : .identity
                }
            }
            glass.contentView.addSubview(button)
            buttons.append(button)
        }
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    /// In, out of the block's start: the pill's far edge runs out from there and uncovers the emoji, which stand
    /// where they'll be pressed from the first frame (`Opening`).
    func show() {
        bar.alpha = 0
        if !ReducedMotion.isOn { stands(folded) }
        Opening.animate(opens: true) {
            self.bar.alpha = 1
            self.wash.alpha = 1
            self.stands(self.open)
        } completion: { [weak self] _ in
            // Open, an emoji pressed grows past the pill's edge.
            guard let self, !isDismissed else { return }
            glass.contentView.clipsToBounds = false
        }
        UIAccessibility.post(notification: .screenChanged, argument: buttons.first)
    }

    /// The emoji are cut off at the pill's edge while it moves.
    private func stands(_ frame: CGRect) {
        if frame != bar.frame { glass.contentView.clipsToBounds = true }
        bar.frame = frame
        // The glass and its ground go with it in the same animation.
        bar.layoutIfNeeded()
    }

    func dismiss(animated: Bool = true) {
        guard !isDismissed else { return }
        isDismissed = true
        gone()
        guard animated else { return removeFromSuperview() }
        Opening.animate(opens: false) {
            self.bar.alpha = 0
            self.wash.alpha = 0
            if !ReducedMotion.isOn { self.stands(self.folded) }
        } completion: { _ in
            self.removeFromSuperview()
        }
    }

    private func picked(_ reaction: Reaction, at index: Int) {
        guard !isDismissed else { return }
        Haptics.tap()
        pick(reaction)
        dismiss()
    }

    // MARK: Touches

    /// A touch off the pill is the overlay's: it puts the pill away, and goes no further.
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard !isDismissed else { return nil }
        if bar.frame.contains(point) { return super.hitTest(point, with: event) }
        return self
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        dismiss()
    }

    override func accessibilityPerformEscape() -> Bool {
        dismiss()
        return true
    }
}
