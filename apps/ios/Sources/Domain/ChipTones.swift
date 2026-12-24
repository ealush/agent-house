import Foundation

/// The colors of an @file's, a #session's or a pull request's chip, on what it stands on. Its fill
/// is a tint of the theme's accent, and costs the words on it contrast: so it's the strongest, from
/// `most` down to `least` percent, the accent reads on at 4.5:1. Where the least isn't enough either,
/// the words and the mark before them go toward the text's color, as a link's do (`LinkTones`).
/// Its edge is the accent's, wherever it stands.
struct ChipTones: Hashable, Sendable {
    /// How much of the accent is under the words, in percent.
    let fill: Int
    let words: String

    static let most = 12
    /// Less than this isn't seen.
    static let least = 2

    init(on ground: LinkTones.Ground, in palette: ThemePalette, table: Bool = false) {
        let under = LinkTones.under(ground, palette, table: table)
        let filled = { (fill: Int) in under.map { Self.painted(ThemePalette.mix($0, palette.accent, Double(fill) / 100), dark: palette.isDark) } }
        let reads = { (color: String, grounds: [String]) in grounds.allSatisfy { ThemePalette.contrast(color, $0) >= LinkTones.read } }
        if let fill = (Self.least...Self.most).reversed().first(where: { reads(palette.accent, filled($0)) }) {
            (self.fill, words) = (fill, palette.accent)
        } else {
            let faintest = filled(Self.least)
            let far = { (percent: Int) in ThemePalette.mix(palette.accent, palette.text, Double(percent) / 100) }
            (fill, words) = (Self.least, (0...100).lazy.map(far).first { reads($0, faintest) } ?? palette.text)
        }
    }

    /// The fill as it may be drawn: laid over its ground, so faint a tint can come out a step nearer the
    /// words than it works out to, in red, green and blue. The web allows for the same (`chipTone`).
    static func painted(_ fill: String, dark: Bool) -> String {
        let value = Int(fill.dropFirst(), radix: 16) ?? 0
        return "#" + [16, 8, 0].map { String(format: "%02x", min(255, max(0, (value >> $0 & 255) + (dark ? 1 : -1)))) }.joined()
    }
}
