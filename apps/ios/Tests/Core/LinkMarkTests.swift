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
    #expect(LinkMark.of("mailto:a@b.c") == .mail && LinkMark.of("MAILTO:a@b.c") == .mail)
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

// In Review a link leads somewhere, or it's words (`dropsDeadLinks`).

@Test func aLinkThatLeadsNowhereIsItsWords() {
    func left(_ source: String, opensFiles: Bool = false) -> [MarkdownInline] {
        guard case .paragraph(let words) = Markdown.withoutDeadLinks(Markdown.parse(source), opensFiles: opensFiles).first else { return [] }
        return words
    }
    for dead in ["docs/guide.md", "./guide.md", "../guide.md", "#checked", "nodejs.org", "ftp://example.com/a", "javascript:alert(1)"] {
        #expect(left("See [the guide](\(dead)).", opensFiles: true) == [.text("See "), .text("the guide"), .text(".")], "\(dead)")
    }
    for file in ["/srv/orbit/notes.md", "~/notes.md", "file:///srv/orbit/notes.md", Mentions.link("/srv/orbit/notes.md")] {
        #expect(left("[the notes](\(file))") == [.text("the notes")], "\(file)")
        #expect(left("[the notes](\(file))", opensFiles: true) == [.link(text: [.text("the notes")], url: file)], "\(file)")
    }
    for alive in ["https://nodejs.org/en", "http://example.com", "mailto:list@example.com", PullLinks.link("https://github.com/me/proj/pull/2"), ReviewLinks.link(ReviewRoute(stack: "s1", pr: 2)), SessionMentions.link("u1")] {
        #expect(left("[there](\(alive))") == [.link(text: [.text("there")], url: alive)], "\(alive)")
    }
    // In what's set bold, a list and a table, too.
    #expect(left("**[the guide](docs/guide.md)**") == [.strong([.text("the guide")])])
    let blocks = Markdown.withoutDeadLinks(Markdown.parse("- [a](a.md)\n\n| b |\n|---|\n| [b](b.md) |"), opensFiles: false)
    #expect(blocks == Markdown.parse("- a\n\n| b |\n|---|\n| b |"))
}

@MainActor @Test func aPathInATextFromGitHubIsOnGitHub() {
    #expect(ReviewContextText.markdown("[a](/orbit/api/pull/7) [b](//example.com/b) [c](docs/c.md) [d](https://example.com/d)")
        == Markdown.parse("[a](https://github.com/orbit/api/pull/7) [b](https://example.com/b) [c](docs/c.md) [d](https://example.com/d)"))
}

@MainActor @Test func onlyAFindingOnGitHubHasGitHubsPaths() {
    func words(_ url: String?) -> [MarkdownBlock] {
        Finding(id: 1, ownerPr: 2, foundOnPr: 2, title: "t", body: "[a](/orbit/api/pull/7)", severity: .should, state: .open, source: "you", path: "a.ts", lineStart: 1, lineEnd: 1, ghUrl: url, ghThread: false, note: nil, createdAt: 0).words
    }
    #expect(words("https://github.com/orbit/api/pull/7#discussion_r1") == Markdown.parse("[a](https://github.com/orbit/api/pull/7)"))
    #expect(words(nil) == Markdown.parse("[a](/orbit/api/pull/7)"), "an agent's is a file on the host")
}
