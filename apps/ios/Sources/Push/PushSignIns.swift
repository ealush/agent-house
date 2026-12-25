import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

/// What this device and one host share for its alerts through the relay: for one sign-in, and gone with it.
struct PushSignIn: Codable, Equatable, Sendable {
    /// The last ticket the host took.
    struct Sealed: Codable, Equatable, Sendable {
        let kid: String
        let at: Date
        /// Which device token is in it, by its hash.
        let token: Data
    }

    /// The host's name for the sign-in: another one, another secret.
    let sender: String
    /// What its boxes open with.
    let secret: Data
    var sealed: Sealed?
    /// The relay's keys it refused a fresh ticket for, and when.
    var refused: [String: Date] = [:]
}

/// Every sign-in's, by host. The app writes them; the notification extension only opens boxes with them.
struct PushSignIns: Sendable {
    let store: any SecretStore
    static let account = "push-sign-ins"

    func all() throws -> [String: PushSignIn] {
        guard let data = try store.data(for: Self.account) else { return [:] }
        return (try? JSONDecoder().decode([String: PushSignIn].self, from: data)) ?? [:]
    }

    func set(_ signIn: PushSignIn?, origin: String) throws {
        var all = try all()
        guard all[origin] != signIn else { return }
        all[origin] = signIn
        try store.set(all.isEmpty ? nil : JSONEncoder().encode(all), for: Self.account)
    }

    /// Whose alerts come through the relay.
    func relayed() -> RelayedHosts {
        guard let all = try? all() else { return .unknown }
        return RelayedHosts(all.filter { $0.value.sealed != nil }.keys)
    }

    static func hash(_ token: Data) -> Data { Data(SHA256.hash(data: token)) }
}

/// The hosts on this device whose alerts come through the relay, by origin.
struct RelayedHosts: Equatable, Sendable {
    /// Nil: it couldn't be read. Then any host may be one, and nothing is answered unproven.
    private let origins: Set<String>?

    static let none = RelayedHosts([])
    static let unknown = RelayedHosts(origins: nil)

    init(_ origins: some Sequence<String>) { self.origins = Set(origins) }
    private init(origins: Set<String>?) { self.origins = origins }

    func contains(_ origin: String) -> Bool { origins?.contains(origin) ?? true }
    var any: Bool { origins?.isEmpty != true }
}

/// Which of Apple's two push services this build's device tokens are for, by how it's signed: a Release build
/// signed for development gets a development token all the same.
enum PushSigning {
    /// `profile`: the provisioning profile inside the app. The App Store and TestFlight leave none.
    static func environment(profile: Data?) -> String {
        guard let profile else { return "production" }
        // A signed envelope around a property list; only the list is read.
        guard let start = profile.range(of: Data("<plist".utf8)), let end = profile.range(of: Data("</plist>".utf8), in: start.upperBound..<profile.endIndex),
              let list = try? PropertyListSerialization.propertyList(from: profile.subdata(in: start.lowerBound..<end.upperBound), format: nil) as? [String: Any],
              let entitlements = list["Entitlements"] as? [String: Any] else { return "sandbox" }
        let named = entitlements["aps-environment"] ?? entitlements["com.apple.developer.aps-environment"]
        return named as? String == "production" ? "production" : "sandbox"
    }
}
