import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

private func member(_ uid: String, host: String = "studio", status: String = "busy", queued: Int = 0, turn: Double? = nil) throws -> SessionRow {
    var object: [String: Any] = [
        "id": "%\(uid)", "uid": uid, "name": uid, "title": uid, "agent": "claude", "statusSource": "hook",
        "project": "orbit", "projectPath": "/p/orbit", "status": status, "command": "node", "queued": queued, "busySince": 444,
        "supervision": uid == "chief" ? ["role": "chief"] : ["role": "worker", "managedBy": "chief"],
    ]
    object["turnSince"] = turn
    let dto = try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: object))
    return SessionRow(key: uid, host: host, isLocal: true, dto: dto)
}

@Test func inboxScopeAndKeyboardOrderFollowTheChiefDisclosure() throws {
    let rows = try [member("chief", turn: 123), member("tests"), member("other", host: "mini"),
                    member("queue", queued: 1), member("ask", status: "waiting")]
    let inbox = InboxSections(rows: rows, reviews: [], hostsOnline: 2, hostsTotal: 2, narrow: true)
    #expect(inbox.waiting.map(\.key) == ["ask"])
    #expect(inbox.visibleKeys(expanded: []) == ["chief", "other", "queue"])
    #expect(inbox.visibleKeys(expanded: ["chief"]) == ["chief", "tests", "other", "queue"])
    #expect(inbox.summary.contains("1 queued"))
    #expect(rows[0].dto.workingSince == 123)
    #expect(rows[1].dto.workingSince == 444)
    #expect(rows[4].dto.workingSince == nil)
}

@Test @MainActor func repeatedPromptsHaveDistinctQueueIdentities() {
    let a = Outbox.Item(id: 1, key: "session", text: "again", at: 100, state: .queued, confirmedAt: 101, queueID: "a")
    var b = a
    b.queueID = "b"
    let listed = [QueueItem(id: "a", text: "again", enter: true, at: 100)]
    #expect(QueueModel.pending([a, b], listed: listed) == [b])
    b.queueID = nil
    #expect(QueueModel.pending([b, a], listed: listed) == [b])
    #expect(QueueModel.pending([b], listed: listed).isEmpty)
}

@Test func testCommandsShowTheSubjectAndOutcome() {
    let call = ToolCall(id: "c1", name: "Bash", args: ["command": .string("pnpm test payments --filter disconnect")])
    let live = ToolPresentation(call: call, result: nil)
    #expect(live.label == "Testing")
    #expect(live.summary == "payments · disconnect")
    var result = ToolResult(callId: "c1", text: "ok", isError: false, data: nil, images: nil, truncated: nil)
    result.ms = 1400
    #expect(ToolPresentation(call: call, result: result).state == "Passed in 1.4s")
    #expect(ToolPresentation.testTarget("pnpm test && pnpm build") == nil)
    #expect(ToolPresentation.took(80) == "80ms")
}
