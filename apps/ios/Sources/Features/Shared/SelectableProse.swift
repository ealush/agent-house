import SwiftUI
import UIKit

/// What selected words add to their edit menu, after Copy: the message's own actions, given
/// the words.
struct TextMenu: Sendable {
    /// What's selected, two ways.
    struct Selected: Sendable {
        /// As Markdown, to copy or quote: prose's list markers as Markdown's, code in its fence.
        let markdown: String
        /// The words alone, to send a terminal: code without its fence, cells without bars.
        let plain: String
    }

    let items: @MainActor @Sendable (_ selected: Selected) -> [UIMenuElement]
}

private struct TextMenuKey: EnvironmentKey {
    static let defaultValue: TextMenu? = nil
}

extension EnvironmentValues {
    /// Set, Markdown's prose is UIKit text you can select: press and hold picks a word,
    /// dragging on picks what the finger passes, and letting go shows the edit menu with
    /// these items after the system's.
    var textMenu: TextMenu? {
        get { self[TextMenuKey.self] }
        set { self[TextMenuKey.self] = newValue }
    }
}

extension NSAttributedString.Key {
    /// The Markdown a stretch of prose was drawn from: its block's, or its list item's
    /// (`MarkdownSource`), which a swipe on it quotes. A `QuoteSource`: one for each block, so
    /// two blocks with the same words stay two.
    static let quoteSource = NSAttributedString.Key("ah.quoteSource")
}

/// A block's Markdown on its prose (`.quoteSource`): equal only to itself.
final class QuoteSource: NSObject {
    let text: String
    init(_ text: String) { self.text = text }
}

/// A block drawn in SwiftUI, marked with the Markdown it was drawn from, which a swipe on it
/// quotes (`TranscriptCell`): what `.quoteSource` is to selectable prose. With no source, what
/// it's behind has nothing to quote (a tool's step), and a swipe there quotes nothing.
struct QuoteMark: UIViewRepresentable {
    let source: String

    func makeUIView(context: Context) -> QuoteMarkView {
        let view = QuoteMarkView()
        view.isUserInteractionEnabled = false
        view.backgroundColor = .clear
        return view
    }

    func updateUIView(_ view: QuoteMarkView, context: Context) {
        view.source = source
    }
}

final class QuoteMarkView: UIView {
    var source = ""
}

/// A run of paragraphs, headings and lists (`Markdown.runs`) as one text view, so a selection
/// can cross them, drawn in the faces, colors and spacing of MarkdownView's SwiftUI text.
struct SelectableProse: UIViewRepresentable {
    let blocks: [MarkdownBlock]
    var compact = false
    let menu: TextMenu
    /// Each block's own Markdown, kept on its words (`.quoteSource`).
    var sources: [MarkdownSource]? = nil
    /// Its points, and how the pull requests it names stand.
    var points = ProsePoints.none
    /// Opens a pull request's card at its name (its place in the view); none where a name opens the review at once.
    var pullCard: (@MainActor (PullRef, UIView, CGRect) -> Void)? = nil
    @Environment(\.theme) private var theme
    @Environment(\.proseInk) private var ink
    @Environment(\.openURL) private var openURL
    @Environment(\.colorScheme) private var scheme
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.messageTapped) private var messageTapped
    @Environment(\.selectsAcross) private var selectsAcross

    func makeCoordinator() -> Coordinator { Coordinator() }

    private var look: Look {
        Look(theme: theme, ink: ink, compact: compact, scheme: scheme, typeSize: typeSize, scale: AppTextScale.shared.factor, points: points)
    }

    func makeUIView(context: Context) -> UITextView {
        let look = look
        let key = ProseViewCache.Key(blocks: blocks, look: look, sources: sources)
        let view: ProseTextView
        if let cached = ProseViewCache.shared.take(for: key) {
            view = cached.view
            context.coordinator.shown = (blocks, look, sources)
            context.coordinator.cacheKey = key
            context.coordinator.fits = cached.fits
        } else {
            view = ProseTextView.make()
        }
        view.delegate = context.coordinator
        view.onTap = { [weak coordinator = context.coordinator] in coordinator?.messageTapped?() }
        wire(view, context.coordinator)
        return view
    }

    /// What the view does for itself when the row selects (`selectsAcross`): its links open and
    /// show their menu by its own taps and holds, as a selectable text view's did.
    private func wire(_ view: ProseTextView, _ coordinator: Coordinator) {
        view.wide = selectsAcross
        view.textMenu = menu
        view.openLink = { [weak coordinator, weak view] url, rect in
            guard let view else { return }
            coordinator?.open(url, at: rect, in: view)
        }
        view.linkMenu = { [weak coordinator] url in Self.linkMenu(for: url, openURL: coordinator?.openURL) }
    }

    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.menu = menu
        context.coordinator.pullCard = points.live ? pullCard : nil
        context.coordinator.openURL = openURL
        context.coordinator.messageTapped = messageTapped
        if let prose = view as? ProseTextView {
            prose.onTap = { [weak coordinator = context.coordinator] in coordinator?.messageTapped?() }
            wire(prose, context.coordinator)
        }
        // Only new words or a new look replace the text: replacing it drops a selection.
        let look = look
        let was = context.coordinator.shown
        guard was?.blocks != blocks || was?.look != look || was?.sources != sources else { return }
        // Only a mark changed: every word stands where it did, and what's selected stays so.
        let kept = was?.blocks == blocks && was?.sources == sources ? view.selectedRange : nil
        context.coordinator.shown = (blocks, look, sources)
        context.coordinator.cacheKey = ProseViewCache.Key(blocks: blocks, look: look, sources: sources)
        let length = view.attributedText.length
        view.attributedText = ProseText(theme: theme, ink: ink ?? theme.text2, compact: compact, points: points, scheme: scheme).text(blocks, sources: sources)
        if let kept, kept.length > 0, view.attributedText.length == length { view.selectedRange = kept }
        context.coordinator.fits = [:]
        view.invalidateIntrinsicContentSize()
    }

    static func dismantleUIView(_ view: UITextView, coordinator: Coordinator) {
        view.delegate = nil
        if let prose = view as? ProseTextView {
            prose.onTap = nil
            if let key = coordinator.cacheKey {
                ProseViewCache.shared.park(prose, fits: coordinator.fits, for: key)
            }
        }
        coordinator.cacheKey = nil
        coordinator.fits = [:]
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        // SwiftUI asks a row's text several times per layout (stacks probe multiple widths), and
        // each answer was a full TextKit 2 layout of the text: cache by width until the text changes.
        let width = proposal.width.flatMap { $0.isFinite ? $0 : nil } ?? .greatestFiniteMagnitude
        if let fit = context.coordinator.fits[width] { return fit }
        (uiView as? ProseTextView)?.foldPoints(width)
        let measured = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        let fit = width == .greatestFiniteMagnitude ? measured : CGSize(width: width, height: ceil(measured.height))
        context.coordinator.fits[width] = fit
        return fit
    }

    struct Look: Hashable {
        let theme: Theme
        let ink: Color?
        let compact: Bool
        let scheme: ColorScheme
        let typeSize: DynamicTypeSize
        /// The app's text size (⌘+ ⌘− on the Mac): read here, so a change lays the words out again.
        let scale: CGFloat
        let points: ProsePoints
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate {
        var menu: TextMenu?
        var openURL: OpenURLAction?
        var pullCard: (@MainActor (PullRef, UIView, CGRect) -> Void)?
        var messageTapped: (@MainActor @Sendable () -> Void)?
        var shown: (blocks: [MarkdownBlock], look: Look, sources: [MarkdownSource]?)?
        fileprivate var cacheKey: ProseViewCache.Key?
        /// The shown words' measured size at each proposed width, cleared when the text changes.
        var fits: [CGFloat: CGSize] = [:]

        func textView(_ textView: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]) -> UIMenu? {
            let drawn = textView.attributedText.said(in: range)
            let selected = TextMenu.Selected(markdown: Markdown.source(ofSelected: drawn), plain: drawn.withoutLinkMarks)
            // Right after the system's Copy, ahead of Look Up, Translate and Share.
            return UIMenu(children: suggestedActions.prefix(1) + (menu?.items(selected) ?? []) + suggestedActions.dropFirst())
        }

        // Links open the way MarkdownView's SwiftUI links do (LinkPolicy), not straight to the
        // system: a host path opens through the file API, a refused scheme not at all.
        func textView(_ textView: UITextView, primaryActionFor textItem: UITextItem, defaultAction: UIAction) -> UIAction? {
            guard case .link(let url) = textItem.content else { return defaultAction }
            return UIAction { [weak self, weak textView] _ in
                guard let self, let textView else { return }
                open(url, at: textView.rect(of: textItem.range), in: textView)
            }
        }

        /// The link opened last, and when that was done.
        private var opened: (url: URL, at: CFTimeInterval)?

        /// A link pressed, at its place in the view: a pull request's name opens its card there. One press comes twice
        /// where the row selects (`ProseTextView.wide`): by the view's own tap, and by the system's, which opens a
        /// link in a text that isn't selectable too. Two cards opened, and a tap elsewhere closed one of them.
        func open(_ url: URL, at rect: CGRect?, in view: UIView) {
            if let opened, opened.url == url, CACurrentMediaTime() - opened.at < 0.3 { return }
            defer { opened = (url, CACurrentMediaTime()) }
            if let rect, let pullCard, let pull = PullLinks.target(fromLink: url.absoluteString)?.pull { return pullCard(pull, view, rect) }
            openURL?(url)
        }

        func textView(_ textView: UITextView, menuConfigurationFor textItem: UITextItem, defaultMenu: UIMenu) -> UITextItem.MenuConfiguration? {
            guard case .link(let url) = textItem.content else { return .init(menu: defaultMenu) }
            return .init(menu: SelectableProse.linkMenu(for: url, openURL: openURL))
        }
    }

    /// A link's menu, held: a pull request's, a review's, a session's or a page's actions.
    @MainActor
    static func linkMenu(for url: URL, openURL: OpenURLAction?) -> UIMenu {
        let raw = url.absoluteString.removingPercentEncoding ?? url.absoluteString
        if let target = PullLinks.target(fromLink: url.absoluteString) {
            let address = target.url.absoluteString
            return UIMenu(title: target.pull.label, children: [
                UIAction(title: "Open in Review", image: UIImage(systemName: "square.stack.3d.up")) { _ in openURL?(url) },
                UIAction(title: "Open on GitHub", image: UIImage(systemName: "safari")) { _ in UIApplication.shared.open(target.url) },
                UIAction(title: "Copy Address", image: UIImage(systemName: "doc.on.doc")) { _ in UIPasteboard.general.string = address },
            ])
        }
        if ReviewLinks.route(fromLink: url.absoluteString) != nil {
            return UIMenu(children: [
                UIAction(title: "Open in Review", image: UIImage(systemName: "square.stack.3d.up")) { _ in openURL?(url) },
            ])
        }
        if let uid = SessionMentions.uid(fromLink: raw) {
            let ref = "#\(uid)"
            return UIMenu(title: ref, children: [
                UIAction(title: "Open Session", image: UIImage(systemName: "arrow.up.forward.square")) { _ in openURL?(url) },
                UIAction(title: "Copy Reference", image: UIImage(systemName: "doc.on.doc")) { _ in UIPasteboard.general.string = ref },
            ])
        }
        return UIMenu(title: raw, children: [
            UIAction(title: "Open", image: UIImage(systemName: "arrow.up.forward.square")) { _ in openURL?(url) },
            UIAction(title: "Copy Address", image: UIImage(systemName: "doc.on.doc")) { _ in UIPasteboard.general.string = raw },
        ])
    }
}

/// Bounded LRU cache of detached, already-laid-out `ProseTextView` instances keyed by content and
/// look: scrolling a long conversation recycles cells across turns whose `ForEach` part IDs differ,
/// and keeping TextKit 2's laid-out text views avoids re-shaping prose when scrolling back.
@MainActor
private final class ProseViewCache {
    struct Key: Hashable {
        let blocks: [MarkdownBlock]
        let look: SelectableProse.Look
        let sources: [MarkdownSource]?
    }

    struct Entry {
        let key: Key
        let view: ProseTextView
        let fits: [CGFloat: CGSize]
    }

    static let shared = ProseViewCache()
    private static let limit = 64
    private var entries: [Entry] = []
    private var index: [Key: [Int]] = [:]
    private var observer: NSObjectProtocol?

    private init() {
        observer = NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in self?.evictAll() }
        }
    }

    func take(for key: Key) -> Entry? {
        guard var positions = index[key], !positions.isEmpty else { return nil }
        while let pos = positions.popLast() {
            let entry = entries[pos]
            guard entry.view.superview == nil, entry.view.window == nil else { continue }
            remove(at: pos)
            return entry
        }
        index[key] = nil
        return nil
    }

    func park(_ view: ProseTextView, fits: [CGFloat: CGSize], for key: Key) {
        view.prepareForCache()
        entries.append(Entry(key: key, view: view, fits: fits))
        index[key, default: []].append(entries.count - 1)
        if entries.count > Self.limit {
            remove(at: 0)
        }
    }

    func evictAll() {
        entries.removeAll(keepingCapacity: false)
        index.removeAll(keepingCapacity: false)
    }

    private func remove(at pos: Int) {
        entries.remove(at: pos)
        index.removeAll(keepingCapacity: true)
        for (i, entry) in entries.enumerated() {
            index[entry.key, default: []].append(i)
        }
    }
}

/// The prose's text view: what it has selected goes once it stops being the first responder,
/// and a tap anywhere in the transcript lets the selection go (`dropSelection`).
final class ProseTextView: UITextView, UIGestureRecognizerDelegate {
    /// Words were selected when this touch began: a tap then only lets them go.
    private(set) var selectedAtTouch = false
    /// Whether the last `dropSelection` let words go. A tap on the words makes their view the
    /// first responder with nothing selected, so its answering says nothing by itself.
    static var dropped = false
    /// Brief tap on prose off a link: forwards to the current `SelectableProse`'s `messageTapped`.
    var onTap: (() -> Void)?
    /// The row selects its words (`WideSelection`), not this view: it isn't selectable, and its
    /// links open (`openLink`) and show their menu (`linkMenu`) by its own tap and hold.
    var wide = false {
        didSet {
            guard wide != oldValue else { return }
            isSelectable = !wide
            textDragInteraction?.isEnabled = !wide
            if wide { addInteraction(linkHold) } else { removeInteraction(linkHold) }
        }
    }
    /// The row's items for selected words, which `WideSelection` shows after Copy.
    var textMenu: TextMenu?
    var openLink: ((URL, CGRect?) -> Void)?
    var linkMenu: ((URL) -> UIMenu)?
    private var highlight: SelectionHighlightView?
    private let tapRules = ProseTapRules()
    private lazy var linkMenus = LinkMenus(self)
    private lazy var linkHold = UIContextMenuInteraction(delegate: linkMenus)

    /// The chips behind its @files (`MentionChip`), and the text they were laid out for.
    private var chips: [UIView] = []
    private var chipsFor: (text: NSAttributedString, width: CGFloat)?
    /// Its chips, for a swipe that drags a block to take them with it.
    var chipViews: [UIView] { chips }

    func prepareForCache() {
        onTap = nil
        delegate = nil
        openLink = nil
        linkMenu = nil
        textMenu = nil
        highlight?.isHidden = true
        selectedAtTouch = false
        if selectedRange.length > 0 { selectedRange = NSRange(location: 0, length: 0) }
    }

    @objc private func tapped(_ tap: UITapGestureRecognizer) {
        guard let onTap, let text = attributedText else { return }
        // A tap that lets go of a selection, or opens a link, does only that.
        guard !selectedAtTouch else { return }
        if wide {
            // Not selectable, the view opens no link itself.
            let point = tap.location(in: self)
            if let url = link(at: point) { openLink?(url, linkRect(at: point)) } else { onTap() }
            return
        }
        if let position = closestPosition(to: tap.location(in: self)) {
            let index = offset(from: beginningOfDocument, to: position)
            for i in [index, index - 1] where i >= 0 && i < text.length {
                if text.attribute(.link, at: i, effectiveRange: nil) != nil { return }
            }
        }
        onTap()
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

    /// The link under a point, on its words (not just beside them).
    func link(at point: CGPoint) -> URL? { link(under: point)?.url }

    /// Its line under that point.
    func linkRect(at point: CGPoint) -> CGRect? { link(under: point)?.rect }

    private func link(under point: CGPoint) -> (url: URL, rect: CGRect)? {
        guard let text = attributedText, text.length > 0, let position = closestPosition(to: point) else { return nil }
        let index = offset(from: beginningOfDocument, to: position)
        for i in [index, index - 1] where i >= 0 && i < text.length {
            var range = NSRange()
            guard let value = text.attribute(.link, at: i, effectiveRange: &range),
                  let start = self.position(from: beginningOfDocument, offset: range.location),
                  let end = self.position(from: start, offset: range.length),
                  let span = textRange(from: start, to: end),
                  let rect = selectionRects(for: span).map(\.rect).first(where: { $0.insetBy(dx: -4, dy: -4).contains(point) }) else { continue }
            return (value as? URL ?? (value as? String).flatMap(URL.init(string:))).map { ($0, rect) }
        }
        return nil
    }

    override var attributedText: NSAttributedString! {
        didSet {
            foldedFor = nil
            setNeedsLayout()
        }
    }

    /// The width its points were last laid out for (`foldPoints`).
    private var foldedFor: CGFloat?

    /// What follows a point's opening: beside it where it fits there whole at this width, else under it.
    func foldPoints(_ width: CGFloat) {
        guard width > 0, foldedFor != width, let text = attributedText else { return }
        if let folded = text.foldingPoints(width) {
            let selected = selectedRange
            attributedText = folded
            if selected.length > 0 { selectedRange = selected }
        }
        foldedFor = width
    }

    override func layoutSubviews() {
        foldPoints(bounds.width)
        super.layoutSubviews()
        layoutChips()
    }

    private func layoutChips() {
        let text = attributedText ?? NSAttributedString()
        if let done = chipsFor, done.width == bounds.width, done.text === text || done.text.isEqual(to: text) { return }
        chips.forEach { $0.removeFromSuperview() }
        chips = []
        guard bounds.width > 0 else { return }
        // Most prose has no @file or #session chips: skip forcing a full-document TextKit 2 layout.
        var hasChips = false
        text.enumerateAttribute(.link, in: NSRange(location: 0, length: text.length)) { value, range, stop in
            if let url = value as? URL, MentionChip.isChip(url.absoluteString), text.attribute(.pullName, at: range.location, effectiveRange: nil) == nil { hasChips = true; stop.pointee = true }
        }
        guard hasChips else { chipsFor = (text, bounds.width); return }
        // TextKit 2 lays text out as it's shown: a reopened conversation's words may not be yet,
        // and their rects then are nothing.
        if let layout = textLayoutManager { layout.ensureLayout(for: layout.documentRange) }
        var measured = true
        text.enumerateAttribute(.link, in: NSRange(location: 0, length: text.length)) { value, range, _ in
            guard let url = value as? URL,
                  MentionChip.isChip(url.absoluteString), text.attribute(.pullName, at: range.location, effectiveRange: nil) == nil,
                  let font = text.attribute(.font, at: range.location, effectiveRange: nil) as? UIFont else { return }
            let fill = text.attribute(.chipFill, at: range.location, effectiveRange: nil) as? UIColor ?? .clear
            let edge = text.attribute(.chipEdge, at: range.location, effectiveRange: nil) as? UIColor ?? .clear
            let bearing = MentionChip.bearing(font.pointSize)
            let lines = chipLines(range)
            if lines.isEmpty { measured = false }
            // Where its letters end: its last letter's start and its own width. A chip that ends its
            // paragraph has a line rect running on to the line's end (a list item's link stretched
            // across the whole line), and so does the caret after it when another paragraph follows.
            let lastAt = NSMaxRange(range) - 1
            let ink = position(from: beginningOfDocument, offset: lastAt).map { start in
                caretRect(for: start).minX + NSAttributedString(string: (text.string as NSString).substring(with: NSRange(location: lastAt, length: 1)), attributes: [.font: text.attribute(.font, at: lastAt, effectiveRange: nil) ?? font]).size().width
            }
            // Where they start, on one line, from there: as wide as its letters, back. Its line rect
            // starts short of its first letter when the letter before it is kerned (by most of
            // that kerning), and the chip had more room on its left than on its right.
            let words = NSMutableAttributedString(attributedString: text.attributedSubstring(from: range))
            words.removeAttribute(.kern, range: NSRange(location: 0, length: words.length))
            let start = ink.map { $0 - words.size().width }
            if ProseText.rightToLeft(text, at: range.location) {
                // Right to left, nothing inside the chip is kerned (`ProseText.text`): its rects on
                // each line are its letters' own, whichever end it starts from.
                for line in lines {
                    let chip = MentionChip.view(MentionChip.box(baseline: MentionChip.baseline(line, font: font), left: line.minX + bearing, right: line.maxX - bearing, font: font), fill: fill, edge: edge)
                    insertSubview(chip, at: 0)
                    chips.append(chip)
                }
                return
            }
            for (i, line) in lines.enumerated() {
                var left = i == 0 ? line.minX + bearing : line.minX
                if lines.count == 1, let start { left = max(left, start + bearing) }
                var right = i == lines.count - 1 ? line.maxX - bearing : line.maxX
                if i == lines.count - 1, let ink, ink > left { right = min(right, ink - bearing) }
                let chip = MentionChip.view(MentionChip.box(baseline: MentionChip.baseline(line, font: font), left: left, right: right, font: font), fill: fill, edge: edge)
                insertSubview(chip, at: 0)
                chips.append(chip)
            }
        }
        // Done for these words at this width once every chip found its place.
        chipsFor = measured ? (text, bounds.width) : nil
    }

    /// A text view for prose, laid out as the transcript draws it.
    static func make() -> ProseTextView {
        // TextKit 2, as a nil container gives it: `init(usingTextLayoutManager:)` makes the view
        // without running a subclass's own initializers, so its chips' list was never there.
        let view = ProseTextView(frame: .zero, textContainer: nil)
        view.isEditable = false
        view.isSelectable = true
        view.isScrollEnabled = false
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        // A chip that starts a line reaches past the words' edge (`MentionChip.reach`).
        view.clipsToBounds = false
        view.dataDetectorTypes = []
        // Each link run carries the accent itself.
        view.linkTextAttributes = [:]
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        // A brief tap on the words, off a link: the message's actions (`\.messageTapped`).
        let tap = UITapGestureRecognizer(target: view, action: #selector(ProseTextView.tapped(_:)))
        tap.cancelsTouchesInView = false
        tap.delegate = view.tapRules
        view.addGestureRecognizer(tap)
        return view
    }

    /// The words of one block (`range`) drawn afresh by themselves, chips and all, where they
    /// stand in this view (its coordinates): what a swipe drags. A picture of what's on screen
    /// caught a press on a chip half done: its highlight over the words, or all of them gone
    /// while the link lifted to be dragged.
    func copy(of range: NSRange) -> UIView? {
        guard let text = attributedText, range.length > 0, NSMaxRange(range) <= text.length, bounds.width > 0 else { return nil }
        let copy = Self.make()
        copy.isSelectable = false
        copy.isUserInteractionEnabled = false
        copy.attributedText = text.attributedSubstring(from: range)
        let height = ceil(copy.sizeThatFits(CGSize(width: bounds.width, height: .greatestFiniteMagnitude)).height)
        copy.frame = CGRect(x: 0, y: 0, width: bounds.width, height: height)
        copy.layoutIfNeeded()
        // Its first line where that line is here: a paragraph's spacing before it isn't there alone.
        guard let here = position(from: beginningOfDocument, offset: range.location) else { return nil }
        copy.frame.origin.y = caretRect(for: here).minY - copy.caretRect(for: copy.beginningOfDocument).minY
        return copy
    }

    /// The Markdown of the block or list item at a point (`.quoteSource`), where its lines are,
    /// the view's width across, and its words.
    func quoteTarget(at point: CGPoint) -> (source: String, rect: CGRect, range: NSRange)? {
        guard let text = attributedText, text.length > 0, let position = closestPosition(to: point) else { return nil }
        let index = min(max(0, offset(from: beginningOfDocument, to: position)), text.length - 1)
        var range = NSRange()
        guard let source = (text.attribute(.quoteSource, at: index, longestEffectiveRange: &range, in: NSRange(location: 0, length: text.length)) as? QuoteSource)?.text else { return nil }
        guard let start = self.position(from: beginningOfDocument, offset: range.location),
              let end = self.position(from: start, offset: range.length),
              let span = textRange(from: start, to: end) else { return (source, bounds, range) }
        let lines = selectionRects(for: span).map(\.rect).filter { !$0.isEmpty && $0.minY.isFinite }.reduce(CGRect.null) { $0.union($1) }
        guard !lines.isNull else { return (source, bounds, range) }
        return (source, CGRect(x: 0, y: lines.minY, width: bounds.width, height: lines.height), range)
    }

    /// Where the lines of each block or list item with this Markdown are, from the top.
    func rects(of source: String) -> [CGRect] {
        guard let text = attributedText, text.length > 0 else { return [] }
        var found: [CGRect] = []
        text.enumerateAttribute(.quoteSource, in: NSRange(location: 0, length: text.length)) { value, range, _ in
            guard (value as? QuoteSource)?.text == source, let start = position(from: beginningOfDocument, offset: range.location),
                  let end = position(from: start, offset: range.length), let span = textRange(from: start, to: end) else { return }
            let lines = selectionRects(for: span).map(\.rect).filter { !$0.isEmpty && $0.minY.isFinite }.reduce(CGRect.null) { $0.union($1) }
            if !lines.isNull { found.append(CGRect(x: 0, y: lines.minY, width: bounds.width, height: lines.height)) }
        }
        return found
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        // The row's selection too (`WideSelection`): the tap that lets it go opens no link.
        selectedAtTouch = selectedRange.length > 0 || WideSelection.current?.isActive == true
        super.touchesBegan(touches, with: event)
    }

    /// Sent up the responder chain (to nil): a selection in the transcript ends, if there's one.
    @objc func dropSelection() {
        Self.dropped = selectedAtTouch || selectedRange.length > 0
        selectedAtTouch = false
        _ = resignFirstResponder()
    }

    override func resignFirstResponder() -> Bool {
        guard super.resignFirstResponder() else { return false }
        selectedRange = NSRange(location: 0, length: 0)
        return true
    }
}

extension ProseTextView: SelectionSegment {
    var selectionLength: Int { attributedText?.length ?? 0 }
    var selectionMenu: TextMenu? { textMenu }

    func selectionOffset(at point: CGPoint, forward: Bool) -> Int {
        let inside = CGPoint(x: min(max(point.x, 0), bounds.width), y: min(max(point.y, 1), max(1, bounds.height - 1)))
        guard let position = closestPosition(to: inside) else { return 0 }
        return min(max(0, offset(from: beginningOfDocument, to: position)), selectionLength)
    }

    func selectionWord(at offset: Int) -> NSRange {
        SelectionText.word(in: attributedText?.string ?? "", at: offset)
    }

    func selectionCaret(at offset: Int) -> CGRect {
        guard let position = position(from: beginningOfDocument, offset: offset) else { return CGRect(x: 0, y: 0, width: 2, height: bounds.height) }
        return caretRect(for: position)
    }

    func showSelection(_ range: NSRange?, tint: UIColor) {
        guard let range, range.length > 0,
              let start = position(from: beginningOfDocument, offset: range.location),
              let end = position(from: start, offset: range.length),
              let span = textRange(from: start, to: end) else {
            highlight?.isHidden = true
            return
        }
        let view = highlight ?? {
            let view = SelectionHighlightView()
            // Behind the words.
            insertSubview(view, at: 0)
            highlight = view
            return view
        }()
        view.frame = bounds
        view.show(selectionRects(for: span).map(\.rect), tint: tint)
    }

    func selectionPiece(_ range: NSRange) -> SelectionText.Piece {
        .prose(attributedText?.said(in: range) ?? "")
    }
}

private extension UITextView {
    /// Where some of its words are: their first line.
    func rect(of range: NSRange) -> CGRect? {
        guard let start = position(from: beginningOfDocument, offset: range.location),
              let end = position(from: start, offset: range.length), let span = textRange(from: start, to: end) else { return nil }
        return selectionRects(for: span).map(\.rect).first { !$0.isEmpty }
    }
}

/// The prose's own tap: alongside every other gesture, and not the second tap of a double tap
/// on words the row selects (that tap picks a word, `WideSelection`).
private final class ProseTapRules: NSObject, UIGestureRecognizerDelegate {
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        !((gestureRecognizer.view as? ProseTextView)?.wide == true && touch.tapCount > 1)
    }
}

/// A held link's menu, where the view isn't selectable (`ProseTextView.wide`) and the system
/// shows none: elsewhere on the words a hold selects.
@MainActor
private final class LinkMenus: NSObject, UIContextMenuInteractionDelegate {
    private weak var view: ProseTextView?
    init(_ view: ProseTextView) { self.view = view }

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
        guard let view, view.wide, let url = view.link(at: location), let menu = view.linkMenu?(url) else { return nil }
        return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { _ in menu }
    }
}

/// Markdown prose as an attributed string for UIKit: what BlockView, ParagraphView and
/// InlineText draw in SwiftUI, block for block.
@MainActor
struct ProseText {
    let theme: Theme
    /// Its paragraphs' and items' own.
    let ink: Color
    let compact: Bool
    var points = ProsePoints.none
    /// Its marks are pictures: drawn for this look, not whichever is current.
    var scheme = ColorScheme.dark

    private var traits: UITraitCollection { UITraitCollection(userInterfaceStyle: scheme == .dark ? .dark : .light) }
    /// Between points, which are read one by one.
    private let pointGap: CGFloat = 10
    /// Between list items and between an item's own paragraphs (MarkdownView's compact gap).
    private let itemGap: CGFloat = 6
    /// Between a list marker and its text (BlockView's HStack spacing).
    private static let markerGap: CGFloat = 8

    /// `sources`: each block's own Markdown, kept on its lines (`.quoteSource`).
    func text(_ blocks: [MarkdownBlock], sources: [MarkdownSource]? = nil) -> NSAttributedString {
        if let opens = points.opens, let point = Markdown.point(.init(blocks: blocks)) {
            var line: [NSAttributedString] = []
            append(point, of: .init(blocks: blocks), number: opens.number, column: opens.column, marked: opens.marked, to: &line, before: 0, indent: 0)
            return line[0]
        }
        var lines: [NSAttributedString] = []
        for (i, block) in blocks.enumerated() {
            let from = lines.count
            let source = sources.flatMap { $0.indices.contains(i) ? $0[i] : nil }
            append(block, to: &lines, before: i == 0 ? 0 : MarkdownRhythm.space(after: blocks[i - 1], before: block, compact: compact), indent: 0, items: source?.items)
            if let source, source.items.isEmpty { mark(&lines, from: from, source.text) }
        }
        // One paragraph per line: each ends in a newline that keeps its own paragraph's style.
        let out = NSMutableAttributedString()
        for (i, line) in lines.enumerated() {
            out.append(line)
            if i < lines.count - 1 {
                out.append(NSAttributedString(string: "\n", attributes: line.attributes(at: max(0, line.length - 1), effectiveRange: nil)))
            }
        }
        // Each chip reaches past its letters at its sides: the letter before it and its own last
        // letter are kerned wider by as much (a space between two chips for both).
        var room: [Int: CGFloat] = [:]
        out.enumerateAttribute(.link, in: NSRange(location: 0, length: out.length)) { value, range, _ in
            guard let url = value as? URL,
                  MentionChip.isChip(url.absoluteString), out.attribute(.pullName, at: range.location, effectiveRange: nil) == nil,
                  let font = out.attribute(.font, at: range.location, effectiveRange: nil) as? UIFont else { return }
            let ns = out.string as NSString
            // Right to left, its own last letter may be at either end of it (a path reads from the
            // left inside a Hebrew sentence): the letters outside it are kerned, the one before it
            // for the room on its right and the one after it for the room on its left.
            let rtl = Self.rightToLeft(out, at: range.location)
            let sides = rtl
                ? [(range.location - 1, range.location - 1), (NSMaxRange(range), NSMaxRange(range))]
                : [(range.location - 1, range.location - 1), (NSMaxRange(range) - 1, NSMaxRange(range))]
            // The letter before it, kerned for the room it reaches into; and its own last letter, for
            // the letter after it. A "(" or "." right against it (no space) is kept off its edge.
            for (i, neighbour) in sides where i >= 0 && i < out.length && (!rtl || ns.character(at: i) != 0x0A) {
                let spaced = neighbour >= ns.length || ns.substring(with: NSRange(location: neighbour, length: 1)).rangeOfCharacter(from: .whitespacesAndNewlines) != nil
                room[i, default: 0] += MentionChip.reach(font.pointSize) + (spaced ? 0 : MentionChip.apart(font.pointSize))
            }
        }
        for (i, kern) in room { out.addAttribute(.kern, value: kern, range: NSRange(location: i, length: 1)) }
        return out
    }

    /// Whether the paragraph at `offset` reads right to left (`paragraph(direction:)`).
    static func rightToLeft(_ text: NSAttributedString, at offset: Int) -> Bool {
        guard offset < text.length else { return false }
        return (text.attribute(.paragraphStyle, at: offset, effectiveRange: nil) as? NSParagraphStyle)?.baseWritingDirection == .rightToLeft
    }

    /// Marks the lines from `from` on as drawn from `source`.
    private func mark(_ lines: inout [NSAttributedString], from: Int, _ text: String) {
        let source = QuoteSource(text)
        for k in from..<lines.count {
            let line = NSMutableAttributedString(attributedString: lines[k])
            line.addAttribute(.quoteSource, value: source, range: NSRange(location: 0, length: line.length))
            lines[k] = line
        }
    }

    /// `items`: a list's items' own Markdown, kept on each item's lines.
    private func append(_ block: MarkdownBlock, to lines: inout [NSAttributedString], before: CGFloat, indent: CGFloat, items sources: [String]? = nil) {
        switch block {
        case .heading(let level, let inlines):
            let style: Font.TextStyle = level == 1 ? .title2 : level == 2 ? .title3 : .headline
            let direction = Bidi.direction(inlines)
            let line = inline(inlines, style: style, weight: level <= 2 ? .bold : nil, color: UIColor(theme.text), rtl: direction == .rightToLeft)
            lines.append(paragraph(line, before: before, first: indent, rest: indent, direction: direction))
        case .paragraph(let inlines):
            let direction = Bidi.direction(inlines)
            lines.append(paragraph(inline(inlines, style: .body, color: UIColor(ink), rtl: direction == .rightToLeft), before: before, first: indent, rest: indent, direction: direction))
        case .list(let ordered, let start, let items):
            let font = AhType.uiFont(.body)
            if points.lists, let all = Markdown.points(items) {
                let column = ordered ? Self.numbers(start, items.count) : 0
                for (index, item) in items.enumerated() {
                    let from = lines.count
                    append(all[index], of: item, number: ordered ? start + index : nil, column: column, marked: Self.marked(all, ordered: ordered, points), to: &lines,
                           before: index == 0 ? before : pointGap, indent: indent)
                    if let sources, sources.indices.contains(index) { mark(&lines, from: from, sources[index]) }
                }
                return
            }
            for (index, item) in items.enumerated() {
                let marker: NSAttributedString
                if let task = item.task {
                    let symbol = UIImage(systemName: task ? "checkmark.square.fill" : "square", withConfiguration: UIImage.SymbolConfiguration(font: font))?
                        .withTintColor(UIColor(task ? theme.done : theme.muted), renderingMode: .alwaysOriginal)
                    marker = symbol.map { NSAttributedString(attachment: NSTextAttachment(image: $0)) } ?? NSAttributedString()
                } else {
                    marker = NSAttributedString(string: ordered ? "\(start + index)." : "•", attributes: [.font: font, .foregroundColor: UIColor(theme.muted)])
                }
                // The text starts a gap after this item's own marker, as BlockView's HStack has it.
                let textIndent = indent + ceil(marker.size().width) + Self.markerGap
                let itemBefore = index == 0 ? before : itemGap
                let from = lines.count
                defer { if let sources, sources.indices.contains(index) { mark(&lines, from: from, sources[index]) } }
                var first = true
                // The item reads its own way, its marker at the side it starts from (the web's
                // `dir="auto"` on each item).
                let direction = Bidi.direction(item)
                for inner in item.blocks.isEmpty ? [.paragraph([])] : item.blocks {
                    if first, case .paragraph(let inlines) = inner {
                        let line = NSMutableAttributedString(attributedString: marker)
                        line.append(NSAttributedString(string: "\t", attributes: [.font: font]))
                        line.append(inline(inlines, style: .body, color: UIColor(ink), rtl: direction == .rightToLeft))
                        lines.append(paragraph(line, before: itemBefore, first: indent, rest: textIndent, tab: textIndent, direction: direction))
                    } else {
                        within.append(inner, to: &lines, before: first ? itemBefore : itemGap, indent: textIndent)
                    }
                    first = false
                }
            }
        default:
            // Markdown.runs keeps everything else out of a run of prose.
            break
        }
    }

    /// For what's in an item: a list there stays as written, whatever its items open with.
    private var within: ProseText {
        var inner = self
        inner.points.lists = false
        return inner
    }

    /// Where a point's words begin: after its mark, or after its number and, where one can come, its mark.
    static func edge(numbered: Bool, column: CGFloat, marked: Bool) -> CGFloat {
        let mark = PointMark.side(AhType.uiFont(.body)) + markerGap
        return numbered ? column + markerGap + (marked ? mark : 0) : mark
    }

    /// Whether a list's points have a column of marks: always in a bullet's place; beside numbers, where one
    /// can come for a pull request.
    static func marked(_ all: [MarkdownPoint], ordered: Bool, _ points: ProsePoints) -> Bool {
        !ordered || all.contains { points.marks($0.pull) }
    }

    /// How wide the numbers of a list of points are, the widest of them: every point's words begin at one edge.
    static func numbers(_ start: Int, _ count: Int) -> CGFloat {
        (start..<start + count).map { ceil(("\($0)." as NSString).size(withAttributes: [.font: AhType.uiFont(.body)]).width) }.max() ?? 0
    }

    /// An item of a list of points: its mark, what it opens with, and what follows, beside or under it.
    private func append(_ point: MarkdownPoint, of item: MarkdownBlock.ListItem, number: Int?, column: CGFloat, marked: Bool, to lines: inout [NSAttributedString], before: CGFloat, indent: CGFloat) {
        let font = AhType.uiFont(.body)
        let direction = Bidi.direction(item)
        let side = PointMark.side(font)
        let mark = PointMark.attachment(points.live ? points[point.pull] : nil, dot: number == nil, font: font, theme: theme, traits: traits)
        let line = NSMutableAttributedString()
        var tab = indent + side + Self.markerGap
        var rest = tab
        if let number {
            let numeral = NSAttributedString(string: "\(number).", attributes: [.font: font, .foregroundColor: UIColor(theme.muted)])
            line.append(numeral)
            tab = indent + column + Self.markerGap
            rest = tab
        } else {
            line.append(mark)
        }
        line.append(NSAttributedString(string: "\t", attributes: [.font: font]))
        if number != nil, marked {
            // After the number, as a link's mark is: neither it nor its space is among the words copied.
            let space = NSMutableAttributedString(string: LinkMarkImage.gap, attributes: [.font: font])
            space.addAttribute(.kern, value: Self.markerGap - ceil(space.size().width), range: NSRange(location: 0, length: space.length))
            line.append(mark)
            line.append(space)
            rest += side + Self.markerGap
        }
        line.append(words(point, rtl: direction == .rightToLeft))
        lines.append(paragraph(line, before: before, first: indent, rest: rest, tab: tab, direction: direction))
        for inner in item.blocks.dropFirst() { within.append(inner, to: &lines, before: itemGap, indent: rest) }
    }

    /// A point's words: its opening, then the rest, quieter where the opening ends.
    private func words(_ point: MarkdownPoint, rtl: Bool) -> NSAttributedString {
        let out = inline(point.lead, style: .body, color: UIColor(ink), face: Face(own: points.live ? point.pull : nil), rtl: rtl)
        guard !point.rest.isEmpty else { return out }
        let was = point.spaced ? " " : ""
        if point.apart {
            out.append(NSAttributedString(string: " ", attributes: [.font: AhType.uiFont(.body), .pointBreak: was]))
        } else {
            out.append(NSAttributedString(string: was, attributes: [.font: AhType.uiFont(.body)]))
        }
        out.append(inline(point.rest, style: .body, color: UIColor(point.apart ? theme.text2 : ink), rtl: rtl))
        return out
    }

    /// `direction`: the way its words read (`Bidi`), which sets its base direction and the side
    /// it's aligned and indented from; nil keeps the view's own.
    private func paragraph(_ text: NSAttributedString, before: CGFloat, first: CGFloat, rest: CGFloat, tab: CGFloat? = nil, direction: TextDirection? = nil) -> NSAttributedString {
        let style = NSMutableParagraphStyle()
        // `.natural` alignment follows the app's language, not the words: say both outright.
        switch direction {
        case .rightToLeft?:
            style.baseWritingDirection = .rightToLeft
            style.alignment = .right
        case .leftToRight?:
            style.baseWritingDirection = .leftToRight
            style.alignment = .left
        case nil:
            break
        }
        // Room between its lines for the chips on them (`MentionChip.leading`), as a fixed line
        // height with the letters raised to its middle. As spacing after each line it was measured
        // with the last line's and without it by turns, and a streaming turn's text views changed
        // height on every pass: the transcript never settled while it streamed.
        let font = (text.length > 0 ? text.attribute(.font, at: 0, effectiveRange: nil) as? UIFont : nil) ?? AhType.uiFont(.body)
        let leading = MentionChip.leading(font)
        style.minimumLineHeight = ceil(font.lineHeight + leading)
        style.maximumLineHeight = style.minimumLineHeight
        style.paragraphSpacingBefore = before
        style.firstLineHeadIndent = first
        style.headIndent = rest
        style.tabStops = tab.map { [NSTextTab(textAlignment: .natural, location: $0)] } ?? []
        let out = NSMutableAttributedString(attributedString: text)
        out.addAttribute(.paragraphStyle, value: style, range: NSRange(location: 0, length: out.length))
        out.addAttribute(.baselineOffset, value: leading / 2, range: NSRange(location: 0, length: out.length))
        text.enumerateAttribute(.pointMark, in: NSRange(location: 0, length: text.length)) { value, at, _ in
            if value != nil { out.removeAttribute(.baselineOffset, range: at) }
        }
        if out.length == 0 {
            // An empty paragraph still needs its face, or its line takes the system's height.
            out.append(NSAttributedString(string: "\u{200B}", attributes: [.font: AhType.uiFont(.body), .paragraphStyle: style, .baselineOffset: leading / 2]))
        }
        return out
    }

    private struct Face {
        var bold = false
        var italic = false
        var mono = false
        /// The pull request the point they open is about: its mark says how it stands, so its name is a word.
        var own: PullRef?
    }

    /// `rtl`: in a right-to-left paragraph, where code reads as one left-to-right run of its own
    /// (an embedding, `.writingDirection`, so `foo.bar()` keeps its order and copies as written).
    /// A chip is a run in its own words' direction in any paragraph.
    private func inline(_ inlines: [MarkdownInline], style: Font.TextStyle, weight: UIFont.Weight? = nil, color: UIColor, face: Face = Face(), rtl: Bool = false) -> NSMutableAttributedString {
        let out = NSMutableAttributedString()
        for run in inlines {
            switch run {
            case .text(let s):
                out.append(NSAttributedString(string: s.replacingOccurrences(of: "\n", with: " "), attributes: [.font: font(style, weight: weight, face), .foregroundColor: color]))
            case .code(let s):
                var code = face
                code.mono = true
                var attributes: [NSAttributedString.Key: Any] = [.font: font(style, weight: weight, code), .foregroundColor: UIColor(theme.text), .backgroundColor: UIColor(theme.raised)]
                if rtl { attributes[.writingDirection] = Self.embedding(.leftToRight) }
                out.append(NSAttributedString(string: s, attributes: attributes))
            case .emphasis(let children):
                var italic = face
                italic.italic = true
                out.append(inline(children, style: style, weight: weight, color: color, face: italic, rtl: rtl))
            case .strong(let children):
                var bold = face
                bold.bold = true
                out.append(inline(children, style: style, weight: weight, color: color, face: bold, rtl: rtl))
            case .strike(let children):
                let struck = inline(children, style: style, weight: weight, color: color, face: face, rtl: rtl)
                struck.addAttribute(.strikethroughStyle, value: NSUnderlineStyle.single.rawValue, range: NSRange(location: 0, length: struck.length))
                out.append(struck)
            case .link(let children, let url):
                guard let target = URL(string: url) ?? URL(string: url.addingPercentEncoding(withAllowedCharacters: .urlFragmentAllowed) ?? "") else {
                    out.append(inline(children, style: style, weight: weight, color: color, face: face, rtl: rtl))
                    continue
                }
                let pull = PullLinks.target(fromLink: url)?.pull
                if let own = face.own, let pull, PullStands.key(pull) == PullStands.key(own) {
                    let name = inline(children, style: style, weight: weight, color: UIColor(theme.muted), face: face, rtl: rtl)
                    name.addAttributes([.link: target, .pullName: true, .underlineStyle: NSUnderlineStyle.single.rawValue, .underlineColor: UIColor(theme.lineStrong)],
                                       range: NSRange(location: 0, length: name.length))
                    out.append(name)
                    continue
                }
                let chip = MentionChip.isChip(url) ? theme.mention : nil
                let ink = chip?.words ?? theme.uiLink
                let link = inline(children, style: style, weight: weight, color: ink, face: face, rtl: rtl)
                // Where it goes, before its words: a pull request, a review, a session's agent, a
                // file, GitHub, the web (`LinkMark`). Inside the link, so a chip takes it in.
                if let shown = points[pull], link.length > 0,
                   let lead = PointMark.lead(shown, font: font(style, weight: weight, face), tint: ink, theme: theme, traits: traits) {
                    link.insert(lead, at: 0)
                } else if let mark = LinkMark.of(url), link.length > 0,
                   let lead = LinkMarkImage.attachment(mark, font: font(style, weight: weight, face), chip: MentionChip.isChip(url), tint: ink, ink: UIColor(theme.text)) {
                    link.insert(lead, at: 0)
                }
                link.addAttribute(.link, value: target, range: NSRange(location: 0, length: link.length))
                // A chip reads by itself, in its own words' way: a path from the left in a Hebrew
                // sentence, a Hebrew session's name from the right in an English one.
                if let chip {
                    link.addAttributes([.chipFill: chip.fill, .chipEdge: chip.edge], range: NSRange(location: 0, length: link.length))
                    let own = Bidi.direction(children) ?? .leftToRight
                    if rtl || own == .rightToLeft {
                        link.removeAttribute(.writingDirection, range: NSRange(location: 0, length: link.length))
                        link.addAttribute(.writingDirection, value: Self.embedding(own), range: NSRange(location: 0, length: link.length))
                    }
                }
                // An @file reads as the composer's chip did: ProseTextView lays one behind it.
                out.append(link)
            case .image:
                // Markdown.runs keeps a paragraph with images out of a run of prose.
                continue
            case .lineBreak:
                // A line break inside the paragraph: its spacing and indents carry on.
                out.append(NSAttributedString(string: "\u{2028}", attributes: [.font: font(style, weight: weight, face)]))
            }
        }
        return out
    }

    /// A `.writingDirection` value: an embedding in `direction`, what LRE/RLE … PDF would make,
    /// without putting those characters in the words.
    static func embedding(_ direction: TextDirection) -> [NSNumber] {
        let way: NSWritingDirection = direction == .rightToLeft ? .rightToLeft : .leftToRight
        return [NSNumber(value: way.rawValue | NSWritingDirectionFormatType.embedding.rawValue)]
    }

    private func font(_ style: Font.TextStyle, weight: UIFont.Weight?, _ face: Face) -> UIFont {
        AhType.uiFont(style, weight: face.bold ? .bold : weight, mono: face.mono, italic: face.italic, inlineMono: face.mono)
    }
}
