import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

@Test func eachChipIsMarkedForWhereItGoes() {
    #expect(LinkMark.of(PullLinks.link("https://github.com/me/proj/pull/2")) == .pull)
    #expect(LinkMark.of(ReviewLinks.link(ReviewRoute(stack: "s1", pr: 2))) == .review)
    #expect(LinkMark.of(SessionMentions.link("u1", agent: "claude")) == .session(agent: "claude"))
    #expect(LinkMark.of(SessionMentions.link("u1")) == .session(agent: nil), "a shell, or one not known here")
    #expect(LinkMark.of(Mentions.link("/p/plan.md")) == .file)
    #expect(LinkMark.of(Mentions.link("/p/shot.PNG")) == .picture)
    #expect(LinkMark.of(Mentions.link(Attachment.mark(1))) == .picture)
}

@Test func gitHubsPagesAreMarkedAsGitHubAndTheRestOfTheWebAsAGlobe() {
    #expect(LinkMark.of("https://github.com/someone/else/issues/41") == .github)
    #expect(LinkMark.of("https://github.com/someone/else/pull/5") == .github, "a pull request this host doesn't review")
    #expect(LinkMark.of("https://gist.github.com/a/b") == .github)
    #expect(LinkMark.of("HTTPS://GitHub.com/a") == .github)
    #expect(LinkMark.of("https://raw.githubusercontent.com/a/b/main/x.md") == .github)
    #expect(LinkMark.of("https://example.com/releases") == .globe)
    #expect(LinkMark.of("https://notgithub.com/a") == .globe)
    #expect(LinkMark.of("https://github.com.evil.example/a") == .globe)
    #expect(LinkMark.of("mailto:a@b.c") == nil)
    #expect(LinkMark.of("#section") == nil)
    #expect(LinkMark.of("/home/me/plan.md") == nil)
}

@Test func aSessionChipsLinkNamesItsAgentAndStillOpensItsSession() {
    let link = SessionMentions.link("u1234567890", agent: "claude")
    #expect(SessionMentions.uid(fromLink: link) == "u1234567890")
    #expect(SessionMentions.agent(fromLink: link) == "claude")
    #expect(SessionMentions.agent(fromLink: SessionMentions.link("u1")) == nil)
    let custom = SessionMentions.link("u1", agent: "custom-qwen code")
    #expect(SessionMentions.agent(fromLink: custom) == "custom-qwen code")
    #expect(URL(string: custom) != nil, "a link a text view takes")
    // Linked from words: each chip with its agent.
    let linked = Markdown.linkingSessions(Markdown.parse("ask #u1234567890"), sessions: ["u1234567890": "API Worker"], agents: ["u1234567890": "codex"])
    guard case .paragraph(let inlines) = linked.first, case .link(let label, let url) = inlines.last else {
        Issue.record("expected a chip")
        return
    }
    #expect(label.map(\.plain).joined() == "API Worker")
    #expect(LinkMark.of(url) == .session(agent: "codex"))
}

@Test func aLinksMarkIsNoWordOfWhatIsCopied() {
    #expect(Markdown.source(ofSelected: "Fixed in \u{FFFC}\u{202F}proj#2 and \u{FFFC}\u{202F}Release notes.") == "Fixed in proj#2 and Release notes.")
    #expect(SelectionText.plain([.prose("see \u{FFFC}\u{202F}Release notes")]) == "see Release notes")
    #expect(Markdown.source(ofSelected: "\u{FFFC}\tdone") == "- done", "a task's box is still its list marker")
}
