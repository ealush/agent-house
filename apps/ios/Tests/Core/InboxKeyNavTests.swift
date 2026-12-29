import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

private let keys = ["a", "b", "c"]

@Test func downFromNothingLandsOnTheFirstRowAndUpOnTheLast() {
    #expect(InboxKeyNav.moved(keys, from: nil, by: 1) == "a")
    #expect(InboxKeyNav.moved(keys, from: nil, by: -1) == "c")
}

@Test func arrowsMoveOneRowAndStopAtTheEnds() {
    #expect(InboxKeyNav.moved(keys, from: "a", by: 1) == "b")
    #expect(InboxKeyNav.moved(keys, from: "b", by: -1) == "a")
    #expect(InboxKeyNav.moved(keys, from: "c", by: 1) == "c")
    #expect(InboxKeyNav.moved(keys, from: "a", by: -1) == "a")
}

@Test func aRowThatLeftTheListStartsOverAndAnEmptyListHasNoRow() {
    #expect(InboxKeyNav.moved(keys, from: "gone", by: 1) == "a")
    #expect(InboxKeyNav.moved(keys, from: "gone", by: -1) == "c")
    #expect(InboxKeyNav.moved([], from: "a", by: 1) == nil)
}

@Test func theKeymapOpensWithReturnAndTerminatesOnlyWithCommandDelete() {
    #expect(InboxKeyNav.action(for: .up, command: false) == .up)
    #expect(InboxKeyNav.action(for: .down, command: false) == .down)
    #expect(InboxKeyNav.action(for: .return, command: false) == .open)
    #expect(InboxKeyNav.action(for: .delete, command: true) == .terminate)
    #expect(InboxKeyNav.action(for: .delete, command: false) == nil)
    #expect(InboxKeyNav.action(for: .down, command: true) == nil)
}

/// A session that waits on you has a line under "Needs you" and its row: by one name, a step down never got past it.
/// Its row is on a card or in the lists, never in both (`aWorkerIsOnACardOrInTheLists`).
@Test func theArrowsPassASessionThatStandsTwice() {
    let keys = InboxKeyNav.keys(leads: ["chief", "w"], folded: ["chief", "w", "job:1", "asks"], rows: ["asks", "lone"])
    var at: String?, walked: [String] = []
    for _ in keys { at = InboxKeyNav.moved(keys, from: at, by: 1); walked.append(at.map(InboxKeyNav.id) ?? "-") }
    #expect(walked == ["chief", "w", "chief", "w", "job:1", "asks", "asks", "lone"])
    for _ in keys { at = InboxKeyNav.moved(keys, from: at, by: -1) }
    #expect(at == "chief", "and back up")
    #expect(InboxKeyNav.folded("chief") != "chief", "one of its two is lit at a time")
}
