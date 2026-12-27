import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

private typealias Nudge = SceneModel.Nudge
private func nudge(_ id: Int, _ key: String, _ kind: Nudge.Kind = .finished) -> Nudge { Nudge(id: id, key: key, title: key, agent: "claude", kind: kind) }
private let start = Date(timeIntervalSince1970: 1_000_000)

@Test func whatNeedsYouIsInFrontAndIsNeverPushedOutByWhatFinished() {
    var pile = NudgePile()
    pile.add([nudge(1, "asks", .needsYou)], at: start)
    for id in 2...6 { pile.add([nudge(id, "done\(id)")], at: start) }
    #expect(pile.cards.map(\.key) == ["asks", "done6", "done5"], "then the newest first, three at most")
    pile.add([nudge(7, "asks too", .needsYou)], at: start)
    #expect(pile.cards.map(\.key) == ["asks too", "asks", "done6"])
    #expect([NudgePile.needing(1), NudgePile.needing(2), NudgePile.finished(3)] == ["1 needs you", "2 need you", "3 finished"])
}

@Test func theWordsCountAllItStandsFor() {
    var pile = NudgePile()
    pile.add((1...5).map { nudge($0, "done\($0)") }, at: start)
    #expect(pile.cards.count == 3 && pile.more == 2)
    #expect(pile.words == "5 finished" && NudgePile.more(pile.more) == "2 more in the Inbox")
    pile.add([nudge(6, "done1", .needsYou)], at: start)
    #expect(pile.words == "1 needs you, 4 finished", "a session counts once")
    // The one that's put away leaves its room to one of the others.
    pile.fan()
    pile.putAway(pile.cards[1], at: start.addingTimeInterval(1))
    #expect(pile.cards.map(\.key) == ["done1", "done4", "done3"] && pile.more == 1)
    pile.fold(at: start)
    pile.putAway(pile.cards[0], at: start.addingTimeInterval(1))
    #expect(pile.nudges.isEmpty, "folded, all of them go, with a card or without")
}

@Test func whatHasOnlyJustComeIsNotPutAwayWithTheRest() {
    var pile = NudgePile()
    pile.add([nudge(1, "a"), nudge(2, "b")], at: start)
    let reached = start.addingTimeInterval(10)
    pile.add([nudge(3, "asks", .needsYou)], at: reached.addingTimeInterval(-0.3))
    pile.putAway(pile.cards[0], at: reached)
    #expect(pile.nudges.map(\.key) == ["asks"], "it landed as you reached for the cross")
    pile.putAway(pile.cards[0], at: reached.addingTimeInterval(0.2))
    #expect(pile.nudges.isEmpty)
    // A session that says something else is new again.
    pile.add([nudge(4, "a"), nudge(5, "b")], at: start)
    pile.add([nudge(6, "a", .needsYou)], at: reached)
    pile.putAway(pile.cards[0], at: reached.addingTimeInterval(0.1))
    #expect(pile.nudges.map(\.key) == ["a"])
    // Fanned, the cross under the finger isn't another card's when one above has just gone by itself.
    pile.add([nudge(7, "b"), nudge(8, "c")], at: reached)
    pile.fan()
    pile.remove(at: reached.addingTimeInterval(5)) { $0.key == "a" }
    pile.putAway(pile.cards[0], at: reached.addingTimeInterval(5.2))
    #expect(pile.nudges.count == 2)
    pile.putAway(pile.cards[0], at: reached.addingTimeInterval(5.5))
    #expect(pile.nudges.count == 1)
}

@Test func fannedNothingChangesPlaceTillItsFoldedAgain() {
    var pile = NudgePile()
    pile.add([nudge(1, "a"), nudge(2, "b"), nudge(3, "c")], at: start)
    #expect(pile.nudges.map(\.key) == ["c", "b", "a"])
    pile.fan()
    pile.add([nudge(4, "asks", .needsYou)], at: start)
    #expect(pile.nudges.map(\.key) == ["c", "b", "a", "asks"], "it joins below")
    #expect(pile.cards.map(\.key) == ["c", "b", "a"] && pile.more == 1)
    pile.add([nudge(5, "b", .needsYou)], at: start)
    #expect(pile.nudges.map(\.key) == ["c", "b", "a", "asks"], "said again, a session's card stays where it is")
    #expect(pile.nudges[1].kind == .needsYou)
    #expect(pile.takesPress(at: start), "nothing moved")
    pile.fold(at: start)
    #expect(pile.nudges.map(\.key) == ["b", "asks", "c", "a"])
}

@Test func aPressIsForTheCardThatWasReadThere() {
    var pile = NudgePile()
    pile.add([nudge(1, "a")], at: start)
    #expect(pile.takesPress(at: start), "the first one: as ever")
    pile.add([nudge(2, "b")], at: start)
    #expect(!pile.takesPress(at: start.addingTimeInterval(0.39)))
    #expect(pile.takesPress(at: start.addingTimeInterval(0.41)))
    #expect(!pile.takesPress(at: start.addingTimeInterval(0.6), pressed: 0.3), "the finger was down before, however late it lifts")
    #expect(!pile.takesPress(at: start.addingTimeInterval(0.6), pressed: 2))
    #expect(pile.takesPress(at: start.addingTimeInterval(0.9), pressed: 0.3))
    // One that goes behind the front one changes nothing under the finger.
    let later = start.addingTimeInterval(5)
    pile.remove(at: later) { $0.key == "a" }
    #expect(pile.takesPress(at: later))
    // Fanned, those below move up when one is answered elsewhere; put away by you, that was your doing.
    pile.add([nudge(3, "c"), nudge(4, "d")], at: start)
    pile.fan()
    pile.remove { $0.key == "d" }
    #expect(pile.takesPress(at: later))
    pile.add([nudge(5, "e")], at: later)
    pile.remove(at: later) { $0.key == "c" }
    #expect(!pile.takesPress(at: later.addingTimeInterval(0.1)))
}

@Test func theLastOneLeftIsNoListAnyMore() {
    var pile = NudgePile()
    pile.add([nudge(1, "a")], at: start)
    pile.fan()
    #expect(!pile.isFanned, "one has nothing to fan out")
    pile.add([nudge(2, "b")], at: start)
    pile.fan()
    #expect(pile.isFanned)
    pile.remove { $0.key == "a" }
    #expect(!pile.isFanned && pile.nudges.count == 1)
}

@MainActor
@Test func theTimeStandsStillWhileItsHeld() async {
    let clock = HeldClock(), countdown = Countdown(clock: clock), whole = Duration.seconds(6)
    func run(said: Int) async -> Task<Bool, Never> {
        let task = Task { await countdown.run(for: whole, said: said, held: false) }
        await clock.someoneWaits()
        return task
    }
    // Part of its time gone, then held for longer than all of it.
    let first = await run(said: 1)
    clock.advance(by: .seconds(2))
    first.cancel()
    #expect(await first.value == false)
    #expect(countdown.left == .seconds(4))
    #expect(await countdown.run(for: whole, said: 1, held: true) == false, "held, its time is never up")
    clock.advance(by: .seconds(60))
    #expect(await countdown.run(for: whole, said: 1, held: true) == false)
    #expect(countdown.left == .seconds(4), "it stood still")
    let onwards = await run(said: 1)
    clock.advance(by: .milliseconds(3999))
    #expect(clock.waiting == 1, "not before its end")
    clock.advance(by: .milliseconds(1))
    #expect(await onwards.value, "and goes on to its end")
    // Another one: the whole time again.
    let anew = await run(said: 2)
    clock.advance(by: .milliseconds(5999))
    #expect(clock.waiting == 1)
    clock.advance(by: .milliseconds(1))
    #expect(await anew.value)
}

/// A busy device wakes it late: all its time is gone as a finger takes hold. It stays under the finger, and goes as that lets go.
@MainActor
@Test func aTimeThatRanOutUnnoticedIsUpAsTheFingerLetsGo() async {
    let clock = HeldClock(), countdown = Countdown(clock: clock), whole = Duration.seconds(6)
    let late = Task { await countdown.run(for: whole, said: 1, held: false) }
    await clock.someoneWaits()
    clock.advance(by: .seconds(9), waking: false)
    late.cancel()
    #expect(await late.value == false)
    #expect(countdown.left == .zero, "never less than none")
    #expect(await countdown.run(for: whole, said: 1, held: true) == false)
    #expect(await countdown.run(for: whole, said: 1, held: false))
}

/// A window with nothing in it yet.
@MainActor
private func emptyScene() throws -> SceneModel {
    let services = AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(), transport: URLSessionTransport(),
        device: DeviceDescriptor(name: "iPhone", client: DeviceDescriptor.newClientID()), allowLoopback: true
    )
    return SceneModel(sceneID: "pile", app: AppModel(services: services))
}

/// Each of them starts to wait for you.
@MainActor
private func ask(_ keys: [String], in scene: SceneModel) throws {
    for status in ["busy", "waiting"] {
        scene.notice(try keys.map { key in
            let object: [String: Any] = ["id": "%\(key)", "uid": key, "name": key, "title": key, "statusSource": "hook", "project": "orbit", "projectPath": "/p/orbit", "status": status, "command": "node", "agent": "claude"]
            return SessionRow(key: key, host: "studio", isLocal: true, dto: try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: object)))
        })
    }
    #expect(scene.nudges.count == keys.count)
}

/// The cross and the swipe put the whole pile away, one card's when it's fanned out; nothing is said of it.
@MainActor
@Test func puttingNoticesAwaySaysNothing() throws {
    let scene = try emptyScene()
    func three() throws { try ask(["a", "b", "c"], in: scene) }
    try three()
    scene.dismissNudge(scene.nudges[0])
    #expect(scene.nudges.count == 3, "they have only just come")
    let later = Date().addingTimeInterval(1)
    scene.dismissNudge(scene.nudges[0], at: later)
    #expect(scene.nudges.isEmpty && scene.toasts.isEmpty)
    try three()
    scene.fanNudges()
    let middle = scene.nudges[1]
    scene.dismissNudge(middle, at: later.addingTimeInterval(1))
    #expect(scene.nudges.count == 2 && !scene.nudges.contains(middle) && scene.toasts.isEmpty)
}

/// "2 more in the Inbox" goes there, and the pile doesn't lie over the page you asked for.
@MainActor
@Test func theInboxIsNotCoveredByTheNoticesThatLedThere() throws {
    let scene = try emptyScene()
    scene.show(.review(ReviewRoute()))
    try ask(["a", "b", "c", "d", "e"], in: scene)
    scene.fanNudges()
    #expect(scene.pile.more == 2)
    scene.openNudgesInbox()
    #expect(scene.route == .inbox)
    #expect(scene.nudges.isEmpty && !scene.pile.isFanned && scene.toasts.isEmpty)
}

@MainActor
private func team(_ words: [(key: String, status: String, by: [String: Any]?)], host: String = "studio") throws -> [SessionRow] {
    try words.map { item in
        var object: [String: Any] = ["id": "%\(item.key)", "uid": item.key, "name": item.key, "title": item.key, "statusSource": "hook", "project": "orbit", "projectPath": "/p/orbit", "status": item.status, "command": "node", "agent": "claude"]
        object["supervision"] = item.by
        return SessionRow(key: item.key, host: host, isLocal: true, dto: try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: object)))
    }
}

/// A worker that finishes is its supervisor's to hear: no notice and not counted. Everyone else's
/// is told, and so is a worker's that needs you, or whose supervisor is gone or has it unmuted.
@MainActor
@Test func aWorkersFinishIsItsSupervisorsToHear() throws {
    let start = Date()
    let muted: [String: Any] = ["role": "worker", "managedBy": "chief", "muteAlerts": true]
    func told(_ sessions: [(key: String, status: String, by: [String: Any]?)], away: Bool = false) throws -> [String] {
        let scene = try emptyScene()
        if away { scene.leftFront(at: start) }
        scene.notice(try team(sessions.map { ($0.key, "busy", $0.by) }), at: start)
        let ended = try team(sessions)
        scene.notice(ended, at: start.addingTimeInterval(1))
        scene.notice(ended, at: start.addingTimeInterval(31))
        if away { scene.backInFront(since: start, told: []) }
        #expect(scene.pile.needing + scene.pile.finished == scene.nudges.count)
        return scene.nudges.map(\.key).sorted()
    }
    let chief = (key: "chief", status: "attention", by: ["role": "chief"] as [String: Any]?)
    for away in [false, true] {
        #expect(try told([("worker", "attention", muted), chief, ("alone", "attention", nil)], away: away) == ["alone", "chief"])
        #expect(try told([("worker", "waiting", muted), chief], away: away) == ["chief", "worker"], "that it needs you is told")
        #expect(try told([("worker", "attention", muted)], away: away) == ["worker"], "its supervisor is gone")
    }
    var unmuted = muted
    unmuted["muteAlerts"] = false
    #expect(try told([("worker", "attention", unmuted), chief]) == ["chief", "worker"], "unmuted, as the host's push tells it too")
    #expect(try told([("worker", "attention", ["muteAlerts": true]), chief]) == ["chief", "worker"], "it has no supervisor")
    let elsewhere = try team([chief], host: "atlas")
    #expect(!(try team([("worker", "attention", muted)])[0].finishIsSupervisors(among: elsewhere)), "another computer's session isn't its supervisor")
}

/// Nor does the app alert for it in the background, where it gets no push from the host.
@Test @MainActor func aWorkersFinishIsNoAlertOfTheAppsOwn() throws {
    let start = Date()
    let muted: [String: Any] = ["role": "worker", "managedBy": "chief", "muteAlerts": true]
    func alerts(_ sessions: [(key: String, status: String, by: [String: Any]?)]) throws -> [String] {
        var watcher = AlertWatcher()
        _ = watcher.observe(origin: "h", rows: try team(sessions.map { ($0.key, "busy", $0.by) }), now: start)
        let ended = try team(sessions)
        let first = watcher.observe(origin: "h", rows: ended, now: start.addingTimeInterval(1))
        return (first + watcher.observe(origin: "h", rows: ended, now: start.addingTimeInterval(31))).map(\.title).sorted()
    }
    let chief = (key: "chief", status: "attention", by: ["role": "chief"] as [String: Any]?)
    #expect(try alerts([("worker", "attention", muted), chief, ("alone", "attention", nil)]) == ["alone finished", "chief finished"])
    #expect(try alerts([("worker", "waiting", muted), chief]) == ["chief finished", "worker needs you"])
    #expect(try alerts([("worker", "attention", muted)]) == ["worker finished"], "its supervisor is gone")
    var unmuted = muted
    unmuted["muteAlerts"] = false
    #expect(try alerts([("worker", "attention", unmuted), chief]) == ["chief finished", "worker finished"])
}
