import Foundation

/// What an answer on a request's card is painted with, found in any palette by how far it must
/// stand from the card, not by a fixed color: an edge you can see and words that read, in ah's own
/// colors as in a host's theme.
struct AnswerTones: Hashable, Sendable {
    /// What the answers stand on: a request's card, that card in a phone's conversation
    /// (`RequestTones`), or (an agent's choices in one) the surface, or the ground a phone's
    /// is read on; or a notice's card.
    enum Place: Hashable, Sendable { case card, asked, surface, reading, notice }

    /// What's under the answers, as one solid color.
    let under: String
    let ground: String
    /// The ground under the pointer, and under a finger or a click. The words read on both.
    let hovered: String
    let pressed: String
    let edge: String
    /// Round every answer while the system asks for more contrast.
    let strong: String
    /// Round the one that's picked, or typed in.
    let picked: String
    /// Under an answer's words: it reads on every ground the answer takes.
    let quiet: String
    /// Round the filled answer: its own color, or a step further off the card where that stands too near.
    let filledEdge: String
    /// In an empty field, which stands on what's under the answers.
    let hint: String
    /// The film behind `code`, and how much of it.
    let code: String
    let codeAmount: Double
    /// The filled answer: the theme's accent, stronger where its ink couldn't be read on it. Under the
    /// pointer and pressed it goes further from the ink.
    let filled: String
    let filledHovered: String
    let filledPressed: String

    /// The same as the web's.
    static let rise = 1.36
    static let edges = (dark: 2.47, light: 1.8)
    static let strongEdges = 3.0
    static let reads = 4.5
    /// How far a press is from the ground it's on, at least: on a card near black, a third of the way to it isn't seen.
    static let sinks = 1.1

    init(_ palette: ThemePalette, on place: Place = .card) {
        let under = switch place {
        case .card: RequestTones(palette, reading: false).card
        case .asked: RequestTones(palette, reading: true).card
        case .surface: palette.surface
        case .reading: palette.reading
        case .notice: palette.isDark ? palette.raised : palette.surface
        }
        // On a card an answer is its edge and its words; elsewhere, in dark, it's lifted too.
        let outlined = place != .surface && place != .reading
        let ground = outlined ? under : palette.isDark ? Self.step(under, toward: palette.text) { Self.ratio($0, under) >= Self.rise } : "#ffffff"
        self.under = under
        self.ground = ground
        // `code` lies on a film that lifts it off the ground; where its words would no longer read, on a dark one.
        let film: (color: String, amount: Double) = palette.isDark ? ("#ffffff", 0.08) : ("#000000", 0.08)
        let reads = { (color: String, film: (color: String, amount: Double)) in
            min(Self.ratio(palette.text, color), Self.ratio(palette.text, ThemePalette.mix(color, film.color, film.amount))) >= Self.reads
        }
        let code = palette.isDark && !reads(ground, film) ? ("#000000", 0.25) : film
        self.code = code.0
        codeAmount = code.1
        // The pointer: a step toward the words, or away from them where they'd no longer read. Pressed, it
        // sinks: in dark into the card where it's lifted off it, else deeper than the card.
        let nearer = ThemePalette.mix(ground, palette.text, palette.isDark ? 0.07 : 0.06)
        let hovered = reads(nearer, code) ? nearer : outlined ? ThemePalette.mix(ground, "#000000", 0.12) : ThemePalette.mix(ground, under, 0.4)
        let pressed = !palette.isDark ? ThemePalette.mix(ground, palette.text, 0.12) : outlined ? Self.step(ThemePalette.mix(ground, "#000000", 0.3), toward: "#000000") { Self.ratio($0, ground) >= Self.sinks } : under
        self.hovered = hovered
        self.pressed = pressed
        let edge = Self.step(under, toward: palette.text) { Self.ratio($0, under) >= (outlined ? Self.strongEdges : palette.isDark ? Self.edges.dark : Self.edges.light) }
        self.edge = edge
        // An edge is seen from both its sides.
        let clear = { (color: String) in min(Self.ratio(color, under), Self.ratio(color, ground)) >= Self.strongEdges }
        strong = Self.step(edge, toward: palette.text, until: clear)
        picked = Self.step(palette.accent, toward: palette.text, until: clear)
        quiet = Self.step(palette.text2, toward: palette.text) { color in
            [ground, hovered, pressed].allSatisfy {
                min(Self.ratio(color, $0), Self.ratio(color, ThemePalette.mix($0, code.0, code.1))) >= Self.reads
            }
        }
        hint = Self.step(palette.text2, toward: palette.text) { Self.ratio($0, under) >= Self.reads }
        let away = ThemePalette.luminance(palette.accentInk) > ThemePalette.luminance(palette.accentStrong) ? "#000000" : "#ffffff"
        let filled = Self.step(palette.accentStrong, toward: away) { Self.ratio($0, palette.accentInk) >= Self.reads }
        self.filled = filled
        filledEdge = Self.step(filled, toward: palette.isDark ? "#ffffff" : "#000000") { Self.ratio($0, under) >= Self.strongEdges }
        filledHovered = ThemePalette.mix(filled, away, 0.1)
        filledPressed = ThemePalette.mix(filled, away, 0.22)
    }

    /// What's behind `code` on a ground.
    func behindCode(_ ground: String) -> String { ThemePalette.mix(ground, code, codeAmount) }

    /// WCAG's contrast between two colors, 1 to 21.
    static func ratio(_ a: String, _ b: String) -> Double {
        let light = max(ThemePalette.luminance(a), ThemePalette.luminance(b)), dark = min(ThemePalette.luminance(a), ThemePalette.luminance(b))
        return (light + 0.05) / (dark + 0.05)
    }

    /// The first color on the way from one to another that will do; the last where none does.
    private static func step(_ start: String, toward end: String, until enough: (String) -> Bool) -> String {
        (0...50).lazy.map { ThemePalette.mix(start, end, Double($0) / 50) }.first(where: enough) ?? end
    }
}
