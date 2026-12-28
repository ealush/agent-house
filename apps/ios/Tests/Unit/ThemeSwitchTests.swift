#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

// What's open when the theme changes is drawn as if it had been opened in it.

private let dark = Theme(palette: .dark, followsSystem: false)
private let light = Theme(palette: .light, followsSystem: false)

/// A window's pixels.
@MainActor
private func pixels(_ window: UIWindow) throws -> Data {
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    format.preferredRange = .standard
    let image = UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
    return try #require(image.cgImage?.dataProvider?.data as Data?)
}

@MainActor
@Test func anOpenConversationTakesTheNewThemesColors() async throws {
    let reader = try Reader([
        .user(key: "u1", seq: 1, at: 0, parts: [.text("Rotate the API keys")]),
        .agent(key: "m2", seq: 2, at: 0, items: [.part(key: "m2.0", part: .text("Two keys are **old**.\n\n- `orbit-api`\n- `orbit-web`"))]),
    ])
    reader.window.windowScene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    func opened(in theme: Theme) async throws -> TranscriptController {
        let controller = TranscriptController(session: reader.session, scene: reader.scene, scroll: TranscriptScroll())
        reader.window.rootViewController = controller
        reader.window.isHidden = false
        controller.setInsets(top: 60, bottom: 80)
        show(theme, controller)
        controller.update(TranscriptContent(blocks: reader.blocks))
        try await reader.settle()
        return controller
    }
    func show(_ theme: Theme, _ controller: TranscriptController) {
        reader.window.overrideUserInterfaceStyle = theme.interfaceStyle
        reader.window.backgroundColor = theme.uiBackground
        controller.applyEnvironment(theme: theme, hostFiles: nil, reduceMotion: true)
    }
    defer { reader.window.isHidden = true }

    _ = try await opened(in: dark)
    let expected = try pixels(reader.window)
    let controller = try await opened(in: light)
    #expect(try pixels(reader.window) != expected)

    // Only the theme changes; nothing new was said.
    show(dark, controller)
    try await reader.settle()
    #expect(try pixels(reader.window) == expected)
}

/// The app set to dark on a device in light, or the other way round.
@MainActor
@Test func aWidgetsWordsAreInTheThemesInkWhateverTheDeviceIsSetTo() async throws {
    let json = #"{"type":"stats","title":"This week","items":[{"label":"Runs","value":"128"}]}"#
    let widget = WidgetModel(try JSONDecoder().decode(Widget.self, from: Data(json.utf8)))
    func drawn(_ device: UIUserInterfaceStyle) async throws -> Data {
        let window = UIWindow(windowScene: try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first))
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 300)
        window.overrideUserInterfaceStyle = device
        window.rootViewController = UIHostingController(rootView: ZStack {
            dark.background.ignoresSafeArea()
            WidgetView(model: widget) { _ in }
        }.environment(\.theme, dark))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        for _ in 0..<6 {
            window.layoutIfNeeded()
            try await Task.sleep(for: .milliseconds(50))
        }
        return try pixels(window)
    }
    #expect(try await drawn(.light) == drawn(.dark))
}

/// Named for one look, so the device's switch gives them another color; and somebody who asks for more contrast gets more, in every theme.
@Test func aChartsWordsAreNamedForTheLookAndStrongerWithIncreaseContrast() {
    func hex(_ color: Color, _ style: UIUserInterfaceStyle) -> String {
        var (r, g, b, a): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
        UIColor(color).resolvedColor(with: UITraitCollection(userInterfaceStyle: style)).getRed(&r, green: &g, blue: &b, alpha: &a)
        return "#" + [r, g, b].map { String(format: "%02x", Int(($0 * 255).rounded())) }.joined()
    }
    let looks: [(String, Theme, ThemePalette)] = [("system, dark", .system, .dark), ("system, light", .system, .light), ("ah-dark", dark, .dark), ("ah-light", light, .light)]
        + BuiltinPalette.all.map { ($0.id, Theme(palette: $0.palette, followsSystem: false), $0.palette) }
    #expect(looks.count == 19)
    for (name, theme, palette) in looks {
        let scheme: ColorScheme = palette.isDark ? .dark : .light
        // On the page, as in a conversation, and on a card, as in Usage.
        for (place, words, ground) in [("page", theme, palette.background), ("card", theme.inRow, CardTones(palette).card)] {
            let grey = words.chartWords(scheme, .standard), strong = words.chartWords(scheme, .increased)
            for ink in [grey, strong] { #expect(hex(ink, .dark) == hex(ink, .light), "\(name), \(place): it follows the device") }
            let (reads, more) = (ThemePalette.contrast(hex(grey, .light), ground), ThemePalette.contrast(hex(strong, .light), ground))
            #expect(reads >= 4.5 && more >= reads * 1.2, "\(name), \(place): \(reads), with Increase Contrast \(more)")
        }
    }
}
#endif
