import Foundation

/// ah's design system as color tokens (`apps/server/web/tokens.css`), for dark, light and a host's
/// Omarchy theme (`web/theme.ts`): a ground behind floating panels, surfaces, raised cards and
/// sunken fields, hairlines, and pink only for what needs you. Hex strings here; the platform
/// layer makes colors. Status semantics stay the same everywhere: needs you is the brand mark,
/// working is cyan, done is green, limited is amber.
struct ThemePalette: Hashable, Sendable {
    var background: String
    var surface: String
    var raised: String
    var sunken: String
    var line: String
    var text: String
    var text2: String
    var muted: String
    var faint: String
    var brand: String
    var accent: String
    var accentStrong: String
    var accentInk: String
    var run: String
    var done: String
    var limited: String
    var danger: String
    var monoFont: String?
    var isDark: Bool
    var terminal: TerminalPalette

    static let dark = ThemePalette(
        background: "#191a25", surface: "#202231", raised: "#2a2c3e", sunken: "#15161f", line: "#ffffff14",
        text: "#ffffff", text2: "#c9cad3", muted: "#a2a4b3", faint: "#8d8fa3",
        brand: "#e91e63", accent: "#f47199", accentStrong: "#d81b60", accentInk: "#ffffff",
        run: "#4dd9ea", done: "#81d88a", limited: "#f5b84b", danger: "#ff8a80", monoFont: nil, isDark: true,
        terminal: .dark
    )

    static let light = ThemePalette(
        background: "#eef0f4", surface: "#ffffff", raised: "#f5f6f9", sunken: "#eceef3", line: "#00000014",
        text: "#1c1d27", text2: "#474a58", muted: "#5f6272", faint: "#686b7a",
        brand: "#e91e63", accent: "#c2185b", accentStrong: "#d81b60", accentInk: "#ffffff",
        run: "#00737d", done: "#276b2b", limited: "#8a5a00", danger: "#c62828", monoFont: nil, isDark: false,
        terminal: .light
    )

    /// ah's tokens from an Omarchy colors.toml (`omarchyVars`), or nil when it lacks the essentials.
    static func omarchy(_ theme: OmarchyTheme) -> ThemePalette? {
        let c = theme.colors
        guard let bg = c["background"], let fg = c["foreground"], let accent = c["accent"] else { return nil }
        func pick(_ keys: String...) -> String { keys.lazy.compactMap { c[$0] }.first ?? fg }
        let surface = pick("dark_background", "background"), text = pick("bright_foreground", "foreground")
        let grey = { GreyTones.grey($0, background: bg, surface: surface, text: text) }
        return ThemePalette(
            background: bg, surface: surface, raised: pick("lighter_background", "selection"),
            sunken: pick("darker_background", "dark_background"), line: fg + "1a",
            text: text, text2: grey(fg), muted: grey(pick("dark_foreground", "muted")), faint: grey(pick("muted", "dark_foreground")),
            brand: accent, accent: accent, accentStrong: accent, accentInk: bg,
            run: pick("cyan", "blue"), done: pick("green"), limited: pick("yellow", "accent"), danger: pick("red"),
            monoFont: theme.font, isDark: theme.mode != "light",
            terminal: TerminalPalette.omarchy(theme)
        )
    }

    /// The ground a phone's conversation, note and New Session are read on: the surface, and in a light
    /// palette whose surface is darker than its background, the background. Reading never gets darker.
    var reading: String { isDark || Self.luminance(surface) >= Self.luminance(background) ? surface : background }
    /// The solid ground under what floats over a page as glass, the box you write in among it: raised, in a light
    /// theme the surface.
    var platter: String { isDark ? raised : surface }

    /// A channel of "#rrggbb" when it's a true grey.
    static func greyByte(_ hex: String) -> Int? {
        let digits = hex.hasPrefix("#") ? hex.dropFirst().prefix(6) : hex.prefix(6)
        guard digits.count == 6, let n = Int(digits, radix: 16) else { return nil }
        let red = n >> 16, green = (n >> 8) & 0xff, blue = n & 0xff
        return red == green && green == blue ? red : nil
    }

    /// Data in charts where the accent is a grey: a grey too, 3:1 or more on the surface. Nil keeps ah's blue. The web's
    /// `chartTones`.
    var greyChart: String? {
        guard Self.greyByte(accent) != nil else { return nil }
        let start = isDark ? "#9a9a9a" : "#6e6e6e"
        for step in 0...20 {
            let tone = Self.mix(start, text, Double(step) / 20)
            if AnswerTones.ratio(tone, surface) >= 3 { return tone }
        }
        return text
    }

    /// The fill under the system's own white, which no theme can recolor: a prominent button's words, a switch's knob, a
    /// chosen sidebar row. The accent, made deeper where it's a grey too pale for that (dark Graphite's).
    var systemFill: String {
        Self.greyByte(accent) != nil && Self.contrastWithWhite(accent) < 3 ? Self.underWhite(accent) : accent
    }

    // The design system's derived layers, from the palette (so a host's Omarchy theme gets them too).
    var lineStrong: String { isDark ? "#ffffff29" : "#00000029" }
    /// The ring around a floating control, as a solid color: the text's, mixed into the ground it
    /// stands on. `quiet` is for the small ones that come in rows, so a row of rings isn't louder
    /// than what's in them. `anywhere` is for one that stands on a list's ground or on the surface a
    /// conversation is read on: mixed into the one it's harder to tell from.
    func platterEdge(contrast: Bool, quiet: Bool = false, anywhere: Bool = false) -> String {
        let under = anywhere && AnswerTones.ratio(text, surface) < AnswerTones.ratio(text, background) ? surface : background
        return Self.mix(under, text, contrast ? 0.72 : quiet ? (isDark ? 0.16 : 0.15) : isDark ? 0.24 : 0.26)
    }
    var accentTint: String { Self.alpha(brand, isDark ? 0.12 : 0.07) }
    var accentLine: String { Self.alpha(brand, isDark ? 0.45 : 0.35) }
    var runTint: String { Self.alpha(run, isDark ? 0.12 : 0.08) }
    var doneTint: String { Self.alpha(done, isDark ? 0.12 : 0.08) }
    var limitedTint: String { Self.alpha(limited, isDark ? 0.12 : 0.08) }
    var glassTint: String { Self.alpha(raised, isDark ? 0.62 : 0.66) }
    /// The card a list's rows sit on over the ground: the first of surface and raised that rises
    /// a step off it. ah's own surface does; an Omarchy theme's (its dark_background) sits below
    /// the ground, so its rows take the lighter background. A theme with neither (raised falls
    /// back to the foreground) gets a card mixed from its ground.
    var card: String {
        [surface, raised].first { rises($0, over: background) } ?? Self.mix(background, isDark ? text : "#ffffff", isDark ? 0.06 : 0.6)
    }
    /// A tile on a card (an agent's mark): raised, or a step above the card when raised is the
    /// card itself or no step at all.
    var tile: String {
        let darkJump = isDark && Self.luminance(raised) > Self.luminance(card) + Self.step
        return raised != card && !darkJump ? raised : Self.mix(card, isDark ? text : "#000000", isDark ? 0.08 : 0.05)
    }

    /// How far a dark layer may rise over the one below it and still read as a layer.
    private static let step = 0.08
    private func rises(_ layer: String, over ground: String) -> Bool {
        let l = Self.luminance(layer), g = Self.luminance(ground)
        return l > g && (!isDark || l < g + Self.step)
    }

    /// The relative luminance of "#rrggbb" (WCAG), 0 for anything unreadable.
    static func luminance(_ hex: String) -> Double {
        guard let value = value(hex) else { return 0 }
        let red: Double = linear[Int(value >> 16)], green: Double = linear[Int(value >> 8 & 0xff)], blue: Double = linear[Int(value & 0xff)]
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue
    }

    /// Each of a channel's 256 steps as light.
    private static let linear: [Double] = (0...255).map { step in
        let c = Double(step) / 255
        return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
    }

    /// "#rrggbb" as a number, whatever follows it; nil for anything shorter.
    private static func value(_ hex: String) -> UInt32? {
        var value: UInt32 = 0, digits = 0
        for byte in hex.utf8 {
            switch byte {
            case UInt8(ascii: "#") where digits == 0: continue
            case UInt8(ascii: "0")...UInt8(ascii: "9"): value = value << 4 | UInt32(byte - UInt8(ascii: "0"))
            case UInt8(ascii: "a")...UInt8(ascii: "f"): value = value << 4 | UInt32(byte - UInt8(ascii: "a") + 10)
            case UInt8(ascii: "A")...UInt8(ascii: "F"): value = value << 4 | UInt32(byte - UInt8(ascii: "A") + 10)
            default: return nil
            }
            digits += 1
            if digits == 6 { return value }
        }
        return nil
    }

    /// "#rrggbb" a fraction of the way from one color to another.
    static func mix(_ from: String, _ to: String, _ t: Double) -> String {
        let a = value(from) ?? 0, b = value(to) ?? 0
        var out = [UInt8(ascii: "#")]
        out.reserveCapacity(7)
        for shift: UInt32 in [16, 8, 0] {
            let own = Double(a >> shift & 0xff), other = Double(b >> shift & 0xff)
            let mixed = Int(min(255, max(0, (own + (other - own) * t).rounded())))
            out.append(hexDigits[mixed >> 4])
            out.append(hexDigits[mixed & 0xf])
        }
        return String(decoding: out, as: UTF8.self)
    }

    private static let hexDigits = Array("0123456789abcdef".utf8)

    /// A fill the system's white words and glyphs read on (a row's swipe actions): the color
    /// itself where white on it reaches 4.5:1, else darkened until it does. A dark palette's
    /// statuses are pale (salmon, amber, mint) to read on its dark ground, and white on them
    /// was under 2.3:1.
    static func underWhite(_ hex: String) -> String {
        var color = String(hex.prefix(7))
        var t = 0.0
        while contrastWithWhite(color) < 4.5, t < 0.9 {
            t += 0.05
            color = mix(hex, "#000000", t)
        }
        return color
    }

    static func contrastWithWhite(_ hex: String) -> Double { 1.05 / (luminance(hex) + 0.05) }

    /// "#rrggbb" with an alpha: "#rrggbbaa".
    static func alpha(_ hex: String, _ a: Double) -> String {
        let digits = hex.hasPrefix("#") ? String(hex.dropFirst().prefix(6)) : String(hex.prefix(6))
        return "#" + digits + String(format: "%02x", Int((a * 255).rounded()))
    }
}

/// The terminal's 16 colors plus ground, cursor and selection.
struct TerminalPalette: Hashable, Sendable {
    var background: String
    var foreground: String
    var cursor: String
    var selection: String
    /// black, red, green, yellow, blue, magenta, cyan, white, then the bright eight.
    var ansi: [String]

    /// A dark background (relative luminance under a half): bars over it go dark too.
    var isDark: Bool {
        let hex = background.trimmingCharacters(in: CharacterSet(charactersIn: "#"))
        guard hex.count == 6, UInt32(hex, radix: 16) != nil else { return true }
        return ThemePalette.luminance(background) < 0.5
    }

    // ah's sunken ground: the terminal sits in its panel like a code block.
    static let dark = TerminalPalette(
        background: "#15161f", foreground: "#e6e6ef", cursor: "#f47199", selection: "#3a3d55",
        ansi: ["#15161f", "#ff8a80", "#81d88a", "#f5b84b", "#82aaff", "#f47199", "#4dd9ea", "#c9cad3",
               "#5c5f77", "#ffa49c", "#a4e6ab", "#ffd27f", "#a6c3ff", "#ff9fbe", "#86e8f3", "#ffffff"]
    )

    static let light = TerminalPalette(
        background: "#fbfbfd", foreground: "#1c1d27", cursor: "#c2185b", selection: "#d6d8e3",
        ansi: ["#1c1d27", "#c62828", "#276b2b", "#8a5a00", "#1d4fb8", "#c2185b", "#00737d", "#5f6272",
               "#686b7a", "#e53935", "#2e7d32", "#a66d00", "#2962ff", "#d81b60", "#00838f", "#1c1d27"]
    )

    /// The way Omarchy maps colors.toml for its own terminals (`omarchyTerminal`).
    static func omarchy(_ theme: OmarchyTheme) -> TerminalPalette {
        let c = theme.colors
        let fg = c["foreground"] ?? "#ffffff"
        let bg = c["background"] ?? "#000000"
        func or(_ k: String, _ f: String) -> String { c[k] ?? c[f] ?? fg }
        return TerminalPalette(
            background: bg, foreground: fg, cursor: or("bright_foreground", "foreground"), selection: or("selection", "lighter_background"),
            ansi: [bg, or("red", "foreground"), or("green", "foreground"), or("yellow", "foreground"), or("blue", "foreground"), or("magenta", "foreground"), or("cyan", "foreground"), fg,
                   or("muted", "dark_foreground"), or("bright_red", "red"), or("bright_green", "green"), or("bright_yellow", "yellow"), or("bright_blue", "blue"), or("bright_magenta", "magenta"), or("bright_cyan", "cyan"), or("bright_foreground", "foreground")]
        )
    }
}

/// "#rrggbb" or "#rrggbbaa" to 0…1 components; nil when malformed.
func hexComponents(_ hex: String) -> (r: Double, g: Double, b: Double, a: Double)? {
    let digits = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
    guard digits.count == 6 || digits.count == 8, let value = UInt64(digits, radix: 16) else { return nil }
    if digits.count == 6 {
        return (Double((value >> 16) & 0xFF) / 255, Double((value >> 8) & 0xFF) / 255, Double(value & 0xFF) / 255, 1)
    }
    return (Double((value >> 24) & 0xFF) / 255, Double((value >> 16) & 0xFF) / 255, Double((value >> 8) & 0xFF) / 255, Double(value & 0xFF) / 255)
}
