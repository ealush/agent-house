import SwiftUI
import UIKit

/// What a run of prose is drawn with: whether its lists may be points (`Markdown.points`), and how
/// the pull requests it names stand now (`PullStands`). A value, so only a mark that changed draws again.
struct ProsePoints: Hashable {
    struct Shown: Hashable {
        let mark: PullStand.Mark
        /// The mark in words.
        let words: String
    }

    /// An agent's own words: a list whose every item opens in bold, or with a pull request's name, is points.
    var lists = false
    /// The host says how they stand: a point's pull request needs no mark at its name, and a name opens its card.
    var live = false
    /// By `PullStands.key`: those a mark can come for (in a repository the host reviews), and those it has come for.
    var names: Set<String> = []
    var shown: [String: Shown] = [:]
    /// The words are one point's opening paragraph, by itself, and what stands before them.
    var opens: Opening?

    struct Opening: Hashable {
        var number: Int?
        /// How wide its list's numbers are (`ProseText.numbers`), and whether a mark's place comes after them.
        var column: CGFloat
        var marked: Bool
    }

    static let none = ProsePoints()

    subscript(_ pull: PullRef?) -> Shown? { pull.flatMap { shown[PullStands.key($0)] } }

    /// Whether a mark can come for it, so there's room for one.
    func marks(_ pull: PullRef?) -> Bool { live && pull.map { names.contains(PullStands.key($0)) } == true }

    func opening(_ opens: Opening) -> ProsePoints {
        var points = self
        points.opens = opens
        return points
    }

    @MainActor
    init(lists: Bool, pulls: [PullRef], stands: PullStands?) {
        self.lists = lists
        guard !pulls.isEmpty, let stands, stands.serves else { return }
        live = true
        names = Set(pulls.map(PullStands.key))
        for pull in pulls { if let word = stands[pull] { shown[PullStands.key(pull)] = Shown(mark: word.mark, words: word.said) } }
    }

    private init() {}
}

extension PullWord {
    /// In words, a moment written as this device writes one: with its day when that isn't today.
    var said: String {
        words {
            let at = Date(timeIntervalSince1970: $0)
            return at.formatted(date: Calendar.current.isDateInToday(at) ? .omitted : .abbreviated, time: .shortened)
        }
    }
}

/// How a pull request stands, as the mark where its point's bullet would be, and before its name in a chip.
/// ah's web/gui/Points.tsx draws the same.
enum PointMark {
    /// As tall as its letters reach, its middle on the capitals' middle: a picture that reaches further makes its
    /// line taller, also one of a fixed height.
    static func side(_ font: UIFont) -> CGFloat {
        min(2 * font.ascender - font.capHeight, font.capHeight - 2 * font.descender).rounded(.down)
    }

    /// Where it ends under its letters' baseline.
    static func bottom(_ font: UIFont) -> CGFloat {
        let middle = ((font.capHeight - side(font)) / 2).rounded()
        return min(max(middle, font.descender), font.ascender - side(font))
    }

    /// Each its own: they're told apart without their color. `nil`: a shape drawn here (`merge`), since the system's
    /// for it is an open one's arrow but for a detail.
    static func symbol(_ mark: PullStand.Mark) -> String? {
        switch mark {
        case .pass: "checkmark"
        case .fail: "xmark"
        case .pending: "clock"
        case .old: "clock.arrow.circlepath"
        case .closed: "nosign"
        case .missing: "questionmark"
        case .merged: nil
        case .draft: "pencil"
        case .open: "arrow.triangle.pull"
        }
    }

    static func tone(_ mark: PullStand.Mark, _ theme: Theme) -> Color {
        switch mark {
        case .pass, .merged: theme.done
        case .fail: theme.danger
        case .pending: theme.run
        case .closed, .draft, .open, .old, .missing: theme.muted
        }
    }

    /// What stands in a bullet's place: a dot, how the pull request stands, or (`dot` false) only the room
    /// for it. All as wide, so a mark that comes later moves no word.
    @MainActor
    static func attachment(_ shown: ProsePoints.Shown?, dot: Bool, font: UIFont, theme: Theme, traits: UITraitCollection) -> NSAttributedString {
        let side = side(font)
        let attachment = NSTextAttachment(image: image(shown?.mark, dot: dot, side: side, theme: theme, traits: traits))
        // Its letters are raised to the middle of their line; it stands as high by its own place (`.pointMark`).
        attachment.bounds = CGRect(x: 0, y: bottom(font) + MentionChip.leading(font) / 2, width: side, height: side)
        attachment.accessibilityLabel = shown?.words
        let out = NSMutableAttributedString(attachment: attachment)
        out.addAttributes([.font: font, .foregroundColor: UIColor(theme.muted), .pointMark: true], range: NSRange(location: 0, length: out.length))
        return out
    }

    /// Before a name in a chip, where the pull request's arrows are when nothing is known of it.
    @MainActor
    static func lead(_ shown: ProsePoints.Shown, font: UIFont, tint: UIColor, theme: Theme, traits: UITraitCollection) -> NSAttributedString? {
        guard let image = glyph(shown.mark, size: font.pointSize * 0.85, color: UIColor(tone(shown.mark, theme)), traits: traits) else { return nil }
        let attachment = NSTextAttachment(image: image)
        attachment.bounds = LinkMarkImage.bounds(image.size, font: font, chip: true)
        attachment.accessibilityLabel = shown.words
        let out = NSMutableAttributedString(attachment: attachment)
        out.append(NSAttributedString(string: LinkMarkImage.gap))
        out.addAttributes([.font: font, .foregroundColor: tint], range: NSRange(location: 0, length: out.length))
        return out
    }

    /// The same in a table's words, which are a `Text` (as `LinkMarkImage.text`); `shown` nil: the arrows, till its
    /// mark comes. All in one box: a mark that comes or changes moves no word and no row.
    static func text(_ shown: ProsePoints.Shown?, font: UIFont, theme: Theme, traits: UITraitCollection) -> Text? {
        let image = if let shown { glyph(shown.mark, size: font.pointSize * 0.85, color: UIColor(tone(shown.mark, theme)), traits: traits) } else {
            LinkMarkImage.image(.pull, font: font)?.image.withTintColor(theme.mention.words.resolvedColor(with: traits), renderingMode: .alwaysOriginal)
        }
        guard let image else { return nil }
        let side = (font.capHeight * 1.45).rounded(.up)
        let frame = LinkMarkImage.bounds(CGSize(width: side, height: side), font: font, chip: true)
        let fit = min(1, side / image.size.width, side / image.size.height)
        let size = CGSize(width: image.size.width * fit, height: image.size.height * fit)
        let flat = UIGraphicsImageRenderer(size: frame.size).image { _ in
            image.draw(in: CGRect(x: (side - size.width) / 2, y: (side - size.height) / 2, width: size.width, height: size.height))
        }
        let picture = Text(Image(uiImage: flat.withRenderingMode(.alwaysOriginal)))
        let mark = shown.map { picture.accessibilityLabel(Text($0.words)) } ?? picture
        return Text("\(mark.baselineOffset(frame.minY))\(Text(verbatim: LinkMarkImage.gap))")
    }

    private static func glyph(_ mark: PullStand.Mark, size: CGFloat, color: UIColor, traits: UITraitCollection) -> UIImage? {
        let color = color.resolvedColor(with: traits)
        guard let symbol = symbol(mark) else { return merge(size, color) }
        return UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: size, weight: .semibold))?
            .withTintColor(color, renderingMode: .alwaysOriginal)
    }

    /// A branch that ends in another: the web's own (`merge` in web/icons.tsx), on its grid of 24.
    private static func merge(_ size: CGFloat, _ color: UIColor) -> UIImage {
        let side = (size * 1.2).rounded(.up)
        return UIGraphicsImageRenderer(size: CGSize(width: side, height: side)).image { context in
            context.cgContext.scaleBy(x: side / 24, y: side / 24)
            let path = UIBezierPath()
            path.move(to: CGPoint(x: 6, y: 21))
            path.addLine(to: CGPoint(x: 6, y: 9))
            path.addArc(withCenter: CGPoint(x: 15, y: 9), radius: 9, startAngle: .pi, endAngle: .pi / 2, clockwise: false)
            for center in [CGPoint(x: 18, y: 18), CGPoint(x: 6, y: 6)] {
                path.move(to: CGPoint(x: center.x + 3, y: center.y))
                path.addArc(withCenter: center, radius: 3, startAngle: 0, endAngle: 2 * .pi, clockwise: true)
            }
            path.lineWidth = 2.6
            path.lineCapStyle = .round
            path.lineJoinStyle = .round
            color.setStroke()
            path.stroke()
        }.withRenderingMode(.alwaysOriginal)
    }

    static func image(_ mark: PullStand.Mark?, dot: Bool, side: CGFloat, theme: Theme, traits: UITraitCollection) -> UIImage {
        UIGraphicsImageRenderer(size: CGSize(width: side, height: side)).image { _ in
            let box = CGRect(x: 0, y: 0, width: side, height: side)
            guard let mark else {
                guard dot else { return }
                let r = (side * 0.105).rounded(.up)
                UIColor(theme.muted).resolvedColor(with: traits).setFill()
                UIBezierPath(ovalIn: CGRect(x: box.midX - r, y: box.midY - r, width: 2 * r, height: 2 * r)).fill()
                return
            }
            let tone = UIColor(tone(mark, theme)).resolvedColor(with: traits)
            var ink = tone
            switch mark {
            case .fail:
                // The one that needs somebody is the one that's filled.
                tone.setFill()
                UIBezierPath(ovalIn: box).fill()
                ink = theme.uiBackground
            case .pass, .merged, .pending:
                tone.withAlphaComponent(0.16).setFill()
                UIBezierPath(ovalIn: box).fill()
            case .closed, .draft, .open, .old, .missing:
                UIColor(theme.lineStrong).resolvedColor(with: traits).setStroke()
                let ring = UIBezierPath(ovalIn: box.insetBy(dx: 0.5, dy: 0.5))
                ring.lineWidth = 1
                ring.stroke()
            }
            guard let glyph = glyph(mark, size: side * 0.55, color: ink, traits: traits) else { return }
            glyph.draw(at: CGPoint(x: box.midX - glyph.size.width / 2, y: box.midY - glyph.size.height / 2))
        }
    }
}

extension NSAttributedString.Key {
    /// The one character between a point's opening and what follows it: a space where that fits beside it
    /// whole, else a line's end (`ProseTextView.foldPoints`). Its value: what the agent had there, to copy.
    static let pointBreak = NSAttributedString.Key("ah.pointBreak")
    /// A point's mark. It isn't raised with the letters beside it (`ProseText.paragraph`): so its line has its whole set
    /// height whatever the mark's size, and every point's line is equally tall.
    static let pointMark = NSAttributedString.Key("ah.pointMark")
    /// The name of the pull request a point is about: a link, and no chip.
    static let pullName = NSAttributedString.Key("ah.pullName")
}

extension NSAttributedString {
    /// Its words as the agent wrote them, wherever a point's lines were broken to fit.
    func said(in range: NSRange) -> String {
        let out = NSMutableString(string: attributedSubstring(from: range).string)
        enumerateAttribute(.pointBreak, in: range, options: .reverse) { value, at, _ in
            guard let was = value as? String else { return }
            out.replaceCharacters(in: NSRange(location: at.location - range.location, length: at.length), with: was)
        }
        return out as String
    }

    /// The same text with what follows each point's opening beside it where it fits there whole at `width`,
    /// else under it; nil when that's how it is already. As long as it was: every place in it stays.
    func foldingPoints(_ width: CGFloat) -> NSAttributedString? {
        var out: NSMutableAttributedString?
        let words = string as NSString
        enumerateAttribute(.pointBreak, in: NSRange(location: 0, length: length)) { value, at, _ in
            guard value != nil else { return }
            var line = words.paragraphRange(for: at)
            if line.length > 0, words.character(at: NSMaxRange(line) - 1) == 0x0A { line.length -= 1 }
            // After its marker's tab.
            let tab = words.range(of: "\t", range: line)
            let start = tab.location == NSNotFound || tab.location > at.location ? line.location : NSMaxRange(tab)
            let rest = NSRange(location: NSMaxRange(at), length: NSMaxRange(line) - NSMaxRange(at))
            let style = attribute(.paragraphStyle, at: at.location, effectiveRange: nil) as? NSParagraphStyle
            let room = width - (tab.location == NSNotFound ? 0 : style?.tabStops.first?.location ?? style?.headIndent ?? 0)
            let one = NSMutableAttributedString(attributedString: attributedSubstring(from: NSRange(location: start, length: at.location - start)))
            one.append(NSAttributedString(string: " ", attributes: attributes(at: at.location, effectiveRange: nil)))
            one.append(attributedSubstring(from: rest))
            one.removeAttribute(.paragraphStyle, range: NSRange(location: 0, length: one.length))
            let beside = words.range(of: "\u{2028}", range: rest).location == NSNotFound && ceil(one.size().width) <= room
            let now = beside ? " " : "\u{2028}"
            guard words.substring(with: at) != now else { return }
            let folded = out ?? NSMutableAttributedString(attributedString: self)
            folded.replaceCharacters(in: at, with: now)
            out = folded
        }
        return out
    }
}

private extension NSString {
    func range(of text: String, range: NSRange) -> NSRange { self.range(of: text, options: [], range: range) }
}

/// Asks how the pull requests in a message stand while it's on screen (`PullStands`): all of them when it comes,
/// and each again in its time.
struct AsksPullStands: ViewModifier {
    let pulls: [PullRef]
    let stands: PullStands?

    func body(content: Content) -> some View {
        content.background {
            if let stands, stands.serves, !pulls.isEmpty {
                Color.clear.task(id: pulls) {
                    pulls.forEach(stands.show)
                    defer { pulls.forEach(stands.hide) }
                    while !Task.isCancelled {
                        try? await Task.sleep(for: .seconds(PullStands.step))
                        if !Task.isCancelled, UIApplication.shared.applicationState != .background { stands.tick() }
                    }
                }
                // Back after a while, what stood when you left isn't today's.
                .onReceive(NotificationCenter.default.publisher(for: UIApplication.willEnterForegroundNotification)) { _ in stands.tick() }
            }
        }
    }
}

/// What a pull request's name opens: what it's called, how it stands, and its review, or its page on GitHub when
/// it's no pull request (an issue, say). It opens; it never merges.
struct PullCard: View {
    let pull: PullRef
    let stands: PullStands
    let theme: Theme
    let review: @MainActor () -> Void
    var gitHub: @MainActor (URL) -> Void = { _ in }
    /// What it says changed, and its size may have.
    var changed: @MainActor () -> Void = {}
    @Environment(\.dynamicTypeSize) private var typeSize

    private var title: String? { (stands[pull]?.stand?.title).flatMap { $0.isEmpty ? nil : $0 } }
    private var words: String { stands[pull]?.said ?? "Asking GitHub how it stands" }

    var body: some View {
        // Taller than the room there is by its name (the largest text): it scrolls.
        ViewThatFits(in: .vertical) {
            card
            ScrollView { card }
        }
        .onChange(of: "\(title ?? "")\n\(words)") { changed() }
    }

    private var card: some View {
        // At the largest sizes the button takes a card's whole width: it stands under the words.
        let under = typeSize.isAccessibilitySize
        let layout = under ? AnyLayout(VStackLayout(alignment: .leading, spacing: 12)) : AnyLayout(HStackLayout(spacing: 16))
        return layout {
            VStack(alignment: .leading, spacing: 2) {
                Text(title ?? pull.label)
                    .font(.ah(.subheadline).weight(.semibold))
                    .foregroundStyle(Color(uiColor: theme.float(\.text)))
                    .lineLimit(under ? nil : 3)
                    .multilineTextAlignment(.leading)
                Text(title == nil ? words : "\(pull.label) · \(words)")
                    .font(.ah(.footnote))
                    .foregroundStyle(Color(uiColor: theme.float(\.muted)))
            }
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityElement(children: .combine)
            Button {
                guard stands[pull] == .missing, let page = pull.page else { return review() }
                gitHub(page)
            } label: {
                Text(stands[pull] == .missing ? "Open on GitHub" : "Review")
                    .font(.ah(.subheadline).weight(.medium))
                    .foregroundStyle(Color(uiColor: theme.float(\.text)))
                    .padding(.horizontal, 14)
                    .padding(.vertical, under ? 8 : 0)
                    .frame(maxWidth: under ? .infinity : nil, minHeight: 44)
                    .overlay { RoundedRectangle(cornerRadius: 22).strokeBorder(Color(uiColor: theme.float(\.edge))) }
                    .contentShape(RoundedRectangle(cornerRadius: 22))
            }
            .buttonStyle(.plain)
            .fixedSize(horizontal: !under, vertical: true)
        }
        .padding(.leading, 16)
        .padding(.trailing, under ? 16 : 12)
        .padding(.vertical, 12)
    }

    /// Beside the name pressed (`rect` in `view`): the system's popover, on a phone too.
    @MainActor
    static func open(_ pull: PullRef, stands: PullStands, theme: Theme, from view: UIView, at rect: CGRect, review: @escaping @MainActor () -> Void) {
        guard var top = view.window?.rootViewController else { return review() }
        stands.look(pull)
        while let presented = top.presentedViewController { top = presented }
        let card = PullCardController(rootView: PullCard(pull: pull, stands: stands, theme: theme) {})
        card.rootView = PullCard(pull: pull, stands: stands, theme: theme, review: { [weak card] in
            Haptics.tap()
            card?.dismiss(animated: true)
            review()
        }, gitHub: { [weak card] page in
            card?.dismiss(animated: true)
            UIApplication.shared.open(page)
        }, changed: { [weak card] in card?.fit() })
        card.widest = min(360, (view.window?.bounds.width ?? 360) - 32)
        card.fit()
        card.overrideUserInterfaceStyle = theme.interfaceStyle
        card.modalPresentationStyle = .popover
        card.popoverPresentationController?.sourceView = view
        card.popoverPresentationController?.sourceRect = rect
        card.popoverPresentationController?.permittedArrowDirections = [.up, .down]
        #if targetEnvironment(macCatalyst)
        // A Mac draws a popover itself, its rim, its arrow and its shadow, and takes no ground of ours: only the tone in it.
        card.view.backgroundColor = theme.float(\.ground)
        card.popoverPresentationController?.backgroundColor = theme.float(\.ground)
        #else
        // Its ground is the popover's, one shape with the arrow: what scrolls in it stays inside the corners.
        card.view.backgroundColor = .clear
        card.view.layer.cornerRadius = Corner.card
        card.view.clipsToBounds = true
        FloatBackground.theme = theme
        card.popoverPresentationController?.popoverBackgroundViewClass = FloatBackground.self
        #endif
        card.popoverPresentationController?.delegate = card
        Haptics.tap()
        top.present(card, animated: true)
    }
}

/// A popover on a phone too, never a sheet.
private final class PullCardController: UIHostingController<PullCard>, UIPopoverPresentationControllerDelegate {
    var widest: CGFloat = 360

    override func viewDidLoad() {
        super.viewDidLoad()
        // Text made larger or smaller while it's open: as tall as its words again.
        registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (card: PullCardController, _) in card.fit() }
    }

    /// As wide as its words, up to `widest`.
    func fit() { preferredContentSize = sizeThatFits(in: CGSize(width: widest, height: .greatestFiniteMagnitude)) }

    func adaptivePresentationStyle(for controller: UIPresentationController, traitCollection: UITraitCollection) -> UIModalPresentationStyle { .none }
}
