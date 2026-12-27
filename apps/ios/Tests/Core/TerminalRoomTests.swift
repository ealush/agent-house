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
    // Nothing starts over the top.
    let short = TerminalRoom(height: 120, question: 56, card: 900)
    #expect(short.cardHeight < 100)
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

@Test func aYesNeverStandsWithoutTheBeginningOfItsCommand() {
    // Two, three and four answers, their rows one line or two, a command with and without a line about it.
    for answers in [160.0, 204, 256, 300, 420] {
        for beginning in [72.0, 102, 140] {
            for room in stride(from: 20.0, through: 700, by: 9) {
                let stands = AnswerRoom(room: room, beginning: beginning, answers: answers, first: 84)
                guard stands.yes else { continue }
                guard let under = stands.under else {
                    Issue.record("it scrolls away from its command: \(answers) \(beginning) \(room)")
                    return
                }
                #expect(beginning + under <= room && under >= 84, "\(answers) \(beginning) \(room)")
            }
        }
    }
}

@Test func aYesInAnyWordsIsLeftOutAndANoNever() {
    for yes in ["Yes", "Yes, and don’t ask again for ./keys commands", "Yes, allow all edits during this session (shift+tab)", "Allow once", "Always allow", "Approve", "Proceed"] {
        #expect(AskParts.permits(yes), "\(yes)")
    }
    for no in ["No", "No, and tell Claude what to do differently (esc)", "Deny", "Cancel", "Don’t allow"] {
        #expect(!AskParts.permits(no), "\(no)")
    }
}

@Test func withoutRoomForOneAnswerTheYesIsWithheld() {
    #expect(!AnswerRoom(room: 150, beginning: 102, answers: 204, first: 84).yes)
    // What's left of the answers then doesn't bring it back.
    #expect(!AnswerRoom(room: 150, beginning: 102, answers: 40, first: 84).yes)
}

/// What fades is under the command's first line, whatever is left for it: the words end `beginning` and the room to spare
/// from the card's top, and the line ends the shortest fade before `beginning`.
@Test func theFadeIsNeverOverTheCommandsFirstLine() {
    for room in stride(from: 100.0, through: 500, by: 1) {
        for answers in [76.0, 140, 192, 260] {
            let stands = AnswerRoom(room: room, beginning: 105, answers: answers, first: 76)
            guard let under = stands.under else { continue }
            #expect(room - under - stands.fade >= 105 - AnswerRoom.shortest, "\(room) \(answers)")
            #expect(stands.fade >= AnswerRoom.shortest && stands.fade <= 24)
        }
    }
    #expect(AnswerRoom(room: .infinity, beginning: 105, answers: 192, first: 76).fade == 24)
}

@Test func aPhoneOnItsSideHasRoomForTheCommandAndAnAnswer() {
    // 390 less the bars, the keys and the home indicator.
    let most = TerminalRoom(height: 277, card: 500).cardHeight
    #expect(AnswerRoom(room: most - 20, beginning: 102, answers: 204, first: 84).yes)
    // Two rows of the terminal stay, and with room enough a third of it.
    #expect(277 - most >= 36)
    #expect(TerminalRoom(height: 90, card: 500).cardHeight <= 60)
    #expect(TerminalRoom(height: 660, card: 900).cardHeight == 440)
}

@Test func anotherRequestOrAKeyGoesBackToTheLastWords() {
    var look = TerminalLook()
    look.clear = 12
    look.end = 30
    _ = look.drag(10)
    look.follow()
    #expect(look.up == 18)
}

@Test func whatTmuxDrawsRoundASmallerWindowIsntWords() {
    // As tmux 3.8a draws it: a phone's window on a bigger screen.
    let filler = ["words here          │·········", "                    │·········", "────────────────────┘·········", "······························", "······························"]
    #expect(TerminalLook.end(of: filler, cursor: 1) == 2)
    #expect(TerminalLook.end(of: ["words", "", "──────", "······", "······"], cursor: 0) == 1)
    // A rule of the agent's own is one.
    #expect(TerminalLook.end(of: ["words", "──────", ""], cursor: 0) == 2)
    #expect(TerminalLook.end(of: ["words", "", "· one", ""], cursor: 0) == 3)
}

@Test func theRingStaysOnItsAnswerWhenAYesComesBack() {
    // Yes, "Yes, don't ask again" and No, with no room for a yes: the ring goes to the No. Then the keyboard goes.
    let no = AnswerRing.moved(nil, by: 1, among: [2])
    #expect(AnswerRing.on(no, among: [2]) == 2)
    #expect(AnswerRing.on(no, among: [0, 1, 2]) == 2)
    // On a yes that's left out it's on nothing, and an arrow brings it to what stands.
    let yes = AnswerRing.moved(nil, by: 1, among: [0, 1, 2])
    #expect(AnswerRing.on(yes, among: [0, 1, 2]) == 0)
    #expect(AnswerRing.on(yes, among: [2]) == nil)
    #expect(AnswerRing.on(AnswerRing.moved(yes, by: 1, among: [2]), among: [2]) == 2)
    // With all of them there it goes one at a time and stops at both ends.
    let second = AnswerRing.moved(yes, by: 1, among: [0, 1, 2])
    #expect(AnswerRing.on(second, among: [0, 1, 2]) == 1)
    #expect(AnswerRing.on(AnswerRing.moved(second, by: 5, among: [0, 1, 2]), among: [0, 1, 2]) == 2)
    #expect(AnswerRing.on(AnswerRing.moved(second, by: -5, among: [0, 1, 2]), among: [0, 1, 2]) == 0)
}
