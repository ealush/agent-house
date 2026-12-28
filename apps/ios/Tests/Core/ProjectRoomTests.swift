import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// A session's page in its project's color: the same color and the same ground as the web's, and words on it read as
// they do without one, in ah's two palettes and in every theme.

private let palettes: [(id: String, palette: ThemePalette)] = [("ah-dark", .dark), ("ah-light", .light)] + BuiltinPalette.all.map { ($0.id, $0.palette) }
/// Every one, on a phone, and on anything wider in the few themes where that's read on another ground; `ground`: that
/// ground without a room.
private let rooms = palettes.flatMap { own in
    ProjectColor.hues.indices.flatMap { hue in
        (own.palette.reading == own.palette.surface ? [false] : [false, true]).map { wide in
            (name: "\(own.id), color \(hue)\(wide ? ", wide" : "")", own: own.palette, ground: wide ? own.palette.surface : own.palette.reading, room: own.palette.inRoom(hue, wide: wide))
        }
    }
}

/// `packages/protocol/room-cases.json`: what both clients are held to.
private struct RoomCases: Decodable {
    struct Theme: Decodable {
        let colors: [String]
        /// The surface, which a wide conversation is read on; the ground a phone's is; your message on a phone's.
        let rooms: [[String]]
    }
    /// None for the home folder, which is no project.
    let projects: [String: Int?]
    let themes: [String: Theme]

    static func read() throws -> RoomCases {
        let root = (0..<5).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }
        return try JSONDecoder().decode(RoomCases.self, from: Data(contentsOf: root.appendingPathComponent("packages/protocol/room-cases.json")))
    }
}

@Test func aProjectHasTheSameColorInBothClients() throws {
    let cases = try RoomCases.read()
    #expect(cases.projects.count >= 16 && cases.projects["Home"] == .some(nil))
    for (name, hue) in cases.projects { #expect(ProjectColor.hue(of: name) == hue, "\(name)") }
    #expect(Set(cases.themes.keys) == Set(palettes.map(\.id)))
    for (id, palette) in palettes {
        let theme = try #require(cases.themes[id])
        #expect(ProjectColor.hues.indices.map { ProjectColor.color($0, in: palette) } == theme.colors, "\(id)")
    }
}

@Test func aProjectsRoomIsTheSameInBothClients() throws {
    let cases = try RoomCases.read()
    for (id, palette) in palettes {
        let theme = try #require(cases.themes[id])
        for (hue, web) in theme.rooms.enumerated() {
            let room = palette.inRoom(hue)
            let wide = palette.inRoom(hue, wide: true)
            #expect([room.surface, room.reading, ReadingTones(room).bubble] == web, "\(id), color \(hue)")
            #expect(wide.reading == room.surface, "\(id), color \(hue)")
        }
    }
}

@Test func wordsReadInARoomAsTheyDoWithoutOne() {
    #expect(rooms.count > 17 * 7 && rooms.count.isMultiple(of: 7))
    for (name, own, ground, room) in rooms {
        for (what, grey) in [("text2", room.text2), ("muted", room.muted), ("faint", room.faint)] {
            for under in [room.background, room.surface] { #expect(ThemePalette.contrast(grey, under) >= 4.5, "\(name): \(what) on \(under)") }
        }
        // The signs' colors: what read still does, and one that was fainter is hardly fainter.
        let signs: [(String, KeyPath<ThemePalette, String>, Double, Double)] = [
            ("done", \.done, 4.5, 1), ("danger", \.danger, 4.5, 1), ("accent", \.accent, 4.5, 1), ("brand", \.brand, 3, 1),
            ("run", \.run, 4.5, 0.95), ("limited", \.limited, 4.5, 0.95),
        ]
        for (what, sign, least, hardly) in signs {
            let was = ThemePalette.contrast(own[keyPath: sign], ground), now = ThemePalette.contrast(room[keyPath: sign], room.reading)
            #expect(now >= min(least, hardly * was) - 0.001, "\(name): \(what) \(now), was \(was)")
        }
        for on in [LinkTones.Ground.reading, .bubble, .other, .request] {
            for table in [false, true] {
                let link = LinkTones.color(on: on, in: room, table: table)
                #expect(LinkTones.under(on, room, table: table).allSatisfy { ThemePalette.contrast(link, $0) >= 4.5 }, "\(name): a link on \(on)\(table ? ", in a table" : "")")
            }
        }
        let asks = RequestTones(room, reading: true)
        for grey in [asks.text2, asks.muted, asks.faint] {
            #expect(ThemePalette.contrast(grey, asks.card) >= 4.5 && ThemePalette.contrast(grey, asks.box) >= 4.5, "\(name): a request's greys")
        }
    }
}

@Test func whatStandsInARoomStandsOffItAsItDoesWithoutOne() {
    for (name, own, ground, room) in rooms {
        let tones = ReadingTones(room), dark = room.isDark
        let off = { (color: String) in ThemePalette.contrast(color, room.reading) }
        #expect(off(tones.bubble) >= (dark ? 1.22 : 1.13), "\(name): your message \(off(tones.bubble))")
        #expect(off(tones.raised) >= 1.1 && off(tones.sunken) >= 1.1, "\(name): code \(off(tones.raised)), a block of it \(off(tones.sunken))")
        #expect(off(tones.chip) >= 1.1 && off(tones.other) >= 1.06, "\(name): a chip, another session's message")
        #expect(ThemePalette.contrast(tones.bubbleCode, tones.bubble) >= 1.1, "\(name): code in your message")
        // Your words: 7:1, as without a room.
        let words = ThemePalette.contrast(tones.words, tones.bubble)
        #expect(words >= 7, "\(name): your words \(words)")
        #expect(ThemePalette.contrast(room.text, tones.bubbleCode) >= 4.5, "\(name): code in it")
        #expect(ThemePalette.contrast(tones.placeholder, room.platter) >= 4.5 && ThemePalette.contrast(ReadingTones(own).placeholder, own.platter) >= 4.5, "\(name): what the empty box says")
        for (palette, tones) in [(room, tones), (own, ReadingTones(own))] {
            let glass = ThemePalette.mix(palette.platter, dark ? "#ffffff" : "#000000", ReadingTones.glass(dark: dark))
            #expect(ThemePalette.contrast(tones.glassPlaceholder, glass) >= 4.5 && ThemePalette.contrast(tones.glassPlaceholder, palette.platter) >= 4.5, "\(name): and a Mac's, on glass")
            for part in [0.06, ReadingTones.searchGround] {
                #expect(ThemePalette.contrast(tones.searchPlaceholder, ThemePalette.mix(palette.background, palette.text, part)) >= 4.5, "\(name): what the Mac's empty search says")
            }
        }
        // A small button beside the name: a step off the page, and its words read on it.
        #expect(off(tones.tag) >= 1.1 && off(tones.tag) < 1.2 && ThemePalette.contrast(tones.tagWords, tones.tag) >= 4.5, "\(name): Review \(off(tones.tag))")
        for grey in [tones.bubbleMuted, tones.bubbleFaint] { #expect(ThemePalette.contrast(grey, tones.bubble) >= 4.5, "\(name): greys in it") }
        // What you write in the box, in a quote's card there, and what a request says, in the page's own words.
        for under in [room.platter, tones.quote, RequestTones(room, reading: true).card] {
            #expect(ThemePalette.contrast(room.text, under) >= 4.5, "\(name): words on \(under)")
        }
        // The box you write in floats, in the room's color: lighter than a dark room by as much as raised was over the theme's
        // own ground. A quote in it is a step off it, never the darkest thing there; so is a request's card off the room.
        #expect(room.platter != own.platter, "\(name): the box has none of it")
        #expect(ThemePalette.contrast(tones.quote, room.platter) >= 1.14 && (ThemePalette.luminance(tones.quote) > ThemePalette.luminance(room.platter)) == dark, "\(name): a quote")
        #expect(ThemePalette.contrast(tones.quoteWords, tones.quote) >= 4.5 && ThemePalette.contrast(tones.quoteCross, tones.quote) >= 4.5, "\(name): a quote's words")
        if dark {
            #expect(ThemePalette.luminance(room.platter) > ThemePalette.luminance(room.reading), "\(name): the box")
            // Less only where what you write there would read worse for it, and then it's still a box.
            let full = off(room.platter) >= max(1.1, ThemePalette.contrast(own.raised, ground)) - 0.001
            let gave = ThemePalette.contrast(room.text, room.platter) <= ProjectRoom.onTheBox + 0.1 && name.contains("everforest")
            #expect((full || gave) && off(room.platter) >= 1.09, "\(name): the box \(off(room.platter))")
        } else {
            #expect(room.platter == room.surface, "\(name): the box")
        }
    }
}

@Test func aRoomColorsTheGroundAlone() {
    for (name, own, _, room) in rooms {
        #expect(room.background != own.background && room.surface != own.surface, "\(name)")
        #expect([room.raised, room.sunken, room.text, room.run, room.limited, room.accentStrong] == [own.raised, own.sunken, own.text, own.run, own.limited, own.accentStrong], "\(name)")
        #expect(room.terminal == own.terminal, "\(name): its terminal")
    }
}
