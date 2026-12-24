#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

/// A section's heading and note in Settings are the theme's grey, not the system's, which is too pale on a light
/// theme's page: the strongest color drawn there is the theme's own.
@MainActor
@Test(.enabled(if: !MacCheck.on)) func aSectionsHeadingAndNoteAreTheThemesGrey() async throws {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    for (name, palette) in [("light", ThemePalette.light), ("dark", .dark)] + BuiltinPalette.all.filter({ ["catppuccin-latte", "gruvbox-light", "dracula"].contains($0.id) }).map({ ($0.id, $0.palette) }) {
        let theme = Theme(palette: palette, followsSystem: false)
        var heading = CGRect.zero, note = CGRect.zero
        let form = AhForm {
            // Down the page: iOS blurs what's at the screen's top.
            Color.clear.frame(height: 120)
            AhSection { Text("A row") } header: {
                Text("What it’s about").onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { heading = $0 }
            } footer: {
                Text("What to know about it").onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { note = $0 }
            }
        }
        let host = UIHostingController(rootView: form.environment(\.theme, theme))
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = palette.isDark ? .dark : .light
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 700)
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(500))
        let muted = try #require(ThemePalette.rgb(of: UIColor(theme.muted)))
        for (part, place) in [("heading", heading), ("note", note)] {
            #expect(place.height > 8, "\(name): the \(part) is drawn")
            let format = UIGraphicsImageRendererFormat()
            format.scale = 3
            format.preferredRange = .standard
            let image = try #require(UIGraphicsImageRenderer(size: place.size, format: format).image { _ in
                window.drawHierarchy(in: window.bounds.offsetBy(dx: -place.minX, dy: -place.minY), afterScreenUpdates: true)
            }.cgImage)
            var pixels = [UInt8](repeating: 0, count: image.width * image.height * 4)
            let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
            let context = try #require(CGContext(data: &pixels, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
            // A stroke's middle has the color as it is: what's farthest from the page, whose color the corner has.
            let colors = stride(from: 0, to: pixels.count, by: 4).map { i in (0..<3).map { Int(pixels[i + $0]) } }
            func apart(_ a: [Int], _ b: [Int]) -> Int { zip(a, b).map { abs($0 - $1) }.reduce(0, +) }
            let ink = try #require(colors.max { apart($0, colors[0]) < apart($1, colors[0]) })
            #expect(apart(ink, muted) <= 12, "\(name): the \(part) is \(ink), the theme's grey is \(muted)")
        }
    }
}

private extension ThemePalette {
    static func rgb(of color: UIColor) -> [Int]? {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        return color.getRed(&r, green: &g, blue: &b, alpha: &a) ? [r, g, b].map { Int(($0 * 255).rounded()) } : nil
    }
}
#endif
