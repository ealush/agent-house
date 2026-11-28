import Foundation

/// A message as Read Aloud speaks it: what it says, not the marks that draw it. Each heading,
/// paragraph, list item and table row is a passage of its own, so the voice stops between
/// them as a reader would. Code and diagrams are named, not spelled out; a link is its words,
/// a bare one its site; a path is its file's name. An agent's widgets are read where they
/// are; its steps and thinking aren't.
enum Spoken {
    /// Whether an agent's message has anything to read: words, or a widget.
    static func hasWords(_ block: FeedBlock) -> Bool {
        guard case .agent(_, _, _, let items) = block else { return false }
        return block.hasText || items.contains { if case .part(_, .widget) = $0 { true } else { false } }
    }

    static func passages(of block: FeedBlock) -> [String] {
        guard case .agent(_, _, _, let items) = block else { return passages(block.text) }
        return items.flatMap { item -> [String] in
            switch item {
            case .part(_, .text(let text)): return passages(text)
            case .part(_, .widget(let widget)): return passages(WidgetModel(widget)).map(tidy).filter { !$0.isEmpty }
            default: return []
            }
        }
    }

    static func passages(_ markdown: String) -> [String] {
        passages(Markdown.parse(markdown))
    }

    static func passages(_ blocks: [MarkdownBlock]) -> [String] {
        blocks.flatMap(passages).map(tidy).filter { !$0.isEmpty }
    }

    /// Rows a table is read out to; a longer one is only named.
    static let tableRows = 8

    private static func passages(_ block: MarkdownBlock) -> [String] {
        switch block {
        case .heading(_, let inlines), .paragraph(let inlines):
            return [words(inlines)]
        case .code(let language, let text):
            return [code(language: language, lines: text.split(separator: "\n", omittingEmptySubsequences: false).count)]
        case .quote(let blocks):
            return blocks.flatMap(passages)
        case .list(let ordered, let start, let items):
            return items.enumerated().flatMap { index, item -> [String] in
                var said = item.blocks.flatMap(passages)
                guard !said.isEmpty else { return [] }
                let mark = switch item.task {
                case true?: "Done: "
                case false?: "To do: "
                case nil: ordered ? "\(start + index). " : ""
                }
                said[0] = mark + said[0]
                return said
            }
        case .table(let header, _, let rows):
            guard rows.count <= tableRows else { return ["A table of \(rows.count) rows."] }
            return ([header] + rows).map { cells in cells.map(words).filter { !$0.isEmpty }.joined(separator: ", ") }
        case .rule, .html:
            return []
        }
    }

    static func passages(_ widget: WidgetModel) -> [String] {
        switch widget {
        case .card(let title, let body, _, _):
            return [title] + passages(body)
        case .choices(let prompt, let options):
            return [prompt, "Choices: " + options.map(\.label).joined(separator: ", ") + "."]
        case .table(let title, let columns, let rows):
            guard rows.count <= tableRows else { return [title, "A table of \(rows.count) rows."] }
            return [title] + ([columns] + rows).map { $0.filter { !$0.isEmpty }.joined(separator: ", ") }
        case .checklist(let title, let items):
            return [title] + items.map { item in
                switch item.state {
                case .done: "Done: " + item.text
                case .active: "In progress: " + item.text
                case .todo: "To do: " + item.text
                }
            }
        case .stats(let title, let items):
            return [title] + items.map { "\($0.label): \($0.value)" + ($0.delta.map { ", \($0)" } ?? "") }
        case .barChart(let title, _, _):
            return [title, "A chart."]
        case .progress(let label, let value, let max):
            return max > 0 ? ["\(label): \(Int((value / max * 100).rounded())) percent."] : [label]
        case .links(let title, let items):
            return [title] + items.map(\.label)
        case .image(let title, _, let alt, let caption):
            return [title, alt.isEmpty ? "A picture." : "A picture of \(alt).", caption]
        case .code(let title, let code):
            return [title, self.code(language: nil, lines: code.split(separator: "\n", omittingEmptySubsequences: false).count)]
        case .diff(let title, let lines):
            return [title, "A diff, \(lines.count == 1 ? "1 line" : "\(lines.count) lines")."]
        case .unknown(_, let title, _):
            return [title]
        }
    }

    private static func code(language: String?, lines: Int) -> String {
        let count = lines == 1 ? "1 line" : "\(lines) lines"
        switch language?.lowercased() ?? "" {
        case "mermaid": return "A diagram."
        case "diff", "patch": return "A diff, \(count)."
        case let named:
            if let name = languages[named] { return "\(name) code, \(count)." }
            return "Code, \(count)."
        }
    }

    /// Code fences' languages by the names a voice says.
    private static let languages: [String: String] = [
        "swift": "Swift", "ts": "TypeScript", "tsx": "TypeScript", "typescript": "TypeScript",
        "js": "JavaScript", "jsx": "JavaScript", "javascript": "JavaScript", "json": "JSON",
        "py": "Python", "python": "Python", "rb": "Ruby", "ruby": "Ruby", "go": "Go",
        "rs": "Rust", "rust": "Rust", "sh": "Shell", "bash": "Shell", "zsh": "Shell",
        "shell": "Shell", "console": "Shell", "sql": "SQL", "html": "HTML", "css": "CSS",
        "yaml": "YAML", "yml": "YAML", "toml": "TOML", "kotlin": "Kotlin", "java": "Java",
        "c": "C", "cpp": "C++", "objc": "Objective-C", "prisma": "Prisma",
    ]

    private static func words(_ inlines: [MarkdownInline]) -> String {
        inlines.map(words).joined()
    }

    private static func words(_ inline: MarkdownInline) -> String {
        switch inline {
        case .text(let s): return s
        case .code(let s): return code(s)
        case .emphasis(let c), .strong(let c): return words(c)
        // What was struck out isn't said any more.
        case .strike: return ""
        case .link(let text, let url):
            let said = words(text)
            return said == url ? site(url) : said
        case .image(let alt, _): return alt.isEmpty ? "a picture" : "a picture of \(alt)"
        case .lineBreak: return "\n"
        }
    }

    /// Inline code as said: a path by its file's name (`apps/ios/Package.swift` is
    /// "Package.swift"), anything else as written.
    private static func code(_ s: String) -> String {
        guard s.contains("/"), !s.contains(" "), !s.hasPrefix("http") else { return s }
        let last = s.split(separator: "/").last.map(String.init) ?? s
        return last.isEmpty ? s : last
    }

    /// A bare link by its site: `https://github.com/a/b/pull/12` is "github.com".
    private static func site(_ url: String) -> String {
        guard let host = URL(string: url)?.host, !host.isEmpty else { return "a link" }
        return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    }

    /// One line, single-spaced.
    private static func tidy(_ s: String) -> String {
        s.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }
}
