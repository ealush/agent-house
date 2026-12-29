#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

/// A host with two messages in the session's queue, and nothing else.
private struct QueueHost: HTTPTransport {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let queue = (request.url?.path ?? "").hasSuffix("/queue")
        let rows = (0..<2).map { #"{"id":"q\#($0)","text":"Look at the login page \#($0)","enter":true,"at":\#(100 + $0),"unsent":true}"# }
        return (Data((queue ? "[\(rows.joined(separator: ","))]" : #"{"error":"not found"}"#).utf8),
                HTTPURLResponse(url: request.url!, statusCode: queue ? 200 : 404, httpVersion: nil, headerFields: nil)!)
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.notConnectedToInternet) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

/// Where the box's words are drawn, frame by frame.
@MainActor private final class Watch: NSObject {
    private(set) var tops: [CGFloat] = []
    private let look: () -> CGFloat?
    private var link: CADisplayLink?
    init(_ look: @escaping () -> CGFloat?) {
        self.look = look
        super.init()
        link = CADisplayLink(target: self, selector: #selector(frame))
        link?.add(to: .main, forMode: .common)
    }
    @objc private func frame() { if let top = look() { tops.append(top) } }
    func stop() { link?.invalidate() }
}

/// The queue over the box folds and opens, and the box under it stands still in every frame: once, and turned round before
/// the first was done. (A dock that takes its new height while SwiftUI still moves what's in it lifts the box and drops it.)
@MainActor
@Test(.enabled(if: !MacCheck.on)) func theBoxStandsStillAsTheQueueFolds() async throws {
    let device = DeviceDescriptor(name: "pad", client: "c")
    let scene = SceneModel(sceneID: "fold", app: AppModel(services: AppServices(
        database: try AppDatabase(directory: testFolder.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(), transport: QueueHost(), device: device, allowLoopback: true
    )))
    let hub = HubStore(api: APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: QueueHost(), credentials: AccountCredentials(token: "t", onRejected: {}), device: device))
    let state = try JSONDecoder().decode(HubStateDTO.self, from: Data(#"{"api":28,"hostname":"studio","windows":[{"id":"@1","uid":"s","name":"s","title":"Search page","statusSource":"hook","project":"orbit","projectPath":"~/orbit","status":"busy","activity":1,"agent":"claude","feed":"claude","branch":"main"}],"history":[],"presets":[{"id":"claude","name":"Claude","command":"claude","available":true}],"features":{"unsent":1}}"#.utf8))
    hub.useCache(HubStore.StateCache(load: { state }, store: { _ in }))
    let session = SessionModel(key: try #require(hub.row("s")).key, hub: hub, outbox: Outbox(), surface: .gui)
    let controller = ConversationController(session: session, scene: scene) { _ in }
    let window = UIWindow(windowScene: try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first))
    window.rootViewController = controller
    window.makeKeyAndVisible()
    defer { window.isHidden = true }

    func words(in view: UIView) -> ComposerTextView? { (view as? ComposerTextView) ?? view.subviews.lazy.compactMap(words).first }
    try await Task.sleep(for: .milliseconds(600))
    await session.queue.load()
    try await Task.sleep(for: .milliseconds(900))
    let text = try #require(words(in: controller.view))
    let bar = try #require(controller.view.subviews.first { text.isDescendant(of: $0) })
    let open = bar.frame.height
    let still = text.convert(text.bounds, to: controller.view).minY

    func fold(_ folded: Bool) { withAnimation(QueueTrayView.motion) { scene.app.preferences.queueFolded = folded } }
    for (name, second) in [("once", nil), ("and open again after 0.2 s", 200), ("and open again after 0.3 s", 300)] as [(String, Int?)] {
        let watch = Watch {
            guard let shown = text.layer.presentation(), let page = controller.view.layer.presentation() else { return nil }
            return shown.convert(shown.bounds, to: page).minY
        }
        fold(true)
        if let second {
            try await Task.sleep(for: .milliseconds(second))
            fold(false)
        }
        try await Task.sleep(for: .milliseconds(900))
        watch.stop()
        let off = watch.tops.map { abs($0 - still) }.max() ?? .infinity
        #expect(watch.tops.count > 15 && off <= 1.5, "folded \(name): the box moved by \(off) pt in \(watch.tops.count) frames")
        #expect(second == nil ? bar.frame.height < open - 40 : abs(bar.frame.height - open) <= 1, "folded \(name): the bar is \(bar.frame.height) pt, \(open) open")
        if second == nil {
            fold(false)
            try await Task.sleep(for: .milliseconds(900))
        }
    }
}
#endif
