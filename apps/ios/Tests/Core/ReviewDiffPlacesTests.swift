import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

private func finding(_ id: Int, _ start: Int?, _ end: Int? = nil) -> Finding {
    Finding(id: id, ownerPr: 2, foundOnPr: 2, title: "t\(id)", body: "", severity: .should, state: .open, source: "you", path: "a.ts", lineStart: start, lineEnd: end, ghUrl: nil, ghThread: false, note: nil, createdAt: 0)
}

@Test func aFindingMarksTheNewSideLinesOfItsRangeAndNothingElse() {
    let lines = [
        DiffLine(kind: .hunk, text: "@@ -9,3 +9,4 @@", number: nil),
        DiffLine(kind: .ctx, text: "a", number: 9),
        DiffLine(kind: .del, text: "b", number: 10),
        DiffLine(kind: .add, text: "c", number: 10),
        DiffLine(kind: .add, text: "d", number: 11),
        DiffLine(kind: .ctx, text: "e", number: 12),
    ]
    let placed = ReviewDiffPlaces.findings([finding(1, 10), finding(2, 10, 12), finding(3, 40), finding(4, nil)], in: lines)
    #expect(placed.map(\.finding.id) == [1, 2], "a line outside the diff, or none, has no place in it")
    #expect(placed[0].lines == [3], "the removed line 10 is the old file's")
    #expect(placed[1].lines == [3, 4, 5])
}

@Test func aFileNameTwoFilesShareSaysAsMuchOfItsFolderAsTellsThemApart() {
    let names = ReviewDiffPlaces.names(["packages/vest/src/exports/relationships.ts", "packages/n4s/src/exports/relationships.ts", "packages/vest/package.json", "package.json", "README.md"])
    #expect(names["packages/vest/src/exports/relationships.ts"] == "vest/src/exports/relationships.ts")
    #expect(names["packages/n4s/src/exports/relationships.ts"] == "n4s/src/exports/relationships.ts")
    #expect(names["packages/vest/package.json"] == "vest/package.json")
    #expect(names["package.json"] == "package.json")
    #expect(names["README.md"] == "README.md")
}

@Test func aSessionOfferedForFixesSaysWhereItWorksInWords() {
    func o(_ reason: String, branch: String? = nil, live: Bool = true, origin: Bool = false) -> OwnerSuggestion {
        OwnerSuggestion(uid: "u", key: "k", title: "t", agent: "claude", status: "idle", cwd: "/r", branch: branch, live: live, reason: reason, origin: origin)
    }
    #expect(o("branch", branch: "feat/a").why == "on feat/a")
    #expect(o("repo").why == "in this repository")
    #expect(o("repo", live: false).why == "ended")
    #expect(o("repo", origin: true).why == "the review was opened from it")
}
