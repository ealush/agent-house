import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

@Test func aPullRequestIsReadFromAnyPageOfItOnGitHubAndNothingElse() {
    #expect(PullLinks.pull(of: "https://github.com/ealush/agent-house/pull/223") == PullRef(repo: "ealush/agent-house", number: 223))
    #expect(PullLinks.pull(of: "https://github.com/ealush/agent-house/pull/223/files#diff-1") == PullRef(repo: "ealush/agent-house", number: 223))
    #expect(PullLinks.pull(of: "https://www.github.com/a/b.c/pull/7?w=1") == PullRef(repo: "a/b.c", number: 7))
    #expect(PullLinks.pull(of: "https://github.com/ealush/agent-house/issues/223") == nil)
    #expect(PullLinks.pull(of: "https://github.com/ealush/agent-house/pull/223x") == nil)
    #expect(PullLinks.pull(of: "https://gitlab.com/ealush/agent-house/pull/223") == nil)
    #expect(PullRef(repo: "ealush/agent-house", number: 223).label == "agent-house#223")
}

@Test func pullRequestLinksInProseLeaveOutTheBracketsAndStopRoundThem() {
    let text = "The confirmation fix is up as PR #223 (https://github.com/ealush/agent-house/pull/223). Also https://github.com/o/r/pull/9/files, and #12."
    let ns = text as NSString
    #expect(PullLinks.find(text).map { [$0.pull.repo, "\($0.pull.number)", ns.substring(with: $0.range), $0.url] } == [
        ["ealush/agent-house", "223", "https://github.com/ealush/agent-house/pull/223", "https://github.com/ealush/agent-house/pull/223"],
        ["o/r", "9", "https://github.com/o/r/pull/9/files", "https://github.com/o/r/pull/9/files"],
    ])
}

@Test func onlyARepositoryTheHostReviewsMakesAChipThatKeepsItsAddress() throws {
    let text = "Up as PR #223 (https://github.com/ealush/agent-house/pull/223), on [the fix](https://github.com/Ealush/Agent-House/pull/224/files), upstream https://github.com/other/repo/pull/5."
    let linked = Markdown.linkingPulls(Markdown.parse(text), repos: ["ealush/agent-house"])
    guard case .paragraph(let inlines) = linked.first else { Issue.record("not a paragraph"); return }
    let links = inlines.compactMap { inline -> [String]? in
        guard case .link(let label, let url) = inline else { return nil }
        return [label.map(\.plain).joined(), url]
    }
    #expect(links == [
        ["agent\u{2011}house#223", "ah-pull:https://github.com/ealush/agent-house/pull/223"],
        ["the fix", "ah-pull:https://github.com/Ealush/Agent-House/pull/224/files"],
        ["https://github.com/other/repo/pull/5", "https://github.com/other/repo/pull/5"],
    ])
    let target = try #require(PullLinks.target(fromLink: links[1][1]))
    #expect(target.pull == PullRef(repo: "Ealush/Agent-House", number: 224))
    #expect(target.url.absoluteString == "https://github.com/Ealush/Agent-House/pull/224/files")
    #expect(Markdown.linkingPulls(Markdown.parse(text), repos: []) == Markdown.parse(text))
}

@Test func hashNumberNamesAPullRequestOfTheSessionsRepositoryAsGitHubLinksIt() {
    let text = "#286 is merged; (#12), and #7. Not abc#3, #0, #12a, a/#5, \"#x\" or https://github.com/o/r/pull/9#4."
    let ns = text as NSString
    #expect(PullLinks.findBare(text, repo: "ealush/agent-house").map { [ns.substring(with: $0.range), "\($0.pull.number)", $0.url] } == [
        ["#286", "286", "https://github.com/ealush/agent-house/pull/286"],
        ["#12", "12", "https://github.com/ealush/agent-house/pull/12"],
        ["#7", "7", "https://github.com/ealush/agent-house/pull/7"],
    ])
}

@Test func bothEndsOfARangeOfPullRequestsAreChipsAndAWordOrAddressBesideOneStillIsnt() {
    let text = "#249–#255, #271-#274 and #281; **#7**/x, but not é#3, #4é, ##5 or a/#6."
    #expect(PullLinks.findBare(text, repo: "o/r").map(\.pull.number) == [249, 255, 271, 274, 281, 7])
}

@Test func aSessionsRepositoryIsTheOneFromItsCheckoutElseByItsNameWhenJustOneIs() {
    let repos = [
        (repo: "ealush/agent-house", root: "/home/me/code/agent-house"),
        (repo: "me/proj", root: "/tmp/world/local"),
        (repo: "ealush/vest", root: "/home/me/code/vest"),
        (repo: "someone/vest", root: "/home/me/forks/vest"),
    ]
    #expect(PullLinks.homeRepo(repos, project: "agent-house") == "ealush/agent-house")
    #expect(PullLinks.homeRepo(repos, project: "Agent-House") == "ealush/agent-house")
    #expect(PullLinks.homeRepo(repos, project: "local") == "me/proj")
    #expect(PullLinks.homeRepo(repos, project: "proj") == "me/proj")
    // Two repositories there: "#3" could be either, so it's neither.
    #expect(PullLinks.homeRepo(repos, project: "vest") == nil)
    #expect(PullLinks.homeRepo(repos, project: "other") == nil)
    #expect(PullLinks.homeRepo(repos, project: nil) == nil)
}

@Test func hashNumberInProseIsAChipAsWrittenNotInCodeOrALink() {
    let text = "#286 is merged, see `#287` and [the fix](https://example.com/#3) or **#288**."
    let linked = Markdown.linkingPulls(Markdown.parse(text), repos: ["ealush/agent-house"], home: "ealush/agent-house")
    var links: [[String]] = []
    func walk(_ list: [MarkdownInline]) {
        for inline in list {
            switch inline {
            case .link(let label, let url): links.append([label.map(\.plain).joined(), url])
            case .strong(let c), .emphasis(let c), .strike(let c): walk(c)
            default: break
            }
        }
    }
    guard case .paragraph(let inlines) = linked.first else { Issue.record("not a paragraph"); return }
    walk(inlines)
    #expect(links == [
        ["#286", "ah-pull:https://github.com/ealush/agent-house/pull/286"],
        ["the fix", "https://example.com/#3"],
        ["#288", "ah-pull:https://github.com/ealush/agent-house/pull/288"],
    ])
    // No repository of the session's reviewed here: "#286" stays words.
    #expect(Markdown.linkingPulls(Markdown.parse(text), repos: ["ealush/vest"], home: "ealush/agent-house") == Markdown.parse(text))
}

@Test func onlyTheHashNumbersTheHostKnowsArePullRequestsAreChips() {
    // "#1324" meant vest's: agent-house has no such pull request, so it stays words.
    let text = "Fixed in #308, see `#309`; vest#1324 and **#1324** are another repository's."
    let blocks = Markdown.parse(text)
    #expect(Markdown.barePullNumbers(blocks) == [308, 1324], "prose only: not code, not inside a word")
    func links(_ known: Set<Int>?) -> [String] {
        var out: [String] = []
        func walk(_ list: [MarkdownInline]) {
            for inline in list {
                switch inline {
                case .link(_, let url): out.append(url)
                case .strong(let c), .emphasis(let c), .strike(let c): walk(c)
                default: break
                }
            }
        }
        guard case .paragraph(let inlines) = Markdown.linkingPulls(blocks, repos: ["ealush/agent-house"], home: "ealush/agent-house", known: known).first else { return [] }
        walk(inlines)
        return out
    }
    #expect(links([308]) == ["ah-pull:https://github.com/ealush/agent-house/pull/308"])
    #expect(links([]) == [])
    // A host that can't say: every "#<n>" is a chip, as before.
    #expect(links(nil) == ["ah-pull:https://github.com/ealush/agent-house/pull/308", "ah-pull:https://github.com/ealush/agent-house/pull/1324"])
}
