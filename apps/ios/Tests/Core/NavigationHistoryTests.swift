import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// Back and Forward (`NavigationHistory`, decision A): where a window has been.

@Test func backAndForwardRetraceTheWindowsSteps() {
    var history = NavigationHistory()
    let inbox = Place(.inbox), a = Place(.session("a")), b = Place(.session("b"))
    history.visit(from: inbox, to: a)
    history.visit(from: a, to: b)
    #expect(history.goBack(from: b) == a)
    #expect(history.goBack(from: a) == inbox)
    #expect(history.goBack(from: inbox) == nil)
    #expect(history.goForward(from: inbox) == a)
    #expect(history.goForward(from: a) == b)
    #expect(!history.canGoForward)
}

@Test func goingSomewhereNewForgetsForward() {
    var history = NavigationHistory()
    let a = Place(.session("a")), b = Place(.session("b")), c = Place(.session("c"))
    history.visit(from: a, to: b)
    _ = history.goBack(from: b)
    history.visit(from: a, to: c)
    #expect(!history.canGoForward)
    #expect(history.goBack(from: c) == a)
}

@Test func stayingPutIsNoStepAndItRemembersFifty() {
    var history = NavigationHistory()
    history.visit(from: Place(.inbox), to: Place(.inbox))
    #expect(!history.canGoBack)
    for i in 0..<80 { history.visit(from: Place(.session("s\(i)")), to: Place(.session("s\(i + 1)"))) }
    #expect(history.back.count == NavigationHistory.depth)
}

@MainActor
@Test func aWindowGoesBackToTheSessionItCameFrom() throws {
    let services = AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(),
        transport: URLSessionTransport(), device: DeviceDescriptor(name: "Mac", client: DeviceDescriptor.newClientID()), allowLoopback: true
    )
    let scene = SceneModel(sceneID: "history", app: AppModel(services: services))
    scene.restore(copyingNewest: false)
    scene.open("a")
    scene.open("b")
    scene.goBack()
    #expect(scene.workspace.focusedKey == "a")
    scene.goForward()
    #expect(scene.workspace.focusedKey == "b")
}

@MainActor
@Test func aLinksPanelWaitsForTheSheetThatsLeaving() throws {
    let origin = "https://box.example.ts.net"
    let services = AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(),
        transport: URLSessionTransport(), device: DeviceDescriptor(name: "iPhone", client: DeviceDescriptor.newClientID()), allowLoopback: true
    )
    try services.accounts.save(Account(origin: origin, hostname: "box", deviceId: "d", label: "iPhone", enrolledAt: 1, lastUsedAt: 1))
    try services.vault.save(NativeCredential(token: "t", sessionId: "s", deviceId: "d", expiresAt: 4e12, idleHours: 24), origin: origin)
    let scene = SceneModel(sceneID: "panels", app: AppModel(services: services))
    scene.restore(copyingNewest: false)
    scene.narrow = true
    func panel(_ key: String) -> SceneSnapshot.Panel? { scene.session(key)?.panel }

    scene.go(Place(.session("a"), panel: .terminal))
    #expect(panel("a") == .terminal, "nothing in its way")
    scene.panelSheet(of: "a", up: true)
    scene.go(Place(.session("b"), panel: .terminal))
    #expect(scene.workspace.focusedKey == "b" && panel("b") == nil, "a's is still on screen")
    scene.panelSheet(of: "a", up: false)
    #expect(panel("b") == .terminal)
    // The same session's next panel takes the sheet it has.
    scene.panelSheet(of: "b", up: true)
    scene.go(Place(.session("b"), panel: .diff))
    #expect(panel("b") == .diff)
    scene.panelSheet(of: "b", up: false)

    // Over a sheet of the window's own (Settings, the switcher).
    scene.modalWillPresent()
    scene.go(Place(.session("c"), panel: .diff))
    #expect(panel("c") == nil)
    scene.modalDidDismiss()
    #expect(panel("c") == .diff)
    // Gone on somewhere else before it could show: not opened behind your back.
    scene.modalWillPresent()
    scene.go(Place(.session("d"), panel: .diff))
    scene.open("a")
    scene.modalDidDismiss()
    #expect(panel("d") == nil)
    // A wide window has panels beside the session, under no sheet.
    scene.narrow = false
    scene.modalWillPresent()
    scene.go(Place(.session("e"), panel: .diff))
    #expect(panel("e") == .diff)
}
