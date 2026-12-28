import Foundation

/// A project's color: the same one in both clients and on every device, by its name alone. No pink (what
/// needs you), no cyan (at work), no green (finished) and no red. The web's rule (`projectColor.ts`,
/// `projectTones.ts`); `packages/protocol/room-cases.json` holds the two together.
enum ProjectColor {
    static let hues: [Double] = [48, 72, 100, 242, 264, 288, 312]

    /// Which of them a project has; none for the home folder, which is no project. FNV-1a: names that differ in their
    /// last letters only are far apart.
    static func hue(of project: String) -> Int? {
        guard !project.isEmpty, project != "Home" else { return nil }
        var n: UInt32 = 0x811c_9dc5
        for scalar in project.unicodeScalars { n = (n ^ scalar.value) &* 0x0100_0193 }
        return Int((n >> 15) % UInt32(hues.count))
    }

    /// It in a theme: as strong as it can be read in small type (4.5:1) on whatever a row of the Inbox stands on.
    static func color(_ hue: Int, in palette: ThemePalette) -> String {
        let grounds = [palette.raised, palette.surface].flatMap { [$0, ThemePalette.mix($0, palette.text, 0.05)] }
        let dark = ThemePalette.luminance(palette.text) > ThemePalette.luminance(palette.raised)
        for step in 0..<50 {
            let light: Double = dark ? 0.78 + Double(step) / 100 : 0.5 - Double(step) / 100
            for chroma in [dark ? 0.1 : 0.13, 0.08, 0.05] {
                guard let color = hex(light, chroma, hues[hue]) else { continue }
                if grounds.allSatisfy({ ThemePalette.contrast(color, $0) >= LinkTones.read }) { return color }
            }
        }
        return palette.text
    }

    /// A tone in a project's color: as light as it is, and only as colorful as `chroma`, or as a screen can so light.
    static func inHue(_ tone: String, _ hue: Int, _ chroma: Double) -> String {
        let light = { (tone: String) in ThemePalette.contrast(tone, "#000000") - 1 }
        let own = light(tone)
        var l = cbrt(own / 20), out = tone
        for _ in 0..<3 {
            var part = chroma, shown = hex(l, part, hues[hue])
            while shown == nil, part > 0 {
                part -= 0.001
                shown = hex(l, part, hues[hue])
            }
            guard let shown, light(shown) > 0 else { return out }
            out = shown
            l *= cbrt(own / light(out))
        }
        return out
    }

    /// An oklch color as the screen shows it; nil when no screen can.
    private static func hex(_ l: Double, _ c: Double, _ hue: Double) -> String? {
        let a: Double = c * cos(hue * .pi / 180), b: Double = c * sin(hue * .pi / 180)
        let x: Double = pow(l + 0.3963377774 * a + 0.2158037573 * b, 3)
        let y: Double = pow(l - 0.1055613458 * a - 0.0638541728 * b, 3)
        let z: Double = pow(l - 0.0894841775 * a - 1.291485548 * b, 3)
        let red: Double = 4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z
        let green: Double = -1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z
        let blue: Double = -0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z
        let rgb = [red, green, blue]
        guard rgb.allSatisfy({ $0 >= -0.001 && $0 <= 1.001 }) else { return nil }
        let bytes = rgb.map { v -> Int in
            let shown: Double = v <= 0.0031308 ? 12.92 * max(v, 0) : 1.055 * pow(min(v, 1), 1 / 2.4) - 0.055
            return Int((255 * shown).rounded())
        }
        return String(format: "#%02x%02x%02x", bytes[0], bytes[1], bytes[2])
    }
}

/// A session's page has a little of its project's color, so you see where you are before you read a word: the
/// ground takes it, what floats over it does as the box you write in, and your own messages take more of it. Code and
/// the agents' marks don't.
/// What lies on the ground is worked out anew for it, so words read as they do without one. The web's `rooms.ts`.
struct ProjectRoom: Hashable, Sendable {
    let hue: Int
    let color: String
    /// How far the ground goes toward it, and your message, in percent; and how much of its hue your message has.
    let ground: Int
    let bubble: Int
    let bubbleHue: Double
    /// What's under the box you write in.
    let platter: String
    /// Beside a list, on an iPad and a Mac, where a conversation is read on the surface in every theme.
    let wide: Bool

    /// This far, or as far as the words there allow. Then your message takes that color's hue, as much of it for all seven:
    /// mixed alone, a warm one and a blue ground make grey. The web's `ROOM`.
    static func most(dark: Bool) -> (ground: Int, bubble: Int, hue: Double) {
        dark ? (11, 30, 0.046) : (3, 12, 0.026)
    }
    /// What you write reads on the box in a dark room, with a step to spare for a quote's card there.
    static let onTheBox = LinkTones.read * 1.2
    /// A sign that was fainter than words need already gets hardly fainter.
    static let hardly = 0.95
}

extension ThemePalette {
    /// This theme in a project's room: a phone's, or a `wide` one's beside a list.
    func inRoom(_ hue: Int, wide: Bool = false) -> ThemePalette {
        let own = self, color = ProjectColor.color(hue, in: self)
        let most = ProjectRoom.most(dark: isDark), bubbleHue = most.hue
        var ground = most.ground, bubble = most.bubble
        let tint = { (tone: String, part: Int) in Self.mix(tone, color, Double(part) / 100) }
        // What works and what waits read as they do without a room, or as words must.
        let signs = [run, limited], plain = [own.background, own.surface]
        let least = plain.map { under in signs.map { min(LinkTones.read, ProjectRoom.hardly * Self.contrast($0, under)) } }
        var grounds = plain.map { tint($0, ground) }
        let read = { (grounds: [String]) in
            zip(grounds, least).allSatisfy { under, least in zip(signs, least).allSatisfy { Self.contrast($0, under) >= $1 } }
        }
        while ground > 0, !read(grounds) {
            ground -= 1
            grounds = plain.map { tint($0, ground) }
        }
        var room = self
        room.background = grounds[0]
        room.surface = grounds[1]
        // Your own words keep 7:1 on your message, or what they have on the web's without a room, on a wide page and a phone's.
        let words = { (palette: ThemePalette, bubble: (String) -> String) -> [Double] in
            let wide = Self.contrast(palette.text, bubble(palette.surface))
            return palette.reading == palette.surface ? [wide, wide] : [wide, Self.contrast(palette.text, bubble(palette.reading))]
        }
        let kept = words(own) { ReadingTones.bubble(on: $0, in: own, of: own.text, 0.08) }.map { max(LinkTones.read, min(ReadingTones.read, $0)) }
        let tinted = room
        while bubble > ground {
            let now = words(tinted) { ReadingTones.bubble(on: $0, in: tinted, of: color, Double(bubble) / 100) { ProjectColor.inHue($0, hue, bubbleHue) } }
            guard zip(now, kept).contains(where: { $0 < $1 }) else { break }
            bubble -= 1
        }
        let grey = { (tone: String) in GreyTones.grey(tone, background: room.background, surface: room.surface, text: own.text) }
        room.text2 = grey(text2)
        room.muted = grey(muted)
        room.faint = grey(faint)
        // A green, a red and the accent keep their hue: lighter in a dark theme, darker in a light one, as far as they read
        // today; the brand's marks (3:1) as far as they're seen.
        let held = { (sign: String, least: Double) -> String in
            let far = own.isDark ? "#ffffff" : "#000000"
            let enough = { (tone: String) in
                Self.contrast(tone, room.background) >= min(least, Self.contrast(sign, own.background))
                    && Self.contrast(tone, room.surface) >= min(least, Self.contrast(sign, own.surface))
            }
            return (0...100).lazy.map { Self.mix(sign, far, Double($0) / 100) }.first(where: enough) ?? far
        }
        room.done = held(done, LinkTones.read)
        room.danger = held(danger, LinkTones.read)
        room.accent = held(accent, LinkTones.read)
        room.brand = held(brand, 3)
        room.room = ProjectRoom(
            hue: hue, color: color, ground: ground, bubble: bubble, bubbleHue: bubbleHue,
            platter: isDark ? lifted(tint(raised, ground), over: wide ? room.surface : room.reading, was: wide ? surface : reading) : room.surface,
            wide: wide
        )
        return room
    }

    /// The solid ground under what floats over a page as glass, the box you write in among it: raised, in a light
    /// theme the surface. In a room it has as much of its color as the ground (`ProjectRoom.platter`).
    var platter: String { room?.platter ?? (isDark ? raised : surface) }

    /// A dark room's, whose ground is `reading`, which `was` the theme's own: lifted until it's as far off the room as
    /// raised is off that, or as its words allow: a quote's card on it, a step further, reads too (Everforest's didn't, nor
    /// what you write there).
    private func lifted(_ platter: String, over reading: String, was: String) -> String {
        let far = max(ReadingTones.small, Self.contrast(raised, was))
        let full = (0...100).lazy.map { Self.mix(platter, "#ffffff", Double($0) / 100) }
            .first { Self.luminance($0) > Self.luminance(reading) && Self.contrast($0, reading) >= far } ?? "#ffffff"
        return (0...100).lazy.map { Self.mix(full, reading, Double($0) / 100) }
            .first { Self.contrast(text, $0) >= ProjectRoom.onTheBox || Self.contrast($0, reading) <= ReadingTones.small } ?? full
    }
}
