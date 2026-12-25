#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

// Settings > Notifications, alerts while the app is closed (`RelayAlertsSection`), as drawn: nothing where
// nothing is offered, and each state it can be in tells itself from the others, whole on the page, also at
// large text. Its words are `HostAlertsTests`'.
// AH_CARD_SHOTS=<folder> (TEST_RUNNER_AH_CARD_SHOTS from xcodebuild) keeps the pictures.

private struct Shown: Sendable {
    let name: String
    var offer = RelayOffer.offered
    var on = true
    var state: RelayAlerts.State? = .on
    var tested: String?
}

private let states: [Shown] = [
    Shown(name: "off", on: false, state: .off),
    Shown(name: "on"),
    Shown(name: "sent", tested: RelayWords.test("sent", host: "orbit")),
    Shown(name: "update", state: .needsUpdate),
    Shown(name: "gone", state: .tokenGone),
    Shown(name: "development", offer: .developmentBuild, on: false, state: nil),
]

/// The section alone on a phone's page, and how far down it reaches (nil: nothing drawn).
@MainActor
private func draw(_ it: Shown, dark: Bool, size: DynamicTypeSize) async throws -> (picture: Data, foot: Int?, height: Int) {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    window.overrideUserInterfaceStyle = dark ? .dark : .light
    window.frame = CGRect(x: 0, y: 0, width: 402, height: size == .large ? 420 : 1500)
    window.rootViewController = UIHostingController(rootView: AhForm {
        RelayAlertsSection(host: "orbit", offer: it.offer, notified: true, on: .constant(it.on), state: it.state, testing: false, tested: it.tested) {}
    }
    .environment(\.theme, Theme(palette: dark ? .dark : .light, followsSystem: false)).environment(\.dynamicTypeSize, size).environment(\.horizontalSizeClass, .compact))
    window.isHidden = false
    defer { window.isHidden = true }
    window.layoutIfNeeded()
    try await Task.sleep(for: .milliseconds(400))
    let format = UIGraphicsImageRendererFormat()
    format.scale = 2
    format.preferredRange = .standard
    let drawn = UIGraphicsImageRenderer(size: window.bounds.size, format: format).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
    let png = try #require(drawn.pngData())
    if let folder = ProcessInfo.processInfo.environment["AH_CARD_SHOTS"] {
        try? png.write(to: URL(fileURLWithPath: folder).appendingPathComponent("relay-\(it.name)-\(dark ? "dark" : "light")\(size == .large ? "" : "-largest").png"))
    }
    let image = try #require(drawn.cgImage)
    let width = image.width, height = image.height
    var pixels = [UInt32](repeating: 0, count: width * height)
    let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
    let context = try #require(CGContext(data: &pixels, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    // Clear of the scroll bar and the corners.
    let page = pixels[(height - 3) * width + width / 2]
    let foot = (0..<height).last { y in (width / 10..<width * 9 / 10).contains { x in pixels[y * width + x] != page } }
    return (png, foot, height)
}

@MainActor
@Test(arguments: [false, true], [DynamicTypeSize.large, .accessibility3])
func theRelaysSectionShowsEachStateAndNothingWhereItIsntOffered(_ dark: Bool, _ size: DynamicTypeSize) async throws {
    let none = try await draw(Shown(name: "none", offer: .none), dark: dark, size: size)
    #expect(none.foot == nil, "nothing offered, nothing drawn")
    var pictures: Set<Data> = []
    for state in states {
        let drawn = try await draw(state, dark: dark, size: size)
        pictures.insert(drawn.picture)
        let foot = try #require(drawn.foot, "\(state.name): drawn")
        #expect(foot > 120 && foot < drawn.height - 40, "\(state.name): down to \(foot) of \(drawn.height)")
    }
    #expect(pictures.count == states.count, "no two states look the same")
}
#endif
