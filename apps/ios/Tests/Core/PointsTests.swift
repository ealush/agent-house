import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// Which lists in a reply are points, and how a pull request is shown to stand: the lists of cases the
// web keeps too (`apps/server/test/points.test.ts`, `pullStands.test.ts`).

/// `packages/protocol`, from this file (`apps/ios/Tests/Core/…`: five levels below the root).
private let protocolURL = (0..<5).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }
    .appendingPathComponent("packages/protocol")

private struct PointCase: Decodable {
    struct List: Decodable, Equatable { let ordered: Bool; let points: [Point] }
    struct Point: Decodable, Equatable { let lead: String; let rest: String; let apart: Bool; let pull: Int? }
    let name: String
    let text: String
    let lists: [List]
}

private struct StandCase: Decodable {
    let said: String?
    let state: PullStand.State?
    let checks: PullStand.Checks?
    let current: Bool?
    let mark: String
    let words: String

    var word: PullWord? {
        switch said {
        case "none": .missing
        case "silent": .silent
        case nil: state.map { .stands(PullStand(number: 1, title: "", url: "", state: $0, checks: checks, at: 0, current: current ?? true)) }
        default: nil
        }
    }
}

private struct Cases<Case: Decodable>: Decodable {
    let cases: [Case]
    static func read(_ name: String) throws -> [Case] {
        try JSONDecoder().decode(Self.self, from: Data(contentsOf: protocolURL.appendingPathComponent(name))).cases
    }
}

/// White space as a reader has it: a break or two spaces are one.
private func line(_ inlines: [MarkdownInline]) -> String {
    inlines.map(\.plain).joined().split(whereSeparator: \.isWhitespace).joined(separator: " ")
}

@Test func theListsOfPointsInAReplyAreTheSharedCases() throws {
    let cases = try Cases<PointCase>.read("points-cases.json")
    #expect(cases.count > 20)
    for c in cases {
        let blocks = Markdown.linkingPulls(Markdown.parse(c.text), repos: ["orbit/web"], home: "orbit/web")
        let lists = blocks.compactMap { block -> PointCase.List? in
            guard case .list(let ordered, _, let items) = block, let points = Markdown.points(items) else { return nil }
            return .init(ordered: ordered, points: points.map { .init(lead: line($0.lead), rest: line($0.rest), apart: $0.apart, pull: $0.pull?.number) })
        }
        #expect(lists == c.lists, "\(c.name)")
        // No word is lost, added or moved.
        for case .list(_, _, let items) in blocks {
            for (item, point) in zip(items, Markdown.points(items) ?? []) {
                guard case .paragraph(let all)? = item.blocks.first else { continue }
                #expect(line(point.lead + (point.spaced ? [.text(" ")] : []) + point.rest) == line(all), "\(c.name)")
            }
        }
    }
}

@Test func anotherRepositorysPullRequestIsThatOnes() {
    let blocks = Markdown.parse("- **[#7](https://github.com/orbit/docs/pull/7):** the guide.\n- **[#8](https://github.com/orbit/web/pull/8):** the page.")
    guard case .list(_, _, let items)? = blocks.first else { Issue.record("no list"); return }
    #expect(Markdown.points(items)?.map(\.pull) == [PullRef(repo: "orbit/docs", number: 7), PullRef(repo: "orbit/web", number: 8)])
}

@Test func thePullRequestsAReplyNamesAreEachFoundOnce() {
    let text = "Fixed in #7, **see #8**.\n\n- **#7 Again:** the same.\n- [docs](https://github.com/elsewhere/docs/pull/3), not reviewed here.\n\n| PR | |\n|---|---|\n| #9 | `#10` |\n\n> #11"
    let blocks = Markdown.linkingPulls(Markdown.parse(text), repos: ["orbit/web"], home: "orbit/web")
    #expect(Markdown.pulls(in: blocks) == [7, 8, 9, 11].map { PullRef(repo: "orbit/web", number: $0) })
}

@Test func aPullRequestsMarkAndWordsAreTheSharedLists() throws {
    let cases = try Cases<StandCase>.read("pull-stands.json")
    for c in cases {
        let word = try #require(c.word)
        #expect(word.mark.rawValue == c.mark)
        #expect(word.words { _ in "14:02" } == c.words.replacingOccurrences(of: "{time}", with: "14:02"))
    }
    #expect(Set(cases.map(\.mark)) == Set(PullStand.Mark.allCases.map(\.rawValue)), "every mark has a case")
}
