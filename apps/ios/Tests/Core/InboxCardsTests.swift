import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

private func session(_ uid: String, status: String = "idle", worker: Bool = true, active: Double = 0, queued: Int = 0, host: String = "studio") throws -> SessionRow {
    let dto = try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: [
        "id": "%\(uid)", "uid": uid, "name": uid, "title": uid, "agent": "claude", "statusSource": "hook",
        "project": "orbit", "projectPath": "/p/orbit", "status": status, "command": "node", "queued": queued, "activity": active,
        "supervision": worker ? ["role": "worker", "managedBy": "chief"] : ["role": "chief"],
    ] as [String: Any]))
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

@Test func aFamilyIsOneCard() throws {
    let chief = try session("chief", status: "busy", worker: false), other = try session("other", status: "busy", worker: false)
    let team = try [session("a", status: "busy"), session("b")]
    let closed = InboxCardRow.rows([chief, other], workers: ["chief": team], open: [])
    #expect(closed.map(\.id) == ["chief", "team:chief", "other"])
    #expect(closed.map(\.place) == [CardPlace(first: true, joins: true), CardPlace(), CardPlace(last: true, line: .words)])

    let open = InboxCardRow.rows([chief, other], workers: ["chief": team], open: ["chief"])
    #expect(open.map(\.id) == ["chief", "team:chief", "a", "b", "other"])
    #expect(open.map(\.place.first) == [true, false, false, false, false] && open.map(\.place.last) == [false, false, false, false, true])
    #expect(open.map(\.place.line) == [.none, .none, .worker, .worker, .words], "nothing parts a Chief from its workers' line")
    #expect(open[2].part == .worker(under: chief))

    let alone = InboxCardRow.rows([chief], workers: ["chief": team], open: ["chief"])
    #expect(alone.last?.place == CardPlace(last: true, line: .worker), "the last worker rounds the card")
    let more = InboxCardRow.rows([chief], workers: [:], open: [], more: true)
    #expect(more.map(\.place) == [CardPlace(first: true)], "\"4 more\" ends the card")
}

@Test func theOpenRequestPartsTheOthersCards() {
    let places = (0..<4).map { CardPlace.waiting($0, of: 4, open: 2) }
    #expect(places[0] == CardPlace(first: true) && places[1] == CardPlace(last: true, line: .words))
    #expect(places[3] == .alone)
    #expect(CardPlace.waiting(1, of: 3, open: 0) == CardPlace(first: true) && CardPlace.waiting(2, of: 3, open: 0) == CardPlace(last: true, line: .words))
    #expect(CardPlace(0, of: 1) == .alone)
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
        #expect(ThemePalette.contrast(tones.said, tones.ground) >= 4.5, "\(name): the headings' counts")
        // Increase Contrast: the edge is seen from the card and from the page.
        #expect(min(ThemePalette.contrast(tones.edge, tones.card), ThemePalette.contrast(tones.edge, tones.ground)) >= CardTones.edges, "\(name): the edge")
    }
    #expect(CardTones.light.ground == ThemePalette.light.background && CardTones.dark.ground == ThemePalette.dark.background, "ah's own pages keep their ground")
}
