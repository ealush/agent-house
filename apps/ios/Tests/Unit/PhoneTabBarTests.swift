#if !SWIFT_PACKAGE && canImport(UIKit)
import Testing
import UIKit
@testable import AgentHubNative

/// The phone's bar as the app makes it (two tabs and Search), in a window of a phone's size.
@MainActor
private struct Bar {
    let tabs = PhoneTabBarController()
    let window: UIWindow

    init(_ size: CGSize = CGSize(width: 402, height: 874)) throws {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        window = UIWindow(windowScene: scene)
        window.frame = CGRect(origin: .zero, size: size)
        let search = UISearchTab { _ in UIViewController() }
        search.automaticallyActivatesSearch = true
        tabs.tabs = [("Inbox", "tray"), ("Review", "checkmark.rectangle.stack")].map { name, symbol in
            UITab(title: name, image: UIImage(systemName: symbol), identifier: name) { _ in UIViewController() }
        } + [search]
        tabs.mode = .tabBar
        window.rootViewController = tabs
        window.isHidden = false
        window.layoutIfNeeded()
    }

    /// Until the grounds are there by themselves: no layout is asked for here, as nobody does in the
    /// app either. Two turns of the main queue are plenty; the rest is a slow machine's.
    func settle() async throws {
        for _ in 0..<40 where grounds.count < 2 { try await Task.sleep(for: .milliseconds(50)) }
    }

    var grounds: [PlatterGround] { tabs.tabBar.subviews.compactMap { $0 as? PlatterGround } }

    /// The bar's parts, for a system whose bar is built another way: what a red test has to say.
    var parts: String {
        func lines(_ view: UIView, _ depth: Int) -> [String] {
            let f = view.frame
            let own = String(repeating: "  ", count: depth) + "\(type(of: view))\(view is UIControl ? " (control)" : "")\(view.isHidden ? " (hidden)" : "") \(Int(f.minX)),\(Int(f.minY)) \(Int(f.width))x\(Int(f.height))"
            return [own] + (depth < 6 ? view.subviews.flatMap { lines($0, depth + 1) } : [])
        }
        return "iOS \(UIDevice.current.systemVersion)'s bar:\n" + lines(tabs.tabBar, 0).joined(separator: "\n")
    }
}

/// This iOS's bar has the two platters the ground is made for. Red on a later one: the bar is
/// built differently there and has lost its ground, so look at it again.
@Test @MainActor
func bothOfTheTabBarsPlattersAreFound() async throws {
    guard UIDevice.current.userInterfaceIdiom == .phone else { return }
    let bar = try Bar()
    try await bar.settle()
    let platters = PhoneTabBarController.platters(in: bar.tabs.tabBar)
    #expect(platters.count == 2, "\(bar.parts)")
    #expect(platters.filter { abs($0.bounds.width - $0.bounds.height) < 1 }.count == 1, "Search's circle")
    #expect(bar.grounds.count == 2, "\(bar.parts)")
}

@Test @MainActor
func eachPlatterStandsOnAGroundOfItsOwnSizeBehindIt() async throws {
    guard UIDevice.current.userInterfaceIdiom == .phone else { return }
    let bar = try Bar()
    try await bar.settle()
    #expect(bar.grounds.count == 2, "\(bar.parts)")
    func check(_ when: String) throws {
        for ground in bar.grounds {
            let platter = try #require(ground.platter)
            #expect(ground.frame == platter.frame, "\(when)")
            let all = bar.tabs.tabBar.subviews
            let under = try #require(all.firstIndex(of: ground)), over = try #require(all.firstIndex(of: platter))
            #expect(under < over, "under the icons, \(when)")
        }
    }
    try check("at first")
    // A platter that changes size by itself, as for another text size, takes its ground along.
    let capsule = try #require(bar.grounds.max { $0.bounds.width < $1.bounds.width }?.platter)
    capsule.frame = capsule.frame.insetBy(dx: -8, dy: -3)
    capsule.layoutIfNeeded()
    try check("grown")
    bar.window.frame.size = CGSize(width: 874, height: 402)
    bar.window.layoutIfNeeded()
    try await Task.sleep(for: .milliseconds(100))
    try check("turned")
    bar.tabs.selectedTab = bar.tabs.tabs[1]
    bar.window.layoutIfNeeded()
    try await Task.sleep(for: .milliseconds(100))
    try check("on another tab")
    #expect(bar.grounds.count == 2, "none left over")
}

private func contrast(_ a: String, _ b: String) -> Double {
    let pair = [a, b].map(ThemePalette.contrastWithWhite)
    return pair.max()! / pair.min()!
}

/// Text under the bar can't be read through it, and its edge shows on the page in every look,
/// the palettes mapped as a host's Omarchy theme is among them.
@Test(arguments: [ThemePalette.dark, .light] + BuiltinPalette.all.map(\.palette)) @MainActor
func aPlattersGroundIsSolidAndItsEdgeShows(_ palette: ThemePalette) {
    let theme = Theme(palette: palette, followsSystem: false)
    var alpha: CGFloat = 0
    theme.uiPlatter.getRed(nil, green: nil, blue: nil, alpha: &alpha)
    #expect(alpha == 1)
    for on in [palette.background, palette.isDark ? palette.raised : palette.surface] {
        #expect(contrast(palette.platterEdge(contrast: false), on) >= 1.3)
        #expect(contrast(palette.platterEdge(contrast: true), on) >= 3)
    }
    // A phone's stand on a list's ground and on the surface a conversation is read on.
    for on in [palette.background, palette.surface] {
        #expect(contrast(palette.platterEdge(contrast: false, anywhere: true), on) >= 1.3)
        #expect(contrast(palette.platterEdge(contrast: true, anywhere: true), on) >= 3)
        #expect(contrast(palette.platterEdge(contrast: false, quiet: true, anywhere: true), on) >= 1.15)
    }
    // The small ones' softer edge still shows on the page, and Increase Contrast makes it as strong.
    #expect(contrast(palette.platterEdge(contrast: false, quiet: true), palette.background) >= 1.15)
    #expect(palette.platterEdge(contrast: true, quiet: true) == palette.platterEdge(contrast: true))
}
#endif
