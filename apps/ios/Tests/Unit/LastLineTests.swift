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

/// The line being typed is seen, however long the message: from thirteen lines on it slipped under the
/// box's lower edge. Scrolled away from by hand, it isn't pulled back.
@MainActor
@Test func theLineBeingTypedStaysInTheBox() async throws {
    let device = DeviceDescriptor(name: "phone", client: "c")
    let scene = SceneModel(sceneID: "box", app: AppModel(services: AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(), transport: NoHost(), device: device, allowLoopback: true
    )))
    let hub = HubStore(api: APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: NoHost(), credentials: AccountCredentials(token: "t", onRejected: {}), device: device))
    let session = SessionModel(key: "s", hub: hub, outbox: Outbox(), surface: .gui)
    let box = ComposerBox(composer: session.composer, role: .session(session), scene: scene) { Color.clear.frame(width: 38, height: 38) }
    let window = UIWindow(windowScene: try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first))
    window.frame = CGRect(x: 0, y: 0, width: 366, height: 700)
    window.rootViewController = UIHostingController(rootView: box)
    window.makeKeyAndVisible()
    defer { window.isHidden = true }
    func words(in view: UIView) -> ComposerTextView? { (view as? ComposerTextView) ?? view.subviews.lazy.compactMap(words).first }
    /// At rest: the scroll to the caret can be animated.
    func settle() async throws {
        var offset = -1.0
        for _ in 0..<20 {
            window.layoutIfNeeded()
            let now = Double(words(in: window)?.contentOffset.y ?? 0)
            if now == offset { break }
            offset = now
            try await Task.sleep(for: .milliseconds(150))
        }
    }
    try await settle()
    let text = try #require(words(in: window))
    text.becomeFirstResponder()
    for line in 1...16 {
        for c in line == 1 ? "Line 1" : "\nLine \(line)" { text.insertText(String(c)) }
        try await settle()
        let caret = text.caretRect(for: text.endOfDocument)
        #expect(caret.maxY <= text.bounds.maxY + 1 && caret.minY >= text.bounds.minY - 1, "line \(line): at \(caret.minY) to \(caret.maxY), in view \(text.bounds.minY) to \(text.bounds.maxY)")
    }
    #expect(text.contentSize.height > text.bounds.height + 40, "nothing to scroll")
    text.contentOffset.y = 0
    try await settle()
    #expect(text.contentOffset.y == 0, "scrolled up to read, it went back to \(text.contentOffset.y)")
}
#endif
