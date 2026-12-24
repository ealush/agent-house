#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

/// The line that names a day is as wide as its column at every text size: at the largest it was wider
/// than a phone, and took the message under it, in the same row, past both edges.
@MainActor
@Test(arguments: [DynamicTypeSize.large, .accessibility5])
func aDaysLineIsNoWiderThanItsColumn(_ size: DynamicTypeSize) {
    // A Thursday in December: among the longest names there are.
    let day = DayDivider(at: 1_798_070_400_000)
    let host = UIHostingController(rootView: day.environment(\.dynamicTypeSize, size))
    #expect(host.sizeThatFits(in: CGSize(width: 366, height: CGFloat.greatestFiniteMagnitude)).width <= 366)
}
#endif
