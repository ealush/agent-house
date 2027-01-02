import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

/// A pull request's card stands apart from whatever it opens over, in ah's palettes and in every theme: in dark by its
/// tone and its line, in light, where it's the theme's lightest, by its line. What's on it reads.
@Test func aCardThatFloatsStandsApartInEveryPalette() {
    let palettes = [("ah, dark", ThemePalette.dark), ("ah, light", .light)] + BuiltinPalette.all.map { ($0.name, $0.palette) }
    #expect(palettes.count == 19)
    for (name, palette) in palettes {
        let tones = FloatTones(palette), reading = ReadingTones(palette)
        let behind = [palette.reading, palette.surface, palette.background, palette.raised, reading.bubble, reading.wide.bubble]
        for ground in behind {
            if palette.isDark { #expect(ThemePalette.contrast(tones.ground, ground) >= 1.3, "\(name): the card on \(ground)") }
            #expect(ThemePalette.contrast(tones.line, ground) >= 1.6, "\(name): its line on \(ground)")
            #expect(ThemePalette.contrast(tones.strongLine, ground) >= 3, "\(name): its line with Increase Contrast on \(ground)")
        }
        if !palette.isDark {
            #expect([palette.surface, palette.background, palette.raised].allSatisfy { ThemePalette.luminance($0) <= ThemePalette.luminance(tones.ground) }, "\(name): the lightest")
            #expect(ThemePalette.contrast(tones.line, tones.ground) >= 1.6, "\(name): its line, from inside")
        }
        #expect(ThemePalette.contrast(tones.text, tones.ground) >= 4.5 && ThemePalette.contrast(tones.muted, tones.ground) >= 4.5, "\(name): its words")
        #expect(ThemePalette.contrast(tones.edge, tones.ground) >= 3, "\(name): its button's line")

        // A Mac draws the edge itself: the card is never the page's own tone there, and what's on it reads too.
        let mac = FloatTones(palette, systemFrame: true)
        #expect(mac.ground == (palette.isDark ? tones.ground : palette.raised), "\(name): a Mac's")
        #expect(ThemePalette.contrast(mac.ground, palette.reading) > 1.05, "\(name): a Mac's, off the page")
        #expect(ThemePalette.contrast(mac.text, mac.ground) >= 4.5 && ThemePalette.contrast(mac.muted, mac.ground) >= 4.5, "\(name): its words on a Mac")
        #expect(ThemePalette.contrast(mac.edge, mac.ground) >= 3, "\(name): its button's line on a Mac")
    }
}
