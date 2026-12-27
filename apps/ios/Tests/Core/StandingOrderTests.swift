import Foundation
import Testing
#if canImport(AgentHubKit)
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

/// What's drawn after each step, with `open` open and in sight all along.
private func drawn(_ steps: [[String]], open: Set<String>) -> [[String]] {
    var order = StandingOrder()
    return steps.map { ids in
        order = order.next(ids, open: open, held: true)
        return order.shown(ids)
    }
}

@Test func aRequestThatSortsBeforeTheOpenOneGoesUnderIt() {
    #expect(drawn([["welcome"], ["triage", "welcome"]], open: ["welcome"]) == [["welcome"], ["welcome", "triage"]])
    #expect(drawn([["keys", "welcome", "deploy"], ["triage", "keys", "welcome", "users", "deploy"]], open: ["welcome"]).last == ["keys", "welcome", "triage", "users", "deploy"])
}

@Test func oneThatEndsOverTheOpenOneLeavesItsRoom() {
    #expect(drawn([["triage", "keys", "welcome"], ["keys", "welcome"], ["welcome", "deploy"]], open: ["welcome"]) == [["triage", "keys", "welcome"], ["triage", "keys", "welcome"], ["triage", "keys", "welcome", "deploy"]])
    // Back again, it's in its place.
    #expect(drawn([["triage", "welcome"], ["welcome"], ["welcome", "triage"]], open: ["welcome"]).last == ["triage", "welcome"])
    // Under it, one that ends is gone.
    #expect(drawn([["welcome", "deploy"], ["welcome"]], open: ["welcome"]).last == ["welcome"])
}

@Test func theOrderSettlesWhenTheOpenOneIsAnsweredOrLeft() {
    var order = StandingOrder().next(["welcome"], open: ["welcome"], held: true).next(["triage", "welcome", "deploy"], open: ["welcome"], held: true)
    #expect(order.shown(["triage", "welcome", "deploy"]) == ["welcome", "triage", "deploy"])
    // Out of sight.
    #expect(order.next(["triage", "welcome", "deploy"], open: ["welcome"], held: false).shown(["triage", "welcome", "deploy"]) == ["triage", "welcome", "deploy"])
    // Another one opened.
    #expect(order.next(["triage", "welcome", "deploy"], open: ["deploy"], held: true).shown(["triage", "welcome", "deploy"]) == ["triage", "welcome", "deploy"])
    // Answered, and the next is open: no room is left for it.
    order = order.next(["triage", "deploy"], open: ["triage"], held: true)
    #expect(order.shown(["triage", "deploy"]) == ["triage", "deploy"])
    #expect(order.next([], open: [], held: true).shown([]).isEmpty)
}

@Test func ofTwoOpenOnesTheUpperEndsAndTheLowerStaysWhereItIs() {
    #expect(drawn([["keys", "deploy", "review"], ["deploy", "review"]], open: ["keys", "deploy"]).last == ["keys", "deploy", "review"])
}

/// Two agents that ask the same words: only which one is open tells them apart, and the click goes to it.
@Test func aMacsOpenRequestStaysThatOneWhileItAsks() {
    var order = StandingOrder(), open: [Set<String>] = []
    func step(_ ids: [String], chosen: Set<String> = []) {
        let cards = order.cards(ids, opens: Set(ids).subtracting(["cut off"]), chosen: chosen)
        order = order.next(ids, open: cards, held: true)
        open.append(order.cards(ids, opens: Set(ids).subtracting(["cut off"]), chosen: chosen))
    }
    step(["image cache"])
    step(["session expiry", "image cache"])
    step(["audit log", "session expiry", "image cache"])
    #expect(open == [["image cache"], ["image cache"], ["image cache"]])
    #expect(order.shown(["audit log", "session expiry", "image cache"]) == ["image cache", "audit log", "session expiry"])
    // It ends: the next is the host's first, in the host's order.
    step(["audit log", "session expiry"])
    #expect(open.last == ["audit log"])
    #expect(order.shown(["audit log", "session expiry"]) == ["audit log", "session expiry"])
    // Another opened by hand: both are open. Sessions cut off have their answers on their line: never the
    // open one, and they come in under both.
    step(["audit log", "session expiry"], chosen: ["session expiry"])
    step(["cut off", "audit log", "session expiry"], chosen: ["session expiry"])
    #expect(open.last == ["audit log", "session expiry"])
    #expect(order.shown(["cut off", "audit log", "session expiry"]) == ["audit log", "session expiry", "cut off"])
}

@Test func aLineThatComesGoesUnderTheOpenRequestAndOneThatGoesLeavesItsRoom() {
    var lines = StandingLines()
    #expect(lines.place("offline", shows: true) == .over)
    #expect(lines.place("offline", shows: false) == .none)
    lines.hold(true, showing: ["older"])
    #expect(lines.place("offline", shows: true) == .under)
    #expect(lines.place("offline", shows: false) == .none)
    #expect(lines.place("older", shows: true) == .over)
    #expect(lines.place("older", shows: false) == .room)
    // Held already: what shows now changes nothing.
    lines.hold(true, showing: ["offline"])
    #expect(lines.place("offline", shows: true) == .under)
    lines.hold(false, showing: ["offline"])
    #expect(lines.place("offline", shows: true) == .over)
    #expect(lines.place("older", shows: false) == .none)
}

// MARK: The finger

private let no = CGRect(x: 16, y: 400, width: 300, height: 50)
private let onNo = CGPoint(x: 100, y: 425)

/// An answer looked at ten times a second: where it was, and what lay over it, from each time on.
private struct Stood {
    var standing = AnswerStanding()
    let end: TimeInterval

    init(_ places: [(TimeInterval, CGRect)], until end: TimeInterval, covers: [(TimeInterval, [CGRect])] = [], scrolled: (TimeInterval) -> CGPoint = { _ in .zero }) {
        self.end = end
        for step in 0...Int((end * 10).rounded()) {
            let now = Double(step) / 10
            guard let place = places.last(where: { $0.0 <= now }) else { continue }
            standing.saw(place.1, under: covers.last { $0.0 <= now }?.1 ?? [], scrolled: scrolled(now), at: now)
        }
    }

    func takes(_ point: CGPoint) -> Bool { standing.takes(point, at: end) }
}

@Test func anAnswerThatHasStoodTakesTheFinger() {
    #expect(Stood([(0, no)], until: 1).takes(onNo))
    #expect(!Stood([(0, no)], until: 1).takes(CGPoint(x: 100, y: 500)))
}

@Test func anAnswerThatHasJustComeTakesNone() {
    #expect(!Stood([(0, no)], until: 0.3).takes(onNo))
    #expect(!AnswerStanding().takes(onNo, at: 1))
}

@Test func anAnswerThatMovedUnderThePointWaitsAMoment() {
    // "Yes, and don't ask again" comes down 72 to where "No" was.
    let places = [(0.0, no.offsetBy(dx: 0, dy: -72)), (2.0, no)]
    #expect(!Stood(places, until: 2).takes(onNo))
    #expect(!Stood(places, until: 2.3).takes(onNo))
    #expect(Stood(places, until: 2.5).takes(onNo))
    // There and back again: it wasn't there all along.
    #expect(!Stood([(0, no), (2, no.offsetBy(dx: 0, dy: 72)), (2.1, no)], until: 2.2).takes(onNo))
}

@Test func movementThatLeavesTheFingerOnTheSameAnswerCostsNothing() {
    let places = (0...30).map { (Double($0) / 10, no.offsetBy(dx: 0, dy: CGFloat($0 % 2) * 12)) }
    #expect(Stood(places, until: 3).takes(onNo))
    #expect(!Stood(places, until: 3).takes(CGPoint(x: 100, y: 405)))
}

@Test func theFingersOwnScrollCostsNothing() {
    // It scrolls 200 up in the last tenth, and the answer comes with it.
    let places = [(0.0, no.offsetBy(dx: 0, dy: 200)), (1.0, no)]
    #expect(Stood(places, until: 1, scrolled: { $0 < 1 ? .zero : CGPoint(x: 0, y: 200) }).takes(onNo))
    // Something that goes in over it meanwhile does.
    #expect(!Stood(places, until: 1, scrolled: { $0 < 1 ? .zero : CGPoint(x: 0, y: 128) }).takes(onNo))
}

/// A busy app hears of a finger late: when it came down is what counts, not when it's asked about.
@Test func aFingerIsJudgedByWhenItCameDownHoweverLateThatsHeard() {
    // "Yes, and don't ask again" comes to where "No" was, and the app looks no more until it hears of the finger.
    var standing = AnswerStanding()
    standing.saw(no.offsetBy(dx: 0, dy: -72), at: 0)
    standing.saw(no, at: 2)
    #expect(!standing.takes(onNo, at: 2.05), "it was on its way when that came")
    #expect(!standing.takes(onNo, at: 1.9), "it was down before that came")
    #expect(standing.takes(onNo, at: 2.5))
    // It moves a little while the finger waits to be heard, still under it: neither changes.
    standing.saw(no.offsetBy(dx: 0, dy: 4), at: 3)
    #expect(!standing.takes(onNo, at: 2.05))
    #expect(standing.takes(onNo, at: 2.5))
    // Gone from there meanwhile, it isn't what the finger meets.
    standing.saw(no.offsetBy(dx: 0, dy: 72), at: 3.2)
    #expect(!standing.takes(onNo, at: 2.5))
}

@Test func aSmallMoveSinceTheFingerCameDoesntForgetWhereItStood() {
    var standing = AnswerStanding()
    for (at, down) in [(0.0, 0.0), (1.0, 4.0), (1.6, 0.0)] { standing.saw(no.offsetBy(dx: 0, dy: down), at: at) }
    #expect(standing.takes(onNo, at: 1.05), "under the finger all along")
}

/// A card takes nothing until what it asks has been on screen for a moment, whenever that's heard.
@Test func aCardsMomentStartsWhenItsDrawn() {
    var card = CardStanding(moment: 0.4)
    let first = card.asks("a")
    #expect(first && !card.takes(at: 9), "nobody has seen it")
    card.drawn(at: 10)
    #expect(!card.takes(at: 9.9) && !card.takes(at: 10.05))
    #expect(card.takes(at: 10.5))
    // Drawn again, or asked the same again: nothing new.
    let again = card.asks("a")
    card.drawn(at: 20)
    #expect(!again && card.takes(at: 20.1))
    let next = card.asks("b")
    #expect(next && !card.takes(at: 21), "another one, on its way to the screen")
    card.drawn(at: 21)
    #expect(!card.takes(at: 21.1) && card.takes(at: 21.5))
}

@Test func anEventSaysWhenItCame() {
    #expect(PressTime.came(100, now: 100.6) == 100)
    #expect(PressTime.came(0, now: 100.6) == 100.6, "it doesn't say")
    #expect(PressTime.came(101, now: 100.6) == 100.6, "never ahead")
    let now = ContinuousClock.now, came = PressTime.instant(100, uptime: 100.5, now: now)
    #expect(came == now - .seconds(0.5))
    #expect(PressTime.instant(0, uptime: 100.5, now: now) == now)
}

/// At rest nothing looks: one look says where it has been since.
@Test func atRestOneLookIsEnough() {
    var standing = AnswerStanding()
    let first = standing.saw(no, at: 0), again = standing.saw(no, at: 60)
    #expect(first && !again)
    #expect(standing.takes(onNo, at: 60))
    // Away, or stood still, and it's somewhere else since.
    standing.saw(no.offsetBy(dx: 0, dy: 72), at: 120)
    #expect(!standing.takes(onNo, at: 120))
    #expect(!standing.takes(CGPoint(x: 100, y: 497), at: 120))
    #expect(standing.takes(CGPoint(x: 100, y: 497), at: 120.5))
}

/// A toast that goes by itself as the finger comes down: the answer under it hasn't moved for ages.
@Test func whatLayOverTheAnswerCountsWhereItLay() {
    let toast = CGRect(x: 16, y: 380, width: 200, height: 60), beside = CGPoint(x: 280, y: 425)
    let covers = [(0.0, [toast]), (2.0, [])]
    #expect(!Stood([(0, no)], until: 1, covers: covers).takes(onNo))
    #expect(!Stood([(0, no)], until: 2.2, covers: covers).takes(onNo))
    #expect(Stood([(0, no)], until: 2.5, covers: covers).takes(onNo))
    #expect(Stood([(0, no)], until: 2.2, covers: covers).takes(beside), "the toast wasn't there")
    // One that only came by meanwhile.
    #expect(!Stood([(0, no)], until: 2.2, covers: [(0, []), (2, [toast]), (2.1, [])]).takes(onNo))
}

/// All of it, then narrowed to one Space with the open request in both: another Space's isn't drawn there as one
/// that has just ended.
@Test func anotherSpacesListHoldsNothingOver() {
    let orbit = InboxProject(host: "box", name: "orbit")
    let all = StandingOrder().next(["atlas", "triage", "deploy"], open: ["triage"], held: true)
    #expect(all.on(nil).next(["triage"], open: ["triage"], held: true).shown(["triage"]) == ["atlas", "triage"], "ended, its room stays")
    let narrowed = all.on(orbit).next(["triage"], open: ["triage"], held: true)
    #expect(narrowed.shown(["triage"]) == ["triage"])
    #expect(narrowed.on(orbit).next(["new", "triage"], open: ["triage"], held: true).shown(["new", "triage"]) == ["triage", "new"], "and there it's held as ever")
    #expect(StandingOrder(page: orbit).next([], open: [], held: false).on(orbit) == StandingOrder(page: orbit))
}
