import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

private let origin = "https://desk.tail1234.ts.net"
private let branches = [
    ReviewStateDTO.Branch(repo: "ealush/vest", branch: "feat/a", stackId: "f9e1c466", pr: 1353, role: "F1", stackTitle: "Schema relationships"),
    ReviewStateDTO.Branch(repo: "ealush/vest", branch: "feat/b", stackId: "f9e1c466", pr: 1355, role: "F3", stackTitle: "Schema relationships"),
    ReviewStateDTO.Branch(repo: "ealush/agent-house", branch: "fix", stackId: "cef16392", pr: 280, role: "", stackTitle: "Known pulls"),
]

@Test func aReviewsLinkIsTheHostsAddressWithItsPlaceAndReadsBack() {
    #expect(ReviewLinks.webLink(origin: origin, stack: "f9e1c466") == "\(origin)/#review/f9e1c466")
    #expect(ReviewLinks.webLink(origin: origin + "/", stack: "f9e1c466", pr: 1355) == "\(origin)/#review/f9e1c466/1355")
    #expect(ReviewLinks.review(of: "\(origin)/#review/f9e1c466/1355", origin: origin) == ReviewRoute(stack: "f9e1c466", pr: 1355))
    #expect(ReviewLinks.review(of: "\(origin)#review/f9e1c466", origin: origin) == ReviewRoute(stack: "f9e1c466"))
    // Another host's, a session's, the picker's: not a review's link.
    #expect(ReviewLinks.review(of: "https://other.ts.net/#review/f9e1c466", origin: origin) == nil)
    #expect(ReviewLinks.review(of: "\(origin)/#a1b2c3d4", origin: origin) == nil)
    #expect(ReviewLinks.review(of: "\(origin)/#review/new", origin: origin) == nil)
    #expect(ReviewLinks.review(of: "\(origin)/#review/f9e1c466/add", origin: origin) == nil)
    // Its chip's link, and back to where it opens.
    let chip = ReviewLinks.link(ReviewRoute(stack: "f9e1c466", pr: 1355))
    #expect(chip == "ah-review:review/f9e1c466/1355")
    #expect(ReviewLinks.route(fromLink: chip) == ReviewRoute(stack: "f9e1c466", pr: 1355))
    #expect(ReviewLinks.route(fromLink: "ah-pull:https://github.com/o/r/pull/1") == nil)
}

@Test func aReviewsChipSaysItsStackAndLayer() {
    #expect(ReviewLinks.label(ReviewRoute(stack: "f9e1c466", pr: 1355), branches: branches) == "Schema relationships · F3 #1355")
    #expect(ReviewLinks.label(ReviewRoute(stack: "cef16392", pr: 280), branches: branches) == "Known pulls · #280")
    #expect(ReviewLinks.label(ReviewRoute(stack: "f9e1c466"), branches: branches) == "Schema relationships")
    #expect(ReviewLinks.label(ReviewRoute(stack: "gone1234", pr: 7), branches: []) == "Review · #7")
}

@Test func aLinkToAReviewInAnAnswerIsItsChipNamedForIt() {
    let text = "Ready again: \(origin)/#review/f9e1c466/1355, and [the stack](\(origin)/#review/f9e1c466). Not https://other.ts.net/#review/f9e1c466."
    let linked = Markdown.linkingReviews(Markdown.parse(text), origin: origin, branches: branches)
    guard case .paragraph(let inlines) = linked.first else { Issue.record("not a paragraph"); return }
    let links: [[String]] = inlines.compactMap { inline in
        if case .link(let label, let url) = inline { return [label.map(\.plain).joined(), url] }
        return nil
    }
    #expect(links == [
        ["Schema relationships · F3 #1355", "ah-review:review/f9e1c466/1355"],
        ["the stack", "ah-review:review/f9e1c466"],
        ["https://other.ts.net/#review/f9e1c466", "https://other.ts.net/#review/f9e1c466"],
    ])
}

@Test func hashCompletesReviewsByNumberRoleOrTitleEachToItsLink() {
    let byNumber = ReviewLinks.completions(branches, query: "1355", origin: origin)
    #expect(byNumber.map(\.label) == ["F3 #1355"])
    #expect(byNumber.first?.value == "\(origin)/#review/f9e1c466/1355 ")
    #expect(byNumber.first?.detail == "Review · Schema relationships")
    #expect(ReviewLinks.completions(branches, query: "#13", origin: origin).map(\.label) == ["F1 #1353", "F3 #1355"])
    #expect(ReviewLinks.completions(branches, query: "f3", origin: origin).map(\.label) == ["F3 #1355"])
    let byTitle = ReviewLinks.completions(branches, query: "schema", origin: origin)
    #expect(byTitle.map(\.label) == ["Schema relationships", "F1 #1353", "F3 #1355"])
    #expect(byTitle.first?.value == "\(origin)/#review/f9e1c466 ")
    #expect(ReviewLinks.completions(branches, query: "", origin: origin).count == 5)
    #expect(ReviewLinks.completions([], query: "", origin: origin).isEmpty)
}
