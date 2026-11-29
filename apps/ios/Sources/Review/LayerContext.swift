import Foundation
import Observation

/// Optional GitHub context (`reviewContext: 1`). Older hosts and partial GitHub answers
/// must never prevent reading a layer's diff or deciding on it.
struct LayerContext: Decodable, Equatable, Sendable {
    let pr: Int?
    let url: String?
    let github: GitHubLayerContext?
    let events: [LayerContextEvent]?
    /// Who the host's gh is signed in as (`reviewVerdict`): on their own PR GitHub takes only a comment.
    let viewer: String?

    private enum CodingKeys: String, CodingKey { case pr, url, github, events, viewer }
    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        pr = try c.decodeIfPresent(Int.self, forKey: .pr)
        url = try c.decodeIfPresent(String.self, forKey: .url)
        github = try c.decodeIfPresent(GitHubLayerContext.self, forKey: .github)
        events = try c.decodeIfPresent([LayerContextEvent].self, forKey: .events)?.filter { $0.knownKind }
        viewer = try c.decodeIfPresent(String.self, forKey: .viewer)
    }

    /// Someone else's PR, as far as the host knows: nil when it can't say who's signed in.
    func othersPR(author: String) -> Bool? {
        guard let viewer, !viewer.isEmpty, !author.isEmpty else { return nil }
        return viewer.lowercased() != author.lowercased()
    }

    var conversation: [LayerContextEvent] {
        let said = (events ?? []).filter {
            $0.source == "github" && ($0.kind == "comment" || ($0.kind == "review" && (!($0.body ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || $0.state.map { $0 != "COMMENTED" } == true)))
        }
        // Stable ordering: people before bots, chronological within each group.
        return said.enumerated().sorted {
            if ($0.element.bot ?? false) != ($1.element.bot ?? false) { return $1.element.bot ?? false }
            return $0.offset < $1.offset
        }.map(\.element)
    }

    var discussions: [LayerContextDiscussion] {
        (github?.discussions ?? []).enumerated().sorted {
            if ($0.element.resolved ?? false) != ($1.element.resolved ?? false) { return $1.element.resolved ?? false }
            return $0.offset < $1.offset
        }.map(\.element)
    }
}

struct GitHubLayerContext: Decodable, Equatable, Sendable {
    struct Author: Decodable, Equatable, Sendable { let login: String?; let avatar: String?; let bot: Bool? }
    struct Label: Decodable, Equatable, Sendable { let name: String?; let color: String? }
    struct Review: Decodable, Equatable, Sendable { let who: String?; let state: String?; let at: String? }
    struct Threads: Decodable, Equatable, Sendable { let total: Int?; let open: Int? }
    let title: String?
    let url: String?
    let body: String?
    let draft: Bool?
    let state: String?
    let author: Author?
    let createdAt: String?
    let updatedAt: String?
    let labels: [Label]?
    let refs: [LayerContextReference]?
    let decision: String?
    let reviews: [Review]?
    let commits: Int?
    let comments: Int?
    let threads: Threads?
    let discussions: [LayerContextDiscussion]?
    let earlier: Int?
}

struct LayerContextReference: Decodable, Equatable, Sendable {
    let number: Int?
    let title: String?
    let url: String?
    let state: String?
    let kind: String?
    let closes: Bool?
}

struct LayerContextDiscussion: Decodable, Equatable, Sendable {
    struct Comment: Decodable, Equatable, Sendable {
        let author: String?
        let body: String?
        let url: String?
        let at: String?
        let bot: Bool?
    }
    let id: String?
    let resolved: Bool?
    let outdated: Bool?
    let path: String?
    let line: Int?
    let startLine: Int?
    let comments: [Comment]?
}

struct LayerContextEvent: Decodable, Equatable, Sendable {
    let source: String?
    let at: String?
    let kind: String?
    let who: String?
    let bot: Bool?
    let text: String?
    let body: String?
    let url: String?
    let state: String?
    let ref: LayerContextReference?

    private static let kinds: Set<String> = ["comment", "review", "commit", "force-push", "ready", "draft", "base", "merged", "closed", "reopened", "renamed", "mention", "revision", "finding", "dispatch", "decision"]
    var knownKind: Bool { Self.kinds.contains(kind ?? "") }

    private enum CodingKeys: String, CodingKey { case source, at, kind, who, bot, text, body, url, state, ref }
    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = try c.decodeIfPresent(String.self, forKey: .kind)
        // A future event may have its own payload shape: skip it before reading that shape.
        guard Self.kinds.contains(kind ?? "") else {
            source = nil; at = nil; who = nil; bot = nil; text = nil
            body = nil; url = nil; state = nil; ref = nil
            return
        }
        source = try c.decodeIfPresent(String.self, forKey: .source)
        at = try c.decodeIfPresent(String.self, forKey: .at)
        who = try c.decodeIfPresent(String.self, forKey: .who)
        bot = try c.decodeIfPresent(Bool.self, forKey: .bot)
        text = try c.decodeIfPresent(String.self, forKey: .text)
        body = try c.decodeIfPresent(String.self, forKey: .body)
        url = try c.decodeIfPresent(String.self, forKey: .url)
        state = try c.decodeIfPresent(String.self, forKey: .state)
        ref = try c.decodeIfPresent(LayerContextReference.self, forKey: .ref)
    }

    func isStackMention(_ layers: [Layer]) -> Bool {
        kind == "mention" && ref?.kind == "pr" && layers.contains { $0.pr == ref?.number }
    }
}

/// The graph comes from branch dependencies, never the list's adjacent rows: forks can
/// share a parent, and malformed/cyclic input must terminate.
struct LayerStackPosition: Equatable, Sendable {
    let below: [Layer]
    let above: [Layer]
    let later: [Layer]

    init(layer: Layer, layers: [Layer]) {
        var visited: Set<Int> = [layer.pr]
        var below: [Layer] = []
        var base = layer.baseRef
        while let parent = layers.first(where: { $0.headRef == base }), visited.insert(parent.pr).inserted {
            below.append(parent)
            base = parent.baseRef
        }
        self.below = below
        let above = layers.filter { $0.baseRef == layer.headRef && $0.pr != layer.pr }
        self.above = above
        visited = Set([layer.pr] + above.map(\.pr))
        var queue = above
        var later: [Layer] = []
        while !queue.isEmpty {
            let parent = queue.removeFirst()
            for child in layers where child.baseRef == parent.headRef && visited.insert(child.pr).inserted {
                later.append(child)
                queue.append(child)
            }
        }
        self.later = later
    }

    static func weight(_ layer: Layer, among layers: [Layer]) -> Double {
        func lines(_ l: Layer) -> Double { Double(max(0, l.current?.additions ?? 0) + max(0, l.current?.deletions ?? 0)) }
        let largest = max(1, layers.map(lines).max() ?? 1)
        return 3 + (sqrt(lines(layer) / largest) * 9).rounded()
    }
}

/// Per-stack/per-layer cache, independent of diff/findings errors. A late answer or a
/// cancelled request cannot replace a newer read. `supported` is required at every call.
@MainActor @Observable
final class LayerContextStore {
    struct Key: Hashable, Sendable { let stack: String; let pr: Int }
    struct Entry {
        var value: LayerContext?
        var error: String?
        var loading: Bool
        var head: String
        var request: UUID
    }
    private let review: ReviewAPI
    private(set) var entries: [Key: Entry] = [:]
    init(review: ReviewAPI) { self.review = review }

    func entry(stack: String, pr: Int) -> Entry? { entries[Key(stack: stack, pr: pr)] }

    func load(stack: String, pr: Int, head: String, supported: Bool, force: Bool = false) async {
        guard supported else { return }
        let key = Key(stack: stack, pr: pr)
        if !force, let old = entries[key], old.head == head, old.value != nil, !old.loading { return }
        let request = UUID()
        entries[key] = Entry(value: entries[key]?.value, error: nil, loading: true, head: head, request: request)
        do {
            let value = try await review.context(stack, pr: pr)
            guard entries[key]?.request == request else { return }
            try Task.checkCancellation()
            entries[key]?.value = value
        } catch {
            guard entries[key]?.request == request else { return }
            if !Task.isCancelled { entries[key]?.error = APIError.shown(error) }
        }
        if entries[key]?.request == request { entries[key]?.loading = false }
    }
}

/// Shared presentation of GitHub dates and bot names. Invalid or missing dates stay
/// unknown, instead of masquerading as the current time.
enum ReviewContextText {
    static func date(_ iso: String?) -> Date? {
        guard let iso else { return nil }
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = f.date(from: iso) { return date }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: iso)
    }

    static func age(_ iso: String?, now: Date = Date()) -> String? {
        guard let date = date(iso) else { return nil }
        let days = max(0, Int(now.timeIntervalSince(date) / 86_400))
        if days == 0 { return "today" }
        if days == 1 { return "1 day ago" }
        if days < 14 { return "\(days) days ago" }
        if days < 60 { return "\(days / 7) weeks ago" }
        return "\(days / 30) months ago"
    }

    static func name(_ login: String?) -> String {
        guard let login, !login.isEmpty else { return "Unknown author" }
        let name = login.replacingOccurrences(of: "[bot]", with: "")
        if name == "chatgpt-codex-connector" { return "Codex" }
        if name == "coderabbitai" { return "CodeRabbit" }
        return name
    }

    /// GitHub's disclosure wrappers and machine metadata aren't prose. Convert only
    /// parsed HTML blocks; code examples containing HTML stay byte-for-byte intact.
    @MainActor static func markdown(_ source: String) -> [MarkdownBlock] {
        func readable(_ blocks: [MarkdownBlock]) -> [MarkdownBlock] {
            blocks.flatMap { block -> [MarkdownBlock] in
                switch block {
                case .html(let raw):
                    let text = raw.replacingOccurrences(of: "<!--[\\s\\S]*?-->", with: "", options: .regularExpression)
                        .replacingOccurrences(of: "</?(?:details|summary|dl|dd|div|br)(?:\\s[^>]*)?/?>", with: "\n", options: [.regularExpression, .caseInsensitive])
                        .replacingOccurrences(of: "</?(?:strong|b)>", with: "**", options: [.regularExpression, .caseInsensitive])
                    return text == raw ? [block] : Markdown.parse(text)
                case .quote(let nested): return [.quote(readable(nested))]
                case .list(let ordered, let start, let items):
                    return [.list(ordered: ordered, start: start, items: items.map { .init(task: $0.task, blocks: readable($0.blocks)) })]
                default: return [block]
                }
            }
        }
        return readable(Markdown.remembered(source, keepingLineBreaks: false))
    }

    static func botPreview(_ body: String) -> String {
        let visible = body.replacingOccurrences(of: "<!--[\\s\\S]*?-->", with: " ", options: .regularExpression)
            .replacingOccurrences(of: "<[^>]+>", with: " ", options: .regularExpression)
            .replacingOccurrences(of: "[#*_`>|\\[\\]()!]+", with: " ", options: .regularExpression)
            .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return visible.isEmpty ? "Show the comment" : String(visible.prefix(140))
    }
}
