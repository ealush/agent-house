import Foundation
import os
import Security

/// The Keychain group for what a host's sealed alerts open with, and each host's last count. The app and its
/// notification extension are in it. The sign-ins and device keys stay in the app's own group, where they always
/// were: the share extension is in that one, the notification extension isn't, so it can't read them.
enum AlertsKeychainGroup {
    /// After the app's bundle id.
    static let ending = ".push"
    /// The notification extension's own id, after the app's.
    static let notify = ".notify"

    /// The full name, with the prefix its signature gives an app. The app can't ask for that, so it's read off
    /// the group iOS put something in: any of the app's will do. Nil: `known` is none of them.
    static func name(known: String, app: String) -> String? {
        for own in [app + ending, app + notify, app] where known == own || known.hasSuffix("." + own) {
            return known.dropLast(own.count) + app + ending
        }
        return nil
    }

    /// The app's bundle id, also asked for by its notification extension.
    static func app(_ bundle: String?) -> String {
        let id = bundle ?? "dev.ealush.ah.native"
        return id.hasSuffix(notify) ? String(id.dropLast(notify.count)) : id
    }
}

/// The Keychain's own calls: a test hears each one.
struct KeychainCalls: Sendable {
    var copy: @Sendable ([String: Any]) -> (status: OSStatus, found: Any?) = { query in
        var found: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &found)
        return (status, found)
    }
    var add: @Sendable ([String: Any]) -> OSStatus = { SecItemAdd($0 as CFDictionary, nil) }
    var update: @Sendable ([String: Any], [String: Any]) -> OSStatus = { SecItemUpdate($0 as CFDictionary, $1 as CFDictionary) }
    var delete: @Sendable ([String: Any]) -> OSStatus = { SecItemDelete($0 as CFDictionary) }
}

/// Secrets in this device's Keychain: never synced (ThisDeviceOnly), readable after the first
/// unlock so a notification action can answer while the phone is locked-but-unlocked-once.
/// The sign-ins' queries name no group: they go to the entitlement's first, the app's own, as ever.
final class KeychainSecretStore: SecretStore, @unchecked Sendable {
    let service: String
    /// Kept in the group shared with the notification extension (`AlertsKeychainGroup`).
    private let forAlerts: Bool
    private let calls: KeychainCalls
    private let app: String
    private let named = OSAllocatedUnfairLock<String?>(initialState: nil)

    init(service: String = "dev.ealush.ah.native", forAlerts: Bool = false, calls: KeychainCalls = KeychainCalls(), app: String = AlertsKeychainGroup.app(Bundle.main.bundleIdentifier)) {
        self.service = service
        self.forAlerts = forAlerts
        self.calls = calls
        self.app = app
    }

    /// The alerts' own: the app writes it, the notification extension opens boxes with it and keeps the counts.
    static func alerts() -> KeychainSecretStore { KeychainSecretStore(service: "dev.ealush.ah.native.alerts", forAlerts: true) }

    struct Failure: Error, CustomStringConvertible, LocalizedError {
        let status: OSStatus
        var description: String { "Keychain error \(status)" }
        var errorDescription: String? {
            let reason = SecCopyErrorMessageString(status, nil) as String? ?? "error \(status)"
            return "This device’s Keychain couldn’t keep the sign-in (\(reason))."
        }
    }

    private static func item(_ service: String, _ account: String) -> [String: Any] {
        var q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        #if targetEnvironment(macCatalyst)
        q[kSecUseDataProtectionKeychain as String] = true
        #endif
        return q
    }

    private func query(_ account: String) throws -> [String: Any] {
        var q = Self.item(service, account)
        if forAlerts { q[kSecAttrAccessGroup as String] = try groupName() }
        return q
    }

    func data(for account: String) throws -> Data? {
        var q = try query(account)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        let (status, found) = calls.copy(q)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw Failure(status: status) }
        return found as? Data
    }

    /// Changed in place: deleted first, a save that then failed, or an app ended in between, lost the sign-in, and the
    /// share extension could look while there was none.
    func set(_ data: Data?, for account: String) throws {
        let item = try query(account)
        guard let data else {
            let status = calls.delete(item)
            guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure(status: status) }
            return
        }
        let values: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        var status = calls.update(item, values)
        if status == errSecItemNotFound {
            status = calls.add(item.merging(values) { $1 })
            // Added by another at the same moment.
            if status == errSecDuplicateItem { status = calls.update(item, values) }
        }
        guard status == errSecSuccess else { throw Failure(status: status) }
    }

    /// The alerts' group in full. It's found with one item that names no group, and holds nothing.
    private func groupName() throws -> String {
        if let name = named.withLock({ $0 }) { return name }
        // Signed in a way of its own (a build of somebody else's): these secrets have no place then.
        guard let name = AlertsKeychainGroup.name(known: try known(), app: app) else { throw Failure(status: errSecMissingEntitlement) }
        named.withLock { $0 = name }
        return name
    }

    private func known() throws -> String {
        let mark = Self.item("dev.ealush.ah.native.group", "group")
        let asked = mark.merging([kSecReturnAttributes as String: true, kSecMatchLimit as String: kSecMatchLimitOne]) { $1 }
        var (status, found) = calls.copy(asked)
        if status == errSecItemNotFound {
            let added = calls.add(mark.merging([kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]) { $1 })
            guard added == errSecSuccess || added == errSecDuplicateItem else { throw Failure(status: added) }
            (status, found) = calls.copy(asked)
        }
        guard status == errSecSuccess else { throw Failure(status: status) }
        guard let group = (found as? [String: Any])?[kSecAttrAccessGroup as String] as? String else { throw Failure(status: errSecMissingEntitlement) }
        return group
    }
}
