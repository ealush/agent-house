import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// The line under a session's title in the lists (`SessionSnippet`).
private func row(_ status: String, reply: [String: Any]? = nil, detail: String? = nil, limit: String? = nil, ask: [String: Any]? = nil, draft: [String: Any]? = nil) throws -> SessionDTO {
    var object: [String: Any] = ["id": "@1", "uid": "u1", "name": "claude", "title": "Users latency", "statusSource": "hook", "project": "orbit-api", "projectPath": "/p/orbit-api", "status": status, "command": "claude", "agent": "claude"]
    if let reply { object["reply"] = reply }
    if let detail { object["detail"] = detail }
    if let limit { object["limit"] = limit }
    if let ask { object["ask"] = ask }
    if let draft { object["draft"] = draft }
    return try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: object))
}

@Test func aSessionsLineIsItsLastMessageNotItsLastTool() throws {
    let reply: [String: Any] = ["role": "assistant", "text": "Back to two queries and p95 176 ms.", "at": 1]
    #expect(SessionSnippet.line(try row("idle", reply: reply, detail: "$ git push -q mac origin/main")) == "Back to two queries and p95 176 ms.")
    #expect(SessionSnippet.line(try row("busy", reply: ["role": "user", "text": "check the p95 numbers", "at": 2], detail: "Reading users.ts")) == "You: check the p95 numbers", "working on your message")
    #expect(SessionSnippet.line(try row("waiting", reply: reply, ask: ["kind": "command", "text": "Bash command\n./keys/rotate.sh"])) == "Wants to run ./keys/rotate.sh", "what it asks comes first")
    #expect(SessionSnippet.line(try row("attention", reply: reply, limit: "Session limit · resets 12am")) == "Session limit · resets 12am")
    // A host that predates last messages: what it's doing while it works, nothing once it's done.
    #expect(SessionSnippet.line(try row("busy", detail: "Reading users.ts")) == "Reading users.ts")
    #expect(SessionSnippet.line(try row("idle", detail: "$ git push -q mac origin/main")) == nil)
    #expect(try row("idle", reply: ["role": 7]).reply == nil, "a reply it can't read is left out, not the session")
    // A reply whose first line leads into a list trails off in the row, not on a colon.
    #expect(SessionSnippet.line(try row("idle", reply: ["role": "assistant", "text": "Two findings worth fixing first:", "at": 3])) == "Two findings worth fixing first…")
    #expect(SessionSnippet.ending("Ratio 3:2") == "Ratio 3:2", "a colon inside the line stays")
}

@Test func aTableInAMessageIsntReadOutInAList() throws {
    let table = "| Check | Before | After | |---|---:|---:| | p95 | 840 ms | 95 ms | | Cache hit rate | 12% | 97% |"
    #expect(SessionSnippet.plain("Before and after the fix: \(table) Both read from the dashboard an hour apart.") == "Before and after the fix… Both read from the dashboard an hour apart.")
    #expect(SessionSnippet.line(try row("idle", reply: ["role": "assistant", "text": "Before and after: \(table)", "at": 1])) == "Before and after…")
    #expect(SessionSnippet.plain(table) == "Check, Before, After", "only a table: what it's about")
    #expect(SessionSnippet.plain("The numbers. | A | B | |---|---| | one | tw…") == "The numbers.", "cut inside the table")
    #expect(SessionSnippet.plain("Run a | b, then c --all | d") == "Run a | b, then c --all | d", "a pipe isn't a table")
    #expect(SessionSnippet.plain("It was *never* 2 * 3 * 4.") == "It was never 2 * 3 * 4.")
}

@Test func textLeftInTheBoxShowsAsADraftOnceYouveSteppedOut() throws {
    let reply: [String: Any] = ["role": "assistant", "text": "Back to two queries and p95 176 ms.", "at": 1]
    let draft: [String: Any] = ["text": "and then the docs", "at": 2]
    #expect(SessionSnippet.line(try row("idle", reply: reply, draft: draft)) == "Draft: and then the docs", "before the last thing said")
    #expect(SessionSnippet.line(try row("attention", reply: reply, limit: "Session limit · resets 12am", draft: draft)) == "Draft: and then the docs")
    #expect(SessionSnippet.line(try row("idle", reply: reply, draft: draft), open: true) == "Back to two queries and p95 176 ms.", "not on the row of the session on screen")
    #expect(SessionSnippet.line(try row("waiting", reply: reply, ask: ["kind": "command", "text": "Bash command\n./keys/rotate.sh"], draft: draft)) == "Wants to run ./keys/rotate.sh", "what it asks still leads")
    #expect(SessionSnippet.line(try row("idle", reply: reply, draft: ["text": "", "at": 3])) == "Back to two queries and p95 176 ms.")
    #expect(SessionSnippet.line(try row("idle", reply: reply, draft: ["text": "the list:", "at": 4])) == "Draft: the list…")
    #expect(try row("idle", draft: ["text": 7]).draft == nil, "a draft it can't read is left out, not the session")
    // The row draws the label in the accent only when the line is the draft.
    #expect(SessionSnippet.showsDraft(try row("idle", reply: reply, draft: draft)))
    #expect(!SessionSnippet.showsDraft(try row("idle", reply: reply, draft: draft), open: true))
    #expect(!SessionSnippet.showsDraft(try row("waiting", reply: reply, ask: ["kind": "command", "text": "Bash command\n./keys/rotate.sh"], draft: draft)))
    #expect(!SessionSnippet.showsDraft(try row("idle", reply: ["role": "assistant", "text": "Draft: the plan", "at": 5])), "a reply that happens to begin with the word isn't one")
}
