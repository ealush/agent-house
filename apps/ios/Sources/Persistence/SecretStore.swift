import Foundation

/// Where the app keeps secrets: the device's Keychain on iOS, memory in tests.
protocol SecretStore: Sendable {
    func data(for account: String) throws -> Data?
    func set(_ data: Data?, for account: String) throws
}

final class MemorySecretStore: SecretStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: Data] = [:]

    init() {}

    func data(for account: String) throws -> Data? { lock.withLock { values[account] } }
    func set(_ data: Data?, for account: String) throws { lock.withLock { values[account] = data } }
}
