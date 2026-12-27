import SwiftUI

extension View {
    /// Takes no tap for the first moment it stands, nor when `request` becomes another one. An answer
    /// acts at once, and the next request takes the place of the one just answered: the second tap of
    /// two would answer what nobody has read. (A key has its own rule, `AnswerGate`.)
    func settles(as request: String) -> some View {
        // Over it, not a hit test turned off: the tap would go on to what's behind the card.
        overlay { SettlingGround(request: request).accessibilityHidden(true) }
    }
}

private struct SettlingGround: UIViewRepresentable {
    let request: String

    func makeUIView(context: Context) -> SettlingGroundView { SettlingGroundView() }
    func updateUIView(_ view: SettlingGroundView, context: Context) { view.asks(request) }
}

/// Over a card: it takes a finger itself that came down before the card had stood for a moment (`CardStanding`),
/// and lets any other through.
final class SettlingGroundView: UIView {
    /// Longer than the two taps of a double tap are apart; a mouse's two clicks may take longer.
    #if targetEnvironment(macCatalyst)
    static let moment: TimeInterval = 0.6
    #else
    static let moment: TimeInterval = 0.4
    #endif

    private var standing = CardStanding(moment: SettlingGroundView.moment)

    override init(frame: CGRect) {
        super.init(frame: frame)
        isAccessibilityElement = false
        accessibilityElementsHidden = true
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:)") }

    /// Another request is held from its first frame, and its moment starts when that has gone to the screen.
    func asks(_ request: String) {
        guard standing.asks(request) else { return }
        // After Core Animation's own turn (2,000,000), once.
        let drawn = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeWaiting.rawValue, false, 2_000_001) { [weak self] _, _ in
            MainActor.assumeIsolated { self?.standing.drawn(at: CACurrentMediaTime()) }
        }
        if let drawn { CFRunLoopAddObserver(CFRunLoopGetMain(), drawn, .commonModes) }
    }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard bounds.contains(point), event?.isPress != false else { return nil }
        return standing.takes(at: event?.came ?? CACurrentMediaTime()) ? nil : self
    }
}
