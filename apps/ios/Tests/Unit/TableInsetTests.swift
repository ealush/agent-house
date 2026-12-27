#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

/// How far a table's words and lines stand from the edges of its ground, read off what's drawn: 12, whether it's
/// a table or its rows stacked, wherever it stands.
@MainActor
@Test(.enabled(if: !MacCheck.on)) func aTablesWordsStandOffItsGroundsEdge() async throws {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let small = "| Check | Result |\n|---|---|\n| Tests | Pass |\n| Lint | Pass |"
    let long = "| Where | What it says | What to do about it |\n|---|---|---|\n| The users list | Runs one query for every user on the page | Keep the whole list for thirty seconds |\n| The settings page | Loads the billing plan twice when opened | Read it once and hand it on to both |"
    let names = "| Where | Responsible for the next release | What to do about it |\n|---|---|---|\n| The users list | The team that owns the sign-in pages | Keep the whole list for thirty seconds |"
    let hebrew = "| איפה | מה כתוב | מה עושים |\n|---|---|---|\n| רשימת המשתמשים | שאילתה אחת לכל משתמש שמופיע בעמוד | לשמור את כל הרשימה לשלושים שניות |\n| עמוד ההגדרות | טוען את תוכנית החיוב פעמיים בכל פתיחה | לקרוא פעם אחת ולהעביר לשני המקומות |"
    for palette in [ThemePalette.dark, .light] {
        let theme = Theme(palette: palette, followsSystem: false).forReading
        let places: [(String, String, Theme, Color, DynamicTypeSize)] = [
            ("a table", small, theme, theme.readingPage, .large), ("stacked", long, theme, theme.readingPage, .large),
            ("in your message", long, theme.inBubble, theme.bubble, .large), ("in another session's", long, theme.inOther, theme.other, .large),
            ("in a review", long, Theme(palette: palette, followsSystem: false).inBox, theme.tile, .large),
            ("right to left", hebrew, theme, theme.readingPage, .large), ("at the largest size", long, theme, theme.readingPage, .accessibility5),
            ("a long name", names, theme, theme.readingPage, .large), ("a long name at the largest size", names, theme, theme.readingPage, .accessibility5),
        ]
        for (place, words, theme, page, size) in places {
            let edges = try await Drawn(scene, MarkdownView(words, compact: true).environment(\.theme, theme).environment(\.dynamicTypeSize, size), page: UIColor(page), over: UIColor(theme.surface), dark: palette.isDark).edges()
            let name = "\(place), \(palette.isDark ? "dark" : "light"): \(edges)"
            print("table inset, \(name)")
            // The first letter's own room is a point or two more.
            #expect((11.5...15).contains(place == "right to left" ? edges.right : edges.left), "\(name)")
            #expect(edges.left >= 11.5 && edges.right >= 11.5, "\(name)")
        }
    }
}

/// A view on a page of one color, as pixels.
@MainActor private struct Drawn {
    private var pixels: [UInt8]
    private let width: Int, height: Int
    private static let scale = 3

    init(_ scene: UIWindowScene, _ view: some View, page: UIColor, over: UIColor, dark: Bool) async throws {
        let size = CGSize(width: 390, height: 1400)
        // Well down the screen: at its top iOS blurs what scrolls under the status bar, a table with it.
        let host = UIHostingController(rootView: view.frame(width: 340).padding(.top, 120).frame(width: size.width, height: size.height, alignment: .top).background(Color(uiColor: page)))
        host.safeAreaRegions = []
        host.view.backgroundColor = over
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = dark ? .dark : .light
        window.frame = CGRect(origin: .zero, size: size)
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        host.view.frame = window.bounds
        host.view.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(400))
        let format = UIGraphicsImageRendererFormat()
        format.scale = CGFloat(Self.scale)
        format.preferredRange = .standard
        let image = try #require(UIGraphicsImageRenderer(size: size, format: format).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }.cgImage)
        (width, height) = (image.width, image.height)
        pixels = [UInt8](repeating: 0, count: width * height * 4)
        let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
        let context = try #require(CGContext(data: &pixels, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    }

    private func off(_ x: Int, _ y: Int, _ color: (Int, Int)) -> Int {
        (0..<3).map { abs(Int(pixels[(y * width + x) * 4 + $0]) - Int(pixels[(color.1 * width + color.0) * 4 + $0])) }.max() ?? 0
    }

    /// From the ground's left and right edges to the nearest thing drawn on it, in points.
    func edges() throws -> (left: Double, right: Double) {
        let page = (2, height - 3), inside = 12 * Self.scale
        // The ground: under the page's color nowhere along its left side.
        let probe = (0..<height).filter { off(28 * Self.scale, $0, page) > 2 }
        let top = try #require(probe.first) + inside, bottom = try #require(probe.last) - inside
        let middle = (top + bottom) / 2
        let left = try #require((0..<width).first { off($0, middle, page) > 2 }), right = try #require((0..<width).last { off($0, middle, page) > 2 })
        let ground = (left + Self.scale, middle)
        var near = (left: width, right: width)
        for y in top..<bottom {
            if let x = (left + Self.scale...right - Self.scale).first(where: { off($0, y, ground) > 8 }) { near.left = min(near.left, x - left) }
            if let x = (left + Self.scale...right - Self.scale).last(where: { off($0, y, ground) > 8 }) { near.right = min(near.right, right - x) }
        }
        return (Double(near.left) / Double(Self.scale), Double(near.right) / Double(Self.scale))
    }
}
#endif
