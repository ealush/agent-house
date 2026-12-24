import Foundation
import Testing
#if canImport(AgentHubKit)
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

private let start = Date(timeIntervalSince1970: 1_000)

/// The open one, as the list changes: each step is what needs you, and how many seconds in.
private func opened(_ steps: [([String], TimeInterval)], choosing: (after: Int, String)? = nil) -> [String?] {
    var need = OpenNeed(), shown: [String?] = []
    for (index, (ids, seconds)) in steps.enumerated() {
        let now = start.addingTimeInterval(seconds)
        shown.append(need.open(among: ids, first: ids.first, at: now))
        need.follow(ids, first: ids.first, at: now)
        if let choosing, choosing.after == index { need.choose(choosing.1) }
    }
    return shown
}

@Test func aSessionThatAsksAgainGetsItsPlaceBack() {
    #expect(opened([(["keys", "deploy"], 0), (["deploy"], 5), (["deploy", "keys"], 6)]) == ["keys", "deploy", "keys"])
    // Again and again.
    #expect(opened([(["keys", "deploy"], 0), (["deploy"], 5), (["deploy", "keys"], 6), (["deploy"], 30), (["deploy", "keys"], 33)]) == ["keys", "deploy", "keys", "deploy", "keys"])
    // Others that come in between don't end it.
    #expect(opened([(["keys", "deploy"], 0), (["deploy"], 5), (["review", "deploy"], 6), (["review", "deploy", "keys"], 7)]).last == "keys")
}

@Test func aSessionThatAsksMuchLaterDoesntCloseWhatYouRead() {
    #expect(opened([(["keys", "deploy"], 0), (["deploy"], 5), (["keys", "deploy"], 16)]) == ["keys", "deploy", "deploy"])
}

@Test func whatYouOpenYourselfStaysOpen() {
    #expect(opened([(["keys", "deploy", "review"], 0), (["deploy", "review"], 5), (["keys", "deploy", "review"], 6)], choosing: (after: 1, "review")) == ["keys", "deploy", "review"])
    // Nor does one that comes in close it.
    #expect(opened([(["deploy"], 0), (["keys", "deploy"], 1)]) == ["deploy", "deploy"])
}

@Test func whatYouAnswerNextIsTheOneThatMayComeBack() {
    #expect(opened([(["keys", "deploy", "review"], 0), (["deploy", "review"], 1), (["review"], 2), (["keys", "deploy", "review"], 3)]).last == "deploy")
}
