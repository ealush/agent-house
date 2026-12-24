import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// On a phone's conversation nothing fades into the page: your message, code, another session's
// message and a request each stand off the surface, in ah's palettes and in every theme.

private let palettes: [(name: String, palette: ThemePalette)] = [("ah, dark", .dark), ("ah, light", .light)] + BuiltinPalette.all.map { ($0.name, $0.palette) }

@Test func whatStandsInAConversationStandsOffItInEveryPalette() {
    #expect(palettes.count == 17)
    for (name, palette) in palettes {
        let tones = ReadingTones(palette), dark = palette.isDark
        let off = { (color: String) in ThemePalette.contrast(color, palette.reading) }
        #expect(off(tones.bubble) >= (dark ? 1.22 : 1.13), "\(name): your message \(off(tones.bubble))")
        #expect(off(tones.request) >= (dark ? 1.19 : 1.11), "\(name): a request \(off(tones.request))")
        #expect(ThemePalette.contrast(tones.requestCode, tones.request) >= 1.1, "\(name): a command on a request's card")
        #expect(off(tones.chip) >= 1.1 && off(tones.chip) >= off(tones.raised), "\(name): a sub-session's chip")
        // And no less than each stands off the ground of a list.
        #expect(off(tones.bubble) >= ThemePalette.contrast(palette.card, palette.background) - 0.001, "\(name): your message against a list's card")
        let listed = ThemePalette.mix(palette.surface, palette.brand, dark ? 0.12 : 0.07)
        #expect(off(tones.request) >= ThemePalette.contrast(listed, palette.background), "\(name): a request against the Inbox's")
        #expect(off(tones.other) >= 1.06, "\(name): another session's message \(off(tones.other))")
        #expect(off(tones.raised) >= 1.1 && off(tones.sunken) >= 1.1, "\(name): code \(off(tones.raised)), a block of it \(off(tones.sunken))")
        #expect(ThemePalette.contrast(tones.bubbleCode, tones.bubble) >= 1.1, "\(name): code in your message")
        #expect(ThemePalette.contrast(tones.otherCode, tones.other) >= 1.1, "\(name): code in another session's message")
    }
}

@Test func yourMessagesWordsReadOnItInEveryPalette() {
    for (name, palette) in palettes {
        let tones = ReadingTones(palette)
        let words = ThemePalette.contrast(tones.words, tones.bubble), code = ThemePalette.contrast(palette.text, tones.bubbleCode)
        #expect(words >= 7, "\(name): its words \(words)")
        #expect(code >= 4.5, "\(name): code in it \(code)")
        #expect(ThemePalette.contrast(palette.text, tones.requestCode) >= 4.5, "\(name): a command on a request's card")
        #expect(ThemePalette.contrast(palette.text, tones.otherCode) >= 4.5, "\(name): code in another session's")
    }
}

/// Reading never gets darker: in a light palette, the lighter of its two grounds.
@Test func youReadOnTheLighterGroundOfALightPalette() {
    for (name, palette) in palettes {
        let read = ThemePalette.luminance(palette.reading)
        #expect(palette.isDark ? palette.reading == palette.surface : read >= max(ThemePalette.luminance(palette.surface), ThemePalette.luminance(palette.background)), "\(name)")
    }
    let kept = BuiltinPalette.all.filter { $0.palette.reading == $0.palette.background && $0.palette.surface != $0.palette.background }
    #expect(kept.map(\.id) == ["catppuccin-latte", "gruvbox-light", "solarized-light"])
    #expect(ThemePalette.light.reading == ThemePalette.light.surface)
}

/// ah's own light bubble is the ground its lists stand on.
@Test func ahsLightBubbleIsTheListsGround() {
    #expect(ReadingTones(.light).bubble == ThemePalette.light.background)
}
