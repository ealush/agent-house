import Foundation

/// What a list drawn as cards is painted with, worked out from any palette by how far each layer
/// must stand from the next, not by a fixed color: a card clearly off the page, and a row's
/// second line that reads on it.
struct CardTones: Hashable, Sendable {
    /// The page under the cards: the palette's own, a little deeper where white has nothing to stand on.
    let ground: String
    let card: String
    /// Behind `code` in what you read on a card.
    let code: String
    /// Between two rows of a card.
    let line: String
    /// Round a card and between its rows while the system asks for more contrast: 3:1 on both sides.
    let edge: String
    /// A row's second line, its time and the like.
    let said: String

    /// How far a card stands from the page: darker themes need more to look the same.
    static let rise = (dark: 1.22, light: 1.13)
    static let small = 1.1
    static let read = 6.0
    static let edges = 3.0

    init(_ palette: ThemePalette) {
        let page = palette.background
        if palette.isDark {
            // Toward the palette's own raised tone, so a card keeps its hue, and past it where that
            // isn't far enough (or isn't lighter at all).
            let lit = ThemePalette.luminance(palette.raised) > ThemePalette.luminance(page)
            let toned = lit ? Self.step(page, toward: palette.raised, from: page, Self.rise.dark) : nil
            ground = page
            card = toned ?? Self.step(lit ? palette.raised : page, toward: palette.text, from: page, Self.rise.dark) ?? palette.raised
        } else {
            card = "#ffffff"
            ground = Self.step(page, toward: "#000000", from: card, Self.rise.light) ?? page
        }
        // Its hue is the raised tone's in dark, the page's in light.
        code = Self.step(card, toward: palette.isDark ? palette.raised : ground, from: card, Self.small) ?? Self.step(card, toward: palette.text, from: card, Self.small) ?? card
        line = palette.isDark ? "#ffffff1f" : "#0000001f"
        edge = Self.step(card, toward: palette.text, from: palette.isDark ? card : ground, Self.edges) ?? palette.text
        said = Self.step(palette.muted, toward: palette.text, from: card, Self.read) ?? palette.text
    }

    static let dark = CardTones(.dark)
    static let light = CardTones(.light)

    /// The first color on the way from one to another that stands `ratio` from `ground`.
    private static func step(_ start: String, toward end: String, from ground: String, _ ratio: Double) -> String? {
        for part in 0...50 {
            let color = ThemePalette.mix(start, end, Double(part) / 50)
            if ThemePalette.contrast(color, ground) >= ratio { return color }
        }
        return nil
    }
}

extension ThemePalette {
    /// WCAG's contrast between two colors, 1 to 21.
    static func contrast(_ a: String, _ b: String) -> Double {
        let light = max(luminance(a), luminance(b)), dark = min(luminance(a), luminance(b))
        return (light + 0.05) / (dark + 0.05)
    }
}
