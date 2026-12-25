import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

@MainActor
@Test func aSecondCopyIsSaidForItsWholeMoment() async {
    let copied = Copied(for: .seconds(1))
    #expect(!copied.isShown)
    let first = copied.say(), second = copied.say()
    await first.value
    #expect(copied.isShown, "the first tap's clock took the second's mark away")
    await second.value
    #expect(!copied.isShown)
}
