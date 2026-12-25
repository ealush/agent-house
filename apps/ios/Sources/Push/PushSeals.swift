import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

// The two sealed things of an alert that comes through the relay (packages/protocol/README.md,
// "Alerts through the relay"). This folder is for a notification extension to compile by
// itself: Foundation and CryptoKit, nothing else of the app.

/// Something that isn't what it says, or isn't for this device. It says no more: nothing to go by.
struct PushSealError: Error, Equatable {}

/// The device token, sealed by the app for the relay and for one host to carry: the host can't read
/// it, and nobody else can use it.
enum PushTicket {
    /// A sealing key of the relay's, by its public half. Built into the app, never taken from a host: a bad
    /// one could hand over a key of its own and read the token.
    struct RelayKey: Equatable, Sendable {
        let kid: String
        /// The 65 bytes `04 ‖ x ‖ y`.
        let publicKey: Data
    }

    static let info = "agent-house push ticket v1"

    private struct Inside: Encodable {
        let v = 1
        let token: String
        let env: String
        let sender: String
        let iat: Int
    }

    /// `sender` is what the host gave for this sign-in: only that host can use the ticket.
    static func seal(token: Data, environment: String, sender: String, to relay: RelayKey, at now: Date = Date()) throws -> String {
        let inside = Inside(token: token.map { String(format: "%02x", $0) }.joined(), env: environment, sender: sender, iat: Int(now.timeIntervalSince1970))
        let key = try P256.KeyAgreement.PublicKey(x963Representation: relay.publicKey)
        var seal = try HPKE.Sender(recipientKey: key, ciphersuite: .P256_SHA256_AES_GCM_256, info: Data(info.utf8))
        let words = try seal.seal(try JSONEncoder().encode(inside), authenticating: Data(relay.kid.utf8))
        return "t1.\(relay.kid).\(Base64URL.encode(seal.encapsulatedKey + words))"
    }
}

/// An alert's words, sealed by the host for one sign-in of this app: whoever carries them, the relay and
/// Apple, can't read them.
enum PushBox {
    /// `alert`: words to show. `quiet`: what the app takes in without showing anything.
    enum Kind: String, Sendable { case alert, quiet }

    struct Opened: Equatable, Sendable {
        /// When the host sealed it: an old one isn't taken for new.
        let at: Date
        /// `{ v, at, aps, ah }`: what a host with an Apple key of its own sends Apple.
        let json: Data
    }

    static let info = "agent-house push box v1"
    static let secretBytes = 32
    /// Every box is this long inside, whatever it says.
    private static let inside = 2048
    private static let nonce = 12, tag = 16

    private struct Head: Decodable {
        let v: Int
        let at: Double
    }

    /// The secret this app makes for a sign-in and gives its host with the ticket.
    static func newSecret() -> Data { SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) } }

    static func open(_ box: String, as kind: Kind, with secret: Data) throws -> Opened {
        guard secret.count == secretBytes, let sealed = Base64URL.decode(box), sealed.count == nonce + inside + tag else { throw PushSealError() }
        let key = HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: secret), info: Data(info.utf8), outputByteCount: 32)
        guard let plain = try? AES.GCM.open(AES.GCM.SealedBox(combined: sealed), using: key, authenticating: Data("ah-push/1/\(kind.rawValue)".utf8)) else { throw PushSealError() }
        let bytes = [UInt8](plain)
        guard bytes.count == inside else { throw PushSealError() }
        let length = Int(bytes[0]) << 8 | Int(bytes[1])
        guard length <= inside - 2 else { throw PushSealError() }
        let json = Data(bytes[2..<(2 + length)])
        guard let head = try? JSONDecoder().decode(Head.self, from: json), head.v == 1 else { throw PushSealError() }
        return Opened(at: Date(timeIntervalSince1970: head.at), json: json)
    }
}

/// base64url without padding, as every part of the relay's formats is written.
enum Base64URL {
    static func encode(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    static func decode(_ text: String) -> Data? {
        let known = text.utf8.allSatisfy { c in
            (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5A) || (c >= 0x61 && c <= 0x7A) || c == 0x2D || c == 0x5F
        }
        guard known else { return nil }
        let plain = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        return Data(base64Encoded: plain + String(repeating: "=", count: (4 - plain.count % 4) % 4))
    }
}
