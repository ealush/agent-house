import Foundation

// Which key equivalent each command carries in the menu bar. UIKit refuses a whole menu that
// repeats a key equivalent another item already holds (silently: `insertSibling` simply does
// nothing), so one clash with a system item (Edit ▸ Find on ⌘F, a rebinding onto ⌘C) would take
// every command beside it out of the menu bar. A chord that's taken stays a working shortcut
// wherever the system item doesn't answer it; it just isn't the menu item's key equivalent.

extension KeyBindings {
    /// The chord a command's menu item shows and answers: its ⌘ chord where it has one (as
    /// the menu bar and the ⌘-hold overlay expect), else its first one-key chord, skipping any
    /// in `taken`. None for a command that also edits text (`Command.field`: the box applies
    /// it only at its edge, so the menu must never take it) or that has only two-key chords
    /// (a menu key equivalent is one key).
    func menuChord(_ id: CommandID, taken: Set<Chord> = []) -> Chord? {
        guard let command = CommandCatalog.byID[id], command.field == nil else { return nil }
        let singles = chords(id).filter { !$0.isSequence && !taken.contains($0) }
        return singles.first { $0.meta } ?? singles.first
    }

    /// Every command's menu chord in `order`, each one taken before the next is chosen, so no
    /// two items share a key equivalent and none repeats one of `taken` (the system's own).
    func menuChords(_ order: [CommandID], taken: Set<Chord>) -> [CommandID: Chord] {
        var taken = taken
        var out: [CommandID: Chord] = [:]
        for id in order {
            guard let chord = menuChord(id, taken: taken) else { continue }
            out[id] = chord
            taken.insert(chord)
        }
        return out
    }
}
