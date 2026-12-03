#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
@testable import AgentHubNative

// The whole app's text size (`AppTextScale`, decision I): each step a size bigger or smaller.

@Test func eachStepIsABiggerSizeThanTheOneBefore() {
    let factors = DevicePreferences.appTextSizes.map(AppTextScale.factor)
    #expect(factors == factors.sorted() && Set(factors).count == factors.count)
    #expect(AppTextScale.factor(0) == 1)
}

@Test @MainActor func theMacsTypeFollowsTheStepAndNothingElseDoes() {
    let scale = AppTextScale.shared
    defer { scale.step = 0 }
    scale.step = 0
    let body = AhType.size(.body), font = AhType.uiFont(.body).pointSize
    scale.step = 2
    #if targetEnvironment(macCatalyst)
    #expect(AhType.size(.body) == (13 * AppTextScale.factor(2)).rounded())
    #expect(AhType.uiFont(.body).pointSize > font, "UIKit's text gets a font of its own at the new size")
    #else
    #expect(AhType.size(.body) == body && AhType.uiFont(.body).pointSize == font, "iPhone and iPad follow the system's text size")
    #endif
}
#endif
