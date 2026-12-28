import Foundation

/// Send To: whose summary it starts with, and the words it writes in the box. The page works both out the same way
/// (`apps/server/web/sendTo.ts`); both are held to `packages/protocol/send-to-cases.json`.
enum SendToWords {
    /// "No summary", among what was used (the host's `summaryUsed`).
    static let noSummary = SummaryUsed.none
    private static let titleMax = 80
    private static let heading = "Session summary:"

    /// A session's name on one line, between quotes: no line breaks, nothing that turns the text's direction, cut when it's long.
    private static func named(_ title: String) -> String {
        var out = String.UnicodeScalarView()
        for scalar in title.unicodeScalars {
            switch scalar.value {
            case 0x200E, 0x200F, 0x202A...0x202E, 0x2066...0x2069: continue
            case 0x22: out.append("'")
            default:
                if scalar.properties.isWhitespace || scalar.properties.generalCategory == .control || scalar.value == 0xFEFF {
                    if out.last != " " { out.append(" ") }
                } else { out.append(scalar) }
            }
        }
        let line = String(out).trimmingCharacters(in: .whitespaces)
        let all = line.unicodeScalars
        guard all.count > titleMax else { return line }
        return String(String.UnicodeScalarView(all.prefix(titleMax - 1))).trimmingCharacters(in: .whitespaces) + "…"
    }

    /// The message's first line: whom it's from. By `uid` it's a link, drawn with the session's name; by its name where that session
    /// isn't known (nil).
    static func fromLine(title: String, uid: String?) -> String {
        if let uid { return "From #\(uid)" }
        let name = named(title)
        return name.isEmpty ? "" : "From \"\(name)\""
    }

    /// That line both ways, for a new session's sheet, where another machine can still be picked.
    struct From: Equatable, Sendable { let link: String, name: String }

    /// Whether the message still begins with `line`: you didn't take it out.
    static func begins(_ text: String, with line: String) -> Bool { !line.isEmpty && (text == line || text.hasPrefix(line + "\n")) }

    /// The message with another first line: only where the one put in still stands. `was` empty: none was.
    static func aimed(_ text: String, was: String, now: String) -> String {
        if was == now { return text }
        if was.isEmpty { return blank(text) ? now : "\(now)\n\n\(text)" }
        guard begins(text, with: was) else { return text }
        let rest = text.dropFirst(was.count)
        return now.isEmpty ? String(rest.drop { $0 == "\n" }) : now + rest
    }

    /// Where `part` stands in `text` as paragraphs of its own.
    private static func stands(_ part: String, in text: String) -> Range<String.Index>? {
        guard !part.isEmpty else { return nil }
        var from = text.startIndex
        while let found = text.range(of: part, options: .literal, range: from..<text.endIndex) {
            let after = text[found.upperBound...]
            if found.lowerBound == text.startIndex || text[..<found.lowerBound].hasSuffix("\n\n"), after.hasPrefix("\n\n") || blank(after) { return found }
            from = text.index(after: found.lowerBound)
        }
        return nil
    }

    private static func swapped(_ text: String, _ part: Range<String.Index>, for now: String) -> String {
        if !now.isEmpty { return text[..<part.lowerBound] + now + text[part.upperBound...] }
        var left = text[..<part.lowerBound] + text[part.upperBound...].drop { $0 == "\n" }
        while left.last?.isWhitespace == true { left.removeLast() }
        return String(left)
    }

    private static func blank(_ text: some StringProtocol) -> Bool { text.allSatisfy(\.isWhitespace) }

    /// The message with another summary in it: `was` is the one put in before (empty: none), `latest` the reply under it, `line`
    /// its first line. What you wrote stays, wherever it stands; nil when the summary itself is yours by now, so no other goes in.
    static func withSummary(_ text: String, line: String, was: String, now: String, latest: String) -> String? {
        let after = FeedProjection.handoffText(summary: now, latest: latest)
        if let whole = stands(FeedProjection.handoffText(summary: was, latest: latest), in: text) { return swapped(text, whole, for: after) }
        let top = begins(text, with: line) ? line : ""
        let own = text.dropFirst(top.count).trimmingCharacters(in: .whitespacesAndNewlines)
        if own.isEmpty { return [top, after].filter { !$0.isEmpty }.joined(separator: "\n\n") }
        let next = FeedProjection.handoffText(summary: now, latest: "")
        if let old = stands(FeedProjection.handoffText(summary: was, latest: ""), in: text) { return swapped(text, old, for: next) }
        if text.split(separator: "\n").contains(where: { $0 == heading }) { return nil }
        return next.isEmpty ? text : [top, next, own].filter { !$0.isEmpty }.joined(separator: "\n\n")
    }

    /// What it starts with: what you used last, else the one that answers wherever nothing is picked. nil with none connected.
    static func firstPick(_ subscriptions: [Subscription], used: [String]) -> String? {
        guard let first = subscriptions.first else { return nil }
        return used.first { id in id == noSummary || subscriptions.contains { $0.id == id } } ?? (subscriptions.first(where: \.isDefault) ?? first).id
    }

    /// The one asked, once, when the one it started with fails: the next you've had a summary from.
    static func nextPick(_ subscriptions: [Subscription], used: [String], failed: String) -> Subscription? {
        used.lazy.filter { $0 != failed }.compactMap { id in subscriptions.first { $0.id == id } }.first
    }

    /// Why there's no summary from it, in one line: the provider's words, or its bare number when it has none.
    static func couldnt(_ name: String, _ why: String) -> String {
        var why = why.trimmingCharacters(in: .whitespacesAndNewlines)
        if let said = why.prefixMatch(of: /chat provider(?:: (?:[0-9]{3} (?=\S))?| )/) { why.removeSubrange(said.range) }
        while let last = why.last, last == "." || last.isWhitespace { why.removeLast() }
        return "\(name) couldn’t: \(why)."
    }

    /// …and whose is there instead.
    static func fellBack(_ name: String, _ why: String, to other: String) -> String { "\(couldnt(name, why)) Summary by \(other)." }
}
