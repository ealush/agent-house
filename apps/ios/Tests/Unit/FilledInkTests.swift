#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

// The words on a filled button are read against its fill, whatever ink the card around it has: "Fix it"
// on an agent's card came out in the card's own dark text, on pink.
// AH_CARD_SHOTS=<folder> (TEST_RUNNER_AH_CARD_SHOTS from xcodebuild) keeps the pictures.

private let palettes: [(name: String, palette: ThemePalette)] =
    [("light", .light), ("dark", .dark)] + BuiltinPalette.all.map { ($0.id, $0.palette) }

private struct NoHost: HTTPTransport {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) { throw URLError(.notConnectedToInternet) }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.notConnectedToInternet) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

/// WCAG's contrast between a filled button's words and its fill, as drawn. `view` has the button alone, at
/// its top left.
@MainActor
private func drawnContrast(_ view: some View, _ palette: ThemePalette, _ name: String) async throws -> Double {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let theme = Theme(palette: palette, followsSystem: false)
    let window = UIWindow(windowScene: scene)
    window.overrideUserInterfaceStyle = palette.isDark ? .dark : .light
    window.frame = CGRect(x: 0, y: 0, width: 390, height: 240)
    window.rootViewController = UIHostingController(rootView: ZStack(alignment: .topLeading) {
        theme.surface.ignoresSafeArea()
        view.padding(.top, 120).padding(.leading, 16)
    }.environment(\.theme, theme))
    window.isHidden = false
    defer { window.isHidden = true }
    window.layoutIfNeeded()
    try await Task.sleep(for: .milliseconds(300))

    let format = UIGraphicsImageRendererFormat()
    format.scale = 3
    format.preferredRange = .standard
    let drawn = UIGraphicsImageRenderer(size: window.bounds.size, format: format).image { _ in
        window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
    }
    if let folder = ProcessInfo.processInfo.environment["AH_CARD_SHOTS"] {
        try? drawn.pngData()?.write(to: URL(fileURLWithPath: folder).appendingPathComponent("ink-\(name).png"))
    }
    let image = try #require(drawn.cgImage)
    let width = image.width, height = image.height
    var pixels = [UInt8](repeating: 0, count: width * height * 4)
    let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
    let context = try #require(CGContext(data: &pixels, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    func color(_ x: Int, _ y: Int) -> String {
        let i = (y * width + x) * 4
        return String(format: "#%02x%02x%02x", Int(pixels[i]), Int(pixels[i + 1]), Int(pixels[i + 2]))
    }

    // Everything that isn't the page, from the button's first row to its last.
    let page = color(width - 3, height - 3)
    var left = width, right = 0, top = height, bottom = 0
    for y in 330..<height { for x in 0..<width where color(x, y) != page {
        left = min(left, x); right = max(right, x); top = min(top, y); bottom = max(bottom, y)
    } }
    let tall = bottom - top
    #expect(tall > 60 && right - left > tall, "\(name): the button is drawn")
    guard tall > 60, right - left > tall else { return 0 }
    // Clear of its round ends, only the fill and the words are left: the fill is most of it.
    var seen: [String: Int] = [:]
    for y in (top + tall / 5)..<(bottom - tall / 5) { for x in (left + tall / 3)..<(right - tall / 3) { seen[color(x, y), default: 0] += 1 } }
    let fill = try #require(seen.max { $0.value < $1.value }?.key)
    #expect(AnswerTones.ratio(fill, page) > 1.05, "\(name): the fill \(fill) stands off the page")
    return seen.keys.map { AnswerTones.ratio($0, fill) }.max() ?? 0
}

@MainActor
private func card() throws -> WidgetView {
    let json = #"{"type":"card","title":"","body":"","actions":[{"label":"Fix it","reply":"Fix it"}]}"#
    return WidgetView(model: WidgetModel(try JSONDecoder().decode(Widget.self, from: Data(json.utf8)))) { _ in }
}

@MainActor
private func signIn() throws -> some View {
    let json = #"{"api":28,"hostname":"box","windows":[{"id":"@1","uid":"s","name":"s","title":"Sign in","statusSource":"hook","project":"app","projectPath":"~/app","status":"waiting","activity":1,"agent":"claude","feed":"claude","branch":"main"}],"history":[],"presets":[],"features":{}}"#
    let state = try JSONDecoder().decode(HubStateDTO.self, from: Data(json.utf8))
    let api = APIClient(origin: try #require(URL(string: "https://box.example.ts.net")), transport: NoHost(), credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "Test", client: "test"))
    let hub = HubStore(api: api)
    hub.useCache(HubStore.StateCache(load: { state }, store: { _ in }))
    let row = try #require(hub.rows.first)
    return GateActionsView(target: AskTarget(row: row, hub: hub) { _, _ in }, gate: AskDTO.Gate(kind: "signin", links: ["https://example.com/login"]))
}

@MainActor
@Test(arguments: palettes.indices)
func aFilledButtonsWordsAreReadOnItsFill(_ index: Int) async throws {
    let (name, palette) = palettes[index]
    let answer = try await drawnContrast(card(), palette, "\(name)-card")
    #expect(answer >= AnswerTones.reads, "\(name): the card's answer is at \(answer)")
    let link = try await drawnContrast(signIn(), palette, "\(name)-signin")
    #expect(link >= AnswerTones.reads, "\(name): the sign-in link is at \(link)")
    // Not to be pressed now, but still to be read.
    let off = try await drawnContrast(card().disabled(true), palette, "\(name)-card-off")
    #expect(off >= 3, "\(name): the card's answer, not to be pressed, is at \(off)")
}

/// Setup's Connect, a job's Schedule: wide, in a capsule. They wrote in white on every accent.
@MainActor
@Test(arguments: palettes.indices)
func aWideFilledButtonsWordsAreReadOnItsFill(_ index: Int) async throws {
    let (name, palette) = palettes[index]
    let wide = Button {} label: { Text("Connect").frame(maxWidth: 300) }.ahFilled().buttonBorderShape(.capsule).controlSize(.large)
    let on = try await drawnContrast(wide, palette, "\(name)-wide")
    #expect(on >= AnswerTones.reads, "\(name): \(on)")
    let off = try await drawnContrast(wide.disabled(true), palette, "\(name)-wide-off")
    #expect(off >= 3, "\(name), not to be pressed: \(off)")
}
#endif
