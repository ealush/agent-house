import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// A key that just did something doesn't stop the agent as well (`SpentKey`): each of these ended a
// turn, or sent what was only queued.

private let enter = 0x28, escape = 0x29
private let start = ContinuousClock.now
private func at(_ seconds: Double) -> ContinuousClock.Instant { start + .seconds(seconds) }

@MainActor
private func press(_ code: Int, _ keys: SpentKey, at seconds: Double) -> Bool {
    keys.down(code, at: at(seconds))
    defer { keys.up(code) }
    return keys.mayStop()
}

@MainActor
@Test func theSecondPressOfAKeyThatDidSomethingStopsNothing() {
    let keys = SpentKey()
    #expect(press(escape, keys, at: 0), "nothing was pressed before it")
    // Return sent the message; Escape closed a menu, or the sheet in front.
    for code in [enter, escape] {
        let from = code == enter ? 10.0 : 20.0
        keys.down(code, at: at(from))
        keys.up(code)
        #expect(!press(code, keys, at: from + 0.69))
    }
}

@MainActor
@Test func aDeliberatePressLaterStops() {
    let keys = SpentKey()
    keys.down(enter, at: at(0))
    keys.up(enter)
    #expect(press(escape, keys, at: 0.7))
}

@MainActor
@Test func aRefusedPressDidNothing() {
    let keys = SpentKey()
    keys.down(escape, at: at(0))
    keys.up(escape)
    #expect(!press(escape, keys, at: 0.4))
    #expect(!press(escape, keys, at: 0.65))
    #expect(press(escape, keys, at: 0.7), "its moment counts from the one that did something")
}

@MainActor
@Test func aHeldKeyIsOnePressUntilItIsLetGo() {
    let keys = SpentKey()
    keys.down(enter, at: at(0))
    for repeats in stride(from: 0.5, to: 3, by: 0.05) {
        keys.down(enter, at: at(repeats))
        #expect(!keys.mayStop(), "\(repeats) s on")
    }
    keys.up(enter)
    #expect(!press(enter, keys, at: 3.2), "pressed again right after")
    #expect(press(enter, keys, at: 4))
}

@MainActor
@Test func aShortcutOrADigitThatAnsweredCounts() {
    let keys = SpentKey()
    keys.acted(at: at(0))
    #expect(!press(enter, keys, at: 0.3))
    #expect(press(enter, keys, at: 0.8))
}

/// With Command held macOS doesn't say Return came up.
@MainActor
@Test func aKeyLetGoUnseenIsPressedAnewLater() {
    let keys = SpentKey()
    keys.down(enter, at: at(0))
    #expect(press(enter, keys, at: 5))
    keys.down(enter, at: at(10))
    keys.forget()
    #expect(press(enter, keys, at: 11))
}

@Test func aLetterCountsOnlyWhereItIsNoWriting() {
    let j = KeyPress(hidUsage: 0x0D, characters: "j", modifiers: [])
    #expect(j.acts(in: .app) && !j.acts(in: .field) && !j.acts(in: .terminal))
    let down = KeyPress(hidUsage: 0x51, characters: "", modifiers: [])
    #expect(!down.acts(in: .app), "an arrow only looks around")
    for code in [enter, escape] { #expect(KeyPress(hidUsage: code, characters: "", modifiers: []).acts(in: .field)) }
}
