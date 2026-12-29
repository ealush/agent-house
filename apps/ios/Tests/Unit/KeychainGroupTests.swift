#if !SWIFT_PACKAGE && canImport(UIKit)
import Foundation
import os
import Security
import Testing
@testable import AgentHubNative

// Which Keychain group each secret is kept in: the sign-ins in the app's own, asked for as they always were;
// what alerts open with in the one shared with the notification extension (`AlertsKeychainGroup`).

/// A Keychain as iOS keeps one: something that names no group goes in the first of the entitlement's, and is
/// looked for in all of them.
private final class Kept: Sendable {
    struct Item: Sendable { let group: String, service: String, account: String, data: Data? }
    let groups: [String]
    let items = OSAllocatedUnfairLock<[Item]>(initialState: [])
    /// The services asked for without a group.
    let unnamed = OSAllocatedUnfairLock<[String]>(initialState: [])
    let shut = OSAllocatedUnfairLock<Bool>(initialState: false)

    init(_ groups: [String]) { self.groups = groups }

    private func place(_ query: [String: Any]) -> (service: String, account: String, group: String?) {
        let service = query[kSecAttrService as String] as? String ?? "", group = query[kSecAttrAccessGroup as String] as? String
        if group == nil { unnamed.withLock { $0.append(service) } }
        return (service, query[kSecAttrAccount as String] as? String ?? "", group)
    }

    private func refuses(_ group: String?) -> OSStatus? {
        if shut.withLock({ $0 }) { return errSecInteractionNotAllowed }
        return groups.isEmpty || group.map { !groups.contains($0) } == true ? errSecMissingEntitlement : nil
    }

    var calls: KeychainCalls {
        KeychainCalls(copy: { [self] query in
            let (service, account, group) = place(query)
            if let refused = refuses(group) { return (refused, nil) }
            guard let item = items.withLock({ $0.first { $0.service == service && $0.account == account && (group == nil ? groups.contains($0.group) : $0.group == group) } }) else { return (errSecItemNotFound, nil) }
            return (errSecSuccess, query[kSecReturnAttributes as String] == nil ? item.data : [kSecAttrAccessGroup as String: item.group])
        }, add: { [self] query in
            let (service, account, group) = place(query)
            if let refused = refuses(group) { return refused }
            let item = Item(group: group ?? groups[0], service: service, account: account, data: query[kSecValueData as String] as? Data)
            items.withLock { $0.append(item) }
            return errSecSuccess
        }, update: { [self] query, values in
            let (service, account, group) = place(query)
            if let refused = refuses(group) { return refused }
            let data = values[kSecValueData as String] as? Data
            return items.withLock { items in
                guard let i = items.firstIndex(where: { $0.service == service && $0.account == account && (group == nil || $0.group == group) }) else { return errSecItemNotFound }
                items[i] = Item(group: items[i].group, service: service, account: account, data: data)
                return errSecSuccess
            }
        }, delete: { [self] query in
            let (service, account, group) = place(query)
            if let refused = refuses(group) { return refused }
            items.withLock { $0.removeAll { $0.service == service && $0.account == account && (group == nil || $0.group == group) } }
            return errSecSuccess
        })
    }

    func group(of service: String) -> [String] { items.withLock { $0.filter { $0.service == service }.map(\.group) } }
}

private let app = "dev.example.app", own = "TEAM1.dev.example.app", push = "TEAM1.dev.example.app.push"

@Test func theSignInsStayInTheAppsOwnGroupAndTheAlertsSecretsGoInTheirs() throws {
    let kept = Kept([own, push])
    let signIns = KeychainSecretStore(service: "signins", calls: kept.calls, app: app)
    let alerts = KeychainSecretStore(service: "alerts", forAlerts: true, calls: kept.calls, app: app)
    for (store, words) in [(signIns, "a bearer"), (alerts, "a secret")] {
        #expect(try store.data(for: "x") == nil)
        try store.set(Data("old".utf8), for: "x")
        try store.set(Data(words.utf8), for: "x")
        #expect(try store.data(for: "x") == Data(words.utf8))
    }
    #expect(kept.group(of: "signins") == [own] && kept.group(of: "alerts") == [push])
    // The alerts' own never go without a group, but for the one that finds out what it's called.
    #expect(Set(kept.unnamed.withLock { $0 }) == ["signins", "dev.ealush.ah.native.group"])
    try signIns.set(nil, for: "x")
    #expect(kept.group(of: "signins") == [] && kept.group(of: "alerts") == [push])
}

/// In this device's own Keychain, with the app's own entitlements: which of them iOS puts first decides where a sign-in goes.
@Test func iOSKeepsASignInInTheAppsOwnGroupAndAnAlertsSecretInTheOther() throws {
    let service = "dev.ealush.ah.native.tests.\(UUID().uuidString)", bundle = AlertsKeychainGroup.app(Bundle.main.bundleIdentifier)
    let signIns = KeychainSecretStore(service: service), alerts = KeychainSecretStore(service: service + ".alerts", forAlerts: true)
    defer { try? signIns.set(nil, for: "x"); try? alerts.set(nil, for: "x") }
    func group(_ service: String) throws -> String {
        let (status, found) = KeychainCalls().copy([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: "x", kSecReturnAttributes as String: true])
        #expect(status == errSecSuccess)
        return try #require((found as? [String: Any])?[kSecAttrAccessGroup as String] as? String)
    }
    try signIns.set(Data("a".utf8), for: "x")
    try alerts.set(Data("b".utf8), for: "x")
    let own = try group(service), others = try group(service + ".alerts")
    #expect(own.hasSuffix(bundle), "a sign-in is in \(own)")
    #expect(others.hasSuffix(bundle + AlertsKeychainGroup.ending), "an alert's secret is in \(others)")
    #expect(try alerts.data(for: "x") == Data("b".utf8))
}

@Test func aSignInKeptBeforeThereWereTwoGroupsIsStillFound() throws {
    let kept = Kept([own, push])
    kept.items.withLock { $0.append(.init(group: own, service: "signins", account: "x", data: Data("before".utf8))) }
    #expect(try KeychainSecretStore(service: "signins", calls: kept.calls, app: app).data(for: "x") == Data("before".utf8))
}

@Test func theNotificationExtensionReachesOnlyTheAlertsSecrets() throws {
    let kept = Kept([push])
    kept.items.withLock { $0.append(.init(group: own, service: "signins", account: "x", data: Data("a bearer".utf8))) }
    let extensions = AlertsKeychainGroup.app("dev.example.app.notify")
    #expect(extensions == app && AlertsKeychainGroup.app(app) == app)
    try KeychainSecretStore(service: "alerts", forAlerts: true, calls: kept.calls, app: extensions).set(Data("a".utf8), for: "x")
    #expect(kept.group(of: "alerts") == [push])
    #expect(try KeychainSecretStore(service: "signins", calls: kept.calls, app: extensions).data(for: "x") == nil)
}

@Test func aKeychainThatCantBeReadYetIsAskedAgain() throws {
    let kept = Kept([own, push]), store = KeychainSecretStore(service: "alerts", forAlerts: true, calls: kept.calls, app: app)
    // Before the first unlock after a restart.
    kept.shut.withLock { $0 = true }
    #expect(throws: KeychainSecretStore.Failure.self) { try store.data(for: "x") }
    kept.shut.withLock { $0 = false }
    try store.set(Data("a".utf8), for: "x")
    #expect(try store.data(for: "x") == Data("a".utf8) && kept.group(of: "alerts") == [push])
}

@Test func theGroupsNameComesFromAnyGroupOfTheApps() {
    for known in [own, push, own + ".notify"] { #expect(AlertsKeychainGroup.name(known: known, app: app) == push, "\(known)") }
    // Signed without a team, as for a simulator.
    #expect(AlertsKeychainGroup.name(known: app, app: app) == app + ".push")
    // Somebody else's, and one that only ends alike.
    #expect(AlertsKeychainGroup.name(known: "TEAM1.org.other", app: app) == nil)
    #expect(AlertsKeychainGroup.name(known: "TEAM1.not" + app, app: app) == nil)
    // Then the sign-ins stay where iOS puts them, and there's no place for the alerts'.
    let kept = Kept(["TEAM1.org.other"])
    #expect(throws: Never.self) { try KeychainSecretStore(service: "signins", calls: kept.calls, app: app).set(Data(), for: "x") }
    #expect(throws: KeychainSecretStore.Failure.self) { try KeychainSecretStore(service: "alerts", forAlerts: true, calls: kept.calls, app: app).data(for: "x") }
}
#endif
