import Foundation
import Observation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

/// Device keys by host: the Secure Enclave on iPhone/iPad (biometric to sign), memory in tests.
protocol DeviceKeyStore: Sendable {
    func key(origin: String) throws -> (any DeviceKey)?
    func create(origin: String) throws -> any DeviceKey
    func delete(origin: String) throws
}

final class MemoryDeviceKeyStore: DeviceKeyStore, @unchecked Sendable {
    private let lock = NSLock()
    private var keys: [String: SoftwareDeviceKey] = [:]
    init() {}
    func key(origin: String) throws -> (any DeviceKey)? { lock.withLock { keys[origin] } }
    func create(origin: String) throws -> any DeviceKey {
        let key = SoftwareDeviceKey()
        lock.withLock { keys[origin] = key }
        return key
    }
    func delete(origin: String) throws { _ = lock.withLock { keys.removeValue(forKey: origin) } }
}

/// The bearer for one account's requests. A 401 anywhere reports back, once, so the account
/// asks to sign in again instead of every screen failing on its own.
actor AccountCredentials: CredentialProvider {
    private var token: String?
    private let onRejected: @Sendable () async -> Void

    init(token: String?, onRejected: @escaping @Sendable () async -> Void) {
        self.token = token
        self.onRejected = onRejected
    }

    func set(_ token: String?) { self.token = token }
    func bearer() async -> String? { token }

    /// Only a refusal of the bearer in use now ends the sign-in: a request that went out
    /// before a lock and comes back refused after the next sign-in is no news.
    func rejected(bearer: String?) async {
        guard let token, bearer == token else { return }
        self.token = nil
        await onRejected()
    }
}

/// Lets the credentials actor reach its account once the account exists.
@MainActor
final class RejectionRelay: Sendable {
    weak var target: AccountSession?
    nonisolated init() {}
    func fire() { target?.signedOutByHost() }
}

/// One host this device is enrolled with: its sign-in, its live state, its encrypted cache.
@MainActor
@Observable
final class AccountSession: Identifiable {
    enum Status: Equatable, Sendable {
        case signedIn
        case signingIn
        /// Locked, expired or revoked: Face ID signs in again with the device key.
        case needsSignIn(String?)
        /// The host no longer knows this device (removed): enroll again with a code.
        case unenrolled(String)
    }

    nonisolated var id: String { origin }
    nonisolated let origin: String
    private(set) var account: Account
    let endpoint: HostEndpoint
    let api: APIClient
    let hub: HubStore
    private(set) var status: Status
    /// The cache key for this sign-in (device half + host half); nil until fetched.
    private(set) var cacheKey: SymmetricKey?

    @ObservationIgnored private let credentials: AccountCredentials
    @ObservationIgnored private let services: AppServices
    /// Signed in again (Face ID): the platform registers this device's push with it again.
    @ObservationIgnored var didSignIn: (() -> Void)?
    /// Forgotten by this device: what was written for it and never sent goes too.
    @ObservationIgnored var didForget: (() -> Void)?

    init(account: Account, credential: NativeCredential?, services: AppServices) {
        self.account = account
        origin = account.origin
        endpoint = account.endpoint ?? (try! HostEndpoint("https://invalid.ts.net"))
        self.services = services
        status = credential == nil ? .needsSignIn(nil) : .signedIn
        let relay = RejectionRelay()
        let box = AccountCredentials(token: credential?.token) { await relay.fire() }
        credentials = box
        api = APIClient(origin: endpoint.url, transport: services.transport, credentials: box, device: services.device)
        hub = HubStore(api: api)
        hub.onSignedOut = { [weak self] in self?.signedOutByHost() }
        relay.target = self
    }

    var hostname: String { hub.hostname ?? account.hostname }

    /// Start live state when signed in (app launch, foreground).
    func activate() {
        guard status == .signedIn else { return }
        hub.start()
        Task { await loadCacheKey() }
    }

    func deactivate() { hub.stop() }

    func signedOutByHost() {
        guard status == .signedIn || status == .signingIn else { return }
        hub.stop()
        cacheKey = nil
        // Unused for a day, the host goes on alerting this device: what opens relayed alerts stays, and
        // what ends them.
        if let token = try? services.vault.credential(origin: origin)?.token { try? services.vault.saveRefused(token, origin: origin) }
        try? services.vault.save(nil, origin: origin)
        status = .needsSignIn("Your sign-in ended (expired or revoked). Sign in again to continue.")
    }

    /// Face ID / Touch ID with the device key; a removed device must enroll again.
    func signIn() async {
        status = .signingIn
        do {
            guard let key = try services.keys.key(origin: origin) else {
                status = .unenrolled("This device’s key is gone. Pair it again with a new setup code.")
                return
            }
            let credential = try await NativeAuth(api: api).signIn(deviceId: account.deviceId, label: account.label, key: key)
            try services.vault.save(credential, origin: origin)
            try? services.vault.saveRefused(nil, origin: origin)
            await credentials.set(credential.token)
            try? services.accounts.touch(origin: origin)
            status = .signedIn
            activate()
            didSignIn?()
        } catch let error as APIError {
            if case .unauthorized(let message) = error, message.contains("unknown device") {
                status = .unenrolled("This host no longer knows this device. Pair it again with a new setup code.")
            } else {
                status = .needsSignIn(error.message)
            }
        } catch {
            status = .needsSignIn(error.localizedDescription)
        }
    }

    /// Lock now / Sign out: the host ends this sign-in (closing its streams and terminals);
    /// the device stays enrolled.
    func lock() async {
        await endOnHost()
        await credentials.set(nil)
        try? services.vault.save(nil, origin: origin)
        try? services.pushSignIns.set(nil, origin: origin)
        hub.stop()
        cacheKey = nil
        status = .needsSignIn(nil)
    }

    /// Remove this device from the host: every sign-in ends, the key and local data go.
    func removeDevice() async throws {
        try await api.removeDevice(account.deviceId)
        await forget()
    }

    /// Forget the account locally (after removal elsewhere, or by choice). A sign-in it still
    /// holds is ended on the host first, so nothing keeps alerting a device that forgot it.
    func forget() async {
        if status == .signedIn {
            await endOnHost()
        } else if let token = services.vault.refused(origin: origin) {
            await credentials.set(token)
            await endOnHost()
        }
        try? services.vault.saveRefused(nil, origin: origin)
        await credentials.set(nil)
        hub.stop()
        try? services.vault.save(nil, origin: origin)
        try? services.pushSignIns.set(nil, origin: origin)
        try? services.keys.delete(origin: origin)
        try? services.accounts.remove(origin: origin)
        try? services.cache.clear(origin: origin)
        cacheKey = nil
        status = .unenrolled("Removed from this device.")
        didForget?()
    }

    /// Ends this sign-in on the host. Unreachable (offline, Tailscale down), the bearer is kept
    /// aside and the host told at the next chance (`AppModel.endPendingSignIns`): until then it
    /// would still hold the sign-in, and push this device its alerts.
    private func endOnHost() async {
        let token = await credentials.bearer()
        do {
            try await api.logout()
        } catch {
            if case .transport = APIError.wrap(error), let token { try? services.vault.addPendingLogout(token, origin: origin) }
        }
    }

    private func loadCacheKey() async {
        guard let server = try? await api.cacheKey(), let device = try? services.vault.deviceCacheKey() else { return }
        cacheKey = SealedCache.key(device: device, server: server, origin: origin)
        hub.useCache(HubStore.StateCache(
            load: { [weak self] in self?.cached(HubStateDTO.self, kind: .state, key: "hub") },
            // Sealed off the main thread: the whole state (sessions and all history) every few seconds.
            store: { [weak self] state in self?.cacheSoon(state, kind: .state, key: "hub") }
        ))
    }

    /// Seal for this sign-in, or nothing when there is no key.
    func cache<T: Encodable>(_ value: T, kind: SealedCache.Kind, key: String) {
        guard let cacheKey else { return }
        try? services.cache.put(value, origin: origin, kind: kind, key: key, using: cacheKey)
    }

    func cached<T: Decodable>(_ type: T.Type, kind: SealedCache.Kind, key: String) -> T? {
        guard let cacheKey else { return nil }
        return services.cache.get(type, origin: origin, kind: kind, key: key, using: cacheKey)
    }

    /// The same, as a read to run anywhere: read, opened and decoded off the main thread (a
    /// transcript's page is big enough that opening its session waited on it), and made now
    /// so it needn't wait for the main thread to start either.
    func cachedReader<T: Decodable & Sendable>(_ type: T.Type, kind: SealedCache.Kind, key: String) -> (@Sendable () async -> T?)? {
        guard let cacheKey else { return nil }
        // The key crosses as its bytes: swift-crypto's isn't Sendable where CryptoKit's is.
        let cache = services.cache, origin = origin, secret = cacheKey.withUnsafeBytes { Data($0) }
        return {
            await Task.detached(priority: .userInitiated) {
                cache.get(T.self, origin: origin, kind: kind, key: key, using: SymmetricKey(data: secret))
            }.value
        }
    }

    /// Seals off the main thread, in the order asked: a live transcript is sealed every few
    /// seconds, and encoding and encrypting its page there stalled the scroll it was
    /// streaming into.
    func cacheSoon<T: Encodable & Sendable>(_ value: T, kind: SealedCache.Kind, key: String) {
        guard let cacheKey else { return }
        let cache = services.cache, origin = origin, secret = cacheKey.withUnsafeBytes { Data($0) }
        Self.sealing.async { try? cache.put(value, origin: origin, kind: kind, key: key, using: SymmetricKey(data: secret)) }
    }

    private static let sealing = DispatchQueue(label: "dev.ealush.ah.native.sealed-cache", qos: .utility)
}

/// What the whole app shares across windows (UIKit scenes): storage, secrets, keys, transport.
struct AppServices: Sendable {
    let database: AppDatabase
    let vault: CredentialVault
    let keys: any DeviceKeyStore
    let transport: any HTTPTransport
    /// This device as other devices see it; `client` is replaced per window.
    var device: DeviceDescriptor
    /// Debug builds and tests may enroll with a loopback host.
    let allowLoopback: Bool
    /// What alerts through the relay are opened with, apart from the sign-ins.
    var alertSecrets: any SecretStore = MemorySecretStore()

    var accounts: AccountRepository { AccountRepository(database: database) }
    var preferences: PreferenceRepository { PreferenceRepository(database: database) }
    var scenes: SceneRepository { SceneRepository(database: database) }
    var cache: SealedCache { SealedCache(database: database) }
    var pushSignIns: PushSignIns { PushSignIns(store: alertSecrets) }
    var pushCounts: PushCounts { PushCounts(store: alertSecrets) }
}

/// The app's shared model: accounts, device preferences, shortcuts, the outbox, and the
/// needs-you count for the icon badge. Windows each get their own `SceneModel` on top.
@MainActor
@Observable
final class AppModel {
    let services: AppServices
    private(set) var accounts: [AccountSession] = []
    let outbox: Outbox
    /// Every scratchpad on this device, for every window (`NotesModel`).
    let notes: NotesModel
    var preferences: DevicePreferences {
        didSet { if preferences != oldValue { try? services.preferences.save(preferences) } }
    }
    var keyBindings: KeyBindings {
        didSet { if keyBindings != oldValue { try? services.preferences.save(keyBindings) } }
    }
    /// A window just showed these sessions (the platform takes their alerts out of
    /// Notification Center: you've seen them).
    @ObservationIgnored var didShowSessions: ((Set<String>) -> Void)?

    /// Where a folder on this device opens (the Mac: `MacFolders`): Finder, or an app that
    /// opens folders, by the name `open -a` takes (`FolderOpener`).
    enum FolderApp: Hashable, Sendable {
        case finder
        case app(String)
        static let terminal = FolderApp.app("Terminal")
    }
    /// Opens a folder on this device's own disk; nil where the platform has no such thing.
    @ObservationIgnored var openFolder: ((String, FolderApp) -> Void)?
    /// Which of `FolderOpener.known` this device has, by name; nil where it has none of them.
    @ObservationIgnored var installedFolderApps: (() -> Set<String>)?

    /// The modifier keys held as a click lands (the Mac), for `SceneModel.openClicked`.
    struct ClickModifiers: OptionSet, Sendable {
        let rawValue: Int
        static let command = ClickModifiers(rawValue: 1)
        static let option = ClickModifiers(rawValue: 2)
    }
    @ObservationIgnored var clickModifiers: (() -> ClickModifiers)?

    /// The sessions closed windows showed, latest last: Reopen (⇧⌘T) brings one back.
    private(set) var closedWindows: [String] = []

    func noteClosedWindow(showing key: String?) {
        guard let key else { return }
        closedWindows.append(key)
        if closedWindows.count > 20 { closedWindows.removeFirst() }
    }

    func takeClosedWindow() -> String? { closedWindows.popLast() }

    /// What this device is called without a name of its own: the system's.
    let systemName: String

    init(services: AppServices) {
        let preferences = services.preferences.device()
        systemName = services.device.name
        // The name chosen in Settings is what the host is told (drafts, where you are, who's
        // watching); it was only ever shown here, and other devices saw the system's.
        var services = services
        if let chosen = preferences.deviceName {
            services.device = DeviceDescriptor(name: DeviceDescriptor.sanitizedName(chosen), client: services.device.client)
        }
        self.services = services
        self.preferences = preferences
        keyBindings = services.preferences.keyBindings()
        let saved = (try? services.accounts.all()) ?? []
        accounts = saved.map { AccountSession(account: $0, credential: try? services.vault.credential(origin: $0.origin), services: services) }
        outbox = Outbox(unsent: UnsentStore(UnsentRepository(database: services.database)))
        notes = NotesModel(repository: NoteRepository(database: services.database), outbox: outbox)
        notes.host = { [weak self] origin in
            guard let account = self?.account(origin: origin), account.origin == origin, account.status == .signedIn else { return nil }
            let state = account.hub.shownState
            return NotesModel.HostLink(api: account.api, hostname: account.hostname, supportsNotes: state?.supports("notes") ?? false, online: account.hub.phase.isUsable && account.hub.hub.state != nil)
        }
        notes.voice = { [weak self] origin in
            let signedIn = self?.accounts.filter { $0.status == .signedIn } ?? []
            guard let account = signedIn.first(where: { $0.origin == origin }) ?? signedIn.first ?? self?.accounts.first else { return nil }
            let hub = account.hub
            return (account.api, { [weak hub] in hub?.state(host: nil)?.supports("voice") ?? false })
        }
        notes.filesHost = { [weak self] origin in
            let signedIn = self?.accounts.filter { $0.status == .signedIn } ?? []
            guard let account = signedIn.first(where: { $0.origin == origin }) ?? signedIn.first ?? self?.accounts.first else { return nil }
            let state = account.hub.state(host: nil)
            return NotesModel.FilesHost(hostname: account.hostname, home: state?.home, completes: state?.supports("folderFiles") ?? false)
        }
        accounts.forEach(wireNotes)
    }

    /// A host's notes moved, or it's back: its synced notes go both ways. Forgotten, its unsent words go.
    private func wireNotes(_ session: AccountSession) {
        let origin = session.origin, unsent = outbox.unsent
        unsent.welcome(origin: origin)
        session.didForget = { unsent.forget(origin: origin) }
        session.hub.onNotes = { [weak self] in
            guard let self else { return }
            Task { await self.notes.sync(origin) }
        }
    }

    /// Accounts whose notes sync (foreground, pull to refresh).
    func syncNotes() {
        let origins = accounts.filter { $0.status == .signedIn }.map(\.origin)
        Task { await notes.syncAll(origins: origins) }
    }

    func account(origin: String?) -> AccountSession? {
        guard let origin else { return accounts.first }
        return accounts.first { $0.origin == origin }
    }

    /// The name other devices see for this one.
    var deviceName: String {
        DeviceDescriptor.sanitizedName(preferences.deviceName ?? systemName)
    }

    func activateAll() {
        accounts.forEach { $0.activate() }
        Task { await endPendingSignIns() }
    }

    /// Tells hosts about sign-ins ended here while they couldn't be reached. Done, refused
    /// (already over) or unknown host: forgotten; still unreachable: kept for next time.
    func endPendingSignIns() async {
        for (origin, token) in services.vault.pendingLogouts() {
            guard let url = URL(string: origin) else {
                try? services.vault.clearPendingLogout(origin: origin)
                continue
            }
            let api = APIClient(origin: url, transport: services.transport, credentials: AccountCredentials(token: token) {}, device: services.device)
            do {
                try await api.logout()
                try? services.vault.clearPendingLogout(origin: origin)
            } catch {
                if case .transport = APIError.wrap(error) { continue }
                try? services.vault.clearPendingLogout(origin: origin)
            }
        }
    }
    func resyncAll() { accounts.forEach { $0.hub.resync() } }
    func restAll() { accounts.forEach { $0.hub.rest() } }
    func wakeAll() {
        accounts.forEach { $0.hub.wake() }
        syncNotes()
        Task { await endPendingSignIns() }
    }

    /// Called for each account when it signs in again; set by the platform (push registration).
    @ObservationIgnored var didSignIn: ((AccountSession) -> Void)? {
        didSet { accounts.forEach(wire) }
    }

    private func wire(_ session: AccountSession) {
        session.didSignIn = { [weak self, weak session] in
            guard let self, let session else { return }
            self.didSignIn?(session)
        }
    }

    /// What leaving a host takes with it, for the question before it; nil: nothing.
    func unsentWarning(_ origin: String) -> String? {
        let n = outbox.unsent.count(origin: origin)
        return n == 0 ? nil : n == 1 ? "A message you wrote and haven’t sent is deleted too." : "\(n) messages you wrote and haven’t sent are deleted too."
    }

    /// Sessions that need you, on every signed-in host.
    var badgeCount: Int {
        accounts.filter { $0.status == .signedIn }.reduce(0) { $0 + $1.hub.inbox(narrow: false).badge }
    }

    enum EnrollError: Error, Equatable, LocalizedError {
        case notAgentHub
        case alreadyEnrolled
        var errorDescription: String? {
            switch self {
            case .notAgentHub: return "That address didn’t answer as Agent House."
            case .alreadyEnrolled: return "This device is already enrolled with that host."
            }
        }
    }

    /// Pair with a host: check it's ah, create a device key, spend the one-time code.
    func enroll(address: String, code: String, label: String) async throws -> AccountSession {
        let endpoint = try HostEndpoint(address, allowLoopback: services.allowLoopback)
        let origin = endpoint.url.absoluteString
        if let existing = accounts.first(where: { $0.origin == origin }) {
            if case .unenrolled = existing.status {} else { throw EnrollError.alreadyEnrolled }
        }
        let anonymous = APIClient(origin: endpoint.url, transport: services.transport, credentials: AccountCredentials(token: nil) {}, device: services.device)
        let hello = try await anonymous.hello()
        guard hello.ah else { throw EnrollError.notAgentHub }
        let key = try services.keys.create(origin: origin)
        do {
            let credential = try await NativeAuth(api: anonymous).enroll(code: code, label: label, key: key)
            let now = Date().timeIntervalSince1970
            let account = Account(origin: origin, hostname: hello.hostname, deviceId: credential.deviceId, label: NativeAuth.sanitizedLabel(label), enrolledAt: now, lastUsedAt: now)
            try services.accounts.save(account)
            try services.vault.save(credential, origin: origin)
            accounts.removeAll { $0.origin == origin }
            let session = AccountSession(account: account, credential: credential, services: services)
            wireNotes(session)
            wire(session)
            accounts.insert(session, at: 0)
            session.activate()
            didSignIn?(session)
            return session
        } catch {
            try? services.keys.delete(origin: origin)
            throw error
        }
    }

    /// Pairs from Setup: signs in, moves the window to the host, then does what can wait. In that
    /// order: a window shows its first host as soon as it's signed in, and moving it closes what's
    /// open, so a move that waited for `later` closed a session opened meanwhile. `later` has a task
    /// of its own: Setup is gone by then, and nothing waits for it.
    func pair(address: String, code: String, label: String, moved: (AccountSession) -> Void, later: @escaping @MainActor () async -> Void) async throws {
        let session = try await enroll(address: address, code: code, label: label)
        moved(session)
        Task { await later() }
    }

    func removeLocally(_ session: AccountSession) async {
        notes.detach(origin: session.origin)
        await session.forget()
        accounts.removeAll { $0.origin == session.origin }
    }

    /// The address Setup starts with after "Pair Again": the host that forgot this device.
    var pairAgainAddress: String?

    /// A host that removed this device: forget it here and pair again with a new code.
    func pairAgain(_ session: AccountSession) async {
        pairAgainAddress = session.origin
        // It's coming back: what's unsent waits here for it.
        session.didForget = nil
        await removeLocally(session)
    }
}
