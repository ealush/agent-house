import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// An answer from somewhere else than the request's own buttons goes only to a request in sight.

@MainActor
private final class Desk {
    let presses = PressesDown()
    lazy var sight = AskSight(presses: presses)
    lazy var door = AnswerDoor(moment: 0.4, presses: presses)
    var inSight = true
    var now: TimeInterval = 100

    func card(_ request: String, among: String = "", yes: Bool = true) {
        if door.asks(request + among) { door.drawn(at: now) }
        sight.stands(.init(request: request, among: among, door: door, yes: yes, begins: { [unowned self] in inSight }), of: ObjectIdentifier(self))
    }

    /// A key that goes down now.
    func key(_ request: String, yes: Bool = true) -> AskSight.Verdict {
        presses.key(40, at: now)
        defer { presses.keyUp(40, at: now) }
        return sight.verdict(for: request, yes: yes, now: now)
    }
}

@MainActor
@Test func anAnswerFromElsewhereNeedsTheBeginningInSight() {
    let desk = Desk()
    #expect(desk.key("one") == .calls, "no card at all")
    desk.card("one")
    #expect(desk.key("one") == .waits, "it has just come")
    desk.now += 1
    #expect(desk.key("one") == .answers)
    desk.inSight = false
    #expect(desk.key("one") == .calls, "scrolled away")
    #expect(desk.key("one", yes: false) == .calls, "a no is an answer too")
}

@MainActor
@Test func theKeyThatCallsForTheCardDoesntAnswerIt() {
    let desk = Desk()
    desk.card("one")
    desk.now += 5
    desk.inSight = false
    #expect(desk.key("one") == .calls)
    desk.sight.call(now: desk.now)
    desk.inSight = true
    desk.now += 0.2
    #expect(desk.key("one") == .waits, "a second press right behind it")
    desk.now += 1
    #expect(desk.key("one") == .answers)
}

@MainActor
@Test func theNextRequestIsAnsweredOnlyOnceItsCardShowsIt() {
    let desk = Desk()
    desk.card("one")
    desk.now += 5
    #expect(desk.key("two") == .waits, "the host is ahead of the card")
    desk.inSight = false
    #expect(desk.key("two") == .calls, "a card that was scrolled away holds up nothing")
    desk.inSight = true
    desk.card("two")
    #expect(desk.key("two") == .waits)
    desk.now += 1
    #expect(desk.key("two") == .answers)
}

@MainActor
@Test func aYesThatIsLeftOutIsLeftOutForTheChordToo() {
    let desk = Desk()
    desk.card("one", yes: false)
    desk.now += 5
    #expect(desk.key("one") == .calls)
    #expect(desk.key("one", yes: false) == .answers)
}

@MainActor
@Test func theCardInSightIsTheOneThatCounts() {
    let desk = Desk(), other = NSObject()
    desk.card("one")
    desk.now += 5
    desk.sight.stands(.init(request: "zero", door: AnswerDoor(presses: desk.presses), yes: true, begins: { false }), of: ObjectIdentifier(other))
    #expect(desk.key("one") == .answers, "an old one, kept out of sight")
    desk.sight.left(ObjectIdentifier(other))
    #expect(desk.key("one") == .answers)
    desk.sight.left(ObjectIdentifier(desk))
    #expect(desk.key("one") == .calls)
}

/// Its door is shut again as a card beside it comes or goes, for that may move it.
@MainActor
@Test func aCardAmongOthersIsAnsweredByItsOwnName() {
    let desk = Desk()
    desk.card("one", among: "run1")
    desk.now += 5
    #expect(desk.key("one") == .answers)
    desk.card("one")
    #expect(desk.key("one") == .waits)
}

@MainActor
@Test func aCallIsFollowedOnceEvenByAPageThatCameLater() {
    let sight = AskSight(presses: PressesDown())
    #expect(!sight.takeCall())
    sight.call()
    #expect(sight.takeCall() && !sight.takeCall())
}
