import Foundation

/// "@path" in parsed markdown: each mention of a file that's there becomes a link to it
/// (`Mentions.scheme`), in prose only. Code, inline or fenced, keeps what it says; a link's own
/// text isn't linked again inside it. ah's web/mentions.ts does the same with a remark plugin.
extension Markdown {
    /// The paths every mention in the prose names, to ask which are files.
    static func mentionPaths(_ blocks: [MarkdownBlock]) -> Set<String> {
        var paths = Set<String>()
        func inlines(_ list: [MarkdownInline]) {
            for inline in list {
                switch inline {
                case .text(let s): paths.formUnion(Mentions.find(s).map(\.path))
                case .emphasis(let c), .strong(let c), .strike(let c): inlines(c)
                case .code, .link, .image, .lineBreak: break
                }
            }
        }
        visit(blocks, inlines)
        return paths
    }

    /// The blocks with each mention of a path in `files` (as written → the path it opens)
    /// turned into its link.
    static func linkingMentions(_ blocks: [MarkdownBlock], files: [String: String]) -> [MarkdownBlock] {
        guard !files.isEmpty else { return blocks }
        func inlines(_ list: [MarkdownInline]) -> [MarkdownInline] {
            list.flatMap { inline -> [MarkdownInline] in
                switch inline {
                case .text(let s): return split(s, files)
                case .emphasis(let c): return [.emphasis(inlines(c))]
                case .strong(let c): return [.strong(inlines(c))]
                case .strike(let c): return [.strike(inlines(c))]
                case .code, .link, .image, .lineBreak: return [inline]
                }
            }
        }
        return map(blocks, inlines)
    }

    /// The blocks with each link to a file on the host as its words alone: where files can't be
    /// read (a session on another machine, before `multiHostExecution` 6).
    static func withoutFileLinks(_ blocks: [MarkdownBlock]) -> [MarkdownBlock] {
        relinking(blocks) { url in
            if Mentions.path(fromLink: url) != nil { return nil }
            if case .hostFile = LinkPolicy.classify(url.removingPercentEncoding ?? url) { return nil }
            return url
        }
    }

    /// The blocks with each link that leads nowhere as its words alone: a path in the repository, a
    /// place on the page, a scheme that's never opened, and a file on the host unless `opensFiles`.
    static func withoutDeadLinks(_ blocks: [MarkdownBlock], opensFiles: Bool) -> [MarkdownBlock] {
        relinking(blocks) { url in
            if Mentions.path(fromLink: url) != nil { return opensFiles ? url : nil }
            // Any other with a mark goes where the mark says: a chip's, the web's.
            if LinkMark.of(url) != nil { return url }
            switch LinkPolicy.classify(url.removingPercentEncoding ?? url) {
            case .external: return url
            case .hostFile: return opensFiles ? url : nil
            case .refused: return nil
            }
        }
    }

    /// A text from GitHub, its paths GitHub's: `/owner/repo/pull/1` is on github.com, not a file on
    /// the host, and `//host/page` is on the web (`GitHubText.tsx`).
    static func onGitHub(_ blocks: [MarkdownBlock]) -> [MarkdownBlock] {
        relinking(blocks) { url in
            url.hasPrefix("//") ? "https:" + url : url.hasPrefix("/") ? "https://github.com" + url : url
        }
    }

    /// The blocks with each link leading where `to` says; nil: its words alone.
    private static func relinking(_ blocks: [MarkdownBlock], _ to: (String) -> String?) -> [MarkdownBlock] {
        func inlines(_ list: [MarkdownInline]) -> [MarkdownInline] {
            list.flatMap { inline -> [MarkdownInline] in
                switch inline {
                case .link(let label, let url): return to(url).map { [.link(text: label, url: $0)] } ?? inlines(label)
                case .emphasis(let c): return [.emphasis(inlines(c))]
                case .strong(let c): return [.strong(inlines(c))]
                case .strike(let c): return [.strike(inlines(c))]
                case .text, .code, .image, .lineBreak: return [inline]
                }
            }
        }
        return map(blocks, inlines)
    }

    /// Turns session references (`#<uid>`, bare `<uid>`, or `https://host/#<uid>`) matching a
    /// known session (`uid → displayLabel`) into clickable `ah-session:<uid>` name chips, each
    /// naming its agent (`agents`: uid → agent) for the logo it leads with.
    static func linkingSessions(_ blocks: [MarkdownBlock], sessions: [String: String], agents: [String: String] = [:]) -> [MarkdownBlock] {
        guard !sessions.isEmpty else { return blocks }
        func inlines(_ list: [MarkdownInline]) -> [MarkdownInline] {
            list.flatMap { inline -> [MarkdownInline] in
                switch inline {
                case .text(let s):
                    return splitSessions(s, sessions, agents)
                case .link(let label, let url):
                    if let uid = SessionMentions.uid(fromWebURL: url), let title = sessions[uid] {
                        let plain = label.map(\.plain).joined()
                        let nextLabel: [MarkdownInline] = plain == url ? [.text(title)] : label
                        return [.link(text: nextLabel, url: SessionMentions.link(uid, agent: agents[uid]))]
                    }
                    return [inline]
                case .emphasis(let c): return [.emphasis(inlines(c))]
                case .strong(let c): return [.strong(inlines(c))]
                case .strike(let c): return [.strike(inlines(c))]
                case .code, .image, .lineBreak: return [inline]
                }
            }
        }
        return map(blocks, inlines)
    }

    /// Turns each link to a pull request in one of `repos` (lowercased "owner/name") into its
    /// chip's link (`PullLinks.scheme`), which opens its review. A bare address reads as the
    /// chip's label ("agent-house#223"); words someone gave the link keep theirs. With `home`
    /// (the session's own repository), "#286" in the prose is that repository's pull request, as
    /// GitHub links it: a chip as it's written. With `known` (what the host says are pull
    /// requests there, `reviewKnownPulls`), any other "#286" stays words; nil (an older host): all are chips.
    static func linkingPulls(_ blocks: [MarkdownBlock], repos: Set<String>, home: String? = nil, known: Set<Int>? = nil) -> [MarkdownBlock] {
        guard !repos.isEmpty else { return blocks }
        let home = home.flatMap { repos.contains($0.lowercased()) ? $0 : nil }
        func inlines(_ list: [MarkdownInline]) -> [MarkdownInline] {
            list.flatMap { inline -> [MarkdownInline] in
                switch inline {
                case .link(let label, let url):
                    guard let pull = PullLinks.pull(of: url), PullLinks.reviewable(pull, in: repos) else { return [inline] }
                    let bare = label.map(\.plain).joined() == url
                    // A non-breaking hyphen: "orbit-api#102" is one chip, never two halves on two lines.
                    return [.link(text: bare ? [.text(pull.label.replacingOccurrences(of: "-", with: "\u{2011}"))] : label, url: PullLinks.link(url))]
                case .text(let s):
                    guard let home else { return [inline] }
                    return splitPulls(s, home, known: known)
                case .emphasis(let c): return [.emphasis(inlines(c))]
                case .strong(let c): return [.strong(inlines(c))]
                case .strike(let c): return [.strike(inlines(c))]
                case .code, .image, .lineBreak: return [inline]
                }
            }
        }
        return map(blocks, inlines)
    }

    /// Turns each link to a review on the host at `origin` into its chip's link
    /// (`ReviewLinks.scheme`), named for the stack and layer (`branches`, the live review state);
    /// words someone gave the link keep theirs.
    static func linkingReviews(_ blocks: [MarkdownBlock], origin: String, branches: [ReviewStateDTO.Branch]) -> [MarkdownBlock] {
        func inlines(_ list: [MarkdownInline]) -> [MarkdownInline] {
            list.map { inline -> MarkdownInline in
                switch inline {
                case .link(let label, let url):
                    guard let route = ReviewLinks.review(of: url, origin: origin) else { return inline }
                    let bare = label.map(\.plain).joined() == url
                    return .link(text: bare ? [.text(ReviewLinks.label(route, branches: branches))] : label, url: ReviewLinks.link(route))
                case .emphasis(let c): return .emphasis(inlines(c))
                case .strong(let c): return .strong(inlines(c))
                case .strike(let c): return .strike(inlines(c))
                case .text, .code, .image, .lineBreak: return inline
                }
            }
        }
        return map(blocks, inlines)
    }

    /// Every "#<n>" in the prose (not code or a link's words), to ask the host which are pull requests.
    static func barePullNumbers(_ blocks: [MarkdownBlock]) -> Set<Int> {
        var numbers = Set<Int>()
        func inlines(_ list: [MarkdownInline]) {
            for inline in list {
                switch inline {
                case .text(let s): numbers.formUnion(PullLinks.findBare(s, repo: "o/r").map(\.pull.number))
                case .emphasis(let c), .strong(let c), .strike(let c): inlines(c)
                case .code, .link, .image, .lineBreak: break
                }
            }
        }
        visit(blocks, inlines)
        return numbers
    }

    private static func splitPulls(_ text: String, _ repo: String, known: Set<Int>?) -> [MarkdownInline] {
        let found = PullLinks.findBare(text, repo: repo).filter { known?.contains($0.pull.number) ?? true }
        guard !found.isEmpty else { return [.text(text)] }
        let ns = text as NSString
        var out: [MarkdownInline] = []
        var at = 0
        for p in found {
            if p.range.location > at { out.append(.text(ns.substring(with: NSRange(location: at, length: p.range.location - at)))) }
            out.append(.link(text: [.text(ns.substring(with: p.range))], url: PullLinks.link(p.url)))
            at = p.range.location + p.range.length
        }
        if at < ns.length { out.append(.text(ns.substring(from: at))) }
        return out
    }

    private static func splitSessions(_ text: String, _ sessions: [String: String], _ agents: [String: String]) -> [MarkdownInline] {
        let found = SessionMentions.find(text).filter { sessions[$0.uid] != nil }
        guard !found.isEmpty else { return [.text(text)] }
        let ns = text as NSString
        var out: [MarkdownInline] = []
        var at = 0
        for r in found {
            if r.range.location > at {
                out.append(.text(ns.substring(with: NSRange(location: at, length: r.range.location - at))))
            }
            let label = sessions[r.uid] ?? r.uid
            out.append(.link(text: [.text(label)], url: SessionMentions.link(r.uid, agent: agents[r.uid])))
            at = r.range.location + r.range.length
        }
        if at < ns.length { out.append(.text(ns.substring(from: at))) }
        return out
    }

    private static func split(_ text: String, _ files: [String: String]) -> [MarkdownInline] {
        let found = Mentions.find(text).filter { files[$0.path] != nil }
        guard !found.isEmpty else { return [.text(text)] }
        let ns = text as NSString
        var out: [MarkdownInline] = []
        var at = 0
        for m in found {
            if m.range.location > at { out.append(.text(ns.substring(with: NSRange(location: at, length: m.range.location - at)))) }
            out.append(.link(text: [.text(ns.substring(with: m.range))], url: Mentions.link(files[m.path]!)))
            at = m.range.location + m.range.length
        }
        if at < ns.length { out.append(.text(ns.substring(from: at))) }
        return out
    }

    private static func visit(_ blocks: [MarkdownBlock], _ inlines: ([MarkdownInline]) -> Void) {
        for block in blocks {
            switch block {
            case .heading(_, let i), .paragraph(let i): inlines(i)
            case .quote(let b): visit(b, inlines)
            case .list(_, _, let items): items.forEach { visit($0.blocks, inlines) }
            case .table(let header, _, let rows):
                header.forEach(inlines)
                rows.forEach { $0.forEach(inlines) }
            case .code, .rule, .html: break
            }
        }
    }

    private static func map(_ blocks: [MarkdownBlock], _ inlines: ([MarkdownInline]) -> [MarkdownInline]) -> [MarkdownBlock] {
        blocks.map { block in
            switch block {
            case .heading(let level, let i): return .heading(level: level, inlines(i))
            case .paragraph(let i): return .paragraph(inlines(i))
            case .quote(let b): return .quote(map(b, inlines))
            case .list(let ordered, let start, let items):
                return .list(ordered: ordered, start: start, items: items.map { MarkdownBlock.ListItem(task: $0.task, blocks: map($0.blocks, inlines)) })
            case .table(let header, let alignments, let rows):
                return .table(header: header.map(inlines), alignments: alignments, rows: rows.map { $0.map(inlines) })
            case .code, .rule, .html: return block
            }
        }
    }
}
