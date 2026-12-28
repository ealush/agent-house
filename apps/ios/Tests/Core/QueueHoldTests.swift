import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// Why a queue isn't going in (`queueHeld`, `server/queue.ts`): decoded where the host sends it,
// nil from one before it, and said on the queue's line as the web says it (`web/queueHeld.ts`).

private func window(_ extra: String) throws -> SessionDTO {
    let json = #"{"api":\#(HubStateDTO.supportedAPIVersion),"hostname":"desk","windows":[{"id":"@1","uid":"u1","name":"w","statusSource":"hook","project":"p","projectPath":"/p","status":"idle","queued":3\#(extra)}],"features":{"queueHeld":1}}"#
    return try #require(try JSONDecoder().decode(HubStateDTO.self, from: Data(json.utf8)).windows.first)
}

@Test func queueHeldDecodesAndAnOlderHostSendsNone() throws {
    #expect(try window(#","queueHeld":{"reason":"agent-gone","since":1795800000}"#).queueHeld == .init(reason: "agent-gone", since: 1_795_800_000))
    #expect(try window("").queueHeld == nil)
    #expect(try window(#","queueHeld":null"#).queueHeld == nil)
    // One this build can't read leaves the field out, never the session.
    #expect(try window(#","queueHeld":{"reason":7}"#).queueHeld == nil)
}

@Test func theQueueLineSaysWhatItWaitsForAndHowLong() {
    let now = Date(timeIntervalSince1970: 10_000)
    func line(_ reason: String, _ age: Double, theirs: Bool = false) -> String {
        QueueHold.line(.init(reason: reason, since: 10_000 - age), theirs: theirs, now: now)
    }
    #expect(line("working", 30) == "Sent one by one when this turn ends")
    #expect(line("working", 30, theirs: true) == "Sent when this turn ends")
    #expect(line("prompt", 600) == "Waited 10 min · Sent once you answer it")
    #expect(line("agent-gone", 7200) == "Waited 2 h · Its agent isn’t running: resume it to send")
    #expect(line("box", 10_000, theirs: true) == "Waited 2 h · Sent once the text in its terminal’s box is sent or cleared")
    #expect(line("covered", 700) == "Waited 11 min · Close what’s open in its terminal (Esc), then it goes")
    #expect(line("unread", 20) == "ah can’t read its terminal yet: sent within a minute")
    #expect(line("terminal", 700) == "Waited 11 min · Its terminal may be asking something: look there")
    #expect(line("limit", 7200) == "Waited 2 h · Sent once its usage limit resets")
    #expect(line("something-new", 0) == "Sent one by one when this turn ends")
    #expect(QueueHold.waited(3 * 86_400) == "3 d")
}
