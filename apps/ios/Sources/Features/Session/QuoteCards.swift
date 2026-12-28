import SwiftUI
import UIKit

/// A quote in the box's text: one character, as tall as its card. It carries the quote, so that
/// text cut, deleted and put back by Undo brings its own with it.
final class QuoteAttachment: NSTextAttachment {
    let quote: ComposerModel.Snippet
    /// The card's words, by the size of the text round it.
    let font: UIFont

    init(_ quote: ComposerModel.Snippet, font: UIFont) {
        self.quote = quote
        self.font = font
        super.init(data: nil, ofType: nil)
        // Nothing of its own to see: with no picture at all the system draws a document there.
        image = UIImage()
    }

    /// From an archive (a drag out and back in): no quote of ours, and no character either.
    required init?(coder: NSCoder) { nil }

    static func font(in text: UIFont) -> UIFont { text.withSize((text.pointSize * 0.88).rounded()) }

    private func bounds(in line: CGRect, padding: CGFloat) -> CGRect {
        let width = max(80, line.width - padding * 2)
        return CGRect(x: 0, y: font.descender, width: width, height: QuoteCard.height(quote.quoted, width: width, font: font) + QuoteCard.apart * 2)
    }

    /// The box's own layout.
    override func attachmentBounds(for attributes: [NSAttributedString.Key: Any], location: any NSTextLocation, textContainer: NSTextContainer?, proposedLineFragment: CGRect, position: CGPoint) -> CGRect {
        bounds(in: proposedLineFragment, padding: textContainer?.lineFragmentPadding ?? 0)
    }

    /// A string measured by itself (`ComposerTextView.fitting`).
    override func attachmentBounds(for textContainer: NSTextContainer?, proposedLineFragment lineFrag: CGRect, glyphPosition position: CGPoint, characterIndex charIndex: Int) -> CGRect {
        bounds(in: lineFrag, padding: textContainer?.lineFragmentPadding ?? 0)
    }
}

/// A quote as a reply shows it: a bar down its side, its first lines, ✕ in the corner. Drawn over
/// its character in the box; a tap opens it to edit.
final class QuoteCard: UIView {
    struct Colors: Equatable {
        var ground = UIColor.secondarySystemFill, bar = UIColor.tertiaryLabel, marked = UIColor.tintColor, words = UIColor.secondaryLabel, cross = UIColor.tertiaryLabel
    }

    /// Between two cards, or a card and the words over and under it.
    nonisolated static let apart: CGFloat = 3
    private nonisolated static let lines = 3
    private nonisolated static let cross: CGFloat = 32
    private nonisolated static let barWidth: CGFloat = 3
    /// The card's inside: before the bar, between it and the words, over and under them.
    private nonisolated static let lead: CGFloat = 10, gap: CGFloat = 9, inside: CGFloat = 8

    private let bar = UIView()
    private let label = UILabel()
    private let remove = UIButton(type: .system)
    private let open = UIButton(type: .custom)
    private var rightToLeft = false

    /// Not the main actor's alone: its character measures itself wherever the text is laid out.
    nonisolated static func height(_ words: String, width: CGFloat, font: UIFont) -> CGFloat {
        let room = max(20, width - lead - barWidth - gap - cross)
        let measured = (words as NSString).boundingRect(with: CGSize(width: room, height: .greatestFiniteMagnitude), options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: [.font: font], context: nil).height
        return max(cross, ceil(min(measured, font.lineHeight * CGFloat(lines) + 1)) + inside * 2)
    }

    init(onOpen: @escaping () -> Void, onRemove: @escaping () -> Void) {
        super.init(frame: .zero)
        layer.cornerRadius = 12
        layer.cornerCurve = .continuous
        bar.layer.cornerRadius = Self.barWidth / 2
        bar.isUserInteractionEnabled = false
        label.numberOfLines = Self.lines
        label.lineBreakMode = .byTruncatingTail
        label.isAccessibilityElement = false
        open.addAction(UIAction { _ in onOpen() }, for: .primaryActionTriggered)
        open.accessibilityIdentifier = "snippet-chip-quote"
        open.accessibilityHint = "Opens popover to edit this text"
        remove.setImage(UIImage(systemName: "xmark.circle.fill", withConfiguration: UIImage.SymbolConfiguration(pointSize: 17).applying(UIImage.SymbolConfiguration(hierarchicalColor: .secondaryLabel))), for: .normal)
        remove.addAction(UIAction { _ in onRemove() }, for: .primaryActionTriggered)
        remove.accessibilityLabel = "Remove \(ComposerModel.Snippet.Kind.quote.title)"
        for view in [bar, label, open, remove] { addSubview(view) }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    /// `marked`: it's selected, or a first Backspace is about it.
    func show(_ quote: ComposerModel.Snippet, font: UIFont, colors: Colors, marked: Bool) {
        let words = quote.quoted
        if label.text != words { label.text = words }
        label.font = font
        label.textColor = colors.words
        bar.backgroundColor = colors.bar
        backgroundColor = colors.ground
        remove.tintColor = colors.cross
        layer.borderWidth = marked ? 2 : 0
        layer.borderColor = colors.marked.resolvedColor(with: traitCollection).cgColor
        // A Hebrew or Arabic quote reads from the right, its bar there too. Its ✕ stays in the corner.
        rightToLeft = Bidi.firstStrong(words) == .rightToLeft
        label.textAlignment = rightToLeft ? .right : .left
        open.accessibilityLabel = "\(quote.kind.title), \(quote.body.count) characters, \(quote.preview)"
        open.accessibilityTraits = marked ? [.button, .selected] : .button
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let cross = Self.cross, height = bounds.height
        remove.frame = CGRect(x: bounds.width - cross, y: 0, width: cross, height: min(cross, height))
        open.frame = CGRect(x: 0, y: 0, width: bounds.width - cross, height: height)
        let room = bounds.width - Self.lead - Self.barWidth - Self.gap - cross
        let inner = CGRect(x: 0, y: Self.inside, width: 0, height: max(0, height - Self.inside * 2))
        if rightToLeft {
            label.frame = CGRect(x: Self.lead, y: inner.minY, width: room, height: inner.height)
            bar.frame = CGRect(x: Self.lead + room + Self.gap, y: inner.minY, width: Self.barWidth, height: inner.height)
        } else {
            bar.frame = CGRect(x: Self.lead, y: inner.minY, width: Self.barWidth, height: inner.height)
            label.frame = CGRect(x: Self.lead + Self.barWidth + Self.gap, y: inner.minY, width: room, height: inner.height)
        }
    }
}
