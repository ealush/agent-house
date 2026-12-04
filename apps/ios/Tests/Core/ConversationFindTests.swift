import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// Find in a conversation (`ConversationFind`, decision C).

private let blocks: [FeedBlock] = [
    .user(key: "a", seq: 1, at: 0, parts: [.text("Rotate the API keys")]),
    .user(key: "b", seq: 4, at: 0, parts: [.text("Why did the refund fail?")]),
    .user(key: "c", seq: 9, at: 0, parts: [.text("Rotate them again, the api key leaked")]),
]

@Test func findCountsTheMessagesThatHoldTheWordsNewestInSight() {
    var find = ConversationFind()
    find.search("api KEY", in: blocks)
    #expect(find.matches == [1, 9])
    #expect(find.current == 9)
    #expect(find.summary == "2 of 2")
}

@Test func findStepsThroughTheMatchesAndWraps() {
    var find = ConversationFind()
    find.search("rotate", in: blocks)
    #expect(find.step(-1) == 1)
    #expect(find.step(-1) == 9, "wraps to the newest")
    #expect(find.step(1) == 1, "wraps to the oldest")
}

@Test func findSaysWhenNothingMatchesAndNothingWhileEmpty() {
    var find = ConversationFind()
    find.search("   ", in: blocks)
    #expect(find.summary == "" && find.current == nil)
    find.search("deploy", in: blocks)
    #expect(find.summary == "No matches" && find.step(1) == nil)
}
