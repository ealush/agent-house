import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// What a host may write into a Live Activity by itself, while "Hide what it says on the lock screen" is on: nothing,
// whatever else is switched, and from the moment it's switched (`ActivityPushes`).

/// A host as `server/apns.ts` is: it writes words into every activity whose token it has.
@MainActor
private final class Host {
    enum Way { case hears, away, hearsButItsAnswerIsLost, noAppleKey }
    var way = Way.hears
    private(set) var has: [String: String] = [:]
    private(set) var asked: [String] = []
    /// Held till let go: a request on its way.
    var slow = false

    func tell(_ name: ActivityPushes.Name, _ token: String?) async throws {
        while slow { await Task.yield() }
        asked.append("\(token == nil ? "stop" : "take") \(name.uid)")
        if way == .away { throw APIError.transport("offline") }
        if way == .noAppleKey, token != nil { throw APIError.conflict("APNs is not configured on this host") }
        has[name.uid] = token
        if way == .hearsButItsAnswerIsLost { throw APIError.transport("timed out") }
    }
}

@MainActor
private struct Phone {
    let host = Host(), pushes: ActivityPushes
    init() { pushes = ActivityPushes { [host] in try await host.tell($0, $1) } }

    func name(_ uid: String) -> ActivityPushes.Name { .init(origin: "https://box.example", uid: uid) }
    func hide(_ on: Bool, alerts: Bool = true, muted: Bool = false) {
        var preferences = DevicePreferences.Notifications()
        preferences.enabled = alerts
        preferences.privatePreview = on
        preferences.mutedHosts = muted ? ["https://box.example"] : []
        pushes.follow(preferences)
    }
    func settled() async throws {
        for _ in 0..<10_000 where !pushes.isIdle { await Task.yield() }
        try #require(pushes.isIdle)
    }
}

/// Alerts off, or this host muted: it has no registration then that would tell it what's hidden.
@MainActor
@Test(arguments: [(true, false), (false, false), (true, true), (false, true)])
func aHostGetsNoLiveActivityWhileWhatItSaysIsHidden(alerts: Bool, muted: Bool) async throws {
    let phone = Phone()
    phone.hide(true, alerts: alerts, muted: muted)
    phone.pushes.offer(phone.name("a"), token: "t1")
    try await phone.settled()
    #expect(phone.host.asked.isEmpty && phone.host.has.isEmpty && phone.pushes.taken.isEmpty)
    // Shown again: the next one is the host's to move, as ever.
    phone.hide(false, alerts: alerts, muted: muted)
    phone.pushes.offer(phone.name("b"), token: "t2")
    try await phone.settled()
    #expect(phone.host.has == ["b": "t2"] && phone.pushes.taken == [phone.name("b")])
}

@MainActor
@Test(arguments: [(true, false), (false, false), (true, true), (false, true)])
func hiddenWhileOneRunsItsHostIsToldToLeaveIt(alerts: Bool, muted: Bool) async throws {
    let phone = Phone()
    phone.hide(false, alerts: alerts, muted: muted)
    for uid in ["a", "b"] { phone.pushes.offer(phone.name(uid), token: "t-\(uid)") }
    try await phone.settled()
    #expect(phone.host.has.count == 2)
    phone.hide(true, alerts: alerts, muted: muted)
    #expect(phone.pushes.taken.isEmpty, "at once, not when the host has heard")
    try await phone.settled()
    #expect(phone.host.has.isEmpty)
    // iOS gives it another token meanwhile.
    phone.pushes.offer(phone.name("a"), token: "t3")
    phone.pushes.again()
    try await phone.settled()
    #expect(phone.host.has.isEmpty && phone.host.asked.count == 4, "heard: not said again")
}

@MainActor
@Test func aHostOutOfReachAtTheSwitchIsToldAgainTillItHears() async throws {
    let phone = Phone(), a = phone.name("a")
    phone.pushes.offer(a, token: "t1")
    try await phone.settled()
    phone.host.way = .away
    phone.hide(true)
    try await phone.settled()
    phone.pushes.again()
    try await phone.settled()
    #expect(phone.host.has == ["a": "t1"] && phone.host.asked == ["take a", "stop a", "stop a"])
    phone.host.way = .hears
    phone.pushes.again()
    try await phone.settled()
    phone.pushes.again()
    try await phone.settled()
    #expect(phone.host.has.isEmpty && phone.host.asked.count == 4)
    // After eight hours the host has dropped it by itself.
    let late = Phone()
    late.pushes.offer(a, token: "t1")
    try await late.settled()
    late.host.way = .away
    late.hide(true)
    try await late.settled()
    late.pushes.again(now: Date(timeIntervalSinceNow: ActivityPushes.forgottenAfter + 60))
    late.pushes.again()
    try await late.settled()
    #expect(late.host.asked == ["take a", "stop a"])
}

@MainActor
@Test func aTokenOnItsWayOrWithItsAnswerLostIsTakenBackToo() async throws {
    // Switched while the token is on its way.
    let phone = Phone()
    phone.host.slow = true
    phone.pushes.offer(phone.name("a"), token: "t1")
    for _ in 0..<20 { await Task.yield() }
    phone.hide(true)
    phone.host.slow = false
    try await phone.settled()
    #expect(phone.host.has.isEmpty && phone.host.asked == ["take a", "stop a"] && phone.pushes.taken.isEmpty)
    // The host has it, and the app never heard so.
    let lost = Phone()
    lost.host.way = .hearsButItsAnswerIsLost
    lost.pushes.offer(lost.name("a"), token: "t1")
    try await lost.settled()
    #expect(lost.host.has == ["a": "t1"] && lost.pushes.taken.isEmpty)
    lost.host.way = .hears
    lost.hide(true)
    try await lost.settled()
    #expect(lost.host.has.isEmpty)
    // One that refused it has nothing to leave.
    let none = Phone()
    none.host.way = .noAppleKey
    none.pushes.offer(none.name("a"), token: "t1")
    try await none.settled()
    none.hide(true)
    try await none.settled()
    #expect(none.host.asked == ["take a"] && none.pushes.taken.isEmpty)
}

@MainActor
@Test func oneThatEndedOrWasLeftFromBeforeIsTakenBack() async throws {
    let phone = Phone()
    phone.pushes.stop(phone.name("never given"))
    try await phone.settled()
    #expect(phone.host.asked.isEmpty)
    phone.pushes.stop(phone.name("from before"), always: true)
    phone.pushes.offer(phone.name("a"), token: "t1")
    try await phone.settled()
    phone.pushes.stop(phone.name("a"))
    // You wrote to it once more before the host had heard.
    phone.pushes.offer(phone.name("a"), token: "t2")
    try await phone.settled()
    #expect(phone.host.has == ["a": "t2"] && phone.pushes.taken == [phone.name("a")])
    #expect(phone.host.asked.contains("stop from before"))
}

@Test func anActivityThatGoesOnHiddenKeepsItsPlaceAndNoWords() {
    let said = SessionActivityState(phase: .waiting, detail: "Run ./rotate.sh?", answerable: true, whole: true, since: 12, prompt: "f00d", queued: 2)
    #expect(SessionActivityRules.wordless(said) == .init(phase: .waiting, detail: nil, answerable: false, since: 12, queued: 2))
}
