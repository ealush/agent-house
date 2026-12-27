#if !SWIFT_PACKAGE && canImport(UIKit)
import Testing
import UIKit
@testable import AgentHubNative

/// The first line of a request's command, against what cuts it: its page's scroll, and what the page keeps for its bars.
@MainActor
@Test func aRequestIsInSightOnlyWithItsFirstLine() {
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 400, height: 600))
    let page = UIScrollView(frame: window.bounds), command = RequestBeginningView(frame: CGRect(x: 20, y: 700, width: 300, height: 400))
    page.contentInsetAdjustmentBehavior = .never
    page.contentInset = UIEdgeInsets(top: 100, left: 0, bottom: 80, right: 0)
    page.contentSize = CGSize(width: 400, height: 2000)
    page.addSubview(command)
    window.addSubview(page)
    #expect(!command.isInSight, "under the edge")
    page.contentOffset.y = 400
    #expect(command.isInSight, "its foot is cut, its first line isn't")
    page.contentOffset.y = 640
    #expect(!command.isInSight, "under the bar")
    page.contentOffset.y = 900
    #expect(!command.isInSight, "scrolled past")
    page.contentOffset.y = 400
    page.alpha = 0
    #expect(!command.isInSight)
    page.alpha = 1
    command.removeFromSuperview()
    #expect(!command.isInSight)
}
#endif
