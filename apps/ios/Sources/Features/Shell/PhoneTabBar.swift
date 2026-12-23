import OSLog
import UIKit

/// A phone's tabs, whose bar always has an edge. The system draws the bar's two platters (the
/// tabs' capsule, Search's circle) as glass and nothing else, and on an iPhone that glass has been
/// missing: icons straight on the text scrolled under them. A `UITabBarAppearance` doesn't reach
/// the platters, so each has a ground of ours behind it, in the bar.
@MainActor
final class PhoneTabBarController: UITabBarController {
    var theme = Theme.system { didSet { if theme != oldValue { paint() } } }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        // On iOS 26 the bar builds its platters in a layout of its own, after this one, and nothing
        // here is told: so its layout is done first, and it's asked again in the next turn.
        tabBar.layoutIfNeeded()
        placeGrounds()
        guard !asksAgain else { return }
        asksAgain = true
        DispatchQueue.main.async { [weak self] in
            self?.asksAgain = false
            self?.placeGrounds()
        }
    }

    private var asksAgain = false

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        placeGrounds()
        // By now a bar this knows has its platters.
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(2))
            self?.sayIfUnknown()
        }
    }

    private func sayIfUnknown() {
        guard !saidUnknown, traitCollection.userInterfaceIdiom == .phone, tabBar.window != nil, !isTabBarHidden, Self.platters(in: tabBar).isEmpty else { return }
        saidUnknown = true
        Logger(subsystem: "dev.ealush.ah.native", category: "tab-bar").error("The tab bar's platters weren't found: it has no ground of ours")
    }

    private var grounds: [PlatterGround] { tabBar.subviews.compactMap { $0 as? PlatterGround } }

    private func paint() {
        grounds.forEach { $0.paint(theme) }
    }

    /// The system makes and drops its platters when it likes (other tabs, another width), so asked
    /// at each layout. A bar built another way than this knows (a later iOS) gets no ground
    /// and is left as the system draws it.
    private func placeGrounds() {
        guard traitCollection.userInterfaceIdiom == .phone else { return }
        let platters = Self.platters(in: tabBar)
        for ground in grounds where !platters.contains(where: { $0 === ground.platter }) { ground.removeFromSuperview() }
        for platter in platters where !grounds.contains(where: { $0.platter === platter }) {
            let ground = PlatterGround(under: platter)
            ground.paint(theme)
            tabBar.insertSubview(ground, at: 0)
        }
        grounds.forEach { $0.follow() }
    }

    private var saidUnknown = false

    /// What the bar's buttons stand on, told by place and shape: the tabs' capsule and, at the
    /// bar's end, Search's circle. Both or neither, so a bar that looks different is left alone.
    static func platters(in bar: UITabBar) -> [UIView] {
        let parts = bar.subviews.filter { part in
            let size = part.bounds.size
            return !(part is PlatterGround) && (40...80).contains(size.height) && size.width >= size.height
                && size.width < bar.bounds.width - 20 && holdsAControl(part)
        }
        guard parts.count == 2, parts.contains(where: { abs($0.bounds.width - $0.bounds.height) < 1 }),
              !parts[0].frame.intersects(parts[1].frame) else { return [] }
        return parts
    }

    private static func holdsAControl(_ view: UIView) -> Bool {
        view is UIControl || view.subviews.contains(where: holdsAControl)
    }
}

/// The ground and edge behind a platter the system draws as glass: with the glass it's what the
/// glass stands on; without it the control still has its shape, and nothing reads through it.
@MainActor
final class PlatterGround: UIView {
    private(set) weak var platter: UIView?
    private let fill = UIView()

    init(under platter: UIView) {
        self.platter = platter
        super.init(frame: platter.frame)
        isUserInteractionEnabled = false
        isAccessibilityElement = false
        cornerConfiguration = .capsule()
        fill.frame = bounds.insetBy(dx: 1, dy: 1)
        fill.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        fill.cornerConfiguration = .capsule()
        addSubview(fill)
        // The platter sizes itself for its tabs and the text size, in its own animations: a view in
        // it that sizes with it says so in the same pass.
        let watch = PlatterWatch(frame: platter.bounds) { [weak self] in self?.follow() }
        platter.insertSubview(watch, at: 0)
        self.watch = watch
    }

    private weak var watch: UIView?

    override func removeFromSuperview() {
        watch?.removeFromSuperview()
        super.removeFromSuperview()
    }

    required init?(coder: NSCoder) { fatalError() }

    func follow() {
        guard let platter else { return }
        bounds.size = platter.bounds.size
        center = platter.center
        alpha = platter.alpha
        isHidden = platter.isHidden
    }

    func paint(_ theme: Theme) {
        backgroundColor = theme.uiPlatterEdge
        fill.backgroundColor = theme.uiPlatter
    }
}

/// Nothing to see: tells when the view it fills changes size.
private final class PlatterWatch: UIView {
    private let changed: () -> Void

    init(frame: CGRect, changed: @escaping () -> Void) {
        self.changed = changed
        super.init(frame: frame)
        autoresizingMask = [.flexibleWidth, .flexibleHeight]
        isUserInteractionEnabled = false
    }

    required init?(coder: NSCoder) { fatalError() }

    override func layoutSubviews() {
        super.layoutSubviews()
        changed()
    }
}
