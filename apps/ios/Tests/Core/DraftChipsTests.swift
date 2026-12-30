import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

/// A host that keeps one draft: what was PUT, answered on GET.
private actor DraftHost {
    /// The draft as JSON, or none.
    var draft: Data?
    func set(_ json: Data?) { draft = json }
    var refuses = false
    func refuse(_ on: Bool) { refuses = on }
    /// The draft as an object, for the tests to read.
    var saved: [String: String] {
        guard let draft, let object = try? JSONSerialization.jsonObject(with: draft) as? [String: Any] else { return [:] }
        return object.mapValues { value in value as? String ?? "\(value)" }
    }
}

private struct DraftTransport: HTTPTransport {
    let host: DraftHost

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let url = request.url!
        let ok = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
        if url.path == "/api/prompts" { return (Data("[]".utf8), ok) }
        if url.path.hasSuffix("/draft"), request.httpMethod == "PUT" {
            if await host.refuses { throw URLError(.networkConnectionLost) }
            let body = (try? JSONSerialization.jsonObject(with: request.httpBody ?? Data())) as? [String: Any] ?? [:]
            var draft = body
            draft["at"] = 1
            await host.set(try JSONSerialization.data(withJSONObject: draft))
        }
        let draft = await host.draft.map { String(decoding: $0, as: UTF8.self) } ?? "null"
        return (Data(#"{"draft":\#(draft)}"#.utf8), ok)
    }

    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { fatalError("not used") }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

@MainActor
private func box(_ host: DraftHost, keepsParts: Bool) -> ComposerModel {
    let api = APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: DraftTransport(host: host), credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c1"))
    let composer = ComposerModel(api: api, outbox: Outbox(), key: "s1", uid: "s1", isShell: false, draftDebounce: .seconds(3600))
    composer.drafts.sendsParts = { keepsParts }
    return composer
}

@MainActor
@Test func aDraftsChipsAndQuotesComeBackWhereTheyWere() async {
    let host = DraftHost()
    let typed = box(host, keepsParts: true)
    typed.addSnippet(kind: .quote, body: "The cache misses on every\nsecond request.", source: "Claude")
    typed.addSnippet(kind: .paste, body: "line one\nline two")
    typed.insert("Why?")
    await typed.background()

    // Opened afresh (a relaunch, another device): the chips over the words again, not "> …".
    let opened = box(host, keepsParts: true)
    await opened.open()
    #expect(opened.snippets.map(\.kind) == [.paste, .quote])
    #expect(opened.snippets.last?.source == "Claude")
    #expect(opened.snippets.last?.body == "The cache misses on every\nsecond request.")
    #expect(opened.text == "\u{FFFC}\nWhy?")
    #expect(opened.draftText == typed.draftText)

    // Further quotes are in the text alone, and come back from it.
    typed.addSnippet(kind: .quote, body: "Rebuilt at night.")
    typed.insert("Hourly.")
    await typed.background()
    let later = box(host, keepsParts: true)
    await later.open()
    #expect(later.snippets.map(\.body) == ["line one\nline two", "The cache misses on every\nsecond request.", "Rebuilt at night."])
    #expect(later.draftText == "line one\nline two\n\n> The cache misses on every\n> second request.\n\nWhy?\n\n> Rebuilt at night.\n\nHourly.")
}

/// The text and the parts, as both clients keep them.
@MainActor
@Test func aDraftIsKeptAsTheSharedListSays() async throws {
    struct Saved: Decodable { let text: String; let parts: [DraftPart]? }
    for one in try QuotedMessageCases.read().drafts {
        let host = DraftHost(), composer = box(host, keepsParts: true)
        for chip in one.chips { composer.addSnippet(kind: ComposerModel.Snippet.Kind(rawValue: chip.kind)!, body: chip.body) }
        let message = QuotedMessageCases.box(one.message)
        let quotes = message.quotes.enumerated().map { ComposerModel.Snippet(id: 100 + $0, kind: .quote, body: $1) }
        composer.update(message.text, snippets: composer.snippets + quotes)
        await composer.background()
        let draft = await host.draft
        let saved = try JSONDecoder().decode(Saved.self, from: #require(draft))
        #expect(saved.text == one.text, "\(one.name)")
        #expect((saved.parts ?? []) == one.parts, "\(one.name): its parts")
    }
}

@MainActor
@Test func aDraftEditedWhereThereAreNoChipsKeepsItsWordsAndItsQuotes() async {
    let host = DraftHost()
    // The web box saved it: its text changed, its chips gone with the edit, or left behind.
    await host.set(Data(#"{"text":"> quoted\n\nrewritten on the web","at":1,"device":"browser","client":"web","parts":[{"kind":"quote","body":"something else"}]}"#.utf8))
    let opened = box(host, keepsParts: true)
    await opened.open()
    #expect(opened.snippets.map(\.body) == ["quoted"])
    #expect(opened.text == "\u{FFFC}\nrewritten on the web")
    #expect(opened.draftText == "> quoted\n\nrewritten on the web")
}

@MainActor
@Test func anOlderHostIsSentTheTextAlone() async {
    let host = DraftHost()
    let typed = box(host, keepsParts: false)
    typed.addSnippet(kind: .paste, body: "a long log")
    typed.text = "look"
    await typed.background()
    let saved = await host.saved
    #expect(saved["text"] == "a long log\n\nlook")
    #expect(saved["parts"] == nil)
}

@Test func chipsArePutBackOnlyOverTheTextTheySend() {
    let parts = [DraftPart(kind: "reuse", body: "do it"), DraftPart(kind: "quote", body: "a\nb", source: "Claude")]
    #expect(ComposerModel.chips(parts, in: "do it\n\n> a\n> b\n\nthen this").words == "\u{FFFC}\nthen this")
    #expect(ComposerModel.chips(parts, in: "do it\n\n> a\n> b").chips == parts)
    #expect(ComposerModel.chips(parts, in: "do it").words == "")
    #expect(ComposerModel.chips(parts, in: "do it differently").chips.isEmpty)
    #expect(ComposerModel.chips(nil, in: "plain").words == "plain")
    // An older app's order, a paste after a quote: the quote where it stands, the paste as words.
    let old = [DraftPart(kind: "quote", body: "a"), DraftPart(kind: "paste", body: "a log")]
    let read = ComposerModel.chips(old, in: "> a\n\na log\n\nlook")
    #expect(read.chips == [old[0]] && read.words == "\u{FFFC}\na log\n\nlook")
    // In a shell `> ` is the shell's.
    #expect(ComposerModel.chips(nil, in: "> out.txt", reads: false).words == "> out.txt")
}

/// Earlier words, as a guard: typed, saved, a reuse chip saved, sent through the box
/// itself (once with its clear lost), and back in the foreground: the box stays empty.
@MainActor
@Test(arguments: [false, true])
func chiefSentThenForeground(clearLost: Bool) async {
    let host = DraftHost()
    let composer = box(host, keepsParts: true)
    await composer.open()
    composer.insert("old words")
    await composer.background()
    composer.addSnippet(kind: .reuse, body: "older")
    await composer.background()
    #expect(await host.saved["text"]?.contains("older") == true)
    await host.refuse(clearLost)
    composer.submit(working: false)
    await composer.foreground()
    #expect(composer.isEmpty)
    await host.refuse(false)
    await composer.foreground()
    await composer.foreground()
    #expect(composer.isEmpty)
    #expect(composer.snippets.isEmpty)
}
