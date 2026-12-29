import Foundation

/// A project's color, for its small name in a list and never a page's ground: the same one in both clients and on
/// every device, by its name alone. No pink (what needs you), no cyan (at work), no green (finished) and no red. The
/// web's rule (`projectColor.ts`, `projectTones.ts`); `packages/protocol/room-cases.json` holds the two together.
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
