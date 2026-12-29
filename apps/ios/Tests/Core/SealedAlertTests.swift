import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// Alerts through the relay, on the phone: what the notification extension shows (`AlertWords`), and
// what the app takes from a quiet push (`QuietPush`) and from an alert nobody could open in time.

private let box = "https://box.tail.ts.net", desk = "https://desk.tail.ts.net"
private let boxSecret = PushBox.newSecret(), deskSecret = PushBox.newSecret()
private let signIns = [box: PushSignIn(sender: "a", secret: boxSecret), desk: PushSignIn(sender: "b", secret: deskSecret)]
private let accounts = [NotifiedAccount(origin: desk, hostname: "desk", peers: []), NotifiedAccount(origin: box, hostname: "box", peers: ["mac"])]
private let now = Date(timeIntervalSince1970: 1_800_000_000)

/// What Apple delivers for one a host sealed (`apps/server/server/pushBox.ts`, `apps/relay/src/apple.ts`).
private func pushed(_ inside: [String: Any], kind: PushBox.Kind = .alert, secret: Data = boxSecret, at: Date = now) throws -> [AnyHashable: Any] {
    let json = try JSONSerialization.data(withJSONObject: inside.merging(["v": 1, "at": at.timeIntervalSince1970]) { $1 })
    var plain = [UInt8(json.count >> 8), UInt8(json.count & 0xFF)] + [UInt8](json)
    plain += [UInt8](repeating: 0, count: 2048 - plain.count)
    let key = HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: secret), info: Data(PushBox.info.utf8), outputByteCount: 32)
    let sealed = try #require(try AES.GCM.seal(plain, using: key, authenticating: Data("ah-push/1/\(kind.rawValue)".utf8)).combined)
    return ["aps": ["alert": ["title": "Agent House", "body": "Something needs a look"], "sound": "default", "mutable-content": 1], "ah": ["v": 2, "box": Base64URL.encode(sealed)]]
}

/// A "needs you" alert as `apnsPayload` makes it.
private func waiting(_ change: (inout [String: Any], inout [String: Any]) -> Void = { _, _ in }) -> [String: Any] {
    var aps: [String: Any] = ["alert": ["title": "Rotate keys needs you", "body": "./rotate.sh"], "badge": 2, "sound": "default", "thread-id": "u1", "interruption-level": "time-sensitive", "category": "AH_APPROVAL"]
    var ah: [String: Any] = ["v": 1, "host": "box", "route": "u1", "event": "waiting", "waiting": 2, "prompt": "f00d"]
    change(&aps, &ah)
    return ["aps": aps, "ah": ah]
}

@Test func anOpenedAlertSaysWhatItsHostMeantAndIsAnsweredThere() throws {
    let words = try #require(AlertWords(pushed(waiting()), signIns: signIns, counts: [desk: 3, box: 7], now: now))
    #expect(words.title == "Rotate keys needs you" && words.body == "./rotate.sh")
    #expect(words.badge == 5, "this host's new count and the other's last one")
    #expect(words.origin == box && words.count == 2)
    #expect(words.thread == "u1" && words.category == "AH_APPROVAL" && words.timeSensitive && words.sound)
    // The box stays on it, and is what the app goes by.
    #expect(PushPayload(words.userInfo, pushed: true) { [:] } == nil)
    let payload = try #require(PushPayload(words.userInfo, pushed: true) { signIns })
    #expect(payload.link == .session(host: "box", uid: "u1") && payload.prompt == "f00d" && payload.origin == box)
    #expect(NotificationResponses.plan(payload, action: NotificationResponses.approveAction, reply: nil, accounts: accounts) == .answer(origin: box, key: "u1", approve: true, prompt: "f00d"))
}

@Test func aPrivateAlertLeavesNoWordsOfThePlaceholder() throws {
    let words = try #require(AlertWords(pushed(waiting { aps, _ in aps["alert"] = ["title": "A session needs you"]; aps["interruption-level"] = "active" }), signIns: signIns, counts: [:], now: now))
    #expect(words.title == "A session needs you" && words.body.isEmpty)
    #expect(!words.timeSensitive && words.badge == 2)
}

@Test func thePlaceholderStaysWhenThereIsNothingToGoBy() throws {
    let alert = try pushed(waiting())
    #expect(AlertWords(alert, signIns: [:], counts: [:], now: now) == nil, "not unlocked since the restart, or signed out")
    #expect(AlertWords(alert, signIns: [desk: signIns[desk]!], counts: [:], now: now) == nil, "another host's sign-in")
    #expect(AlertWords(alert, signIns: signIns, counts: [:], now: now + 3601) == nil, "over an hour old")
    #expect(AlertWords(alert, signIns: signIns, counts: [:], now: now + 3599) != nil)
    #expect(AlertWords(try pushed(waiting(), kind: .quiet), signIns: signIns, counts: [:], now: now) == nil, "a quiet one sent as an alert")
    #expect(AlertWords(waiting(), signIns: signIns, counts: [:], now: now) == nil, "not from the relay")
    #expect(AlertWords(try pushed(["aps": ["badge": 1]]), signIns: signIns, counts: [:], now: now) == nil)
}

@Test func anAlertOffersOnlyTheAppsOwnActions() throws {
    let words = try #require(AlertWords(pushed(waiting { aps, _ in aps["category"] = "SOMETHING" }), signIns: signIns, counts: [:], now: now))
    #expect(words.category.isEmpty)
}

@Test func aNewerAlertTakesThePlaceOfItsSessionsOldOne() throws {
    let words = try #require(AlertWords(pushed(waiting()), signIns: signIns, counts: [:], now: now))
    let info = { (origin: String, event: String) -> [AnyHashable: Any] in ["ah": ["v": 1, "host": "box", "route": "u1", "event": event, "origin": origin]] }
    let there: [AlertWords.Delivered] = try [
        .init(id: "old", thread: "u1", userInfo: info(box, "waiting")),
        .init(id: "done", thread: "u1", userInfo: info(box, "done")),
        .init(id: "other session", thread: "u2", userInfo: info(box, "waiting")),
        .init(id: "other host", thread: "u1", userInfo: info(desk, "waiting")),
        .init(id: "a note of the app's", thread: "u1", userInfo: info(box, "failed")),
        .init(id: "placeholder", thread: "", userInfo: pushed(waiting())),
    ]
    #expect(words.older.among(there) == ["old", "done"])
}

@Test func aTapOnAPlaceholderStillOpensItsSession() throws {
    let alert = try pushed(waiting(), at: now - 7200)
    let payload = try #require(PushPayload(alert, pushed: true) { signIns })
    #expect(NotificationResponses.plan(payload, action: NotificationResponses.defaultAction, reply: nil, accounts: accounts) == .open(.session(host: "box", uid: "u1"), origin: box))
    #expect(PushPayload(alert, pushed: true) { [:] } == nil)
    // A host's own push asks for no secret.
    #expect(PushPayload(waiting(), pushed: true) { Issue.record("read the secrets for nothing"); return [:] }?.event == "waiting")
}

@Test func anAlertIsAnsweredOnlyWhereItsBoxCameFrom() throws {
    // A host that names another one: its box opened with its own secret, so it stays with it.
    let payload = try #require(PushPayload(try pushed(waiting { _, ah in ah["origin"] = desk }), pushed: true) { signIns })
    #expect(payload.origin == box)
    let named = try #require(PushPayload(try pushed(waiting { _, ah in ah["host"] = "desk" }), pushed: true) { signIns })
    #expect(NotificationResponses.account(for: named, in: accounts)?.origin == box)
    #expect(NotificationResponses.account(for: named, in: [accounts[0]]) == nil, "signed out of it since")
}

@Test func whatAPushSaysOfItsOriginCountsForNothing() throws {
    let approve = { (payload: PushPayload) in NotificationResponses.plan(payload, action: NotificationResponses.approveAction, reply: nil, accounts: accounts) }
    // No box: the host it names, as ever, and not the account it claims.
    let bare = try #require(PushPayload(waiting { _, ah in ah["origin"] = desk }, pushed: true) { signIns })
    #expect(bare.origin == nil && approve(bare) == .answer(origin: box, key: "u1", approve: true, prompt: "f00d"))
    // A box that doesn't open, with words beside it as the extension leaves them: not read at all.
    var spoilt = try pushed(waiting(), secret: PushBox.newSecret())
    spoilt["ah"] = (spoilt["ah"] as? [String: Any])?.merging(["host": "desk", "route": "u9", "event": "waiting", "prompt": "beef", "origin": desk]) { $1 }
    #expect(PushPayload(spoilt, pushed: true) { signIns } == nil)
    // One that opens, with other words beside it: the box's.
    var beside = try pushed(waiting())
    beside["ah"] = (beside["ah"] as? [String: Any])?.merging(["host": "desk", "route": "u9", "event": "waiting", "prompt": "beef", "origin": desk]) { $1 }
    let opened = try #require(PushPayload(beside, pushed: true) { signIns })
    #expect(approve(opened) == .answer(origin: box, key: "u1", approve: true, prompt: "f00d"))
}

@Test func anUnsealedAlertForAHostWhoseAlertsComeSealedOpensAndAnswersNothing() throws {
    // The relay, or whoever has its key, with words and buttons of its own.
    let forged = try #require(PushPayload(waiting(), pushed: true) { signIns })
    let plan = { (payload: PushPayload, action: String, reply: String?) in
        NotificationResponses.plan(payload, action: action, reply: reply, accounts: accounts, relayed: RelayedHosts([box]))
    }
    let session = DeepLink.session(host: "box", uid: "u1")
    for (action, reply) in [(NotificationResponses.approveAction, nil), (NotificationResponses.denyAction, nil), (NotificationResponses.replyAction, "ship it")] {
        let planned = plan(forged, action, reply)
        #expect(planned == .openInstead(session, origin: box, .unsealed), "\(action)")
        #expect(NotificationResponses.failure(planned, error: nil, hostname: "box")?.title == "Nothing was sent", "\(action)")
    }
    #expect(plan(forged, NotificationResponses.defaultAction, nil) == .open(session, origin: box))
    // A machine reached through that host is asked through it, too.
    let peer = try #require(PushPayload(waiting { _, ah in ah["host"] = "mac" }, pushed: true) { signIns })
    #expect(plan(peer, NotificationResponses.approveAction, nil) == .openInstead(.session(host: "mac", uid: "u1"), origin: box, .unsealed))
    // Sealed, it's answered. So is the app's own, posted here while the relay can't be used.
    let sealed = try #require(PushPayload(try pushed(waiting()), pushed: true) { signIns })
    #expect(plan(sealed, NotificationResponses.approveAction, nil) == .answer(origin: box, key: "u1", approve: true, prompt: "f00d"))
    let own = try #require(PushPayload(PushPayload.userInfo(host: "box", route: "u1", event: "waiting", prompt: "f00d"), pushed: false) { signIns })
    #expect(plan(own, NotificationResponses.approveAction, nil) == .answer(origin: box, key: "u1", approve: true, prompt: "f00d"))
    // A host with an Apple key of its own: as before.
    let desks = try #require(PushPayload(waiting { _, ah in ah["host"] = "desk" }, pushed: true) { signIns })
    #expect(plan(desks, NotificationResponses.approveAction, nil) == .answer(origin: desk, key: "u1", approve: true, prompt: "f00d"))
    #expect(plan(desks, NotificationResponses.replyAction, "ship it") == .reply(origin: desk, key: "u1", text: "ship it", prompt: "f00d"))
}

@Test func onceOneHostIsOnTheRelayAnUnsealedAlertIsAnsweredOnlyByItsRequest() throws {
    // Signed in to both kinds: box through the relay, desk with an Apple key of its own. The relay could name desk.
    let desks = { (prompt: String?) in
        try #require(PushPayload(waiting { _, ah in ah["host"] = "desk"; ah["prompt"] = prompt }, pushed: true) { signIns })
    }
    let plan = { (payload: PushPayload, action: String, relayed: RelayedHosts) in
        NotificationResponses.plan(payload, action: action, reply: "ship it", accounts: accounts, relayed: relayed)
    }
    let unnamed = try desks(nil), named = try desks("f00d"), session = DeepLink.session(host: "desk", uid: "u1")
    for (action, approve) in [(NotificationResponses.approveAction, true), (NotificationResponses.denyAction, false)] {
        // Not being able to tell counts as one on the relay.
        for relayed in [RelayedHosts([box]), .unknown] {
            let planned = plan(unnamed, action, relayed)
            #expect(planned == .openInstead(session, origin: desk, relayed == .unknown ? .unsealed : .unnamed), "\(action)")
            let note = try #require(NotificationResponses.failure(planned, error: nil, hostname: "desk"))
            #expect(note.title == "Nothing was sent", "\(action)")
        }
        // Its host never seals: the note doesn't say it should have.
        #expect(NotificationResponses.failure(plan(unnamed, action, RelayedHosts([box])), error: nil, hostname: "desk")?.body.contains("sealed") == false)
        // With the request's id, its host decides.
        #expect(plan(named, action, RelayedHosts([box])) == .answer(origin: desk, key: "u1", approve: approve, prompt: "f00d"), "\(action)")
        // No host on the relay: nothing changes.
        #expect(plan(unnamed, action, .none) == .answer(origin: desk, key: "u1", approve: approve, prompt: nil), "\(action)")
        // The app's own, and one from a box, needn't name it.
        let own = try #require(PushPayload(PushPayload.userInfo(host: "desk", route: "u1", event: "waiting"), pushed: false) { signIns })
        #expect(plan(own, action, RelayedHosts([box])) == .answer(origin: desk, key: "u1", approve: approve, prompt: nil), "\(action)")
        let opened = try #require(PushPayload(try pushed(waiting { _, ah in ah["prompt"] = nil }), pushed: true) { signIns })
        #expect(plan(opened, action, RelayedHosts([box])) == .answer(origin: box, key: "u1", approve: approve, prompt: nil), "\(action)")
    }
    #expect(plan(unnamed, NotificationResponses.replyAction, RelayedHosts([box])) == .reply(origin: desk, key: "u1", text: "ship it"))
    #expect(plan(unnamed, NotificationResponses.defaultAction, RelayedHosts([box])) == .open(session, origin: desk))
}

@Test func whoseAlertsComeThroughTheRelayIsReadFromTheirTickets() throws {
    struct Shut: SecretStore {
        func data(for account: String) throws -> Data? { throw CancellationError() }
        func set(_ data: Data?, for account: String) throws { throw CancellationError() }
    }
    let kept = PushSignIns(store: MemorySecretStore())
    #expect(kept.relayed() == .none && !kept.relayed().any)
    try kept.set(PushSignIn(sender: "b", secret: deskSecret), origin: desk)
    #expect(!kept.relayed().any, "signed in, no ticket taken")
    try kept.set(PushSignIn(sender: "a", secret: boxSecret, sealed: .init(kid: "k1", at: now, token: Data())), origin: box)
    #expect(kept.relayed().any && kept.relayed().contains(box) && !kept.relayed().contains(desk))
    let shut = PushSignIns(store: Shut()).relayed()
    #expect(shut == .unknown && shut.any && shut.contains(desk))
}

@Test func aQuietPushTakesAnAlertDownOrOnlyCounts() throws {
    let resolved: [String: Any] = ["aps": ["content-available": 1], "ah": ["v": 1, "host": "box", "route": "u1", "event": "resolved", "waiting": 1]]
    let sealed = try #require(QuietPush(try pushed(resolved, kind: .quiet), signIns: signIns, accounts: accounts, now: now))
    #expect(sealed.origin == box && sealed.waiting == 1 && sealed.resolved == .session(host: "box", uid: "u1"))
    // As from a host with an Apple key of its own, today.
    #expect(QuietPush(resolved, signIns: [:], accounts: accounts, now: now) == sealed)
    let count = try #require(QuietPush(try pushed(["aps": ["badge": 4]], kind: .quiet, secret: deskSecret), signIns: signIns, accounts: accounts, now: now))
    #expect(count.origin == desk && count.waiting == 4 && count.resolved == nil)
    #expect(QuietPush(try pushed(resolved, kind: .quiet), signIns: signIns, accounts: accounts, now: now + 3601) == nil, "late: it may be waiting again")
    #expect(QuietPush(try pushed(resolved), signIns: signIns, accounts: accounts, now: now) == nil, "an alert sent as a quiet one")
    var relayed = signIns
    relayed[box]?.sealed = .init(kid: "k1", at: now, token: Data())
    #expect(QuietPush(resolved, signIns: relayed, accounts: accounts, now: now) == nil, "unsealed, for a host whose pushes come sealed")
    #expect(QuietPush(["aps": ["content-available": 1]], signIns: signIns, accounts: accounts, now: now) == nil)
}

@Test func eachHostsLastCountIsKeptForTheBadge() throws {
    let counts = PushCounts(store: MemorySecretStore())
    #expect(counts.all().isEmpty)
    try counts.save([box: 2, desk: 1])
    #expect(counts.all() == [box: 2, desk: 1])
    #expect(BadgeLedger(counts.all()).total == 3, "what the app starts from")
    try counts.save([:])
    #expect(counts.all().isEmpty)
}
