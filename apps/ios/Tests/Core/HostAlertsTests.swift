import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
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

// Which way a host alerts this device, and keeping the relay's way in step (`HostAlerts`,
// `RelayAlerts`): against hosts that answer as `apps/server/server/api/push.ts` does.

/// The relay's two keys, with the halves only the relay has.
private struct RelayPair {
    let current = P256.KeyAgreement.PrivateKey(), next = P256.KeyAgreement.PrivateKey()
    var keys: [PushTicket.RelayKey] {
        [.init(kid: "k1", publicKey: current.publicKey.x963Representation), .init(kid: "k2", publicKey: next.publicKey.x963Representation)]
    }

    struct Inside: Decodable, Equatable { let token, env, sender: String }
    func open(_ ticket: String) throws -> (kid: String, inside: Inside) {
        let parts = ticket.split(separator: ".").map(String.init)
        let sealed = try #require(Base64URL.decode(parts[2]))
        var recipient = try HPKE.Recipient(privateKey: parts[1] == "k1" ? current : next, ciphersuite: .P256_SHA256_AES_GCM_256, info: Data(PushTicket.info.utf8), encapsulatedKey: Data(sealed.prefix(65)))
        return (parts[1], try JSONDecoder().decode(Inside.self, from: recipient.open(Data(sealed.dropFirst(65)), authenticating: Data(parts[1].utf8))))
    }
}

/// A host: with an Apple key of its own, with a relay, or from before there were relays.
private final class FakeHost: HTTPTransport, @unchecked Sendable {
    enum Kind { case appleKey, relay, older }
    private let lock = NSLock()
    private var _kind: Kind
    private var _asked: [String] = []
    private var _registration: [String: Any]?
    private var _puts: [RelayRegistration] = []
    private var _apple: [String: Any]?
    private var _sender = "sender-1"
    private var _offline = false
    private var _bearer: String?

    init(_ kind: Kind) { _kind = kind }

    var kind: Kind { get { lock.withLock { _kind } } set { lock.withLock { _kind = newValue } } }
    var sender: String { get { lock.withLock { _sender } } set { lock.withLock { _sender = newValue } } }
    var offline: Bool { get { lock.withLock { _offline } } set { lock.withLock { _offline = newValue } } }
    var puts: [RelayRegistration] { lock.withLock { _puts } }
    /// What the last request carried.
    var bearer: String? { lock.withLock { _bearer } }
    var appleToken: String? { lock.withLock { _apple?["token"] as? String } }
    var relayIsOn: Bool { lock.withLock { _registration != nil } }
    /// What it was asked since the last look.
    func asked() -> [String] { lock.withLock { defer { _asked = [] }; return _asked } }
    /// A send the relay refused, and why.
    func stop(_ why: String) { lock.withLock { _registration?["stopped"] = why } }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        try lock.withLock {
            if _offline { throw URLError(.notConnectedToInternet) }
            let what = "\(request.httpMethod ?? "GET") \(request.url!.path)"
            _asked.append(what)
            _bearer = request.value(forHTTPHeaderField: "Authorization")
            let body = request.httpBody ?? Data()
            var status = 200
            var answer: [String: Any] = [:]
            let json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
            switch what {
            case "GET /api/push/relay", "PUT /api/push/relay":
                if _kind == .older { status = 404; answer = ["error": "not found"]; break }
                if what.hasPrefix("PUT") {
                    if _kind != .relay { status = 409; answer = ["error": "No relay"]; break }
                    _puts.append(try JSONDecoder().decode(RelayRegistration.self, from: body))
                    _registration = ["events": json["events"]!, "preview": json["preview"]!, "at": 1, "stopped": NSNull()]
                }
                let relay = _kind == .relay
                answer = ["configured": relay, "sender": relay ? _sender as Any : NSNull(), "registration": relay ? _registration as Any? ?? NSNull() : NSNull()]
            case "POST /api/push/relay/test":
                answer = ["outcome": _registration?["stopped"] as? String ?? "sent"]
            case "DELETE /api/push/relay":
                _registration = nil
                answer = ["ok": true]
            case "PUT /api/push/apns", "GET /api/push/apns", "DELETE /api/push/apns":
                if what.hasPrefix("PUT") {
                    if _kind == .relay { status = 409; answer = ["error": "No APNs key"]; break }
                    _apple = json
                }
                if what.hasPrefix("DELETE") { _apple = nil }
                let registration: Any = _apple.map { ["environment": $0["environment"]!, "events": $0["events"]!, "preview": $0["preview"]!, "at": 1] } ?? NSNull()
                answer = ["configured": _kind != .relay, "registration": registration]
            default: answer = ["ok": true]
            }
            return (try JSONSerialization.data(withJSONObject: answer), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
        }
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.notConnectedToInternet) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

private let token = Data(repeating: 0xAB, count: 32)
private let day: TimeInterval = 24 * 3600
private let start = Date(timeIntervalSince1970: 1_800_000_000)

private func wants(_ change: (inout DevicePreferences.Notifications) -> Void = { _ in }) -> DevicePreferences.Notifications {
    var wants = DevicePreferences.Notifications()
    wants.enabled = true
    wants.whileClosed = true
    change(&wants)
    return wants
}

/// This device's side of one host.
@MainActor
private struct Device {
    let host: FakeHost
    let relay = RelayPair()
    var signIns = PushSignIns(store: MemorySecretStore())
    var origin = "https://box.tail.ts.net"
    var keys: [PushTicket.RelayKey]?

    func register(_ preferences: DevicePreferences.Notifications = wants(), token: Data = token, environment: String = "production", announced: Bool = true, askedAgain: Bool = false, at now: Date = start) async -> HostAlerts.Outcome {
        let api = APIClient(origin: URL(string: origin)!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c"))
        return await HostAlerts(relay: RelayAlerts(api: api, origin: origin, signIns: signIns, keys: keys ?? relay.keys))
            .register(token: token, environment: environment, preferences: preferences, announced: announced, askedAgain: askedAgain, now: now)
    }
    var signIn: PushSignIn? { get throws { try signIns.all()[origin] } }
}

@MainActor
@Test func theFirstLaunchAfterAnUpdateKeepsAHostsOwnAppleKeyAndTurnsOnTheRelaysBesideIt() async throws {
    let store = PushSignIns(store: MemorySecretStore())
    let own = Device(host: FakeHost(.appleKey), signIns: store, origin: "https://desk.tail.ts.net")
    let far = Device(host: FakeHost(.relay), signIns: store)
    // As the app starts, before either host's state is in: the Apple key's way works at once.
    #expect(await own.register(announced: false) == .init(delivers: true))
    #expect(own.host.asked() == ["PUT /api/push/apns"], "asked nothing it wasn't asked before the update")
    #expect(await far.register(announced: false).delivers == false)
    #expect(far.host.asked() == ["PUT /api/push/apns"])
    // Then both say they know the feature.
    #expect(await own.register() == .init(delivers: true))
    #expect(own.host.asked() == ["GET /api/push/relay", "PUT /api/push/apns"])
    #expect(own.host.appleToken == String(repeating: "ab", count: 32))
    #expect(await far.register() == .init(delivers: true, relay: .on))
    #expect(far.host.asked() == ["GET /api/push/relay", "PUT /api/push/relay"], "the one way it has, not both")
    #expect(far.host.appleToken == nil)
    // Only the relay's host has a secret, and the token it carries is sealed for it alone.
    #expect(try Array(store.all().keys) == [far.origin])
    let put = try #require(far.host.puts.first)
    let ticket = try far.relay.open(put.ticket)
    #expect(ticket.kid == "k1" && ticket.inside == .init(token: String(repeating: "ab", count: 32), env: "production", sender: "sender-1"))
    let kept = try #require(try far.signIn)
    #expect(put.secret == Base64URL.encode(kept.secret))
    #expect(put.events == .init(waiting: true, done: false) && put.preview == "full")
}

@MainActor
@Test func aBuildWithoutTheRelaysKeysAsksNoHostAboutIt() async throws {
    // As the Mac app is.
    let phone = Device(host: FakeHost(.relay), keys: [])
    #expect(await phone.register().relay == nil)
    #expect(phone.host.asked() == ["PUT /api/push/apns"])
    #expect(try phone.signIns.all().isEmpty)
}

#if !targetEnvironment(macCatalyst)
@Test func theAppHasTheRelaysTwoKeysAndCanSealToEach() throws {
    let keys = PushTicket.RelayKey.builtIn
    #expect(keys.map(\.kid) == ["k1", "k2"], "the one in use first")
    #expect(Set(keys.map(\.publicKey)).count == 2)
    for key in keys {
        #expect(throws: Never.self) { try P256.KeyAgreement.PublicKey(x963Representation: key.publicKey) }
        let ticket = try PushTicket.seal(token: token, environment: "production", sender: "sender-1", to: key, at: start)
        #expect(ticket.hasPrefix("t1.\(key.kid)."))
    }
}
#endif

/// With the relay's keys in the app and a relay on the host, still nothing goes to it: not before this
/// device's own switch, which nothing turns on, for somebody new or for one who has been notified all along.
@MainActor
@Test func nothingIsSealedOrTurnedOnBeforeTheSwitch() async throws {
    let new = DevicePreferences.Notifications()
    #expect(!new.enabled && !new.whileClosed)
    var notified = new
    notified.enabled = true
    for preferences in [new, notified] {
        let phone = Device(host: FakeHost(.relay), keys: PushTicket.RelayKey.builtIn)
        _ = await phone.register(preferences)
        #expect(phone.host.puts.isEmpty && !phone.host.relayIsOn)
        #expect(!phone.host.asked().contains("PUT /api/push/relay"))
        #expect(try phone.signIns.all().isEmpty)
    }
}

@MainActor
@Test func anOlderHostIsNeverAskedAndOneThatWentBackIsForgotten() async throws {
    let phone = Device(host: FakeHost(.older))
    #expect(await phone.register(announced: false).relay == nil)
    #expect(phone.host.asked() == ["PUT /api/push/apns"])
    phone.host.kind = .relay
    #expect(await phone.register().relay == .on)
    // On already: asked even before its state is in.
    #expect(await phone.register(announced: false) == .init(delivers: true, relay: .on))
    phone.host.kind = .older
    #expect(await phone.register(announced: false) == .init(delivers: true), "its Apple key's way again")
    #expect(try phone.signIn == nil)
}

@MainActor
@Test func aTicketIsMadeAgainAfterAWeekAndForWhatChanged() async throws {
    let phone = Device(host: FakeHost(.relay))
    _ = await phone.register()
    #expect(await phone.register(at: start + 6 * day).relay == .on)
    #expect(phone.host.puts.count == 1, "nothing to say within a week")
    #expect(await phone.register(at: start + 8 * day).relay == .on)
    #expect(phone.host.puts.count == 2)
    _ = await phone.register(wants { $0.finished = true; $0.privatePreview = true }, at: start + 8 * day)
    #expect(phone.host.puts.count == 3 && phone.host.puts[2].events.done && phone.host.puts[2].preview == "private")
    _ = await phone.register(wants { $0.finished = true; $0.privatePreview = true }, token: Data(repeating: 1, count: 32), at: start + 8 * day)
    #expect(phone.host.puts.count == 4, "iOS gave another token")
    #expect(Set(phone.host.puts.map(\.secret)).count == 1, "one sign-in, one secret")
    // Signed in again: the host names it anew.
    phone.host.sender = "sender-2"
    _ = await phone.register(at: start + 9 * day)
    #expect(phone.host.puts.count == 5 && Set(phone.host.puts.map(\.secret)).count == 2)
    #expect(try phone.relay.open(phone.host.puts[4].ticket).inside.sender == "sender-2")
}

@MainActor
@Test func aRefusedTicketIsSealedToTheOtherKeyAndWithBothRefusedTheAppNeedsAnUpdate() async throws {
    let phone = Device(host: FakeHost(.relay))
    let kids = { try phone.host.puts.map { try phone.relay.open($0.ticket).kid } }
    _ = await phone.register()
    // One that ran out while the app stayed closed says nothing against its key.
    phone.host.stop("ticket")
    #expect(await phone.register(at: start + 91 * day).relay == .on)
    #expect(try kids() == ["k1", "k1"])
    // A fresh one does.
    phone.host.stop("ticket")
    #expect(await phone.register(at: start + 92 * day).relay == .on)
    #expect(try kids() == ["k1", "k1", "k2"])
    // A week on it stays with the key that works.
    #expect(await phone.register(at: start + 100 * day).relay == .on)
    #expect(try kids().last == "k2")
    phone.host.stop("ticket")
    #expect(await phone.register(at: start + 101 * day).relay == .on)
    #expect(try kids().last == "k1", "the refusal from before is over a week old")
    phone.host.stop("ticket")
    let sent = phone.host.puts.count
    #expect(await phone.register(at: start + 102 * day) == .init(delivers: false, relay: .needsUpdate), "the app tells you itself")
    #expect(await phone.register(at: start + 103 * day).relay == .needsUpdate)
    #expect(phone.host.puts.count == sent, "no ticket the relay won't take")
}

@MainActor
@Test func aTokenAppleNoLongerTakesIsAskedForAgainOnce() async throws {
    let phone = Device(host: FakeHost(.relay))
    _ = await phone.register()
    phone.host.stop("gone")
    #expect(await phone.register() == .init(delivers: false, relay: .tokenGone))
    #expect(phone.host.puts.count == 1, "not the same one again unasked")
    #expect(await phone.register(askedAgain: true).relay == .on, "iOS says it's this one")
    phone.host.stop("gone")
    #expect(await phone.register(token: Data(repeating: 2, count: 32)).relay == .on, "another one needs no asking")
    #expect(phone.host.puts.count == 3)
}

@MainActor
@Test func aBuildSignedForDevelopmentSealsNoTicket() async throws {
    let phone = Device(host: FakeHost(.relay))
    #expect(await phone.register(environment: "sandbox") == .init(delivers: false, relay: .developmentBuild))
    #expect(phone.host.asked() == ["GET /api/push/relay"])
    // Put over the one from the App Store: what that one turned on goes.
    _ = await phone.register()
    #expect(await phone.register(environment: "sandbox").relay == .developmentBuild)
    #expect(!phone.host.relayIsOn && phone.host.puts.count == 1)
    #expect(try phone.signIn == nil)
    // A host's own Apple key takes such a token, as before.
    let own = Device(host: FakeHost(.appleKey))
    #expect(await own.register(environment: "sandbox") == .init(delivers: true))
}

@MainActor
@Test func turnedOffItsSecretGoesAndAHostThatGetsAnAppleKeyIsUsedThatWay() async throws {
    let phone = Device(host: FakeHost(.relay))
    _ = await phone.register()
    #expect(await phone.register(wants { $0.enabled = false }) == .init(delivers: false, relay: .off))
    #expect(!phone.host.relayIsOn)
    #expect(try phone.signIn == nil)
    _ = await phone.register()
    #expect(phone.host.puts[0].secret != phone.host.puts[1].secret)
    phone.host.kind = .appleKey
    #expect(await phone.register() == .init(delivers: true))
    #expect(phone.host.appleToken != nil)
    #expect(try phone.signIn == nil)
}

@MainActor
@Test func nothingGoesToTheRelayBeforeYouSayYes() async throws {
    // Notified already when the update came, and never asked about a relay.
    let phone = Device(host: FakeHost(.relay))
    #expect(await phone.register(wants { $0.whileClosed = false }) == .init(delivers: false, relay: .off), "the app goes on telling you itself")
    #expect(phone.host.asked() == ["GET /api/push/relay"])
    #expect(try phone.signIn == nil)
    _ = await phone.register()
    #expect(phone.host.relayIsOn)
    #expect(await phone.register(wants { $0.whileClosed = false }).relay == .off)
    #expect(!phone.host.relayIsOn, "and no longer once you say no")
    // It's about the relay alone.
    let own = Device(host: FakeHost(.appleKey))
    #expect(await own.register(wants { $0.whileClosed = false }) == .init(delivers: true))
}

@MainActor
@Test func aHostOutOfReachGoesOnAlertingAndIsTriedAgain() async throws {
    let phone = Device(host: FakeHost(.relay))
    _ = await phone.register()
    phone.host.offline = true
    let away = await phone.register()
    #expect(away.delivers && away.unreachable && away.error != nil)
    // Turning it off has to reach the host: nothing is dropped here before it has.
    let off = await phone.register(wants { $0.enabled = false })
    #expect(!off.delivers && off.unreachable)
    #expect(try phone.signIn != nil)
    phone.host.offline = false
    #expect(await phone.register(wants { $0.enabled = false }).relay == .off)
    #expect(!phone.host.relayIsOn)
}

@MainActor
@Test func signingOutTakesTheSecretWithIt() async throws {
    let secrets = MemorySecretStore()
    let services = AppServices(
        database: try AppDatabase(directory: nil), vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(),
        transport: FakeHost(.relay), device: DeviceDescriptor(name: "iPhone", client: "c"), allowLoopback: true, alertSecrets: secrets)
    let mine = PushSignIn(sender: "s", secret: PushBox.newSecret()), other = PushSignIn(sender: "o", secret: PushBox.newSecret())
    let origin = "https://box.tail.ts.net"
    let account = Account(origin: origin, hostname: "box", deviceId: "d", label: "iPhone", enrolledAt: 1, lastUsedAt: 1)
    for end in ["lock", "forget"] {
        try services.pushSignIns.set(mine, origin: origin)
        try services.pushSignIns.set(other, origin: "https://desk.tail.ts.net")
        let session = AccountSession(account: account, credential: NativeCredential(token: "t", sessionId: "s", deviceId: "d", expiresAt: 4_000_000_000_000, idleHours: 720), services: services)
        switch end {
        case "lock": await session.lock()
        default: await session.forget()
        }
        #expect(try services.pushSignIns.all() == ["https://desk.tail.ts.net": other], "\(end)")
    }
}

/// Unused for a day the host refuses this device and goes on alerting it: it can still open those, and
/// forgetting the host here ends them there.
@MainActor
@Test func refusedAfterADayItsAlertsOpenAndForgettingTheHostEndsThem() async throws {
    let host = FakeHost(.relay)
    let services = AppServices(
        database: try AppDatabase(directory: nil), vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(),
        transport: host, device: DeviceDescriptor(name: "iPhone", client: "c"), allowLoopback: true, alertSecrets: MemorySecretStore())
    let origin = "https://box.tail.ts.net"
    let account = Account(origin: origin, hostname: "box", deviceId: "d", label: "iPhone", enrolledAt: 1, lastUsedAt: 1)
    let credential = NativeCredential(token: "t", sessionId: "s", deviceId: "d", expiresAt: 4_000_000_000_000, idleHours: 720)
    let mine = PushSignIn(sender: "s", secret: PushBox.newSecret())
    try services.vault.save(credential, origin: origin)
    try services.pushSignIns.set(mine, origin: origin)
    AccountSession(account: account, credential: credential, services: services).signedOutByHost()
    #expect(try services.pushSignIns.all() == [origin: mine])
    #expect(try services.vault.credential(origin: origin) == nil)
    _ = host.asked()
    // Also after the app was closed in between.
    await AccountSession(account: account, credential: nil, services: services).forget()
    #expect(host.asked() == ["POST /api/auth/logout"])
    #expect(host.bearer == "Bearer t")
    #expect(try services.pushSignIns.all().isEmpty && services.vault.refused(origin: origin) == nil)
}

/// A provisioning profile: a property list in a signed envelope.
private func profile(_ entitlements: String) -> Data {
    Data([0x30, 0x82, 0xFF, 0x00]) + Data("<?xml version=\"1.0\"?><plist version=\"1.0\"><dict><key>Name</key><string>x</string><key>Entitlements</key><dict>\(entitlements)</dict></dict></plist>".utf8) + Data([0xA0, 0x82, 0xFE])
}

@Test func aTokensServiceFollowsHowTheBuildIsSigned() {
    #expect(PushSigning.environment(profile: nil) == "production", "the App Store and TestFlight leave no profile")
    #expect(PushSigning.environment(profile: profile("<key>aps-environment</key><string>development</string>")) == "sandbox")
    #expect(PushSigning.environment(profile: profile("<key>aps-environment</key><string>production</string>")) == "production")
    #expect(PushSigning.environment(profile: profile("<key>com.apple.developer.aps-environment</key><string>production</string>")) == "production", "a Mac's")
    #expect(PushSigning.environment(profile: profile("")) == "sandbox")
    #expect(PushSigning.environment(profile: Data("nonsense".utf8)) == "sandbox", "never taken for the App Store's")
}

// MARK: Settings

@Test func theRelayIsOfferedOnlyWhereItCanWork() {
    let keys = RelayPair().keys
    let there = RelayStatus(configured: true, sender: "s", registration: nil), none = RelayStatus(configured: false, sender: nil, registration: nil)
    #expect(RelayOffer(there, keys: keys, environment: "production") == .offered)
    #expect(RelayOffer(there, keys: keys, environment: "sandbox") == .developmentBuild)
    #expect(RelayOffer(none, keys: keys, environment: "production") == .none, "no relay, or an Apple key of its own")
    #expect(RelayOffer(nil, keys: keys, environment: "production") == .none)
    #expect(RelayOffer(there, keys: [], environment: "production") == .none, "a build without keys, as the Mac app")
}

@MainActor
@Test func aTestAlertSaysHowItWentAndPutsRightWhatItCan() async throws {
    let phone = Device(host: FakeHost(.relay))
    _ = await phone.register()
    let settings = NotificationSettings(api: APIClient(origin: URL(string: phone.origin)!, transport: phone.host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c")))
    await settings.test(host: "box") { Issue.record("nothing to put right") }
    #expect(settings.tested == RelayWords.test("sent", host: "box") && !settings.testing)
    phone.host.stop("ticket")
    await settings.test(host: "box") { _ = await phone.register() }
    #expect(settings.tested == RelayWords.test("ticket", host: "box"))
    #expect(phone.host.puts.count == 2, "a new ticket, for the next try")
    await settings.test(host: "box") {}
    #expect(settings.tested == RelayWords.test("sent", host: "box"))
    phone.host.offline = true
    await settings.test(host: "box") {}
    #expect(settings.tested?.isEmpty == false && settings.tested != RelayWords.test("sent", host: "box"))
}

@Test func everyStateAndOutcomeHasItsOwnWords() {
    let troubles = [RelayAlerts.State.developmentBuild, .needsUpdate, .tokenGone].map { RelayWords.trouble($0) }
    #expect(troubles.allSatisfy { $0 != nil } && Set(troubles).count == 3)
    #expect(RelayWords.trouble(.on) == nil && RelayWords.trouble(.off) == nil && RelayWords.trouble(nil) == nil)
    let outcomes = ["sent", "ticket", "gone", "slow_down", "relay_unavailable", "something newer"].map { RelayWords.test($0, host: "box") }
    #expect(Set(outcomes).count == 6)
}
