import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// On a phone's conversation nothing fades into the page: your message, code, another session's
// message each stand off the surface, in ah's palettes and in every theme (a request: `RequestTonesTests`).

private let palettes: [(name: String, palette: ThemePalette)] = [("ah, dark", .dark), ("ah, light", .light)] + BuiltinPalette.all.map { ($0.name, $0.palette) }

@Test func whatStandsInAConversationStandsOffItInEveryPalette() {
    #expect(palettes.count == 18)
    for (name, palette) in palettes {
        let tones = ReadingTones(palette), dark = palette.isDark
        let off = { (color: String) in ThemePalette.contrast(color, palette.reading) }
        #expect(off(tones.bubble) >= (dark ? 1.22 : 1.13), "\(name): your message \(off(tones.bubble))")
        #expect(off(tones.chip) >= 1.1 && off(tones.chip) >= off(tones.raised), "\(name): a sub-session's chip")
        // And no less than each stands off the ground of a list.
        #expect(off(tones.bubble) >= ThemePalette.contrast(palette.card, palette.background) - 0.001, "\(name): your message against a list's card")
        #expect(off(tones.other) >= 1.06, "\(name): another session's message \(off(tones.other))")
        #expect(off(tones.raised) >= 1.1 && off(tones.sunken) >= 1.1, "\(name): code \(off(tones.raised)), a block of it \(off(tones.sunken))")
        #expect(ThemePalette.contrast(tones.bubbleCode, tones.bubble) >= 1.1, "\(name): code in your message")
        #expect(ThemePalette.contrast(tones.otherCode, tones.other) >= 1.1, "\(name): code in another session's message")
    }
}

/// The least contrast of greys in your message: on it, in a table there (half a set-in tone deeper), and in a block of code.
private func greys(_ greys: [String], on bubble: String, code: String) -> Double {
    let grounds = [bubble, ThemePalette.mix(bubble, code, 0.5), code]
    return greys.flatMap { grey in grounds.map { ThemePalette.contrast(grey, $0) } }.min() ?? 0
}

@Test func yourMessagesWordsReadOnItInEveryPalette() {
    for (name, palette) in palettes {
        let tones = ReadingTones(palette)
        let words = ThemePalette.contrast(tones.words, tones.bubble), code = ThemePalette.contrast(palette.text, tones.bubbleCode)
        #expect(words >= 7, "\(name): its words \(words)")
        #expect(code >= 4.5, "\(name): code in it \(code)")
        #expect(ThemePalette.contrast(palette.text, tones.otherCode) >= 4.5, "\(name): code in another session's")
        #expect(greys([tones.bubbleMuted, tones.bubbleFaint], on: tones.bubble, code: tones.bubbleCode) >= 4.5, "\(name): greys in it, a table's headings")
    }
}

/// On an iPad and a Mac your message is the phone's wherever they're read on the same page. In a light theme whose
/// surface is darker than the page, the wide page's is that surface, and there it's measured on that: the phone's was 1.00 to 1.06 off it.
@Test func yourMessageStandsOffAWideScreensPageInEveryPalette() {
    for (name, palette) in palettes {
        let tones = ReadingTones(palette), wide = tones.wide, dark = palette.isDark
        let off = ThemePalette.contrast(wide.bubble, palette.surface)
        #expect(off >= (dark ? 1.22 : 1.13) && off >= ThemePalette.contrast(palette.raised, palette.surface), "\(name): your message \(off)")
        #expect((wide.bubble == tones.bubble && wide.words == tones.words) == (palette.surface == palette.reading), "\(name): the phone's own")
        #expect(ThemePalette.contrast(wide.words, wide.bubble) >= 7 && ThemePalette.contrast(palette.text, wide.code) >= 4.5 && ThemePalette.contrast(palette.text, wide.sunken) >= 4.5, "\(name): its words, and code in it")
        #expect(greys([wide.muted, wide.faint], on: wide.bubble, code: wide.sunken) >= 4.5, "\(name): greys in it, a table's headings")
        #expect(ThemePalette.contrast(wide.words, ThemePalette.mix(wide.bubble, wide.sunken, 0.5)) >= 7, "\(name): words in a table in it")
        // Code, and a table's ground half as far, stand off it as they do on a phone at least.
        #expect(ThemePalette.contrast(wide.code, wide.bubble) >= 1.1 && ThemePalette.contrast(wide.sunken, wide.bubble) >= 1.1, "\(name): code in your message, and a block of it")
        #expect([wide.code, wide.sunken].allSatisfy { (ThemePalette.luminance($0) < ThemePalette.luminance(wide.bubble)) == dark }, "\(name): both are set in, away from the words")
        // Among words it's quiet: a block's tone there would be a dark box round each name.
        #expect(ThemePalette.contrast(wide.code, wide.bubble) <= 1.12, "\(name): code among words")
    }
}

/// The box you write in floats over the page. What you write there reads, what it says while it's empty (and the Mac's, on
/// glass, and its search field), and a quote's card, a step off the box: never the darkest thing there.
@Test func whatTheMessageBoxSaysReadsInEveryPalette() {
    for (name, palette) in palettes {
        let tones = ReadingTones(palette), dark = palette.isDark, box = palette.platter
        let glass = ThemePalette.mix(box, dark ? "#ffffff" : "#000000", ReadingTones.glass(dark: dark))
        #expect(ThemePalette.contrast(tones.placeholder, box) >= 4.5, "\(name): the empty box")
        #expect(ThemePalette.contrast(tones.glassPlaceholder, glass) >= 4.5 && ThemePalette.contrast(tones.glassPlaceholder, box) >= 4.5, "\(name): a Mac's, on glass")
        for part in [0.06, ReadingTones.searchGround] {
            #expect(ThemePalette.contrast(tones.searchPlaceholder, ThemePalette.mix(palette.background, palette.text, part)) >= 4.5, "\(name): the Mac's empty search")
        }
        #expect(ThemePalette.contrast(palette.text, box) >= 4.5 && ThemePalette.contrast(palette.text, tones.quote) >= 4.5, "\(name): what you write")
        #expect(ThemePalette.contrast(tones.quote, box) >= 1.14 && (ThemePalette.luminance(tones.quote) > ThemePalette.luminance(box)) == dark, "\(name): a quote")
        #expect(ThemePalette.contrast(tones.quoteWords, tones.quote) >= 4.5 && ThemePalette.contrast(tones.quoteCross, tones.quote) >= 4.5, "\(name): a quote's words")
    }
}

/// Reading never gets darker: in a light palette, the lighter of its two grounds.
@Test func youReadOnTheLighterGroundOfALightPalette() {
    for (name, palette) in palettes {
        let read = ThemePalette.luminance(palette.reading)
        #expect(palette.isDark ? palette.reading == palette.surface : read >= max(ThemePalette.luminance(palette.surface), ThemePalette.luminance(palette.background)), "\(name)")
    }
    let kept = BuiltinPalette.all.filter { $0.palette.reading == $0.palette.background && $0.palette.surface != $0.palette.background }
    #expect(kept.map(\.id) == ["catppuccin-latte", "gruvbox-light", "solarized-light", "graphite"])
    #expect(ThemePalette.light.reading == ThemePalette.light.surface)
}

/// ah's own light bubble is the ground its lists stand on.
@Test func ahsLightBubbleIsTheListsGround() {
    #expect(ReadingTones(.light).bubble == ThemePalette.light.background)
}
