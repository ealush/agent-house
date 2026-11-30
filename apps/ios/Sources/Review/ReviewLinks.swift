import Foundation

/// A link to a review on a host: its web address with the review's place as the hash
/// (`https://desk.tail1234.ts.net/#review/<stack>/<pr>`), what Copy Link copies from Review and
/// what the "#" completion puts in the box. In an agent's words it's a chip, named for the stack
/// and layer, that opens the review here. Matches `apps/server/web/reviewLinks.ts`.
enum ReviewLinks {
    /// A review chip's link in rendered markdown: this, then the route's fragment ("review/<stack>/<pr>").
    static let scheme = "ah-review:"

    static func link(_ route: ReviewRoute) -> String { scheme + route.fragment }

    /// The review a chip's link opens.
    static func route(fromLink link: String) -> ReviewRoute? {
        guard link.hasPrefix(scheme) else { return nil }
        let route = ReviewRoute(fragment: String(link.dropFirst(scheme.count)))
        return route.stack == nil || route.pick ? nil : route
    }

    /// The link to a review (a layer of it, with `pr`) on the host at `origin`.
    static func webLink(origin: String, stack: String, pr: Int? = nil) -> String {
        let base = origin.hasSuffix("/") ? String(origin.dropLast()) : origin
        return "\(base)/#\(ReviewRoute(stack: stack, pr: pr).fragment)"
    }

    /// The review a link on the host at `origin` names, or nil (another address, or not a review).
    static func review(of url: String, origin: String) -> ReviewRoute? {
        let base = origin.hasSuffix("/") ? String(origin.dropLast()) : origin
        guard url.hasPrefix(base) else { return nil }
        var rest = url.dropFirst(base.count)
        if rest.hasPrefix("/") { rest = rest.dropFirst() }
        guard rest.hasPrefix("#review/") else { return nil }
        var fragment = String(rest.dropFirst())
        if fragment.hasSuffix("/") { fragment.removeLast() }
        let route = ReviewRoute(fragment: fragment)
        guard let stack = route.stack, !route.pick, route.fragment == fragment, !stack.isEmpty else { return nil }
        return route
    }

    /// What a review's chip says: the stack's title, and the layer's role and number when it names one.
    static func label(_ route: ReviewRoute, branches: [ReviewStateDTO.Branch]) -> String {
        let layers = branches.filter { $0.stackId == route.stack }
        let title = layers.first?.stackTitle ?? "Review"
        guard let pr = route.pr else { return title }
        let role = layers.first { $0.pr == pr }?.role ?? ""
        return "\(title) · \(role.isEmpty ? "" : "\(role) ")#\(pr)"
    }

    /// The "#" completion's reviews: each open stack, then its layers, matching `query` by the
    /// stack's title, a layer's role, its number or "#number", at most 12. Picking one puts its
    /// link in the box (`web/reviewLinks.ts` rankReviews).
    static func completions(_ branches: [ReviewStateDTO.Branch], query: String, origin: String) -> [CompletionTrigger.Item] {
        let q = query.lowercased().hasPrefix("#") ? String(query.lowercased().dropFirst()) : query.lowercased()
        var order: [String] = []
        var stacks: [String: [ReviewStateDTO.Branch]] = [:]
        for b in branches {
            if stacks[b.stackId] == nil { order.append(b.stackId) }
            stacks[b.stackId, default: []].append(b)
        }
        var scored: [(score: Double, item: CompletionTrigger.Item)] = []
        for id in order {
            let layers = stacks[id] ?? []
            let title = layers.first?.stackTitle ?? "Review"
            let t = title.lowercased()
            let stackScore: Double = q.isEmpty ? 2 : t.hasPrefix(q) ? 4 : t.contains(q) ? 3 : 0
            if stackScore > 0 {
                let repo = layers.first?.repo ?? ""
                scored.append((stackScore + 0.5, .init(value: webLink(origin: origin, stack: id) + " ", label: title, detail: "Review · \(repo) · \(layers.count) layer\(layers.count == 1 ? "" : "s")")))
            }
            for l in layers {
                let role = l.role.lowercased()
                let score: Double = q.isEmpty ? 1 : String(l.pr).hasPrefix(q) ? 4 : (!role.isEmpty && role == q) ? 4 : (!role.isEmpty && role.hasPrefix(q)) ? 3 : stackScore > 0 ? 1 : 0
                if score > 0 {
                    scored.append((score, .init(value: webLink(origin: origin, stack: id, pr: l.pr) + " ", label: "\(l.role.isEmpty ? "" : "\(l.role) ")#\(l.pr)", detail: "Review · \(title)")))
                }
            }
        }
        return scored.enumerated()
            .sorted { a, b in a.element.score != b.element.score ? a.element.score > b.element.score : a.offset < b.offset }
            .prefix(12)
            .map(\.element.item)
    }
}
