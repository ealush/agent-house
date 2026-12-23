import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

@Test func aBriefingOpensOnWhatTheLayerDoes() {
    let b = ReviewBriefing("### What it does\n- Drops the cache.\n\n### How it fits\n- On #101.\n### Look closely at\n- a.ts:1")
    #expect(b.lead == "- Drops the cache.")
    #expect(b.rest == "### How it fits\n- On #101.\n### Look closely at\n- a.ts:1")
    #expect(b.restWords == "How it fits, look closely at")
}

@Test func aBriefingWithNoPartsIsAllShown() {
    let b = ReviewBriefing("One line.\n\nAnother.")
    #expect(b.lead == "One line.\n\nAnother." && b.rest.isEmpty && b.restWords.isEmpty)
    #expect(ReviewBriefing("### What it does\n- One.") .rest.isEmpty)
}

@Test func aBriefingsOpeningWordsComeBeforeItsParts() {
    let b = ReviewBriefing("In short.\n**Tests:**\nNone.")
    #expect(b.lead == "In short." && b.parts == ["Tests"])
}

@Test func aHashInCodeIsNoHeading() {
    let b = ReviewBriefing("### What it does\n```sh\n# comment\n```\n#101 stays.")
    #expect(b.rest.isEmpty)
}
