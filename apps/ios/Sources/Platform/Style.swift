import SwiftUI
import UIKit

extension UIColor {
    convenience init(hex: String, fallback: UIColor = .label) {
        guard let c = hexComponents(hex) else {
            self.init(cgColor: fallback.cgColor)
            return
        }
        self.init(red: c.r, green: c.g, blue: c.b, alpha: c.a)
    }

    /// A color that follows the window's light/dark appearance between two palettes, made once
    /// per pair. A new one each time was never equal to the last: every pass gave each window
    /// a "new" tint, and UIKit told every view in it, as often as the host's state ticked.
    static func dynamic(dark: String, light: String) -> UIColor {
        HexColors.shared.dynamic(dark: dark, light: light)
    }

    /// The color for a hex string, made once: a theme's colors are asked for by every row
    /// on every pass, and each ask used to read the string's digits and make a color again
    /// (and, following the system, once more each time the color was drawn).
    static func cached(hex: String, fallback: UIColor = .label) -> UIColor {
        HexColors.shared.color(hex) ?? fallback
    }
}

/// Every hex string the app has painted with, and its color. Asked from any thread (a
/// dynamic color resolves where it's drawn), so behind a lock.
private final class HexColors: @unchecked Sendable {
    static let shared = HexColors()
    private let lock = NSLock()
    private var colors: [String: UIColor] = [:]
    private var pairs: [String: UIColor] = [:]
    private var deepened: [String: String] = [:]

    /// Cache the contrast calculation, as a busy Inbox can paint hundreds of labels per tick.
    private var badges: [ThemePalette: [StatusTone: StatusColors]] = [:]

    func badge(_ tone: StatusTone, in palette: ThemePalette) -> StatusColors {
        lock.lock()
        defer { lock.unlock() }
        if let pair = badges[palette]?[tone] { return pair }
        let pair = palette.statusColors(tone)
        badges[palette, default: [:]][tone] = pair
        return pair
    }

    /// The same for a list's cards: every row asks, and each tone is stepped toward its contrast.
    private var cards: [ThemePalette: CardTones] = [:]

    func cards(of palette: ThemePalette) -> CardTones {
        lock.lock()
        defer { lock.unlock() }
        if let tones = cards[palette] { return tones }
        let tones = CardTones(palette)
        cards[palette] = tones
        return tones
    }

    private var readings: [ThemePalette: ReadingTones] = [:]

    func reading(of palette: ThemePalette) -> ReadingTones {
        lock.lock()
        defer { lock.unlock() }
        if let tones = readings[palette] { return tones }
        let tones = ReadingTones(palette)
        readings[palette] = tones
        return tones
    }

    private var floats: [ThemePalette: FloatTones] = [:]

    func float(of palette: ThemePalette) -> FloatTones {
        lock.lock()
        defer { lock.unlock() }
        if let tones = floats[palette] { return tones }
        #if targetEnvironment(macCatalyst)
        let tones = FloatTones(palette, systemFrame: true)
        #else
        let tones = FloatTones(palette)
        #endif
        floats[palette] = tones
        return tones
    }

    private var requests: [ThemePalette: [Bool: RequestTones]] = [:]

    func request(of palette: ThemePalette, reading: Bool) -> RequestTones {
        lock.lock()
        defer { lock.unlock() }
        if let tones = requests[palette]?[reading] { return tones }
        let tones = RequestTones(palette, reading: reading)
        requests[palette, default: [:]][reading] = tones
        return tones
    }

    private struct Link: Hashable { let dark: ThemePalette, light: ThemePalette, wide: LinkTones.Ground, phone: LinkTones.Ground, table: Bool }
    private var links: [Link: UIColor] = [:]

    /// A link's, for the two sides of a theme (the same palette twice for a look that stays), on a phone and on
    /// anything wider. Kept, so the same words compare as the same.
    func link(dark: ThemePalette, light: ThemePalette, wide: LinkTones.Ground, phone: LinkTones.Ground, table: Bool) -> UIColor {
        let key = Link(dark: dark, light: light, wide: wide, phone: phone, table: table)
        lock.lock()
        defer { lock.unlock() }
        if let kept = links[key] { return kept }
        let tones = { (ground: LinkTones.Ground) in
            (dark: LinkTones.color(on: ground, in: dark, table: table), light: LinkTones.color(on: ground, in: light, table: table))
        }
        let onWide = tones(wide), onPhone = tones(phone)
        let color = UIColor { traits in
            let pair = traits.userInterfaceIdiom == .phone ? onPhone : onWide
            return .cached(hex: traits.userInterfaceStyle == .dark ? pair.dark : pair.light)
        }
        links[key] = color
        return color
    }

    private var chips: [Link: ChipColors] = [:]

    /// A chip's, the same way.
    func chip(dark: ThemePalette, light: ThemePalette, wide: LinkTones.Ground, phone: LinkTones.Ground, table: Bool) -> ChipColors {
        let key = Link(dark: dark, light: light, wide: wide, phone: phone, table: table)
        lock.lock()
        defer { lock.unlock() }
        if let kept = chips[key] { return kept }
        let tones = { (ground: LinkTones.Ground, isDark: Bool) in
            let shown = isDark ? dark : light
            return (accent: shown.accent, chip: ChipTones(on: ground, in: shown, table: table))
        }
        let onWide = (dark: tones(wide, true), light: tones(wide, false)), onPhone = (dark: tones(phone, true), light: tones(phone, false))
        let shown = { @Sendable (traits: UITraitCollection) in
            let pair = traits.userInterfaceIdiom == .phone ? onPhone : onWide
            return traits.userInterfaceStyle == .dark ? pair.dark : pair.light
        }
        // `cached` takes this lock too: only once a color is asked for, never in here.
        let colors = ChipColors(
            words: UIColor { .cached(hex: shown($0).chip.words) },
            fill: UIColor { let one = shown($0); return .cached(hex: one.accent).withAlphaComponent(CGFloat(one.chip.fill) / 100) },
            edge: UIColor { .cached(hex: shown($0).accent).withAlphaComponent(MentionChip.border) })
        chips[key] = colors
        return colors
    }

    static let chartDark = UIColor(red: 0.43, green: 0.61, blue: 0.96, alpha: 1)
    static let chartLight = UIColor(red: 0.18, green: 0.37, blue: 0.82, alpha: 1)

    static let dynamicShadow = UIColor { $0.userInterfaceStyle == .dark ? shadowDark : shadowLight }
    static let shadowDark = UIColor.black.withAlphaComponent(0.42)
    static let shadowLight = UIColor(red: 0.14, green: 0.16, blue: 0.21, alpha: 0.16)

    /// `ThemePalette.underWhite`, worked out once per hex color: every list row's swipe fills ask
    /// for it on every pass, and each call darkened the color step by step through strings.
    func underWhite(_ hex: String) -> String {
        lock.lock()
        defer { lock.unlock() }
        if let kept = deepened[hex] { return kept }
        let deep = ThemePalette.underWhite(hex)
        deepened[hex] = deep
        return deep
    }

    private var answers: [ThemePalette: [AnswerTones.Place: AnswerTones]] = [:]

    func answer(in palette: ThemePalette, on place: AnswerTones.Place) -> AnswerTones {
        lock.lock()
        defer { lock.unlock() }
        if let kept = answers[palette]?[place] { return kept }
        let tones = AnswerTones(palette, on: place)
        answers[palette, default: [:]][place] = tones
        return tones
    }

    func dynamic(dark: String, light: String) -> UIColor {
        let key = dark + "|" + light
        lock.lock()
        defer { lock.unlock() }
        if let kept = pairs[key] { return kept }
        let color = UIColor { traits in .cached(hex: traits.userInterfaceStyle == .dark ? dark : light) }
        pairs[key] = color
        return color
    }

    func color(_ hex: String) -> UIColor? {
        lock.lock()
        defer { lock.unlock() }
        if let kept = colors[hex] { return kept }
        guard let c = hexComponents(hex) else { return nil }
        let color = UIColor(red: c.r, green: c.g, blue: c.b, alpha: c.a)
        colors[hex] = color
        return color
    }
}

/// The palette the app paints with right now: one that follows the device's light or dark look (ah's own two, or a
/// palette with a dark side), forced dark or light, or the host's Omarchy colors.
struct Theme: Hashable, Sendable {
    /// What's worn where there's one look. Where it follows the device, ask `sides` for a color.
    var palette: ThemePalette
    /// Its two looks, where it follows the device; nil for one that stays.
    private(set) var sides: Sides?
    /// `terminal`: the terminal changes with them. ah's own keeps the one it opened with, dark.
    struct Sides: Hashable, Sendable {
        var dark: ThemePalette, light: ThemePalette
        var terminal: Bool
        static let own = Sides(dark: .dark, light: .light, terminal: false)
    }
    var followsSystem: Bool { sides != nil }

    init(palette: ThemePalette, followsSystem: Bool) {
        self.palette = palette
        sides = followsSystem ? .own : nil
    }

    /// A palette with a dark side.
    init(dark: ThemePalette, light: ThemePalette) {
        palette = dark
        sides = Sides(dark: dark, light: light, terminal: true)
    }

    /// The look it has in the dark, and in light.
    var looks: (dark: ThemePalette, light: ThemePalette) { sides.map { ($0.dark, $0.light) } ?? (palette, palette) }

    func terminal(dark: Bool) -> TerminalPalette {
        guard let sides, sides.terminal else { return palette.terminal }
        return (dark ? sides.dark : sides.light).terminal
    }

    /// A color worked out from the palette, for the look that shows.
    private func shades(_ hex: (ThemePalette) -> String) -> UIColor {
        if let sides { return .dynamic(dark: hex(sides.dark), light: hex(sides.light)) }
        return .cached(hex: hex(palette))
    }
    /// What's drawn with it: anything, or what stands on the surface a phone's conversation is read
    /// on (`ReadingTones`), or in your own message there, another session's, or a request's card.
    enum Stands: Hashable, Sendable { case anywhere, reading, bubble, other, request }
    var stands = Stands.anywhere
    /// The same on an iPad and a Mac too, where only a link's color goes by it (`link`).
    private(set) var lies = Stands.anywhere
    /// In a box on a review's page, in the box you write in, and in a table: a link's ground too.
    private(set) var boxed = false
    private(set) var fielded = false
    private(set) var tabled = false
    /// It's for words on a list's card (`CardTones`).
    var carded = false
    /// It's for a row of a list drawn as cards: its greys alone are the card's.
    private(set) var rowed = false
    /// It's for the words on a tag (`tile`).
    private(set) var tagged = false

    static let system = Theme(palette: .dark, followsSystem: true)

    static func resolve(_ appearance: DevicePreferences.Appearance, omarchy: OmarchyTheme?) -> Theme {
        switch appearance {
        case .system: return .system
        case .dark: return Theme(palette: .dark, followsSystem: false)
        case .light: return Theme(palette: .light, followsSystem: false)
        case .omarchy: return Theme(palette: omarchy.flatMap(ThemePalette.omarchy) ?? .dark, followsSystem: omarchy == nil)
        // A palette the app carries has its own light or dark look, or one of each; one that's
        // gone (a row from a build that had it) falls back to ah's.
        case .palette(let id):
            return BuiltinPalette.named(id).map { one in
                one.darkSide.map { Theme(dark: $0, light: one.palette) } ?? Theme(palette: one.palette, followsSystem: false)
            } ?? .system
        }
    }

    /// The interface style to force on windows, or nil to follow the system.
    var interfaceStyle: UIUserInterfaceStyle {
        followsSystem ? .unspecified : (palette.isDark ? .dark : .light)
    }

    func badge(_ tone: StatusTone) -> (ink: Color, base: Color) {
        let pair = { HexColors.shared.badge(tone, in: $0) }
        return (Color(uiColor: shades { pair($0).ink }), Color(uiColor: shades { pair($0).base }))
    }

    private func pair(_ key: KeyPath<ThemePalette, String>) -> Color { Color(uiColor: uiPair(key)) }

    private func uiPair(_ key: KeyPath<ThemePalette, String>) -> UIColor { shades { $0[keyPath: key] } }

    /// The accent for UIKit's own controls (the tab bar, bar buttons), which don't read SwiftUI's tint.
    var uiAccent: UIColor { uiPair(\.accent) }
    /// The ground for UIKit's own views (the window behind everything).
    var uiBackground: UIColor { uiPair(\.background) }
    /// Under a control that floats over the page as glass: solid, so no text reads through it
    /// if the glass isn't drawn.
    var uiPlatter: UIColor { uiPair(\.platter) }
    /// Its edge, on the page and on that ground: opaque, as it's a ring around the ground. Stronger
    /// with Increase Contrast.
    @MainActor var uiPlatterEdge: UIColor { platterEdge(quiet: false) }
    @MainActor func platterEdge(quiet: Bool) -> UIColor {
        let looks = looks, phone = UIDevice.current.userInterfaceIdiom == .phone
        // SwiftUI may ask off the main thread: a closure made here would be the main actor's, and stop the app.
        return UIColor { @Sendable traits in
            let shown = traits.userInterfaceStyle == .dark ? looks.dark : looks.light
            return .cached(hex: shown.platterEdge(contrast: traits.accessibilityContrast == .high, quiet: quiet, anywhere: phone))
        }
    }
    /// A warning for UIKit's own controls (a bar button's glyph).
    var uiDanger: UIColor { uiPair(\.danger) }
    var uiMuted: UIColor { uiPair(\.muted) }
    /// A status word's color for UIKit text (a bar's subtitle); nil where it rests (idle).
    func uiStatus(_ word: StatusWord) -> UIColor? {
        switch word {
        // Words, so the accent (4.5:1 on the ground), not the brand pink a fill uses.
        case .needsYou: return uiPair(\.accent)
        case .working: return uiPair(\.run)
        case .done, .newOutput: return uiPair(\.done)
        case .limited: return uiPair(\.limited)
        case .idle: return nil
        }
    }

    var background: Color { pair(\.background) }
    var surface: Color { pair(\.surface) }
    var raised: Color { asks ? request(\.box) : carded ? cards(\.code) : inside.map(reading) ?? (stands == .anywhere ? pair(\.raised) : reading(\.raised)) }
    var sunken: Color { asks ? request(\.box) : carded ? cards(\.code) : (stands == .anywhere && lies == .bubble ? \.wide.sunken : inside).map(reading) ?? (stands == .anywhere ? pair(\.sunken) : reading(\.sunken)) }
    /// `code` on what has a ground of its own.
    private var inside: KeyPath<ReadingTones, String>? {
        switch stands {
        case .bubble: \.bubbleCode
        case .other: \.otherCode
        case .anywhere where lies == .bubble: \.wide.code
        case .anywhere, .reading, .request: nil
        }
    }
    /// A control in a row of them, over what's read.
    var chip: Color { stands == .anywhere ? raised : reading(\.chip) }
    /// Your message, and another session's.
    var bubble: Color { reading(stands == .anywhere ? \.wide.bubble : \.bubble) }
    var other: Color { stands == .anywhere ? raised.opacity(0.45) : reading(\.other) }
    /// Whether this is for what's inside a request's card, in a conversation or in a list.
    private var asks: Bool { stands == .request || stands == .anywhere && lies == .request }
    /// A tone of the card of whatever waits on your answer (`RequestTones`): a phone's conversation's, or a list's.
    func request(_ key: KeyPath<RequestTones, String>) -> Color {
        let reading = stands != .anywhere
        return Color(uiColor: shades { HexColors.shared.request(of: $0, reading: reading)[keyPath: key] })
    }
    private func reading(_ key: KeyPath<ReadingTones, String>) -> Color {
        Color(uiColor: shades { HexColors.shared.reading(of: $0)[keyPath: key] })
    }
    /// This theme for what you read or write: on a phone its things stand off the surface by measure.
    @MainActor var forReading: Theme {
        var theme = self
        if UIDevice.current.userInterfaceIdiom == .phone { theme.stands = .reading }
        return theme
    }
    /// A quote's card in the box you write in, its words and its ✕.
    var quote: (ground: UIColor, words: UIColor, cross: UIColor) { (UIColor(reading(\.quote)), UIColor(reading(\.quoteWords)), UIColor(reading(\.quoteCross))) }
    /// What that box says while it's empty: a word to read, not a trace of one (the system's was 2.4:1 on it, and 1.8:1 in light).
    var placeholder: UIColor {
        UIColor(reading(MacCheck.on ? \.glassPlaceholder : \.placeholder))
    }
    /// What the Mac's search field says while it's empty.
    var searchPlaceholder: Color { reading(\.searchPlaceholder) }
    /// This theme for what's read on a card of a list's page: its `code` stands off the card by measure.
    var onCard: Theme {
        var theme = self
        theme.carded = true
        theme.lies = .anywhere
        theme.boxed = false
        theme.fielded = false
        return theme
    }
    /// And for what's inside your own message there, another session's, or a request's card.
    var inBubble: Theme { inside(.bubble) }
    var inOther: Theme { inside(.other) }
    var inRequest: Theme { inside(.request) }
    private func inside(_ ground: Stands) -> Theme {
        var theme = self
        theme.lies = ground
        theme.boxed = false
        theme.carded = false
        theme.fielded = false
        theme.tabled = false
        theme.rowed = false
        theme.tagged = false
        if stands == .reading { theme.stands = ground }
        return theme
    }
    var inBox: Theme { var theme = self; theme.boxed = true; return theme }
    /// For the rows of a list drawn as cards. A row's own view has it from `ahRow` and `inboxRow`; a page that
    /// writes its rows itself takes `\.theme.inRow`. It changes nothing but the greys (`onCard` is for what's read
    /// there, its code and links too). A Mac's rows lie flat on the page.
    var inRow: Theme {
        #if targetEnvironment(macCatalyst)
        return self
        #else
        var theme = self
        theme.rowed = true
        return theme
        #endif
    }
    /// For the words on a tag: on a card its ground is another step off, and so are they.
    var inTag: Theme { var theme = self; theme.tagged = true; return theme }
    /// And back, for what stands between the cards.
    var onPage: Theme { var theme = self; theme.rowed = false; return theme }
    var inField: Theme { var theme = self; theme.fielded = true; return theme }
    /// A Mac's table has no ground of its own.
    @MainActor var inTable: Theme { var theme = self; theme.tabled = !MacCheck.on; return theme }
    /// What a page of lists stands on: a phone's is the ground, with its cards on it; beside a
    /// sidebar, which has the ground, it's the surface.
    @MainActor var page: Color { UIDevice.current.userInterfaceIdiom == .phone ? background : surface }
    /// The same where the page's groups stand on cards: a phone's layout, in an iPad's narrow window too.
    @MainActor func page(cards: Bool) -> Color { cards ? self.cards(\.ground) : page }
    /// What you read or write on: a conversation, a note, New Session. The surface; on a phone, the
    /// background of a light theme whose surface is the darker one.
    @MainActor var readingPage: Color { UIDevice.current.userInterfaceIdiom == .phone ? pair(\.reading) : surface }
    var text: Color { pair(\.text) }
    private var onACard: Bool { carded || rowed }
    var text2: Color { asks ? request(\.text2) : yours(\.words, wide: \.wide.words) ?? (onACard ? cards(\.text2) : pair(\.text2)) }
    /// The words and greys in your own message, on the ground it has here.
    private func yours(_ own: KeyPath<ReadingTones, String>, wide: KeyPath<ReadingTones, String>) -> Color? {
        guard !carded else { return nil }
        if stands == .bubble { return reading(own) }
        guard stands == .anywhere, lies == .bubble else { return nil }
        return reading(wide)
    }
    var muted: Color { yours(\.bubbleMuted, wide: \.wide.muted) ?? plainMuted }
    var faint: Color { yours(\.bubbleFaint, wide: \.wide.faint) ?? plainFaint }
    private var plainMuted: Color { asks ? request(\.muted) : carded && tagged ? cards(\.tagMuted) : onACard ? cards(\.muted) : pair(\.muted) }
    private var plainFaint: Color { asks ? request(\.faint) : carded && tagged ? cards(\.tagFaint) : onACard ? cards(\.faint) : pair(\.faint) }
    var brand: Color { pair(\.brand) }
    var accent: Color { pair(\.accent) }
    /// What tints a control the system writes on in white (`ThemePalette.systemFill`).
    var systemFill: Color { Color(uiColor: shades { $0.systemFill }) }
    /// A link among words, on what they stand on (`LinkTones`): the one place that decides it.
    var link: Color { Color(uiColor: uiLink) }
    var uiLink: UIColor {
        let ground = linkGround
        return HexColors.shared.link(dark: looks.dark, light: looks.light, wide: ground.wide, phone: ground.phone, table: tabled)
    }
    /// A chip among them, on the same ground (`ChipTones`).
    var mention: ChipColors {
        let ground = linkGround
        return HexColors.shared.chip(dark: looks.dark, light: looks.light, wide: ground.wide, phone: ground.phone, table: tabled)
    }
    private var linkGround: (wide: LinkTones.Ground, phone: LinkTones.Ground) {
        switch stands == .anywhere ? lies : stands {
        case _ where fielded:
            #if targetEnvironment(macCatalyst)
            (.glass, .glass)
            #else
            (.field, .field)
            #endif
        case _ where boxed: (.box, .box)
        case _ where carded: (.card, .card)
        case .anywhere: (.surface, .lists)
        case .reading: (.surface, .reading)
        // A list's request on a phone has the wide one's ground, too.
        case .bubble: (.wideBubble, stands == .bubble ? .bubble : .wideBubble)
        case .other: (.wideOther, stands == .other ? .other : .wideOther)
        case .request: (.wideRequest, stands == .request ? .request : .wideRequest)
        }
    }
    /// A folder's symbol, what's picked, "this one": nothing that wants you. On a Mac pink is
    /// kept for what does, and these are in the text's color.
    var mark: Color {
        #if targetEnvironment(macCatalyst)
        text2
        #else
        accent
        #endif
    }
    var accentStrong: Color { pair(\.accentStrong) }
    /// What's written on an accent fill: white on ah's pink, the ground on an Omarchy theme's
    /// light accent (white on it couldn't be read).
    var accentInk: Color { pair(\.accentInk) }
    var run: Color { pair(\.run) }
    var done: Color { pair(\.done) }
    var limited: Color { pair(\.limited) }
    var danger: Color { pair(\.danger) }

    /// An answer's ground, edge or quiet words (`AnswerTones`).
    func answer(_ key: KeyPath<AnswerTones, String>, on place: AnswerTones.Place = .card) -> Color {
        let place = asked(place)
        return Color(uiColor: shades { HexColors.shared.answer(in: $0, on: place)[keyPath: key] })
    }

    /// In a phone's conversation, a request's card and the ground are that one's.
    private func asked(_ place: AnswerTones.Place) -> AnswerTones.Place {
        guard stands != .anywhere else { return place }
        return place == .card ? .asked : place == .surface ? .reading : place
    }

    /// What's behind `code` in an answer, or in what asks for one.
    func codeFilm(on place: AnswerTones.Place) -> Color {
        let place = asked(place)
        let film = { (palette: ThemePalette) in
            let tones = HexColors.shared.answer(in: palette, on: place)
            return UIColor.cached(hex: tones.code).withAlphaComponent(tones.codeAmount)
        }
        if let sides {
            let dark = film(sides.dark), light = film(sides.light)
            return Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? dark : light })
        }
        return Color(uiColor: film(palette))
    }
    /// A swipe action's fill: the palette's color, deep enough for the system's white label
    /// (`ThemePalette.underWhite`).
    func swipe(_ key: KeyPath<ThemePalette, String>) -> Color {
        let deep = HexColors.shared.underWhite
        return Color(uiColor: shades { deep($0[keyPath: key]) })
    }

    func status(_ word: StatusWord) -> Color {
        switch word {
        case .needsYou: return brand
        case .working: return run
        case .done, .newOutput: return done
        case .limited: return limited
        case .idle: return faint
        }
    }

    var mono: Font {
        if let name = palette.monoFont, UIFont(name: name, size: 13) != nil { return .custom(name, size: 13, relativeTo: .callout) }
        return .ahMono(.callout)
    }

    /// `mono` for UIKit's text (a reply's code, `CodeTextView`).
    var uiMono: UIFont {
        if let name = palette.monoFont, let font = UIFont(name: name, size: 13) { return UIFontMetrics(forTextStyle: .callout).scaledFont(for: font) }
        return AhType.uiFont(.callout, mono: true, inlineMono: true)
    }

    // ah's layers (the design system's names): hairlines, what needs you, status grounds, glass.
    var line: Color { pair(\.line) }
    var lineStrong: Color { pair(\.lineStrong) }
    var accentTint: Color { pair(\.accentTint) }
    var accentLine: Color { pair(\.accentLine) }
    var glassTint: Color { pair(\.glassTint) }
    var card: Color { pair(\.card) }
    /// On a list's card, whose tone it can be, it's as far off as `code` is there.
    var tile: Color { carded ? cards(\.code) : pair(\.tile) }
    /// A tone of the Inbox's cards (`CardTones`).
    func cards(_ key: KeyPath<CardTones, String>) -> Color {
        Color(uiColor: shades { HexColors.shared.cards(of: $0)[keyPath: key] })
    }
    /// A tone of the Inbox's filter button while it filters (`FilterTones`).
    func filter(flat: Bool, clear: Bool) -> (KeyPath<FilterTones, String>) -> Color {
        let dark = FilterTones(looks.dark, flat: flat, clear: clear)
        guard followsSystem else { return { Color(uiColor: .cached(hex: dark[keyPath: $0])) } }
        let light = FilterTones(looks.light, flat: flat, clear: clear)
        return { Color(uiColor: .dynamic(dark: dark[keyPath: $0], light: light[keyPath: $0])) }
    }
    /// "Needs you", and a session's limit, as words in a list's row.
    var asksWords: Color { cards(\.asks) }
    var limitWords: Color { cards(\.limited) }
    /// A session's second line and its time, on a card or on the page.
    var said: Color { cards(\.said) }
    /// Data in charts: blue, never the signal pink; a grey where the accent is one (`greyChart`).
    var chart: Color {
        let bar = { (palette: ThemePalette) in
            palette.greyChart.map { UIColor.cached(hex: $0) } ?? (palette.isDark ? HexColors.chartDark : HexColors.chartLight)
        }
        guard followsSystem else { return Color(uiColor: bar(palette)) }
        let dark = bar(looks.dark), light = bar(looks.light)
        return Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? dark : light })
    }
    /// The words in a chart: the theme's grey, and with Increase Contrast its next ink that's stronger. Named for light or for
    /// dark: a chart doesn't always draw them again when the device switches, unless their color is another one.
    func chartWords(_ scheme: ColorScheme, _ contrast: ColorSchemeContrast) -> Color {
        let next = [looks.dark, looks.light].allSatisfy { HexColors.shared.cards(of: $0).text2IsStronger } ? text2 : text
        let ink = UIColor(contrast == .increased ? next : muted)
        return Color(uiColor: ink.resolvedColor(with: UITraitCollection(userInterfaceStyle: scheme == .dark ? .dark : .light)))
    }
    /// A tone of a small card that floats and points at something (`FloatTones`).
    func float(_ key: KeyPath<FloatTones, String>) -> UIColor {
        shades { HexColors.shared.float(of: $0)[keyPath: key] }
    }
    /// The line round it, stronger with Increase Contrast.
    var floatLine: UIColor {
        let usual = float(\.line), strong = float(\.strongLine)
        return UIColor { @Sendable traits in (traits.accessibilityContrast == .high ? strong : usual).resolvedColor(with: traits) }
    }
    /// ah's elevation shadow: deep on the dark ground, soft and blue-grey on the light one.
    var shadow: Color {
        Color(uiColor: followsSystem ? HexColors.dynamicShadow : (palette.isDark ? HexColors.shadowDark : HexColors.shadowLight))
    }
    func tint(_ word: StatusWord) -> Color {
        switch word {
        case .needsYou: return accentTint
        case .working: return pair(\.runTint)
        case .done, .newOutput: return pair(\.doneTint)
        case .limited: return pair(\.limitedTint)
        case .idle: return Color.clear
        }
    }
}

// MARK: Type

/// ah's type (the design system): Rubik for what people read, JetBrains Mono for what machines
/// read, at the iOS text styles' sizes so Dynamic Type scales both.
enum AhType {
    static let ui = "Rubik"
    static let mono = "JetBrains Mono"

    /// iOS's own sizes for each style at the default text size (body 17, callout 16, ...),
    /// so the app reads as the system does, and grows and shrinks with it from there. Body,
    /// callout and subheadline were a point smaller.
    static func size(_ style: Font.TextStyle) -> CGFloat {
        #if targetEnvironment(macCatalyst)
        // In the Mac idiom nothing scales a custom font, so these are the points drawn: what you
        // read at 14, what goes with it at 13 and 12, and nothing to read under 12.
        let size: CGFloat
        switch style {
        case .largeTitle: size = 26
        case .title: size = 22
        case .title2: size = 18
        case .title3: size = 16
        case .headline, .body: size = 14
        case .callout: size = 13
        case .subheadline, .footnote, .caption, .caption2: size = 12
        default: size = 14
        }
        // ⌘+ ⌘− ⌘0: the whole app's text, a size at a time (`AppTextScale`).
        return (size * AppTextScale.shared.factor).rounded()
        #else
        return phoneSize(style)
        #endif
    }

    private static func phoneSize(_ style: Font.TextStyle) -> CGFloat {
        switch style {
        case .largeTitle: 34
        case .title: 28
        case .title2: 22
        case .title3: 20
        case .headline: 17
        case .body: 17
        case .callout: 16
        case .subheadline: 15
        case .footnote: 13
        case .caption: 12
        case .caption2: 11
        default: 17
        }
    }

    static func weight(_ style: Font.TextStyle) -> Font.Weight {
        switch style {
        case .largeTitle, .title: .bold
        case .title2, .title3, .headline: .semibold
        #if targetEnvironment(macCatalyst)
        case .caption: .regular
        #else
        case .caption: .medium
        #endif
        default: .regular
        }
    }

    static func uiStyle(_ style: Font.TextStyle) -> UIFont.TextStyle {
        switch style {
        case .largeTitle: .largeTitle
        case .title: .title1
        case .title2: .title2
        case .title3: .title3
        case .headline: .headline
        case .callout: .callout
        case .subheadline: .subheadline
        case .footnote: .footnote
        case .caption: .caption1
        case .caption2: .caption2
        default: .body
        }
    }

    /// The terminal's face: JetBrains Mono (glyphs it lacks, like a Nerd Font's, fall back).
    static func terminalFont(_ size: CGFloat) -> UIFont {
        UIFont(name: "JetBrainsMono-Regular", size: size) ?? UIFont.monospacedSystemFont(ofSize: size, weight: .regular)
    }

    /// Bars and tabs in ah's face, everywhere in the app (SwiftUI's bars are UIKit's too).
    @MainActor
    static func applyToBars() {
        let nav = UINavigationBar.appearance()
        nav.titleTextAttributes = [.font: uiFont(.headline)]
        nav.largeTitleTextAttributes = [.font: uiFont(.largeTitle)]
        UITabBarItem.appearance().setTitleTextAttributes([.font: uiFont(.caption2, weight: .medium)], for: .normal)
        UIBarButtonItem.appearance().setTitleTextAttributes([.font: uiFont(.body, weight: .medium)], for: .normal)
    }

    /// The same face for UIKit text (the composer, bar titles, prose runs), scaled by Dynamic Type
    /// and cached per face and content size category: prose builds hundreds of inline runs per
    /// message, and creating a `UIFontDescriptor` + `UIFontMetrics` per run dominated `ProseText`.
    static func uiFont(_ style: Font.TextStyle, weight: UIFont.Weight? = nil, mono: Bool = false, italic: Bool = false, inlineMono: Bool = false) -> UIFont {
        let w: UIFont.Weight = weight ?? {
            switch Self.weight(style) {
            case .bold: return .bold
            case .semibold: return .semibold
            case .medium: return .medium
            default: return .regular
            }
        }()
        let uiTextStyle = uiStyle(style)
        let category = UITraitCollection.current.preferredContentSizeCategory.rawValue
        let key = FontCache.Key(style: uiTextStyle.rawValue, weight: w.rawValue, mono: mono, italic: italic, inlineMono: inlineMono, category: category, scale: AppTextScale.shared.factor)
        return FontCache.shared.font(for: key) {
            let baseSize = size(style)
            let descriptor = UIFontDescriptor(fontAttributes: [.family: mono ? Self.mono : Self.ui])
                .addingAttributes([.traits: [UIFontDescriptor.TraitKey.weight: w]])
            let base = UIFont(descriptor: descriptor, size: baseSize)
            let resolved = base.familyName == (mono ? Self.mono : Self.ui) ? base : (mono ? UIFont.monospacedSystemFont(ofSize: baseSize, weight: w) : UIFont.systemFont(ofSize: baseSize, weight: w))
            // For the traits it's kept under: without them it's scaled for the app's own text size.
            var scaled = UIFontMetrics(forTextStyle: uiTextStyle).scaledFont(for: resolved, compatibleWith: .current)
            if inlineMono { scaled = scaled.withSize(scaled.pointSize * (baseSize - 1) / baseSize) }
            if italic, let italicDesc = scaled.fontDescriptor.withSymbolicTraits(scaled.fontDescriptor.symbolicTraits.union(.traitItalic)) {
                scaled = UIFont(descriptor: italicDesc, size: scaled.pointSize)
            }
            return scaled
        }
    }
}

private final class FontCache: @unchecked Sendable {
    struct Key: Hashable {
        let style: String
        let weight: CGFloat
        let mono: Bool
        let italic: Bool
        let inlineMono: Bool
        let category: String
        /// The app's own text size (`AppTextScale`): a font made at another is another font.
        let scale: CGFloat
    }

    static let shared = FontCache()
    private let lock = NSLock()
    private var fonts: [Key: UIFont] = [:]

    func font(for key: Key, make: () -> UIFont) -> UIFont {
        lock.lock()
        if let kept = fonts[key] {
            lock.unlock()
            return kept
        }
        lock.unlock()
        let created = make()
        lock.lock()
        fonts[key] = created
        lock.unlock()
        return created
    }
}

extension Font {
    /// Rubik at a text style's size and weight, scaled with Dynamic Type.
    static func ah(_ style: Font.TextStyle) -> Font {
        .custom(AhType.ui, size: AhType.size(style), relativeTo: style).weight(AhType.weight(style))
    }

    /// JetBrains Mono, for commands, paths, code and the terminal.
    static func ahMono(_ style: Font.TextStyle) -> Font {
        .custom(AhType.mono, size: AhType.size(style) - 1, relativeTo: style)
    }
}

private struct ThemeKey: EnvironmentKey {
    static let defaultValue = Theme.system
}

extension EnvironmentValues {
    var theme: Theme {
        get { self[ThemeKey.self] }
        set { self[ThemeKey.self] = newValue }
    }
}

/// Compact semantic activity indicator (bouncing dots for generic/thinking, equalizer bars for
/// shell commands, sweeping bars for file/search work). Driven by Core Animation off the main
/// thread so working rows in Inbox and Sidebar don't wake a 30 fps SwiftUI display link; draws
/// static balanced geometry under Reduce Motion.
struct ActivityGlyph: View {
    let kind: ActivityKind
    let color: Color
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Group {
            if reduceMotion {
                staticGlyph
            } else {
                ActivityGlyphLayerView(kind: kind, color: UIColor(color))
            }
        }
        .frame(width: 14, height: 10)
        .accessibilityHidden(true)
    }

    private var staticGlyph: some View {
        Canvas { gc, size in
            switch kind {
            case .generic:
                let r: CGFloat = 1.4
                let gap: CGFloat = 4.2
                let startX = (size.width - gap * 2) / 2
                let cy = size.height / 2
                for i in 0..<3 {
                    let rect = CGRect(x: startX + CGFloat(i) * gap - r, y: cy - r, width: r * 2, height: r * 2)
                    gc.fill(Circle().path(in: rect), with: .color(color.opacity(0.85)))
                }
            case .command:
                let barW: CGFloat = 2.0
                let gap: CGFloat = 3.8
                let startX = (size.width - (gap * 2 + barW)) / 2
                let heights: [CGFloat] = [0.55, 0.9, 0.45]
                for i in 0..<3 {
                    let h = max(2.5, size.height * heights[i])
                    let rect = CGRect(x: startX + CGFloat(i) * gap, y: size.height - h, width: barW, height: h)
                    gc.fill(Capsule().path(in: rect), with: .color(color))
                }
            case .files:
                let barH: CGFloat = 2.0
                let trackW = size.width
                for row in 0..<2 {
                    let y = row == 0 ? size.height * 0.28 - barH / 2 : size.height * 0.74 - barH / 2
                    gc.fill(Capsule().path(in: CGRect(x: 0, y: y, width: trackW, height: barH)), with: .color(color.opacity(0.24)))
                    let segW = trackW * (row == 0 ? 0.52 : 0.42)
                    let x: CGFloat = row == 0 ? 0 : trackW * 0.3
                    gc.fill(Capsule().path(in: CGRect(x: x, y: y, width: segW, height: barH)), with: .color(color))
                }
            }
        }
    }
}

private struct ActivityGlyphLayerView: UIViewRepresentable {
    let kind: ActivityKind
    let color: UIColor

    func makeUIView(context: Context) -> ActivityGlyphUIView {
        ActivityGlyphUIView(kind: kind, color: color)
    }

    func updateUIView(_ view: ActivityGlyphUIView, context: Context) {
        view.configure(kind: kind, color: color)
    }
}

private final class ActivityGlyphUIView: UIView {
    private var kind: ActivityKind
    private var tint: UIColor
    private var itemLayers: [CALayer] = []
    private var trackLayers: [CALayer] = []
    private var builtSize: CGSize = .zero

    init(kind: ActivityKind, color: UIColor) {
        self.kind = kind
        self.tint = color
        super.init(frame: CGRect(x: 0, y: 0, width: 14, height: 10))
        isUserInteractionEnabled = false
        backgroundColor = .clear
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: Self, _) in
            self.applyColors()
        }
    }

    required init?(coder: NSCoder) { fatalError() }

    func configure(kind: ActivityKind, color: UIColor) {
        let kindChanged = self.kind != kind
        self.kind = kind
        self.tint = color
        if kindChanged {
            rebuild()
        } else {
            applyColors()
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if bounds.size != builtSize { rebuild() }
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil {
            rebuild()
        } else {
            removeAnimations()
        }
    }

    private func removeAnimations() {
        for l in itemLayers { l.removeAllAnimations() }
    }

    private func applyColors() {
        let cg = tint.resolvedColor(with: traitCollection).cgColor
        let trackCG = tint.resolvedColor(with: traitCollection).withAlphaComponent(0.24).cgColor
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for l in itemLayers { l.backgroundColor = cg }
        for t in trackLayers { t.backgroundColor = trackCG }
        CATransaction.commit()
    }

    private func rebuild() {
        itemLayers.forEach { $0.removeFromSuperlayer() }
        trackLayers.forEach { $0.removeFromSuperlayer() }
        itemLayers = []
        trackLayers = []
        builtSize = bounds.size
        guard bounds.width > 0, bounds.height > 0 else { return }

        let size = bounds.size
        let cg = tint.resolvedColor(with: traitCollection).cgColor
        let trackCG = tint.resolvedColor(with: traitCollection).withAlphaComponent(0.24).cgColor
        let active = window != nil

        switch kind {
        case .generic:
            let r: CGFloat = 1.4
            let gap: CGFloat = 4.2
            let startX = (size.width - gap * 2) / 2
            let cy = size.height / 2
            let halfPeriod = Double.pi / 5.8
            for i in 0..<3 {
                let dot = CALayer()
                dot.bounds = CGRect(x: 0, y: 0, width: r * 2, height: r * 2)
                dot.cornerRadius = r
                dot.position = CGPoint(x: startX + CGFloat(i) * gap, y: cy)
                dot.backgroundColor = cg
                layer.addSublayer(dot)
                itemLayers.append(dot)
                if active {
                    let yAnim = CABasicAnimation(keyPath: "position.y")
                    yAnim.fromValue = cy - 1.8
                    yAnim.toValue = cy + 1.8
                    let aAnim = CABasicAnimation(keyPath: "opacity")
                    aAnim.fromValue = 0.45
                    aAnim.toValue = 1.0
                    let group = CAAnimationGroup()
                    group.animations = [yAnim, aAnim]
                    group.duration = halfPeriod
                    group.autoreverses = true
                    group.repeatCount = .infinity
                    group.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
                    group.timeOffset = Double(i) * (1.15 / 5.8)
                    group.isRemovedOnCompletion = false
                    dot.add(group, forKey: "bounce")
                }
            }
        case .command:
            let barW: CGFloat = 2.0
            let gap: CGFloat = 3.8
            let startX = (size.width - (gap * 2 + barW)) / 2
            let speeds: [Double] = [7.2, 5.6, 8.4]
            let offsets: [Double] = [0, 1.4, 2.7]
            for i in 0..<3 {
                let bar = CALayer()
                bar.anchorPoint = CGPoint(x: 0.5, y: 1.0)
                bar.bounds = CGRect(x: 0, y: 0, width: barW, height: size.height)
                bar.cornerRadius = barW / 2
                bar.position = CGPoint(x: startX + CGFloat(i) * gap + barW / 2, y: size.height)
                bar.backgroundColor = cg
                layer.addSublayer(bar)
                itemLayers.append(bar)
                if active {
                    let scale = CABasicAnimation(keyPath: "transform.scale.y")
                    scale.fromValue = 0.28
                    scale.toValue = 1.0
                    scale.duration = Double.pi / speeds[i]
                    scale.autoreverses = true
                    scale.repeatCount = .infinity
                    scale.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
                    scale.timeOffset = offsets[i] / speeds[i]
                    scale.isRemovedOnCompletion = false
                    bar.add(scale, forKey: "eq")
                }
            }
        case .files:
            let barH: CGFloat = 2.0
            let trackW = size.width
            for row in 0..<2 {
                let y = row == 0 ? size.height * 0.28 : size.height * 0.74
                let track = CALayer()
                track.bounds = CGRect(x: 0, y: 0, width: trackW, height: barH)
                track.cornerRadius = barH / 2
                track.position = CGPoint(x: trackW / 2, y: y)
                track.backgroundColor = trackCG
                track.masksToBounds = true
                layer.addSublayer(track)
                trackLayers.append(track)

                let segW = trackW * (row == 0 ? 0.52 : 0.42)
                let seg = CALayer()
                seg.bounds = CGRect(x: 0, y: 0, width: segW, height: barH)
                seg.cornerRadius = barH / 2
                seg.position = CGPoint(x: segW / 2, y: barH / 2)
                seg.backgroundColor = cg
                track.addSublayer(seg)
                itemLayers.append(seg)
                if active {
                    let speed = row == 0 ? 1.15 : 0.9
                    let sweep = CABasicAnimation(keyPath: "position.x")
                    sweep.fromValue = -segW / 2
                    sweep.toValue = trackW + segW / 2
                    sweep.duration = 1.0 / speed
                    sweep.repeatCount = .infinity
                    sweep.timeOffset = Double(row) * 0.45 / speed
                    sweep.isRemovedOnCompletion = false
                    seg.add(sweep, forKey: "sweep")
                }
            }
        }
    }
}

/// What a session is doing, as its one mark, wherever it's listed: needing you is the filled
/// pink label, working a small turning ring (with how long, when `since` is given), finished and
/// not yet seen a green dot, stopped on a limit its word. Idle is the absence of a mark: a list
/// at rest is names. The ring turns into the dot where it stood when a turn ends.
struct StatusMark: View {
    let word: StatusWord
    /// When the turn began: its running time beside the ring.
    var since: Double?
    /// Beside a name that needs the room: "Needs you" as a question mark in the same pink. A round
    /// shape with a mark in it, so it's never taken for the green dot.
    var short = false
    /// The heading over its row says it (`StatusWord.isSaid`): a working one has its time alone, a finished one nothing.
    var evident = false
    /// In a list of sessions, the color "Needs you" is written in: words, no label, and a turn's time without
    /// its seconds, so that a list where nothing happens stands still.
    var list: Color? = nil
    @ScaledMetric(relativeTo: .caption) private var size: CGFloat = 12
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: 6) {
            switch word {
            case .needsYou where short:
                Text("?")
                    .font(.ah(.caption).weight(.bold))
                    .foregroundStyle(.white)
                    .frame(width: size * 4 / 3, height: size * 4 / 3)
                    .background(theme.accentStrong, in: Circle())
                    .accessibilityLabel("Needs you")
                    .help("Needs you")
            case .needsYou where list != nil:
                Text("Needs you").font(.ah(.caption).weight(.semibold)).foregroundStyle(list ?? theme.accent).fixedSize()
            case .needsYou, .limited:
                StateLabel(state: .session(word)).fixedSize()
            case .working where evident:
                if let since { WorkingTime(since: since, quiet: true, brief: list != nil).fixedSize() }
            case .working:
                WorkingRing(color: theme.run)
                    .frame(width: size, height: size)
                    .transition(change)
                    .accessibilityLabel("Working")
                if let since { WorkingTime(since: since, brief: list != nil).fixedSize() }
            case .done where evident, .newOutput where evident:
                EmptyView()
            case .done, .newOutput:
                Circle().fill(theme.done)
                    .frame(width: size * 2 / 3, height: size * 2 / 3)
                    .frame(width: size, height: size)
                    .transition(change)
                    .accessibilityElement()
                    .accessibilityLabel(word == .done ? "Finished" : "New output")
            case .idle:
                // Nothing to see; VoiceOver says every row's state.
                Color.clear.frame(width: 1, height: 1).accessibilityElement().accessibilityLabel("Idle")
            }
        }
        .animation(.easeOut(duration: 0.14), value: word)
    }

    private var change: AnyTransition { reduceMotion ? .opacity : .scale(scale: 0.5).combined(with: .opacity) }
}

/// Still going: three quarters of a ring, turning over the rest of it. Core Animation turns it
/// (as `PulseRing`), so a list of working rows wakes nothing on the main thread; under Reduce
/// Motion it holds still.
struct WorkingRing: View {
    let color: Color
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View { WorkingRingLayerView(color: UIColor(color), turns: !reduceMotion) }
}

private struct WorkingRingLayerView: UIViewRepresentable {
    let color: UIColor
    let turns: Bool

    func makeUIView(context: Context) -> WorkingRingUIView { WorkingRingUIView() }
    func updateUIView(_ view: WorkingRingUIView, context: Context) { view.configure(color: color, turns: turns) }
}

private final class WorkingRingUIView: UIView {
    private let track = CAShapeLayer()
    private let arc = CAShapeLayer()
    private var tint = UIColor.clear
    private var turns = false
    private var built = CGRect.zero

    init() {
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        backgroundColor = .clear
        for ring in [track, arc] {
            ring.fillColor = nil
            ring.lineWidth = 2
            layer.addSublayer(ring)
        }
        arc.lineCap = .round
        arc.strokeEnd = 0.3
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: Self, _) in self.paint() }
    }

    required init?(coder: NSCoder) { fatalError() }

    func configure(color: UIColor, turns: Bool) {
        tint = color
        self.turns = turns
        paint()
        turn()
    }

    private func paint() {
        let color = tint.resolvedColor(with: traitCollection)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        track.strokeColor = color.withAlphaComponent(0.25).cgColor
        arc.strokeColor = color.cgColor
        CATransaction.commit()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds != built else { return }
        built = bounds
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for ring in [track, arc] {
            ring.frame = bounds
            ring.path = UIBezierPath(arcCenter: CGPoint(x: bounds.midX, y: bounds.midY), radius: max(0, min(bounds.width, bounds.height) / 2 - 1), startAngle: -.pi / 2, endAngle: .pi * 1.5, clockwise: true).cgPath
        }
        CATransaction.commit()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        turn()
    }

    private func turn() {
        guard turns, window != nil else { return arc.removeAllAnimations() }
        guard arc.animation(forKey: "turn") == nil else { return }
        let turning = CABasicAnimation(keyPath: "transform.rotation.z")
        turning.fromValue = 0
        turning.toValue = 2 * Double.pi
        turning.duration = 1.1
        turning.repeatCount = .infinity
        turning.isRemovedOnCompletion = false
        arc.add(turning, forKey: "turn")
    }
}

/// A state in words on its tint: what a mark alone can't say (needs you, limited, unavailable,
/// not sent).
struct StateLabel: View {
    let state: DisplayState
    var compact = false
    @Environment(\.theme) private var theme

    /// In sentence case, as every label in the app.
    private var label: String { state.label.prefix(1).uppercased() + state.label.dropFirst() }

    var body: some View {
        let pair = theme.badge(state.tone)
        Text(verbatim: label)
            .font(.ah(compact ? .caption2 : .caption).weight(state.tone == .request ? .semibold : .medium))
            .foregroundStyle(pair.ink)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 8)
            .padding(.vertical, 2)
            .background(pair.base, in: Capsule())
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(verbatim: label))
    }
}

/// Messages waiting for the session, in words: news about it, not a state of its own.
struct QueueCount: View {
    let count: Int
    /// On a selected row's accent fill: white, as the row's other marks go.
    var onAccent = false
    @Environment(\.theme) private var theme

    var body: some View {
        if count > 0 { Text("\(count) queued").font(.ah(.caption).monospacedDigit()).foregroundStyle(onAccent ? .white.opacity(0.8) : theme.text2).fixedSize() }
    }
}

#if DEBUG
private struct StatusGallery: View {
    @Environment(\.theme) private var theme

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                ForEach(DisplayState.all, id: \.self) { state in
                    StateLabel(state: state)
                }
                Divider()
                ViewThatFits(in: .horizontal) {
                    HStack {
                        Text("Payments review")
                        StatusMark(word: .working, since: Date.now.timeIntervalSince1970 - 95)
                        QueueCount(count: 1)
                    }.fixedSize()
                    VStack(alignment: .leading) {
                        Text("Payments review")
                        StatusMark(word: .done)
                        QueueCount(count: 1)
                    }
                }
                Text(verbatim: "בדוק גם את timeout בקובץ payments.ts")
            }
            .font(.ah(.body))
            .foregroundStyle(theme.text)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding()
        }
        .background(theme.surface)
    }
}

#Preview("States • light") { StatusGallery().preferredColorScheme(.light) }
#Preview("States • dark") { StatusGallery().preferredColorScheme(.dark) }
#Preview("States • large text") { StatusGallery().dynamicTypeSize(.accessibility3) }
#endif

/// The working dot's slow pulse; still under Reduce Motion.
///
/// Driven by Core Animation on a `CAShapeLayer` (not a SwiftUI repeating transaction or per-frame
/// `KeyframeAnimator`): zero main-thread display-link ticks per working sidebar row and no
/// animation leaking into surrounding SwiftUI layouts.
struct PulseRing: View {
    let color: Color
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if reduceMotion {
            Circle().stroke(color.opacity(0.6), lineWidth: 2)
        } else {
            PulseRingLayerView(color: UIColor(color))
        }
    }
}

private struct PulseRingLayerView: UIViewRepresentable {
    let color: UIColor

    func makeUIView(context: Context) -> PulseRingUIView {
        PulseRingUIView(color: color)
    }

    func updateUIView(_ view: PulseRingUIView, context: Context) {
        view.setColor(color)
    }
}

private final class PulseRingUIView: UIView {
    private let ring = CAShapeLayer()
    private var tint: UIColor
    private var builtBounds: CGRect = .zero

    init(color: UIColor) {
        self.tint = color
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        backgroundColor = .clear
        clipsToBounds = false
        ring.fillColor = nil
        ring.lineWidth = 2
        layer.addSublayer(ring)
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: Self, _) in
            self.applyColor()
        }
        applyColor()
    }

    required init?(coder: NSCoder) { fatalError() }

    func setColor(_ color: UIColor) {
        tint = color
        applyColor()
    }

    private func applyColor() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        ring.strokeColor = tint.resolvedColor(with: traitCollection).cgColor
        CATransaction.commit()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds != builtBounds else { return }
        builtBounds = bounds
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        ring.frame = bounds
        ring.path = UIBezierPath(ovalIn: bounds).cgPath
        CATransaction.commit()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil {
            startAnimating()
        } else {
            ring.removeAllAnimations()
        }
    }

    private func startAnimating() {
        guard ring.animation(forKey: "pulse") == nil else { return }
        let scale = CABasicAnimation(keyPath: "transform.scale")
        scale.fromValue = 1.0
        scale.toValue = 2.2
        let opacity = CABasicAnimation(keyPath: "opacity")
        opacity.fromValue = 0.6
        opacity.toValue = 0.0
        let group = CAAnimationGroup()
        group.animations = [scale, opacity]
        group.duration = 1.4
        group.repeatCount = .infinity
        group.timingFunction = CAMediaTimingFunction(name: .easeOut)
        group.isRemovedOnCompletion = false
        ring.add(group, forKey: "pulse")
    }
}

/// Keycaps for a chord: ⌃ ⇧ K, or both steps of a two-key chord: ⌃ K · ⌃ S.
struct Keycaps: View {
    /// One group of caps per key pressed.
    let groups: [[String]]
    private let spoken: String
    @Environment(\.theme) private var theme

    init(_ chord: Chord) {
        groups = chord.steps.map { $0.parts(mac: true) }
        spoken = chord.formatted(mac: true)
    }

    init(parts: [String]) {
        groups = [parts]
        spoken = parts.joined(separator: " ")
    }

    var body: some View {
        HStack(spacing: 5) {
            ForEach(Array(groups.enumerated()), id: \.offset) { index, parts in
                if index > 0 { Text("then").font(.ah(.caption2)).foregroundStyle(theme.faint) }
                HStack(spacing: 3) {
                    ForEach(Array(parts.enumerated()), id: \.offset) { _, part in
                        Text(part)
                            .font(.ah(.caption2).weight(.semibold))
                            .foregroundStyle(theme.text2)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 2)
                            .frame(minWidth: 18)
                            .background(theme.raised, in: RoundedRectangle(cornerRadius: 5, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 5, style: .continuous).strokeBorder(theme.faint.opacity(0.4), lineWidth: 0.5))
                            .shadow(color: .black.opacity(0.12), radius: 0, y: 1)
                    }
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
    }
}

/// An agent's mark (`apps/server/web/logos.tsx`): its own logo, an app-icon logo edge to edge, an
/// agent without one its initial in its tint; a shell is a terminal. No mat behind it: in a list
/// that was one more box on every row.
struct AgentMark: View {
    let agent: String?
    var size: CGFloat = 22
    /// The mark alone, no tile behind it: in a list of them, on one line each.
    var bare = false
    @Environment(\.theme) private var theme
    /// Grows with the text beside it (Dynamic Type), as list icons do.
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    /// How wide it is at this text size: what lines up with the words beside it goes by it too.
    static func side(_ size: CGFloat, scale: CGFloat) -> CGFloat { (size * min(scale, 2)).rounded() }

    var body: some View {
        let size = Self.side(size, scale: scale)
        let shape = RoundedRectangle(cornerRadius: size / 4, style: .continuous)
        Group {
            if let agent, let key = AgentLogo.key(agent) {
                if AgentLogo.tiles.contains(key) {
                    // As large as a logo drawn in ink beside it reads.
                    Image("Agents/\(key)").resizable().scaledToFill().clipShape(shape).padding(size * 0.08)
                } else {
                    // White single-color marks are template images: drawn in ink.
                    Image("Agents/\(key)").resizable().scaledToFit()
                        .foregroundStyle(theme.text)
                        .padding(bare ? 0 : size * 0.12)
                }
            } else if let agent {
                let tint = AgentLogo.tint(agent)
                Text(AgentLogo.initial(agent))
                    .font(.system(size: size * 0.64, weight: .bold, design: .rounded))
                    .foregroundStyle(theme.followsSystem ? Color(uiColor: .dynamic(dark: tint.dark, light: tint.light)) : Color(uiColor: UIColor(hex: theme.palette.isDark ? tint.dark : tint.light)))
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                Image(systemName: "terminal")
                    .font(.system(size: size * (bare ? 0.75 : 0.6), weight: .medium))
                    .foregroundStyle(theme.muted)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// "3m ago", "just now": relative time that keeps itself fresh.
struct Elapsed: View {
    let seconds: Double
    /// "3m", "2h", "5d": for a list's rows, where the time sits beside a title (as Mail and
    /// Messages keep theirs), with the long form spoken.
    var short = false

    var body: some View {
        TimelineView(.periodic(from: .now, by: 30)) { context in
            let date = Date(timeIntervalSince1970: seconds)
            if short {
                Text(ElapsedWords.short(since: seconds, now: context.date.timeIntervalSince1970))
                    .accessibilityLabel(Elapsed.format(date, now: context.date))
            } else {
                Text(Elapsed.format(date, now: context.date))
            }
        }
    }

    /// One formatter for every row and every tick: making one a time was most of what a
    /// long list's rows cost to draw.
    private static let relative: RelativeDateTimeFormatter = {
        let formatter = RelativeDateTimeFormatter()
        formatter.unitsStyle = .abbreviated
        return formatter
    }()

    static func format(_ date: Date, now: Date) -> String {
        let delta = now.timeIntervalSince(date)
        if delta < 45 { return "just now" }
        return relative.localizedString(for: date, relativeTo: now)
    }
}

/// A full-width notice row (errors from the host, offline state).
struct Banner: View {
    enum Tone { case info, warning, error }
    let text: String
    var tone: Tone = .info
    var action: (title: String, run: () -> Void)?
    /// A glyph of its own (a connection's), else the tone's.
    var symbol: String? = nil
    /// In two or three words, for one over a list: at the accessibility text sizes the whole of it took the
    /// screen, and pushed what needs you off it. It's this line and its button there, the rest a tap away.
    var short: String? = nil
    @Environment(\.theme) private var theme
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var open = false

    var body: some View {
        if let short, typeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 10) {
                    Button { open.toggle() } label: {
                        HStack(spacing: 10) {
                            icon
                            Text(short).font(.ah(.callout)).foregroundStyle(theme.text2).lineLimit(1).minimumScaleFactor(0.7)
                            Image(systemName: "chevron.down").font(.ah(.caption).weight(.semibold)).foregroundStyle(theme.muted).rotationEffect(.degrees(open ? 180 : 0))
                            Spacer(minLength: 0)
                        }
                        .frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(text)
                    button.fixedSize()
                }
                // One line has room for the words and the button up to here; opened, it's at your size.
                .dynamicTypeSize(...DynamicTypeSize.accessibility1)
                if open { words.accessibilityHidden(true) }
            }
            .padding(.horizontal, 12).padding(.vertical, open ? 12 : 4)
            .background(theme.raised, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        } else {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                icon
                words
                button
            }
            .padding(12)
            .background(theme.raised, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
    }

    private var icon: some View {
        Image(systemName: symbol ?? (tone == .error ? "exclamationmark.triangle.fill" : tone == .warning ? "exclamationmark.circle.fill" : "info.circle"))
            .foregroundStyle(tone == .error ? theme.danger : tone == .warning ? theme.limited : theme.muted)
    }

    private var words: some View {
        // Backticked names (a config key) read as code, as everywhere else in the app.
        Text((try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text))
            .font(.ah(.callout)).foregroundStyle(theme.text2).frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var button: some View {
        if let action {
            Button(action.title, action: action.run).buttonStyle(.bordered).controlSize(.small)
        }
    }
}

extension View {
    /// A banner as a form's own row: on the page's ground, not a card in a card.
    func formBanner() -> some View {
        listRowBackground(Color.clear).listRowInsets(EdgeInsets())
    }
}

/// How fresh a host's state is, said plainly.
struct ConnectionBanner: View {
    let phase: ConnectionPhase
    let lastUpdated: Date?
    /// Showing last time's sealed list until the host answers.
    var cached = false
    let retry: () -> Void

    /// Whether it says anything.
    static func shows(_ phase: ConnectionPhase, cached: Bool) -> Bool {
        switch phase {
        case .connecting: cached
        case .live, .signedOut: false
        case .polling, .offline: true
        }
    }

    var body: some View {
        switch phase {
        case .connecting where cached:
            Banner(text: "Connecting… These are your sessions from last time.", tone: .info, short: "Connecting…")
        case .live, .connecting, .signedOut:
            EmptyView()
        case .polling:
            Banner(text: "Live updates are reconnecting; showing what the host said a moment ago.", tone: .warning, symbol: "wifi.exclamationmark", short: "Reconnecting")
        case .offline(let message):
            // "Can’t reach your host" says it: the system's words after it ("Could not connect to
            // the server.") said it a third time.
            let said = message.hasPrefix("Can’t reach your host.") ? "Can’t reach your host." : message
            Banner(text: lastUpdated.map { "Offline. Shown as of \(Elapsed.format($0, now: .now)). \(said)" } ?? said, tone: .error, action: ("Retry", retry), symbol: "wifi.slash", short: "Offline")
        }
    }
}

extension Font.Weight {
    /// Words at rest, beside a heading's 600: on a Mac regular, since Rubik's 500 and 600 look alike
    /// there and a whole list read as bold.
    static var rests: Font.Weight { MacCheck.on ? .regular : .medium }
}

extension View {
    /// The system's prominent glass button, whose words it draws in white on the tint.
    func ahProminent() -> some View { modifier(Prominent()) }
}

private struct Prominent: ViewModifier {
    @Environment(\.theme) private var theme

    func body(content: Content) -> some View {
        content.buttonStyle(.glassProminent).tint(theme.systemFill)
    }
}

/// Every switch, as the system draws it, on a tint its white knob shows on (`ThemePalette.systemFill`).
struct AhSwitches: ToggleStyle {
    let fill: Color

    func makeBody(configuration: Configuration) -> some View {
        Toggle(configuration).tint(fill)
    }
}
