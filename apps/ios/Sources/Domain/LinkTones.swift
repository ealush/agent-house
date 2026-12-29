import Foundation

/// The color of a link in words: the theme's accent, moved toward its text's color only as far as it
/// takes to read at 4.5:1 on what the words stand on. Where the accent does already, it's the accent.
/// A chip (@file, #session) stands on a tint of its own: `ChipTones`.
enum LinkTones {
    /// What words with a link in them stand on.
    enum Ground: CaseIterable, Sendable {
        /// A phone's conversation or note, your message there, another session's, a request's card.
        case reading, bubble, other, request
        /// A phone's other pages: their ground, the cards on it, and a sheet's.
        case lists
        /// A box on a review's page, and a card there in a phone's layout.
        case box, card
        /// A page beside a sidebar (iPad, Mac), your message there, another session's, a request's card.
        case surface, wideBubble, wideOther, wideRequest
        /// The box you write in: the solid ground under its glass (`Theme.uiPlatter`), and a Mac's, the glass alone.
        case field, glass
    }

    static let read = 4.5
    /// How far it goes at most, in percent. In a review's box about half the way: past that a link
    /// looks like the words around it (Everforest needed 70); Catppuccin Latte needs 51.
    static func most(on ground: Ground) -> Int { ground == .box ? 52 : 100 }

    /// The colors under the words: what the views draw (`ReadingTones`, `CardTones`, `RequestTones`,
    /// `ReviewBox`). `table`: in a table there, which lies half a set-in tone deeper (not a Mac's).
    static func under(_ ground: Ground, _ palette: ThemePalette, table: Bool = false) -> [String] {
        let under = under(ground, palette)
        guard table else { return under }
        let tones = ReadingTones(palette)
        let set = switch ground {
        case .reading: tones.sunken
        case .bubble: tones.bubbleCode
        case .other: tones.otherCode
        case .request: RequestTones(palette, reading: true).box
        case .wideRequest: RequestTones(palette, reading: false).box
        case .card: CardTones(palette).code
        case .wideBubble: tones.wide.sunken
        case .lists, .box, .surface, .wideOther, .field, .glass: palette.sunken
        }
        return under.map { ThemePalette.mix($0, set, 0.5) }
    }

    private static func under(_ ground: Ground, _ palette: ThemePalette) -> [String] {
        switch ground {
        case .reading: [palette.reading]
        case .bubble: [ReadingTones(palette).bubble]
        case .other: [ReadingTones(palette).other]
        case .request: [RequestTones(palette, reading: true).card]
        case .lists: [palette.background, palette.card, palette.surface]
        case .box: [palette.tile]
        case .card: [CardTones(palette).card]
        case .surface: [palette.surface]
        case .wideBubble: [ReadingTones(palette).wide.bubble]
        case .wideOther: [ThemePalette.mix(palette.surface, palette.raised, 0.45)]
        case .wideRequest: [RequestTones(palette, reading: false).card]
        case .field: [palette.platter]
        // As the system draws it over the page, measured in every theme (`ChipTonesTests`): lighter than
        // a dark page by about a tenth of white, a light one's own color but never lighter than #f0f0f0.
        case .glass: palette.isDark ? [ThemePalette.mix(palette.surface, "#ffffff", 0.1)] : [ThemePalette.mix(palette.surface, "#000000", 0.01), "#f0f0f0"]
        }
    }

    /// The same as they may be painted: what's laid over them, see-through, can come out a step nearer the
    /// words than it works out to (`ChipTones.painted`). A solid color is painted as it is.
    static func painted(_ ground: Ground, _ palette: ThemePalette, table: Bool = false) -> [String] {
        let under = under(ground, palette, table: table)
        let laid = switch ground {
        case .wideOther, .glass: true
        case .reading, .bubble, .other, .request, .wideRequest, .lists, .box, .card, .surface, .wideBubble, .field: table
        }
        return laid ? under.map { ChipTones.painted($0, dark: palette.isDark) } : under
    }

    static func color(on ground: Ground, in palette: ThemePalette, table: Bool = false) -> String {
        let under = painted(ground, palette, table: table)
        // In whole percent, as the web's.
        let far = { (percent: Int) in ThemePalette.mix(palette.accent, palette.text, Double(percent) / 100) }
        let most = most(on: ground)
        return (0...most).lazy.map(far).first { color in under.allSatisfy { ThemePalette.contrast(color, $0) >= read } } ?? far(most)
    }
}
