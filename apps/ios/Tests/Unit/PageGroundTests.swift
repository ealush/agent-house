#if !SWIFT_PACKAGE && canImport(UIKit)
import Testing
import UIKit
import SwiftUI
@testable import AgentHubNative

/// Your message and a code block can be told from the page they stand on, on this device, in both looks.
@MainActor
@Test(arguments: [ThemePalette.dark, ThemePalette.light])
func whatsRaisedStandsOutFromItsPage(_ palette: ThemePalette) {
    let theme = Theme(palette: palette, followsSystem: false).onPage
    let phone = UIDevice.current.userInterfaceIdiom == .phone
    #expect(UIColor(theme.page) == UIColor(phone ? theme.background : theme.surface))
    #expect(UIColor(theme.raised) != UIColor(theme.page) && UIColor(theme.sunken) != UIColor(theme.page))
    if phone { #expect(UIColor(theme.raised) == UIColor(theme.surface) && UIColor(theme.sunken) == UIColor(theme.surface)) }
}
#endif
