import SwiftUI
import UIKit

private struct SelectsAcrossKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    /// Set, the row these words are in selects them (`WideSelection`): one selection runs across
    /// the reply's paragraphs, code and tables, as on a web page. Its prose leaves the system's
    /// selection to it (`ProseTextView.wide`), and its code and table cells are marked for it.
    var selectsAcross: Bool {
        get { self[SelectsAcrossKey.self] }
        set { self[SelectsAcrossKey.self] = newValue }
    }
}

/// Something a `WideSelection` selects in: a run of prose, a code block's text, a table's cell.
/// Offsets count UTF-16, as text views do; points and rects are its own.
@MainActor
protocol SelectionSegment: UIView {
    var selectionLength: Int { get }
    /// The row's own items for its selected words (`\.textMenu`).
    var selectionMenu: TextMenu? { get }
    /// The place nearest a point. `forward`: where a selection reaching this far forward ends
    /// (a table's cell: after it, whole), rather than where one reaching back starts.
    func selectionOffset(at point: CGPoint, forward: Bool) -> Int
    /// The word around a place: what a hold or a double tap picks.
    func selectionWord(at offset: Int) -> NSRange
    /// Where the caret at a place stands.
    func selectionCaret(at offset: Int) -> CGRect
    /// Lights the selected stretch (nil: none).
    func showSelection(_ range: NSRange?, tint: UIColor)
    /// The selected stretch, as a piece of the copied text.
    func selectionPiece(_ range: NSRange) -> SelectionText.Piece
}

/// Selected words lit behind them: the rects a segment gives, filled in its tint.
final class SelectionHighlightView: UIView {
    private let shape = CAShapeLayer()

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        layer.addSublayer(shape)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func show(_ rects: [CGRect], tint: UIColor) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        let path = CGMutablePath()
        for rect in rects where !rect.isEmpty && rect.minX.isFinite && rect.minY.isFinite { path.addRect(rect) }
        shape.path = path
        shape.fillColor = tint.resolvedColor(with: traitCollection).withAlphaComponent(0.28).cgColor
        isHidden = rects.isEmpty
        CATransaction.commit()
    }
}

// MARK: Code

/// A code block's text, marked behind it (`CodeBlockView`) for a selection to find its
/// characters. The code stays SwiftUI's `Text`: where each line and letter is comes from the
/// face it's drawn in, scaled to the size the text took.
struct CodeMark: UIViewRepresentable {
    let code: String
    let language: String?
    let font: UIFont
    @Environment(\.textMenu) private var menu

    func makeUIView(context: Context) -> CodeMarkView { CodeMarkView() }

    func updateUIView(_ view: CodeMarkView, context: Context) {
        view.set(code: code, language: language, font: font)
        view.selectionMenu = menu
    }
}

final class CodeMarkView: UIView, SelectionSegment {
    var selectionMenu: TextMenu?
    private(set) var code = ""
    private var language: String?
    private var font = UIFont.monospacedSystemFont(ofSize: 13, weight: .regular)
    /// Each line's first place in `code`, and its places between characters (UTF-16).
    private var lines: [(start: Int, stops: [Int], text: String)] = []
    private var widest: CGFloat = 0
    private var highlight: SelectionHighlightView?

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        backgroundColor = .clear
        clipsToBounds = false
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func set(code: String, language: String?, font: UIFont) {
        self.language = language
        guard code != self.code || font != self.font else { return }
        self.code = code
        self.font = font
        var start = 0
        lines = code.components(separatedBy: "\n").map { line in
            var stops = [0]
            var at = 0
            for character in line {
                at += character.utf16.count
                stops.append(at)
            }
            defer { start += line.utf16.count + 1 }
            return (start, stops, line)
        }
        widest = lines.map { width(of: $0.text) }.max() ?? 0
        highlight?.isHidden = true
    }

    private func width(of text: String) -> CGFloat {
        NSAttributedString(string: text, attributes: [.font: font]).size().width
    }

    /// Measured widths scaled to the width the text took (its face may round differently).
    private var xScale: CGFloat { widest > 0 && bounds.width > 0 ? bounds.width / widest : 1 }
    private var lineHeight: CGFloat { bounds.height / CGFloat(max(1, lines.count)) }

    private func x(_ line: Int, _ column: Int) -> CGFloat {
        let text = lines[line].text as NSString
        return width(of: text.substring(to: min(column, text.length))) * xScale
    }

    private func line(of offset: Int) -> Int {
        lines.lastIndex { $0.start <= offset } ?? 0
    }

    var selectionLength: Int { code.utf16.count }

    func selectionOffset(at point: CGPoint, forward: Bool) -> Int {
        guard !lines.isEmpty else { return 0 }
        let l = min(max(0, Int(point.y / max(1, lineHeight))), lines.count - 1)
        let stops = lines[l].stops
        // The stop nearest the point: widths grow along the line.
        var low = 0, high = stops.count - 1
        while low < high {
            let mid = (low + high) / 2
            let a = x(l, stops[mid]), b = x(l, stops[mid + 1])
            if point.x > (a + b) / 2 { low = mid + 1 } else { high = mid }
        }
        return lines[l].start + stops[low]
    }

    func selectionWord(at offset: Int) -> NSRange { SelectionText.word(in: code, at: offset) }

    func selectionCaret(at offset: Int) -> CGRect {
        guard !lines.isEmpty else { return CGRect(x: 0, y: 0, width: 2, height: bounds.height) }
        let l = line(of: offset)
        return CGRect(x: x(l, offset - lines[l].start), y: CGFloat(l) * lineHeight, width: 2, height: lineHeight)
    }

    func showSelection(_ range: NSRange?, tint: UIColor) {
        guard let range, range.length > 0, !lines.isEmpty else {
            highlight?.isHidden = true
            return
        }
        let first = line(of: range.location), last = line(of: NSMaxRange(range))
        var rects: [CGRect] = []
        for l in first...last {
            let from = l == first ? x(l, range.location - lines[l].start) : 0
            // A line the selection runs past is lit to the block's edge, as a text view lights it.
            let to = l == last ? x(l, NSMaxRange(range) - lines[l].start) : bounds.width
            if to > from { rects.append(CGRect(x: from, y: CGFloat(l) * lineHeight, width: to - from, height: lineHeight)) }
        }
        let view = highlight ?? {
            let view = SelectionHighlightView()
            addSubview(view)
            highlight = view
            return view
        }()
        view.frame = bounds
        view.show(rects, tint: tint)
    }

    func selectionPiece(_ range: NSRange) -> SelectionText.Piece {
        .code((code as NSString).substring(with: range), language: language)
    }
}

// MARK: Table cells

/// A table's cell, marked behind its words (`TableBlock`): a selection takes it whole.
struct CellMark: UIViewRepresentable {
    let text: String
    /// Tells one table from the next, in what's copied.
    let table: Int
    /// 0: the header.
    let row: Int
    let column: Int
    @Environment(\.textMenu) private var menu

    func makeUIView(context: Context) -> CellMarkView { CellMarkView() }

    func updateUIView(_ view: CellMarkView, context: Context) {
        view.selectionMenu = menu
        view.text = text
        view.table = table
        view.row = row
        view.column = column
    }
}

final class CellMarkView: UIView, SelectionSegment {
    var selectionMenu: TextMenu?
    var text = ""
    var table = 0
    var row = 0
    var column = 0
    private let lit = UIView()

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        backgroundColor = .clear
        clipsToBounds = false
        lit.isHidden = true
        lit.isUserInteractionEnabled = false
        lit.layer.cornerRadius = 4
        lit.layer.cornerCurve = .continuous
        addSubview(lit)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func layoutSubviews() {
        super.layoutSubviews()
        lit.frame = bounds.insetBy(dx: -4, dy: -2)
    }

    var selectionLength: Int { max(1, text.utf16.count) }
    func selectionOffset(at point: CGPoint, forward: Bool) -> Int { forward ? selectionLength : 0 }
    func selectionWord(at offset: Int) -> NSRange { NSRange(location: 0, length: selectionLength) }

    func selectionCaret(at offset: Int) -> CGRect {
        CGRect(x: offset == 0 ? -4 : bounds.width + 2, y: -2, width: 2, height: bounds.height + 4)
    }

    func showSelection(_ range: NSRange?, tint: UIColor) {
        lit.isHidden = range == nil
        lit.backgroundColor = tint.resolvedColor(with: traitCollection).withAlphaComponent(0.28)
    }

    func selectionPiece(_ range: NSRange) -> SelectionText.Piece {
        .cell(table: table, row: row, column: column, text: text)
    }
}

// MARK: Handles

/// One end of a selection: the caret's bar and a round knob, over it at the start and under it
/// at the end, with room around them for a finger.
final class SelectionHandleView: UIView {
    let isStart: Bool
    private let bar = UIView()
    private let knob = UIView()
    private static let knob: CGFloat = 11

    init(isStart: Bool) {
        self.isStart = isStart
        super.init(frame: .zero)
        isHidden = true
        knob.layer.cornerRadius = Self.knob / 2
        bar.isUserInteractionEnabled = false
        knob.isUserInteractionEnabled = false
        addSubview(bar)
        addSubview(knob)
        #if DEBUG
        // Found by the UI tests, which drag them.
        isAccessibilityElement = true
        accessibilityIdentifier = isStart ? "selection-start" : "selection-end"
        #else
        accessibilityElementsHidden = true
        #endif
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    /// At a caret, in its superview's coordinates.
    func place(caret: CGRect, tint: UIColor) {
        let line = CGRect(x: caret.midX - 1, y: caret.minY, width: 2, height: max(caret.height, 8))
        let reach = line.insetBy(dx: -20, dy: -(Self.knob + 10))
        frame = reach
        bar.frame = convert(line, from: superview)
        let y = isStart ? bar.frame.minY - Self.knob / 2 + 1 : bar.frame.maxY + Self.knob / 2 - 1
        knob.frame = CGRect(x: bar.frame.midX - Self.knob / 2, y: y - Self.knob / 2, width: Self.knob, height: Self.knob)
        bar.backgroundColor = tint
        knob.backgroundColor = tint
    }

    /// The caret's middle, in the superview's coordinates.
    var caretMiddle: CGPoint { CGPoint(x: frame.minX + bar.frame.midX, y: frame.minY + bar.frame.midY) }
}

/// Over the row: the handles, and the selection's place in the responder chain (Copy, ⌘C,
/// a tap away letting it go). Touches go through it everywhere but on a handle.
final class WideSelectionOverlay: UIView {
    weak var selection: WideSelection?
    let startHandle = SelectionHandleView(isStart: true)
    let endHandle = SelectionHandleView(isStart: false)

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        clipsToBounds = false
        addSubview(startHandle)
        addSubview(endHandle)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        [startHandle, endHandle].contains { !$0.isHidden && $0.frame.contains(point) }
    }

    override var canBecomeFirstResponder: Bool { true }

    override func resignFirstResponder() -> Bool {
        guard super.resignFirstResponder() else { return false }
        selection?.clear()
        return true
    }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        if action == #selector(copy(_:)) { return selection?.isActive == true }
        return super.canPerformAction(action, withSender: sender)
    }

    override func copy(_ sender: Any?) {
        selection?.copySelection()
    }

    /// Sent up the responder chain by a tap in the transcript (`ProseTextView.dropSelection`).
    @objc func dropSelection() {
        ProseTextView.dropped = ProseTextView.dropped || selection?.isActive == true
        _ = resignFirstResponder()
    }
}

// MARK: The selection

/// A selection across everything a row shows that can be read: its prose (`ProseTextView`), its
/// code (`CodeMarkView`) and its table cells (`CellMarkView`), in the order they're read. Hold
/// on the words (or double tap) to pick one, drag on, or drag a handle, to take more; dragging
/// near the transcript's top or bottom scrolls it. With a pointer, click and drag. Letting go
/// shows Copy, the row's own items (`TextMenu`) and Share; what they're given is Markdown
/// (`SelectionText`).
@MainActor
final class WideSelection: NSObject, UIGestureRecognizerDelegate, @preconcurrency UIEditMenuInteractionDelegate {
    struct Spot: Comparable {
        var segment: Int
        var offset: Int
        static func < (a: Spot, b: Spot) -> Bool { (a.segment, a.offset) < (b.segment, b.offset) }
    }

    private struct Segment {
        weak var view: (any SelectionSegment)?
        /// Its length when the selection began: if it changes (a reply streaming in), the
        /// selection goes, as a text view's does when its text is replaced.
        let length: Int
    }

    private enum Drag {
        /// A hold that picked a word, dragged on: the word stays in.
        case press(from: Spot, to: Spot)
        /// A handle: the other end stays, and the finger is this far from the caret.
        case handle(fixed: Spot, grab: CGVector)
        /// A pointer's: where it went down stays in (a table's cell, whole, either way).
        case pointer(from: Spot, to: Spot)
    }

    /// The one selection on screen: another begun lets it go.
    private(set) static weak var current: WideSelection?
    /// While it scrolls the transcript (a drag by its edge): someone reading there, as a finger's
    /// scroll is (`TranscriptController.scrollViewDidScroll` keeps the place).
    private(set) static var autoscrolling = false
    /// Posted as a selection begins: a message's own menu, open from the first tap of a double
    /// tap, makes way for the selection's.
    static let began = Notification.Name("ah.wideSelection.began")

    private weak var host: UIView?
    private let overlay = WideSelectionOverlay()
    private var editMenu: UIEditMenuInteraction?
    private var hostGestures: [UIGestureRecognizer] = []
    private var press: UILongPressGestureRecognizer?
    private var doubleTap: UITapGestureRecognizer?
    private var pointerDrag: UIPanGestureRecognizer?
    private var handleDrags: [UIPanGestureRecognizer] = []

    private var segments: [Segment] = []
    private var lit: [NSRange?] = []
    /// The sizes the segments were lit at: laid out again, they're lit again.
    private var litSizes: [CGSize] = []
    private(set) var start: Spot?
    private(set) var end: Spot?
    private var drag: Drag?
    /// Where the finger is, in the window's coordinates, while it drags.
    private var dragPoint: CGPoint?
    private var link: CADisplayLink?
    private var loupe: UITextLoupeSession?

    var isActive: Bool { start != nil && end != nil }
    /// Told when words come to be selected and when they're let go: the host draws past its
    /// own edges meanwhile, where the first line's handle reaches.
    var shown: ((Bool) -> Void)?

    init(host: UIView) {
        self.host = host
        super.init()
        overlay.selection = self
        overlay.frame = host.bounds
        overlay.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        host.addSubview(overlay)
        let menu = UIEditMenuInteraction(delegate: self)
        overlay.addInteraction(menu)
        editMenu = menu

        let press = UILongPressGestureRecognizer(target: self, action: #selector(pressed(_:)))
        press.minimumPressDuration = 0.4
        self.press = press
        let doubleTap = UITapGestureRecognizer(target: self, action: #selector(doubleTapped(_:)))
        doubleTap.numberOfTapsRequired = 2
        self.doubleTap = doubleTap
        let pointer = UIPanGestureRecognizer(target: self, action: #selector(pointerDragged(_:)))
        #if !targetEnvironment(macCatalyst)
        // A finger's drag scrolls; a pointer's selects. On the Mac every touch is the pointer's.
        pointer.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.indirectPointer.rawValue)]
        #endif
        pointerDrag = pointer
        let secondary = UITapGestureRecognizer(target: self, action: #selector(secondaryClicked(_:)))
        secondary.buttonMaskRequired = .secondary
        // A finger has no second button: only a pointer's click is one.
        secondary.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.indirectPointer.rawValue)]
        hostGestures = [press, doubleTap, pointer, secondary]
        for gesture in hostGestures {
            gesture.delegate = self
            host.addGestureRecognizer(gesture)
        }
        for handle in [overlay.startHandle, overlay.endHandle] {
            let pan = UIPanGestureRecognizer(target: self, action: #selector(handleDragged(_:)))
            pan.delegate = self
            handle.addGestureRecognizer(pan)
            handleDrags.append(pan)
        }
    }

    /// Whether a point in the host is on something it selects in.
    func hasWords(at point: CGPoint) -> Bool {
        collect().contains { shown($0).contains(point) }
    }

    // MARK: Finding the words

    /// What it selects in, in the order it's read: top to bottom, and across a table's row.
    private func collect() -> [any SelectionSegment] {
        guard let host else { return [] }
        var found: [(segment: any SelectionSegment, frame: CGRect)] = []
        func walk(_ view: UIView) {
            for sub in view.subviews where !sub.isHidden && sub.alpha > 0.01 && sub !== overlay {
                if let segment = sub as? any SelectionSegment, segment.bounds.width > 0, segment.bounds.height > 0 {
                    found.append((segment, host.convert(segment.bounds, from: segment)))
                }
                walk(sub)
            }
        }
        walk(host)
        var ordered = found.sorted { Self.readsBefore($0.frame, $1.frame) }.map(\.segment)
        // A table's cells by their row and column, whatever their words' heights (a grid
        // centres them): in the places its cells took.
        var tables: [Int: [Int]] = [:]
        for (i, segment) in ordered.enumerated() {
            if let cell = segment as? CellMarkView { tables[cell.table, default: []].append(i) }
        }
        for places in tables.values {
            let cells = places.map { ordered[$0] as! CellMarkView }.sorted { ($0.row, $0.column) < ($1.row, $1.column) }
            for (place, cell) in zip(places, cells) { ordered[place] = cell }
        }
        return ordered
    }

    /// Side by side (most of the shorter one's height shared): left first. Otherwise, higher first.
    static func readsBefore(_ a: CGRect, _ b: CGRect) -> Bool {
        let shared = min(a.maxY, b.maxY) - max(a.minY, b.minY)
        if shared > min(a.height, b.height) / 2 { return a.minX < b.minX }
        return a.minY < b.minY
    }

    /// What shows of a segment, in the host: cut to the sideways scrollers it's in.
    private func shown(_ view: UIView) -> CGRect {
        guard let host else { return .null }
        var rect = host.convert(view.bounds, from: view)
        var ancestor = view.superview
        while let a = ancestor, a !== host {
            if a is UIScrollView { rect = rect.intersection(host.convert(a.bounds, from: a)) }
            ancestor = a.superview
        }
        return rect
    }

    /// The place nearest a point in the host: in the segment under it, or the nearest one (its
    /// start from above it, its end from below).
    private func spot(at point: CGPoint, forward: Bool) -> Spot? {
        var best: (index: Int, rect: CGRect, gap: (CGFloat, CGFloat))?
        for (i, segment) in segments.enumerated() {
            guard let view = segment.view else { continue }
            let rect = shown(view)
            guard !rect.isNull, rect.width > 0, rect.height > 0 else { continue }
            let dy = point.y < rect.minY ? rect.minY - point.y : max(0, point.y - rect.maxY)
            let dx = point.x < rect.minX ? rect.minX - point.x : max(0, point.x - rect.maxX)
            if best == nil || (dy, dx) < best!.gap { best = (i, rect, (dy, dx)) }
        }
        guard let best, let view = segments[best.index].view else { return nil }
        if point.y < best.rect.minY { return Spot(segment: best.index, offset: 0) }
        if point.y > best.rect.maxY { return Spot(segment: best.index, offset: view.selectionLength) }
        let inside = CGPoint(x: min(max(point.x, best.rect.minX), best.rect.maxX), y: point.y)
        let offset = view.selectionOffset(at: view.convert(inside, from: host), forward: forward)
        return Spot(segment: best.index, offset: min(max(0, offset), view.selectionLength))
    }

    /// Where a press picks: the place under a point that's on a segment.
    private func spot(under point: CGPoint) -> Spot? {
        guard let spot = spot(at: point, forward: true), let view = segments[spot.segment].view, shown(view).contains(point) else { return nil }
        return spot
    }

    private func word(at spot: Spot) -> (from: Spot, to: Spot)? {
        guard let view = segments[spot.segment].view else { return nil }
        let word = view.selectionWord(at: spot.offset)
        let end = word.length > 0 ? NSMaxRange(word) : min(word.location + 1, view.selectionLength)
        return (Spot(segment: spot.segment, offset: word.location), Spot(segment: spot.segment, offset: end))
    }

    // MARK: Beginning and ending

    private func begin() {
        if let other = Self.current, other !== self { other.clear() }
        unlight()
        Self.current = self
        segments = collect().map { Segment(view: $0, length: $0.selectionLength) }
        lit = Array(repeating: nil, count: segments.count)
        litSizes = []
        guard let host else { return }
        host.bringSubviewToFront(overlay)
        editMenu?.dismissMenu()
        NotificationCenter.default.post(name: Self.began, object: self)
        if !overlay.isFirstResponder { overlay.becomeFirstResponder() }
        if link == nil {
            let link = CADisplayLink(target: Tick(self), selector: #selector(Tick.fire))
            link.add(to: .main, forMode: .common)
            self.link = link
        }
    }

    /// Lets the selection go: nothing lit, no handles, no menu.
    func clear() {
        guard start != nil || drag != nil || !segments.isEmpty || link != nil else { return }
        if start != nil { shown?(false) }
        start = nil
        end = nil
        drag = nil
        dragPoint = nil
        endLoupe()
        unlight()
        segments = []
        lit = []
        litSizes = []
        overlay.startHandle.isHidden = true
        overlay.endHandle.isHidden = true
        editMenu?.dismissMenu()
        link?.invalidate()
        link = nil
        if Self.current === self { Self.current = nil }
        if overlay.isFirstResponder { _ = overlay.resignFirstResponder() }
    }

    private func unlight() {
        for segment in segments { segment.view?.showSelection(nil, tint: .clear) }
    }

    private func select(_ a: Spot, _ b: Spot) {
        if start == nil { shown?(true) }
        (start, end) = a <= b ? (a, b) : (b, a)
        render(again: false)
    }

    private var tint: UIColor { host?.tintColor ?? .tintColor }

    private func render(again: Bool) {
        guard let start, let end else { return }
        for (i, segment) in segments.enumerated() {
            guard let view = segment.view else { continue }
            var range: NSRange?
            if i >= start.segment && i <= end.segment {
                let from = i == start.segment ? start.offset : 0
                let to = i == end.segment ? end.offset : view.selectionLength
                if to > from { range = NSRange(location: from, length: to - from) }
            }
            if again || lit[i] != range {
                view.showSelection(range, tint: tint)
                lit[i] = range
            }
        }
        placeHandles()
    }

    private func placeHandles() {
        guard let start, let end, start != end else {
            overlay.startHandle.isHidden = true
            overlay.endHandle.isHidden = true
            return
        }
        place(overlay.startHandle, at: start)
        place(overlay.endHandle, at: end)
    }

    private func place(_ handle: SelectionHandleView, at spot: Spot) {
        #if targetEnvironment(macCatalyst)
        // The pointer selects: no handles to drag.
        handle.isHidden = true
        #else
        guard let host, let view = segments[spot.segment].view else {
            handle.isHidden = true
            return
        }
        let caret = overlay.convert(view.selectionCaret(at: spot.offset), from: view)
        let seen = overlay.convert(shown(view), from: host).insetBy(dx: -6, dy: -6)
        handle.isHidden = !seen.contains(CGPoint(x: caret.midX, y: caret.midY))
        handle.place(caret: caret, tint: tint)
        #endif
    }

    /// Each frame while it's on screen: the handles follow what moved (a table scrolled
    /// sideways, the row laid out again), and a drag by the edge scrolls the transcript.
    fileprivate func tick() {
        guard isActive || drag != nil, let host, host.window != nil else {
            clear()
            return
        }
        for segment in segments {
            guard let view = segment.view, view.isDescendant(of: host), view.window != nil, view.selectionLength == segment.length else {
                clear()
                return
            }
        }
        let sizes = segments.map { $0.view?.bounds.size ?? .zero } + [host.bounds.size]
        if sizes != litSizes {
            litSizes = sizes
            render(again: true)
        } else {
            placeHandles()
        }
        autoscroll()
    }

    // MARK: Gestures

    @objc private func pressed(_ press: UILongPressGestureRecognizer) {
        guard let host else { return }
        switch press.state {
        case .began:
            begin()
            stopScrolling()
            guard let at = spot(under: press.location(in: host)), let picked = word(at: at) else {
                clear()
                return
            }
            drag = .press(from: picked.from, to: picked.to)
            dragPoint = press.location(in: nil)
            select(picked.from, picked.to)
            Haptics.tick()
            beginLoupe(at: press.location(in: host))
        case .changed:
            dragPoint = press.location(in: nil)
            dragMoved()
        case .ended:
            finishDrag(menu: true)
        default:
            finishDrag(menu: false)
        }
    }

    @objc private func doubleTapped(_ tap: UITapGestureRecognizer) {
        guard let host else { return }
        begin()
        guard let at = spot(under: tap.location(in: host)), let picked = word(at: at) else {
            clear()
            return
        }
        select(picked.from, picked.to)
        presentMenu()
    }

    @objc private func pointerDragged(_ pan: UIPanGestureRecognizer) {
        guard let host else { return }
        switch pan.state {
        case .began:
            let moved = pan.translation(in: host)
            let origin = CGPoint(x: pan.location(in: host).x - moved.x, y: pan.location(in: host).y - moved.y)
            begin()
            guard let at = spot(at: origin, forward: false) else {
                clear()
                return
            }
            drag = .pointer(from: at, to: spot(at: origin, forward: true) ?? at)
            select(at, at)
            dragPoint = pan.location(in: nil)
            dragMoved()
        case .changed:
            dragPoint = pan.location(in: nil)
            dragMoved()
        default:
            finishDrag(menu: false)
            // Back where it began: nothing's selected.
            if start == end { clear() }
        }
    }

    /// A secondary click: the menu for what's selected, or the word clicked.
    @objc private func secondaryClicked(_ tap: UITapGestureRecognizer) {
        guard let host else { return }
        let point = tap.location(in: host)
        if !isActive || start == end {
            begin()
            guard let at = spot(under: point), let picked = word(at: at) else {
                clear()
                return
            }
            select(picked.from, picked.to)
        }
        presentMenu(at: point)
    }

    @objc private func handleDragged(_ pan: UIPanGestureRecognizer) {
        guard let handle = pan.view as? SelectionHandleView, let start, let end else { return }
        switch pan.state {
        case .began:
            editMenu?.dismissMenu()
            let touch = pan.location(in: overlay)
            let caret = handle.caretMiddle
            drag = .handle(fixed: handle.isStart ? end : start, grab: CGVector(dx: caret.x - touch.x, dy: caret.y - touch.y))
            dragPoint = pan.location(in: nil)
            beginLoupe(at: overlay.convert(caret, to: host))
        case .changed:
            dragPoint = pan.location(in: nil)
            dragMoved()
        case .ended:
            finishDrag(menu: true)
        default:
            finishDrag(menu: false)
        }
    }

    /// The finger moved (or the transcript under it): the moving end follows it.
    private func dragMoved() {
        guard let drag, let window = dragPoint, let host else { return }
        let point = host.convert(window, from: nil)
        switch drag {
        case .press(let from, let to):
            guard var at = spot(at: point, forward: true) else { return }
            if at < from {
                at = spot(at: point, forward: false) ?? at
                select(at, to)
                moveLoupe(at: point, to: at)
            } else {
                select(from, max(at, to))
                moveLoupe(at: point, to: max(at, to))
            }
        case .handle(let fixed, let grab):
            let target = CGPoint(x: point.x + grab.dx, y: point.y + grab.dy)
            guard var at = spot(at: target, forward: true) else { return }
            if at < fixed { at = spot(at: target, forward: false) ?? at }
            guard at != fixed else { return }
            select(fixed, at)
            moveLoupe(at: target, to: at)
        case .pointer(let from, let to):
            guard var at = spot(at: point, forward: true) else { return }
            if at < from {
                at = spot(at: point, forward: false) ?? at
                select(at, to == from ? from : to)
            } else if at <= to {
                select(from, to == from ? at : to)
            } else {
                select(from, at)
            }
        }
    }

    private func finishDrag(menu: Bool) {
        drag = nil
        dragPoint = nil
        endLoupe()
        if menu, isActive, start != end { presentMenu() }
    }

    /// The transcript under the row: it stops scrolling for a selection, and a drag by its edges
    /// scrolls it.
    private var transcript: UIScrollView? {
        var view = host?.superview
        while let v = view {
            if let scroll = v as? UICollectionView { return scroll }
            view = v.superview
        }
        return nil
    }

    private func stopScrolling() {
        guard let pan = transcript?.panGestureRecognizer, pan.isEnabled else { return }
        pan.isEnabled = false
        pan.isEnabled = true
    }

    private func autoscroll() {
        guard drag != nil, let window = dragPoint, let scroll = transcript else { return }
        let point = scroll.convert(window, from: nil)
        let seen = scroll.bounds.inset(by: scroll.adjustedContentInset)
        let zone: CGFloat = 48
        var dy: CGFloat = 0
        if point.y < seen.minY + zone {
            dy = -min(22, 2 + (seen.minY + zone - point.y) * 0.4)
        } else if point.y > seen.maxY - zone {
            dy = min(22, 2 + (point.y - (seen.maxY - zone)) * 0.4)
        }
        guard dy != 0 else { return }
        let top = -scroll.adjustedContentInset.top
        let bottom = max(top, scroll.contentSize.height - scroll.bounds.height + scroll.adjustedContentInset.bottom)
        let y = min(max(scroll.contentOffset.y + dy, top), bottom)
        guard y != scroll.contentOffset.y else { return }
        Self.autoscrolling = true
        scroll.contentOffset.y = y
        Self.autoscrolling = false
        dragMoved()
    }

    // MARK: The loupe

    private func beginLoupe(at point: CGPoint) {
        #if !targetEnvironment(macCatalyst)
        guard let host else { return }
        loupe = UITextLoupeSession.begin(at: point, fromSelectionWidgetView: nil, in: host)
        #endif
    }

    private func moveLoupe(at point: CGPoint, to spot: Spot) {
        guard let loupe, let host, let view = segments[spot.segment].view else { return }
        loupe.move(to: point, withCaretRect: host.convert(view.selectionCaret(at: spot.offset), from: view), trackingCaret: true)
    }

    private func endLoupe() {
        loupe?.invalidate()
        loupe = nil
    }

    // MARK: What it gives

    /// The selected pieces, in the order they're read: none of a segment whose words changed
    /// since (the next frame lets the selection go).
    private func selectedPieces() -> [SelectionText.Piece] {
        guard let start, let end else { return [] }
        var pieces: [SelectionText.Piece] = []
        for i in start.segment...end.segment {
            guard let view = segments[i].view, view.selectionLength == segments[i].length else { continue }
            let length = view.selectionLength
            let from = min(i == start.segment ? start.offset : 0, length)
            let to = min(i == end.segment ? end.offset : length, length)
            if to > from { pieces.append(view.selectionPiece(NSRange(location: from, length: to - from))) }
        }
        return pieces
    }

    /// The selection as Markdown (`SelectionText`).
    func selectedText() -> String {
        SelectionText.joined(selectedPieces())
    }

    func copySelection() {
        guard isActive else { return }
        UIPasteboard.general.string = selectedText()
    }

    /// The row's own items for selected words (`TextMenu`): a reply that's only code or a
    /// table has them too.
    private var textMenu: TextMenu? {
        segments.lazy.compactMap { $0.view?.selectionMenu }.first
    }

    /// What's selected, in the host, cut to what shows of the transcript.
    private func selectionBounds() -> CGRect {
        guard let host, let start, let end else { return .null }
        var rect = CGRect.null
        for i in start.segment...end.segment {
            guard let view = segments[i].view else { continue }
            let seen = shown(view)
            if i != start.segment && i != end.segment {
                rect = rect.union(seen)
                continue
            }
            // From its first selected line to its last: the carets' lines, the segment's width.
            let top = i == start.segment ? host.convert(view.selectionCaret(at: start.offset), from: view).minY : seen.minY
            let bottom = i == end.segment ? host.convert(view.selectionCaret(at: end.offset), from: view).maxY : seen.maxY
            rect = rect.union(CGRect(x: seen.minX, y: top, width: seen.width, height: max(1, bottom - top)))
        }
        if let scroll = transcript {
            let visible = host.convert(scroll.bounds.inset(by: scroll.adjustedContentInset), from: scroll)
            let cut = rect.intersection(visible)
            if !cut.isNull { rect = cut }
        }
        return rect
    }

    private func presentMenu(at point: CGPoint? = nil) {
        guard isActive, let host else { return }
        let rect = selectionBounds()
        guard !rect.isNull else { return }
        let source = overlay.convert(point ?? CGPoint(x: rect.midX, y: rect.minY), from: host)
        // Once a message's menu, put away as this began, has gone.
        DispatchQueue.main.async { [weak self] in
            guard let self, isActive else { return }
            editMenu?.presentEditMenu(with: UIEditMenuConfiguration(identifier: nil, sourcePoint: source))
        }
    }

    func editMenuInteraction(_ interaction: UIEditMenuInteraction, menuFor configuration: UIEditMenuConfiguration, suggestedActions: [UIMenuElement]) -> UIMenu? {
        guard isActive else { return nil }
        let pieces = selectedPieces()
        let text = SelectionText.joined(pieces)
        let copy = UIAction(title: "Copy", image: UIImage(systemName: "doc.on.doc")) { [weak self] _ in self?.copySelection() }
        let share = UIAction(title: "Share…", image: UIImage(systemName: "square.and.arrow.up")) { [weak self] _ in self?.share(text) }
        let selected = TextMenu.Selected(markdown: text, plain: SelectionText.plain(pieces))
        return UIMenu(children: [copy] + (textMenu?.items(selected) ?? []) + [share])
    }

    func editMenuInteraction(_ interaction: UIEditMenuInteraction, targetRectFor configuration: UIEditMenuConfiguration) -> CGRect {
        guard let host else { return .null }
        return overlay.convert(selectionBounds(), from: host)
    }

    private func share(_ text: String) {
        guard var top = host?.window?.rootViewController else { return }
        while let presented = top.presentedViewController { top = presented }
        let sheet = UIActivityViewController(activityItems: [text], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = overlay
        sheet.popoverPresentationController?.sourceRect = host.map { overlay.convert(selectionBounds(), from: $0) } ?? overlay.bounds
        top.present(sheet, animated: true)
    }

    // MARK: UIGestureRecognizerDelegate

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        // A handle's touches are its own.
        if hostGestures.contains(gestureRecognizer) { return !(touch.view is SelectionHandleView) }
        return true
    }

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        guard let host else { return false }
        if let pan = gestureRecognizer as? UIPanGestureRecognizer, handleDrags.contains(pan) { return isActive }
        var point = gestureRecognizer.location(in: host)
        if gestureRecognizer === pointerDrag, let pan = pointerDrag {
            let moved = pan.translation(in: host)
            point = CGPoint(x: point.x - moved.x, y: point.y - moved.y)
        }
        guard hasWords(at: point) else { return false }
        // A hold on a link is the link's: its menu.
        if gestureRecognizer === press, link(at: point) { return false }
        return true
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldBeRequiredToFailBy otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        // A handle's drag holds the transcript's scrolling back.
        guard let pan = gestureRecognizer as? UIPanGestureRecognizer, handleDrags.contains(pan) else { return false }
        return otherGestureRecognizer === transcript?.panGestureRecognizer
    }

    private func link(at point: CGPoint) -> Bool {
        guard let host, let hit = host.hitTest(point, with: nil) else { return false }
        var view: UIView? = hit
        while let v = view, v !== host {
            if let prose = v as? ProseTextView { return prose.link(at: prose.convert(point, from: host)) != nil }
            view = v.superview
        }
        return false
    }
}

/// The display link's target, so it doesn't keep the selection.
@MainActor
private final class Tick: NSObject {
    weak var selection: WideSelection?
    init(_ selection: WideSelection) { self.selection = selection }
    @objc func fire() { selection?.tick() }
}
