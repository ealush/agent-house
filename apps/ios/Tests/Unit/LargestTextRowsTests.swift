#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

/// The Diff's counts are each on one line at the largest text ("+1,2" stood over "84").
@MainActor
@Test(.enabled(if: !MacCheck.on)) func aDiffsCountIsNeverBrokenOverTwoLines() async throws {
    let green = try await ink(of: DiffHead(branch: "main", add: 1284, del: 1284)) { $0[1] > $0[0] + 40 && $0[1] > $0[2] + 40 }
    let font = UIFont.preferredFont(forTextStyle: .callout, compatibleWith: UITraitCollection(preferredContentSizeCategory: .accessibilityExtraExtraExtraLarge))
    let top = try #require(green.map(\.y).min()), bottom = try #require(green.map(\.y).max())
    #expect(bottom - top < font.lineHeight, "\(bottom - top) pt high, a line is \(font.lineHeight)")
}

/// A worktree's session: its name's second line starts under the first, not under the icon with the first cut off.
@MainActor
@Test(.enabled(if: !MacCheck.on)) func aWorktreesSessionStandsBesideItsIcon() async throws {
    let tree = WorktreeInfo(path: "/orbit/api", branch: "ah/latency", repo: "/orbit", head: "0", dirty: 0, ahead: 0, sizeBytes: nil, sizePartial: false,
                            sizeTooLarge: false, lastActivityAt: 0, live: [.init(id: "s", name: "Users latency")], sessions: [], orphan: false)
    let teal = try await ink(of: WorktreeMarks(tree: tree) { _ in }.frame(width: 220, alignment: .leading)) { $0[1] > $0[0] + 60 && $0[2] > $0[0] + 60 }
    let left = try #require(teal.map(\.x).min()), top = try #require(teal.map(\.y).min()), bottom = try #require(teal.map(\.y).max())
    #expect(bottom - top > 60, "two lines")
    let second = try #require(teal.filter { $0.y > (top + bottom) / 2 + 8 }.map(\.x).min())
    #expect(second - left > 20, "the second line starts \(second - left) pt from the icon's edge")
}

/// Where a list's row draws in a color, at the largest text, in points.
@MainActor private func ink(of row: some View, where isInk: ([Int]) -> Bool) async throws -> [CGPoint] {
    let window = UIWindow(windowScene: try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first))
    window.overrideUserInterfaceStyle = .light
    window.frame = CGRect(x: 0, y: 0, width: 390, height: 700)
    // Down the page: iOS blurs what's at the screen's top.
    window.rootViewController = UIHostingController(rootView: List { Color.clear.frame(height: 80); row }.environment(\.theme, Theme(palette: .light, followsSystem: false)))
    window.traitOverrides.preferredContentSizeCategory = .accessibilityExtraExtraExtraLarge
    window.isHidden = false
    defer { window.isHidden = true }
    window.layoutIfNeeded()
    try await Task.sleep(for: .milliseconds(500))
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    format.preferredRange = .standard
    let image = try #require(UIGraphicsImageRenderer(size: window.bounds.size, format: format).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }.cgImage)
    var pixels = [UInt8](repeating: 0, count: image.width * image.height * 4)
    let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
    let context = try #require(CGContext(data: &pixels, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4,
                                         space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    return stride(from: 0, to: pixels.count, by: 4).compactMap { i in
        isInk((0..<3).map { Int(pixels[i + $0]) }) ? CGPoint(x: (i / 4) % image.width, y: (i / 4) / image.width) : nil
    }
}
#endif
