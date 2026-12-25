import Foundation

/// Where the transcript can sit, from its scroll view's size, the bars over it and its content.
struct TranscriptPlacement: Equatable {
    /// The scroll view's height.
    var height: CGFloat
    /// What lies over its top (the bar) and its bottom (the composer and the keyboard).
    var top: CGFloat
    var bottom: CGFloat
    /// The conversation's height.
    var content: CGFloat

    /// What's left between the bars.
    var room: CGFloat { height - top - bottom }
    /// Above a conversation shorter than its room, so it sits down by the composer.
    var pad: CGFloat { max(0, room - content) }
    var minOffset: CGFloat { -(top + pad) }
    var maxOffset: CGFloat { max(minOffset, content + bottom - height) }

    /// The offset with the end in view, as far down as it goes.
    var end: CGFloat { maxOffset }

    /// The offset with a row whose top is at `rowTop` (in the content) `fromTop` below the bar.
    ///
    /// `moving`: where the view is now, while a finger or a fling has it. It may be past an edge then (pulled down
    /// at the top, or springing back), and stays as far past it: put back at the edge, the words jumped under the finger.
    func offset(rowTop: CGFloat, fromTop: CGFloat, moving: CGFloat? = nil) -> CGFloat {
        within(rowTop - fromTop - top, moving: moving)
    }

    func within(_ offset: CGFloat, moving: CGFloat? = nil) -> CGFloat {
        min(max(offset, min(minOffset, moving ?? minOffset)), max(maxOffset, moving ?? maxOffset))
    }

    /// How far the end lies below what's in view at `offset`; at or under zero, it's in view.
    func below(_ offset: CGFloat) -> CGFloat { maxOffset - offset }
}
