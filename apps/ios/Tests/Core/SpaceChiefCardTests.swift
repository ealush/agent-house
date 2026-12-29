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
private func page(_ change: (String) -> String? = { _ in nil }) throws -> (here: [SessionRow], all: [SessionRow], leading: [SessionRow]) {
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
    let lists = sections(try page())
    #expect(lists.leads.map(\.key) == ["second", "away", "chief"], "the pinned one first")
    #expect(lists.pinned.map(\.key) == ["own-pin"] && lists.chiefs.isEmpty && lists.rest.map(\.key) == ["lone"])
    #expect(lists.workers["chief"]?.map(\.key) == ["a", "b"] && lists.workers["away"]?.map(\.key) == ["c"], "one in another Space brings its own too")
    let every = lists.everyone.map(\.key)
    #expect(every == ["second", "away", "c", "chief", "a", "b", "own-pin", "lone"] && Set(every).count == every.count)
    #expect(lists.listed.map(\.key) == ["own-pin", "lone"], "by Space too, nobody of a card is in the blocks")
}

@Test func overAllSpacesTheInboxIsAsItWas() throws {
    let all = try page().all, lists = InboxSections(rows: all, reviews: [], hostsOnline: 1, hostsTotal: 1, narrow: true)
    #expect(lists.leads.isEmpty && lists.listed == lists.everyone)
    #expect(Set(lists.pinned.map(\.key)) == ["second", "own-pin"] && Set(lists.chiefs.map(\.key)) == ["chief", "away"])
    // A Space with none has no card.
    let none = InboxSections(rows: [all[6]], among: all, leading: [], reviews: [], hostsOnline: 1, hostsTotal: 1, narrow: true)
    #expect(none.leads.isEmpty && none.rest.map(\.key) == ["lone"])
}

@Test func whatOpensOnAChiefsCardStandsUnderItsBox() throws {
    let lists = sections(try page())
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
    let lists = sections(try page())
    #expect(lists.counts.map(\.count) == [4, 2, 0], "the menu counts the Chiefs too, as the web's does")
    #expect(lists.rows(of: StandingPick(.working, among: lists.everyone)).map(\.key) == ["c", "a", "lone"])
    #expect(lists.rows(of: StandingPick(.finished, among: lists.everyone)).map(\.key) == ["b"])
}

@Test func aCardStandsStillWhateverItsChiefDoes() throws {
    let before = sections(try page())
    for status in ["idle", "busy", "attention", "waiting"] {
        let now = sections(try page { _ in status })
        #expect(now.leads.map(\.key) == before.leads.map(\.key) && now.order == before.order, "\(status)")
    }
    // Another Chief that comes while a finger is on the list waits, and one that went stands as it was.
    let (here, all, leading) = try page(), fresh = try session("aaa", "idle", leads)
    let more = InboxSections(rows: here + [fresh], among: all + [fresh], leading: leading + [fresh], reviews: [], hostsOnline: 1, hostsTotal: 1, narrow: true)
    #expect(more.leads.count == 4 && more.standing(as: before).leads.map(\.key) == before.leads.map(\.key))
    let gone = InboxSections(rows: here.filter { $0.key != "chief" }, among: all.filter { $0.key != "chief" }, leading: leading.filter { $0.key != "chief" }, reviews: [], hostsOnline: 1, hostsTotal: 1, narrow: true)
    #expect(gone.standing(as: before).leads.map(\.key) == before.leads.map(\.key))
    #expect(gone.standing(as: before, closed: ["chief"]).leads.map(\.key) == ["second", "away"], "one you closed is gone")
}

@Test func nothingMovesOverTheBoxYouWriteIn() throws {
    let before = sections(try page())
    // Down to the box of the last of the three, with all their workers out.
    func over(_ lists: InboxSections, _ box: String = "box:chief") -> [String] {
        let ids = InboxCardRow.rows(lists.leads, on: "leads", workers: lists.workers, opened: ["second", "away", "chief"], apart: true, boxed: true).map(\.id)
        #expect(Set(ids).count == ids.count, "each once")
        return Array(ids[...(ids.firstIndex(of: box) ?? 0)])
    }
    func now(_ change: ([SessionRow]) throws -> [SessionRow]) throws -> InboxSections {
        let all = try change(try page().all)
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

@Test func aCardIsDraggedAmongItsOwnKind() throws {
    let lists = sections(try page())
    let ids = InboxCardRow.rows(lists.leads, on: "leads", workers: lists.workers, apart: true, boxed: true).map(\.id)
    let from = try #require(ids.firstIndex(of: "chief")), to = try #require(ids.firstIndex(of: "away"))
    let orders = SessionOrdering.dropped(ids, from: from, to: to, in: lists.everyone, order: .yours)
    #expect(orders.sorted { $0.order < $1.order }.map(\.key) == ["chief", "away"])
}
