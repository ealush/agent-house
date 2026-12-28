import Foundation

/// An item of a list of points: a list in a reply whose every item starts in bold, or with a pull
/// request's name. ah's web/points.ts is the same rule; both are held to
/// `packages/protocol/points-cases.json`.
struct MarkdownPoint: Hashable, Sendable {
    /// What it opens with, and what follows on its first paragraph.
    var lead: [MarkdownInline]
    var rest: [MarkdownInline]
    /// The lead ends there, so the rest may stand under it.
    var apart: Bool
    /// The one pull request its lead names.
    var pull: PullRef?
    /// The agent left room between the two: what stands there when it's copied.
    var spaced = true
}

extension Markdown {
    /// A list's points; nil when it's a list as written. After `linkingPulls`: a pull request's name is a link.
    static func points(_ items: [MarkdownBlock.ListItem]) -> [MarkdownPoint]? {
        guard items.count >= 2 else { return nil }
        var out: [MarkdownPoint] = []
        for item in items {
            guard let point = point(item) else { return nil }
            out.append(point)
        }
        return out
    }

    /// An item's opening as a point; nil when it starts another way.
    static func point(_ item: MarkdownBlock.ListItem) -> MarkdownPoint? {
        guard item.task == nil, case .paragraph(let all)? = item.blocks.first, let first = all.first else { return nil }
        var opens = 1
        if !isBold(first) {
            guard pull(in: first) != nil else { return nil }
            // "#109 **The guide**", "#109: **The guide**": the name belongs to the bold after it.
            if all.count > 2, case .text(let between) = all[1], matches(between, "^\\s*[:—–-]?\\s*$"), isBold(all[2]) { opens = 3 }
        }
        var lead = Array(all.prefix(opens))
        var rest = Array(all.dropFirst(opens))
        var named = pulls(in: lead)
        var after = said(rest)
        var apart = matches(said(lead), "[.:!?…]\\s*$") || matches(after, "^[^\\S\\n]*\\n")
        func take(_ parts: (head: [MarkdownInline], tail: [MarkdownInline])) {
            lead += parts.head
            rest = parts.tail
            after = said(rest)
            apart = true
        }
        if !apart, let paren = found(after, "^\\s*\\(([^()\\n]*)\\)(?:[.:]|\\s+[—–-](?=\\s)|(?=\\s*$))?"), paren.inside <= longestParenthesis,
           let parts = cut(rest, paren.length) {
            for pull in pulls(in: parts.head) where !named.contains(where: { same($0, pull) }) { named.append(pull) }
            let words = (after as NSString).substring(to: paren.length)
            let left = (after as NSString).substring(from: paren.length)
            // "(…)" and then the sentence goes on: it's part of that sentence.
            let ends = words.last.map { ".:—–-".contains($0) } ?? false
            if ends || (words.hasSuffix(")") && left.allSatisfy(\.isWhitespace)) { take(parts) }
        }
        // What ends a lead after its bold: a colon, or a dash with a space on either side.
        if !apart, let mark = found(after, "^\\s*:(?=\\s|$)|^\\s+[—–-](?=\\s|$)"), let parts = cut(rest, mark.length) { take(parts) }
        let follows = !after.allSatisfy(\.isWhitespace)
        return MarkdownPoint(lead: lead, rest: trimmed(rest), apart: apart && follows, pull: named.count == 1 ? named[0] : nil,
                             spaced: after.first?.isWhitespace == true)
    }

    /// The pull requests some blocks name in a chip, each once: after `linkingPulls`, those the host reviews.
    static func pulls(in blocks: [MarkdownBlock]) -> [PullRef] {
        var out: [PullRef] = []
        func add(_ inlines: [MarkdownInline]) {
            for inline in inlines {
                switch inline {
                case .link(let words, let url):
                    if let pull = PullLinks.target(fromLink: url)?.pull, !out.contains(where: { same($0, pull) }) { out.append(pull) }
                    add(words)
                case .emphasis(let words), .strong(let words), .strike(let words): add(words)
                case .text, .code, .image, .lineBreak: break
                }
            }
        }
        func walk(_ blocks: [MarkdownBlock]) {
            for block in blocks {
                switch block {
                case .heading(_, let inlines), .paragraph(let inlines): add(inlines)
                case .quote(let inner): walk(inner)
                case .list(_, _, let items): for item in items { walk(item.blocks) }
                case .table(let header, _, let rows):
                    header.forEach(add)
                    for row in rows { row.forEach(add) }
                case .code, .rule, .html: break
                }
            }
        }
        walk(blocks)
        return out
    }

    /// Letters in a parenthesis that's still a name; a longer one is the rest.
    private static let longestParenthesis = 60

    /// Bold, or a link that is.
    private static func isBold(_ inline: MarkdownInline) -> Bool {
        switch inline {
        case .strong: return true
        case .link(let text, _): if text.count == 1, case .strong = text[0] { return true }; return false
        default: return false
        }
    }

    private static func pull(in inline: MarkdownInline) -> PullRef? {
        guard case .link(_, let url) = inline else { return nil }
        return PullLinks.target(fromLink: url)?.pull ?? PullLinks.pull(of: url)
    }

    private static func pulls(in list: [MarkdownInline]) -> [PullRef] {
        var out: [PullRef] = []
        func walk(_ list: [MarkdownInline]) {
            for inline in list {
                if let pull = pull(in: inline), !out.contains(where: { same($0, pull) }) { out.append(pull) }
                switch inline {
                case .emphasis(let c), .strong(let c), .strike(let c), .link(let c, _): walk(c)
                case .text, .code, .image, .lineBreak: break
                }
            }
        }
        walk(list)
        return out
    }

    private static func same(_ a: PullRef, _ b: PullRef) -> Bool {
        a.number == b.number && a.repo.lowercased() == b.repo.lowercased()
    }

    private static func said(_ list: [MarkdownInline]) -> String { list.map(\.plain).joined() }

    /// The first `length` letters (UTF-16) of a run of inlines, and the others; nil when that cuts through code, a link or bold.
    private static func cut(_ list: [MarkdownInline], _ length: Int) -> (head: [MarkdownInline], tail: [MarkdownInline])? {
        var left = length
        var head: [MarkdownInline] = []
        for (i, inline) in list.enumerated() {
            if left <= 0 { return (head, Array(list[i...])) }
            let words = inline.plain as NSString
            if words.length <= left {
                head.append(inline)
                left -= words.length
                continue
            }
            guard case .text = inline else { return nil }
            return (head + [.text(words.substring(to: left))], [.text(words.substring(from: left))] + list[(i + 1)...])
        }
        return (head, [])
    }

    /// The space between a lead and what stands beside or under it is the view's, not the words'.
    private static func trimmed(_ list: [MarkdownInline]) -> [MarkdownInline] {
        var rest = list[...]
        while let first = rest.first {
            switch first {
            case .lineBreak: rest.removeFirst()
            case .text(let s):
                let words = String(s.drop(while: \.isWhitespace))
                rest.removeFirst()
                if !words.isEmpty { return [.text(words)] + rest }
            default: return Array(rest)
            }
        }
        return []
    }

    private static func matches(_ text: String, _ pattern: String) -> Bool {
        text.range(of: pattern, options: .regularExpression) != nil
    }

    /// Where a pattern matches: its length, and its first group's.
    private static func found(_ text: String, _ pattern: String) -> (length: Int, inside: Int)? {
        guard let re = try? NSRegularExpression(pattern: pattern), let m = re.firstMatch(in: text, range: NSRange(location: 0, length: (text as NSString).length)) else { return nil }
        return (m.range.length, m.numberOfRanges > 1 ? m.range(at: 1).length : 0)
    }
}
