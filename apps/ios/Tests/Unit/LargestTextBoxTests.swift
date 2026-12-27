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
/// The box says where they start, for the line over it ("Continued from iPhone").
@MainActor
@Test(arguments: [UIContentSizeCategory.large, .extraExtraExtraLarge, .accessibilityExtraExtraExtraLarge])
func aMessageBoxHasRoomForWordsAtEveryTextSize(_ size: UIContentSizeCategory) async throws {
    let device = DeviceDescriptor(name: "phone", client: "c")
    let scene = SceneModel(sceneID: "box", app: AppModel(services: AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(), transport: NoHost(), device: device, allowLoopback: true
    )))
    let hub = HubStore(api: APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: NoHost(), credentials: AccountCredentials(token: "t", onRejected: {}), device: device))
    let session = SessionModel(key: "s", hub: hub, outbox: Outbox(), surface: .gui)
    var said: CGFloat = 0
    let box = ComposerBox(composer: session.composer, role: .session(session), scene: scene, wordsStart: { said = $0 }) { SendStandIn() }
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
    let first = text.convert(start, to: window).minX
    #expect(abs(said - first) <= 1.5, "\(size): the words start at \(first), the box says \(said)")
    let all = try #require(text.textRange(from: text.beginningOfDocument, to: text.endOfDocument))
    for part in text.selectionRects(for: all) where !part.rect.isEmpty {
        #expect(part.rect.minX >= 0 && part.rect.maxX <= text.bounds.width, "\(size): \(part.rect) in \(text.bounds.width)")
    }
    text.becomeFirstResponder()
    text.scrollRangeToVisible(NSRange(location: text.text.utf16.count, length: 0))
    // The scroll to it is animated: looked at once it's at rest.
    var offset = -1.0
    while offset != Double(text.contentOffset.y) {
        offset = Double(text.contentOffset.y)
        try await Task.sleep(for: .milliseconds(200))
    }
    #expect(text.bounds.insetBy(dx: 0, dy: -1).contains(end), "\(size): the caret at \(end), in view \(text.bounds)")
}

/// Under a request, an empty box at the largest text is its line of words alone; tapped, it's whole again.
/// At the usual sizes it's as it ever was.
@MainActor
@Test(arguments: [UIContentSizeCategory.large, .accessibilityExtraExtraExtraLarge])
func aMessageBoxGivesWayToARequestAtTheLargestText(_ size: UIContentSizeCategory) async throws {
    let device = DeviceDescriptor(name: "phone", client: "c")
    let scene = SceneModel(sceneID: "box", app: AppModel(services: AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(), transport: NoHost(), device: device, allowLoopback: true
    )))
    let hub = HubStore(api: APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: NoHost(), credentials: AccountCredentials(token: "t", onRejected: {}), device: device))
    let window = UIWindow(windowScene: try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first))
    window.frame = CGRect(x: 0, y: 0, width: 366, height: 700)
    window.traitOverrides.preferredContentSizeCategory = size
    window.makeKeyAndVisible()
    defer { window.isHidden = true }
    var height: CGFloat = 0
    func settle() async throws {
        for _ in 0..<8 {
            window.layoutIfNeeded()
            try await Task.sleep(for: .milliseconds(50))
        }
    }
    func words(in view: UIView) -> ComposerTextView? { (view as? ComposerTextView) ?? view.subviews.lazy.compactMap(words).first }
    func show(givesWay: Bool) async throws -> SessionModel {
        let session = SessionModel(key: "s", hub: hub, outbox: Outbox(), surface: .gui)
        window.rootViewController = UIHostingController(rootView: ComposerBox(composer: session.composer, role: .session(session), scene: scene, givesWay: givesWay) { SendStandIn() }
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 })
        try await settle()
        return session
    }
    _ = try await show(givesWay: false)
    let whole = height
    let session = try await show(givesWay: true)
    let given = height
    guard size.isAccessibilityCategory else {
        #expect(given == whole, "\(given) of \(whole)")
        return
    }
    let text = try #require(words(in: window)), line = try #require(text.font).lineHeight
    #expect(given < whole * 0.5 && given >= line + 12, "\(given) of \(whole), a line of \(line)")
    let hit = try #require(window.hitTest(text.convert(CGPoint(x: text.bounds.midX, y: text.bounds.midY), to: window), with: nil))
    #expect(hit === text || hit.isDescendant(of: text), "a tap on it is \(hit)")
    text.becomeFirstResponder()
    try await settle()
    #expect(height == whole, "with the keyboard: \(height) of \(whole)")
    text.resignFirstResponder()
    try await settle()
    #expect(height == given, "without it again: \(height) of \(given)")
    session.composer.text = "Not yet"
    try await settle()
    #expect(height == whole, "with a word in it: \(height) of \(whole)")
}

/// As wide as Send: it grows with the text, as Send does.
private struct SendStandIn: View {
    @ScaledMetric(relativeTo: .body) private var control: CGFloat = ComposerSize.control
    var body: some View { Color.clear.frame(width: control - 12, height: control - 12) }
}
#endif
