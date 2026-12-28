#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

// What opens in a session grows out of what was pressed.

/// The pill over a block, as it's drawn from frame to frame.
@MainActor
private final class Pill {
    let window: UIWindow
    let overlay: ReactionOverlay
    var bar: UIView { overlay.subviews.first { $0.accessibilityIdentifier == "reactions" }! }

    init() throws {
        window = UIWindow(windowScene: try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first))
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 700)
        window.isHidden = false
        overlay = ReactionOverlay(in: window, block: CGRect(x: 20, y: 300, width: 300, height: 60), room: CGRect(x: 0, y: 60, width: 390, height: 560), theme: .system, pick: { _ in }, gone: {})
        window.addSubview(overlay)
        window.layoutIfNeeded()
    }

    /// Its frames for so long.
    func frames(_ seconds: Double) async throws -> [CGRect] {
        var seen: [CGRect] = []
        let end = CACurrentMediaTime() + seconds
        while CACurrentMediaTime() < end {
            if overlay.superview != nil, let shown = bar.layer.presentation() { seen.append(shown.frame) }
            try await Task.sleep(for: .milliseconds(8))
        }
        return seen
    }
}

@MainActor
@Suite(.serialized)
struct OpeningTests {
    @Test func thePillGrowsFromTheBlocksStartAndEndsWhereItStands() async throws {
        ReducedMotion.test = false
        defer { ReducedMotion.test = nil }
        let pill = try Pill()
        defer { pill.window.isHidden = true }
        let open = pill.bar.frame
        pill.overlay.show()
        let seen = try await pill.frames(0.8)
        let first = try #require(seen.first), last = try #require(seen.last)
        #expect(first.width < open.width * 0.6, "it began at \(first.width) of \(open.width)")
        #expect(seen.allSatisfy { abs($0.minX - open.minX) < 1 && abs($0.height - open.height) < 1 }, "its near edge stands still")
        #expect(abs(last.width - open.width) < 0.5)
        // Past its place by about 2 % of the way, never by more than 4.
        #expect(seen.allSatisfy { $0.width <= open.width + (open.width - open.height) * 0.04 }, "as wide as \(seen.map(\.width).max() ?? 0)")
    }

    @Test func putAwayMidwayItTurnsRoundFromWhereItIs() async throws {
        ReducedMotion.test = false
        defer { ReducedMotion.test = nil }
        let pill = try Pill()
        defer { pill.window.isHidden = true }
        let open = pill.bar.frame
        pill.overlay.show()
        let opening = try await pill.frames(0.09)
        let at = try #require(opening.last)
        try #require(at.width < open.width, "it was open already: nothing to turn round")
        pill.overlay.dismiss()
        let closing = try await pill.frames(0.6)
        let next = try #require(closing.first)
        #expect(abs(next.width - at.width) < open.width * 0.35, "it jumped from \(at.width) to \(next.width)")
        #expect(closing.allSatisfy { $0.width >= open.height - 1 }, "closing it goes no further than where it came from")
        #expect(pill.overlay.superview == nil, "it's still there")
    }

    @Test func withReduceMotionItOnlyFades() async throws {
        ReducedMotion.test = true
        defer { ReducedMotion.test = nil }
        let pill = try Pill()
        defer { pill.window.isHidden = true }
        let open = pill.bar.frame
        pill.overlay.show()
        #expect(try await pill.frames(0.3).allSatisfy { $0 == open })
        #expect(pill.bar.alpha == 1)
        pill.overlay.dismiss()
        #expect(try await pill.frames(0.1).allSatisfy { $0 == open })
    }

    @Test func opensPastItsPlaceAndClosesStraight() {
        let opens = Opening.spring(opens: true), closes = Opening.spring(opens: false)
        #expect(opens.response == 0.3 && opens.damping == 0.78 && closes.response == 0.25 && closes.damping == 1)
        let past = exp(-Double.pi * opens.damping / (1 - opens.damping * opens.damping).squareRoot())
        #expect(abs(past - 0.02) < 0.002, "\(past) past its place")
        #expect(ComposerFloat.motion(opening: true, reduceMotion: true) == nil)
    }
}
#endif
