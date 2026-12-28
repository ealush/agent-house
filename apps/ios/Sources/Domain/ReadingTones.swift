import Foundation

/// What stands on the ground you read or write on (`ThemePalette.reading`: a phone's conversation, a note, New Session),
/// worked out from any palette by how far each thing must stand off it, as `CardTones` does for a
/// list: the palette's own tone where that's far enough, and a step further where it isn't.
struct ReadingTones: Hashable, Sendable {
    /// Your message, and its words: they read on it like the rest of the page.
    let bubble: String
    let words: String
    /// `code` in your message.
    let bubbleCode: String
    /// And its greys: a room's bubble (`ProjectRoom`) lies further off the page than any other.
    let bubbleMuted: String
    let bubbleFaint: String
    /// A quote's card in the box you write in: a step off the box, lighter in dark; its words and its ✕.
    let quote: String
    let quoteWords: String
    let quoteCross: String
    /// What the box says while it's empty; and on a Mac, whose box is glass alone and lies a step nearer the text than `platter`.
    let placeholder: String
    let glassPlaceholder: String
    /// What the Mac's search field says while it's empty: its ground is the sidebar's with `searchGround` of the text on it.
    let searchPlaceholder: String
    /// A small button beside a session's name, and its words: a step off the page, in the room's color as the page is.
    let tag: String
    let tagWords: String
    /// `code`, and what's small and lifted.
    let raised: String
    /// A control in a row of them (the sub-sessions' strip): the palette's own raised tone.
    let chip: String
    /// Blocks of code, and what's set into the page.
    let sunken: String
    /// Another session's message, inside its dashed line.
    let other: String
    /// `code` in it.
    let otherCode: String

    /// As far as a list's card from its page.
    static let bubbles = CardTones.rise
    static let small = 1.1
    static let others = 1.06
    static let read = 7.0
    /// How far the Mac's glass goes from `platter`, toward white in dark and black in light: 5% and 7% as drawn, and a little to spare.
    /// No more than that: in a soft theme what the empty box says would look like words you wrote.
    static func glass(dark: Bool) -> Double { dark ? 0.06 : 0.08 }
    /// The text's part in the Mac's search field while the keyboard is in it, the most it has.
    static let searchGround = 0.09

    init(_ palette: ThemePalette) {
        let page = palette.reading, dark = palette.isDark, far = dark ? "#ffffff" : "#000000"
        let off = { (color: String) in ThemePalette.contrast(color, page) }
        // Lighter than the page in dark, darker in light: what's lifted never goes the other way.
        let lifts = { (color: String) in (ThemePalette.luminance(color) > ThemePalette.luminance(page)) == dark && color != page }
        let lifted = { (own: String, rise: Double) -> String in
            lifts(own) && off(own) >= rise ? own : Self.step(lifts(own) ? own : page, toward: far) { off($0) >= rise }
        }
        if let room = palette.room {
            bubble = Self.bubble(on: page, in: palette, of: room.color, Double(room.bubble) / 100) { ProjectColor.inHue($0, room.hue, room.bubbleHue) }
        } else if dark {
            bubble = lifted(palette.raised, Self.bubbles.dark)
        } else {
            // The lists' ground is the natural one; no darker than it must be, for the links on it.
            let ground = palette.background
            bubble = lifts(ground) && off(ground) >= Self.bubbles.light ? ground : Self.step(page, toward: far) { off($0) >= Self.bubbles.light }
        }
        chip = lifted(palette.raised, Self.small)
        // A light theme's own can stand further off than your message does: `code` in a line stays quieter.
        raised = !dark && off(palette.raised) > off(bubble)
            ? Self.step(page, toward: palette.raised) { off($0) >= Self.small } : chip
        let half = ThemePalette.mix(page, raised, 0.45)
        other = Self.step(half, toward: raised) { off($0) >= Self.others }
        let card = other
        otherCode = Self.step(off(raised) >= off(card) ? raised : card, toward: far) { ThemePalette.contrast($0, card) >= Self.small }
        // Set in: deeper than the page, or lifted where that's as deep as it goes.
        sunken = off(palette.sunken) >= Self.small ? palette.sunken : dark ? raised : lifted(palette.sunken, Self.small)
        let lies = bubble
        let strong = Self.step(palette.text2, toward: palette.text) { ThemePalette.contrast($0, lies) >= Self.read }
        words = ThemePalette.contrast(strong, lies) >= Self.read ? strong : Self.step(palette.text, toward: far) { ThemePalette.contrast($0, lies) >= Self.read }
        bubbleCode = Self.step(lies, toward: dark ? "#000000" : "#ffffff") { ThemePalette.contrast($0, lies) >= Self.small }
        bubbleMuted = GreyTones.grey(palette.muted, on: [lies], text: palette.text)
        bubbleFaint = GreyTones.grey(palette.faint, on: [lies], text: palette.text)
        let box = palette.platter
        let quoted = Self.step(box, toward: palette.text) { ThemePalette.contrast($0, box) >= RequestTones.boxes.least }
        quote = quoted
        quoteWords = GreyTones.grey(palette.text2, on: [quoted], text: palette.text)
        quoteCross = GreyTones.grey(palette.muted, on: [quoted], text: palette.text)
        placeholder = GreyTones.grey(palette.faint, on: [box], text: palette.text)
        // Past the text's own color where that's too soft for the glass (Everforest's).
        let glass = ThemePalette.mix(box, far, Self.glass(dark: dark))
        glassPlaceholder = Self.step(GreyTones.grey(palette.faint, on: [box, glass], text: palette.text), toward: far) { ThemePalette.contrast($0, glass) >= LinkTones.read }
        let field = ThemePalette.mix(palette.background, palette.text, Self.searchGround)
        searchPlaceholder = GreyTones.grey(palette.muted, on: [palette.background, field], text: palette.text)
        let small = Self.step(page, toward: palette.text) { off($0) >= Self.small }
        tag = small
        tagWords = GreyTones.grey(palette.text2, on: [small], text: palette.text)
    }

    /// Your message as the web paints it: so much of a color over the page, and as far off it as that is off the background.
    /// `end`: what's made of it before it's put there.
    static func bubble(on page: String, in palette: ThemePalette, of color: String, _ part: Double, end: (String) -> String = { $0 }) -> String {
        let mine = { ThemePalette.mix($0, color, part) }, off = { ThemePalette.contrast($0, page) }
        let far = max(palette.isDark ? bubbles.dark : bubbles.light, ThemePalette.contrast(mine(palette.background), palette.background), off(mine(page)))
        var tone = end(mine(page))
        for part in 1...100 where off(tone) < far { tone = end(ThemePalette.mix(page, palette.text, Double(part) / 100)) }
        return tone
    }

    /// The first color on the way from one to another that will do; the last where none does.
    private static func step(_ start: String, toward end: String, until enough: (String) -> Bool) -> String {
        (0...250).lazy.map { ThemePalette.mix(start, end, Double($0) / 250) }.first(where: enough) ?? end
    }
}
