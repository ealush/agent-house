import SwiftUI
import UIKit

/// A link's mark (`LinkMark`) as a picture a line of words carries, before them, at their size:
/// in an agent's selectable words (`ProseText`) an attachment, in a `Text` (`InlineText`) an
/// image. As the web's `LinkMarkIcon`: an SF Symbol in the link's colour, GitHub's mark in it
/// too, a session's agent's logo in its own colours (a white mark in ink, as a row draws it).
/// Not tied to the main actor: `InlineText` builds its `Text` off it.
enum LinkMarkImage {
    /// Between the mark and the words: a narrow space that never breaks, so the mark is never
    /// left at a line's end without them. Part of the link's words, so its chip takes it in.
    static let gap = String(LinkMark.drawn.dropFirst())

    /// The mark for `font`'s words: about as tall as their capitals and a third more, centred
    /// on them. `template`: drawn in whatever colour the text it's in has (a symbol, GitHub's
    /// mark, a white agent mark); else in its own colours (a logo).
    static func image(_ mark: LinkMark, font: UIFont) -> (image: UIImage, template: Bool)? {
        let height = (font.capHeight * 1.3).rounded(.up)
        if let name = mark.symbol ?? sessionSymbol(mark) {
            let config = UIImage.SymbolConfiguration(pointSize: font.pointSize * 0.85, weight: .medium)
            return UIImage(systemName: name, withConfiguration: config).map { ($0.withRenderingMode(.alwaysTemplate), true) }
        }
        switch mark {
        case .github:
            return UIImage(named: "GitHubMark").map { (sized($0, height: height).withRenderingMode(.alwaysTemplate), true) }
        case .session(let agent?):
            guard let key = AgentLogo.key(agent), let logo = UIImage(named: "Agents/\(key)") else { return nil }
            if AgentLogo.tiles.contains(key) {
                // A whole app icon, its own background: its corners rounded as a row's tile.
                let side = height * 1.1
                let tile = UIGraphicsImageRenderer(size: CGSize(width: side, height: side)).image { _ in
                    UIBezierPath(roundedRect: CGRect(x: 0, y: 0, width: side, height: side), cornerRadius: side * 0.24).addClip()
                    logo.draw(in: CGRect(x: 0, y: 0, width: side, height: side))
                }
                return (tile, false)
            }
            return (sized(logo, height: height * 1.1), logo.renderingMode == .alwaysTemplate)
        default:
            return nil
        }
    }

    /// The mark, then `gap`, for the start of a link's words in an attributed string: on their
    /// line, centred on their capitals, or in a chip on its box (`chip`). `tint`: the link's
    /// colour; `ink`: the words', for a white agent mark.
    static func attachment(_ mark: LinkMark, font: UIFont, chip: Bool, tint: UIColor, ink: UIColor) -> NSAttributedString? {
        guard let (image, template) = image(mark, font: font) else { return nil }
        let colour = sessionInk(mark, template: template) ? ink : tint
        let attachment = NSTextAttachment(image: template ? image.withTintColor(colour, renderingMode: .alwaysOriginal) : image)
        attachment.bounds = bounds(image.size, font: font, chip: chip)
        let out = NSMutableAttributedString(attachment: attachment)
        out.append(NSAttributedString(string: gap))
        // The link's font and colour from its first character on: a chip is laid out and
        // tinted by what its first character has (`ProseTextView.layoutChips`).
        out.addAttributes([.font: font, .foregroundColor: tint], range: NSRange(location: 0, length: out.length))
        return out
    }

    /// The mark, then `gap`, as a `Text` to put before a link's words: a flat picture at the
    /// words' size (a symbol image in a chip's `Text` came out squeezed to a sliver), a
    /// template one coloured as the text is, so it follows the theme. `chip`: as `attachment`.
    static func text(_ mark: LinkMark, font: UIFont, chip: Bool, tint: Color, ink: Color) -> Text? {
        guard let (image, template) = image(mark, font: font) else { return nil }
        let frame = bounds(image.size, font: font, chip: chip)
        let flat = UIGraphicsImageRenderer(size: frame.size).image { _ in image.draw(in: CGRect(origin: .zero, size: frame.size)) }
        let picture = Image(uiImage: flat.withRenderingMode(template ? .alwaysTemplate : .alwaysOriginal))
        let drawn = template ? Text(picture).foregroundColor(sessionInk(mark, template: template) ? ink : tint) : Text(picture)
        // A Text's image sits on the baseline: down by as much as the attachment's frame is.
        return Text("\(drawn.baselineOffset(frame.minY))\(Text(verbatim: gap))")
    }

    /// Its frame on the line: `height` tall at most. Beside a link's letters, centred on their
    /// capitals; in a chip, on the chip's box (`MentionChip.middle`), which reaches down to the
    /// descenders: there the eye measures it against the box, and on the capitals it sat high.
    /// Never under the descenders, where it would make its line taller than the next.
    static func bounds(_ size: CGSize, font: UIFont, chip: Bool) -> CGRect {
        let height = min(size.height, (font.capHeight * 1.45).rounded(.up))
        let width = size.height > 0 ? size.width * height / size.height : height
        let middle = chip ? MentionChip.middle(font) : font.capHeight / 2
        return CGRect(x: 0, y: max((middle - height / 2).rounded(), font.descender), width: width, height: height)
    }

    /// A shell's session: a terminal; an agent with no logo here: its initial, in a square.
    private static func sessionSymbol(_ mark: LinkMark) -> String? {
        guard case .session(let agent) = mark else { return nil }
        guard let agent else { return "terminal" }
        if AgentLogo.key(agent) != nil { return nil }
        let initial = AgentLogo.initial(agent).lowercased()
        return initial.count == 1 && initial.first!.isASCII && initial.first!.isLetter ? "\(initial).square" : "questionmark.square"
    }

    /// A white agent mark is drawn in the words' ink, not the link's colour.
    private static func sessionInk(_ mark: LinkMark, template: Bool) -> Bool {
        guard template, case .session(let agent?) = mark else { return false }
        return AgentLogo.key(agent) != nil
    }

    /// `image` scaled to `height`, its proportions kept.
    private static func sized(_ image: UIImage, height: CGFloat) -> UIImage {
        guard image.size.height > 0 else { return image }
        let size = CGSize(width: image.size.width * height / image.size.height, height: height)
        let format = UIGraphicsImageRendererFormat.preferred()
        let out = UIGraphicsImageRenderer(size: size, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        return out.withRenderingMode(image.renderingMode)
    }
}
