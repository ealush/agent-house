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
