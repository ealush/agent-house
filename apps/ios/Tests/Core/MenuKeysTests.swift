import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// The menu bar's key equivalents (`MenuKeys.swift`): UIKit refuses a whole menu holding a key
// equivalent another item has, which on the Mac and iPad emptied the menu bar of the Go, Session
// and Workspace menus (Search's ⌘F, New Note's ⌥⌘N and Toggle Sidebar's ⌃⌘S were the system's too).

@Test func aMenuItemPrefersItsCommandChord() {
    #expect(KeyBindings().menuChord("go-search") == Chord("f", meta: true))
    #expect(KeyBindings().menuChord("switcher") == Chord("k", meta: true))
}

@Test func aChordTheSystemHoldsGivesWayToTheCommandsNextOne() {
    // Edit ▸ Find's ⌘F and File ▸ New Window's ⌥⌘N, as iPad's menu bar has them.
    let taken: Set<Chord> = [Chord("f", meta: true), Chord("n", meta: true, alt: true)]
    #expect(KeyBindings().menuChord("go-search", taken: taken) == Chord("f", meta: true, shift: true))
    #expect(KeyBindings().menuChord("new-note", taken: taken) == Chord("n", meta: true, alt: true, shift: true))
    // Past its ⌘ chords, the command's next one.
    let more = taken.union([Chord("f", meta: true, shift: true)])
    #expect(KeyBindings().menuChord("go-search", taken: more) == Chord("5", ctrl: true, shift: true))
    // A command with nothing else to fall back on shows no key equivalent at all.
    let rebound = KeyBindings(overrides: ["new-note": [Chord("n", meta: true, alt: true)]])
    #expect(rebound.menuChord("new-note", taken: taken) == nil)
}

@Test func chordsThatEditTextNeverJoinTheMenu() {
    // The box applies them only at its edge; a menu key equivalent would take them everywhere.
    #expect(KeyBindings().menuChord("close-pane") == nil)
    #expect(KeyBindings().menuChord("focus-pane-left") == nil)
}

@Test func aTwoKeyChordIsNoMenuKeyEquivalent() {
    let bindings = KeyBindings(overrides: ["rename": [Chord("k", ctrl: true, then: Chord("r"))]])
    #expect(bindings.menuChord("rename") == nil)
}

@Test func theDefaultMenuChordsNeverRepeatOneAnother() {
    let ids = CommandCatalog.all.map(\.id)
    let chosen = KeyBindings().menuChords(ids, taken: [])
    #expect(Set(chosen.values).count == chosen.count)
    // And none of the defaults had to give way to another: each got what it'd get alone.
    for id in ids { #expect(chosen[id] == KeyBindings().menuChord(id), "\(id)") }
}

@Test func theFirstCommandInMenuOrderKeepsASharedChord() {
    let bindings = KeyBindings(overrides: ["pin": [Chord("y", meta: true)], "rename": [Chord("y", meta: true)]])
    let chosen = bindings.menuChords(["rename", "pin"], taken: [])
    #expect(chosen["rename"] == Chord("y", meta: true))
    #expect(chosen["pin"] == nil)
}
