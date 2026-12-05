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
