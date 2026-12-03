import Observation
import UIKit

/// The whole app's text size (⌘+ ⌘− ⌘0 on the Mac, decision I): a factor on every size `AhType`
/// gives. The Mac idiom scales no custom font by itself (a window's content size category
/// changes nothing there), so the app scales its own. Read wherever text is drawn, so a change
/// draws it again: SwiftUI's text through `Font.ah`, UIKit's through `AhType.uiFont`, whose
/// cache and the transcript's prose views are keyed by it.
@Observable
final class AppTextScale: @unchecked Sendable {
    static let shared = AppTextScale()

    /// Steps from the standard size (`DevicePreferences.appTextSizes`): 0 everywhere but a Mac
    /// that changed it.
    var step = 0

    /// The factor each step gives: about a tenth of the size a step, as Codex's zoom.
    var factor: CGFloat { Self.factor(step) }

    static func factor(_ step: Int) -> CGFloat {
        let factors: [Int: CGFloat] = [-2: 0.85, -1: 0.92, 0: 1, 1: 1.1, 2: 1.2, 3: 1.32, 4: 1.45]
        return factors[step] ?? 1
    }
}
