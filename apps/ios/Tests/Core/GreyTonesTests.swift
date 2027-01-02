import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// Small grey words read on the page and on the surface, in ah's palettes and in every theme.

@Test func greyWordsReadInEveryTheme() {
    let palettes = [("ah-dark", ThemePalette.dark), ("ah-light", .light)] + BuiltinPalette.all.map { ($0.id, $0.palette) }
    #expect(palettes.count == 19)
    for (id, palette) in palettes {
        for (name, grey) in [("text2", palette.text2), ("muted", palette.muted), ("faint", palette.faint)] {
            for ground in [palette.background, palette.surface] {
                #expect(ThemePalette.contrast(grey, ground) >= 4.5, "\(id), \(name) on \(ground): \(ThemePalette.contrast(grey, ground))")
            }
        }
        print("greys, \(id): \(palette.muted) \([palette.background, palette.surface].map { (ThemePalette.contrast(palette.muted, $0) * 100).rounded() / 100 }), on a phone's card \((ThemePalette.contrast(palette.muted, CardTones(palette).card) * 100).rounded() / 100), your message \((ThemePalette.contrast(palette.muted, ReadingTones(palette).bubble) * 100).rounded() / 100)")
    }
}

/// The same colors as the web's (`readingTones.ts`), so a theme is one theme.
@Test func aThemesGreyIsTheWebs() {
    let greys = ["tokyo-night": "#7881ac", "catppuccin-mocha": "#81869e", "catppuccin-latte": "#64677e", "nord": "#939caf", "dracula": "#8390b7",
                 "gruvbox-dark": "#9a8c7b", "gruvbox-light": "#6f655b", "solarized-dark": "#829090", "solarized-light": "#4e6d72", "one-dark": "#8e939d",
                 "monokai": "#928f80", "github-dark": "#8b949e", "rose-pine": "#87849e", "everforest": "#979e91", "kanagawa": "#89877b", "graphite": "#666666", "graphite-dark": "#9c9c9c"]
    #expect(greys.count == BuiltinPalette.all.count)
    for theme in BuiltinPalette.all {
        #expect(theme.palette.muted == greys[theme.id] && theme.palette.faint == greys[theme.id], "\(theme.id): \(theme.palette.muted), \(theme.palette.faint)")
    }
    #expect(BuiltinPalette.all.first { $0.id == "solarized-light" }?.palette.text2 == "#566c73")
}

/// No further than it takes, and one that reads already stays the theme's own.
@Test func aGreyThatReadsStaysTheThemesOwn() {
    #expect(GreyTones.grey("#8b949e", background: "#0d1117", surface: "#010409", text: "#ffffff") == "#8b949e")
    #expect(GreyTones.grey("#808080", background: "#808080", surface: "#808080", text: "#818181") == "#818181", "text that doesn't read either is as far as it goes")
}

/// The filter button while it filters, on a phone's ground and on a wide page: its icon reads, and nobody misses that it's on.
@Test func aChosenFilterIsSeenInEveryTheme() {
    let palettes = [("ah-dark", ThemePalette.dark), ("ah-light", .light)] + BuiltinPalette.all.map { ($0.id, $0.palette) }
    #expect(palettes.count == 19)
    for (id, palette) in palettes {
        for flat in [false, true] {
            let page = flat ? palette.surface : CardTones(palette).ground, tones = FilterTones(palette, flat: flat), clear = FilterTones(palette, flat: flat, clear: true)
            #expect(ThemePalette.contrast(palette.text, tones.on) >= 4.5, "\(id), \(flat ? "wide" : "phone"): its icon")
            #expect(ThemePalette.contrast(tones.edge, page) >= 3, "\(id), \(flat ? "wide" : "phone"): its line \(tones.edge) on \(page)")
            #expect(ThemePalette.contrast(clear.edge, page) >= 4.5, "\(id), more contrast")
        }
    }
}
