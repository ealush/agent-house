import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

private func session(_ uid: String, status: String = "idle", worker: Bool = true, active: Double = 0, queued: Int = 0, pinned: Bool = false, host: String = "studio", on machine: [String: Any]? = nil) throws -> SessionRow {
    let dto = try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: [
        "id": "%\(uid)", "uid": uid, "name": uid, "title": uid, "agent": "claude", "statusSource": "hook",
        "project": "orbit", "projectPath": "/p/orbit", "status": status, "command": "node", "queued": queued, "activity": active, "pinned": pinned,
        "supervision": worker ? ["role": "worker", "managedBy": "chief"] : ["role": "chief"],
    ].merging(machine.map { ["host": $0] } ?? [:]) { $1 } as [String: Any]))
    return SessionRow(key: uid, host: host, isLocal: true, dto: dto)
}

private func inbox(_ rows: [SessionRow]) -> InboxSections { InboxSections(rows: rows, reviews: [], hostsOnline: 1, hostsTotal: 1, narrow: true) }

@Test func aChiefsWorkersStandByWhatTheyDo() throws {
    let rows = try [
        session("chief", status: "busy", worker: false),
        session("rests-long", active: 100), session("done-long", status: "attention", active: 200),
        session("works-b", status: "busy", active: 300), session("rests", active: 400),
        session("done", status: "attention", active: 500), session("works-a", status: "busy", active: 600),
        session("asks", status: "waiting", active: 50),
    ]
    let sections = inbox(rows)
    #expect(sections.workers["chief"]?.map(\.key) == ["works-b", "works-a", "done", "done-long", "rests", "rests-long"],
            "at work in the list's own order, then news, then at rest, the latest first")
    #expect(sections.waiting.map(\.key) == ["asks"], "who needs you is on top of the Inbox, not under its Chief")
    #expect(rows.last?.chief(among: rows)?.key == "chief", "and says whose it is")
    #expect(try session("far", host: "mini").chief(among: rows) == nil, "another host's Chief isn't its own")
    let moved = try inbox([rows[0], rows[1], session("done-long", status: "busy")])
    #expect(sections.order != moved.order, "a worker that moves among them is a move the list animates")
}

@Test func aChiefsWorkersAreCountedOneWay() throws {
    let rows = try [
        session("chief", status: "attention", worker: false, active: 900),
        session("works-a", status: "busy", active: 800), session("works-b", status: "busy", active: 700),
        session("asks", status: "waiting", active: 600), session("queue", active: 500, queued: 1),
        session("done", status: "attention", active: 400), session("rests", active: 300),
        session("pinned", active: 200, pinned: true), session("far", status: "busy", host: "mini"),
    ]
    let sections = inbox(rows)
    #expect(sections.running.map(\.key) == ["works-a", "works-b", "far"], "at work while their Chief rests: rows of their own")
    let team = try #require(sections.teams["chief"])
    #expect(team.map(\.key) == ["works-a", "works-b", "asks", "done", "queue", "rests", "pinned"],
            "all of them, wherever each is listed: at work, then with news, then at rest; another host's isn't its own")
    #expect(Set(team.map(\.key)) == Set(SpacePortalLogic.workersOf(rows, chiefUid: "chief", host: "studio").map(\.key)), "the ones its Space's page and its session count")
    #expect(sections.workers["chief"]?.map(\.key) == ["done", "rests"], "folded under it: only those with no row of their own")
    #expect(sections.listed.isDisjoint(with: ["done", "rests"]) && sections.listed.isSuperset(of: ["works-a", "works-b", "asks", "queue", "pinned"]))

    #expect(team.atWork == 2, "a request, a queue or news isn't work")

    // One whose machine can't be reached is a worker still; whether it works, nobody knows (web/status.ts).
    let away: [String: Any] = ["id": "h-mini", "name": "mini", "online": false], back = away.merging(["online": true]) { $1 }
    func mixed(_ machine: [String: Any]) throws -> [SessionRow] { try #require(inbox([rows[0], rows[1], session("there", status: "busy", on: machine)]).teams["chief"]) }
    #expect(try mixed(away).count == 2 && mixed(away).atWork == 1)
    #expect(try mixed(back).count == 2 && mixed(back).atWork == 2)

    // Narrowed to a Space, a worker that went to another is its Chief's all the same.
    let narrowed = InboxSections(rows: [rows[0], rows[1]], among: rows, reviews: [], hostsOnline: 1, hostsTotal: 1, narrow: true)
    #expect(narrowed.teams["chief"]?.count == 7 && narrowed.running.map(\.key) == ["works-a"])

    // A card that has a session twice, on its own and under its Chief, tells the two apart.
    let both = InboxCardRow.rows([rows[0], rows[1]], on: "working", workers: ["chief": [rows[1], rows[6]]], listed: ["works-a"], open: ["chief"])
    #expect(both.map(\.id) == ["chief", "team:chief", "chief>works-a", "rests", "works-a"])
}

@Test func aFamilyIsOneCard() throws {
    let chief = try session("chief", status: "busy", worker: false), other = try session("other", status: "busy", worker: false)
    let team = try [session("a", status: "busy"), session("b")]
    let card = CardName(group: "working")
    let closed = InboxCardRow.rows([chief, other], on: "working", workers: ["chief": team], open: [])
    #expect(closed.map(\.id) == ["chief", "team:chief", "other"])
    #expect(closed.map(\.place) == [CardPlace(0, of: 3, on: card, joins: true), CardPlace(1, of: 3, on: card, line: .none), CardPlace(2, of: 3, on: card, line: .words)])

    let open = InboxCardRow.rows([chief, other], on: "working", workers: ["chief": team], open: ["chief"])
    #expect(open.map(\.id) == ["chief", "team:chief", "a", "b", "other"])
    #expect(open.map(\.place.first) == [true, false, false, false, false] && open.map(\.place.last) == [false, false, false, false, true])
    #expect(open.map(\.place.line) == [.none, .none, .worker, .worker, .words], "nothing parts a Chief from its workers' line")
    #expect(open.allSatisfy { $0.place.card == card && $0.place.count == 5 }, "the same card, now of five rows")
    #expect(open[2].part == .worker(under: chief))

    let alone = InboxCardRow.rows([chief], on: "quiet", workers: ["chief": team], open: ["chief"])
    #expect(alone.last?.place == CardPlace(3, of: 4, on: CardName(group: "quiet"), line: .worker) && alone.last?.place.last == true, "the last worker ends the card")
    let more = InboxCardRow.rows([chief], on: "finished", workers: [:], open: [], more: true)
    #expect(more.map(\.place) == [CardPlace(0, of: 2, on: "finished")] && more[0].place.last == false, "\"4 more\" ends the card")
}

@Test func theOpenRequestPartsTheOthersCards() {
    let over = CardName(group: "needs"), under = CardName(group: "needs", part: 1)
    let places = (0..<4).map { CardPlace.waiting($0, of: 4, open: 2, on: "needs") }
    #expect(places[0] == CardPlace(0, of: 2, on: over) && places[1] == CardPlace(1, of: 2, on: over))
    #expect(places[3] == CardPlace(0, of: 1, on: under) && places[3].first && places[3].last)
    #expect((1..<3).map { CardPlace.waiting($0, of: 3, open: 0, on: "needs") } == [CardPlace(0, of: 2, on: under), CardPlace(1, of: 2, on: under)])
    #expect((0..<2).map { CardPlace.waiting($0, of: 2, open: nil, on: "needs") } == [CardPlace(0, of: 2, on: over), CardPlace(1, of: 2, on: over)], "none open: one card")
    #expect(places[0].line == .none && places[1].line == .words, "a line between two rows, none over the first")
}

@Test func aCardStandsOutInEveryPalette() {
    let palettes = [("ah dark", ThemePalette.dark), ("ah light", .light)] + BuiltinPalette.all.map { ($0.name, $0.palette) }
    #expect(palettes.count == 17)
    for (name, palette) in palettes {
        let tones = CardTones(palette)
        let rise = ThemePalette.contrast(tones.card, tones.ground)
        #expect(rise >= (palette.isDark ? CardTones.rise.dark : CardTones.rise.light), "\(name): \(tones.card) on \(tones.ground) is \(rise)")
        #expect(rise < 1.35, "\(name): a card, not a panel of its own (\(rise))")
        #expect(ThemePalette.luminance(tones.card) > ThemePalette.luminance(tones.ground), "\(name): raised, not sunken")
        #expect(ThemePalette.contrast(tones.said, tones.card) >= CardTones.read - 0.01, "\(name): the second line")
        #expect(ThemePalette.contrast(palette.text, tones.card) >= CardTones.read - 0.01, "\(name): the names")
        // `code` in what's read on a card: seen, and never as far off as the card itself is.
        let code = ThemePalette.contrast(tones.code, tones.card)
        #expect(code >= CardTones.small && code < 1.2, "\(name): code \(tones.code) on \(tones.card) is \(code)")
        #expect(ThemePalette.contrast(palette.text, tones.code) >= 4.5, "\(name): words in code")
        #expect(ThemePalette.contrast(tones.said, tones.ground) >= 4.5, "\(name): the headings' counts")
        // Increase Contrast: the edge is seen from the card and from the page.
        #expect(min(ThemePalette.contrast(tones.edge, tones.card), ThemePalette.contrast(tones.edge, tones.ground)) >= CardTones.edges, "\(name): the edge")
    }
    #expect(CardTones.light.ground == ThemePalette.light.background && CardTones.dark.ground == ThemePalette.dark.background, "ah's own pages keep their ground")
}
