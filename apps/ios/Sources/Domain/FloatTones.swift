import Foundation

/// A small card that floats over what you read, with an arrow to what it's about (a pull request's): it stands apart from
/// whatever lies behind it by a tone of its own, a line round it and round its arrow, and a shadow (`FloatBackground`).
struct FloatTones: Hashable, Sendable {
    /// Dark: a step lighter than the page, a raised thing and your message. Light: the theme's lightest.
    let ground: String
    /// Round it, against any of those; `strongLine` with Increase Contrast.
    let line: String
    let strongLine: String
    /// The line of a button on it.
    let edge: String
    let text: String
    let muted: String

    static let lift = 1.3
    static let lines = (usual: 1.6, strong: 3.0)
    static let read = 4.5

    /// What may lie behind one.
    static func behind(_ palette: ThemePalette) -> [String] {
        let tones = ReadingTones(palette)
        return [palette.background, palette.surface, palette.raised, tones.raised, tones.bubble, tones.wide.bubble]
    }

    /// `systemFrame`: a Mac draws the card's edge itself, with no line of ours. In light the lightest tone would be the page's own there:
    /// it keeps the raised one.
    init(_ palette: ThemePalette, systemFrame: Bool = false) {
        let dark = palette.isDark, far = dark ? "#ffffff" : "#000000", behind = Self.behind(palette)
        let light = { (color: String) in ThemePalette.luminance(color) }
        // Off the nearest of them: the lightest in dark, the darkest in light, whose other side the line is on.
        let near = (dark ? behind.max { light($0) < light($1) } : behind.min { light($0) < light($1) }) ?? palette.surface
        let step = { (start: String, off: String, least: Double) in
            (0...250).lazy.map { ThemePalette.mix(start, far, Double($0) / 250) }.first { ThemePalette.contrast($0, off) >= least } ?? far
        }
        let lies = dark ? step(near, near, Self.lift) : systemFrame ? palette.raised : [palette.background, palette.surface, palette.raised].max { light($0) < light($1) } ?? palette.surface
        ground = lies
        line = step(dark ? lies : near, near, Self.lines.usual)
        strongLine = step(dark ? lies : near, near, Self.lines.strong)
        edge = step(lies, lies, Self.lines.strong)
        text = step(palette.text, lies, Self.read)
        let words = text
        muted = GreyTones.grey(palette.muted, on: [lies], text: words)
    }
}
