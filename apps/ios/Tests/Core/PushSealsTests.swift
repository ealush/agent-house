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

// The app's side of the relay's formats, against the values every side is held to
// (`packages/protocol/push.json`, written by `push.mjs`; its keys are public test values).

private struct Vectors: Decodable {
    struct Ticket: Decodable {
        struct Relay: Decodable { let kid, publicKey, privateKey: String }
        struct Inside: Decodable, Equatable { let v: Int; let token, env, sender: String; let iat: Int }
        struct Bad: Decodable { let why, ticket: String }
        let relay: Relay
        let info: String
        let inside: Inside
        let ticket: String
        let bad: [Bad]
    }
    struct Box: Decodable {
        struct Good: Decodable { let kind, box: String }
        struct Bad: Decodable { let why, kind, box: String }
        let secret, info: String
        let good: [Good]
        let bad: [Bad]
    }
    let ticket: Ticket
    let box: Box
}

/// `packages/protocol/push.json`, from this file.
private let file = (0..<5).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }
    .appendingPathComponent("packages/protocol/push.json")
private func vectors() throws -> Vectors { try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: file)) }

/// What the relay does with a ticket (`apps/relay/src/ticket.ts`).
private func opened(_ ticket: String, _ relay: Vectors.Ticket.Relay) throws -> Vectors.Ticket.Inside {
    let parts = ticket.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
    try #require(parts.count == 3 && parts[0] == "t1")
    let sealed = try #require(Base64URL.decode(parts[2]))
    let key = try P256.KeyAgreement.PrivateKey(rawRepresentation: #require(Base64URL.decode(relay.privateKey)))
    var recipient = try HPKE.Recipient(privateKey: key, ciphersuite: .P256_SHA256_AES_GCM_256, info: Data(PushTicket.info.utf8), encapsulatedKey: Data(sealed.prefix(65)))
    let inside = try recipient.open(Data(sealed.dropFirst(65)), authenticating: Data(parts[1].utf8))
    return try JSONDecoder().decode(Vectors.Ticket.Inside.self, from: inside)
}

@Test func theRelayOpensATicketThisAppSealed() throws {
    let v = try vectors().ticket
    #expect(v.info == PushTicket.info)
    let relay = PushTicket.RelayKey(kid: v.relay.kid, publicKey: try #require(Base64URL.decode(v.relay.publicKey)))
    let seal = { try PushTicket.seal(token: Data(repeating: 0xAB, count: 32), environment: v.inside.env, sender: v.inside.sender, to: relay, at: Date(timeIntervalSince1970: Double(v.inside.iat))) }
    let ticket = try seal()
    #expect(try opened(ticket, v.relay) == v.inside)
    // What a host takes for one (`TICKET_RE`, apps/server/server/pushRelay.ts).
    #expect(ticket.wholeMatch(of: /t1\.[\w-]{1,16}\.[\w-]{100,900}/) != nil)
    // Two of the same are never alike: nobody can tell by it that a phone is the same one.
    #expect(try seal() != ticket)
}

@Test func theWrittenTicketOpensAndASpoiltOneDoesNot() throws {
    let v = try vectors().ticket
    #expect(try opened(v.ticket, v.relay) == v.inside)
    #expect(v.bad.count >= 3)
    for bad in v.bad { #expect(throws: (any Error).self, "\(bad.why)") { try opened(bad.ticket, v.relay) } }
}

@Test func aTokenIsSealedForNoKeyThatIsntOne() {
    let relay = PushTicket.RelayKey(kid: "k", publicKey: Data(repeating: 4, count: 65))
    #expect(throws: (any Error).self) { try PushTicket.seal(token: Data([1]), environment: "production", sender: "s", to: relay) }
}

@Test func aBoxOpensWithItsSignInsSecret() throws {
    let v = try vectors().box, secret = try #require(Base64URL.decode(v.secret))
    #expect(v.info == PushBox.info)
    let whole = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
    let written = try #require((whole["box"] as? [String: Any])?["good"] as? [[String: Any]])
    #expect(v.good.map(\.kind) == ["alert", "quiet"])
    for (good, raw) in zip(v.good, written) {
        let box = try PushBox.open(good.box, as: #require(PushBox.Kind(rawValue: good.kind)), with: secret)
        let inside = try #require(raw["inside"] as? NSDictionary)
        #expect(try JSONSerialization.jsonObject(with: box.json) as? NSDictionary == inside, "\(good.kind)")
        #expect(box.at.timeIntervalSince1970 == (inside["at"] as? NSNumber)?.doubleValue)
    }
}

@Test func aBoxThatIsntForUsOrIsntWholeStaysShut() throws {
    let v = try vectors().box, secret = try #require(Base64URL.decode(v.secret))
    #expect(v.bad.count >= 4)
    for bad in v.bad {
        #expect(throws: PushSealError.self, "\(bad.why)") { try PushBox.open(bad.box, as: #require(PushBox.Kind(rawValue: bad.kind)), with: secret) }
    }
    let good = v.good[0].box
    #expect(throws: PushSealError.self) { try PushBox.open(good, as: .alert, with: PushBox.newSecret()) }
    #expect(throws: PushSealError.self) { try PushBox.open(good, as: .alert, with: secret.dropLast()) }
    #expect(throws: PushSealError.self) { try PushBox.open(good + "=", as: .alert, with: secret) }
    #expect(throws: PushSealError.self) { try PushBox.open("", as: .alert, with: secret) }
}

/// Sealed as a host seals (`apps/server/server/pushBox.ts`), but saying what no host does.
private func sealed(_ plain: [UInt8], _ secret: Data) throws -> String {
    let key = HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: secret), info: Data(PushBox.info.utf8), outputByteCount: 32)
    return Base64URL.encode(try #require(try AES.GCM.seal(plain, using: key, authenticating: Data("ah-push/1/alert".utf8)).combined))
}

@Test func aBoxThatSaysWhatNoHostDoesIsRefusedAndNotRead() throws {
    let secret = PushBox.newSecret()
    let filled = { (length: Int, json: String) -> [UInt8] in
        let head = [UInt8(length >> 8), UInt8(length & 0xFF)] + Array(json.utf8)
        return head + [UInt8](repeating: 0, count: 2048 - head.count)
    }
    let json = #"{"v":1,"at":10,"aps":{}}"#
    #expect(try PushBox.open(sealed(filled(json.utf8.count, json), secret), as: .alert, with: secret).at == Date(timeIntervalSince1970: 10))
    // A length past the end, a version this app doesn't know, no JSON, and one of another size.
    #expect(throws: PushSealError.self) { try PushBox.open(sealed(filled(2047, json), secret), as: .alert, with: secret) }
    let newer = json.replacingOccurrences(of: #""v":1"#, with: #""v":2"#)
    #expect(throws: PushSealError.self) { try PushBox.open(sealed(filled(newer.utf8.count, newer), secret), as: .alert, with: secret) }
    #expect(throws: PushSealError.self) { try PushBox.open(sealed(filled(0, ""), secret), as: .alert, with: secret) }
    #expect(throws: PushSealError.self) { try PushBox.open(sealed(Array(json.utf8), secret), as: .alert, with: secret) }
}

@Test func aSignInsSecretIsItsOwn() {
    let secret = PushBox.newSecret()
    // What a host takes for one (`SECRET_RE`).
    #expect(secret.count == 32 && Base64URL.encode(secret).count == 43)
    #expect(PushBox.newSecret() != secret)
    #expect(Base64URL.decode(Base64URL.encode(secret)) == secret)
    #expect(Base64URL.decode("a+b/") == nil)
}
