import os
import UserNotifications

/// Opens an alert that came through the relay before iOS shows it (`AlertWords`), also with the app closed.
/// It has no network and no sign-in: only the secrets that open boxes (`AlertsKeychainGroup`). Whatever goes
/// wrong, the placeholder is shown as it came. Its target is `Notify/`; it's compiled here too, for the tests.
final class NotificationService: UNNotificationServiceExtension {
    private let showing = OSAllocatedUnfairLock<Showing?>(initialState: nil)
    private let store: any SecretStore

    override convenience init() { self.init(store: KeychainSecretStore.alerts()) }

    init(store: any SecretStore) {
        self.store = store
        super.init()
    }

    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        let show = Showing(request.content, contentHandler)
        showing.withLock { $0 = show }
        let counts = PushCounts(store: store)
        guard let signIns = try? PushSignIns(store: store).all(),
              let words = AlertWords(request.content.userInfo, signIns: signIns, counts: counts.all()),
              let content = request.content.mutableCopy() as? UNMutableNotificationContent else { return show.now() }
        words.write(to: content)
        show.content = content
        if let count = words.count { try? counts.save(counts.all().merging([words.origin: count]) { $1 }) }
        // The older alerts of this session go first; then it's shown.
        let older = words.older
        UNUserNotificationCenter.current().getDeliveredNotifications { delivered in
            let old = older.among(delivered.map { .init(id: $0.request.identifier, thread: $0.request.content.threadIdentifier, userInfo: $0.request.content.userInfo) })
            guard !old.isEmpty else { return show.now() }
            UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: old)
            // Asked once more, so that they're out before iOS stops this extension.
            UNUserNotificationCenter.current().getDeliveredNotifications { _ in show.now() }
        }
    }

    /// Out of time: what there is by now.
    override func serviceExtensionTimeWillExpire() { showing.withLock { $0 }?.now() }
}

/// An alert on its way to being shown, once, from whichever thread gets there first.
private final class Showing: @unchecked Sendable {
    private let lock = NSLock()
    private var current: UNNotificationContent
    private var handler: ((UNNotificationContent) -> Void)?

    init(_ content: UNNotificationContent, _ handler: @escaping (UNNotificationContent) -> Void) {
        current = content
        self.handler = handler
    }

    var content: UNNotificationContent {
        get { lock.withLock { current } }
        set { lock.withLock { current = newValue } }
    }

    func now() {
        let (show, content) = lock.withLock {
            defer { handler = nil }
            return (handler, current)
        }
        show?(content)
    }
}
