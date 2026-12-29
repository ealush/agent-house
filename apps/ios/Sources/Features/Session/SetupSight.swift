import SwiftUI
import UIKit

// A yes to a project's setup counts for what has been read as it stands there now (`CheckoutSetupModel.unseen`, `ReadSoFar`).

/// Where what has to be read stands on its page, how far it has been, and the way there.
@MainActor
final class SetupSight {
    private struct Weak { weak var view: SetupMarkView? }
    private var marks: [Weak] = []
    private var drawn: [SetupMarkView] { marks.compactMap(\.view).filter { $0.window != nil && $0.page != nil } }
    private var (due, looked) = (false, TimeInterval.zero)
    private var again: Task<Void, Never>?
    private var way: Task<Void, Never>?
    private var coming: [String: Saw] = [:]
    typealias Saw = (String, CheckoutSetupModel.Sight?) -> Void

    fileprivate func add(_ view: SetupMarkView) {
        marks.removeAll { $0.view == nil }
        marks.append(.init(view: view))
    }

    /// Something may have moved: not from inside a layout.
    func soon() {
        guard !due else { return }
        due = true
        DispatchQueue.main.async { [weak self] in self?.look() }
    }

    private func look() {
        due = false
        again?.cancel()
        let now = ProcessInfo.processInfo.systemUptime, drawn = drawn
        // Away for a while: it hasn't stood in sight in between.
        if now - looked > 1 { for mark in drawn { mark.read.rest() } }
        looked = now
        var says: [String: (saw: Saw, sight: CheckoutSetupModel.Sight?)] = [:]
        for mark in drawn {
            let box = mark.convert(mark.bounds, to: nil), room = mark.page.flatMap { Self.room(of: $0) } ?? .zero
            mark.read.look(from: room.minY - box.minY, to: room.maxY - box.minY, of: box.height, at: now)
            let sight: CheckoutSetupModel.Sight? = mark.read.isRead ? .read : mark.read.comes ? .comes : nil
            // It can stand in two places: read in one, it's read.
            if says[mark.key]?.sight == .read || (sight == nil && says[mark.key] != nil) { continue }
            says[mark.key] = (mark.saw, sight)
        }
        // Its list can let one go before its moment was over.
        for (key, saw) in coming where says[key] == nil { saw(key, nil) }
        for (key, it) in says { it.saw(key, it.sight) }
        coming = says.filter { $0.value.sight == .comes }.mapValues(\.saw)
        // What stands over the page can grow, and a moment end, with nothing of this moving.
        guard drawn.contains(where: { !$0.read.isRead }) else { return }
        again = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(100))
            if !Task.isCancelled { self?.look() }
        }
    }

    /// What can be seen of a page, in its window: nothing of its bars nor the keyboard lies over it.
    static func room(of page: UIScrollView) -> CGRect? {
        guard let window = page.window, window.windowScene?.activationState != .background else { return nil }
        var room = page.convert(page.bounds.inset(by: page.adjustedContentInset), to: nil).intersection(window.bounds)
        guard !room.isNull else { return nil }
        let keyboard = window.keyboardLayoutGuide.layoutFrame
        if keyboard.height > 0, keyboard.minY > room.minY { room.size.height = min(room.maxY, keyboard.minY) - room.minY }
        return room
    }

    /// The first of `keys` on the page that hasn't been read.
    private func first(of keys: [String]) -> SetupMarkView? {
        drawn.filter { keys.contains($0.key) && !$0.read.isRead }.min { $0.convert($0.bounds, to: nil).minY < $1.convert($1.bounds, to: nil).minY }
    }

    /// Takes you to the first of `keys`, on from where it has been read, and stays with it till it stands there: a list learns how
    /// tall its rows are only as it draws them, and what's on the way moves meanwhile. Your own finger ends it. `far`: it isn't
    /// drawn, so far from here that its list has let it go.
    func bring(_ keys: [String], far: @escaping () -> Void) {
        way?.cancel()
        way = Task { [weak self] in
            for _ in 0..<5 {
                guard let self, !Task.isCancelled else { return }
                let mark = first(of: keys), on = mark?.read.to
                if !go(to: keys) {
                    if drawn.contains(where: { keys.contains($0.key) }) { return }
                    far()
                }
                try? await Task.sleep(for: .milliseconds(450))
                guard !Task.isCancelled else { return }
                // It stands there, or some of it was read by now: the rest is for you to go on to.
                if let mark, mark.read.goesOn || mark.read.to != on || mark.page?.isTracking == true || mark.page?.isDecelerating == true { return }
            }
        }
    }

    /// False: none of it is drawn, or all of it has been read.
    func go(to keys: [String]) -> Bool {
        guard let mark = first(of: keys), let page = mark.page else { return false }
        let top = mark.convert(mark.bounds, to: page).minY, on = mark.read.to, inset = page.adjustedContentInset
        let height = page.bounds.inset(by: inset).height
        // With a line or two of what was read still there, where there's room for that.
        let y = top + on - inset.top - min(on > 0 ? 32 : 8, max(0, height) / 4)
        let lowest = page.contentSize.height + inset.bottom - page.bounds.height
        page.setContentOffset(CGPoint(x: page.contentOffset.x, y: max(-inset.top, min(y, lowest))), animated: !UIAccessibility.isReduceMotionEnabled)
        return true
    }
}

extension View {
    /// All of this is what `mark` names, and nothing else is.
    func sighted(_ mark: SetupMark?) -> some View { background { mark?.accessibilityHidden(true) } }
}

extension View {
    /// What's pressed here is for what stood here before (`SetupWords.rest`): `door` hears what that is now, and `resting` that it's still too new to be pressed.
    func stands(_ now: String, to door: AnswerDoor, resting: Binding<Bool>) -> some View {
        shows(now, to: door).task(id: now) {
            resting.wrappedValue = true
            try? await Task.sleep(for: .seconds(SetupWords.rest))
            if !Task.isCancelled { resting.wrappedValue = false }
        }
    }
}

/// As large as what it stands behind.
struct SetupMark: UIViewRepresentable {
    let key: String
    let sight: SetupSight
    let saw: SetupSight.Saw

    func makeUIView(context: Context) -> SetupMarkView { SetupMarkView(sight) }
    func updateUIView(_ view: SetupMarkView, context: Context) {
        view.saw = saw
        view.key = key
        sight.soon()
    }
}

final class SetupMarkView: UIView {
    var saw: SetupSight.Saw = { _, _ in }
    /// Something else stands here: that hasn't been read.
    var key = "" { didSet { if key != oldValue { read = ReadSoFar() } } }
    fileprivate var read = ReadSoFar()
    fileprivate private(set) weak var page: UIScrollView?
    private let sight: SetupSight
    private var watches: [NSKeyValueObservation] = []

    init(_ sight: SetupSight) {
        self.sight = sight
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        sight.add(self)
    }
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:)") }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        watches = []
        var over = window == nil ? nil : superview
        while let view = over, !(view is UIScrollView) { over = view.superview }
        page = over as? UIScrollView
        guard let page else { return }
        // It moves with its page and as what stands over it grows, without being laid out itself.
        watches = [
            page.observe(\.contentOffset) { [weak sight = sight] _, _ in MainActor.assumeIsolated { sight?.soon() } },
            page.observe(\.contentSize) { [weak sight = sight] _, _ in MainActor.assumeIsolated { sight?.soon() } },
        ]
        sight.soon()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        sight.soon()
    }
}

/// A shell's line, to the letter: nothing is corrected, capitalised, or given curly quotes and long dashes, which a shell reads
/// as other characters. It's drawn whole. Return ends the writing; a line break that's pasted stays, and the host says why
/// that can't run.
struct CommandField: UIViewRepresentable {
    @Binding var text: String
    let hint: String
    @Environment(\.theme) private var theme
    @Environment(\.isEnabled) private var enabled

    func makeUIView(context: Context) -> CommandTextView {
        let view = CommandTextView(frame: .zero, textContainer: nil)
        view.delegate = context.coordinator
        view.isScrollEnabled = false
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.font = AhType.uiFont(.body, mono: true)
        view.adjustsFontForContentSizeCategory = true
        view.smartQuotesType = .no
        view.smartDashesType = .no
        view.smartInsertDeleteType = .no
        view.autocorrectionType = .no
        view.autocapitalizationType = .none
        view.spellCheckingType = .no
        view.inlinePredictionType = .no
        view.dataDetectorTypes = []
        view.returnKeyType = .done
        view.accessibilityLabel = "Command"
        view.accessibilityIdentifier = "setup-command"
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.text = text
        return view
    }

    func updateUIView(_ view: CommandTextView, context: Context) {
        context.coordinator.parent = self
        view.textColor = UIColor(theme.text)
        view.tintColor = UIColor(theme.accent)
        view.hint.text = hint
        view.hint.textColor = UIColor(theme.muted)
        view.isEditable = enabled
        if view.text != text { view.text = text }
        view.hint.isHidden = !text.isEmpty
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: CommandTextView, context: Context) -> CGSize? {
        guard let width = proposal.width, width > 0, width.isFinite else { return nil }
        return CGSize(width: width, height: ceil(uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height))
    }

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: CommandField
        init(parent: CommandField) { self.parent = parent }

        func textViewDidChange(_ view: UITextView) {
            parent.text = view.text
            (view as? CommandTextView)?.hint.isHidden = !view.text.isEmpty
        }

        func textView(_ view: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            guard text == "\n" else { return true }
            view.resignFirstResponder()
            return false
        }
    }
}

final class CommandTextView: UITextView {
    let hint = UILabel()

    override init(frame: CGRect, textContainer: NSTextContainer?) {
        super.init(frame: frame, textContainer: textContainer)
        hint.isAccessibilityElement = false
        addSubview(hint)
    }
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:)") }

    override func layoutSubviews() {
        super.layoutSubviews()
        hint.font = font
        hint.frame = CGRect(origin: .zero, size: CGSize(width: bounds.width, height: hint.intrinsicContentSize.height))
    }
}
