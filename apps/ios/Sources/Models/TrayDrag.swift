import Foundation

/// Where the settings tray over the message box is while a finger moves it: with the finger, from where it rests.
enum TrayDrag {
    /// How far down it waits, folded, behind the box: its own height and what clears the box's edge.
    static func folded(height: CGFloat) -> CGFloat { height + 40 }

    /// `dy`: how far the finger went, down as positive. Past open it gives way less and less; folded, it goes no further.
    static func offset(_ dy: CGFloat, open: Bool, folded: CGFloat) -> CGFloat {
        let to = (open ? 0 : folded) + dy
        return to < 0 ? to / (1 - to / 72) : min(folded, to)
    }
}
