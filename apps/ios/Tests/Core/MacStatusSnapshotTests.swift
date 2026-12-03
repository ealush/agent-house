import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

@Suite("MacStatusSnapshot")
struct MacStatusSnapshotTests {
    @Test func ordersWaitingFirstThenWorkingThenIdleByRecency() {
        let items = [
            MacSessionSummary(origin: "https://h1.ts.net", peerHost: nil, uid: "idle-old", title: "Idle Old", subtitle: "web", waiting: false, working: false, lastActive: 10),
            MacSessionSummary(origin: "https://h1.ts.net", peerHost: nil, uid: "work-1", title: "Working", subtitle: "api", waiting: false, working: true, lastActive: 20),
            MacSessionSummary(origin: "https://h1.ts.net", peerHost: nil, uid: "wait-old", title: "Wait Old", subtitle: "api", waiting: true, working: false, lastActive: 15),
            MacSessionSummary(origin: "https://h1.ts.net", peerHost: nil, uid: "wait-new", title: "Wait New", subtitle: "web", waiting: true, working: false, lastActive: 30),
            MacSessionSummary(origin: "https://h1.ts.net", peerHost: nil, uid: "idle-new", title: "Idle New", subtitle: "web", waiting: false, working: false, lastActive: 25),
        ]

        let snap = MacStatusSnapshot.build(from: items)
        #expect(snap.totalWaiting == 2)
        #expect(snap.totalActive == 3)
        #expect(snap.waiting.map(\.uid) == ["wait-new", "wait-old"])
        #expect(snap.active.map(\.uid) == ["work-1", "idle-new", "idle-old"])
        #expect(snap.summaryText == "2 sessions need you")
    }

    @Test func capsCountsWhilePreservingTotals() {
        let items = (1...12).map { i in
            MacSessionSummary(origin: "https://h1.ts.net", peerHost: nil, uid: "w-\(i)", title: "Wait \(i)", subtitle: "", waiting: true, working: false, lastActive: Double(i))
        }
        let snap = MacStatusSnapshot.build(from: items, maxWaiting: 5, maxActive: 5)
        #expect(snap.totalWaiting == 12)
        #expect(snap.waiting.count == 5)
        #expect(snap.waiting.first?.uid == "w-12")
    }

    @Test func sanitizesAndTruncatesTitles() {
        let longTitle = "Fix\n\t" + String(repeating: "a", count: 80)
        let snap = MacStatusSnapshot.build(from: [
            MacSessionSummary(origin: "https://h1.ts.net", peerHost: nil, uid: "u1", title: longTitle, subtitle: "  ", waiting: false, working: false, lastActive: 1),
            MacSessionSummary(origin: "https://h1.ts.net", peerHost: nil, uid: "u2", title: "   \n ", subtitle: "proj", waiting: false, working: false, lastActive: 2),
        ])
        #expect(snap.active[0].title == "Session")
        #expect(!snap.active[1].title.contains("\n"))
        #expect(snap.active[1].title.hasSuffix("…"))
        #expect(snap.active[1].title.count <= 56)
        #expect(snap.active[1].subtitle == "")
    }

    @Test func encodesAndDecodesLocalAndPeerIdentifiers() {
        let localID = MacSessionSummary.encodeIdentifier(origin: "http://127.0.0.1:7681", peerHost: nil, uid: "abc_123")
        let local = MacSessionSummary.decodeIdentifier(localID)
        #expect(local?.origin == "http://127.0.0.1:7681")
        #expect(local?.peerHost == nil)
        #expect(local?.uid == "abc_123")

        let peerID = MacSessionSummary.encodeIdentifier(origin: "https://hub.ts.net", peerHost: "gpu-box", uid: "xyz-9")
        let peer = MacSessionSummary.decodeIdentifier(peerID)
        #expect(peer?.origin == "https://hub.ts.net")
        #expect(peer?.peerHost == "gpu-box")
        #expect(peer?.uid == "xyz-9")

        #expect(MacSessionSummary.decodeIdentifier("malformed") == nil)
    }

    @Test func formatsSummaryTextAcrossStates() {
        #expect(MacStatusSnapshot.empty.summaryText == "No active sessions")
        let oneWait = MacStatusSnapshot.build(from: [
            MacSessionSummary(origin: "https://h", peerHost: nil, uid: "1", title: "A", subtitle: "", waiting: true, working: false, lastActive: 1),
        ])
        #expect(oneWait.summaryText == "1 session needs you")

        let oneActive = MacStatusSnapshot.build(from: [
            MacSessionSummary(origin: "https://h", peerHost: nil, uid: "1", title: "A", subtitle: "", waiting: false, working: false, lastActive: 1),
        ])
        #expect(oneActive.summaryText == "All quiet · 1 session")
    }

    @Test func menuBarPreferenceDefaultsOffAndRoundTrips() throws {
        let fresh = DevicePreferences()
        #expect(fresh.macMenuBarItem == false)

        // Legacy saved preferences without the new key stay off by default.
        let legacy = try JSONDecoder().decode(DevicePreferences.self, from: Data("{}".utf8))
        #expect(legacy.macMenuBarItem == false)

        var enabled = DevicePreferences()
        enabled.macMenuBarItem = true
        let data = try JSONEncoder().encode(enabled)
        let decoded = try JSONDecoder().decode(DevicePreferences.self, from: data)
        #expect(decoded.macMenuBarItem == true)
    }

    @Test func globalHotkeyPreferenceDefaultsOffAndRoundTrips() throws {
        let fresh = DevicePreferences()
        #expect(fresh.macGlobalHotkey == false)

        let legacy = try JSONDecoder().decode(DevicePreferences.self, from: Data("{}".utf8))
        #expect(legacy.macGlobalHotkey == false)

        var enabled = DevicePreferences()
        enabled.macGlobalHotkey = true
        let data = try JSONEncoder().encode(enabled)
        let decoded = try JSONDecoder().decode(DevicePreferences.self, from: data)
        #expect(decoded.macGlobalHotkey == true)
    }
}
