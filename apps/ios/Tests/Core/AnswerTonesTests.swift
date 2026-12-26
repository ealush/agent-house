import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// Every answer looks like a button, on ah's cards and on any theme's: a ground or an edge you can
// tell from the card, and words that read on it.

private let palettes: [(name: String, palette: ThemePalette)] = [("ah, dark", .dark), ("ah, light", .light)] + BuiltinPalette.all.map { ($0.name, $0.palette) }

private let places: [AnswerTones.Place] = [.card, .asked, .surface, .reading, .notice]

@Test func anAnswerStandsOffWhatsUnderItInEveryPalette() {
    #expect(palettes.count == 17)
    for (name, palette) in palettes {
        for place in places {
            let tones = AnswerTones(palette, on: place)
            let ground = AnswerTones.ratio(tones.ground, tones.under), edge = AnswerTones.ratio(tones.edge, tones.under)
            // On a card its edge makes the button: 3 to 1, and the card's own ground in it.
            let asked = place != .surface && place != .reading
            #expect(edge >= (asked ? 3 : palette.isDark ? 2.47 : 1.8), "\(name), \(place): edge \(edge)")
            #expect(asked ? tones.ground == tones.under : palette.isDark ? ground >= 1.36 : tones.ground == "#ffffff", "\(name), \(place): ground \(ground)")
            #expect(AnswerTones.ratio(tones.filledEdge, tones.under) >= 3, "\(name), \(place): the filled one's edge")
            // The picked one, and all of them with Increase Contrast, seen from both sides.
            for (which, color) in [("picked", tones.picked), ("strong", tones.strong)] {
                #expect(min(AnswerTones.ratio(color, tones.ground), AnswerTones.ratio(color, tones.under)) >= 3, "\(name), \(place): \(which)")
            }
            #expect(AnswerTones.ratio(tones.pressed, tones.ground) >= 1.1, "\(name), \(place): a press is seen")
            #expect(AnswerTones.ratio(tones.hovered, tones.ground) >= 1.04, "\(name), \(place): the pointer is seen")
        }
    }
}

@Test func anAnswersWordsReadOnItsGroundInEveryPalette() {
    for (name, palette) in palettes {
        for place in places {
            let tones = AnswerTones(palette, on: place)
            // As it lies, under the pointer and pressed, and each with `code` on it.
            for (state, ground) in [("still", tones.ground), ("hovered", tones.hovered), ("pressed", tones.pressed)] {
                for behind in [ground, tones.behindCode(ground)] {
                    let words = AnswerTones.ratio(palette.text, behind), quiet = AnswerTones.ratio(tones.quiet, behind)
                    #expect(words >= 4.5, "\(name), \(place), \(state): its words \(words)")
                    #expect(quiet >= 4.5, "\(name), \(place), \(state): what's under them \(quiet)")
                }
            }
            let filled = [tones.filled, tones.filledHovered, tones.filledPressed].map { AnswerTones.ratio(palette.accentInk, $0) }
            #expect(filled.allSatisfy { $0 >= 4.5 }, "\(name): the filled one's word \(filled)")
            // Your own words, on the card itself.
            #expect(AnswerTones.ratio(tones.hint, tones.under) >= 4.5, "\(name), \(place): an empty field")
        }
    }
}

private func drawn(_ text: String, limit: Int? = nil) -> [String] {
    AskParts.codeSpans(text, limit: limit).map { $0.block ? "[\($0.words)]" : $0.code ? "<\($0.words)>" : $0.words }
}

@Test func whatStandsInBackticksIsCodeWithoutTheTicks() {
    #expect(drawn("Merge `orbit-web` before the release?") == ["Merge ", "<orbit-web>", " before the release?"])
    #expect(drawn("`main`") == ["<main>"])
    #expect(drawn("plain words") == ["plain words"])
    #expect(drawn("``a ` tick``") == ["<a ` tick>"])
    #expect(drawn("`` `x` ``") == ["<`x`>"])
    // Nothing else is read as Markdown.
    #expect(drawn("only *.ts and *.js") == ["only *.ts and *.js"])
    // A tick without a partner is one.
    #expect(drawn("a ` alone") == ["a ` alone"])
    #expect(drawn("").isEmpty)
}

/// The web's own cases (`apps/server/test/answers.test.ts`): what one shows as code, the other does.
@Test func whatStandsBetweenFencesIsABlockWithoutItsLanguage() {
    #expect(drawn("Drop `node:sqlite` for `a`?") == ["Drop ", "<node:sqlite>", " for ", "<a>", "?"])
    #expect(drawn("``a `b` c``") == ["<a `b` c>"])
    #expect(drawn("Run this:\n```sh\npnpm test\npnpm build\n```\nThen go on.") == ["Run this:", "[pnpm test\npnpm build]", "Then go on."])
    // A fence of more ticks holds one of three; two blocks can follow each other.
    #expect(drawn("````js\n```\nhi\n````") == ["[```\nhi]"])
    #expect(drawn("```\na\n```\n```\nb\n```") == ["[a]", "[b]"])
    #expect(drawn("`printf 'a  b'`") == ["<printf 'a  b'>"])
    // A tick that sets nothing off is a character like any other, and so is one whose pair is on another line.
    for plain in ["No code here", "a ` alone", "one ` here\nand ` there", "``", "``name`", "```js\nno end"] { #expect(drawn(plain) == [plain]) }
    // An empty block, and lines that end as Windows ends them.
    #expect(drawn("```\n```") == ["[]"])
    #expect(drawn("a\r\n```sh\r\nls\r\n```\r\nb").contains { $0.hasPrefix("[ls") })
}

/// However an agent's ticks fall, reading them takes one pass.
@Test func ticksInALongTextAreReadInOnePass() {
    func filled(_ piece: String) -> (Int) -> String { { String(repeating: piece, count: $0 / piece.count) } }
    // Runs of 1, 2, 3 … ticks, none of which closes; and fences each a tick shorter than the last.
    func runs(_ length: Int) -> ClosedRange<Int> { 1...Int(Double(length * 2).squareRoot()) }
    let texts: [(String, (Int) -> String)] = [
        ("one run of ticks", filled("`")), ("closed one after another", filled("`a` ")), ("ticks and letters", filled("`a")),
        ("runs that never close", { runs($0).map { String(repeating: "`", count: $0) + "a" }.joined() }),
        ("one open, then others", { "`" + filled("``a``b")($0) }), ("no tick", filled("word ")),
        ("spaces in code", { "`" + filled(" ")($0) + "`" }),
        ("fences that never end", filled("```js\n")), ("one fence, then spaces", { "```\n" + filled(" ")($0) }), ("a run and a longer one", filled("` `` ")),
        ("blocks one after another", filled("```js\nx\n```\n")),
        ("fences each shorter", { runs($0).reversed().map { String(repeating: "`", count: $0 + 2) + "js\n" }.joined() }),
    ]
    let short = 4_000
    for (name, text) in texts {
        // Reading the rest again for every run grows slowest of what could go wrong: a longer text tells it apart.
        let times = name == "runs that never close" ? 256 : 64
        let small = text(short), large = text(short * times)
        let grew = growth(times, small: { _ = AskParts.codeSpans(small) }, large: { _ = AskParts.codeSpans(large) })
        print("growth, \(name): \((grew * 100).rounded() / 100)")
        #expect(grew < onePass, "\(name): \(grew)")
    }
}

@Test func aLongQuestionIsCutByWhatIsReadNotByItsTicks() {
    #expect(drawn("ab `cdef` gh", limit: 5) == ["ab ", "<cd>", "…"])
    #expect(drawn("ab `cd`", limit: 5) == ["ab ", "<cd>"])
    #expect(drawn("abcdef", limit: 3) == ["abc", "…"])
}
