#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

/// The question on "You answered" is there to read without a tap, up to five lines; one that's longer
/// shows its first four, and has a chevron.
@MainActor
@Test(.enabled(if: !MacCheck.on)) func whatYouAnsweredIsThereToRead() async throws {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let sentence = "The nightly export holds every row in memory before it writes the first one. "
    /// Its height, and whether anything is drawn where a chevron stands.
    func card(_ kind: String, _ event: String?, _ question: String?) async throws -> (height: CGFloat, chevron: Bool) {
        let from = MessageFrom(kind: kind, session: "x", event: event, by: "ah", question: question)
        var height: CGFloat = 0, heights: [CGFloat] = []
        let theme = Theme(palette: .light, followsSystem: false)
        let view = AhSays(from: from, text: "Yes").onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0; heights.append($0) }
            .frame(width: 360).frame(width: 390, height: 700, alignment: .top).background(theme.surface).environment(\.theme, theme).environment(\.dynamicTypeSize, .large)
        let host = UIHostingController(rootView: view)
        host.safeAreaRegions = []
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = .light
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 700)
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(500))
        // A row that came in with one height and took another would move the conversation.
        #expect(heights.count == 1, "\(question ?? "no question"): \(heights)")
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.preferredRange = .standard
        // The first line's right end, inside the card's edge.
        let end = CGRect(x: 390 - 15 - 40, y: 12, width: 34, height: 14)
        let image = try #require(UIGraphicsImageRenderer(size: end.size, format: format).image { _ in
            window.drawHierarchy(in: window.bounds.offsetBy(dx: -end.minX, dy: -end.minY), afterScreenUpdates: true)
        }.cgImage)
        var pixels = [UInt8](repeating: 0, count: image.width * image.height * 4)
        let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
        let context = try #require(CGContext(data: &pixels, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        let drawn = stride(from: 0, to: pixels.count, by: 4).contains { abs(Int(pixels[$0]) - Int(pixels[0])) > 24 }
        return (height, drawn)
    }
    let none = try await card("answer", nil, nil), short = try await card("answer", nil, "Which version is this?")
    let three = try await card("answer", nil, sentence + "Shall it write them as they come? That changes the file's order.")
    /// So many lines: each is one word that no other fits beside.
    func lines(_ count: Int) -> String { Array(repeating: String(repeating: "m", count: 24), count: count).joined(separator: " ") }
    let four = try await card("answer", nil, lines(4)), five = try await card("answer", nil, lines(5)), six = try await card("answer", nil, lines(6))
    let long = try await card("answer", nil, String(repeating: sentence, count: 6)), longer = try await card("answer", nil, String(repeating: sentence, count: 9))
    print("answered: none \(none), short \(short), three \(three), four \(four), five \(five), six \(six), long \(long)")
    #expect(!none.chevron && !short.chevron && !three.chevron, "nothing is hidden")
    #expect(long.chevron && longer.chevron, "there's more")
    #expect(short.height > none.height + 12, "the question has a line of its own")
    #expect(three.height > short.height + 30, "three sentences are all there")
    #expect(!five.chevron && five.height > four.height + 10, "five lines are shown whole")
    #expect(six.chevron && abs(six.height - four.height) < 1, "of six, the first four")
    #expect(long.height == longer.height && abs(long.height - four.height) < 1, "four lines, however long it is")
    // From one line to the next, folded or whole: 1.4 of the words' size, as the web's. One line alone has nothing under it.
    let one = try await card("answer", nil, lines(1)), size = AhType.size(.subheadline)
    for (count, height) in [(4, four.height), (5, five.height), (4, six.height)] {
        let step = (height - one.height) / CGFloat(count - 1) / size
        #expect(abs(step - 1.4) < 0.05, "\(count) lines: \(step)")
    }
    #expect(one.height == short.height && one.height - none.height < size * 1.4 + 2, "one line keeps its height")
    let expired = try await card("event", "expired", sentence + "Shall it write them as they come?")
    #expect(expired.chevron && expired.height > 70, "it reads whole too, and ah's own words are folded under it")
}
#endif
