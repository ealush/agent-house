import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

/// The list the page is tested against too (`packages/protocol/send-to-cases.json`): what Send To starts with, and writes.
private struct SendToCases: Decodable {
    struct Line: Decodable { let title: String, uid: String?, line: String }
    struct Aim: Decodable { let name: String, text: String, was: String, now: String, gives: String }
    struct Message: Decodable { let name: String, text: String, line: String, was: String, now: String, latest: String, gives: String? }
    struct Connected: Decodable { let id: String, name: String, isDefault: Bool }
    struct First: Decodable { let used: [String], starts: String }
    struct Next: Decodable { let used: [String], failed: String, asks: String? }
    struct Fell: Decodable { let name: String, why: String, other: String?, says: String }
    let lines: [Line], aims: [Aim], messages: [Message], subscriptions: [Connected], first: [First], next: [Next], fell: [Fell]

    static let all: SendToCases = {
        let root = (0..<5).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }
        return try! JSONDecoder().decode(SendToCases.self, from: Data(contentsOf: root.appendingPathComponent("packages/protocol/send-to-cases.json")))
    }()
}

@Test func sendToSaysWhichSessionItIsFromOnOneLine() {
    for c in SendToCases.all.lines {
        #expect(SendToWords.fromLine(title: c.title, uid: c.uid) == c.line, "\(c.title)")
        guard let uid = c.uid else { continue }
        #expect(SessionMentions.find(c.line).map(\.uid) == [uid], "the chat draws one link: \(c.line)")
    }
}

@Test func anotherTargetGetsTheLineItUnderstands() {
    for c in SendToCases.all.aims { #expect(SendToWords.aimed(c.text, was: c.was, now: c.now) == c.gives, "\(c.name)") }
}

@Test func anotherSummaryDoesNotWriteOverYourWords() {
    for c in SendToCases.all.messages {
        #expect(SendToWords.withSummary(c.text, line: c.line, was: c.was, now: c.now, latest: c.latest) == c.gives, "\(c.name)")
    }
}

@Test func sendToStartsWithWhatWasUsedLast() {
    let all = SendToCases.all
    let connected = all.subscriptions.map { Subscription(id: $0.id, name: $0.name, baseUrl: "", model: "m", hasKey: true, keyHint: "", isDefault: $0.isDefault, envName: nil) }
    for c in all.first { #expect(SendToWords.firstPick(connected, used: c.used) == c.starts, "\(c.used)") }
    #expect(SendToWords.firstPick([], used: ["none"]) == nil)
    for c in all.next { #expect(SendToWords.nextPick(connected, used: c.used, failed: c.failed)?.id == c.asks, "\(c.used)") }
    for c in all.fell { #expect((c.other.map { SendToWords.fellBack(c.name, c.why, to: $0) } ?? SendToWords.couldnt(c.name, c.why)) == c.says) }
}
