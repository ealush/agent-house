import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// Settings ▸ Shortcuts ▸ Send messages with (`DevicePreferences.sendKey`): Return, or ⌘Return.

@Test func returnSendsUntilChosenOtherwise() throws {
    #expect(DevicePreferences().sendKey == .return)
    // Preferences saved before the setting existed keep Return.
    let older = try JSONDecoder().decode(DevicePreferences.self, from: Data("{}".utf8))
    #expect(older.sendKey == .return)
    var chosen = DevicePreferences()
    chosen.sendKey = .commandReturn
    #expect(try JSONDecoder().decode(DevicePreferences.self, from: JSONEncoder().encode(chosen)).sendKey == .commandReturn)
}

@Test func theBoxNamesTheKeysThatSendNow() {
    let plain = ComposerModelHints.working(commandSends: false)
    #expect(plain.contains("↵ on empty steers the next") && plain.contains("⌘↵ sends now"))
    let command = ComposerModelHints.working(commandSends: true)
    #expect(command.contains("⌘↵ on empty steers the next") && command.contains("⇧⌘↵ sends now"))
}

private enum ComposerModelHints {
    static func working(commandSends: Bool) -> String {
        ComposerModel.placeholder(isShell: false, working: true, queued: 1, touchOnly: false, commandSends: commandSends)
    }
}
