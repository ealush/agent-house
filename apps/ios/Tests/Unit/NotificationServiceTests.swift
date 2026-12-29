#if !SWIFT_PACKAGE && canImport(UIKit)
import CryptoKit
import Foundation
import Testing
import UserNotifications
@testable import AgentHubNative

// The notification extension's own class, called as iOS calls it. That iOS starts it for a push can't be
// seen in a simulator: `simctl push` goes past it.

/// Every content it was asked to show.
private final class Shown: @unchecked Sendable {
    private let lock = NSLock()
    private var contents: [UNNotificationContent] = []

    func take(_ content: UNNotificationContent) { lock.withLock { contents.append(content) } }
    var titles: [String] { lock.withLock { contents.map(\.title) } }

    func wait() async throws -> UNNotificationContent? {
        for _ in 0..<100 where titles.isEmpty { try await Task.sleep(for: .milliseconds(50)) }
        return lock.withLock { contents.first }
    }
}

private let box = "https://box.example", desk = "https://desk.example"

private func request(_ secret: Data) throws -> UNNotificationRequest {
    let inside: [String: Any] = [
        "v": 1, "at": Date().timeIntervalSince1970,
        "aps": ["alert": ["title": "Rotate keys needs you", "body": "./rotate.sh"], "badge": 2, "sound": "default", "thread-id": "service-test", "interruption-level": "time-sensitive", "category": "AH_APPROVAL"],
        "ah": ["v": 1, "host": "box", "route": "u1", "event": "waiting", "waiting": 2, "prompt": "f00d"],
    ]
    let json = try JSONSerialization.data(withJSONObject: inside)
    var plain = [UInt8(json.count >> 8), UInt8(json.count & 0xFF)] + [UInt8](json)
    plain += [UInt8](repeating: 0, count: 2048 - plain.count)
    let key = HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: secret), info: Data(PushBox.info.utf8), outputByteCount: 32)
    let sealed = try #require(try AES.GCM.seal(plain, using: key, authenticating: Data("ah-push/1/alert".utf8)).combined)
    let content = UNMutableNotificationContent()
    content.title = "Agent House"
    content.body = "Something needs a look"
    content.sound = .default
    content.userInfo = ["ah": ["v": 2, "box": Base64URL.encode(sealed)]]
    return UNNotificationRequest(identifier: "service-test", content: content, trigger: nil)
}

@Test func theExtensionShowsWhatsInTheBoxAndKeepsTheCount() async throws {
    let store = MemorySecretStore(), secret = PushBox.newSecret()
    try PushSignIns(store: store).set(PushSignIn(sender: "a", secret: secret), origin: box)
    try PushCounts(store: store).save([desk: 3])
    let shown = Shown(), service = NotificationService(store: store)
    service.didReceive(try request(secret)) { shown.take($0) }
    let content = try #require(try await shown.wait())
    #expect(content.title == "Rotate keys needs you" && content.body == "./rotate.sh")
    #expect(content.badge == 5 && content.sound != nil && content.threadIdentifier == "service-test")
    #expect(content.categoryIdentifier == "AH_APPROVAL" && content.interruptionLevel == .timeSensitive)
    #expect(PushCounts(store: store).all() == [box: 2, desk: 3])
    // What the app reads back at a tap: from the box.
    let read = try #require(PushPayload(content.userInfo, pushed: true) { (try? PushSignIns(store: store).all()) ?? [:] })
    #expect(read.origin == box && read.prompt == "f00d")
    // Out of time afterwards: it's shown already.
    service.serviceExtensionTimeWillExpire()
    #expect(shown.titles == ["Rotate keys needs you"])
}

@Test func theExtensionLeavesThePlaceholderWhereItCantOpenTheBox() async throws {
    struct Shut: SecretStore {
        func data(for account: String) throws -> Data? { throw CancellationError() }
        func set(_ data: Data?, for account: String) throws { throw CancellationError() }
    }
    let strangers = MemorySecretStore()
    try PushSignIns(store: strangers).set(PushSignIn(sender: "a", secret: PushBox.newSecret()), origin: box)
    // Somebody else's box; no sign-in here any more; before the first unlock after a restart.
    for store in [strangers, MemorySecretStore(), Shut()] as [any SecretStore] {
        let shown = Shown(), service = NotificationService(store: store)
        service.didReceive(try request(PushBox.newSecret())) { shown.take($0) }
        let content = try #require(try await shown.wait())
        #expect(content.title == "Agent House" && content.body == "Something needs a look")
        #expect(PushCounts(store: store).all().isEmpty)
        service.serviceExtensionTimeWillExpire()
        #expect(shown.titles.count == 1)
    }
}

@Test func anOpenedAlertReplacesThePlaceholdersWords() throws {
    let words = AlertWords(title: "Rotate keys needs you", body: "", badge: 5, sound: false, thread: "u1", category: "AH_APPROVAL", timeSensitive: true, userInfo: ["ah": ["route": "u1"]], origin: "https://a.example", count: 2)
    let content = UNMutableNotificationContent()
    content.title = "Agent House"
    content.body = "Something needs a look"
    content.sound = .default
    words.write(to: content)
    #expect(content.title == "Rotate keys needs you" && content.body.isEmpty, "a private one keeps nothing of the placeholder")
    #expect(content.badge == 5 && content.sound == nil && content.threadIdentifier == "u1")
    #expect(content.categoryIdentifier == "AH_APPROVAL" && content.interruptionLevel == .timeSensitive)
    #expect((content.userInfo["ah"] as? [String: String]) == ["route": "u1"])
}
#endif
