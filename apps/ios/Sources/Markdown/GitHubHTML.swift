import Foundation

/// The HTML GitHub renders inside Markdown (bots' summaries, collapsible sections, badges), turned
/// into the Markdown the native views draw, the way github.com shows it: tags it knows become their
/// Markdown, wrappers keep only their words, comments and dark-mode `<source>`s disappear. SVG
/// pictures (icons and badges, which the app can't draw) leave their alt text. Code (fenced blocks and
/// inline spans) is left byte for byte, and text that only looks like a tag (`Vec<T>`, `<https://…>`)
/// stays, since only HTML elements GitHub allows are read.
enum GitHubHTML {
    @MainActor private static var known: [String: String] = [:]

    /// `markdown(_:)`, kept for the texts a view draws again and again.
    @MainActor static func remembered(_ source: String) -> String {
        guard needed(source) else { return source }
        if let text = known[source] { return text }
        if known.count >= 200 { known.removeAll(keepingCapacity: true) }
        let text = markdown(source)
        known[source] = text
        return text
    }

    static func markdown(_ source: String) -> String {
        guard needed(source) else { return source }
        var out: [String] = []
        var prose: [String] = []
        var fence: String?
        func flush() {
            if !prose.isEmpty { out.append(convert(prose.joined(separator: "\n"))) }
            prose = []
        }
        for line in source.components(separatedBy: "\n") {
            let trimmed = line.drop(while: { $0 == " " })
            if let open = fence {
                out.append(line)
                if trimmed.hasPrefix(open), trimmed.drop(while: { $0 == open.first }).allSatisfy(\.isWhitespace) { fence = nil }
            } else if let marker = ["```", "~~~"].first(where: { trimmed.hasPrefix($0) }) {
                flush()
                fence = String(trimmed.prefix(while: { $0 == marker.first }))
                out.append(line)
            } else {
                prose.append(line)
            }
        }
        flush()
        return out.joined(separator: "\n")
    }

    /// Elements GitHub keeps in Markdown; anything else in angle brackets is text.
    private static let elements = "a|abbr|b|bdi|bdo|big|blockquote|br|caption|center|cite|code|col|colgroup|dd|del|details|dfn|div|dl|dt|em|figcaption|figure|font|g-emoji|h[1-6]|hr|i|img|ins|kbd|li|mark|ol|p|picture|pre|q|rp|rt|ruby|s|samp|section|small|source|span|strike|strong|sub|summary|sup|table|tbody|td|tfoot|th|thead|time|tr|tt|u|ul|var|wbr"
    private static func tag(_ names: String, closing: Bool = true) -> String {
        "<\(closing ? "/?" : "")(?:\(names))(?:\\s[^>]*)?/?>"
    }

    private static func needed(_ text: String) -> Bool { text.contains("<") || text.contains(".svg") }

    private static func convert(_ text: String) -> String {
        guard needed(text) else { return text }
        // Inline code stays as written: set aside, put back at the end.
        var spans: [String] = []
        var s = replace("`[^`\\n]+`", in: text) { m in
            spans.append(m[0])
            return "\u{E000}\(spans.count - 1)\u{E001}"
        }
        s = s.replacingOccurrences(of: "<!--[\\s\\S]*?-->", with: "", options: .regularExpression)
        // A picture is its <img>; the <source>s beside it are other themes of the same picture.
        s = replace("<picture(?:\\s[^>]*)?>([\\s\\S]*?)</picture>", in: s, options: .caseInsensitive) { m in
            first("<img(?:\\s[^>]*)?/?>", in: m[1]) ?? ""
        }
        s = s.replacingOccurrences(of: tag("source|picture"), with: "", options: [.regularExpression, .caseInsensitive])
        s = replace("<img(?:\\s[^>]*)?/?>", in: s, options: .caseInsensitive) { m in
            let src = attribute("src", in: m[0]) ?? ""
            guard URL(string: src)?.path.lowercased().hasSuffix(".svg") == true else { return m[0] }
            return attribute("alt", in: m[0]).map(escaped) ?? ""
        }
        s = replace("!\\[([^\\]\\n]*)\\]\\((\\S+?\\.svg(?:[?#]\\S*?)?)\\)", in: s, options: .caseInsensitive) { m in escaped(m[1]) }
        s = replace("<a(?:\\s[^>]*)?>([\\s\\S]*?)</a>", in: s, options: .caseInsensitive) { m in
            let words = m[1].trimmingCharacters(in: .whitespacesAndNewlines)
            guard let href = attribute("href", in: m[0]), !words.isEmpty, !words.lowercased().hasPrefix("<img") else { return words }
            return "[\(words)](\(href.replacingOccurrences(of: " ", with: "%20").replacingOccurrences(of: ")", with: "%29")))"
        }
        // A line break inside a table row would end the row.
        s = s.components(separatedBy: "\n").map { line in
            line.drop(while: { $0 == " " }).hasPrefix("|")
                ? line.replacingOccurrences(of: tag("br", closing: false), with: " ", options: [.regularExpression, .caseInsensitive])
                : line
        }.joined(separator: "\n")
        // A heading is a line or two of words; an <h6> around whole sections is only a wrapper.
        s = replace("<h([1-6])(?:\\s[^>]*)?>((?:(?!</?h[1-6]|<details|\\n[ \\t]*\\n)[\\s\\S])*?)</h\\1>", in: s, options: .caseInsensitive) { m in
            let words = m[2].replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
            return words.isEmpty ? "" : "\n\n\(String(repeating: "#", count: Int(m[1]) ?? 6)) \(words)\n\n"
        }
        let inline: [(String, String)] = [("strong|b", "**"), ("em|i", "*"), ("code|kbd|tt|samp", "`"), ("del|s|strike", "~~")]
        // Space just inside a tag goes outside its marks: "** Minimal**" wouldn't be bold.
        for (names, mark) in inline {
            s = s.replacingOccurrences(of: "<(?:\(names))(?:\\s[^>]*)?>([ \\t]*)", with: "$1\(mark)", options: [.regularExpression, .caseInsensitive])
                .replacingOccurrences(of: "([ \\t]*)</(?:\(names))>", with: "\(mark)$1", options: [.regularExpression, .caseInsensitive])
        }
        s = s.replacingOccurrences(of: tag("hr", closing: false), with: "\n\n---\n\n", options: [.regularExpression, .caseInsensitive])
        s = s.replacingOccurrences(of: tag("li", closing: false), with: "\n- ", options: [.regularExpression, .caseInsensitive])
        s = s.replacingOccurrences(of: tag("td|th"), with: " ", options: [.regularExpression, .caseInsensitive])
        s = s.replacingOccurrences(of: tag("br|p|div|details|summary|dl|dd|dt|blockquote|table|thead|tbody|tfoot|tr|caption|ul|ol|li|section|center|figure|figcaption|pre|h[1-6]"), with: "\n", options: [.regularExpression, .caseInsensitive])
        // The rest (sub, sup, span, font, …) keep their words.
        s = s.replacingOccurrences(of: tag(elements.replacingOccurrences(of: "|img|", with: "|")), with: "", options: [.regularExpression, .caseInsensitive])
        s = s.replacingOccurrences(of: "&nbsp;", with: " ")
            .replacingOccurrences(of: "\\n[ \\t]*\\n(?:[ \\t]*\\n)+", with: "\n\n", options: .regularExpression)
        return replace("\u{E000}(\\d+)\u{E001}", in: s) { m in Int(m[1]).flatMap { spans.indices.contains($0) ? spans[$0] : nil } ?? m[0] }
    }

    private static func attribute(_ name: String, in tag: String) -> String? {
        guard let value = first("\\s\(name)\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')", in: tag, group: 1) ?? first("\\s\(name)\\s*=\\s*'([^']*)'", in: tag, group: 1) else { return nil }
        return value.replacingOccurrences(of: "&amp;", with: "&").replacingOccurrences(of: "&quot;", with: "\"")
    }

    private static func escaped(_ text: String) -> String {
        text.replacingOccurrences(of: "[\\\\`*_\\[\\]<>]", with: "\\\\$0", options: .regularExpression)
    }

    private static func first(_ pattern: String, in text: String, group: Int = 0) -> String? {
        guard let re = try? NSRegularExpression(pattern: pattern, options: .caseInsensitive),
              let m = re.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              let r = Range(m.range(at: group), in: text) else { return nil }
        return String(text[r])
    }

    /// Every match of `pattern`, replaced by what `with` makes of its groups (missing ones are "").
    private static func replace(_ pattern: String, in text: String, options: NSRegularExpression.Options = [], with: ([String]) -> String) -> String {
        guard let re = try? NSRegularExpression(pattern: pattern, options: options) else { return text }
        var result = text
        for m in re.matches(in: text, range: NSRange(text.startIndex..., in: text)).reversed() {
            let groups = (0..<m.numberOfRanges).map { i in Range(m.range(at: i), in: text).map { String(text[$0]) } ?? "" }
            if let r = Range(m.range, in: result) { result.replaceSubrange(r, with: with(groups)) }
        }
        return result
    }
}
