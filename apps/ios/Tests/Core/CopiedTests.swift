import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

/// Each moment waited for, ended by hand: how long a busy machine takes has no say.
@MainActor
private final class Moments {
    private(set) var asked: [Duration] = []
    private var ends: [CheckedContinuation<Void, Never>] = []

    func wait(_ moment: Duration) async {
        asked.append(moment)
        await withCheckedContinuation { ends.append($0) }
    }
    func begun(_ count: Int) async { while ends.count < count { await Task.yield() } }
    func end(_ which: Int) { ends[which].resume() }
}

@MainActor
@Test func aSecondCopyIsSaidForItsWholeMoment() async {
    let moments = Moments()
    let copied = Copied(for: .seconds(1), wait: moments.wait)
    #expect(!copied.isShown)
    let first = copied.say()
    await moments.begun(1)
    let second = copied.say()
    await moments.begun(2)
    #expect(moments.asked == [.seconds(1), .seconds(1)])
    moments.end(0)
    await first.value
    #expect(copied.isShown, "the first tap's clock took the second's mark away")
    moments.end(1)
    await second.value
    #expect(!copied.isShown)
}
