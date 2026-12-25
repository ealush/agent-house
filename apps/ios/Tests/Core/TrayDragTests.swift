import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

/// Grabbed, the tray is where it was: a drag began from 100 whatever the tray's height, so a tray of 36, which
/// rests at 76, dropped 24 under the finger.
@Test(arguments: [36, 60, 130] as [CGFloat])
func theTrayStaysPutWhenItsGrabbed(height: CGFloat) {
    let folded = TrayDrag.folded(height: height)
    #expect(TrayDrag.offset(0, open: false, folded: folded) == folded)
    #expect(TrayDrag.offset(0, open: true, folded: folded) == 0)
    // With the finger, point for point.
    #expect(TrayDrag.offset(-30, open: false, folded: folded) == folded - 30)
    #expect(TrayDrag.offset(30, open: true, folded: folded) == 30)
    // Down past folded it goes no further; up past open it gives way less and less.
    #expect(TrayDrag.offset(50, open: false, folded: folded) == folded)
    #expect(TrayDrag.offset(-72, open: true, folded: folded) == -36)
}
