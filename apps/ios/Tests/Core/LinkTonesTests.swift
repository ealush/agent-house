import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// A link among words reads on whatever they stand on, in ah's palettes and in every theme.

private let palettes: [(id: String, palette: ThemePalette)] = [("ah-dark", .dark), ("ah-light", .light)] + BuiltinPalette.all.map { ($0.id, $0.palette) }

@Test func aLinkReadsOnEveryGroundInEveryPalette() {
    #expect(palettes.count == 17)
    for (id, palette) in palettes {
        for ground in LinkTones.Ground.allCases {
            for table in [false, true] {
                let color = LinkTones.color(on: ground, in: palette, table: table)
                let read = { (color: String) in LinkTones.under(ground, palette, table: table).map { ThemePalette.contrast(color, $0) }.min() ?? 0 }
                // A review's box goes about half the way at most: one theme ends just short.
                let short = ground == .box && !table ? ["everforest": 4.35][id] : nil
                #expect(read(color) >= short ?? 4.5, "\(id), \(ground): \(read(color))")
                if short != nil { #expect(read(color) < 4.5 && color == ThemePalette.mix(palette.accent, palette.text, 0.52), "\(id): \(read(color))") }
                // The theme's own wherever that does, and otherwise not a step further than it takes.
                if read(palette.accent) >= 4.5 { #expect(color == palette.accent, "\(id), \(ground)") }
                let percent = (0...100).first { ThemePalette.mix(palette.accent, palette.text, Double($0) / 100) == color } ?? 100
                if percent > 0 { #expect(read(ThemePalette.mix(palette.accent, palette.text, Double(percent - 1) / 100)) < 4.5, "\(id), \(ground): \(percent)") }
            }
        }
    }
}

/// The web goes by the same rule on grounds of its own: these are the app's numbers.
@Test func howFarALinkGoesFromTheAccentToTheText() {
    func percent(_ ground: LinkTones.Ground, table: Bool = false) -> [String: Int] {
        Dictionary(uniqueKeysWithValues: palettes.compactMap { id, palette in
            let color = LinkTones.color(on: ground, in: palette, table: table)
            let far = (0...100).first { ThemePalette.mix(palette.accent, palette.text, Double($0) / 100) == color } ?? 100
            return far > 0 ? (id, far) : nil
        })
    }
    for ground in LinkTones.Ground.allCases { for table in [false, true] { print("links, \(ground)\(table ? ", in a table" : ""): \(percent(ground, table: table).sorted { $0.key < $1.key }.map { "\($0.key) \($0.value)" }.joined(separator: ", "))") } }
    #expect(percent(.reading) == ["gruvbox-light": 21, "solarized-light": 24])
    #expect(percent(.bubble) == ["catppuccin-latte": 13, "gruvbox-light": 30, "solarized-light": 34, "solarized-dark": 23, "dracula": 19, "one-dark": 16])
    #expect(percent(.box) == ["catppuccin-latte": 51, "gruvbox-light": 35, "solarized-light": 34, "solarized-dark": 40, "dracula": 44, "one-dark": 49, "everforest": 52, "nord": 19, "kanagawa": 10, "tokyo-night": 3])
    #expect(percent(.card) == ["gruvbox-light": 12, "solarized-light": 18, "solarized-dark": 27])
    #expect(percent(.wideBubble) == ["catppuccin-latte": 51, "gruvbox-light": 35, "solarized-light": 34, "solarized-dark": 23, "dracula": 19, "one-dark": 16])
}
