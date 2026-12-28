import Foundation

/// What the card of whatever waits on your answer is painted with: a card like a list's own, where only the
/// mark by its heading and the filled answer carry the accent. Its answers are `AnswerTones`'. Worked out
/// from any palette by how far each thing must stand off what it lies on.
struct RequestTones: Hashable, Sendable {
    /// A list's card; in a dark conversation, whose ground is lighter, as far off that as a list's is off its own,
    /// and in a project's room of the color of the box under it.
    let card: String
    /// Round the card where nothing else does it: a light conversation is as white as the card. While the
    /// system asks for more contrast, the stronger one, everywhere.
    let line: String
    let strongLine: String
    /// The round "?" by what it wants.
    let mark: String
    /// Under the command it wants to run, and anything else that's code: set in, as deep in a conversation as in a list.
    let box: String
    /// Its quieter words, on the card and on that.
    let text2: String
    let muted: String
    let faint: String

    static let lines = 1.36
    static let boxes = (least: 1.14, most: 1.3)

    /// `reading`: in a phone's conversation; else on a page of lists, or beside a sidebar.
    init(_ palette: ThemePalette, reading: Bool) {
        let dark = palette.isDark, listed = dark && palette.room != nil ? palette.platter : CardTones(palette).card
        let card = dark && reading ? Self.step(listed, toward: palette.text) { ThemePalette.contrast($0, palette.reading) >= CardTones.rise.dark } : listed
        self.card = card
        let off = { (color: String) in ThemePalette.contrast(color, card) }
        line = Self.step(card, toward: palette.text) { off($0) >= Self.lines }
        strongLine = Self.step(card, toward: palette.text) { off($0) >= CardTones.edges }
        mark = Self.step(palette.accent, toward: palette.text) { off($0) >= AnswerTones.reads }
        // The palette's own where that's darker than the card and far enough; in light not so far that it's a slab.
        let own = palette.sunken, deeper = ThemePalette.luminance(own) < ThemePalette.luminance(card)
        let box = deeper && off(own) >= Self.boxes.least && (dark || off(own) <= Self.boxes.most) ? own
            : Self.step(card, toward: dark ? "#000000" : palette.text) { off($0) >= Self.boxes.least }
        self.box = box
        let grey = { (own: String) in GreyTones.grey(own, on: [card, box], text: palette.text) }
        text2 = grey(palette.text2)
        muted = grey(palette.muted)
        faint = grey(palette.faint)
    }

    /// The first color on the way from one to another that will do; the last where none does.
    private static func step(_ start: String, toward end: String, until enough: (String) -> Bool) -> String {
        (0...100).lazy.map { ThemePalette.mix(start, end, Double($0) / 100) }.first(where: enough) ?? end
    }
}
