import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// A chip's words read on its fill, whatever it stands on, in ah's palettes and in every theme.

private let palettes: [(id: String, palette: ThemePalette)] = [("ah-dark", .dark), ("ah-light", .light)] + BuiltinPalette.all.map { ($0.id, $0.palette) }

@Test func aChipReadsOnItsFillOnEveryGroundInEveryPalette() {
    #expect(palettes.count == 19)
    for (id, palette) in palettes {
        for ground in LinkTones.Ground.allCases {
            for table in [false, true] {
                let chip = ChipTones(on: ground, in: palette, table: table)
                // As it may be drawn: a step beside what the fill works out to.
                let read = { (words: String, fill: Int) in
                    LinkTones.under(ground, palette, table: table).map { ThemePalette.contrast(words, ChipTones.painted(ThemePalette.mix($0, palette.accent, Double(fill) / 100), dark: palette.isDark)) }.min() ?? 0
                }
                let place = "\(id), \(ground)\(table ? ", in a table" : "")"
                #expect(read(chip.words, chip.fill) >= 4.5, "\(place): \(read(chip.words, chip.fill))")
                #expect((ChipTones.least...ChipTones.most).contains(chip.fill), "\(place)")
                if chip.words == palette.accent {
                    // No fainter than it must be.
                    #expect(chip.fill == ChipTones.most || read(palette.accent, chip.fill + 1) < 4.5, "\(place): \(chip.fill)")
                } else {
                    // The words move only where the faintest fill isn't enough, and no further than that takes.
                    #expect(chip.fill == ChipTones.least && read(palette.accent, chip.fill) < 4.5, "\(place)")
                    let far = far(chip.words, palette)
                    #expect(read(ThemePalette.mix(palette.accent, palette.text, Double(far - 1) / 100), chip.fill) < 4.5, "\(place): \(far)")
                }
            }
        }
    }
}

private func far(_ words: String, _ palette: ThemePalette) -> Int {
    (0...100).first { ThemePalette.mix(palette.accent, palette.text, Double($0) / 100) == words } ?? 100
}

@Test func aFillMayBePaintedAStepNearerTheWords() {
    #expect(ChipTones.painted("#2a2c3e", dark: true) == "#2b2d3f")
    #expect(ChipTones.painted("#ebe1b7", dark: false) == "#eae0b6")
    #expect(ChipTones.painted("#ff00fe", dark: true) == "#ff01ff" && ChipTones.painted("#00ff01", dark: false) == "#00fe00")
}

/// A Mac's composer is the system's glass: what it was drawn as over the page, off a Mac (macOS 27).
/// Graphite's two are calculated, its surface taken toward black by one percent and toward white by ten, and were not measured.
@Test func aChipReadsOnTheGlassAsAMacDrawsIt() {
    let drawn = ["ah-dark": "#343648", "ah-light": "#f0f0f0", "tokyo-night": "#2a2a35", "catppuccin-mocha": "#2c2c3c", "catppuccin-latte": "#e5e7ed", "nord": "#393f4c",
                 "dracula": "#353642", "gruvbox-dark": "#303435", "gruvbox-light": "#f2e6c0", "solarized-dark": "#0d3743", "solarized-light": "#ede7d5", "one-dark": "#343941",
                 "monokai": "#323330", "github-dark": "#151820", "rose-pine": "#333147", "everforest": "#384148", "kanagawa": "#2a2a34", "graphite": "#fcfcfc", "graphite-dark": "#2d2d2d"]
    for (id, palette) in palettes {
        let chip = ChipTones(on: .glass, in: palette), read = ThemePalette.contrast(chip.words, ThemePalette.mix(drawn[id]!, palette.accent, Double(chip.fill) / 100))
        #expect(read >= 4.5, "\(id): \(read)")
        // What it's taken for is close to that.
        let off = LinkTones.under(.glass, palette).map { ThemePalette.contrast($0, drawn[id]!) }.min()!
        #expect(off < 1.12, "\(id): \(off)")
    }
}

/// The web goes by the same rule on grounds of its own: these are the app's numbers.
@Test func howStrongAChipsFillIs() {
    /// "7": the fill; "2 w22": the least, and how far the words go.
    func tones(_ id: String, _ ground: LinkTones.Ground, table: Bool = false) -> String {
        let palette = palettes.first { $0.id == id }!.palette, chip = ChipTones(on: ground, in: palette, table: table)
        return chip.words == palette.accent ? "\(chip.fill)" : "\(chip.fill) w\(far(chip.words, palette))"
    }
    for ground in LinkTones.Ground.allCases { for table in [false, true] { print("chips, \(ground)\(table ? ", in a table" : ""): \(palettes.map { "\($0.id) \(tones($0.id, ground, table: table))" }.joined(separator: ", "))") } }
    let places: [LinkTones.Ground] = [.reading, .surface, .bubble, .wideBubble, .field, .glass]
    #expect(places.map { tones("ah-dark", $0) } == ["12", "12", "2 w1", "2 w1", "6", "2 w11"])
    #expect(places.map { tones("ah-light", $0) } == ["12", "12", "7", "7", "12", "8"])
    #expect(places.map { tones("catppuccin-latte", $0) } == ["4", "2 w10", "2 w20", "2 w60", "2 w10", "2 w11"])
    #expect(places.map { tones("gruvbox-light", $0) } == ["2 w24", "2 w31", "2 w32", "2 w39", "2 w31", "2 w32"])
    #expect(places.map { tones("dracula", $0) } == ["12", "12", "2 w23", "2 w23", "2 w23", "3"])
    #expect(places.map { tones("monokai", $0) } == ["12", "12", "12", "12", "12", "12"])
}
