import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// The whole app's text size (`DevicePreferences.appTextSize`, decision I): ⌘+ ⌘− ⌘0 on the Mac.

@Test func theAppsTextStartsAtItsStandardSizeAndStaysInItsSteps() throws {
    #expect(DevicePreferences().appTextSize == 0)
    #expect(try JSONDecoder().decode(DevicePreferences.self, from: Data("{}".utf8)).appTextSize == 0, "saved before it existed")
    #expect(try JSONDecoder().decode(DevicePreferences.self, from: Data(#"{"appTextSize":9}"#.utf8)).appTextSize == DevicePreferences.appTextSizes.upperBound)
    #expect(try JSONDecoder().decode(DevicePreferences.self, from: Data(#"{"appTextSize":-9}"#.utf8)).appTextSize == DevicePreferences.appTextSizes.lowerBound)
}

@MainActor
@Test func biggerAndSmallerStepWithinTheRangeAndResetGoesHome() throws {
    let services = AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(),
        transport: URLSessionTransport(), device: DeviceDescriptor(name: "Mac", client: DeviceDescriptor.newClientID()), allowLoopback: true
    )
    let scene = SceneModel(sceneID: "text", app: AppModel(services: services))
    #expect(!scene.isAvailable("text-reset"))
    scene.app.preferences.appTextSize = DevicePreferences.appTextSizes.upperBound
    #expect(!scene.isAvailable("text-bigger") && scene.isAvailable("text-smaller") && scene.isAvailable("text-reset"))
}
