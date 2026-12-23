import SwiftUI

/// The same Review navigation on a phone's pushed layer and an iPad's detail column.
struct ReviewContextCard: View {
    let stack: ReviewStack
    let layer: Layer
    let entry: LayerContextStore.Entry?
    let openLayer: (Layer) -> Void
    let conversation: () -> Void
    let retry: () -> Void
    @Environment(\.theme) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            // A Mac's tab says so already.
            if !MacCheck.on {
                Label("About this pull request", systemImage: "text.bubble")
                    .font(.ah(.headline)).accessibilityAddTraits(.isHeader)
            }
            ReviewContextRefreshNotice(entry: entry, retry: retry)
            if let g = entry?.value?.github {
                if !MacCheck.on || ReviewContextText.name(g.author?.login) != "ghost" { ReviewContextAuthor(login: g.author?.login, created: g.createdAt, updated: g.updatedAt) }
                if g.draft == true || !(g.labels ?? []).isEmpty {
                    ViewThatFits(in: .horizontal) {
                        labels(g)
                        ScrollView(.horizontal, showsIndicators: false) { labels(g) }
                    }
                }
                // Nothing said is no news on a Mac: its Conversation tab is right above.
                if !MacCheck.on || said(g) != Self.silent {
                    Button(action: conversation) {
                        Label(said(g), systemImage: "bubble.left.and.bubble.right")
                            .font(.ah(.callout)).multilineTextAlignment(.leading)
                    }
                    .buttonStyle(.plain).foregroundStyle(theme.accent)
                }
                references(g.refs ?? [])
                if !MacCheck.on || g.body?.isEmpty == false { ReviewDescription(bodyText: g.body ?? "") }
            } else {
                ReviewContextUnavailable(entry: entry, retry: retry)
            }
            // The Mac's rail has the stack.
            if stack.layers.count > 1, !MacCheck.on {
                Divider()
                ReviewStackPositionView(stack: stack, layer: layer, openLayer: openLayer)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .modifier(ReviewBox(padding: 14))
        .accessibilityIdentifier("review-context")
    }

    private func labels(_ g: GitHubLayerContext) -> some View {
        HStack(spacing: 6) {
            if g.draft == true { StatusTag(text: "Draft", color: theme.limited) }
            ForEach(Array((g.labels ?? []).enumerated()), id: \.offset) { _, label in
                if let name = label.name { StatusTag(text: name, color: theme.muted) }
            }
        }
    }

    private static let silent = "No comments on GitHub"

    private func said(_ g: GitHubLayerContext) -> String {
        var words: [String] = []
        // What was said, as the web says it: only what there is.
        if let comments = g.comments, comments > 0 { words.append("\(comments) comment\(comments == 1 ? "" : "s")") }
        if let total = g.threads?.total, total > 0, let open = g.threads?.open { words.append("\(open) of \(total) threads open") }
        if let reviews = g.reviews, !reviews.isEmpty { words.append("\(reviews.count) review\(reviews.count == 1 ? "" : "s")") }
        return words.isEmpty ? Self.silent : words.joined(separator: " · ")
    }

    @ViewBuilder private func references(_ refs: [LayerContextReference]) -> some View {
        let closes = refs.filter { $0.closes == true }
        let names = refs.filter { $0.closes != true && inStack($0) != nil }
        let mentions = refs.filter { $0.closes != true && inStack($0) == nil }
        if !closes.isEmpty { referenceGroup("Closes", refs: closes) }
        if !names.isEmpty { referenceGroup("Names in this stack", refs: names, short: names.count > 3) }
        if !mentions.isEmpty { referenceGroup("Mentions", refs: mentions) }
    }

    private func inStack(_ ref: LayerContextReference) -> Layer? {
        ref.kind == "pr" ? stack.layers.first { $0.pr == ref.number } : nil
    }

    private func referenceGroup(_ title: String, refs: [LayerContextReference], short: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.ah(.caption).weight(.semibold)).foregroundStyle(theme.muted)
            if short {
                // Keep the role chips readable at every type size rather than shrinking 11
                // labels to fit a phone. Full titles remain in each accessibility label.
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(Array(refs.enumerated()), id: \.offset) { _, ref in
                            if let layer = inStack(ref) {
                                Button { openLayer(layer) } label: {
                                    Text(layer.name).font(.ahMono(.caption).weight(.semibold)).padding(8)
                                        .background(theme.raised, in: Capsule())
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("\(layer.name), \(layer.title), open in Review")
                            }
                        }
                    }
                }
            } else {
                ForEach(Array(refs.enumerated()), id: \.offset) { _, ref in
                    if let layer = inStack(ref) {
                        Button { openLayer(layer) } label: {
                            Text("\(layer.name) · \(layer.title)").font(.ah(.callout)).multilineTextAlignment(.leading)
                        }.buttonStyle(.plain)
                    } else if let url = ref.url.flatMap(URL.init(string:)) {
                        Link(destination: url) {
                            Text("#\(ref.number.map(String.init) ?? "?") \(ref.title ?? "")").font(.ah(.callout))
                        }
                    }
                }
            }
        }
        .foregroundStyle(theme.accent)
    }
}

/// A part of a layer's page: a box of its own on a phone and iPad, flat on a Mac's page, whose parts
/// are told apart by their headings and the room between them.
struct ReviewBox: ViewModifier {
    var padding: CGFloat = 12
    @Environment(\.theme) private var theme
    func body(content: Content) -> some View {
        if MacCheck.on { content } else {
            content.padding(padding).background(theme.tile, in: RoundedRectangle(cornerRadius: padding, style: .continuous))
        }
    }
}

struct ReviewContextAuthor: View {
    let login: String?
    let created: String?
    var updated: String? = nil
    var started = false
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Text(String(ReviewContextText.name(login).prefix(1)).uppercased())
                .font(.ah(.callout).weight(.semibold))
                .foregroundStyle(theme.accent)
                .frame(width: 32, height: 32)
                .background(theme.accent.opacity(0.1), in: Circle())
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(ReviewContextText.name(login)).font(.ah(.callout).weight(.semibold))
                if let date = ReviewContextText.date(created) {
                    Text("\(started ? "Started" : "Opened") \(date.formatted(.dateTime.month(.abbreviated).day().year())) (\(ReviewContextText.age(created) ?? ""))")
                        .font(.ah(.caption)).foregroundStyle(theme.muted)
                }
                if let date = ReviewContextText.date(updated) {
                    Text("Updated \(date.formatted(date: .abbreviated, time: .shortened))")
                        .font(.ah(.caption)).foregroundStyle(theme.faint)
                }
            }
        }
    }
}

/// Visible by default. Long GFM (including tables) keeps its first screen and expands in place.
struct ReviewDescription: View {
    let bodyText: String
    @State private var expanded = false
    @Environment(\.theme) private var theme
    private var long: Bool { bodyText.count > 900 || bodyText.components(separatedBy: "\n").count > 18 }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if bodyText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Text("No description on GitHub.").font(.ah(.callout)).foregroundStyle(theme.muted)
            } else {
                MarkdownView(blocks: ReviewContextText.markdown(bodyText), compact: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxHeight: long && !expanded ? 300 : nil, alignment: .top)
                    .clipped()
                if long {
                    Button(expanded ? "Show less" : "Read the whole description") { expanded.toggle() }
                        .font(.ah(.callout).weight(.semibold)).buttonStyle(.plain).foregroundStyle(theme.accent)
                }
            }
        }
    }
}

private struct ReviewContextUnavailable: View {
    let entry: LayerContextStore.Entry?
    let retry: () -> Void
    @Environment(\.theme) private var theme
    var body: some View {
        if entry == nil || entry?.loading == true {
            ProgressView("Reading GitHub context…").font(.ah(.callout))
        } else {
            VStack(alignment: .leading, spacing: 8) {
                Text(entry?.error.map { "Couldn’t read GitHub: \($0)" } ?? "The host couldn’t read this pull request on GitHub.")
                    .font(.ah(.callout)).foregroundStyle(theme.muted)
                Button("Try Again", action: retry).font(.ah(.callout))
            }
        }
    }
}

/// A failed refresh can leave useful context on screen, with its age made explicit.
private struct ReviewContextRefreshNotice: View {
    let entry: LayerContextStore.Entry?
    let retry: () -> Void
    @Environment(\.theme) private var theme
    var body: some View {
        if entry?.value != nil {
            if entry?.loading == true {
                ProgressView("Refreshing GitHub context…").font(.ah(.caption))
            } else if let error = entry?.error {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Couldn’t refresh GitHub: \(error). Showing the last context.")
                        .font(.ah(.caption)).foregroundStyle(theme.muted)
                    Button("Try Again", action: retry).font(.ah(.caption))
                }
            }
        }
    }
}

struct ReviewStackPositionView: View {
    let stack: ReviewStack
    let layer: Layer
    let openLayer: (Layer) -> Void
    @Environment(\.theme) private var theme

    var body: some View {
        let position = LayerStackPosition(layer: layer, layers: stack.layers)
        let order = stack.layers.filter { $0.state != "closed" }
        VStack(alignment: .leading, spacing: 10) {
            Text("In the stack\(order.firstIndex(where: { $0.pr == layer.pr }).map { " · \($0 + 1) of \(order.count)" } ?? "")")
                .font(.ah(.caption).weight(.semibold)).foregroundStyle(theme.muted).accessibilityAddTraits(.isHeader)
            Label(stack.trunk, systemImage: "arrow.triangle.branch").font(.ahMono(.caption))
            if position.below.count > 1, let under = position.below.first {
                Text("\(position.below.count - 1) layers merge before \(under.name)")
                    .font(.ah(.caption)).foregroundStyle(theme.faint)
            }
            if let under = position.below.first { row(under) }
            row(layer, here: true)
            ForEach(position.above) { row($0) }
            if !position.later.isEmpty {
                Text("\(position.later.count) more built on \(position.above.count == 1 ? position.above[0].name : "those layers")")
                    .font(.ah(.caption)).foregroundStyle(theme.muted)
            } else if position.above.isEmpty {
                Text("Nothing is built on it").font(.ah(.caption)).foregroundStyle(theme.muted)
            }
        }
    }

    private func row(_ item: Layer, here: Bool = false) -> some View {
        Button { if !here { openLayer(item) } } label: {
            HStack(alignment: .top, spacing: 10) {
                Circle().fill(LayerColor.color(item.status, theme)).frame(width: 7, height: 7).padding(.top, 6)
                Text(item.name).font(.ahMono(.caption).weight(.semibold)).frame(minWidth: 30, alignment: .leading)
                VStack(alignment: .leading, spacing: 3) {
                    Text(item.title).font(.ah(.callout)).fixedSize(horizontal: false, vertical: true)
                    Text(here ? "You are here" : item.status.word).font(.ah(.caption)).foregroundStyle(here ? theme.accent : theme.muted)
                }
                Spacer(minLength: 0)
            }
            .padding(8).frame(maxWidth: .infinity, alignment: .leading)
            .background(here ? theme.accent.opacity(0.08) : .clear, in: RoundedRectangle(cornerRadius: 10))
        }
        .buttonStyle(.plain).disabled(here)
        .accessibilityElement(children: .combine)
    }
}

struct ReviewConversationView: View {
    let entry: LayerContextStore.Entry?
    let retry: () -> Void
    @Environment(\.theme) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            ReviewContextRefreshNotice(entry: entry, retry: retry)
            if let context = entry?.value, let github = context.github {
                ForEach(Array((github.reviews ?? []).enumerated()), id: \.offset) { _, review in
                    Text("\(ReviewContextText.name(review.who)) · \(review.state?.replacingOccurrences(of: "_", with: " ").lowercased() ?? "reviewed")")
                        .font(.ah(.callout).weight(.semibold))
                        .foregroundStyle(review.state == "CHANGES_REQUESTED" ? theme.danger : theme.muted)
                }
                if !context.discussions.isEmpty {
                    Text("Threads on its lines").font(ReviewHeading.font).foregroundStyle(ReviewHeading.color(theme)).accessibilityAddTraits(.isHeader)
                    ForEach(Array(context.discussions.enumerated()), id: \.offset) { _, thread in
                        ReviewDiscussionView(thread: thread)
                    }
                }
                if !context.conversation.isEmpty {
                    Text("Comments and reviews · \(context.conversation.count)").font(ReviewHeading.font).foregroundStyle(ReviewHeading.color(theme)).accessibilityAddTraits(.isHeader)
                    ForEach(Array(context.conversation.enumerated()), id: \.offset) { _, event in
                        ReviewContextComment(who: event.who, at: event.at, bot: event.bot == true, bodyText: event.body ?? "", state: event.kind == "review" ? event.text : nil, url: event.url)
                    }
                }
                if context.discussions.isEmpty && context.conversation.isEmpty {
                    Text("Nobody has commented on it on GitHub yet.").font(.ah(.callout)).foregroundStyle(theme.muted)
                }
            } else {
                ReviewContextUnavailable(entry: entry, retry: retry)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityIdentifier("review-conversation")
    }
}

private struct ReviewDiscussionView: View {
    let thread: LayerContextDiscussion
    @State private var expanded: Bool
    @Environment(\.theme) private var theme
    init(thread: LayerContextDiscussion) {
        self.thread = thread
        _expanded = State(initialValue: thread.resolved != true)
    }
    var body: some View {
        DisclosureGroup(isExpanded: $expanded) {
            ForEach(Array((thread.comments ?? []).enumerated()), id: \.offset) { _, comment in
                ReviewContextComment(who: comment.author, at: comment.at, bot: comment.bot == true, bodyText: comment.body ?? "", url: comment.url)
            }
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text(thread.resolved.map { $0 ? "Resolved thread" : "Open thread" } ?? "Thread · status unavailable").foregroundStyle(thread.resolved == true ? theme.muted : theme.limited)
                if let path = thread.path {
                    Text(path + (thread.line.map { ":\(thread.startLine.map { "\($0)–" } ?? "")\($0)" } ?? ""))
                        .font(.ahMono(.caption)).lineLimit(2).truncationMode(.middle)
                }
                if thread.outdated == true { Text("Outdated").font(.ah(.caption)).foregroundStyle(theme.faint) }
            }.font(.ah(.callout))
        }
        .modifier(ReviewBox())
    }
}

private struct ReviewContextComment: View {
    let who: String?
    let at: String?
    let bot: Bool
    let bodyText: String
    var state: String? = nil
    let url: String?
    @State private var expanded = false
    @Environment(\.theme) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                Text(ReviewContextText.name(who)).font(.ah(.callout).weight(.semibold))
                if bot { Text("bot").font(.ah(.caption)).foregroundStyle(theme.faint) }
                Spacer(minLength: 0)
                if let url = url.flatMap(URL.init(string:)) {
                    Link(destination: url) { Image(systemName: "arrow.up.right") }.accessibilityLabel("Open comment on GitHub")
                }
            }
            if let date = ReviewContextText.date(at) {
                Text(date.formatted(date: .abbreviated, time: .shortened)).font(.ah(.caption)).foregroundStyle(theme.faint)
            }
            if let state { Text(state).font(.ah(.caption).weight(.semibold)).foregroundStyle(theme.muted) }
            if !bodyText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                if bot && !expanded {
                    Button { expanded = true } label: {
                        Text(ReviewContextText.botPreview(bodyText)).font(.ah(.callout)).lineLimit(1)
                    }
                    .buttonStyle(.plain).foregroundStyle(theme.muted)
                    .accessibilityHint("Show the whole bot comment")
                } else {
                    MarkdownView(blocks: ReviewContextText.markdown(bodyText), compact: true)
                    if bot { Button("Fold it") { expanded = false }.font(.ah(.caption)) }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .modifier(ReviewBox())
    }
}

struct ReviewHistoryView: View {
    let stack: ReviewStack
    let entry: LayerContextStore.Entry?
    let openLayer: (Layer) -> Void
    let retry: () -> Void
    @State private var showMentions = false
    @Environment(\.theme) private var theme

    private var events: [LayerContextEvent] { entry?.value?.events ?? [] }
    private var hidden: Int { events.filter { $0.isStackMention(stack.layers) }.count }
    private var shown: [LayerContextEvent] {
        Array(events.filter { showMentions || !$0.isStackMention(stack.layers) }.reversed())
    }
    private var days: [(String, [LayerContextEvent])] {
        var days: [(String, [LayerContextEvent])] = []
        for event in shown {
            let day = ReviewContextText.date(event.at)?.formatted(.dateTime.month(.abbreviated).day().year()) ?? "Date unavailable"
            if days.last?.0 == day { days[days.count - 1].1.append(event) } else { days.append((day, [event])) }
        }
        return days
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            ReviewContextRefreshNotice(entry: entry, retry: retry)
            if let context = entry?.value {
                Text(events.count == 1 ? "1 event" : "\(events.count) events").font(.ah(.caption)).foregroundStyle(theme.muted)
                if let earlier = context.github?.earlier, earlier > 0 {
                    Text("\(earlier) older events are only available on GitHub.").font(.ah(.caption)).foregroundStyle(theme.faint)
                }
                if hidden > 0 {
                    Button(showMentions ? "Hide mentions from this stack" : "Show \(hidden) mentions from this stack") { showMentions.toggle() }
                        .font(.ah(.callout)).buttonStyle(.plain)
                }
                if events.isEmpty { Text("No history was returned by the host.").font(.ah(.callout)).foregroundStyle(theme.muted) }
                ForEach(Array(days.enumerated()), id: \.offset) { _, group in
                    VStack(alignment: .leading, spacing: 12) {
                        Text(group.0).font(ReviewHeading.font).foregroundStyle(ReviewHeading.color(theme)).accessibilityAddTraits(.isHeader)
                        ForEach(Array(group.1.enumerated()), id: \.offset) { _, event in
                            historyRow(event)
                        }
                    }
                }
            } else {
                ReviewContextUnavailable(entry: entry, retry: retry)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityIdentifier("review-history")
    }

    private func historyRow(_ event: LayerContextEvent) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: icon(event.kind)).foregroundStyle(event.source == "review" && !MacCheck.on ? theme.accent : theme.muted).frame(width: 18)
            VStack(alignment: .leading, spacing: 5) {
                Text("\(event.who.map { ReviewContextText.name($0) + " " } ?? "")\(event.text ?? event.kind ?? "Event")")
                    .font(.ah(.callout)).fixedSize(horizontal: false, vertical: true)
                HStack {
                    if let date = ReviewContextText.date(event.at) { Text(date.formatted(date: .omitted, time: .shortened)) }
                    if event.source == "review" { Text("Review").foregroundStyle(MacCheck.on ? theme.muted : theme.accent) }
                    if event.bot == true { Text("bot") }
                }.font(.ah(.caption)).foregroundStyle(theme.faint)
                if let ref = event.ref, ref.kind == "pr", let layer = stack.layers.first(where: { $0.pr == ref.number }) {
                    Button("\(layer.name) · \(layer.title)") { openLayer(layer) }.font(.ah(.caption)).buttonStyle(.plain)
                } else if let url = event.url.flatMap(URL.init(string:)) {
                    Link("Open on GitHub", destination: url).font(.ah(.caption))
                }
                if let body = event.body, !body.isEmpty, event.kind != "comment", event.kind != "review" {
                    DisclosureGroup("Details") { MarkdownView(blocks: ReviewContextText.markdown(body), compact: true) }.font(.ah(.caption))
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .modifier(ReviewBox())
    }

    private func icon(_ kind: String?) -> String {
        switch kind {
        case "comment": return "bubble.left"
        case "review", "decision": return "checkmark.bubble"
        case "commit", "revision": return "chevron.left.forwardslash.chevron.right"
        case "force-push": return "arrow.clockwise"
        case "base": return "arrow.triangle.branch"
        case "finding": return "flag"
        case "dispatch": return "paperplane"
        case "merged": return "arrow.triangle.merge"
        default: return "clock"
        }
    }
}

struct ReviewStackAboutView: View {
    let stack: ReviewStack
    let entry: LayerContextStore.Entry?
    let plan: String?
    let openLayer: (Layer) -> Void
    @Environment(\.theme) private var theme
    @ScaledMetric(relativeTo: .caption) private var stripHeight: CGFloat = 38

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Label("About this stack", systemImage: "square.stack.3d.up").font(.ah(.headline)).accessibilityAddTraits(.isHeader)
            if let github = entry?.value?.github {
                ReviewContextAuthor(login: github.author?.login, created: github.createdAt, started: true)
            }
            Text("\(stack.layers.count) layers into \(stack.trunk)").font(.ah(.callout))
            HStack(spacing: 6) {
                Text("\(stack.layers.reduce(0) { $0 + ($1.current?.files ?? 0) }) files").foregroundStyle(theme.muted)
                Text("+\(stack.layers.reduce(0) { $0 + ($1.current?.additions ?? 0) })").foregroundStyle(theme.done)
                Text("−\(stack.layers.reduce(0) { $0 + ($1.current?.deletions ?? 0) })").foregroundStyle(theme.danger)
            }.font(.ah(.caption)).monospacedDigit()
            Text("\(stack.layers.filter { $0.status == .approved || $0.status == .merged }.count) of \(stack.layers.count) reviewed, \(stack.layers.filter { $0.status == .merged }.count) merged")
                .font(.ah(.caption)).foregroundStyle(theme.muted)
            strip
            let purpose = plan?.replacingOccurrences(of: "(No plan file; this is the root PR's description.)\n", with: "") ?? entry?.value?.github?.body
            if let purpose, !purpose.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Divider()
                Text("What it’s for · from \(stack.planPath.map { ($0 as NSString).lastPathComponent } ?? "\(stack.layers.first?.name ?? "the root PR")’s description")")
                    .font(.ah(.caption).weight(.semibold)).foregroundStyle(theme.muted)
                ReviewDescription(bodyText: purpose)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityIdentifier("review-stack-about")
    }

    private var strip: some View {
        GeometryReader { geometry in
            let weights = stack.layers.map { LayerStackPosition.weight($0, among: stack.layers) }
            let total = weights.reduce(0, +)
            let width = max(0, geometry.size.width - CGFloat(max(0, stack.layers.count - 1)) * 3)
            HStack(spacing: 3) {
                ForEach(Array(stack.layers.enumerated()), id: \.element.pr) { index, layer in
                    Button { openLayer(layer) } label: {
                        RoundedRectangle(cornerRadius: 5).fill(LayerColor.color(layer.status, theme).opacity(0.65))
                            .overlay {
                                // The weighted strip remains one segment per layer on a phone;
                                // full names and counts are also in its accessibility labels.
                                if width * CGFloat(weights[index] / max(1, total)) >= 28 {
                                    Text(layer.name).font(.ahMono(.caption2).weight(.semibold)).lineLimit(1).minimumScaleFactor(0.8)
                                }
                            }
                    }
                    .buttonStyle(.plain)
                    .frame(width: width * CGFloat(weights[index] / max(1, total)))
                    .accessibilityLabel("\(layer.name), \(layer.title), \(layer.status.word)")
                }
            }
        }
        .frame(height: stripHeight)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Layers in merge order, sized by changed lines")
    }
}

/// Where you are, always in sight under a layer's title: the stack as a row of segments, one per
/// layer in merge order (this one taller), each a tap from opening, and one line saying what it
/// sits on and what's built on it.
struct ReviewOrientationStrip: View {
    let stack: ReviewStack
    let layer: Layer
    let openLayer: (Layer) -> Void
    @Environment(\.theme) private var theme

    private var order: [Layer] { stack.layers.filter { $0.state != "closed" } }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 3) {
                ForEach(order, id: \.pr) { l in
                    let here = l.pr == layer.pr
                    Button {
                        if !here { openLayer(l) }
                    } label: {
                        RoundedRectangle(cornerRadius: 3, style: .continuous)
                            .fill(LayerColor.color(l.status, theme).opacity(here ? 1 : 0.4))
                            .frame(height: here ? 10 : 6)
                            .frame(maxWidth: .infinity, minHeight: 24)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(here ? "\(l.name), this layer" : "\(l.name): \(l.title)")
                }
            }
            Text(line)
                .font(.ah(.caption))
                .foregroundStyle(theme.muted)
                .lineLimit(2)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("review-orientation")
    }

    private var line: String {
        var words: [String] = []
        if let at = order.firstIndex(where: { $0.pr == layer.pr }) { words.append("\(layer.name) · \(at + 1) of \(order.count)") }
        let under = stack.layers.first { $0.headRef == layer.baseRef }
        words.append("on \(under?.name ?? layer.baseRef)")
        let above = stack.layers.filter { $0.baseRef == layer.headRef && $0.pr != layer.pr }
        if !above.isEmpty { words.append("\(above.map(\.name).joined(separator: ", ")) \(above.count == 1 ? "builds" : "build") on it") }
        return words.joined(separator: " · ")
    }
}

/// What the layer changes, before its lines: its files by folder with their size, the biggest
/// first, each a tap from its place in the diff.
struct ReviewWhatChanged: View {
    let files: [FileDiff]
    let viewed: Set<String>
    let open: (String) -> Void
    @State private var all = false
    @Environment(\.theme) private var theme

    private struct Folder: Identifiable {
        let id: String
        let files: [FileDiff]
        var size: Int { files.reduce(0) { $0 + $1.additions + $1.deletions } }
    }

    private var folders: [Folder] {
        Dictionary(grouping: files) { ($0.path as NSString).deletingLastPathComponent }
            .map { Folder(id: $0.key, files: $0.value.sorted { $0.additions + $0.deletions > $1.additions + $1.deletions }) }
            .sorted { $0.size > $1.size }
    }

    var body: some View {
        let add = files.reduce(0) { $0 + $1.additions }
        let del = files.reduce(0) { $0 + $1.deletions }
        let shown = all ? folders : Array(folders.prefix(4))
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline) {
                Label("What changed", systemImage: "square.stack").font(ReviewHeading.font).foregroundStyle(ReviewHeading.color(theme)).accessibilityAddTraits(.isHeader)
                Spacer()
                Text("\(files.count) file\(files.count == 1 ? "" : "s") +\(add) −\(del)").font(.ahMono(.caption)).foregroundStyle(theme.muted)
            }
            ForEach(shown) { folder in
                VStack(alignment: .leading, spacing: 6) {
                    Text(folder.id.isEmpty ? "(top)" : folder.id + "/")
                        .font(.ahMono(.caption).weight(.semibold))
                        .foregroundStyle(theme.text2)
                        .lineLimit(1).truncationMode(.head)
                    ForEach(folder.files, id: \.path) { file in
                        Button {
                            Haptics.selection()
                            open(file.path)
                        } label: {
                            HStack(spacing: 8) {
                                Image(systemName: viewed.contains(file.path) ? "checkmark.circle.fill" : "doc.text")
                                    .foregroundStyle(viewed.contains(file.path) ? theme.done : theme.faint)
                                    .font(.ah(.caption))
                                Text((file.path as NSString).lastPathComponent)
                                    .font(.ah(.callout)).lineLimit(1).truncationMode(.middle)
                                Spacer(minLength: 8)
                                Text("+\(file.additions)").font(.ahMono(.caption)).foregroundStyle(theme.done)
                                Text("−\(file.deletions)").font(.ahMono(.caption)).foregroundStyle(theme.danger)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint("Opens it in Changes")
                    }
                }
            }
            if folders.count > 4 {
                Button(all ? "Fewer folders" : "All \(folders.count) folders") { withAnimation(.snappy) { all.toggle() } }
                    .font(.ah(.caption).weight(.semibold))
                    .foregroundStyle(theme.accent)
            }
        }
        .accessibilityIdentifier("review-what-changed")
    }
}

/// A review straight to the PR's author on GitHub, for a PR no session here made or is fixing:
/// Request changes, Approve or Comment, with the findings picked and your words.
struct GitHubReviewSheet: View {
    @Bindable var model: ReviewModel
    let layer: Layer
    /// Your own PR: GitHub takes only a comment.
    let own: Bool
    @Environment(\.dismiss) private var dismiss
    @Environment(\.theme) private var theme
    @State private var verdict: String
    @State private var picked: Set<Int>
    @State private var words = ""
    @State private var posting = false
    @State private var failed: String?
    /// The head this was opened on: one that arrives while you write isn't what your verdict is about.
    @State private var head: String

    init(model: ReviewModel, layer: Layer, own: Bool) {
        self.model = model
        self.layer = layer
        self.own = own
        _head = State(initialValue: layer.current?.headSha ?? layer.headSha)
        let open = model.findings(for: layer.pr).filter(\.isOpen)
        _picked = State(initialValue: Set(open.map(\.id)))
        _verdict = State(initialValue: own ? "COMMENT" : open.isEmpty ? "APPROVE" : "REQUEST_CHANGES")
    }

    private var open: [Finding] { model.findings(for: layer.pr).filter(\.isOpen) }
    private var empty: Bool { verdict != "APPROVE" && picked.isEmpty && words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        NavigationStack {
            AhForm {
                Section {
                    Picker("Verdict", selection: $verdict) {
                        Text("Request changes").tag("REQUEST_CHANGES")
                        Text("Approve").tag("APPROVE")
                        Text("Comment").tag("COMMENT")
                    }
                    .pickerStyle(.inline)
                    .labelsHidden()
                    .disabled(own)
                } footer: {
                    Text(own ? "It’s your own pull request, so GitHub takes only a comment."
                         : verdict == "REQUEST_CHANGES" ? "Its author has to answer before it merges. It waits on them here, and comes back when they push."
                         : verdict == "APPROVE" ? "Approved on GitHub, and marked reviewed here."
                         : "Your findings and words, without a verdict.")
                }
                if !open.isEmpty {
                    Section("Findings to include") {
                        ForEach(open) { finding in
                            Toggle(finding.title, isOn: Binding(get: { picked.contains(finding.id) }, set: { on in if on { picked.insert(finding.id) } else { picked.remove(finding.id) } }))
                        }
                    }
                }
                Section {
                    TextField(verdict == "APPROVE" ? "Optional" : "What to change, and why", text: $words, axis: .vertical)
                        .lineLimit(4...10)
                        .accessibilityIdentifier("github-review-words")
                } header: {
                    Text("Your words")
                } footer: {
                    Text("On #\(String(layer.pr)) at \(head.prefix(7)): findings with a line go on that line.")
                }
                if let failed {
                    Section { Banner(text: failed, tone: .error) }
                }
            }
            .navigationTitle("Review \(layer.name) on GitHub")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction).tint(.primary) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(verdict == "REQUEST_CHANGES" ? "Request" : verdict == "APPROVE" ? "Approve" : "Post") { post() }
                        .disabled(posting || empty)
                        .accessibilityIdentifier("github-review-post")
                }
            }
        }
    }

    private func post() {
        posting = true
        failed = nil
        Task {
            defer { posting = false }
            let out = await model.reviewOnGitHub(event: verdict, body: words, findings: Array(picked), head: head)
            if let out, out.posted {
                Haptics.success()
                dismiss()
            } else {
                failed = out?.error ?? model.error ?? "GitHub didn’t take the review."
            }
        }
    }
}
