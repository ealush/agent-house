#if !SWIFT_PACKAGE && canImport(UIKit)
import Testing
import UIKit
@testable import AgentHubNative

// A pull request's page comes in from the right as every page does: whole, and standing still but
// for that. The tabs make way for it in the same moment, and mustn't take its layout with them.

private struct NoHost: HTTPTransport {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) { throw URLError(.notConnectedToInternet) }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.notConnectedToInternet) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

/// Where a page stands on the screen, frame by frame, as it's drawn and not as it's meant to end.
@MainActor
private final class Frames: NSObject {
    struct Frame { let at: Double, rect: CGRect, inset: CGFloat }
    private(set) var seen: [Frame] = []
    private let page: () -> UIView?
    private var link: CADisplayLink?
    private var from = CACurrentMediaTime()

    init(_ page: @escaping () -> UIView?) {
        self.page = page
        super.init()
        link = CADisplayLink(target: self, selector: #selector(tick))
        link?.add(to: .main, forMode: .common)
    }

    @objc private func tick() {
        guard let view = page(), let window = view.window, let drawn = view.layer.presentation(), let screen = window.layer.presentation() else { return }
        if seen.isEmpty { from = CACurrentMediaTime() }
        seen.append(Frame(at: CACurrentMediaTime() - from, rect: drawn.convert(drawn.bounds, to: screen), inset: view.safeAreaInsets.bottom))
    }

    func stop() { link?.invalidate() }
    var said: String { seen.map { "\(Int($0.at * 1000)) ms: x \(Int($0.rect.minX)) y \(Int($0.rect.minY)) \(Int($0.rect.width))×\(Int($0.rect.height)) foot \(Int($0.inset))" }.joined(separator: "\n") }
}

@MainActor
private struct Shell {
    let scene: SceneModel, root: SceneRootController, window: UIWindow

    init() throws {
        let origin = "https://box.example.ts.net"
        let database = try AppDatabase(directory: testFolder.appendingPathComponent(UUID().uuidString))
        let vault = CredentialVault(store: MemorySecretStore())
        try AccountRepository(database: database).save(Account(origin: origin, hostname: "box", deviceId: "d", label: "phone", enrolledAt: 0, lastUsedAt: 0))
        try vault.save(NativeCredential(token: "t", sessionId: "s", deviceId: "d", expiresAt: 4_000_000_000_000, idleHours: 720), origin: origin)
        scene = SceneModel(sceneID: "push", app: AppModel(services: AppServices(
            database: database, vault: vault, keys: MemoryDeviceKeyStore(), transport: NoHost(), device: DeviceDescriptor(name: "phone", client: "c"), allowLoopback: true
        )))
        scene.useAccount(origin)
        root = SceneRootController(scene: scene)
        window = UIWindow(windowScene: try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first))
        window.rootViewController = root
        window.makeKeyAndVisible()
    }

    static func all(_ from: UIViewController) -> [UIViewController] { [from] + from.children.flatMap(all) }
    var tabs: UITabBarController? { Self.all(root).lazy.compactMap { $0 as? UITabBarController }.first }
    /// Review's own stack, which SwiftUI keeps inside the tab's.
    var pages: UINavigationController? {
        Self.all(root).compactMap { $0 as? UINavigationController }.filter { !Self.all($0).dropFirst().contains { $0 is UINavigationController } }.max { $0.viewControllers.count < $1.viewControllers.count }
    }

    func wait(_ what: Comment, _ done: () -> Bool) async throws {
        for _ in 0..<200 where !done() { try await Task.sleep(for: .milliseconds(50)) }
        try #require(done(), what)
    }
    /// Time alone says little when the machine stood still for all of it: then nothing has been drawn yet, and iOS 26
    /// puts a page pushed over one that wasn't drawn in place without moving it. So a few turns of the run loop too.
    func still() async throws {
        try await Task.sleep(for: .milliseconds(900))
        for _ in 0..<3 { try await Task.sleep(for: .milliseconds(50)) }
    }
}

private let stack = ReviewRoute(stack: "s1"), pull = ReviewRoute(stack: "s1", pr: 7)

/// From the stack's page, by a link straight to it, and the stack's own page, whose push takes no bar away.
@MainActor
@Test(.serialized, arguments: [([stack], [stack, pull]), ([], [stack, pull]), ([], [stack])])
func aReviewPageComesInLevelAndWhole(from: [ReviewRoute], to: [ReviewRoute]) async throws {
    guard UIDevice.current.userInterfaceIdiom == .phone else { return }
    let shell = try Shell(), scene = shell.scene
    defer { shell.window.isHidden = true }
    scene.show(.review(ReviewRoute()))
    try await shell.wait("Review is up") { shell.pages != nil && shell.tabs?.isTabBarHidden == false }
    try await shell.still()
    if !from.isEmpty {
        scene.reviewPath = from
        try await shell.wait("the page before") { shell.pages?.viewControllers.count == from.count + 1 }
        try await shell.still()
    }
    let frames = Frames { shell.pages.flatMap { $0.viewControllers.count == to.count + 1 ? $0.viewControllers.last?.view : nil } }
    scene.reviewPath = to
    try await shell.wait("the page is there") { frames.seen.last.map { $0.rect.minX == 0 } ?? false }
    try await shell.still()
    frames.stop()
    let end = try #require(frames.seen.last)
    #expect(end.rect == shell.window.bounds, "\(frames.said)")
    #expect(frames.seen.contains { $0.rect.minX > 40 }, "it was seen on its way: \(frames.said)")
    #expect(frames.seen.allSatisfy { abs($0.rect.minY) < 1 && abs($0.rect.height - end.rect.height) < 1 }, "level and at its full height: \(frames.said)")
    #expect(frames.seen.allSatisfy { $0.inset == end.inset }, "laid out for the room it ends with: \(frames.said)")
    // The tabs make way for a pull request's foot, and are back on the page above it.
    #expect(shell.tabs?.isTabBarHidden == (to.last?.pr != nil))
    scene.reviewPath = [stack]
    try await shell.wait("the tabs are back") { shell.tabs?.isTabBarHidden == false }
}
#endif
