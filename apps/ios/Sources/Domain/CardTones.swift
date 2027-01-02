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
    /// A hairline that's always round a card, where its fill alone would hardly part it from the page. Else clear.
    let rim: String
    /// A row's second line, its time and the like.
    let said: String

    /// The palette's greys for words, as they read on a card: an Inbox's, and a list's (`ThemePalette.card`).
    /// In a dark theme a card is lighter than the page, and the page's grey reads worse on it.
    let text2: String
    let muted: String
    let faint: String
    /// "Needs you" and a session's limit, as words in a row: the theme's own colors, where they read on a card and on the page.
    let asks: String
    let limited: String
    /// Its quiet words on a tag, which stands another step off the card (`code`). The card's own stay calm.
    let tagMuted: String
    let tagFaint: String

    /// How far a card stands from the page: darker themes need more to look the same.
    static let rise = (dark: 1.22, light: 1.13)
    static let small = 1.1
    static let read = 6.0
    static let edges = 3.0

    /// Graphite's light side stands on its own page, near white, and a hairline bounds its cards: its user wants
    /// no grey ground there.
    static let whitePage = BuiltinPalette.named("graphite")?.palette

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
            ground = palette == Self.whitePage ? page : Self.step(page, toward: "#000000", from: card, Self.rise.light) ?? page
        }
        rim = palette == Self.whitePage ? Self.step(ground, toward: palette.text, from: ground, Self.rise.light) ?? palette.text : "#00000000"
        // Its hue is the raised tone's in dark, the page's in light.
        code = Self.step(card, toward: palette.isDark ? palette.raised : ground, from: card, Self.small) ?? Self.step(card, toward: palette.text, from: card, Self.small) ?? card
        line = palette.isDark ? "#ffffff1f" : "#0000001f"
        edge = Self.step(card, toward: palette.text, from: palette.isDark ? card : ground, Self.edges) ?? palette.text
        let grounds = [card, palette.card]
        text2 = GreyTones.grey(palette.text2, on: grounds, text: palette.text)
        muted = GreyTones.grey(palette.muted, on: grounds, text: palette.text)
        faint = GreyTones.grey(palette.faint, on: grounds, text: palette.text)
        asks = GreyTones.grey(palette.accent, on: grounds + [ground], text: palette.text)
        limited = GreyTones.grey(palette.limited, on: grounds + [ground], text: palette.text)
        tagMuted = GreyTones.grey(muted, on: [code], text: palette.text)
        tagFaint = GreyTones.grey(faint, on: [code], text: palette.text)
        said = Self.step(palette.muted, toward: palette.text, from: card, Self.read) ?? palette.text
    }

    /// Whether the theme's second ink is a step over its grey. In Solarized, dark and light, and in One Dark it's as good as the same.
    var text2IsStronger: Bool { ThemePalette.contrast(text2, card) >= ThemePalette.contrast(muted, card) * 1.2 }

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

/// The Inbox's filter button while a filter is chosen (`FilterButton`), worked out from any palette by the ground it stands
/// on: a phone's under its cards or, `flat`, a wide page's surface.
struct FilterTones: Hashable, Sendable {
    /// As the chosen half of the switch beside it; on a page that's white already, a step darker.
    let on: String
    /// A line round it that's 3:1 on the page: in a light theme its fill alone is hardly another.
    let edge: String

    init(_ palette: ThemePalette, flat: Bool, clear: Bool = false) {
        let cards = CardTones(palette), ground = flat ? palette.surface : cards.ground
        // As far as its icon still reads on it.
        let on = !palette.isDark && !flat ? cards.card : [0.24, 0.2, 0.16, 0.12].lazy.map { ThemePalette.mix(ground, palette.text, palette.isDark ? $0 : $0 / 2) }
            .first { ThemePalette.contrast(palette.text, $0) >= LinkTones.read } ?? ground
        self.on = on
        edge = clear ? palette.text : (0...50).lazy.map { ThemePalette.mix(on, palette.text, Double($0) / 50) }
            .first { ThemePalette.contrast($0, ground) >= CardTones.edges } ?? palette.text
    }
}

extension ThemePalette {
    /// WCAG's contrast between two colors, 1 to 21.
    static func contrast(_ a: String, _ b: String) -> Double {
        let light = max(luminance(a), luminance(b)), dark = min(luminance(a), luminance(b))
        return (light + 0.05) / (dark + 0.05)
    }
}
