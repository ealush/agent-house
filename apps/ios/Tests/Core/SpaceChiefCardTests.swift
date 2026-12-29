import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// A Chief stands once on its Space's page: on a card with its box and its workers, and in none of the lists.

private func session(_ uid: String, _ status: String = "idle", _ more: [String: Any] = [:]) throws -> SessionRow {
    var object: [String: Any] = [
        "id": "%\(uid)", "uid": uid, "name": uid, "title": uid, "agent": "claude", "statusSource": "hook",
        "project": "orbit", "projectPath": "/p/orbit", "status": status, "command": "node", "queued": 0, "createdAt": 100, "activity": 100,
    ]
    object.merge(more) { $1 }
    return SessionRow(key: uid, host: "studio", isLocal: true, dto: try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: object)))
}

private var leads: [String: Any] { ["supervision": ["role": "chief"]] }
private func under(_ chief: String) -> [String: Any] { ["supervision": ["role": "worker", "managedBy": chief]] }

/// A Space with two Chiefs, one pinned, and a third whose own session is in another Space.
private func spacePage(_ change: (String) -> String? = { _ in nil }) throws -> (here: [SessionRow], all: [SessionRow], leading: [SessionRow]) {
    func one(_ uid: String, _ status: String, _ more: [String: Any] = [:]) throws -> SessionRow { try session(uid, change(uid) ?? status, more) }
    let here = try [
        one("chief", "busy", leads), one("a", "busy", under("chief")), one("b", "attention", under("chief")),
        one("second", "idle", leads.merging(["pinned": true]) { $1 }), one("own-pin", "idle", ["pinned": true]),
        one("c", "busy", under("away")), one("lone", "busy"),
    ]
    let away = try one("away", "attention", leads)
    return (here, here + [away], [here[0], here[3], away])
}

private func sections(_ page: (here: [SessionRow], all: [SessionRow], leading: [SessionRow])) -> InboxSections {
    InboxSections(rows: page.here, among: page.all, leading: page.leading, reviews: [], hostsOnline: 1, hostsTotal: 1, narrow: true)
}

@Test func aChiefStandsOnceOnItsSpacesPage() throws {
    let lists = sections(try spacePage())
    #expect(lists.leads.map(\.key) == ["second", "away", "chief"], "the pinned one first")
    #expect(lists.pinned.map(\.key) == ["own-pin"] && lists.chiefs.isEmpty && lists.rest.map(\.key) == ["lone"])
    #expect(lists.workers["chief"]?.map(\.key) == ["a", "b"] && lists.workers["away"]?.map(\.key) == ["c"], "one in another Space brings its own too")
    let every = lists.everyone.map(\.key)
    #expect(every == ["second", "away", "c", "chief", "a", "b", "own-pin", "lone"] && Set(every).count == every.count)
    #expect(lists.listed.map(\.key) == ["own-pin", "lone"], "by Space too, nobody of a card is in the blocks")
}

@Test func overAllSpacesTheInboxIsAsItWas() throws {
    let all = try spacePage().all, lists = InboxSections(rows: all, reviews: [], hostsOnline: 1, hostsTotal: 1, narrow: true)
    #expect(lists.leads.isEmpty && lists.listed == lists.everyone)
    #expect(Set(lists.pinned.map(\.key)) == ["second", "own-pin"] && Set(lists.chiefs.map(\.key)) == ["chief", "away"])
    // A Space with none has no card.
    let none = InboxSections(rows: [all[6]], among: all, leading: [], reviews: [], hostsOnline: 1, hostsTotal: 1, narrow: true)
    #expect(none.leads.isEmpty && none.rest.map(\.key) == ["lone"])
}

@Test func whatOpensOnAChiefsCardStandsUnderItsBox() throws {
    let lists = sections(try spacePage())
    func rows(_ opened: Set<String> = [], adopts: Bool = false, workers: Bool = true) -> [InboxCardRow] {
        InboxCardRow.rows(lists.leads, on: "leads", workers: workers ? lists.workers : [:], opened: opened, apart: true, boxed: true, adopts: adopts)
    }
    let shut = rows(), open = rows(["chief"])
    #expect(shut.map(\.id) == ["second", "box:second", "gap:second", "away", "box:away", "team:away", "gap:away", "chief", "box:chief", "team:chief"], "no workers, no foot")
    #expect(open.map(\.id) == shut.map(\.id) + ["a", "b"])
    #expect(open.prefix(9).map(\.id) == shut.prefix(9).map(\.id), "all to the box stands as it stood")
    #expect(rows(["chief"], adopts: true).last?.id == "adopt:chief" && rows(adopts: true)[2].id == "adopt:second", "last on its card")
    // One card each, and no line between a Chief, its box and its workers' line.
    let card = open.suffix(5)
    #expect(Set(card.map(\.place.card)).count == 1 && card.map(\.place.index) == Array(0..<5) && card.map(\.place.line) == [.none, .none, .none, .worker, .worker])
    #expect(open.filter(\.isSession).map(\.id) == ["second", "away", "chief", "a", "b"], "what the arrow keys walk")
    // Filtered, its workers are in the list under it.
    #expect(rows(["chief"], workers: false).map(\.id) == ["second", "box:second", "gap:second", "away", "box:away", "gap:away", "chief", "box:chief"])
}

@Test func aFilterShowsTheWorkersAndNotTheCard() throws {
    let lists = sections(try spacePage())
    #expect(lists.counts.map(\.count) == [4, 2, 0], "the menu counts the Chiefs too, as the web's does")
    #expect(lists.rows(of: StandingPick(.working, among: lists.everyone)).map(\.key) == ["c", "a", "lone"])
    #expect(lists.rows(of: StandingPick(.finished, among: lists.everyone)).map(\.key) == ["b"])
}

@Test func aCardStandsStillWhateverItsChiefDoes() throws {
    let before = sections(try spacePage())
    for status in ["idle", "busy", "attention", "waiting"] {
        let now = sections(try spacePage { _ in status })
        #expect(now.leads.map(\.key) == before.leads.map(\.key) && now.order == before.order, "\(status)")
    }
    // Another Chief that comes while a finger is on the list waits, and one that went stands as it was.
    let (here, all, leading) = try spacePage(), fresh = try session("aaa", "idle", leads)
    let more = InboxSections(rows: here + [fresh], among: all + [fresh], leading: leading + [fresh], reviews: [], hostsOnline: 1, hostsTotal: 1, narrow: true)
    #expect(more.leads.count == 4 && more.standing(as: before).leads.map(\.key) == before.leads.map(\.key))
    let gone = InboxSections(rows: here.filter { $0.key != "chief" }, among: all.filter { $0.key != "chief" }, leading: leading.filter { $0.key != "chief" }, reviews: [], hostsOnline: 1, hostsTotal: 1, narrow: true)
    #expect(gone.standing(as: before).leads.map(\.key) == before.leads.map(\.key))
    #expect(gone.standing(as: before, closed: ["chief"]).leads.map(\.key) == ["second", "away"], "one you closed is gone")
}

@Test func nothingMovesOverTheBoxYouWriteIn() throws {
    let before = sections(try spacePage())
    // Down to the box of the last of the three, with all their workers out.
    func over(_ lists: InboxSections, _ box: String = "box:chief") -> [String] {
        let ids = InboxCardRow.rows(lists.leads, on: "leads", workers: lists.workers, opened: ["second", "away", "chief"], apart: true, boxed: true).map(\.id)
        #expect(Set(ids).count == ids.count, "each once")
        return Array(ids[...(ids.firstIndex(of: box) ?? 0)])
    }
    func now(_ change: ([SessionRow]) throws -> [SessionRow]) throws -> InboxSections {
        let all = try change(try spacePage().all)
        return InboxSections(rows: all.filter { $0.key != "away" }, among: all, leading: all.filter(\.isChief), reviews: [], hostsOnline: 1, hostsTotal: 1, narrow: true)
    }
    // A worker each for a Chief over the box, for one that had none, and for this one; a Chief that sorts first; one worker gone.
    let more = try now { try $0.filter { $0.key != "c" } + [session("d", "busy", under("away")), session("e", "busy", under("second")), session("f", "busy", under("chief")), session("aaa", "idle", leads)] }
    #expect(over(more) != over(before))
    let held = more.standing(writingTo: "chief", since: before)
    #expect(over(held) == over(before))
    #expect(held.workers["chief"]?.map(\.key) == ["a", "b", "f"] && held.leads.map(\.key).last == "aaa", "under the box it's as it is now")
    // In the first box nothing is over it, so nothing is held back.
    #expect(more.standing(writingTo: "second", since: before).workers["away"]?.map(\.key) == ["d"])
    // One that went from a card over the box to this one, and one that's a Chief now, stand once.
    let moved = try now { try $0.filter { $0.key != "c" } + [session("c", "busy", under("chief"))] }.standing(writingTo: "chief", since: before)
    #expect(over(moved) == over(before) && moved.workers["chief"]?.map(\.key) == ["a", "b"])
    #expect(over(try now { try $0.filter { $0.key != "c" } + [session("c", "busy", leads)] }.standing(writingTo: "chief", since: before)) == over(before))
    // Done writing, and one you closed: as it is.
    #expect(more.standing(writingTo: nil, since: nil) == more)
    #expect(!over(more.standing(writingTo: "chief", since: before, closed: ["c"])).contains("c"))
}

/// Every row of the page as it's drawn, all teams and "Older" out: the cards', then the lists'.
private func drawn(_ lists: InboxSections) -> [String] {
    func rows(_ of: [SessionRow], _ boxed: Bool = false) -> [String] {
        InboxCardRow.rows(of, on: "x", workers: lists.workers, opened: Set(of.map(\.key)), boxed: boxed).filter(\.isSession).map(\.id)
    }
    return rows(lists.leads, true) + rows(lists.pinned) + rows(lists.chiefs) + rows(lists.rest) + rows(lists.older)
}

private let orbit = InboxProject(host: "studio", name: "Orbit"), atlas = InboxProject(host: "studio", name: "Atlas")

/// You write in the last card's box, and the sessions change: the page as it's drawn then.
@MainActor private func writing(to chief: String = "chief", closed: Set<String> = [], _ change: ([SessionRow]) throws -> [SessionRow]) throws -> (before: InboxSections, now: InboxSections) {
    let page = SteadyPage(), before = sections(try spacePage())
    page.write(to: chief, on: orbit, drawn: page.drawn(before, on: orbit))
    page.close(closed)
    let all = try change(try spacePage().all)
    // The host has forgotten what you closed, and this device with it.
    return (before, page.drawn(InboxSections(rows: all.filter { $0.key != "away" }, among: all, leading: all.filter(\.isChief), reviews: [], hostsOnline: 1, hostsTotal: 1, narrow: true), on: orbit))
}

@MainActor @Test func whileYouWriteEachSessionStandsOnceOnThePage() throws {
    func check(_ what: String, new: Set<String> = [], gone: Set<String> = [], _ change: ([SessionRow]) throws -> [SessionRow]) throws {
        let (before, now) = try writing(change), rows = drawn(now)
        #expect(Set(rows).count == rows.count, "\(what): twice, \(rows)")
        #expect(Set(rows) == Set(drawn(before)).union(new).subtracting(gone), "\(what): \(rows)")
        #expect(rows.prefix { $0 != "chief" } == drawn(before).prefix { $0 != "chief" }, "\(what): over the box all as it was")
    }
    try check("a Chief over the box ends, its worker is nobody's") { try $0.filter { !["away", "c"].contains($0.key) } + [session("c", "busy")] }
    try check("it's a Chief no more") { try $0.filter { $0.key != "second" } + [session("second", "idle", ["pinned": true])] }
    try check("one from the list is a worker of a card over the box") { try $0.filter { $0.key != "lone" } + [session("lone", "busy", under("away"))] }
    try check("a worker over the box goes to this one") { try $0.filter { $0.key != "c" } + [session("c", "busy", under("chief"))] }
    try check("it ends") { $0.filter { $0.key != "c" } }
    try check("one under the box ends", gone: ["a"]) { $0.filter { $0.key != "a" } }
    try check("a new one in the list", new: ["n"]) { try $0 + [session("n")] }
}

@MainActor @Test func aChiefYouCloseWhileYouWriteLeavesItsWorkersOnThePage() throws {
    // Its worker goes to the one you write to; its host doesn't list it any more.
    let (_, now) = try writing(closed: ["away"]) { try $0.filter { !["away", "c"].contains($0.key) } + [session("c", "busy", under("chief"))] }
    #expect(drawn(now) == ["second", "chief", "a", "b", "c", "own-pin", "lone"])
    // To nobody: it's in the list.
    let (_, alone) = try writing(closed: ["away"]) { try $0.filter { !["away", "c"].contains($0.key) } + [session("c", "busy")] }
    #expect(Set(drawn(alone)) == ["second", "chief", "a", "b", "own-pin", "c", "lone"] && !alone.leads.contains { $0.key == "away" })
}

@MainActor @Test func aCardStaysOnTheSpaceYouWroteItsBoxOn() throws {
    let page = SteadyPage(), here = sections(try spacePage()), other = try [session("theirs", "idle", leads), session("x", "busy", under("theirs"))]
    page.write(to: "chief", on: orbit, drawn: here)
    let there = InboxSections(rows: other, among: other, leading: [other[0]], reviews: [], hostsOnline: 1, hostsTotal: 1, narrow: true)
    #expect(drawn(page.drawn(there, on: atlas)) == ["theirs", "x"])
    // The page is another: back on the first, nothing is held any more.
    page.endWriting()
    #expect(page.writing == nil)
}

@Test func aChiefWhoseChargeIsAnotherSpaceHasNoCardHere() throws {
    let here = try [session("ours", "idle", leads), session("theirs", "idle", leads), session("pinned", "idle", leads.merging(["pinned": true]) { $1 }), session("x", "busy", under("theirs"))]
    let lists = InboxSections(rows: here, among: here, leading: [here[0]], reviews: [], hostsOnline: 1, hostsTotal: 1, narrow: true)
    #expect(lists.leads.map(\.key) == ["ours"])
    #expect(lists.pinned.map(\.key) == ["pinned"] && lists.chiefs.map(\.key) == ["theirs"] && lists.workers["theirs"]?.map(\.key) == ["x"], "in the lists, as any other")
}

/// A pinned one has its own place, and stands under no Chief; filtered, or by Space, nobody of a card is in the lists.
@Test func aWorkerIsOnACardOrInTheLists() throws {
    let pinned = try session("w", "waiting", under("chief").merging(["pinned": true]) { $1 }), here = try [session("chief", "waiting", leads), pinned, session("a", "waiting", under("chief"))]
    let lists = InboxSections(rows: here, among: here, leading: [here[0]], reviews: [], hostsOnline: 1, hostsTotal: 1, narrow: true)
    #expect(drawn(lists) == ["chief", "a", "w"] && lists.listed.map(\.key) == ["w"])
}

@Test func theFiltersHeadingCountsTheChiefOverIt() throws {
    let here = try [session("chief", "busy", leads), session("a", "idle", under("chief"))]
    let lists = InboxSections(rows: here, among: here, leading: [here[0]], reviews: [], hostsOnline: 1, hostsTotal: 1, narrow: true)
    let pick = StandingPick(.working, among: lists.everyone)
    #expect(lists.counts[0].count == 1 && lists.rows(of: pick).isEmpty)
    #expect(FilteredWords(.working, shown: lists.counted(of: pick)).spoken == "Working, 1", "not that nothing works, under a Chief that does")
}

@Test func aCardIsDraggedAmongItsOwnKind() throws {
    let lists = sections(try spacePage())
    let ids = InboxCardRow.rows(lists.leads, on: "leads", workers: lists.workers, apart: true, boxed: true).map(\.id)
    let from = try #require(ids.firstIndex(of: "chief")), to = try #require(ids.firstIndex(of: "away"))
    let orders = SessionOrdering.dropped(ids, from: from, to: to, in: lists.everyone, order: .yours)
    #expect(orders.sorted { $0.order < $1.order }.map(\.key) == ["chief", "away"])
}
