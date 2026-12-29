import SwiftUI

extension View {
    /// Takes a finger or a click only where it has stood for a moment, with nothing over it (`AnswerStanding`):
    /// a request that comes in over the card, a banner, a queue that empties under it put another answer where
    /// the finger was going. On a card that has just come in over a list, not before the list's rows do (`RowMoves`).
    /// Goes on the button, not on its label. Keys and VoiceOver press as ever.
    func takesSteadyTaps() -> some View { overlay { SteadyGround().accessibilityHidden(true) } }

    /// Lies over a page, takes its own touches and may go away by itself: an answer it uncovers takes none for a moment.
    func liesOverAnswers() -> some View { background { Cover().accessibilityHidden(true) } }
}

/// Over an answer: it takes the touch itself while the answer is on the move, so nothing is pressed, and
/// lets it through else.
private struct SteadyGround: UIViewRepresentable {
    func makeUIView(context: Context) -> SteadyGroundView { SteadyGroundView() }
    func updateUIView(_ view: SteadyGroundView, context: Context) {
        (view.moves, view.card) = (context.environment.rowMoves, context.environment.overList)
    }
}

private struct Cover: UIViewRepresentable {
    func makeUIView(context: Context) -> CoverView { CoverView() }
    func updateUIView(_ view: CoverView, context: Context) {}
}

final class SteadyGroundView: UIView {
    /// `-AHAnswerMoment 5`: a UI test's tap takes longer to land than the moment lasts.
    private static let moment: TimeInterval = {
        #if DEBUG
        let asked = UserDefaults.standard.double(forKey: "AHAnswerMoment")
        if asked > 0 { return asked }
        #endif
        return AnswerStanding.usual
    }()

    /// The card it's on where that stands over a list, and what knows when that card came.
    var moves: RowMoves?
    var card: String?

    private var standing = AnswerStanding(moment: SteadyGroundView.moment)
    /// How far the finger has scrolled what the answer is in, and where each scroll view was at the last look.
    private var scrolled = CGPoint.zero
    private var offsets: [ObjectIdentifier: (at: CGPoint, byFinger: Bool)] = [:]
    /// Where it and what lies over it are laid out: Core Animation takes them there without waking the app.
    private var laidOut: [CGRect] = []

    override init(frame: CGRect) {
        super.init(frame: frame)
        isAccessibilityElement = false
        accessibilityElementsHidden = true
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:)") }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        standing = AnswerStanding(moment: Self.moment)
        offsets = [:]
        // Back in the same place it has to be seen there again, or nobody knows it stands there till a finger comes.
        laidOut = []
        AnswerWatch.shared.watch(self, window != nil)
    }

    /// Where it's seen now, which on its way to a new place isn't where it's laid out. Whether that's news.
    @discardableResult
    fileprivate func look(at now: TimeInterval) -> Bool {
        guard let window else { return false }
        followScrolls()
        let settingOff = isLaidOutAnew
        laidOut = whereLaidOut(in: window)
        let covers = AnswerWatch.shared.covers(of: self, in: window) { $0.onScreen(in: $1) }
        return standing.saw(onScreen(in: window), under: covers, scrolled: scrolled, at: now) || settingOff
    }

    /// Asked at rest, so without a layer's `presentation()`: that wakes the run loop each time, and nothing slept.
    fileprivate var isLaidOutAnew: Bool { window.map { whereLaidOut(in: $0) != laidOut } ?? false }

    /// Drawn somewhere else than where it's laid out, it or what lies over it: an animation that waits, or runs slowly,
    /// still has it there, and will take it on without waking anyone.
    fileprivate var isOnItsWay: Bool {
        guard let window else { return false }
        let drawn = [onScreen(in: window)] + AnswerWatch.shared.covers(of: self, in: window) { $0.onScreen(in: $1) }
        return zip(drawn, whereLaidOut(in: window)).contains { abs($0.minX - $1.minX) > 0.5 || abs($0.minY - $1.minY) > 0.5 || abs($0.maxX - $1.maxX) > 0.5 || abs($0.maxY - $1.maxY) > 0.5 }
    }

    private func whereLaidOut(in window: UIWindow) -> [CGRect] {
        [convert(bounds, to: window)] + AnswerWatch.shared.covers(of: self, in: window) { $0.convert($0.bounds, to: $1) }
    }

    private func followScrolls() {
        var above = superview
        while let view = above {
            if let scroll = view as? UIScrollView {
                let id = ObjectIdentifier(scroll)
                let at = (scroll.layer.presentation() ?? scroll.layer).bounds.origin
                let byFinger = scroll.isDragging || scroll.isDecelerating
                if let last = offsets[id], byFinger || last.byFinger {
                    scrolled.x += at.x - last.at.x
                    scrolled.y += at.y - last.at.y
                }
                offsets[id] = (at, byFinger)
            }
            above = view.superview
        }
    }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard let window, bounds.contains(point), !answersLieBare else { return nil }
        if event?.isPress == false { return nil }
        let now = CACurrentMediaTime()
        // News to the finger too: this look has seen it set off, so the watch wouldn't, and nobody saw it arrive.
        if look(at: now) { AnswerWatch.shared.follow(at: now) }
        let came = event?.came ?? now
        if let card, moves?.answers(card, came: came) == false { return self }
        return standing.takes(convert(point, to: window), at: came) ? nil : self
    }
}

extension UIEvent {
    /// Passing over something isn't a press, nor is a wheel. Anything else is, whatever a pointer's click is called.
    var isPress: Bool { type != .hover && type != .scroll && type != .transform }

    /// When the finger came down, which a busy app hears of late.
    var came: TimeInterval { PressTime.came(timestamp, now: CACurrentMediaTime()) }
}

/// Behind a toast, a nudge, a pill: says where it lies.
private final class CoverView: UIView {
    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        accessibilityElementsHidden = true
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:)") }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        AnswerWatch.shared.cover(self, window != nil)
    }
}

private extension UIView {
    /// Its frame in a window as it's seen now, on its way or there.
    func onScreen(in window: UIWindow) -> CGRect {
        let layer = layer.presentation() ?? layer
        return layer.convert(layer.bounds, to: window.layer.presentation() ?? window.layer)
    }
}

/// Looks where the answers are, for all of them at once: right after the run loop has handed a frame to the screen,
/// and frame by frame while one is on its way. At rest it wakes nothing; a Mac's Inbox stands open all day.
@MainActor
final class AnswerWatch: NSObject {
    static let shared = AnswerWatch()

    private let answers = NSHashTable<SteadyGroundView>.weakObjects()
    private let covering = NSHashTable<UIView>.weakObjects()
    /// The keyboard, on screen; until it has gone all the way.
    private var keyboard: CGRect?
    private var drawn: CFRunLoopObserver?
    /// Only while something moves: Core Animation moves what's on screen without waking the app.
    private var frames: CADisplayLink?
    var isFollowing: Bool { frames != nil }
    private var lastLook: TimeInterval = 0
    private var lastNews: TimeInterval = 0

    private override init() {
        super.init()
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(keyboardCame(_:)), name: UIResponder.keyboardDidChangeFrameNotification, object: nil)
        center.addObserver(self, selector: #selector(keyboardWent), name: UIResponder.keyboardDidHideNotification, object: nil)
    }

    func watch(_ answer: SteadyGroundView, _ on: Bool) {
        if on {
            // Looked at once it's drawn, as the run loop goes to sleep: before that nobody has seen it.
            answers.add(answer)
            start()
        } else {
            answers.remove(answer)
            if answers.allObjects.isEmpty { stop() }
        }
    }

    func cover(_ view: UIView, _ on: Bool) {
        if on { covering.add(view) } else { covering.remove(view) }
    }

    /// What lies over an answer and takes the touches there, in its window; `frame`: where each is, in its own.
    func covers(of answer: UIView, in window: UIWindow, frame: (UIView, UIWindow) -> CGRect) -> [CGRect] {
        if isCovered(answer, in: window) { return [window.bounds] }
        var covers = covering.allObjects.compactMap { view -> CGRect? in
            guard let over = view.window, over.windowScene === window.windowScene else { return nil }
            return window.convert(frame(view, over), from: over)
        }
        if let keyboard { covers.append(window.convert(keyboard, from: window.screen.coordinateSpace)) }
        return covers
    }

    /// Under something of the system's that no tap passes.
    private func isCovered(_ answer: UIView, in window: UIWindow) -> Bool {
        // Presented, and the answer isn't in it: a sheet, a dialog, a popover, until it has gone all the way.
        var presented = window.rootViewController?.presentedViewController
        while let up = presented {
            if up.viewIfLoaded.map(answer.isDescendant(of:)) != true { return true }
            presented = up.presentedViewController
        }
        // Beside the page, in the window itself: a menu.
        guard let page = window.subviews.lastIndex(where: answer.isDescendant(of:)) else { return false }
        return window.subviews[(page + 1)...].contains { view in
            view.hitTest(view.convert(CGPoint(x: answer.bounds.midX, y: answer.bounds.midY), from: answer), with: nil) != nil
        }
    }

    @objc private func keyboardCame(_ note: Notification) {
        keyboard = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue
        heard.append("frame \(keyboard.map { "\($0)" } ?? "nil") local=\(String(describing: note.userInfo?[UIResponder.keyboardIsLocalUserInfoKey])) at \(CACurrentMediaTime())")
        print("PROBE keyboard", heard.last ?? "")
    }

    @objc private func keyboardWent() {
        keyboard = nil
        heard.append("hid at \(CACurrentMediaTime())")
        print("PROBE keyboard", heard.last ?? "")
    }

    private var heard: [String] = []
    func probe(_ window: UIWindow) -> String {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).map { "\(type(of: $0)) hidden=\($0.isHidden) key=\($0.isKeyWindow) \($0.frame) first=\(Self.first(in: $0).map { "\(type(of: $0))" } ?? "-")" }
        return "now=\(CACurrentMediaTime()) keyboard=\(String(describing: keyboard)) covering=\(covering.allObjects.map { "\($0.window == nil ? "off" : "on") \($0.window?.isHidden ?? true) \($0.frame)" }) heard=\(heard.suffix(8)) windows=\(windows)"
    }
    private static func first(in view: UIView) -> UIView? {
        if view.isFirstResponder { return view }
        for v in view.subviews { if let f = first(in: v) { return f } }
        return nil
    }

    private func start() {
        guard drawn == nil else { return }
        // After Core Animation's own turn (2,000,000): what it shows is laid out by then.
        drawn = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeWaiting.rawValue, true, 2_000_001) { [weak self] _, _ in
            MainActor.assumeIsolated { self?.look() }
        }
        if let drawn { CFRunLoopAddObserver(CFRunLoopGetMain(), drawn, .commonModes) }
    }

    private func stop() {
        if let drawn { CFRunLoopRemoveObserver(CFRunLoopGetMain(), drawn, .commonModes) }
        drawn = nil
        frames?.invalidate()
        frames = nil
    }

    private func look() {
        let now = CACurrentMediaTime()
        if frames == nil {
            guard answers.allObjects.contains(where: \.isLaidOutAnew) else { return }
        } else {
            // The run loop goes round several times a frame.
            guard now - lastLook >= 0.03 else { return }
        }
        lastLook = now
        var news = false
        for answer in answers.allObjects where answer.look(at: now) { news = true }
        // Longer than the list's own moves: where it comes to rest is seen when it does, not when it's pressed. One that
        // still stands away from its place hasn't come to rest; but an animation that never ends keeps nobody awake.
        if news { return follow(at: now) }
        let still = now - lastNews
        guard still >= 0.6, still >= AnswerStanding.patience || !answers.allObjects.contains(where: \.isOnItsWay) else { return }
        frames?.invalidate()
        frames = nil
    }

    /// Something was seen to move: look frame by frame until it has come to rest.
    fileprivate func follow(at now: TimeInterval) {
        lastNews = now
        guard frames == nil else { return }
        let link = CADisplayLink(target: self, selector: #selector(woken))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 15, maximum: 30, preferred: 30)
        link.add(to: .main, forMode: .common)
        frames = link
    }

    /// Being awake is enough: the look comes as the run loop goes back to sleep.
    @objc private func woken() {}
}
