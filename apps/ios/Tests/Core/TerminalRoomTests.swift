import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

private let line = 17.0

private func rows(_ room: TerminalRoom) -> Int { Int(room.terminalHeight / line) }

/// The host as it reads a request off the agent's window: one that isn't all in sight has no yes, and a card without
/// one is another height. The sizes it's told, one after another.
private func sizesTold(room: Double, question: Double = 0, request: Int, withYes: Double, without: Double) -> (sizes: [Int], yes: [Bool]) {
    var sizes: [Int] = [], yes: [Bool] = [], whole = true
    for _ in 0..<8 {
        let told = rows(TerminalRoom(height: room, question: question, card: whole ? withYes : without))
        whole = told >= request
        sizes.append(told)
        yes.append(whole)
    }
    return (sizes, yes)
}

@Test func aCardWithAYesDoesntTakeTheRowItsRequestNeeds() {
    // The largest text on a phone: a yes makes the card taller by two rows, and the request needs one of them.
    let told = sizesTold(room: 560, request: 15, withYes: 320, without: 290)
    #expect(Set(told.sizes).count == 1, "\(told.sizes)")
    #expect(told.yes.allSatisfy { $0 }, "\(told.yes)")
}

@Test func noHeightOfACardChangesTheSizeTheHostIsTold() {
    for room in stride(from: 90.0, through: 1200, by: 37) {
        for question in [0.0, 56] {
            let alone = rows(TerminalRoom(height: room, question: question))
            for card in stride(from: 0.0, through: 1400, by: 50) {
                #expect(rows(TerminalRoom(height: room, question: question, card: card)) == alone, "\(room) \(question) \(card)")
            }
        }
    }
}

@Test func aRealChangeOfTheRoomReachesTheHost() {
    // The keyboard comes up under a card.
    #expect(rows(TerminalRoom(height: 680, card: 300)) == 40)
    #expect(rows(TerminalRoom(height: 340, card: 300)) == 20)
}

@Test func theCardStaysAtTheFootAndTheLineStandsOverIt() {
    let both = TerminalRoom(height: 600, question: 56, card: 200)
    #expect(both.cardY == TerminalRoom(height: 600, card: 200).cardY)
    #expect(both.questionY == 344)
    #expect(both.clear == 344)
    // Two thirds at most, and nothing starts over the top.
    let short = TerminalRoom(height: 120, question: 56, card: 900)
    #expect(short.cardHeight == 80)
    #expect(short.questionY == 0)
}

@Test func theLastWordsStandOverTheCard() {
    var look = TerminalLook()
    look.end = 30
    #expect(look.up == 0)
    look.clear = 12
    #expect(look.up == 18)
    // What's there fits over it: nothing moves.
    look.end = 9
    #expect(look.up == 0)
}

@Test func aDragShowsTheRowsUnderTheCardFirstAndThenTheHistory() {
    var look = TerminalLook()
    #expect(look.drag(3) == 3)
    look.clear = 12
    look.end = 30
    #expect(look.drag(10) == 0)
    #expect(look.up == 8)
    // Another card's height, or more words, doesn't take the place you went to.
    look.clear = 10
    look.end = 31
    #expect(look.up == 8)
    #expect(look.drag(11) == 3)
    #expect(look.up == 0)
    #expect(look.drag(-25) == -4)
    #expect(look.up == 21)
    // At the end again it follows what comes.
    look.end = 33
    #expect(look.up == 23)
    _ = look.drag(5)
    look.clear = nil
    #expect(look.up == 0)
    look.clear = 10
    #expect(look.up == 23)
}
