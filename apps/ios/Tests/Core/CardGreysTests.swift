import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

/// Small grey words read on the cards a phone's lists are drawn on too: the Inbox's, and every other list's.
@Test func greyWordsReadOnEveryCard() {
    for (id, palette) in [("ah-dark", ThemePalette.dark), ("ah-light", .light)] + BuiltinPalette.all.map({ ($0.id, $0.palette) }) {
        let tones = CardTones(palette)
        for (name, grey, own) in [("text2", tones.text2, palette.text2), ("muted", tones.muted, palette.muted), ("faint", tones.faint, palette.faint)] {
            let grounds = [tones.card, palette.card]
            for ground in grounds {
                #expect(ThemePalette.contrast(grey, ground) >= 4.5, "\(id), \(name) on \(ground): \(ThemePalette.contrast(grey, ground))")
            }
            // One that reads there already is the page's.
            #expect((grey == own) == grounds.allSatisfy { ThemePalette.contrast(own, $0) >= 4.5 }, "\(id), \(name)")
        }
        print("card greys, \(id): muted \(palette.muted) to \(tones.muted), faint \(palette.faint) to \(tones.faint); an iPad's row \((ThemePalette.contrast(tones.faint, palette.raised) * 100).rounded() / 100)")
    }
}

/// Words on a tag there read as well, and it's they that go further, not the card's own greys.
@Test func quietWordsReadOnATagOnACard() {
    for (id, palette) in [("ah-dark", ThemePalette.dark), ("ah-light", .light)] + BuiltinPalette.all.map({ ($0.id, $0.palette) }) {
        let tones = CardTones(palette)
        for (name, grey, own) in [("muted", tones.tagMuted, tones.muted), ("faint", tones.tagFaint, tones.faint)] {
            #expect(ThemePalette.contrast(grey, tones.code) >= 4.5, "\(id), \(name): \(ThemePalette.contrast(grey, tones.code))")
            #expect((grey == own) == (ThemePalette.contrast(own, tones.code) >= 4.5), "\(id), \(name)")
        }
    }
    #expect(CardTones.dark.faint == "#8f91a5" && CardTones.dark.muted == ThemePalette.dark.muted && CardTones.dark.tagFaint != CardTones.dark.faint)
    #expect(CardTones.light.faint == ThemePalette.light.faint)
}
