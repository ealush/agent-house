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
    #expect(text.contentOffset.y + text.bounds.height >= text.caretRect(for: text.endOfDocument).maxY, "the end is out of reach")
    text.contentOffset.y = 0
    try await settle()
    #expect(text.contentOffset.y == 0, "scrolled up to read, it went back to \(text.contentOffset.y)")

    // Short again, there's nothing under it.
    session.composer.text = "Line 1\nLine 2"
    try await settle()
    #expect(text.contentInset.bottom == 0 && text.contentOffset.y == 0, "\(text.contentInset.bottom) under two lines, scrolled to \(text.contentOffset.y)")
    // Put in whole, a long one ends at its end: no gap under it, nothing cut.
    session.composer.text = (1...60).map { "Line \($0)" }.joined(separator: "\n")
    try await settle()
    /// It scrolls to its last line, with no more under it than the box's own edge.
    func endsAtItsEnd(_ when: String) {
        let last = text.caretRect(for: text.endOfDocument).maxY, reach = text.contentSize.height + text.contentInset.bottom
        #expect(reach >= last && reach <= last + 14, "\(when): the text ends at \(last), it scrolls to \(reach)")
    }
    endsAtItsEnd("sixty lines")
    // Up to the top and down again: UIKit lays lines out as they're seen, and corrects its own height.
    text.setContentOffset(.zero, animated: false)
    try await settle()
    endsAtItsEnd("at the top")
    while text.contentOffset.y + text.bounds.height < text.contentSize.height + text.contentInset.bottom - 1 {
        text.contentOffset.y = min(text.contentOffset.y + 120, text.contentSize.height + text.contentInset.bottom - text.bounds.height)
        window.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(20))
    }
    try await settle()
    endsAtItsEnd("back at the end")
    text.selectedRange = NSRange(location: text.text.utf16.count, length: 0)
    for _ in 0..<8 { text.deleteBackward() }
    try await settle()
    endsAtItsEnd("a line deleted")
}
#endif
