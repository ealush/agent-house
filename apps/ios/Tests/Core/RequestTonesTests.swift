import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// What waits on your answer is a card like the others, in ah's palettes and in every theme: no ground of the
// accent's, every word on it reads, and what's code or a mark on it is seen.

private let palettes: [(name: String, palette: ThemePalette)] = [("ah, dark", .dark), ("ah, light", .light)] + BuiltinPalette.all.map { ($0.name, $0.palette) }

@Test func aRequestIsACardLikeAListsOwn() {
    #expect(palettes.count == 17)
    for (name, palette) in palettes {
        let listed = RequestTones(palette, reading: false), asked = RequestTones(palette, reading: true)
        #expect(listed.card == CardTones(palette).card, "\(name): the Inbox's own card")
        let off = ThemePalette.contrast(asked.card, palette.reading)
        #expect(palette.isDark ? off >= 1.22 : asked.card == listed.card, "\(name): off a conversation's ground \(off)")
        for (place, tones) in [("list", listed), ("conversation", asked)] {
            #expect(ThemePalette.contrast(tones.line, tones.card) >= 1.36, "\(name), \(place): its line")
            #expect(ThemePalette.contrast(tones.strongLine, tones.card) >= 3, "\(name), \(place): its line with more contrast")
        }
    }
}

@Test func everyWordOnARequestReads() {
    for (name, palette) in palettes {
        for reading in [false, true] {
            let tones = RequestTones(palette, reading: reading)
            for (which, ground) in [("the card", tones.card), ("the command's", tones.box)] {
                for (word, color) in [("text", palette.text), ("text2", tones.text2), ("muted", tones.muted), ("faint", tones.faint)] {
                    let reads = ThemePalette.contrast(color, ground)
                    #expect(reads >= 4.5, "\(name), reading \(reading): \(word) on \(which) \(reads)")
                }
            }
            #expect(ThemePalette.contrast(tones.mark, tones.card) >= 4.5, "\(name), reading \(reading): its mark")
        }
    }
}

/// The command is set in: seen on the card without a line round it, and no paler in a conversation than in a list.
@Test func theCommandIsSetIntoItsCard() {
    for (name, palette) in palettes {
        let tones = [false, true].map { RequestTones(palette, reading: $0) }
        let off = tones.map { ThemePalette.contrast($0.box, $0.card) }
        for (tones, off) in zip(tones, off) {
            #expect(off >= 1.14, "\(name): \(off)")
            #expect(ThemePalette.luminance(tones.box) < ThemePalette.luminance(tones.card), "\(name): deeper than the card")
        }
        #expect(off[1] >= off[0] - 0.02, "\(name): in a conversation \(off[1]), in a list \(off[0])")
    }
}
