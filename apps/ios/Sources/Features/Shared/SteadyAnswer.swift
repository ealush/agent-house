import SwiftUI

extension View {
    /// Takes a finger or a click only where it has stood for a moment (`AnswerStanding`): a request that comes
    /// in over the card, a banner, a queue that empties under it put another answer where the finger was
    /// going. Goes on the button, not on its label. Keys and VoiceOver press as ever.
    func takesSteadyTaps() -> some View { overlay { SteadyGround().accessibilityHidden(true) } }
}

/// Over an answer: it takes the touch itself while the answer is on the move, so nothing is pressed, and
/// lets it through else.
private struct SteadyGround: UIViewRepresentable {
    func makeUIView(context: Context) -> SteadyGroundView { SteadyGroundView() }
    func updateUIView(_ view: SteadyGroundView, context: Context) {}
}

private final class SteadyGroundView: UIView {
    /// Often enough: the finger's own moment is looked at too.
    private static let looks = CAFrameRateRange(minimum: 8, maximum: 15, preferred: 10)

    /// `-AHAnswerMoment 5`: a UI test's tap takes longer to land than the moment lasts.
    private static let moment: TimeInterval = {
        #if DEBUG
        let asked = UserDefaults.standard.double(forKey: "AHAnswerMoment")
        if asked > 0 { return asked }
        #endif
        return AnswerStanding.usual
    }()

    private var standing = AnswerStanding(moment: SteadyGroundView.moment)
    private var link: CADisplayLink?
    /// How far the finger has scrolled what the answer is in, and where each scroll view was at the last look.
    private var scrolled = CGPoint.zero
    private var offsets: [ObjectIdentifier: (at: CGPoint, byFinger: Bool)] = [:]

    override init(frame: CGRect) {
        super.init(frame: frame)
        isAccessibilityElement = false
        accessibilityElementsHidden = true
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:)") }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        link?.invalidate()
        link = nil
        standing = AnswerStanding(moment: Self.moment)
        offsets = [:]
        guard window != nil else { return }
        let link = CADisplayLink(target: Look(self), selector: #selector(Look.fire))
        link.preferredFrameRateRange = Self.looks
        link.add(to: .main, forMode: .common)
        self.link = link
        look()
    }

    /// Where it's seen now, which on its way to a new place isn't where it's laid out.
    private func look() {
        guard let window else { return }
        followScrolls()
        let layer = layer.presentation() ?? layer
        standing.saw(layer.convert(layer.bounds, to: window.layer.presentation() ?? window.layer), scrolled: scrolled, at: CACurrentMediaTime())
    }

    private func followScrolls() {
        var above = superview
        while let view = above {
            if let scroll = view as? UIScrollView {
                let id = ObjectIdentifier(scroll)
                let at = (scroll.layer.presentation() ?? scroll.layer).bounds.origin
                let byFinger = scroll.isDragging || scroll.isDecelerating
                if let last = offsets[id], byFinger || last.byFinger {
                    scrolled.x += at.x - last.at.x
                    scrolled.y += at.y - last.at.y
                }
                offsets[id] = (at, byFinger)
            }
            above = view.superview
        }
    }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard let window, bounds.contains(point) else { return nil }
        // The pointer passing over it isn't a press, nor is a wheel.
        if let event, event.type != .touches { return nil }
        look()
        return standing.takes(convert(point, to: window)) ? nil : self
    }

    /// The link holds its target: not the view, which would never go.
    @MainActor private final class Look {
        private weak var view: SteadyGroundView?
        init(_ view: SteadyGroundView) { self.view = view }
        @objc func fire() { view?.look() }
    }
}
