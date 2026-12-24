#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

/// A link takes the color measured on the ground the app draws under it (`LinkTones`), on a phone and on
/// anything wider, in every theme; and a chip its fill and its words' color (`ChipTones`).
@MainActor
@Test func aLinkIsMeasuredOnTheGroundThatIsDrawn() {
    func hex(_ color: UIColor, _ palette: ThemePalette, _ idiom: UIUserInterfaceIdiom) -> [Int] {
        var (r, g, b, a) = (CGFloat(0), CGFloat(0), CGFloat(0), CGFloat(0))
        color.resolvedColor(with: UITraitCollection { $0.userInterfaceIdiom = idiom; $0.userInterfaceStyle = palette.isDark ? .dark : .light }).getRed(&r, green: &g, blue: &b, alpha: &a)
        return [r, g, b].map { Int(($0 * 255).rounded()) }
    }
    func percent(_ color: UIColor, _ palette: ThemePalette, _ idiom: UIUserInterfaceIdiom) -> Int {
        Int((color.resolvedColor(with: UITraitCollection { $0.userInterfaceIdiom = idiom; $0.userInterfaceStyle = palette.isDark ? .dark : .light }).cgColor.alpha * 100).rounded())
    }
    func parts(_ hex: String) -> [Int] {
        let value = Int(hex.dropFirst(), radix: 16) ?? -1
        return [value >> 16, value >> 8 & 0xff, value & 0xff]
    }
    for palette in [ThemePalette.dark, .light] + BuiltinPalette.all.map(\.palette) {
        for follows in palette == .dark || palette == .light ? [false, true] : [false] {
            let plain = Theme(palette: palette, followsSystem: follows)
            var reading = plain
            reading.stands = .reading
            let places: [(Theme, UIUserInterfaceIdiom, LinkTones.Ground, Color?)] = [
                (plain, .phone, .lists, plain.background), (plain, .pad, .surface, plain.surface),
                (reading, .phone, .reading, Color(uiColor: UIColor(hex: palette.reading))),
                (reading.inBubble, .phone, .bubble, reading.bubble), (plain.inBubble, .pad, .wideBubble, plain.bubble),
                (reading.inOther, .phone, .other, reading.other), (plain.inOther, .pad, .wideOther, nil),
                (reading.inRequest, .phone, .request, reading.request(\.card)), (plain.inRequest, .pad, .wideRequest, plain.request(\.card)),
                (plain.inBox, .phone, .box, plain.tile), (plain.inBox, .pad, .box, plain.tile),
                (plain.onCard, .phone, .card, plain.cards(\.card)), (plain.onCard, .pad, .card, plain.cards(\.card)),
                (plain.inField, .phone, .field, Color(uiColor: plain.uiPlatter)), (plain.inField, .pad, .field, Color(uiColor: plain.uiPlatter)),
                // Your message on a review's page isn't the box's.
                (plain.inBox.inBubble, .pad, .wideBubble, plain.bubble),
            ]
            // A tag or a box on a card is seen: the tile's own tone is the card's in some themes.
            for idiom in [UIUserInterfaceIdiom.phone, .pad] {
                #expect(hex(UIColor(plain.onCard.tile), palette, idiom) == parts(CardTones(palette).code) && CardTones(palette).code != CardTones(palette).card, "a tile on a card, \(palette.accent)")
            }
            // On a card the greys are the card's, in a list's row too, where nothing else is: not a tag's ground, not a link.
            for idiom in [UIUserInterfaceIdiom.phone, .pad] {
                let greys = { (theme: Theme) in [theme.text2, theme.muted, theme.faint].map { hex(UIColor($0), palette, idiom) } }
                let others = { (theme: Theme) in [UIColor(theme.raised), UIColor(theme.sunken), UIColor(theme.tile), UIColor(theme.text), theme.uiLink].map { hex($0, palette, idiom) } }
                let tones = CardTones(palette), carded = [tones.text2, tones.muted, tones.faint].map(parts)
                #expect(greys(plain.onCard) == carded && greys(plain.inRow) == carded, "a card's greys, \(palette.accent)")
                #expect(greys(plain.inRow.onPage) == greys(plain) && greys(plain.inRow.inOther) == greys(plain.inOther), "off the card, \(palette.accent)")
                let tag = [tones.text2, tones.tagMuted, tones.tagFaint].map(parts)
                #expect(greys(plain.onCard.inTag) == tag && greys(plain.inTag) == greys(plain) && greys(plain.inRow.inTag) == carded, "a tag's words, \(palette.accent)")
                #expect(others(plain.inRow) == others(plain), "a row's greys alone, \(palette.accent)")
            }
            for (theme, idiom, ground, drawn) in places {
                // In a table there: half the theme's set-in tone over it.
                #expect(hex(theme.inTable.uiLink, palette, idiom) == parts(LinkTones.color(on: ground, in: palette, table: true)), "a table, \(ground), \(palette.accent)")
                let set = hex(UIColor(theme.sunken), palette, idiom), under = parts(LinkTones.under(ground, palette)[0])
                #expect(zip(zip(set, under).map { Double($0 + $1) / 2 }, parts(LinkTones.under(ground, palette, table: true)[0])).allSatisfy { abs($0 - Double($1)) <= 1 }, "a table's ground isn't what's drawn, \(ground), \(palette.accent)")
                #expect(hex(theme.uiLink, palette, idiom) == parts(LinkTones.color(on: ground, in: palette)), "\(ground), \(palette.accent)")
                for (shown, table) in [(theme, false), (theme.inTable, true)] {
                    let chip = ChipTones(on: ground, in: palette, table: table), colors = shown.mention
                    #expect(hex(colors.words, palette, idiom) == parts(chip.words), "a chip's words, \(ground), \(palette.accent)")
                    #expect(hex(colors.fill, palette, idiom) == parts(palette.accent) && hex(colors.edge, palette, idiom) == parts(palette.accent), "a chip's tint, \(ground), \(palette.accent)")
                    #expect(percent(colors.fill, palette, idiom) == chip.fill && percent(colors.edge, palette, idiom) == 40, "a chip's fill, \(ground), \(palette.accent)")
                }
                if let drawn { #expect(hex(UIColor(drawn), palette, idiom) == parts(LinkTones.under(ground, palette)[0]), "\(ground) isn't what's drawn, \(palette.accent)") }
            }
        }
    }
}
#endif
