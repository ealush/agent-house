#if !SWIFT_PACKAGE && canImport(UIKit)
import Testing
import UIKit
@testable import AgentHubNative

private struct NoHost: HTTPTransport {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) { throw URLError(.notConnectedToInternet) }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.notConnectedToInternet) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

/// A window signed in to a host that never answers.
@MainActor
private struct Shown {
    let scene: SceneModel, root: SceneRootController, window: UIWindow

    init() throws {
        let origin = "https://box.example.ts.net"
        let database = try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString))
        let vault = CredentialVault(store: MemorySecretStore())
        try AccountRepository(database: database).save(Account(origin: origin, hostname: "box", deviceId: "d", label: "phone", enrolledAt: 0, lastUsedAt: 0))
        try vault.save(NativeCredential(token: "t", sessionId: "s", deviceId: "d", expiresAt: 4_000_000_000_000, idleHours: 720), origin: origin)
        scene = SceneModel(sceneID: "sheets", app: AppModel(services: AppServices(
            database: database, vault: vault, keys: MemoryDeviceKeyStore(), transport: NoHost(), device: DeviceDescriptor(name: "phone", client: "c"), allowLoopback: true
        )))
        scene.useAccount(origin)
        root = SceneRootController(scene: scene)
        window = UIWindow(windowScene: try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first))
        window.rootViewController = root
        window.makeKeyAndVisible()
    }

    func wait(_ done: () -> Bool) async throws {
        for _ in 0..<300 where !done() { try await Task.sleep(for: .milliseconds(50)) }
    }

    /// Till nothing moves any more: the same is up for ten looks on end, and none of it on its way in or out. By then
    /// a slow machine has got there too; one that never comes to rest is looked at as it is, after 300.
    func settle() async throws {
        var last: [ObjectIdentifier] = [], still = 0
        for _ in 0..<300 where still < 10 {
            try await Task.sleep(for: .milliseconds(50))
            let up = Array(sequence(first: root as UIViewController) { $0.presentedViewController }.dropFirst())
            let now = up.map { ObjectIdentifier($0) }
            still = now == last && !up.contains { $0.isBeingPresented || $0.isBeingDismissed } ? still + 1 : 0
            last = now
        }
    }
}

/// Opened, closed while it's still arriving and asked for again, a sheet or the palette is there, once: the second
/// stood on the first, and neither closed any more.
@MainActor
@Test(arguments: [[120, 200], [120, 200, 120, 200], [60, 60], [300, 60], [900, 120]])
func whatsAskedForLastIsWhatsUp(gaps: [Int]) async throws {
    let shown = try Shown(), scene = shown.scene, root = shown.root
    defer { shown.window.isHidden = true }
    for palette in [true, false] {
        let what = "\(palette ? "the palette" : "a sheet"), \(gaps)"
        func ask(_ open: Bool) {
            if palette { scene.palette = open ? SceneModel.PaletteState() : nil } else { scene.sheet = open ? .jobs : nil }
        }
        ask(true)
        for (turn, gap) in gaps.enumerated() {
            try await Task.sleep(for: .milliseconds(gap))
            ask(turn % 2 == 1)
        }
        try await shown.settle()
        #expect(palette ? scene.palette != nil : scene.sheet == .jobs, "\(what): still wanted")
        #expect(root.presentedViewController?.isBeingDismissed == false, "\(what): on screen")
        #expect(root.presentedViewController?.presentedViewController == nil, "\(what): one only")
        ask(false)
        try await shown.wait { root.presentedViewController == nil }
        #expect(root.presentedViewController == nil, "\(what): closed again")
    }
}

/// Asked for while the one before closes itself (its Close button), a sheet is there.
@MainActor
@Test(arguments: [0, 30, 150, 300, 450])
func aSheetIsUpAfterOneThatClosedItself(after: Int) async throws {
    let shown = try Shown(), scene = shown.scene, root = shown.root
    defer { shown.window.isHidden = true }
    scene.sheet = .jobs
    try await shown.wait { root.presentedViewController?.isBeingPresented == false }
    let first = try #require(root.presentedViewController)
    try await Task.sleep(for: .milliseconds(600))
    first.dismiss(animated: true)
    try await Task.sleep(for: .milliseconds(after))
    scene.sheet = .usage
    try await shown.settle()
    #expect(scene.sheet == .usage, "after \(after) ms: still wanted")
    #expect(root.presentedViewController != nil && root.presentedViewController !== first, "after \(after) ms: on screen")
    #expect(root.presentedViewController?.presentedViewController == nil, "after \(after) ms: one only")
}

/// Asked for between UIKit letting the closing sheet go and its saying so, a sheet is there once: put up at once, it
/// came up again with that word, one on the other.
@MainActor
@Test(arguments: ["a sheet", "the palette"])
func aSheetAskedForAsTheLastOneGoesIsUpOnce(after modal: String) async throws {
    let shown = try Shown(), scene = shown.scene, root = shown.root
    defer { shown.window.isHidden = true }
    if modal == "the palette" { scene.palette = SceneModel.PaletteState() } else { scene.sheet = .jobs }
    try await shown.wait { root.presentedViewController?.isBeingPresented == false }
    let first = try #require(root.presentedViewController)
    try await shown.settle()
    // As the first one says that it's gone, before the root has heard more: the window acts on the next here and now.
    var asked = false
    let host = try #require(first as? any ModalReporting), told = host.dismissed
    host.dismissed = {
        told?()
        guard !asked, first.presentingViewController == nil else { return }
        asked = true
        scene.sheet = .usage
        root.setNeedsUpdateProperties()
        root.updatePropertiesIfNeeded()
    }
    if modal == "the palette" { scene.palette = nil } else { scene.sheet = nil }
    try await shown.wait { asked }
    try #require(asked, "the moment was there")
    try await shown.settle()
    #expect(scene.sheet == .usage, "still wanted")
    #expect(root.presentedViewController?.isBeingDismissed == false, "on screen")
    #expect(root.presentedViewController?.presentedViewController == nil, "one only")
    scene.sheet = nil
    try await shown.wait { root.presentedViewController == nil }
    #expect(root.presentedViewController == nil, "closed again")
}
#endif
