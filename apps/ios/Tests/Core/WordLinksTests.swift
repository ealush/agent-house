import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

/// "[shown](where it goes)" for each address, the plain words as they are.
private func drawn(_ text: String) -> String {
    WordLinks.pieces(text).map { piece in piece.url.map { "[\(piece.words)](\($0.absoluteString))" } ?? piece.words }.joined()
}

/// The addresses in a text, whole, as they open.
private func opens(_ text: String) -> [String] { WordLinks.pieces(text).compactMap { $0.url?.absoluteString } }

// The browser goes by the same cases: what opens in one opens in the other, under the same words.

@Test func anAddressInWordsOpens() {
    #expect(drawn("Is https://orbit.example/docs right?") == "Is [orbit.example/docs](https://orbit.example/docs) right?")
    #expect(drawn("http://orbit.example") == "[orbit.example](http://orbit.example)")
    #expect(drawn("HTTPS://Orbit.Example/Docs") == "[orbit.example/Docs](HTTPS://Orbit.Example/Docs)")
    #expect(opens("https://a.example/1 and\nhttps://b.example/2") == ["https://a.example/1", "https://b.example/2"])
    #expect(drawn("no address here: a://b, ://, https") == "no address here: a://b, ://, https")
    #expect(WordLinks.pieces("").isEmpty)
}

@Test func onlyWebAddressesOpen() {
    for other in ["javascript:alert(1)", "file:///etc/hosts", "ftp://orbit.example/x", "agenthouse://orbit/x", "mailto:a@orbit.example", "orbit.example/docs",
                  "git+https://orbit.example/x", "xhttps://orbit.example/x", "https://", "https://...", "https://?q=1", "https:///x"] {
        #expect(opens("See \(other) now") == [], "\(other)")
        #expect(drawn("See \(other) now") == "See \(other) now")
    }
}

@Test func theSentencesOwnSignsArentTheAddresss() {
    for end in [".", ",", ";", ":", "!", "?", "…", "...", "?!", "\"", "'", "”", "’", "»", ">", "`", ")", "]", "}", ").", ")?", "**"] {
        #expect(opens("See https://orbit.example/docs\(end) Then") == ["https://orbit.example/docs"], "\(end)")
        #expect(drawn("See https://orbit.example/docs\(end)") == "See [orbit.example/docs](https://orbit.example/docs)\(end)", "\(end)")
    }
    #expect(drawn("(https://orbit.example/docs)") == "([orbit.example/docs](https://orbit.example/docs))")
    #expect(drawn("[docs](https://orbit.example/docs)") == "[docs]([orbit.example/docs](https://orbit.example/docs))")
    #expect(opens("[https://orbit.example/a](https://orbit.example/b)") == ["https://orbit.example/a", "https://orbit.example/b"])
    #expect(opens("“https://orbit.example/a”, ראו https://orbit.example/b.") == ["https://orbit.example/a", "https://orbit.example/b"])
    // One that opened inside it is its own.
    #expect(opens("(see https://orbit.example/wiki/House_(agent))") == ["https://orbit.example/wiki/House_(agent)"])
    #expect(opens("https://orbit.example/wiki/House_(agent).") == ["https://orbit.example/wiki/House_(agent)"])
    // The same signs further in are the address's.
    #expect(opens("https://orbit.example/a.b,c;d:e!f/") == ["https://orbit.example/a.b,c;d:e!f/"])
}

@Test func theHostIsWholeAndFirst() {
    // Who it says it is before the @ isn't where it goes.
    #expect(drawn("https://bank.example@evil.example/in") == "[evil.example/in](https://bank.example@evil.example/in)")
    #expect(drawn("https://bank.example:443@evil.example/") == "[evil.example](https://bank.example:443@evil.example/)")
    #expect(drawn("https://bank.example\\@evil.example/") == "[bank.example](https://bank.example)\\@evil.example/")
    #expect(WordLinks.shown("https://orbit.example:8443/x") == "orbit.example:8443/x")
    #expect(WordLinks.shown("https://orbit.example:443/x") == "orbit.example/x")
    #expect(WordLinks.shown("http://[::1]:3000/x") == "[::1]:3000/x")
    #expect(WordLinks.pieces("http://[::1]:3000/a[1].").count == 2)
    // However long it is.
    let long = "bank.example.\(String(repeating: "a", count: 40)).evil.example"
    #expect(WordLinks.shown("https://\(long)") == long)
    #expect(WordLinks.shown("https://\(long)/in") == "\(long)…")
    // Letters of another alphabet that look like these: never shown as if they were.
    let lookalike = WordLinks.shown("https://b\u{0430}nk.example/in")
    #expect(lookalike == nil || lookalike?.hasPrefix("xn--") == true, "\(lookalike ?? "")")
    // Nothing that turns the writing round gets into it.
    #expect(opens("https://orbit.example/\u{202E}gpj.exe") == ["https://orbit.example/"])
    #expect(WordLinks.shown("https://orbit.example/%E2%80%AEx") == "orbit.example/%E2%80%AEx")
}

@Test func aLongPathAndAnyQueryEndInDots() {
    #expect(WordLinks.shown("https://claude.ai/artifact/HnSJQWAXegQAzbAYmAbCdEfGhIjK") == "claude.ai/artifact/HnSJQWAXegQAzbAYmAbCd…")
    #expect(WordLinks.shown("https://orbit.example/\(String(repeating: "a", count: 26))") == "orbit.example/\(String(repeating: "a", count: 26))")
    #expect(WordLinks.shown("https://orbit.example/\(String(repeating: "a", count: 27))") == "orbit.example/\(String(repeating: "a", count: 26))…")
    #expect(WordLinks.shown("https://orbit.example/in?token=1") == "orbit.example/in…")
    #expect(WordLinks.shown("https://orbit.example/?q=1") == "orbit.example…")
    #expect(WordLinks.shown("https://orbit.example/docs#part") == "orbit.example/docs…")
}

private func cut(_ text: String, _ limit: Int) -> [String] { AskParts.codeSpans(text, limit: limit).map(\.words) }

@Test func theCutIsNeverInsideAnAddress() {
    let text = "ab https://orbit.example/docs, gh"
    // Before it, at its first letter, inside it, and at its end.
    #expect(cut(text, 2) == ["ab", "…"])
    #expect(cut(text, 3) == ["ab ", "…"])
    for limit in 4...28 { #expect(cut(text, limit) == ["ab ", "…"], "\(limit)") }
    #expect(cut(text, 29) == ["ab https://orbit.example/docs", "…"])
    #expect(cut(text, 30) == ["ab https://orbit.example/docs,", "…"])
    // The text begins with it: whole. With nothing after it nothing is left out, and nothing says so.
    #expect(cut("https://orbit.example/docs, gh", 10) == ["https://orbit.example/docs", "…"])
    #expect(cut("https://orbit.example/docs", 10) == ["https://orbit.example/docs"])
    #expect(!AskParts.isCut("https://orbit.example/docs", limit: 10))
    #expect(cut("`ab`https://orbit.example/docs", 10) == ["ab", "…"])
    #expect(AskParts.isCut(text, limit: 10))
    #expect(!AskParts.isCut("ab `cd`", limit: 5))
    #expect(AskParts.isCut("abcdef", limit: 3))
    #expect(cut("https://orbit.example/docs`cd` ef", 10) == ["https://orbit.example/docs", "…"])
    // In code it's code, cut like the rest.
    #expect(cut("`https://orbit.example/docs`", 10) == ["https://or", "…"])
}

@Test func aTextFullOfAddressesIsReadInOneGo() {
    for text in [String(repeating: "https://orbit.example/a ", count: 5_000), "https://orbit.example/" + String(repeating: "(", count: 100_000) + String(repeating: ")", count: 100_000),
                 String(repeating: "https://", count: 20_000), String(repeating: "https://a.example)", count: 10_000), "https://orbit.example/a" + String(repeating: ".", count: 200_000)] {
        let took = ContinuousClock().measure { _ = WordLinks.pieces(text) }
        print("WordLinks: \(text.count) letters in \(took)")
        #expect(took < .seconds(2), "\(took)")
    }
}
