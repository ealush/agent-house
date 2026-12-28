import SwiftUI

/// Movement, unless the device asks for less of it (Settings → Accessibility → Reduce Motion): then
/// what would spring or scroll is there at once, and what would slide or grow fades. Every spring,
/// slide and animated scroll says `.moves(…)`, or asks for itself (`check-workspace.py`).
extension Animation {
    /// Only a color or an opacity changes with it: nothing moves, so it stays.
    static func fades(_ animation: Animation) -> Animation { animation }

    @MainActor static func moves(_ animation: Animation) -> Animation? { ReducedMotion.isOn ? nil : animation }
}

extension AnyTransition {
    /// The fade brings its own animation: what it comes with has none then. A plain `.opacity` beside
    /// `.moves(…)` goes through here for it too.
    @MainActor static func moves(_ transition: AnyTransition) -> AnyTransition { ReducedMotion.isOn ? .opacity.animation(.easeOut(duration: Opening.fade)) : transition }

    /// As `.moves`, for what others close up behind, or a box that changes height with it: what goes is gone at
    /// once. Fading, it stood under them.
    @MainActor static func comes(_ transition: AnyTransition) -> AnyTransition {
        ReducedMotion.isOn ? .asymmetric(insertion: .moves(transition), removal: .identity) : transition
    }
}

/// What opens grows out of what you pressed, in a spring that goes a touch past its place (2 %) and is there in
/// about a third of a second; closing, it goes straight back and never past. Pressed again midway, it turns round from
/// where it is, with its speed: SwiftUI's and UIKit's springs both do. The web's numbers (DS-5).
enum Opening {
    static func spring(opens: Bool) -> (response: Double, damping: Double) { opens ? (0.3, 0.78) : (0.25, 1) }
    /// All that Reduce Motion leaves of it: a fade in place.
    static let fade = 0.12

    static func animation(opens: Bool) -> Animation {
        let spring = spring(opens: opens)
        return .spring(response: spring.response, dampingFraction: spring.damping)
    }

    /// The same for UIKit's views.
    @MainActor
    static func animate(opens: Bool, _ changes: @escaping () -> Void, completion: ((Bool) -> Void)? = nil) {
        guard !ReducedMotion.isOn else { return UIView.animate(withDuration: fade, animations: changes, completion: completion) }
        let spring = spring(opens: opens)
        UIView.animate(springDuration: spring.response, bounce: CGFloat(1 - spring.damping), options: .beginFromCurrentState, animations: changes, completion: completion)
    }
}

/// The device's setting, or a test's.
@MainActor
enum ReducedMotion {
    static var test: Bool?
    static var isOn: Bool { test ?? UIAccessibility.isReduceMotionEnabled }
}
