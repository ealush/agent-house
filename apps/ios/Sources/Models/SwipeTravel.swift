import Foundation

/// What a swipe on a message still is, by how far the finger has gone since it began.
enum SwipeTravel {
    /// A finger wavers as it sets off, or goes back to where it began: up to here that says nothing.
    static let wavers: CGFloat = 24

    /// More up or down than sideways: a scroll that began sideways. The swipe lets go, for good.
    static func isScroll(sideways: CGFloat, upDown: CGFloat) -> Bool { abs(upDown) > max(sideways, wavers) }
}
