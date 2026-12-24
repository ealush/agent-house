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
#endif
