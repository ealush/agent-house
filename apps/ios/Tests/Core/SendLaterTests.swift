import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// Send Later: the quick times and the job they make (`apps/server/web/sendLater.ts` says the same).

private func cal() -> Calendar {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = TimeZone(identifier: "UTC")!
    return c
}
private func date(_ s: String) -> Date { ISO8601DateFormatter().date(from: s)! }

@Test func thisEveningIsOfferedOnlyBeforeFive() {
    #expect(SendLater.choices(now: date("2026-12-02T10:00:00Z"), calendar: cal()).map(\.id) == ["hour", "evening", "tomorrow"])
    #expect(SendLater.choices(now: date("2026-12-02T18:30:00Z"), calendar: cal()).map(\.id) == ["hour", "tomorrow"])
}

@Test func fridayOnOffersMondayMorningAtNine() {
    for day in ["2026-12-04T20:00:00Z", "2026-12-05T10:00:00Z", "2026-12-06T10:00:00Z"] {
        let monday = SendLater.choices(now: date(day), calendar: cal()).first { $0.id == "monday" }
        #expect(monday != nil, "\(day)")
        #expect(cal().component(.weekday, from: monday!.at) == 2)
        #expect(cal().component(.hour, from: monday!.at) == 9)
    }
    #expect(SendLater.choices(now: date("2026-12-02T10:00:00Z"), calendar: cal()).contains { $0.id == "monday" } == false)
}

@Test func theJobIsASendDoneOnceDelivered() throws {
    let at = date("2026-12-03T09:00:00Z")
    let d = SendLater.draft(uid: "u1", title: "Fix", text: "\n  Rerun the checks\nthanks", at: at)
    let request = d.request()
    #expect(request.name == "Send to Fix: Rerun the checks")
    #expect(request.trigger == .at(at.timeIntervalSince1970))
    #expect(request.policy?.until == "delivered")
    #expect(d.missing == nil)
}
