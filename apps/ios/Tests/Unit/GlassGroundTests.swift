#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

/// The color in the middle of `control`, drawn over a loud page into a picture. A picture has no
/// glass (`ImageRenderer` leaves it out), so what's seen is what holds without it.
@MainActor
private func middle(_ control: some View, _ theme: Theme, enabled: Bool = true) throws -> [Int] {
    let page = ZStack {
        Color(red: 0, green: 1, blue: 0)
        control.disabled(!enabled)
    }
    .frame(width: 200, height: 80)
    .environment(\.theme, theme)
    let renderer = ImageRenderer(content: page)
    renderer.scale = 1
    let image = try #require(renderer.cgImage)
    var pixel = [UInt8](repeating: 0, count: 4)
    let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
    let context = try #require(CGContext(data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.draw(image, in: CGRect(x: -100, y: -40, width: 200, height: 80))
    return pixel.prefix(3).map(Int.init)
}

private func rgb(_ hex: String) throws -> [Int] {
    let c = try #require(hexComponents(hex))
    return [c.r, c.g, c.b].map { Int(($0 * 255).rounded()) }
}

private func near(_ a: [Int], _ b: [Int]) -> Bool { zip(a, b).allSatisfy { abs($0 - $1) <= 3 } }

@Test(arguments: [ThemePalette.dark, .light]) @MainActor
func whatFloatsIsSolidWithoutItsGlass(_ palette: ThemePalette) throws {
    let theme = Theme(palette: palette, followsSystem: false)
    let ground = try rgb(palette.isDark ? palette.raised : palette.surface)
    let room = Color.clear.frame(width: 120, height: 44)
    #expect(try near(middle(room.ahGlass(in: Capsule()), theme), ground))
    #expect(try near(middle(room.ahGlass(interactive: true, in: RoundedRectangle(cornerRadius: 20)), theme), ground))
    #expect(try near(middle(room.floats(in: Capsule()), theme), ground))
    #expect(try near(middle(room.ahGlass(fill: theme.accentStrong, in: Capsule()), theme), rgb(palette.accentStrong)))
}

@Test(arguments: [ThemePalette.dark, .light]) @MainActor
func aGlassButtonsGroundIsSolidAndAProminentOnesFilled(_ palette: ThemePalette) throws {
    let theme = Theme(palette: palette, followsSystem: false)
    let button = Button {} label: { Color.clear.frame(width: 80, height: 22) }
    #expect(try near(middle(button.ahGlassButton(), theme), rgb(palette.isDark ? palette.raised : palette.surface)))
    #expect(try near(middle(button.ahGlassButton(prominent: true), theme), rgb(palette.accentStrong)))
    // Not to be pressed: paler, and still nothing of the page through it.
    let off = try middle(button.ahGlassButton(prominent: true), theme, enabled: false)
    let full = try rgb(palette.accentStrong)
    #expect(off[1] < 200 && !near(off, full))
}

/// Search's field and its ✕ get their ground before the glass has a size.
@Test @MainActor
func aGroundLaidOnGlassWithNoSizeYetHasItsEdgeAllRound() throws {
    let glass = UIVisualEffectView(effect: nil), ground = GlassGroundView(frame: CGRect(x: 0, y: 0, width: 48, height: 48))
    ground.lie(on: glass)
    for size in [CGSize(width: 300, height: 48), CGSize(width: 48, height: 48)] {
        glass.frame = CGRect(origin: .zero, size: size)
        glass.layoutIfNeeded()
        ground.layoutIfNeeded()
        #expect(ground.bounds.size == size)
        #expect(try #require(ground.subviews.first).frame == ground.bounds.insetBy(dx: 1, dy: 1))
    }
}

/// SwiftUI resolves a color off the main thread when it draws there: an edge tied to the main actor stopped the app.
@MainActor
@Test(arguments: [true, false])
func anEdgesColorIsFoundOffTheMainThread(followsSystem: Bool) async throws {
    let edge = Theme(palette: .light, followsSystem: followsSystem).platterEdge(quiet: false)
    let here = edge.resolvedColor(with: UITraitCollection(userInterfaceStyle: .light))
    let there = await withCheckedContinuation { done in
        DispatchQueue.global().async { done.resume(returning: edge.resolvedColor(with: UITraitCollection(userInterfaceStyle: .light))) }
    }
    #expect(here == there)
}
#endif
