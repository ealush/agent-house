#if !SWIFT_PACKAGE && canImport(UIKit)
import Testing
import UIKit
@testable import AgentHubNative

/// The phone's search field is as high at every text size: its letters fit in it, with air over and under them.
@Test @MainActor func theSearchFieldHoldsItsLettersAtEveryTextSize() {
    let sizes: [UIContentSizeCategory] = [.extraSmall, .large, .extraExtraExtraLarge, .accessibilityMedium, .accessibilityLarge, .accessibilityExtraLarge, .accessibilityExtraExtraLarge, .accessibilityExtraExtraExtraLarge]
    for size in sizes {
        let font = SearchTabController.font(size)
        #expect(font.lineHeight <= SearchTabController.height - 6, "\(size.rawValue): \(font.lineHeight)")
    }
    #expect(SearchTabController.font(.accessibilityExtraExtraExtraLarge).pointSize > SearchTabController.font(.extraExtraExtraLarge).pointSize, "it still grows")
    #expect(SearchTabController.font(.large).pointSize == 17)
}
#endif
