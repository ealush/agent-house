import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

@Suite("MacSpotlightRecord")
struct MacSpotlightTests {
    @Test func recordContainsOnlyTitleAndFolder() {
        let rec = MacSpotlightRecord.make(
            origin: "https://hub.ts.net",
            peerHost: nil,
            uid: "sess-1",
            title: "Fix auth flow\nwith details",
            space: "Payments",
            project: "orbit-api",
            cwd: "/Users/alice/code/orbit-api"
        )
        #expect(rec.title == "Fix auth flow with details")
        #expect(rec.folder == "Payments")
        #expect(rec.keywords == ["Payments", "orbit-api"])

        let decoded = MacSessionSummary.decodeIdentifier(rec.identifier)
        #expect(decoded?.origin == "https://hub.ts.net")
        #expect(decoded?.peerHost == nil)
        #expect(decoded?.uid == "sess-1")
    }

    @Test func displayFolderFallsBackFromSpaceToProjectToCwdBasename() {
        #expect(MacSpotlightRecord.displayFolder(space: "Ah", project: "agent-house", cwd: "/a/b") == "Ah")
        #expect(MacSpotlightRecord.displayFolder(space: nil, project: "agent-house", cwd: "/a/b") == "agent-house")
        #expect(MacSpotlightRecord.displayFolder(space: "", project: "", cwd: "/Users/alice/code/my-repo/") == "my-repo")
        #expect(MacSpotlightRecord.displayFolder(space: nil, project: "", cwd: nil) == "")
    }

    @Test func diffDetectsUpsertsUpdatesAndDeletes() {
        let a1 = MacSpotlightRecord.make(origin: "https://h", peerHost: nil, uid: "a", title: "Alpha", space: "S1", project: "", cwd: nil)
        let b1 = MacSpotlightRecord.make(origin: "https://h", peerHost: nil, uid: "b", title: "Beta", space: "S1", project: "", cwd: nil)
        let a2 = MacSpotlightRecord.make(origin: "https://h", peerHost: nil, uid: "a", title: "Alpha Renamed", space: "S1", project: "", cwd: nil)
        let c1 = MacSpotlightRecord.make(origin: "https://h", peerHost: nil, uid: "c", title: "Gamma", space: "S2", project: "", cwd: nil)

        let prev = [a1.identifier: a1, b1.identifier: b1]
        let next = [a2.identifier: a2, c1.identifier: c1]

        let diff = MacSpotlightDiff.between(previous: prev, next: next)
        #expect(diff.upsert == [a2, c1])
        #expect(diff.remove == [b1.identifier])

        let steady = MacSpotlightDiff.between(previous: next, next: next)
        #expect(steady.isEmpty)
    }

    @Test func spotlightPreferenceDefaultsOffAndRoundTrips() throws {
        let fresh = DevicePreferences()
        #expect(fresh.macSpotlightIndexing == false)

        let legacy = try JSONDecoder().decode(DevicePreferences.self, from: Data("{}".utf8))
        #expect(legacy.macSpotlightIndexing == false)

        var enabled = DevicePreferences()
        enabled.macSpotlightIndexing = true
        let data = try JSONEncoder().encode(enabled)
        let decoded = try JSONDecoder().decode(DevicePreferences.self, from: data)
        #expect(decoded.macSpotlightIndexing == true)
    }
}
