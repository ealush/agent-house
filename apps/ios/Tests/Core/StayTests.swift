import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

@MainActor
@Test func aNoticeDoesntLeaveUnderTheFinger() async {
    let stay = Stay()
    var left = 0
    stay.leave = { left += 1 }
    await stay.run(for: .milliseconds(1))
    #expect(left == 1, "nobody holds it")

    stay.isHeld = true
    await stay.run(for: .milliseconds(1))
    #expect(left == 1, "it left under the finger")
    stay.isHeld = false
    #expect(left == 2, "let go, its time over, it goes")

    // Held and let go in time, it stays its time out.
    let running = Task { await stay.run(for: .seconds(1)) }
    await Task.yield()
    stay.isHeld = true
    stay.isHeld = false
    #expect(left == 2)
    await running.value
    #expect(left == 3)
}
