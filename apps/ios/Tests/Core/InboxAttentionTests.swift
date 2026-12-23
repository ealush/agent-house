import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

private func session(_ uid: String, _ status: String, _ more: [String: Any] = [:]) throws -> SessionRow {
    var object: [String: Any] = [
        "id": "%\(uid)", "uid": uid, "name": uid, "title": uid, "agent": "claude", "statusSource": "hook",
        "project": "orbit", "projectPath": "/p/orbit", "status": status, "command": "node", "queued": 0,
    ]
    object.merge(more) { $1 }
    let dto = try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: object))
    return SessionRow(key: uid, host: "studio", isLocal: true, dto: dto)
}

private func attention(_ rows: [SessionRow]) -> InboxAttention {
    InboxAttention(InboxSections(rows: rows, reviews: [], hostsOnline: 1, hostsTotal: 1, narrow: false))
}

@Test func theInboxListsWhatWantsYouAndCountsTheRest() throws {
    let inbox = try attention([
        session("read", "idle"), session("done", "attention"), session("busy", "busy"),
        session("ask", "waiting"), session("limit", "idle", ["limit": "Resets at 15:00"]),
    ])
    #expect(inbox.held.map(\.key) == ["limit"])
    #expect(inbox.working.map(\.key) == ["busy"])
    #expect(inbox.finished.map(\.key) == ["done"])
    #expect(inbox.quiet.map(\.key) == ["read"], "what's asked is a card, not a row")
    #expect(inbox.shown.map(\.key) == ["limit", "busy", "done"])
}

@Test func aMessageThatWasNotSentIsNeverQuiet() throws {
    let inbox = try attention([session("stuck", "idle", ["unsent": 1])])
    #expect(inbox.held.map(\.key) == ["stuck"])
    #expect(inbox.quiet.isEmpty)
}

@Test func aChiefsWorkersAreCountedOnceAndNotAsNews() throws {
    let inbox = try attention([
        session("chief", "busy", ["supervision": ["role": "chief"]]),
        session("worker", "attention", ["supervision": ["role": "worker", "managedBy": "chief"]]),
    ])
    #expect(inbox.shown.map(\.key) == ["chief"])
    #expect(inbox.quiet.map(\.key) == ["worker"])
}

@Test func aHeldOrderKeepsRowsWhereThePointerFoundThem() {
    #expect(HeldOrder.rows(["b", "a", "c"], held: nil) == ["b", "a", "c"])
    #expect(HeldOrder.rows(["c", "b", "a"], held: ["a", "b", "gone"]) == ["a", "b", "c"], "one that's new comes after, one that's gone goes")
}
