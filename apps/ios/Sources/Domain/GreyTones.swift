import Foundation

/// A theme's grey for words (`text2`, `muted`, `faint`): its own, moved toward its text's color only as far
/// as it takes to read at 4.5:1 on its background and on its surface. In most themes that grey is a
/// comment's in code, too faint for a time or a label. The web's rule (`greyTone`), and its colors.
enum GreyTones {
    static func grey(_ own: String, background: String, surface: String, text: String) -> String {
        grey(own, on: [background, surface], text: text)
    }

    static func grey(_ own: String, on grounds: [String], text: String) -> String {
        // The hardest of them; what reads there reads on the others.
        guard let under = grounds.min(by: { ThemePalette.contrast(own, $0) < ThemePalette.contrast(own, $1) }) else { return own }
        guard ThemePalette.contrast(own, under) < LinkTones.read else { return own }
        return (1...100).lazy.map { ThemePalette.mix(own, text, Double($0) / 100) }.first { ThemePalette.contrast($0, under) >= LinkTones.read } ?? text
    }
}
