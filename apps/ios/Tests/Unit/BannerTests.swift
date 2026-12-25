#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

/// A notice over the Inbox is one line at the accessibility text sizes, however long what it says is: requests stand
/// right under it. At the usual sizes it says all of it, as ever.
@MainActor
@Test func aNoticeOverAListIsOneLineAtTheLargestText() {
    let text = "Your host is behind this app. It doesn’t have reviewMergePlan 1 yet, so those parts stay off until it’s updated."
    func height(_ size: DynamicTypeSize, short: String?, action: String) -> CGFloat {
        UIHostingController(rootView: Banner(text: text, tone: .warning, action: (action, {}), symbol: "arrow.up.circle", short: short).environment(\.dynamicTypeSize, size))
            .sizeThatFits(in: CGSize(width: 370, height: 10_000)).height
    }
    for size in [DynamicTypeSize.accessibility1, .accessibility3, .accessibility5] {
        for (short, action) in [("Host is behind", "Fix"), ("Not updated", "Try Again"), ("Offline", "Retry")] {
            #expect(height(size, short: short, action: action) <= 64, "\(short) at \(size): \(height(size, short: short, action: action))")
        }
    }
    #expect(height(.accessibility5, short: nil, action: "Fix") > 400, "the whole of it, without a short form")
    #expect(height(.large, short: "Host is behind", action: "Fix") == height(.large, short: nil, action: "Fix"))
}
#endif
