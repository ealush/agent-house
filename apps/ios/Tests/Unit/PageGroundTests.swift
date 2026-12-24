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
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 780))
    window.overrideUserInterfaceStyle = palette.isDark ? .dark : .light
    window.rootViewController = host
    window.isHidden = false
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
    let context = try #require(CGContext(data: &column, width: 1, height: image.height, bitsPerComponent: 8, bytesPerRow: 4, space: try #require(CGColorSpace(name: CGColorSpace.sRGB)), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.draw(image, in: CGRect(x: -2, y: 0, width: image.width, height: image.height))
    return Set((0..<image.height).map { String(format: "#%02x%02x%02x", column[4 * $0], column[4 * $0 + 1], column[4 * $0 + 2]) })
}

/// What you read or write stands on the surface on every device, one ground from edge to edge:
/// nothing of a list's ground, no band under a bar or a box.
@MainActor
@Test(arguments: [ThemePalette.dark, ThemePalette.light])
func whatYouReadOrWriteStandsOnTheSurface(_ palette: ThemePalette) async throws {
    let device = DeviceDescriptor(name: "phone", client: "c")
    let scene = SceneModel(sceneID: "ground", app: AppModel(services: AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(), transport: NoHost(), device: device, allowLoopback: true
    )))
    let api = APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: NoHost(), credentials: AccountCredentials(token: "t", onRejected: {}), device: device)
    let session = SessionModel(key: "s", hub: HubStore(api: api), outbox: Outbox(), surface: .gui)
    #expect(try await edge(of: SessionScreen(session: session, scene: scene, compactHeader: true, inNavigationBar: true), palette) == [palette.surface])
    #expect(try await edge(of: NewSessionScreen(draft: NewSessionDraft(scene: scene, context: SceneModel.NewSessionContext()), scene: scene, inNavigationBar: true), palette) == [palette.surface])
    #expect(try await edge(of: NoteScreen(scene: scene, key: "note:none", inNavigationBar: true), palette) == [palette.surface])
}

/// Lists of cards stand on a phone's ground; and your message, code and the cards of others are told
/// from the surface they're read on.
@MainActor
@Test(arguments: [ThemePalette.dark, ThemePalette.light])
func whatsRaisedStandsOutFromWhatItsReadOn(_ palette: ThemePalette) {
    let theme = Theme(palette: palette, followsSystem: false)
    #expect(UIColor(theme.page) == UIColor(UIDevice.current.userInterfaceIdiom == .phone ? theme.background : theme.surface))
    #expect(UIColor(theme.raised) == .cached(hex: palette.raised) && UIColor(theme.sunken) == .cached(hex: palette.sunken))
    #expect(palette.raised != palette.surface && palette.sunken != palette.surface)
}
#endif
