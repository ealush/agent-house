import Foundation

/// The addresses in an agent's words, to tap: http and https only, each shown as the address it is and
/// never under other words, so nobody is sent elsewhere than they read. Both clients go by the same cases
/// (`WordLinksTests`).
enum WordLinks {
    struct Piece: Equatable {
        /// What's shown.
        let words: String
        /// Where a tap on it goes; nil for plain words.
        var url: URL?
    }

    /// No spaces, quotes or brackets an address is put between, nothing that draws nothing or turns the
    /// writing round, and no `\`, which some read as a `/` and some don't.
    private static let run = try! NSRegularExpression(
        pattern: #"(?<![A-Za-z0-9+])https?://[^\s\p{C}<>"'`\\“”‘’„«»]+"#, options: .caseInsensitive)
    private static let begin = try! NSRegularExpression(pattern: "(?<![A-Za-z0-9+])https?://", options: .caseInsensitive)

    static func pieces(_ text: String) -> [Piece] {
        var out: [Piece] = []
        var plain = text.startIndex
        for link in links(text) {
            if plain < link.range.lowerBound { out.append(Piece(words: String(text[plain..<link.range.lowerBound]))) }
            out.append(Piece(words: link.shown, url: link.url))
            plain = link.range.upperBound
        }
        if plain < text.endIndex { out.append(Piece(words: String(text[plain...]))) }
        return out
    }

    /// The first `limit` letters, or fewer: it ends before a link it would cut. A link the text begins with
    /// (`first`: nothing stands before it) is whole.
    static func prefix(_ text: String, _ limit: Int, first: Bool) -> Substring {
        guard let cut = text.index(text.startIndex, offsetBy: limit, limitedBy: text.endIndex) else { return text[...] }
        guard let across = links(text).first(where: { $0.range.lowerBound < cut && cut < $0.range.upperBound })?.range else { return text[..<cut] }
        return text[..<(first && across.lowerBound == text.startIndex ? across.upperBound : across.lowerBound)]
    }

    /// "claude.ai/artifact/HnSJQWAXeg…": the host always whole and first, the start of its path, and "…" for
    /// the rest, a query included. nil: not an address to open.
    static func shown(_ address: String) -> String? { read(address)?.shown }

    private static func links(_ text: String) -> [(range: Range<String.Index>, url: URL, shown: String)] {
        guard text.contains("://") else { return [] }
        var out: [(range: Range<String.Index>, url: URL, shown: String)] = []
        for match in run.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
            guard let whole = Range(match.range, in: text) else { continue }
            // "[https://a.example](https://b.example)" is one run with two of them. Read once: what's no
            // address isn't looked through again.
            var read = whole.lowerBound
            for start in begin.matches(in: text, range: match.range).compactMap({ Range($0.range, in: text)?.lowerBound }) where start >= read {
                let rest = text[start..<whole.upperBound]
                let address = rest[..<(outerBracket(rest) ?? rest.endIndex)]
                read = address.endIndex
                // The full stop after it is the sentence's.
                guard let last = address.lastIndex(where: { !".,;:!?*…".contains($0) }), let link = Self.read(String(address[...last])) else { continue }
                out.append((start..<text.index(after: last), link.url, link.shown))
            }
        }
        return out
    }

    /// Where a bracket closes that didn't open in it.
    private static func outerBracket(_ words: Substring) -> String.Index? {
        let pairs: [Character: Character] = ["(": ")", "[": "]", "{": "}"], closing: Set<Character> = [")", "]", "}"]
        var open: [Character: Int] = [:]
        return words.firstIndex { letter in
            if let close = pairs[letter] { open[close, default: 0] += 1 }
            guard closing.contains(letter) else { return false }
            open[letter, default: 0] -= 1
            return open[letter, default: 0] < 0
        }
    }

    /// What's shown is read off the very address that opens: the host after any `user@`, in the letters a
    /// browser shows it in (another alphabet's "а" isn't an "a").
    private static func read(_ address: String) -> (url: URL, shown: String)? {
        guard let url = URL(string: address), let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let scheme = parts.scheme?.lowercased(), ["http", "https"].contains(scheme),
              var host = parts.encodedHost?.lowercased(), host.contains(where: { $0.isLetter || $0.isNumber }),
              host.range(of: #"^([a-z0-9._-]+|\[[0-9a-f:.]+\])$"#, options: .regularExpression) != nil else { return nil }
        if let port = parts.port, port != (scheme == "https" ? 443 : 80) { host += ":\(port)" }
        let path = parts.percentEncodedPath == "/" ? "" : parts.percentEncodedPath
        let room = max(0, 40 - host.count)
        let whole = path.count <= room && parts.percentEncodedQuery == nil && parts.percentEncodedFragment == nil
        return (url, host + (whole ? path : path.prefix(room) + "…"))
    }
}
