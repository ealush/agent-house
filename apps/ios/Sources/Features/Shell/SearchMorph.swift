import SwiftUI
import UIKit

/// A phone's switch into Search from a tab's page (the Inbox, Review), or out of it back to
/// one, as one movement with the keyboard: the page's bar fades, its title goes up to where
/// Search's is and becomes it, its list gives way to what Search finds, and the field comes up
/// on the keyboard. Put away, the same backwards. The title is one, live, over both pages, its
/// letters changing from the page's word into Search's (and back) as it goes.
///
/// The keyboard sets the time. Going in, the field takes it as Search appears, but the keyboard
/// says it's moving only a moment after the switch has begun: the pages wait for it, then move
/// on its duration and curve. Coming out, the tab bar takes the keyboard from the field as the
/// switch is asked for, a moment before it begins: the pages take the keyboard's time that's left.
///
/// The page going away (or coming back) moves as a picture of itself: a live page's glass,
/// faded, sometimes never said it finished, and UI tests waited a minute at every step after.
/// Search's page moves live, and its field rides the keyboard as it always does.
@MainActor
final class SearchMorph: NSObject, UIViewControllerAnimatedTransitioning {
    /// The page's title and Search's, as they were drawn, to turn one into the other.
    struct Title {
        let page: TabTitleSpot
        let search: TabTitleSpot
        let theme: Theme
        /// The window's, kept from one switch to the next.
        let word: SearchTitleWord
        /// Told once the switch is over, the titles back in their pages.
        let ended: @MainActor () -> Void
    }

    /// Into Search, or out of it.
    private let opening: Bool
    private unowned let search: SearchTabController
    /// The pages' ground, under both while they cross.
    private let ground: UIColor
    /// Asked once both pages are laid out: how far the page's title sits below Search's, and
    /// the two titles when they can turn one into the other.
    private let measure: @MainActor () -> (lift: CGFloat, title: Title?)
    /// Listening from the moment the switch is asked for: coming out, the keyboard goes then.
    private let keyboard = KeyboardWatch()

    init(opening: Bool, search: SearchTabController, ground: UIColor, measure: @escaping @MainActor () -> (lift: CGFloat, title: Title?)) {
        self.opening = opening
        self.search = search
        self.ground = ground
        self.measure = measure
    }

    /// With no keyboard moving (a hardware keyboard, or it was already down), about its time.
    private static let fallback = KeyboardWatch.Timing(duration: 0.38, curve: UInt(UIView.AnimationCurve.easeInOut.rawValue))
    /// How long the pages wait for a keyboard that's on its way up to say so.
    private static let patience: TimeInterval = 0.25

    func transitionDuration(using context: (any UIViewControllerContextTransitioning)?) -> TimeInterval {
        (keyboard.timing ?? Self.fallback).duration
    }

    func animateTransition(using context: any UIViewControllerContextTransitioning) {
        guard let from = context.view(forKey: .from), let to = context.view(forKey: .to),
              let toController = context.viewController(forKey: .to) else {
            keyboard.stop()
            context.completeTransition(!context.transitionWasCancelled)
            return
        }
        let container = context.containerView
        to.frame = context.finalFrame(for: toController)
        let ground = UIView(frame: container.bounds)
        ground.backgroundColor = self.ground
        let page = search.pageView
        let picture: Picture
        let lift: CGFloat
        let title: Title?
        if opening {
            // The page as it was, over Search: as it fades, Search shows through.
            picture = Picture(of: from, in: container, afterUpdates: false)
            container.addSubview(ground)
            container.addSubview(to)
            picture.add(to: container)
            to.layoutIfNeeded()
            (lift, title) = measure()
            page.transform = CGAffineTransform(translationX: 0, y: lift)
        } else {
            // The page under Search, its picture over it, invisible, a title's lift up.
            container.insertSubview(to, belowSubview: from)
            container.insertSubview(ground, belowSubview: from)
            to.layoutIfNeeded()
            (lift, title) = measure()
            picture = Picture(of: to, in: container, afterUpdates: true)
            picture.add(to: container)
        }
        // The one title, over both, where the page's word was drawn (or Search's); the page's
        // own, in its picture, covered.
        let word = title.map { title in
            picture.cover(container.convert(title.page.frame, from: nil), with: self.ground)
            title.word.show(title, opening: opening, over: container)
            return title.word
        }
        if !opening { picture.set(alpha: 0, lift: lift) }

        pending = { [opening, lift] timing in
            Self.move(picture: picture, page: page, word: word, opening: opening, lift: lift, timing: timing) {
                picture.remove()
                ground.removeFromSuperview()
                page.transform = .identity
                context.completeTransition(!context.transitionWasCancelled)
                // The titles show in their pages first, then the one over them goes.
                title?.ended()
                Task { @MainActor in
                    try? await Task.sleep(for: .milliseconds(50))
                    word?.hide()
                }
            }
        }
        if let timing = keyboard.timing, let movedAt = keyboard.movedAt {
            // Already going (down, as the tab bar took it): the time it has left.
            let left = timing.duration - (CACurrentMediaTime() - movedAt)
            begin(.init(duration: max(left, timing.duration / 2), curve: timing.curve))
        } else if opening, search.typing {
            // On its way up: as it says it's moving, or not long after if it never does.
            keyboard.onMove = { [weak self] timing in self?.begin(timing) }
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(Self.patience))
                self.begin(Self.fallback)
            }
        } else {
            begin(Self.fallback)
        }
    }

    /// The movement, once its time is known: the first call starts it.
    private var pending: ((KeyboardWatch.Timing) -> Void)?

    private func begin(_ timing: KeyboardWatch.Timing) {
        keyboard.stop()
        guard let run = pending else { return }
        pending = nil
        run(timing)
    }

    private static func move(picture: Picture, page: UIView, word: SearchTitleWord?, opening: Bool, lift: CGFloat, timing: KeyboardWatch.Timing, completion: @escaping () -> Void) {
        let duration = timing.duration
        UIView.animate(withDuration: duration, delay: 0, options: UIView.AnimationOptions(rawValue: timing.curve << 16)) {
            page.transform = opening ? .identity : CGAffineTransform(translationX: 0, y: lift)
            picture.set(lift: opening ? lift : 0)
            word?.arrive()
        } completion: { _ in
            completion()
        }
        // The lists cross early in the movement, so the two aren't seen over each other long;
        // the bar's buttons are gone in the first half going, and back in the second coming.
        UIView.animate(withDuration: duration * 0.6, delay: 0, options: .curveEaseOut) {
            picture.body.alpha = opening ? 0 : 1
        }
        word?.change(over: duration)
        if let bar = picture.bar {
            UIView.animate(withDuration: duration / 2, delay: opening ? 0 : duration / 2, options: opening ? .curveEaseOut : .curveEaseIn) {
                bar.alpha = opening ? 0 : 1
            }
        }
    }

    /// The page's bar, while it shows one (Search has none).
    static func bar(in view: UIView) -> UINavigationBar? {
        var queue = [view]
        while !queue.isEmpty {
            let next = queue.removeFirst()
            if let bar = next as? UINavigationBar, !bar.isHidden, bar.alpha > 0.01, bar.bounds.height > 0 { return bar }
            queue.append(contentsOf: next.subviews.filter { !$0.isHidden })
        }
        return nil
    }

    /// A picture of a page in two: its bar (to the bar's foot), which fades on its own, and the rest.
    @MainActor
    private struct Picture {
        let bar: UIView?
        let body: UIView

        init(of view: UIView, in container: UIView, afterUpdates: Bool) {
            let size = view.bounds.size
            let foot = SearchMorph.bar(in: view).map { $0.convert($0.bounds, to: view).maxY } ?? 0
            func piece(_ rect: CGRect, afterUpdates: Bool) -> UIView {
                let snapshot = view.resizableSnapshotView(from: rect, afterScreenUpdates: afterUpdates, withCapInsets: .zero) ?? UIView()
                snapshot.frame = view.convert(rect, to: container)
                return snapshot
            }
            bar = foot > 0 ? piece(CGRect(x: 0, y: 0, width: size.width, height: foot), afterUpdates: afterUpdates) : nil
            // The screen's already drawn for the bar's.
            body = piece(CGRect(x: 0, y: foot, width: size.width, height: size.height - foot), afterUpdates: afterUpdates && bar == nil)
        }

        func add(to container: UIView) {
            container.addSubview(body)
            if let bar { container.addSubview(bar) }
        }

        func set(alpha: CGFloat? = nil, lift: CGFloat) {
            for piece in [body, bar].compactMap({ $0 }) {
                if let alpha { piece.alpha = alpha }
                piece.transform = CGAffineTransform(translationX: 0, y: -lift)
            }
        }

        /// Hides what's drawn at `rect` (the container's points, the picture where it was taken)
        /// under the ground, as the picture moves and fades.
        func cover(_ rect: CGRect, with ground: UIColor) {
            for piece in [body, bar].compactMap({ $0 }) {
                let shown = rect.insetBy(dx: -2, dy: -2).intersection(piece.frame)
                guard !shown.isNull, !shown.isEmpty else { continue }
                let patch = UIView(frame: shown.offsetBy(dx: -piece.frame.minX, dy: -piece.frame.minY))
                patch.backgroundColor = ground
                piece.addSubview(patch)
            }
        }

        func remove() {
            body.removeFromSuperview()
            bar?.removeFromSuperview()
        }
    }
}

/// The title over both pages as they switch: drawn as theirs are, where the one going was, it
/// moves to where the one coming is, its letters turning from one word into the other. One a
/// window, kept from one switch to the next, out of sight between them.
@MainActor
final class SearchTitleWord {
    @MainActor @Observable fileprivate final class Shown {
        var word = ""
        var theme: Theme?
    }

    private struct Drawn: View {
        let shown: Shown
        var body: some View {
            if let theme = shown.theme {
                AhTitleWord(word: shown.word)
                    .lineLimit(1)
                    .fixedSize()
                    .contentTransition(.numericText())
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .environment(\.theme, theme)
            }
        }
    }

    private let shown = Shown()
    private let host: UIHostingController<Drawn>
    private var end = ""
    /// From where it starts to where it ends.
    private var travel = CGAffineTransform.identity

    init() {
        host = UIHostingController(rootView: Drawn(shown: shown))
        // Its own place, wherever on the screen that is: no safe area moving the word down in it.
        host.safeAreaRegions = []
        host.view.backgroundColor = .clear
        host.view.isUserInteractionEnabled = false
        // A picture of the titles VoiceOver reads in the pages.
        host.view.accessibilityElementsHidden = true
        host.view.isHidden = true
    }

    /// Over the switching pages (in their window), where the word it starts from was drawn.
    func show(_ title: SearchMorph.Title, opening: Bool, over container: UIView) {
        guard let window = container.window else { return }
        let (start, end) = opening ? (title.page, title.search) : (title.search, title.page)
        self.end = end.word
        var still = Transaction()
        still.disablesAnimations = true
        withTransaction(still) {
            shown.word = start.word
            shown.theme = title.theme
        }
        window.addSubview(host.view)
        host.view.transform = .identity
        // As wide as the screen allows: the word coming may be longer.
        host.view.frame = CGRect(x: start.frame.minX, y: start.frame.minY, width: window.bounds.width - start.frame.minX, height: start.frame.height)
        travel = CGAffineTransform(translationX: end.frame.minX - start.frame.minX, y: end.frame.minY - start.frame.minY)
        host.view.isHidden = false
        host.view.layoutIfNeeded()
    }

    /// Where it ends (in the pages' movement).
    func arrive() { host.view.transform = travel }

    /// The letters turn from the one word to the other, from the start of the movement and
    /// settled as it lands: each letter's turn starts a moment after the one before it's, so
    /// the whole runs on past the time it's given. Told once the word it starts from is drawn.
    func change(over duration: TimeInterval) {
        Task { @MainActor [shown, end] in
            withAnimation(.easeOut(duration: duration * 0.6)) { shown.word = end }
        }
    }

    func hide() { host.view.isHidden = true }
}

/// The keyboard's first move from when it's made until it's stopped: its duration and curve,
/// and when it said so.
@MainActor
private final class KeyboardWatch: NSObject {
    struct Timing {
        let duration: TimeInterval
        /// A `UIView.AnimationCurve`'s raw value, the keyboard's own included.
        let curve: UInt
    }

    private(set) var timing: Timing?
    private(set) var movedAt: CFTimeInterval?
    /// Told once, as the keyboard says it's moving.
    var onMove: ((Timing) -> Void)?

    override init() {
        super.init()
        NotificationCenter.default.addObserver(self, selector: #selector(moves(_:)), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
    }

    func stop() {
        NotificationCenter.default.removeObserver(self)
        onMove = nil
    }

    @objc private func moves(_ note: Notification) {
        guard timing == nil, let info = note.userInfo,
              let duration = (info[UIResponder.keyboardAnimationDurationUserInfoKey] as? NSNumber)?.doubleValue, duration > 0 else { return }
        let timing = Timing(duration: duration, curve: (info[UIResponder.keyboardAnimationCurveUserInfoKey] as? NSNumber)?.uintValue ?? UInt(UIView.AnimationCurve.easeInOut.rawValue))
        self.timing = timing
        movedAt = CACurrentMediaTime()
        onMove?(timing)
    }
}

