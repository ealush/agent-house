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

/// A session's box on a phone's width: where its words go is seen and can be tapped at every text size.
/// At the usual ones they're between + and Send, at the largest, where nothing fits there, over them.
@MainActor
@Test(arguments: [UIContentSizeCategory.large, .extraExtraExtraLarge, .accessibilityExtraExtraExtraLarge])
func aMessageBoxHasRoomForWordsAtEveryTextSize(_ size: UIContentSizeCategory) async throws {
    // The words' font goes by the current traits (`AhType.uiFont`), here the app's: the window's own size
    // is for SwiftUI's controls alone.
    let was = UITraitCollection.current
    UITraitCollection.current = was.modifyingTraits { $0.preferredContentSizeCategory = size }
    defer { UITraitCollection.current = was }
    let device = DeviceDescriptor(name: "phone", client: "c")
    let scene = SceneModel(sceneID: "box", app: AppModel(services: AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(), transport: NoHost(), device: device, allowLoopback: true
    )))
    let hub = HubStore(api: APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: NoHost(), credentials: AccountCredentials(token: "t", onRejected: {}), device: device))
    let session = SessionModel(key: "s", hub: hub, outbox: Outbox(), surface: .gui)
    let box = ComposerBox(composer: session.composer, role: .session(session), scene: scene) { SendStandIn() }
    let window = UIWindow(windowScene: try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first))
    window.frame = CGRect(x: 0, y: 0, width: 366, height: 700)
    window.rootViewController = UIHostingController(rootView: box)
    window.traitOverrides.preferredContentSizeCategory = size
    window.makeKeyAndVisible()
    defer { window.isHidden = true }
    for _ in 0..<6 {
        window.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(50))
    }
    func words(in view: UIView) -> ComposerTextView? { (view as? ComposerTextView) ?? view.subviews.lazy.compactMap(words).first }
    let text = try #require(words(in: window))
    let inset = text.textContainerInset, room = text.bounds.width - inset.left - inset.right
    let line = try #require(text.font).pointSize
    #expect(size.isAccessibilityCategory == (line > 30), "the words are at the text size: \(line)")
    #expect(room > line * 4, "\(size): \(room) pt for words")
    #expect(size.isAccessibilityCategory == (inset.left < 20), "\(size): the words start at \(inset.left)")
    let middle = text.convert(CGPoint(x: inset.left + room / 2, y: text.bounds.midY), to: window)
    let hit = try #require(window.hitTest(middle, with: nil))
    #expect(hit === text || hit.isDescendant(of: text), "\(size): a tap on the words' line is \(hit)")

    // What's typed wraps inside the box, and its end is where the caret can be seen.
    session.composer.text = "Read the sign-in limits, then look at how they are stored and move them into a table."
    for _ in 0..<6 {
        window.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(50))
    }
    let start = text.caretRect(for: text.beginningOfDocument), end = text.caretRect(for: text.endOfDocument)
    #expect(end.minY > start.maxY, "\(size): one line, \(end)")
    let all = try #require(text.textRange(from: text.beginningOfDocument, to: text.endOfDocument))
    for part in text.selectionRects(for: all) where !part.rect.isEmpty {
        #expect(part.rect.minX >= 0 && part.rect.maxX <= text.bounds.width, "\(size): \(part.rect) in \(text.bounds.width)")
    }
    text.becomeFirstResponder()
    text.scrollRangeToVisible(NSRange(location: text.text.utf16.count, length: 0))
    try await Task.sleep(for: .milliseconds(100))
    #expect(text.bounds.insetBy(dx: 0, dy: -1).contains(end), "\(size): the caret at \(end), in view \(text.bounds)")
}

/// As wide as Send: it grows with the text, as Send does.
private struct SendStandIn: View {
    @ScaledMetric(relativeTo: .body) private var control: CGFloat = ComposerSize.control
    var body: some View { Color.clear.frame(width: control - 12, height: control - 12) }
}
#endif
