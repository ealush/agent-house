import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

/// Each tap's sleep ends when the test says so: a slow machine has no part in it.
@MainActor
@Test func aSecondCopyIsSaidForItsWholeMoment() async {
    let (sleeps, asked) = AsyncStream<CheckedContinuation<Void, Never>>.makeStream()
    var sleep = sleeps.makeAsyncIterator()
    let copied = Copied { _ in await withCheckedContinuation { _ = asked.yield($0) } }
    #expect(!copied.isShown)
    let first = copied.say(), firstSleep = await sleep.next()
    let second = copied.say(), secondSleep = await sleep.next()
    firstSleep?.resume()
    await first.value
    #expect(copied.isShown, "the first tap's clock took the second's mark away")
    secondSleep?.resume()
    await second.value
    #expect(!copied.isShown)
}
