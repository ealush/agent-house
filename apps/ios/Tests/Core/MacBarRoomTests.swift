import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

/// The title has what the buttons leave: in a wide window all of it, in a small one no more than that.
@Test func theMacsTitleHasTheRoomTheButtonsLeave() {
    // A session's bar: Messages or Terminal, Review, the side panel, its menu, New Session.
    let session: [MacBarRoom.Item] = [.choice, .space, .button, .button, .button, .space, .button]
    let buttons = session.reduce(0) { $0 + $1.width }
    for (page, sidebar) in [(1090, true), (560, true), (820, false), (1350, false)] as [(CGFloat, Bool)] {
        let title = MacBarRoom.title(page: page, sidebar: sidebar, beside: session)
        #expect(title + buttons + (sidebar ? 0 : MacBarRoom.windowButtons) < page, "\(page): the buttons have their room")
        #expect(title + buttons + (sidebar ? 0 : MacBarRoom.windowButtons) > page - 60, "\(page): and nothing is left empty beside a long title")
    }
    #expect(MacBarRoom.title(page: 300, sidebar: true, beside: session) == 140, "it still says something")
}
