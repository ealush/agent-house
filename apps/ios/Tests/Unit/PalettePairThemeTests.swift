#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

// Graphite follows the device: the same theme value draws its light side in light and its dark one in dark.

private func hex(_ color: Color, _ style: UIUserInterfaceStyle) -> String {
    var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
    UIColor(color).resolvedColor(with: UITraitCollection(userInterfaceStyle: style)).getRed(&r, green: &g, blue: &b, alpha: &a)
    return String(format: "#%02x%02x%02x", Int((r * 255).rounded()), Int((g * 255).rounded()), Int((b * 255).rounded()))
}

@Test func graphiteFollowsTheDevice() {
    let theme = Theme.resolve(.palette("graphite"), omarchy: nil)
    #expect(theme.followsSystem && theme.interfaceStyle == .unspecified)
    #expect(hex(theme.background, .light) == "#f7f7f7" && hex(theme.background, .dark) == "#0f0f0f")
    #expect(hex(theme.chart, .light) == "#6e6e6e" && hex(theme.chart, .dark) == "#9a9a9a")
    #expect(theme.terminal(dark: false).background == "#f7f7f7" && theme.terminal(dark: true).background == "#0f0f0f")
}

@Test func ahsOwnKeepsItsDarkTerminalAndBlueCharts() {
    #expect(Theme.system.terminal(dark: false) == TerminalPalette.dark)
    #expect(hex(Theme.system.chart, .light) == "#2e5ed1")
    let one = Theme.resolve(.palette("nord"), omarchy: nil)
    #expect(!one.followsSystem && one.interfaceStyle == .dark)
}
#endif
