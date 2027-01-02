import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// A palette with a dark side follows the device: one entry to pick, and grey charts where the accent is a grey.

@Test func graphiteIsOneEntryWithADarkSide() throws {
    #expect(BuiltinPalette.listed.filter { $0.name == "Graphite" }.map(\.id) == ["graphite"])
    #expect(BuiltinPalette.listed.count == BuiltinPalette.all.count - 1)
    let graphite = try #require(BuiltinPalette.named("graphite")), dark = try #require(graphite.darkSide)
    #expect(!graphite.palette.isDark && dark.isDark)
    #expect(BuiltinPalette.listed.filter { $0.id != "graphite" }.allSatisfy { $0.darkSide == nil })
}

@Test func theSystemsWhiteReadsOnWhatItStandsOn() throws {
    let graphite = try #require(BuiltinPalette.named("graphite")), dark = try #require(graphite.darkSide)
    #expect(ThemePalette.contrastWithWhite(dark.systemFill) >= 4.5 && graphite.palette.systemFill == graphite.palette.accent)
    let others = [ThemePalette.dark, .light] + BuiltinPalette.listed.map(\.palette)
    #expect(others.allSatisfy { $0.systemFill == $0.accent })
}

@Test func onlyAGreyAccentHasGreyCharts() throws {
    let graphite = try #require(BuiltinPalette.named("graphite"))
    #expect(graphite.palette.greyChart == "#6e6e6e" && graphite.darkSide?.greyChart == "#9a9a9a")
    for palette in [graphite.palette, try #require(graphite.darkSide)] {
        #expect(AnswerTones.ratio(try #require(palette.greyChart), palette.surface) >= 3)
    }
    let others = [ThemePalette.dark, .light] + BuiltinPalette.listed.filter { $0.id != "graphite" }.map(\.palette)
    #expect(others.allSatisfy { $0.greyChart == nil })
}
