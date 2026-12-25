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
    #expect(inbox.quiet.isEmpty || !inbox.quiet.contains { $0.key == "queue" }, "a queue is never folded away")
    #expect(inbox.visibleKeys(expanded: [], quiet: false).allSatisfy { key in !inbox.quiet.contains { $0.key == key } })
    #expect(inbox.summary(asked: 0) == "", "what needs you has its own heading and count")
    #expect(rows[0].dto.workingSince == 123)
    #expect(rows[1].dto.workingSince == 444)
    #expect(rows[4].dto.workingSince == nil)
}

@Test func theInboxNamesWhatIsHeldUpApartFromWhatFinished() throws {
    let rows = try [member("works", status: "busy", queued: 1), member("holds", status: "idle", queued: 1),
                    member("finished", status: "attention"), member("rests", status: "idle")]
    let inbox = InboxSections(rows: rows, reviews: [], hostsOnline: 1, hostsTotal: 1, narrow: true)
    #expect(inbox.held.map(\.key) == ["holds"], "messages wait in it and nothing runs")
    #expect(inbox.running.map(\.key) == ["works"], "a queue behind a running turn goes out by itself")
    #expect(inbox.finished.map(\.key) == ["finished"])
    #expect(inbox.quiet.map(\.key) == ["rests"])
    #expect(inbox.visibleKeys(expanded: [], quiet: false) == ["holds", "works", "finished"])
}

@Test func theInboxesLineSaysOnlyWhatItsSectionsDont() throws {
    func inbox(_ rows: [SessionRow], online: Int = 2) -> InboxSections { InboxSections(rows: rows, reviews: [], hostsOnline: online, hostsTotal: 2, narrow: true) }
    #expect(try inbox([member("a"), member("b", queued: 1)]).summary(asked: 0) == "Nothing needs you.")
    #expect(try inbox([member("a")]).summary(asked: 1) == "", "a job's decision waits on you too")
    #expect(try inbox([member("a")], online: 1).summary(asked: 0) == "1 of 2 hosts online. Nothing needs you.")
    #expect(inbox([]).summary(asked: 0) == "", "the empty state says it")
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

/// `waitingSince`, as the web counts it (`test/sessionOrder.test.ts`).
@Test func aSessionThatAsksYouCountsFromWhenItAskedNotFromItsLastWords() throws {
    let row = { (uid: String, status: String, since: Any?, said: Double) in
        var object: [String: Any] = [
            "id": "%\(uid)", "uid": uid, "name": uid, "title": uid, "agent": "claude", "statusSource": "hook", "project": "orbit", "projectPath": "/p/orbit",
            "status": status, "command": "node", "activity": 9500, "reply": ["role": "assistant", "text": "On it.", "at": said * 1000],
        ]
        object["waitingSince"] = since
        return SessionRow(key: uid, host: "studio", isLocal: true, dto: try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: object)))
    }
    // Its last words an hour ago, tools since, and a request that came just now.
    let asks = try row("asks", "waiting", 9000, 5400), said = try row("said", "idle", nil, 8000)
    #expect(asks.lastActive == 9000)
    #expect(SessionOrdering.byRecency([said, asks]).map(\.key) == ["asks", "said"])
    // One that has waited longer than another has been quiet is under it.
    #expect(SessionOrdering.byRecency([try row("asks", "waiting", 7000, 5400), said]).map(\.key) == ["said", "asks"])
    #expect(try row("asks", "idle", 9000, 5400).lastActive == 5400, "only while it waits")
    #expect(try row("asks", "waiting", nil, 5400).lastActive == 5400, "an older host")
    #expect(try row("asks", "waiting", "soon", 5400).lastActive == 5400, "not a time")
}
