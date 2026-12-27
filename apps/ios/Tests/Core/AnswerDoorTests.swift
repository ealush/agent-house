import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// An answer is judged where it's given (`AnswerDoor`), by when its press came down. Nothing here lies over an answer:
// on an iPad the second tap of two got past what did, and said yes to a request nobody had read.

/// A card with one door and the presses its window saw. Its first request has been read.
@MainActor
private final class Card {
    let presses = PressesDown()
    let door: AnswerDoor
    private(set) var asking = ""

    init() {
        door = AnswerDoor(moment: 0.4, presses: presses)
        up("first", at: 0)
    }

    /// Its buttons are the new request's, and the door knows; no frame is out yet.
    func comes(_ request: String, moment: TimeInterval? = nil) {
        asking = request
        _ = door.asks(request, moment: moment)
    }

    func up(_ request: String, at now: TimeInterval) {
        comes(request)
        door.drawn(at: now)
    }

    /// Its button's action.
    func takes(now: TimeInterval) -> Bool { door.takes(asking, now: now) }

    /// Down and up, and what the button's action asks then.
    func tap(_ came: TimeInterval, _ lifted: TimeInterval, id: Int = 1) -> Bool {
        presses.finger(id, at: came)
        presses.lifted(id, at: lifted)
        return takes(now: lifted)
    }
}

/// A button that has the next request before its card has told the door.
@MainActor
@Test func aPressForARequestTheDoorDoesntKnowIsHeld() {
    let card = Card()
    // The door knows the first, long read; the lift is the next one's, though the finger is in time for the first.
    card.presses.finger(1, at: 10)
    card.presses.lifted(1, at: 10.05)
    #expect(!card.door.takes("next", now: 10.05))
    // The card says so right after, and its moment starts as it's drawn.
    card.comes("next")
    #expect(!card.takes(now: 11.5), "not on screen: what a press said of it doesn't count")
    card.door.drawn(at: 12)
    #expect(!card.tap(12.3, 12.35))
    #expect(card.tap(12.41, 12.45))
}

/// A form that was kept, or a card that says nothing: held once, and never for good.
@MainActor
@Test func aDoorNobodyToldIsShutForAMomentOnly() {
    let presses = PressesDown(), door = AnswerDoor(moment: 0.4, presses: presses)
    #expect(!door.takes("a", now: 10), "it knows nothing")
    #expect(!door.takes("a", now: 10.39))
    #expect(door.takes("a", now: 10.41))
    // The same with a finger, by when that came down.
    let other = AnswerDoor(moment: 0.4, presses: presses)
    presses.finger(1, at: 20)
    presses.lifted(1, at: 20.05)
    #expect(!other.takes("a", now: 20.05))
    presses.finger(1, at: 20.5)
    presses.lifted(1, at: 20.55)
    #expect(other.takes("a", now: 20.55))
    // Another one than the door knows, again and again.
    let card = Card()
    #expect(!card.door.takes("kept", now: 30))
    #expect(card.door.takes("kept", now: 30.5))
    #expect(AnswerDoor.open.takes("a"), "and one that's open says so by name")
}

@MainActor
@Test func theNextRequestComesBetweenTheFingersDownAndUp() {
    let card = Card()
    #expect(card.tap(10, 10.06), "the first has stood: its tap goes through")
    card.presses.finger(1, at: 10.26)
    card.up("next", at: 10.28)
    card.presses.lifted(1, at: 10.32)
    #expect(!card.takes(now: 10.32), "came down before it was there")
    #expect(!card.takes(now: 10.9), "however late a busy app asks")
    // Resting for long: it still was there first.
    card.presses.finger(2, at: 11)
    card.up("third", at: 11.5)
    card.presses.lifted(2, at: 20)
    #expect(!card.takes(now: 20))
}

@MainActor
@Test func theNextRequestComesJustBeforeTheFingersDown() {
    let card = Card()
    #expect(card.tap(10, 10.06))
    card.up("next", at: 10.25)
    #expect(!card.tap(10.26, 10.32))
    #expect(!card.tap(10.6, 10.9), "not when it lifted: when it came down")
    #expect(card.tap(10.66, 10.7), "read, one tap answers it")
}

@MainActor
@Test func nothingAnswersBeforeTheRequestIsOnScreen() {
    let card = Card()
    card.comes("next")
    #expect(!card.tap(10, 10.05))
    #expect(!card.takes(now: 12), "nor without a finger")
    card.door.drawn(at: 12)
    #expect(card.takes(now: 12.41))
}

@MainActor
@Test func aRequestThatStandsLosesNoTap() {
    let card = Card()
    // As often as it's said, it's the same one.
    for second in 1...20 { card.up("first", at: Double(second)) }
    #expect(card.tap(20.01, 20.05))
    #expect(card.tap(20.2, 20.25), "and a second one straight after")
    // Heard of late, it came down when it did.
    #expect(card.tap(21, 24))
}

@MainActor
@Test func aPressWithoutAFingerWaitsOneMomentAndNoLonger() {
    // VoiceOver, Switch Control, Voice Control: nothing comes to the window.
    let card = Card()
    #expect(card.takes(now: 5), "none was ever seen")
    #expect(card.tap(10, 10.05))
    card.up("next", at: 100)
    #expect(!card.takes(now: 100.2), "nobody has read it")
    #expect(card.takes(now: 100.41), "a tap from long ago holds nothing back")
    // Right after a finger that was there before the request, a second at the most.
    card.presses.finger(1, at: 200)
    card.up("third", at: 200.1)
    card.presses.lifted(1, at: 200.2)
    #expect(card.takes(now: 201.21))
    // One that rests on the screen, or that a scroll took, has pressed nothing.
    card.presses.finger(2, at: 300)
    card.up("fourth", at: 301)
    #expect(card.takes(now: 301.5))
    card.presses.cancelled(2)
    #expect(card.takes(now: 301.6))
}

@MainActor
@Test func theFingerThatLiftsIsTheOneThatCounts() {
    let card = Card()
    // A thumb rests at the edge while another finger taps, or lifts itself onto what has come under it.
    card.presses.finger(1, at: 10)
    card.up("next", at: 11)
    #expect(card.tap(12, 12.05, id: 2))
    card.presses.lifted(1, at: 12.5)
    #expect(!card.takes(now: 12.5))
    // Both in one go: neither passes for the other.
    card.presses.finger(3, at: 20)
    card.up("third", at: 21)
    card.presses.finger(4, at: 22)
    card.presses.lifted(4, at: 22.1)
    card.presses.lifted(3, at: 22.1)
    #expect(!card.takes(now: 22.1))
}

@MainActor
@Test func aKeyCountsFromWhenItWentDown() {
    let card = Card(), space = 0x2C, other = 0x04
    card.presses.key(space, at: 10)
    #expect(card.takes(now: 10))
    card.up("next", at: 10.2)
    for now in stride(from: 10.3, to: 15, by: 0.1) {
        card.presses.key(space, at: now)
        #expect(!card.takes(now: now), "held from before")
    }
    card.presses.keyUp(space, at: 15)
    #expect(!card.takes(now: 15), "and a button that acts as it comes up")
    card.presses.key(space, at: 15.2)
    #expect(card.takes(now: 15.2))
    card.presses.keyUp(space, at: 15.3)
    // One let go meanwhile isn't what's pressed.
    card.presses.key(other, at: 20)
    card.up("third", at: 20.1)
    card.presses.key(space, at: 21)
    card.presses.keyUp(other, at: 21.05)
    #expect(card.takes(now: 21.05))
    // Its release was never seen. It holds nobody else's press back for long, and away from the app everything is up.
    card.up("fourth", at: 21.5)
    #expect(!card.takes(now: 21.95))
    #expect(card.takes(now: 22.05))
    card.presses.forget()
    card.presses.key(space, at: 40)
    #expect(card.takes(now: 40))
    // Heard of late by a busy app: it still went down before the request was there.
    card.presses.forget()
    card.presses.key(space, at: 50, heard: 52)
    card.up("fifth", at: 50.5)
    #expect(!card.takes(now: 52))
}

@MainActor
@Test func aCardThatNeedsLongerSaysSo() {
    let card = Card()
    card.comes("changed", moment: 1)
    card.door.drawn(at: 10)
    #expect(!card.tap(10.9, 10.95))
    #expect(card.tap(11, 11.05))
}

/// Approve in a menu or the palette, under a finger that came down before the request did.
@MainActor
@Test func aFingerFromBeforeTheRequestApprovesNothingByAMenuEither() {
    let presses = PressesDown(), gate = AnswerGate(keys: KeysDown(), presses: presses)
    let now = ProcessInfo.processInfo.systemUptime, clock = ContinuousClock.now
    gate.asks("a", at: clock - .seconds(0.8))
    #expect(gate.takes(at: clock), "nothing pressed: it has stood")
    presses.finger(1, at: now - 0.9)
    presses.lifted(1, at: now)
    #expect(!gate.takes(at: clock))
    // Another tap: its own moment, not one with the last.
    presses.finger(1, at: now - 0.05)
    presses.lifted(1, at: now + 0.01)
    #expect(gate.takes(at: clock))
}
