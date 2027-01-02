import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// The list stands still: a state, an agent's message or a clock moves no row (docs/spec/03-attention.md).

private let day = 86_400.0, noon = 1_000_000_000.0

private func session(_ uid: String, _ status: String = "idle", _ more: [String: Any] = [:], sends: Bool = true, host: String = "studio") throws -> SessionRow {
    var object: [String: Any] = [
        "id": "%\(uid)", "uid": uid, "name": uid, "title": uid, "agent": "claude", "statusSource": "hook",
        "project": "orbit", "projectPath": "/p/orbit", "status": status, "command": "node", "queued": 0, "createdAt": noon - 3600, "activity": noon,
    ]
    object.merge(more) { $1 }
    let dto = try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: object))
    return SessionRow(key: host == "studio" ? uid : "\(host)/\(uid)", host: host, isLocal: host == "studio", dto: dto, hostSendsUserAt: sends)
}

private func inbox(_ rows: [SessionRow], older: OlderFold = OlderFold()) -> InboxSections {
    InboxSections(rows: rows, older: older, reviews: [], hostsOnline: 1, hostsTotal: 1, narrow: true)
}

private var chief: [String: Any] { ["supervision": ["role": "chief"]] }
private var worker: [String: Any] { ["supervision": ["role": "worker", "managedBy": "chief"]] }

private struct Dice: RandomNumberGenerator {
    var state: UInt64
    mutating func next() -> UInt64 {
        state = state &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
        return state ^ (state >> 29)
    }
}

/// Ten sessions as a minute has them, a new state for each every two seconds and the agent's words with it.
private func minute(sends: Bool) throws -> [[SessionRow]] {
    var dice = Dice(state: 7)
    return try (0..<30).map { tick in
        try (0..<10).map { i in
            let status = ["idle", "busy", "attention", "waiting"].randomElement(using: &dice)!
            let at = (noon + Double(tick * 2 + i) / 10) * 1000
            let yours = Int.random(in: 0..<6, using: &dice) == 0
            var reply: [String: Any] = ["role": "assistant", "text": "On it.", "at": at]
            // Sometimes the host hasn't got it: it starts again, a long answer pushed it out.
            if sends, tick == 0 || !yours { reply["userAt"] = (noon - Double(i * 60)) * 1000 }
            if !sends, tick == 0 { reply = ["role": "user", "text": "Go on.", "at": (noon - Double(i * 60)) * 1000] }
            var more: [String: Any] = ["queued": Int.random(in: 0..<2, using: &dice), "activity": noon + Double(tick * 2), "reply": reply]
            if Bool.random(using: &dice), i % 3 == 0 { more["limit"] = "Resets at 5" }
            switch i {
            case 0: more.merge(["pinned": true]) { $1 }
            case 1: more.merge(chief) { $1 }
            case 2, 3, 4: more.merge(worker) { $1 }
            default: break
            }
            return try session(i == 1 ? "chief" : "s\(i)", status, more, sends: sends)
        }
    }
}

@Test(arguments: [true, false])
func tenSessionsThatChangeEveryTwoSecondsMoveNoRow(hostSendsUserAt: Bool) throws {
    var times = YourTimes(), before: [String]?, moved = 0, states: Set<String> = []
    let fold = OlderFold(try minute(sends: hostSendsUserAt)[0], now: noon)
    for rows in try minute(sends: hostSendsUserAt) {
        let sections = inbox(times.keep(rows), older: fold), order = sections.everyone.map(\.key)
        if let before { moved += zip(before, order).filter { $0 != $1 }.count + abs(before.count - order.count) }
        before = order
        states.formUnion(sections.counts.map { "\($0.standing) \($0.count)" })
    }
    #expect(moved == 0)
    #expect(before == ["s0", "chief", "s2", "s3", "s4", "s5", "s6", "s7", "s8", "s9"])
    #expect(states.count > 6, "and all the while the counts changed")
}

/// However the sidebar is grouped and ordered: what's pinned, the Chief with its own, then the rest. Only the latest
/// message, chosen by you, lets what an agent says move a row, and then none of those before the rest.
@Test(arguments: DevicePreferences.SessionSort.allCases, DevicePreferences.SessionOrder.allCases)
func theSidebarStandsStillInEveryOrderYouChoose(sort: DevicePreferences.SessionSort, order: DevicePreferences.SessionOrder) throws {
    var times = YourTimes(), seen: Set<[String]> = []
    for rows in try minute(sends: true) {
        seen.insert(SessionOrdering.sections(times.keep(rows), multiHost: false, sort: sort, order: order).flatMap(\.rows).map(\.key))
    }
    #expect(seen.allSatisfy { $0.prefix(5) == ["s0", "chief", "s2", "s3", "s4"] && Set($0).count == 10 })
    if order == .message { #expect(seen.count > 1) } else { #expect(seen == [["s0", "chief", "s2", "s3", "s4", "s5", "s6", "s7", "s8", "s9"]]) }
}

@Test func whoStandsWhere() throws {
    let rows = try [
        session("old", "busy", ["order": 5]), session("new", "idle", ["reply": ["role": "user", "text": "x", "at": noon * 1000, "userAt": noon * 1000]]),
        session("chief", "idle", chief.merging(["createdAt": noon - 10]) { $1 }), session("lone", "idle", chief.merging(["createdAt": noon - 20]) { $1 }),
        session("w-young", "waiting", worker.merging(["createdAt": noon - 5]) { $1 }), session("w-old", "busy", worker.merging(["createdAt": noon - 8]) { $1 }),
        session("p-second", "idle", ["pinned": true, "order": 20]), session("p-first", "attention", ["pinned": true, "order": 10]),
    ]
    let sections = inbox(rows)
    #expect(sections.pinned.map(\.key) == ["p-first", "p-second"], "as you arranged them")
    #expect(sections.chiefs.map(\.key) == ["lone", "chief"], "with workers or without, or one would move as its first starts")
    #expect(sections.workers["chief"]?.map(\.key) == ["w-old", "w-young"], "a new one comes last")
    #expect(sections.rest.map(\.key) == ["new", "old"], "the one you wrote to last first, the working one or not")
    #expect(sections.waiting.map(\.key) == ["w-young"])
    // A pinned Chief brings its workers.
    let pinned = inbox(try rows.map { $0.key == "chief" ? try session("chief", "idle", chief.merging(["pinned": true, "order": 15]) { $1 }) : $0 })
    #expect(pinned.everyone.map(\.key) == ["p-first", "chief", "w-old", "w-young", "p-second", "lone", "new", "old"])
    // The sidebar, the switcher and ⌘1 to ⌘9 have the same.
    #expect(SessionOrdering.sections(rows, multiHost: false, sort: .project, order: .yours).flatMap(\.rows).map(\.key) == sections.everyone.map(\.key))
    #expect(HistoryFilter.live(rows, SearchQuery(q: "")).map(\.key) == sections.everyone.map(\.key))
}

/// Everybody a Chief can have, and those who only look like it.
private func family() throws -> [SessionRow] {
    func under(_ role: String?, _ owner: String = "chief") -> [String: Any] { ["supervision": ["managedBy": owner].merging(role.map { ["role": $0] } ?? [:]) { $1 }] }
    return try [
        session("chief", "idle", chief), session("worker", "busy", under("worker")), session("reviewer", "attention", under("reviewer")),
        session("no-role", "idle", under(nil)), session("sub", "busy", under("chief")), session("subs-own", "busy", under("worker", "sub")),
        session("pinned", "busy", under("worker").merging(["pinned": true]) { $1 }), session("chief-gone", "idle", under("worker", "gone")),
        // Its manager is there, and no Chief.
        session("helped", "idle", under("worker", "rests")), session("rests"),
        // The same names on another machine: that Chief is another.
        session("chief", "idle", chief, host: "mini"), session("worker", "busy", under("worker"), host: "mini"), session("elsewhere", "busy", under("worker", "sub"), host: "mini"),
    ]
}

@Test func everySessionStandsOnceWhateverItsRole() throws {
    let rows = try family(), sections = inbox(rows)
    let places = (sections.pinned + sections.chiefs + sections.workers.values.flatMap { $0 } + sections.rest + sections.older).map(\.key)
    #expect(places.count == rows.count && Set(places) == Set(rows.map(\.key)), "each once: \(places)")
    #expect(sections.workers.mapValues { Set($0.map(\.key)) } == ["chief": ["worker", "reviewer", "no-role"], "sub": ["subs-own"], "mini/chief": ["mini/worker"]])
    #expect(sections.pinned.map(\.key) == ["pinned"], "under Pinned only")
    #expect(Set(sections.chiefs.map(\.key)) == ["chief", "sub", "mini/chief"], "a Chief under a Chief has a card of its own")
    #expect(Set(sections.rest.map(\.key)) == ["chief-gone", "helped", "rests", "mini/elsewhere"])
    // Which says whose it is.
    func under(_ key: String) -> String? { rows.first { $0.key == key }?.chief(among: rows)?.key }
    #expect(under("sub") == "chief" && under("pinned") == "chief" && under("mini/worker") == "mini/chief")
    #expect(under("chief-gone") == nil && under("helped") == nil && under("chief") == nil && under("mini/elsewhere") == nil)
    // With every Chief opened, no row twice; and the same in the sidebar's blocks and the switcher.
    let open = Set(rows.map(\.key))
    for apart in [true, false] {
        let drawn = InboxCardRow.rows(sections.pinned + sections.chiefs + sections.rest, on: "all", workers: sections.workers, opened: open, apart: apart).map(\.id)
        #expect(Set(drawn).count == drawn.count && open.isSubset(of: drawn))
    }
    let block = SessionOrdering.Section(id: "orbit", rows: rows), shown = InboxCardRow.sessions([block], opened: open, open: nil).map(\.key)
    #expect(shown.count == rows.count && Set(shown) == open)
    #expect(block.families.workers.mapValues { $0.map(\.key) } == sections.workers.mapValues { $0.map(\.key) })
    let placed = SessionOrdering.placed(rows).rows.map(\.key)
    #expect(placed.count == rows.count && Set(placed) == open)
}

@Test func narrowedToASpaceItsChiefsHaveTheirOwnFromAnywhere() throws {
    let rows = try family(), here = rows.filter { ["chief", "reviewer", "subs-own"].contains($0.key) }
    let sections = InboxSections(rows: here, among: rows, reviews: [], hostsOnline: 1, hostsTotal: 1, narrow: true)
    #expect(sections.chiefs.map(\.key) == ["chief"] && Set(sections.workers["chief"]?.map(\.key) ?? []) == ["worker", "reviewer", "no-role"] && sections.workers.count == 1)
    #expect(sections.rest.map(\.key) == ["subs-own"], "its Chief is in another Space")
    #expect(sections.pinned.isEmpty)
}

@Test func aSpacesFirstFewNeverFold() throws {
    func one(_ uid: String, _ yours: Double) throws -> SessionRow {
        try session(uid, "idle", ["activity": yours, "createdAt": noon - 9 * day, "reply": ["role": "user", "text": "x", "at": yours * 1000, "userAt": yours * 1000]])
    }
    // Everything newer is in another Space.
    let others = try (0..<8).map { try one("o\($0)", noon - Double($0)) }, here = try (0..<7).map { try one("h\($0)", noon - 5 * day - Double($0)) }
    #expect(inbox(here, older: OlderFold(here, now: noon)).rest.map(\.key) == ["h0", "h1", "h2", "h3", "h4"])
    #expect(inbox(here, older: OlderFold(here, now: noon)).older.map(\.key) == ["h5", "h6"])
    #expect(inbox(others + here, older: OlderFold(others + here, now: noon)).older.count == 7, "over all of them, the first five are others")
}

@Test func theNumbersCountTheRowsTheSidebarShows() throws {
    let team = try (10..<14).map { try session("w\($0)", "busy", worker) }
    let blocks = try [SessionOrdering.Section(id: "orbit", rows: [session("chief", "idle", chief)] + team), SessionOrdering.Section(id: "atlas", rows: [session("a")])]
    #expect(InboxCardRow.sessions(blocks, opened: [], open: nil).map(\.key) == ["chief", "a"])
    #expect(InboxCardRow.sessions(blocks, opened: [], open: "w12").map(\.key) == ["chief", "w12", "a"], "the open one stands there under a closed Chief")
    #expect(InboxCardRow.sessions(blocks, opened: ["chief"], open: "w12").map(\.key) == ["chief", "w10", "w11", "w12", "w13", "a"])
}

@MainActor @Test func nothingComesInOverTheListUnderAFinger() throws {
    let still = UnderFinger<InboxSections>(), drawn = inbox(try [session("a")])
    #expect(still.lets("ask:b"), "no finger")
    still.press(drawn, over: ["ask:a"], came: 10, now: 10)
    #expect(still.lets("ask:a") && !still.lets("ask:b"), "what was there stays, what's new waits")
    still.lift(now: 12)
    #expect(still.lets("ask:b"), "the finger is up")
    still.press(drawn, over: ["ask:a"], came: 13, now: 13)
    #expect(!still.lets("ask:b"))
    still.letGo()
    #expect(still.lets("ask:b"), "the page went away meanwhile")
}

@MainActor @Test func aTapThatWasOnItsWayAsARequestMovedTheRowsOpensNothing() {
    let moves = RowMoves()
    func tap(_ came: TimeInterval, heard: TimeInterval? = nil, up: TimeInterval = 0.08) -> Bool {
        let heard = heard ?? came
        moves.down(came: came, now: heard)
        moves.up(now: heard + up)
        return moves.takes(now: heard + up)
    }
    moves.stands(["a"], now: 100)
    #expect(tap(100.1), "the page has only been opened")
    moves.stands(["a"], now: 101)
    #expect(tap(101.1), "nothing came")
    moves.stands(["b", "a"], now: 110)
    let there = 110 + RowMoves.way
    #expect(!tap(110.05) && !tap(there) && !tap(there + 0.39), "till the rows have stood there for 0.4 s")
    #expect(tap(there + 0.41))
    moves.stands(["a"], now: 120)
    #expect(!tap(120.2), "one that goes moves them too")
    // A finger that came first, heard of late: it was going for what stood there before.
    moves.stands(["c", "a"], now: 130)
    #expect(!tap(129.95, heard: 130.1))
    // Down before it came in, up after: it's on the row it met.
    moves.down(came: 140, now: 140)
    moves.stands(["a"], now: 140.3)
    moves.up(now: 140.3)
    #expect(moves.takes(now: 140.31))
    // One that missed says nothing of the next, nor of VoiceOver's or a key's press.
    moves.stands([], now: 150)
    #expect(!tap(150.1))
    #expect(moves.takes(now: 150.7))
    // A click nobody told of is judged as it comes; another Space's rows weren't moved.
    #expect(!moves.takes(pointer: true, now: 150.7) && moves.takes(pointer: true, now: 150.8))
    moves.stands(["x"], now: 160)
    moves.forget()
    #expect(tap(160.1))
}

/// Its "Yes" comes to stand where a row was: a finger that was going for the row approved a command nobody had read.
@MainActor @Test func anAnswerOfACardThatHasJustComeOverTheListRestsAsTheRowsDo() {
    let moves = RowMoves()
    #expect(moves.answers("a", came: 1), "in no list")
    moves.stands(["a"], now: 100)
    #expect(moves.answers("a", came: 100.1), "it stood there as the page was opened")
    moves.stands(["b", "a"], now: 110)
    for after in [-0.05, 0, 0.45, 0.6, 0.74] { #expect(!moves.answers("b", came: 110 + after), "\(after) s after it came") }
    #expect(moves.answers("b", came: 110.76) && moves.answers("b", came: 111))
    // The one that was there is judged by where it stands (`AnswerStanding`), and so is the next when one is answered.
    #expect(moves.answers("a", came: 110.1))
    moves.stands(["a"], now: 110.3)
    #expect(moves.answers("a", came: 110.4))
    // Gone and back, it comes anew; what comes meanwhile counts for itself alone.
    moves.stands(["b", "a"], now: 120)
    moves.stands(["c", "b", "a"], now: 120.5)
    #expect(!moves.answers("b", came: 120.7) && moves.answers("b", came: 120.8) && !moves.answers("c", came: 121.2) && moves.answers("c", came: 121.3))
    // Another Space's cards came by your own doing.
    moves.stands(["x"], now: 130)
    moves.forget()
    #expect(moves.answers("x", came: 130.1))
}

@Test func whatYouWroteIsRememberedWhenTheHostForgetsIt() throws {
    var times = YourTimes()
    func keep(_ reply: [String: Any]?, sends: Bool = true) throws -> Double {
        times.keep([try session("a", "busy", reply.map { ["reply": $0] } ?? [:], sends: sends)])[0].yourLatest
    }
    #expect(try keep(["role": "assistant", "text": "x", "at": noon * 1000, "userAt": (noon - 50) * 1000]) == noon - 50)
    #expect(try keep(["role": "assistant", "text": "x", "at": noon * 1000]) == noon - 50, "a long answer, a host that starts again")
    #expect(try keep(nil) == noon - 50, "after /clear")
    #expect(try keep(["role": "user", "text": "x", "at": (noon + 5) * 1000], sends: false) == noon + 5, "an older host, while you have the last word")
    #expect(try keep(["role": "assistant", "text": "x", "at": (noon + 9) * 1000], sends: false) == noon + 5, "and once it answered")
    _ = times.keep([])
    #expect(try keep(nil) == 0, "one that has gone is forgotten")
}

@Test func aSessionAnAgentStartsComesInAtTheEnd() throws {
    let yours: [String: Any] = ["reply": ["role": "assistant", "text": "x", "at": noon * 1000, "userAt": (noon - 3000) * 1000], "createdAt": noon - 9000]
    let before = try [session("a", "busy", yours), session("early", "idle", ["createdAt": noon - 500])], new = try session("0-new", "busy", ["createdAt": noon, "reply": ["role": "assistant", "text": "x", "at": noon * 1000]])
    #expect(inbox(before).rest.map(\.key) == ["a", "early"])
    #expect(inbox(before + [new]).rest.map(\.key) == ["a", "early", "0-new"], "never over what's in sight")
    // One you start here is on top at once, and one you write to from then on.
    var times = YourTimes()
    times.start("0-new", at: noon)
    #expect(inbox(times.keep(before + [new])).rest.map(\.key) == ["0-new", "a", "early"])
    let written = try session("early", "idle", ["createdAt": noon - 500, "reply": ["role": "user", "text": "Go on.", "at": noon * 1000, "userAt": noon * 1000]])
    #expect(inbox([before[0], written, new]).rest.map(\.key) == ["early", "a", "0-new"])
    // A terminal says nothing of it, nor does an older host: by when they were opened.
    #expect(inbox(try [before[0], session("shell", "idle", ["agent": NSNull(), "createdAt": noon])]).rest.map(\.key) == ["shell", "a"])
}

@Test func theThreeCountsSayEveryoneOnceAndAreAlwaysThere() throws {
    let rows = try [
        session("chief", "busy", chief), session("w", "busy", worker), session("pin", "busy", ["pinned": true]),
        session("done", "attention"), session("limit", "idle", ["limit": "Resets at 5"]), session("lost", "busy", ["unsent": 1]),
        session("queue", "idle", ["queued": 2]), session("asks", "waiting"), session("rests"),
        session("away", "busy", ["host": ["id": "h", "name": "mini", "online": false]]),
    ]
    let sections = inbox(rows)
    #expect(sections.counts.map(\.standing.title) == ["Working", "Finished", "Held up"])
    #expect(sections.counts.map(\.count) == [3, 1, 3])
    #expect(inbox([rows[3]]).counts == [StandingCount(standing: .working, count: 0), StandingCount(standing: .finished, count: 1), StandingCount(standing: .held, count: 0)], "each in its place")
}

@MainActor @Test func aFilterShowsThoseAndNobodyLeavesItUnderYourEyes() throws {
    let page = SteadyPage()
    let first = inbox(try [session("a", "busy"), session("b", "busy"), session("c")])
    page.choose(.working, of: first)
    #expect(page.pick.map(first.rows(of:))?.map(\.key) == ["a", "b"])
    let next = inbox(try [session("a", "attention"), session("b", "busy"), session("c", "busy")])
    page.join(next.everyone)
    #expect(page.pick.map(next.rows(of:))?.map(\.key) == ["a", "b", "c"], "one that finished stays, one that starts joins")
    page.choose(.working, of: next)
    #expect(page.pick.map(next.rows(of:))?.map(\.key) == ["a", "b", "c"], "pressed again, the one that finished still stands there")
    page.choose(nil, of: next)
    #expect(page.pick == nil, "All")
    page.choose(.working, of: next)
    page.choose(.finished, of: next)
    #expect(page.pick.map(next.rows(of:))?.map(\.key) == ["a"])
    let gone = inbox(try [session("b", "busy"), session("c", "busy")])
    #expect(page.pick.map { FilteredWords($0.standing, shown: gone.rows(of: $0)).spoken } == "Nothing finished", "the last of them closed: it stays chosen, and its heading says so")
}

/// The number is of those that do it now; rows that stayed are said, and "Nothing" is said only where there's no row.
@Test func aFiltersHeadingNeverContradictsItsRows() throws {
    let works = try session("a", "busy"), done = try session("b", "attention"), rests = try session("c")
    #expect(FilteredWords(.working, shown: [works]).spoken == "Working, 1")
    #expect(FilteredWords(.working, shown: [works, done, rests]).spoken == "Working, 1, 2 changed")
    #expect(FilteredWords(.working, shown: [done, rests]).spoken == "Working, 0, 2 changed")
    #expect(FilteredWords(.finished, shown: [done, works]).spoken == "Finished, 1, 1 changed")
    #expect(Standing.allCases.map { FilteredWords($0, shown: []).spoken } == ["Nothing working", "Nothing finished", "Nothing held up"])
}

@Test func whatIsOlderIsSettledAsThePageOpens() throws {
    let then = noon - 3 * day
    func one(_ uid: String, _ status: String = "idle", _ more: [String: Any] = [:], yours: Double = then, sends: Bool = true) throws -> SessionRow {
        try session(uid, status, ["createdAt": then - 5, "reply": ["role": "assistant", "text": "x", "at": (then + 5) * 1000, "userAt": yours * 1000]].merging(more) { $1 }, sends: sends)
    }
    let rows = try [one("old"), one("works", "busy"), one("news", "attention"), one("queue", "idle", ["queued": 1]), one("pin", "idle", ["pinned": true]),
                    one("today", yours: noon - 60), one("answered", "idle", ["reply": ["role": "assistant", "text": "x", "at": (noon - 60) * 1000]], sends: false)]
    #expect(inbox(rows, older: OlderFold(rows, now: noon)).older.isEmpty, "the first five stand there however long ago")
    let recent = try (0..<5).map { try one("r\($0)", yours: noon - 10) }, fold = OlderFold(rows + recent, now: noon)
    #expect(inbox([try session("unread", "idle", ["createdAt": then])] + recent, older: OlderFold([try session("unread", "idle", ["createdAt": then])] + recent, now: noon)).older.isEmpty, "what was said in it isn't read yet")
    #expect(inbox(rows, older: fold).older.map(\.key) == ["old"], "at rest, nothing to say, and a day since you wrote")
    #expect(Set(inbox(rows, older: fold).rest.map(\.key)) == ["works", "news", "queue", "today", "answered"], "an older host doesn't say when you wrote: then its last word counts")
    #expect(inbox(rows, older: fold).pinned.map(\.key) == ["pin"])
    // While it's looked at: one of them starts to work, another comes to rest.
    let later = try [one("old", "busy"), one("works")]
    #expect(inbox(later, older: fold).older.map(\.key) == ["old"] && inbox(later, older: fold).rest.map(\.key) == ["works"])
    // You write to it: it's today's.
    #expect(inbox([try one("old", yours: noon + 5)], older: fold).rest.map(\.key) == ["old"])
}

@MainActor @Test func nothingMovesUnderAFinger() async throws {
    let page = UnderFinger<InboxSections>(rests: .milliseconds(150))
    let before = inbox(try [session("a"), session("b"), session("c")])
    page.touch(before, down: true)
    // One ends, one starts, one begins to work.
    let after = inbox(try [session("b", "busy"), session("c"), session("0-new")])
    var drawn = after.standing(as: page.held)
    #expect(drawn.rest.map(\.key) == ["a", "b", "c"])
    #expect(drawn.rest[1].word == .working, "what a row says is always now")
    #expect(after.counts.first == StandingCount(standing: .working, count: 1))
    try await Task.sleep(for: .milliseconds(400))
    #expect(page.held != nil, "however long the finger rests")
    page.lift()
    #expect(page.held != nil, "and a moment after")
    for _ in 0..<100 where page.held != nil { try await Task.sleep(for: .milliseconds(20)) }
    drawn = after.standing(as: page.held)
    #expect(drawn.rest.map(\.key) == ["0-new", "b", "c"])

    // What you do yourself is there at once.
    #expect(try inbox([session("b"), session("c")]).standing(as: before, closed: ["a"]).rest.map(\.key) == ["b", "c"], "closed")
    let pinned = inbox(try [session("a"), session("b", "idle", ["pinned": true]), session("c")])
    #expect(pinned.standing(as: before).pinned.map(\.key) == ["b"] && pinned.standing(as: before).rest.map(\.key) == ["a", "c"])
}

@Test func aChiefsWorkersAreClosedUntilYouOpenThem() throws {
    let lead = try session("chief", "idle", chief)
    let team = try (10..<29).map { try session("w\($0)", $0 > 25 ? "busy" : $0 == 10 ? "waiting" : "idle", worker) }
    func lines(_ opened: Set<String> = [], open: String? = nil) -> [String] {
        InboxCardRow.rows([lead], on: "chiefs", workers: ["chief": team], opened: opened, open: open).map(\.id)
    }
    #expect(lines() == ["chief", "team:chief"], "also while one asks: it has its card on top")
    #expect(InboxCardRow.team(team, open: false)[0] == "19 workers · 3 working" && InboxCardRow.asking(team) == "1 needs you")
    #expect(lines(["chief"]) == ["chief", "team:chief"] + (10..<29).map { "w\($0)" }, "then all of them, by when they were opened")
    #expect(lines(open: "w20") == ["chief", "team:chief", "w20"], "the one on screen isn't folded away")
    // The sidebar's blocks have the same line.
    let families = SessionOrdering.Section(id: "orbit", rows: [lead] + team).families
    #expect(InboxCardRow.rows(families.sessions, on: "orbit", workers: families.workers).map(\.id) == ["chief", "team:chief"])
}

@Test func aLimitIsSaidOnceAndATurnInMinutes() throws {
    let limited = try session("a", "idle", ["limit": "Session limit · resets at 14:00"])
    #expect(SessionSnippet.showsLimit(limited.dto) && SessionSnippet.line(limited.dto) == "Session limit · resets at 14:00")
    #expect(try !SessionSnippet.showsLimit(session("a", "busy", ["limit": "Session limit"]).dto) && !SessionSnippet.showsLimit(session("a").dto))
    let draft = try session("a", "idle", ["limit": "Session limit", "draft": ["text": "Go on", "at": noon]])
    #expect(!SessionSnippet.showsLimit(draft.dto), "a draft goes first: then the word stays at the row's end")
    #expect([5, 59, 60, 119, 120, 3 * 3600].map { ElapsedWords.working(since: noon - $0, now: noon) } == ["1m", "1m", "1m", "1m", "2m", "3h"])
}

@Test func aBlockStandsStillUnderAFingerToo() throws {
    let a = try session("a"), b = try session("b"), new = try session("0")
    typealias Block = SessionOrdering.Section
    let held = [Block(id: "x", rows: [a]), Block(id: "y", rows: [b])]
    #expect(Block.standing([Block(id: "x", rows: [new]), Block(id: "y", rows: [try session("b", "busy")])], as: held).map { $0.rows.map(\.key) } == [["a"], ["b"]])
    #expect(Block.standing([Block(id: "y", rows: [b])], as: held, closed: ["a"]).map { $0.rows.map(\.key) } == [[], ["b"]])
    #expect(Block.standing(held.reversed(), as: held).map(\.id) == ["y", "x"], "a block you moved")
}

@Test func aRowIsDraggedAmongItsOwn() throws {
    let rows = try [session("a"), session("b"), session("p", "idle", ["pinned": true]), session("chief", "idle", chief), session("w", "idle", worker)]
    #expect(SessionOrdering.arranged(with: "a", in: rows, order: .manual).map(\.key) == ["a", "b"])
    #expect(SessionOrdering.arranged(with: "a", in: rows, order: .yours).isEmpty, "the rest go by what Settings asks")
    #expect(SessionOrdering.arranged(with: "p", in: rows, order: .yours).map(\.key) == ["p"])
    #expect(SessionOrdering.arranged(with: "w", in: rows, order: .manual).isEmpty, "a worker's place is its Chief's")
    // Let go anywhere, it lands among its own.
    let lines = ["p", "chief", "w", "team:chief", "a", "b"]
    #expect(SessionOrdering.dropped(lines, from: 5, to: 0, in: rows, order: .manual).map(\.key) == ["b", "a"])
    #expect(SessionOrdering.dropped(lines, from: 4, to: 6, in: rows, order: .manual).map(\.key) == ["b", "a"])
    #expect(SessionOrdering.dropped(lines, from: 2, to: 0, in: rows, order: .manual).isEmpty)
    #expect(SessionOrdering.dropped(lines, from: 0, to: 6, in: rows, order: .manual).isEmpty, "alone in its group")
}
