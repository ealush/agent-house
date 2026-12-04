import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// One keymap for both clients: `packages/protocol/keymap.json` holds every command's default
// chords, and the web reads it. The app keeps its catalog in Swift (it builds with Apple's tools
// alone), so this holds `CommandCatalog` to that file, as `apps/server/test/keymap.test.ts` does
// from the server's side.

/// `packages/protocol/keymap.json`, from this file (`apps/ios/Tests/Core/…`: five levels below the root).
private let keymapURL = (0..<5).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }
    .appendingPathComponent("packages/protocol/keymap.json")

private struct Keymap: Decodable {
    struct Entry: Decodable {
        let chords: [String]
        let only: String?
        /// The Mac's own (`CommandCatalog.mac`): in the Mac Catalyst build only.
        let mac: Bool?
        /// The Mac Catalyst build's chords, where they aren't `chords`.
        let macChords: [String]?
    }
    let commands: [String: Entry]
}

/// "ctrl+alt+shift+meta+key", the keymap's way of writing a chord ("Space" for " "); a two-key
/// chord's steps spaced ("ctrl+k ctrl+s").
private func chordText(_ chord: Chord) -> String {
    chord.steps.map { step in
        var parts: [String] = []
        if step.ctrl { parts.append("ctrl") }
        if step.alt { parts.append("alt") }
        if step.shift { parts.append("shift") }
        if step.meta { parts.append("meta") }
        parts.append(step.key == " " ? "Space" : step.key)
        return parts.joined(separator: "+")
    }.joined(separator: " ")
}

@Test func theAppsDefaultChordsAreTheSharedKeymaps() throws {
    let keymap = try JSONDecoder().decode(Keymap.self, from: Data(contentsOf: keymapURL))
    #if targetEnvironment(macCatalyst)
    let macBuild = true
    #else
    let macBuild = false
    #endif
    var drift: [String] = []
    for command in CommandCatalog.all {
        let id = command.id.rawValue
        guard let entry = keymap.commands[id], entry.only != "web" else {
            drift.append("\(id): not in the keymap for the app")
            continue
        }
        let chords = command.chords.map(chordText)
        let want = macBuild ? entry.macChords ?? entry.chords : entry.chords
        if chords != want { drift.append("\(id): app \(chords), keymap \(want)") }
    }
    let app = Set(CommandCatalog.all.map(\.id.rawValue))
    for (id, entry) in keymap.commands where entry.only != "web" && (entry.mac != true || macBuild) && !app.contains(id) {
        drift.append("\(id): in the keymap for the app, which has no such command")
    }
    #expect(drift.isEmpty, "\(drift.sorted())")
}
