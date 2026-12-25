import SwiftUI

/// Movement, unless the device asks for less of it (Settings → Accessibility → Reduce Motion): then
/// what would spring or scroll is there at once, and what would slide or grow fades. Every spring,
/// slide and animated scroll says `.moves(…)`, or asks for itself (`check-workspace.py`).
extension Animation {
    @MainActor static func moves(_ animation: Animation) -> Animation? { ReducedMotion.isOn ? nil : animation }
}

extension AnyTransition {
    @MainActor static func moves(_ transition: AnyTransition) -> AnyTransition { ReducedMotion.isOn ? .opacity : transition }
}

/// The device's setting, or a test's.
@MainActor
enum ReducedMotion {
    static var test: Bool?
    static var isOn: Bool { test ?? UIAccessibility.isReduceMotionEnabled }
}
