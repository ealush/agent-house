import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

/// The list the page is tested against too (`packages/protocol/quote-cases.json`), which says what compares and where
/// a quote leads.
private struct QuoteCases: Decodable {
    struct Case: Decodable, CustomTestStringConvertible {
        struct Message: Decodable {
            let by: String
            let blocks: [Block]
        }

        enum Block: Decodable {
            case text(String), table([String])

            private enum Key: CodingKey { case rows }

            init(from decoder: any Decoder) throws {
                if let text = try? decoder.singleValueContainer().decode(String.self) { self = .text(text) }
                else { self = .table(try decoder.container(keyedBy: Key.self).decode([String].self, forKey: .rows)) }
            }

            /// As the agent wrote it: under a table's header its rule.
            var markdown: String {
                switch self {
                case .text(let text): return text
                case .table(let rows):
                    let columns = rows[0].filter { $0 == "|" }.count - 1
                    return ([rows[0], "|" + String(repeating: " --- |", count: columns)] + rows.dropFirst()).joined(separator: "\n")
                }
            }
        }

        struct Place: Decodable { let message: Int, block: Int, row: Int? }

        let name: String
        let quote: String
        let before: [Message]
        let goes: Place?
        var testDescription: String { name }
    }

    let same: [[String]]
    let cases: [Case]

    static let all: QuoteCases = {
        let root = (0..<5).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }
        return try! JSONDecoder().decode(QuoteCases.self, from: Data(contentsOf: root.appendingPathComponent("packages/protocol/quote-cases.json")))
    }()
}

@Test(arguments: QuoteCases.all.same) func whatComparesTheSame(_ pair: [String]) {
    let bare = pair.map { QuotedWords.bare(Markdown.parse($0)) }
    #expect(bare[0] == bare[1] && !bare[0].isEmpty)
}

@Test(arguments: QuoteCases.all.cases) private func aQuoteLeadsWhereThePageLeads(_ one: QuoteCases.Case) throws {
    let messages = one.before.map { SearchedMessage([$0.blocks.map(\.markdown).joined(separator: "\n\n")], yours: $0.by == "you") }
    // As it stands in the message that was sent.
    let sent = one.quote.components(separatedBy: "\n").map { $0.isEmpty ? ">" : "> \($0)" }.joined(separator: "\n") + "\n\nAnd why?"
    let quote = try #require(Markdown.quotes(sent).first)
    let place = QuotedWords.place(of: quote, in: messages)
    #expect(place?.message == one.goes?.message && place?.block == one.goes?.block && place?.row == one.goes?.row, "\(String(describing: place))")
}

/// What it's found as is what's drawn: an item of an inner list is drawn in the outer one, and of two blocks with the
/// same words it's the second.
@Test func aPlaceNamesWhatIsDrawnThere() throws {
    let reply = SearchedMessage(["Steps:\n\n- Build it\n  - Then run the harbour tests\n- Ship the page tonight", "Ship the page tonight\n\n| Harbour | Depth |\n| --- | --- |\n| Orbit | 3.2 m, in the morning |\n\nShip the page tonight"])
    func place(_ words: String) -> QuotedPlace? { QuotedWords.place(of: Markdown.parse(words), in: [reply]) }
    let inner = try #require(place("Then run the harbour tests"))
    #expect(inner.source == "- Build it\n  - Then run the harbour tests" && inner.nth == 0)
    let twice = try #require(place("Ship the page tonight"))
    #expect(twice.source == "Ship the page tonight" && twice.nth == 1, "\(twice)")
    let row = try #require(place("3.2 m, in the morning"))
    #expect(row.source.hasPrefix("| Harbour") && row.row == 1 && row.nth == 0)
}

/// Every quote of a message is its own, as the composer writes them one over another.
@Test func eachQuoteIsItsOwn() {
    let quotes = Markdown.quotes("> The first\n> of two lines\n\n> The second\n\nMy words.")
    #expect(quotes.map(QuotedWords.bare) == ["The first of two lines", "The second"])
}
