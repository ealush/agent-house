import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

private func session(_ uid: String, status: String = "idle", worker: Bool? = true, active: Double = 0, queued: Int = 0, pinned: Bool = false, host: String = "studio", on machine: [String: Any]? = nil) throws -> SessionRow {
    let dto = try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: [
        "id": "%\(uid)", "uid": uid, "name": uid, "title": uid, "agent": "claude", "statusSource": "hook",
        "project": "orbit", "projectPath": "/p/orbit", "status": status, "command": "node", "queued": queued, "activity": active, "pinned": pinned,
    ].merging(worker.map { ["supervision": $0 ? ["role": "worker", "managedBy": "chief"] : ["role": "chief"]] } ?? [:]) { $1 }.merging(machine.map { ["host": $0] } ?? [:]) { $1 } as [String: Any]))
    return SessionRow(key: uid, host: host, isLocal: true, dto: dto)
}

private func inbox(_ rows: [SessionRow]) -> InboxSections { InboxSections(rows: rows, reviews: [], hostsOnline: 1, hostsTotal: 1, narrow: true) }

@Test func aChiefsWorkersStandUnderItAloneInTheOrderTheyWereOpened() throws {
    let rows = try [
        session("chief", status: "attention", worker: false, active: 900),
        session("d-works", status: "busy", active: 800), session("a-asks", status: "waiting", active: 600),
        session("b-queue", active: 500, queued: 1), session("c-done", status: "attention", active: 400),
        session("pinned", active: 200, pinned: true), session("far", status: "busy", host: "mini"),
    ]
    let sections = inbox(rows)
    #expect(sections.chiefs.map(\.key) == ["chief"])
    #expect(sections.workers["chief"]?.map(\.key) == ["a-asks", "b-queue", "c-done", "d-works"], "whatever they do; opened at once, by their keys")
    #expect(sections.pinned.map(\.key) == ["pinned"], "your hand goes before its Chief")
    #expect(sections.rest.map(\.key) == ["far"], "another host's Chief isn't its own")
    #expect(sections.waiting.map(\.key) == ["a-asks"], "a card on top, and its row where it always is")
    #expect(sections.everyone.count == rows.count && Set(sections.everyone.map(\.key)).count == rows.count, "each session once")
    #expect(rows[2].chief(among: rows)?.key == "chief", "and says whose it is")

    let team = try #require(sections.workers["chief"])
    #expect(InboxCardRow.team(team, open: false) == ["4 workers · 1 working · 1 finished · 1 held up", "4 workers · 1 working · 1 finished", "4 workers · 1 working", "4 workers"], "a request isn't work")
    #expect(InboxCardRow.asking(team) == "1 needs you" && InboxCardRow.asking(team.filter { $0.key != "a-asks" }) == nil)
    #expect(InboxCardRow.team(team, open: true) == ["4 workers"], "their rows say the rest")

    // One whose machine can't be reached is a worker still; whether it works, nobody knows (web/status.ts).
    let away: [String: Any] = ["id": "h-mini", "name": "mini", "online": false], back = away.merging(["online": true]) { $1 }
    func mixed(_ machine: [String: Any]) throws -> String { InboxCardRow.team(try #require(inbox([rows[0], rows[1], session("there", status: "busy", on: machine)]).workers["chief"]), open: false)[0] }
    #expect(try mixed(away) == "2 workers · 1 working" && mixed(back) == "2 workers · 2 working")

    // Narrowed to a Space, a worker that went to another is its Chief's all the same.
    let narrowed = InboxSections(rows: [rows[0], rows[1]], among: rows, reviews: [], hostsOnline: 1, hostsTotal: 1, narrow: true)
    #expect(narrowed.workers["chief"]?.count == 4, "but for the pinned one, which stands among the pinned in its own")
    // And in that other Space, without its Chief, it stands with the rest.
    #expect(inbox([rows[1]]).rest.map(\.key) == ["d-works"])
}

@Test func aChiefWithItsWorkersIsACardOfItsOwn() throws {
    let chief = try session("chief", status: "busy", worker: false), others = try ["p", "q", "r"].map { try session($0, status: "busy", worker: nil) }
    let team = try [session("a", status: "busy"), session("b")], own = CardName(group: "pinned:chief")
    let closed = InboxCardRow.rows([chief] + others, on: "pinned", workers: ["chief": team], apart: true)
    #expect(closed.map(\.id) == ["chief", "team:chief", "gap:chief", "p", "q", "r"], "closed until you open it")
    #expect(closed[0].place == CardPlace(0, of: 2, on: own, joins: true) && closed[1].place == CardPlace(1, of: 2, on: own, line: .none), "nothing parts a Chief from its workers' line")
    #expect(closed.suffix(3).map(\.place) == (0..<3).map { CardPlace($0, of: 3, on: CardName(group: "pinned", part: 1)) }, "the others share one")

    let open = InboxCardRow.rows([others[0], chief, others[1]], on: "pinned", workers: ["chief": team], opened: ["chief"], apart: true)
    #expect(open.map(\.id) == ["p", "gap:p", "chief", "team:chief", "a", "b", "gap:chief", "q"], "where you arranged it")
    #expect(open.filter { $0.part != .gap }.map(\.place.first) == [true, true, false, false, false, true])
    #expect(open.filter { $0.part != .gap }.map(\.place.last) == [true, false, false, false, true, true])
    #expect(open[4].part == .worker(under: chief) && open[4].place.line == .worker)
    #expect(Set(open.filter { $0.part != .gap }.map(\.place.card)).count == 3)
    #expect(Set(open.map(\.id)).count == open.count)

    // Two Chiefs, one under the other; without a worker a card of its own too, or it would split off as the first one starts.
    let second = try session("second", worker: false)
    #expect(InboxCardRow.rows([chief, second], on: "chiefs", workers: ["chief": team, "second": team], apart: true).map(\.id) == ["chief", "team:chief", "gap:chief", "second", "team:second"])
    #expect(InboxCardRow.rows([chief, second], on: "chiefs", workers: [:], apart: true).map(\.id) == ["chief", "gap:chief", "second"])

    // On a page without cards nothing parts them.
    let flat = InboxCardRow.rows([chief, others[0]], on: "x", workers: ["chief": team])
    #expect(flat.map(\.id) == ["chief", "team:chief", "p"] && flat.allSatisfy { $0.place.count == 3 })

    // A Space's notes end its last card, or have one of their own after a Chief's.
    let shared = InboxCardRow.rows(others, on: "x", workers: [:], apart: true, after: 2)
    #expect(shared.map(\.place.last) == [false, false, false])
    #expect((0..<2).map { InboxCardRow.after($0, of: 2, rows: shared, on: "x") } == (3..<5).map { CardPlace($0, of: 5, on: "x") })
    let led = InboxCardRow.rows([chief], on: "x", workers: ["chief": team], apart: true, after: 2)
    #expect(led.map(\.id) == ["chief", "team:chief", "gap:chief"] && led[1].place.last)
    #expect(InboxCardRow.after(1, of: 2, rows: led, on: "x") == CardPlace(1, of: 2, on: CardName(group: "x:after")))
    #expect(InboxCardRow.after(0, of: 1, rows: [], on: "x").first)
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
    #expect(palettes.count == 19)
    for (name, palette) in palettes {
        let tones = CardTones(palette)
        // What bounds a card stands off the page: its fill, or its rim where the page is near white.
        let rimmed = tones.rim != "#00000000"
        let rise = ThemePalette.contrast(rimmed ? tones.rim : tones.card, tones.ground)
        #expect(rise >= (palette.isDark ? CardTones.rise.dark : CardTones.rise.light), "\(name): \(tones.card) on \(tones.ground) is \(rise)")
        #expect(rise < 1.35, "\(name): a card, not a panel of its own (\(rise))")
        #expect(ThemePalette.luminance(tones.card) > ThemePalette.luminance(tones.ground), "\(name): raised, not sunken")
        #expect(ThemePalette.contrast(tones.said, tones.card) >= CardTones.read - 0.01, "\(name): the second line")
        #expect(ThemePalette.contrast(palette.text, tones.card) >= CardTones.read - 0.01, "\(name): the names")
        for words in [tones.asks, tones.limited] {
            #expect(min(ThemePalette.contrast(words, tones.card), ThemePalette.contrast(words, tones.ground)) >= 4.5, "\(name): what a row says in color")
        }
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

@Test func onlyGraphitesLightPageIsNearWhiteUnderRimmedCards() throws {
    let graphite = try #require(BuiltinPalette.named("graphite")), palette = graphite.palette, tones = CardTones(palette)
    #expect(tones.ground == "#f7f7f7" && tones.card == "#ffffff")
    #expect(ThemePalette.contrast(tones.rim, tones.card) >= CardTones.rise.light)
    for ground in [tones.ground, tones.card] {
        for words in [palette.text, tones.said, tones.asks, tones.limited] { #expect(ThemePalette.contrast(words, ground) >= 4.5, "\(words) on \(ground)") }
    }
    // Answers stand on a card, never on the page itself.
    for place in [AnswerTones.Place.card, .asked] {
        let tones = AnswerTones(palette, on: place)
        #expect(ThemePalette.contrast(tones.edge, tones.under) >= CardTones.edges, "an answer's edge on \(tones.under)")
    }
    // No other palette has a rim, and none's ground moved.
    let grounds = [
        "ah dark": "#191a25", "ah light": "#eef0f4", "tokyo-night": "#1a1b26", "catppuccin-mocha": "#1e1e2e",
        "catppuccin-latte": "#eff1f5", "nord": "#2e3440", "dracula": "#282a36", "gruvbox-dark": "#282828",
        "gruvbox-light": "#fbf1c7", "solarized-dark": "#002b36", "solarized-light": "#f3ecda", "one-dark": "#282c34",
        "monokai": "#272822", "github-dark": "#0d1117", "rose-pine": "#191724", "everforest": "#2d353b",
        "kanagawa": "#1f1f28", "graphite-dark": "#0f0f0f",
    ]
    let others = [("ah dark", ThemePalette.dark), ("ah light", .light)] + BuiltinPalette.all.filter { $0.id != "graphite" }.map { ($0.id, $0.palette) }
    #expect(others.count == grounds.count)
    for (name, other) in others {
        let own = CardTones(other)
        #expect(own.ground == grounds[name] && own.rim == "#00000000", "\(name)")
    }
}
