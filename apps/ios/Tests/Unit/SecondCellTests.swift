#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

/// A stacked row's second cell is told from its column's name: the value is in the color of the other values, an
/// agent's table and a widget's alike. Both were the name's grey.
@MainActor
@Test(.enabled(if: !MacCheck.on), arguments: [false, true]) func aStackedRowsSecondValueIsDarkerThanItsName(dark: Bool) async throws {
    let theme = Theme(palette: dark ? .dark : .light, followsSystem: false)
    // Only the second cell is drawn, its name over it: the others are empty.
    let words = "| Where | Responsible for the next release | What to do about it |\n|---|---|---|\n| | The team that owns the sign-in pages | |"
    let json = #"{"type":"table","columns":["Where","Responsible for the next release","What to do about it"],"rows":[["","The team that owns the sign-in pages",""]]}"#
    let widget = WidgetModel(try JSONDecoder().decode(Widget.self, from: Data(json.utf8)))
    for (place, view, value) in [("an agent's", AnyView(MarkdownView(words)), theme.text2), ("a widget's", AnyView(WidgetView(model: widget) { _ in }), theme.text)] {
        let seen = try await colors(of: view.environment(\.theme, theme), on: theme.surface, dark: dark)
        #expect(count(value, in: seen, dark: dark) > 40, "\(place): the value isn't in the values' color")
        #expect(count(theme.muted, in: seen, dark: dark) > 40, "\(place): the name isn't grey")
    }
}

private typealias Tone = [Int]

@MainActor private func count(_ color: Color, in seen: [Tone: Int], dark: Bool) -> Int {
    var (r, g, b, a) = (CGFloat(0), CGFloat(0), CGFloat(0), CGFloat(0))
    UIColor(color).resolvedColor(with: UITraitCollection(userInterfaceStyle: dark ? .dark : .light)).getRed(&r, green: &g, blue: &b, alpha: &a)
    let tone = [r, g, b].map { Int(($0 * 255).rounded()) }
    return seen.reduce(0) { sum, one in zip(one.key, tone).allSatisfy { abs($0 - $1) <= 2 } ? sum + one.value : sum }
}

/// How often each color is drawn.
@MainActor private func colors(of view: some View, on page: Color, dark: Bool) async throws -> [Tone: Int] {
    let window = UIWindow(windowScene: try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first))
    window.overrideUserInterfaceStyle = dark ? .dark : .light
    window.frame = CGRect(x: 0, y: 0, width: 390, height: 500)
    // Down the page: iOS blurs what's at the screen's top.
    window.rootViewController = UIHostingController(rootView: view.padding(.top, 200).padding(.horizontal, 24).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top).background(page).ignoresSafeArea())
    window.isHidden = false
    defer { window.isHidden = true }
    window.layoutIfNeeded()
    try await Task.sleep(for: .milliseconds(500))
    let format = UIGraphicsImageRendererFormat()
    format.scale = 3
    format.preferredRange = .standard
    let image = try #require(UIGraphicsImageRenderer(size: window.bounds.size, format: format).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }.cgImage)
    var pixels = [UInt8](repeating: 0, count: image.width * image.height * 4)
    let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
    let context = try #require(CGContext(data: &pixels, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4,
                                         space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    return stride(from: 0, to: pixels.count, by: 4).reduce(into: [:]) { seen, i in seen[(0..<3).map { Int(pixels[i + $0]) }, default: 0] += 1 }
}
#endif
