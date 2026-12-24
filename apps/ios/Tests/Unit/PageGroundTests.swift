#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

private struct NoHost: HTTPTransport {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) { throw URLError(.notConnectedToInternet) }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.notConnectedToInternet) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

/// The colors down a screen's left edge, drawn in a window, over a loud one: what the screen stands on.
@MainActor
private func edge(of screen: some View, _ palette: ThemePalette) async throws -> Set<String> {
    let host = UIHostingController(rootView: ZStack { Color(red: 0, green: 1, blue: 0).ignoresSafeArea(); screen }
        .environment(\.theme, Theme(palette: palette, followsSystem: false)))
    let window = UIWindow(windowScene: try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first))
    window.frame = CGRect(x: 0, y: 0, width: 390, height: 780)
    window.overrideUserInterfaceStyle = palette.isDark ? .dark : .light
    window.rootViewController = host
    window.makeKeyAndVisible()
    defer { window.isHidden = true }
    for _ in 0..<6 {
        window.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(50))
    }
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    format.preferredRange = .standard
    let image = try #require(UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }.cgImage)
    var column = [UInt8](repeating: 0, count: 4 * image.height)
    let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
    let context = try #require(CGContext(data: &column, width: 1, height: image.height, bitsPerComponent: 8, bytesPerRow: 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.draw(image, in: CGRect(x: -2, y: 0, width: image.width, height: image.height))
    let rows = (0..<image.height).map { String(format: "#%02x%02x%02x", column[4 * $0], column[4 * $0 + 1], column[4 * $0 + 2]) }
    var start = 0; var said: [String] = []
    for y in 1...rows.count where y == rows.count || rows[y] != rows[start] { said.append("\(start)-\(y - 1) \(rows[start])"); start = y }
    let name = String(String(describing: type(of: screen)).prefix(16)) + "-" + palette.background.dropFirst()
    print("EDGE", name, said.joined(separator: ", "))
    try? UIImage(cgImage: image).pngData()?.write(to: URL(fileURLWithPath: "/tmp/edge-\(name.filter { $0.isLetter || $0.isNumber || $0 == "-" }).png"))
    return Set((0..<image.height).map { String(format: "#%02x%02x%02x", column[4 * $0], column[4 * $0 + 1], column[4 * $0 + 2]) })
}

/// What you read or write stands on one ground from edge to edge, no band under a bar or a box: the
/// surface, and on a phone the lighter of the two in a light theme.
@MainActor
@Test(arguments: [ThemePalette.dark, ThemePalette.light] + BuiltinPalette.all.filter { $0.id == "catppuccin-latte" }.map(\.palette))
func whatYouReadOrWriteStandsOnOneGround(_ palette: ThemePalette) async throws {
    let ground = UIDevice.current.userInterfaceIdiom == .phone ? palette.reading : palette.surface
    let device = DeviceDescriptor(name: "phone", client: "c")
    let scene = SceneModel(sceneID: "ground", app: AppModel(services: AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(), transport: NoHost(), device: device, allowLoopback: true
    )))
    let api = APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: NoHost(), credentials: AccountCredentials(token: "t", onRejected: {}), device: device)
    let session = SessionModel(key: "s", hub: HubStore(api: api), outbox: Outbox(), surface: .gui)
    let conversation = try await edge(of: SessionScreen(session: session, scene: scene, compactHeader: true, inNavigationBar: true), palette)
    #expect(conversation == [ground], "a conversation")
    let new = try await edge(of: NewSessionScreen(draft: NewSessionDraft(scene: scene, context: SceneModel.NewSessionContext()), scene: scene, inNavigationBar: true), palette)
    #expect(new == [ground], "New Session")
    let note = try await edge(of: NoteScreen(scene: scene, key: "note:none", inNavigationBar: true), palette)
    #expect(note == [ground], "a note")
}

/// Lists of cards stand on a phone's ground; what stands in a conversation takes the tones measured
/// for it (`ReadingTones`) on a phone, and the palette's own beside a sidebar.
@MainActor
@Test(arguments: [ThemePalette.dark, ThemePalette.light])
func whatStandsInAConversationTakesItsMeasuredTones(_ palette: ThemePalette) {
    let phone = UIDevice.current.userInterfaceIdiom == .phone, tones = ReadingTones(palette)
    let theme = Theme(palette: palette, followsSystem: false), reading = theme.forReading
    #expect(UIColor(theme.page) == UIColor(phone ? theme.background : theme.surface))
    #expect(UIColor(theme.raised) == .cached(hex: palette.raised) && UIColor(theme.sunken) == .cached(hex: palette.sunken))
    #expect(UIColor(reading.bubble) == .cached(hex: phone ? tones.bubble : palette.raised))
    #expect(UIColor(reading.raised) == .cached(hex: phone ? tones.raised : palette.raised))
    #expect(UIColor(reading.inBubble.text2) == .cached(hex: phone ? tones.words : palette.text2))
    #expect(reading.request.map { UIColor($0) } == (phone ? .cached(hex: tones.request) : nil))
}
#endif
