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
    @MainActor static func moves(_ transition: AnyTransition) -> AnyTransition { ReducedMotion.isOn ? .opacity.animation(.easeOut(duration: 0.15)) : transition }
}

/// The device's setting, or a test's.
@MainActor
enum ReducedMotion {
    static var test: Bool?
    static var isOn: Bool { test ?? UIAccessibility.isReduceMotionEnabled }
}
