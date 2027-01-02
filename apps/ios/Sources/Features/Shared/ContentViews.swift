import ImageIO
import SwiftUI
import UIKit
import os

/// Loads a file from the host through the authenticated file API (images in messages and
/// widgets, previews). Absent outside a signed-in session.
struct HostFiles: Sendable {
    /// Where they are (`APIClient.place`): pictures are kept by it and their path.
    var place = ""
    /// They're on a machine the host can't read them from: no file is linked, and no picture shown.
    var away = false
    /// Nil where it can't be had here; throwing why it didn't come otherwise (`PictureFault`).
    let load: @Sendable (String) async throws -> Data?
    /// Counts the times the host came back into reach: pictures that didn't come are asked for again.
    var returns: (@MainActor @Sendable () -> Int)? = nil
    /// A claimed sender's picture by its path on the host (`MessageFrom.claimedAvatar`); nil
    /// where nothing can fetch it, and the emoji or terminal mark stands instead.
    var avatar: (@Sendable (String) async -> Data?)? = nil
    /// Opens a host path (a link to a file, an attachment) or a picture that came inline: Quick
    /// Look in the app, once it's here. None where nothing opens (a review's pictures).
    var open: (@MainActor @Sendable (String) async -> Void)?
    /// Opens a message's pictures and videos together in Quick Look, at the one tapped (its
    /// place among them), to swipe from one to the next. None where they open one at a time.
    var browse: (@MainActor @Sendable ([String], Int) async -> Void)? = nil
    /// The session's copies of its attachments (their tiles' thumbnails, what Quick Look opens);
    /// none where nothing is kept (a review's pictures).
    var kept: HostFileStore? = nil
    /// Where "@path" in a message is looked up, so one naming a file there opens it.
    var mentions: MentionLookup? = nil
    /// Live sessions (`uid → display label`) for clickable session name chips (`#<uid>`, `<uid>`, URLs).
    var sessions: (@MainActor @Sendable () -> [String: String])? = nil
    /// Their agents (`uid → agent`), whose logos their chips lead with.
    var sessionAgents: (@MainActor @Sendable () -> [String: String])? = nil
    /// Opens a referenced session by uid.
    var openSession: (@MainActor @Sendable (String) -> Void)? = nil
    /// The repositories the host reviews (lowercased "owner/name"): a link to a pull request in
    /// one is a chip that opens its review (`PullLinks`).
    var pulls: (@MainActor @Sendable () -> Set<String>)? = nil
    /// The session's own repository ("owner/name"), where "#286" names a pull request, as on GitHub.
    var pullHome: (@MainActor @Sendable () -> String?)? = nil
    /// Which of these "#<n>" are pull requests in that repository, as the host says (asking about
    /// the rest); nil where it can't say, and then every "#<n>" is a chip.
    var pullKnown: (@MainActor @Sendable (String, Set<Int>) -> Set<Int>?)? = nil
    /// Opens a pull request's review.
    var openPull: (@MainActor @Sendable (PullRef) -> Void)? = nil
    /// How pull requests stand now: the mark at each one's name, and what the name opens says so (`PullCard`).
    var stands: PullStands? = nil
    /// The host's web address and its reviews' layers: a link to a review there is a chip named
    /// for its stack and layer (`ReviewLinks`), which `openReview` opens.
    var reviews: (@MainActor @Sendable () -> (origin: String, branches: [ReviewStateDTO.Branch])?)? = nil
    var openReview: (@MainActor @Sendable (ReviewRoute) -> Void)? = nil
}

private struct HostFilesKey: EnvironmentKey {
    static let defaultValue: HostFiles? = nil
}

extension EnvironmentValues {
    var hostFiles: HostFiles? {
        get { self[HostFilesKey.self] }
        set { self[HostFilesKey.self] = newValue }
    }
}

/// Run in Terminal: types a snippet into a shell in the session's folder and presses Return
/// (`SceneModel.runInShell`). Set on a live session's agent messages, so their code blocks
/// offer it; absent elsewhere.
struct SnippetRun: Sendable {
    /// Where it runs, for the menu: the project, and the branch when there is one.
    let place: String
    let run: @MainActor @Sendable (String) -> Void
    /// Types it at the prompt without pressing Return, to look at or change first; nil where
    /// the host can't (attachedTerminal 1).
    var type: (@MainActor @Sendable (String) -> Void)? = nil
}

private struct SnippetRunKey: EnvironmentKey {
    static let defaultValue: SnippetRun? = nil
}

extension EnvironmentValues {
    var snippetRun: SnippetRun? {
        get { self[SnippetRunKey.self] }
        set { self[SnippetRunKey.self] = newValue }
    }
}

private struct QuotesBlocksKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    /// Set, Markdown drawn from its text marks each block and list item with its own source
    /// (`MarkdownSource`), so a swipe on one quotes it alone (`TranscriptCell`).
    var quotesBlocks: Bool {
        get { self[QuotesBlocksKey.self] }
        set { self[QuotesBlocksKey.self] = newValue }
    }
}

extension EnvironmentValues {
    /// The ink of a text's paragraphs, where it isn't the quieter one of notes and reviews.
    @Entry var proseInk: Color?
    /// Set in your own message: what a tap on a quote in it does (the quote's blocks as written, no chips in them).
    @Entry var quoteTapped: (@MainActor @Sendable ([MarkdownBlock]) -> Void)?
    /// Whether a link that leads nowhere is its words alone (everywhere in Review), not a link nothing answers.
    @Entry var dropsDeadLinks = false
    /// These are an agent's own words: a list whose every item opens in bold, or with a pull request's name, is points.
    @Entry var drawsPoints = false
}

extension View {
    /// What was said in a conversation, by an agent, another session or you: in the text's full ink.
    func said() -> some View { modifier(Said()) }
}

private struct Said: ViewModifier {
    @Environment(\.theme) private var theme

    func body(content: Content) -> some View { content.environment(\.proseInk, theme.text) }
}

/// Parsed GFM drawn natively. Links go through `LinkPolicy`: web links open in the browser,
/// host paths open through the file API, anything else is refused.
struct MarkdownView: View {
    let blocks: [MarkdownBlock]
    var compact = false
    @Environment(\.theme) private var theme
    @Environment(\.hostFiles) private var hostFiles
    @Environment(\.dropsDeadLinks) private var dropsDeadLinks
    @Environment(\.textMenu) private var textMenu
    @Environment(\.quotesBlocks) private var quotesBlocks
    @Environment(\.drawsPoints) private var drawsPoints
    @Environment(\.layoutDirection) private var layoutDirection
    /// The text it was parsed from, when it was (not a quote's or a list item's blocks).
    private var source: String?

    /// Your attachments where you put them: token → its path on the host, or a picture's
    /// place in `gallery` (`Attachment.placed`).
    var uploads: [String: String] = [:]
    /// The message's pictures and films, in order: a picture's chip opens it among them.
    var gallery: [String] = []

    /// `keepingLineBreaks`: each new line in the text is one (your own words), not a space.
    init(_ text: String, compact: Bool = false, keepingLineBreaks: Bool = false, uploads: [String: String] = [:], gallery: [String] = []) {
        blocks = Markdown.remembered(text, keepingLineBreaks: keepingLineBreaks)
        source = text
        self.compact = compact
        self.uploads = uploads
        self.gallery = gallery
    }

    init(blocks: [MarkdownBlock], compact: Bool = false) {
        self.blocks = blocks
        self.compact = compact
    }

    var body: some View {
        let blocks = linkingReviews(linkingPulls(linkingSessions(linkingFiles(self.blocks))))
        // The linking changes words, never which blocks there are.
        let sources = quotesBlocks ? source.map(Markdown.rememberedSources).flatMap { $0.count == blocks.count ? $0 : nil } : nil
        let pulls = hostFiles?.stands == nil ? [] : Markdown.pulls(in: blocks)
        // Only a list that stands by itself in the reply: not one in an item, a quote or a table (`points-cases.json`).
        let points = ProsePoints(lists: drawsPoints && source != nil, pulls: pulls, stands: hostFiles?.stands)
        // Each block at the side its own words start from (`Bidi`): a Hebrew paragraph at the
        // right, an English one under it at the left, however wide the stack is.
        BlockStack(spacing: compact ? 6 : 10, container: layoutDirection) {
            if let textMenu {
                // Selectable: prose that follows on is one text view, so a drag selects across it.
                ForEach(Array(Self.runs(blocks).enumerated()), id: \.offset) { _, entry in
                    switch entry.run {
                    case .prose(let prose):
                        SelectableProse(blocks: prose, compact: compact, menu: textMenu, sources: sources.map { Array($0[entry.at..<entry.at + prose.count]) }, points: points, pullCard: pullCard)
                            .spaceOver(space(over: entry.at, in: blocks))
                    case .block(let block): BlockView(block: block, source: sources?[entry.at], points: points, pullCard: pullCard).modifier(QuoteTap(block: self.blocks[entry.at])).spaceOver(space(over: entry.at, in: blocks))
                    }
                }
            } else {
                ForEach(Array(blocks.enumerated()), id: \.offset) { index, block in
                    BlockView(block: block, source: sources?[index]).modifier(QuoteTap(block: self.blocks[index])).spaceOver(space(over: index, in: blocks))
                }
            }
        }
        .modifier(AsksPullStands(pulls: pulls, stands: hostFiles?.stands))
        .environment(\.openURL, OpenURLAction { url in
            // A pull request's chip: its review here (GitHub's page where there's none to open it).
            if let target = PullLinks.target(fromLink: url.absoluteString) {
                guard let open = hostFiles?.openPull else { return .systemAction(target.url) }
                open(target.pull)
                return .handled
            }
            // A review's chip: that review, here.
            if let route = ReviewLinks.route(fromLink: url.absoluteString) {
                hostFiles?.openReview?(route)
                return .handled
            }
            if let uid = SessionMentions.uid(fromLink: url.absoluteString) {
                hostFiles?.openSession?(uid)
                return .handled
            }
            // An @file's link: the file, in the session's folder.
            if let path = Mentions.path(fromLink: url.absoluteString) {
                // A picture's chip: that picture, with the message's others a swipe away.
                if let place = Attachment.place(fromMark: path) {
                    guard gallery.indices.contains(place) else { return .discarded }
                    if gallery.count > 1, let browse = hostFiles?.browse {
                        Task { await browse(gallery, place) }
                    } else {
                        Task { await hostFiles?.open?(gallery[place]) }
                    }
                    return .handled
                }
                Task { await hostFiles?.open?(path) }
                return .handled
            }
            switch LinkPolicy.classify(url.absoluteString.removingPercentEncoding ?? url.absoluteString) {
            case .external: return .systemAction
            case .hostFile(let path):
                Task { await hostFiles?.open?(path) }
                return .handled
            case .refused: return .discarded
            }
        })
    }
}

extension MarkdownView {
    /// A pull request's name pressed among words: its card there, on a host that can say how it stands.
    private var pullCard: (@MainActor (PullRef, UIView, CGRect) -> Void)? {
        guard let stands = hostFiles?.stands, let open = hostFiles?.openPull else { return nil }
        return { [theme] pull, view, rect in PullCard.open(pull, stands: stands, theme: theme, from: view, at: rect) { open(pull) } }
    }

    private func space(over index: Int, in blocks: [MarkdownBlock]) -> CGFloat? {
        index == 0 ? nil : MarkdownRhythm.space(after: blocks[index - 1], before: blocks[index], compact: compact)
    }

    /// `Markdown.runs`, each with the place of its first block among `blocks`.
    private static func runs(_ blocks: [MarkdownBlock]) -> [(run: MarkdownRun, at: Int)] {
        var at = 0
        return Markdown.runs(blocks).map { run in
            defer { if case .prose(let prose) = run { at += prose.count } else { at += 1 } }
            return (run, at)
        }
    }

    private func linkingFiles(_ blocks: [MarkdownBlock]) -> [MarkdownBlock] {
        let away = hostFiles?.away == true
        let linked = away ? Markdown.withoutFileLinks(blocks) : linkingMentions(blocks)
        return dropsDeadLinks ? Markdown.withoutDeadLinks(linked, opensFiles: !away && hostFiles?.open != nil) : linked
    }

    /// "@path" naming a file that's there: a link that opens it (looked up as it's drawn, drawn
    /// again once known).
    private func linkingMentions(_ blocks: [MarkdownBlock]) -> [MarkdownBlock] {
        let paths = Markdown.mentionPaths(blocks)
        guard !paths.isEmpty else { return blocks }
        var files = uploads
        if let lookup = hostFiles?.mentions, let cwd = lookup.cwd() {
            for path in paths where files[path] == nil {
                let target = Mentions.resolve(path, in: cwd)
                if lookup.files.exists(target) == true { files[path] = target }
            }
        }
        return Markdown.linkingMentions(blocks, files: files.filter { paths.contains($0.key) })
    }

    private func linkingSessions(_ blocks: [MarkdownBlock]) -> [MarkdownBlock] {
        guard let map = hostFiles?.sessions?(), !map.isEmpty else { return blocks }
        return Markdown.linkingSessions(blocks, sessions: map, agents: hostFiles?.sessionAgents?() ?? [:])
    }

    /// A link to a review on the host: a chip named for its stack and layer, opening it.
    private func linkingReviews(_ blocks: [MarkdownBlock]) -> [MarkdownBlock] {
        guard hostFiles?.openReview != nil, let here = hostFiles?.reviews?() else { return blocks }
        return Markdown.linkingReviews(blocks, origin: here.origin, branches: here.branches)
    }

    /// A link to a pull request in a repository the host reviews: a chip that opens its review.
    private func linkingPulls(_ blocks: [MarkdownBlock]) -> [MarkdownBlock] {
        guard hostFiles?.openPull != nil, let repos = hostFiles?.pulls?(), !repos.isEmpty else { return blocks }
        let home = hostFiles?.pullHome?()
        // "#286" is a chip once the host says #286 is a pull request there.
        let numbers = home == nil ? [] : Markdown.barePullNumbers(blocks)
        let known = home.flatMap { repo in numbers.isEmpty ? Set<Int>() : hostFiles?.pullKnown?(repo, numbers) }
        return Markdown.linkingPulls(blocks, repos: repos, home: home, known: known)
    }
}

/// A quote in your own message is a way to where it's from. A link in it still opens, a hold still has the
/// message's menu, a swipe is still the message's.
private struct QuoteTap: ViewModifier {
    let block: MarkdownBlock
    @Environment(\.quoteTapped) private var quoteTapped

    func body(content: Content) -> some View {
        if let quoteTapped, case .quote(let blocks) = block {
            content.contentShape(Rectangle()).onTapGesture { quoteTapped(blocks) }
        } else {
            content
        }
    }
}

private struct BlockView: View {
    let block: MarkdownBlock
    /// Its own Markdown, for a swipe on it to quote (`\.quotesBlocks`): a list's, item by item.
    var source: MarkdownSource?
    var points = ProsePoints.none
    var pullCard: (@MainActor (PullRef, UIView, CGRect) -> Void)? = nil
    @Environment(\.theme) private var theme
    @Environment(\.proseInk) private var ink
    @Environment(\.textMenu) private var textMenu
    @Environment(\.colorScheme) private var scheme
    /// The direction of the place it's in (before its own, `readingDirection`, is applied).
    @Environment(\.layoutDirection) private var layoutDirection

    var body: some View {
        content.background {
            if let source, source.items.isEmpty, block != .rule { QuoteMark(source: source.text) }
        }
        .readingDirection(Bidi.direction(block))
    }

    @ViewBuilder
    private var content: some View {
        switch block {
        case .heading(let level, let inlines):
            let style: Font.TextStyle = level == 1 ? .title2 : level == 2 ? .title3 : .headline
            Text(InlineText.attributed(inlines, theme: theme, style: style, isolating: Bidi.direction(inlines) == .rightToLeft))
                .font(level <= 2 ? .ah(style).bold() : .ah(style))
                .foregroundStyle(theme.text)
                .accessibilityAddTraits(.isHeader)
        case .paragraph(let inlines):
            ParagraphView(inlines: inlines, points: points, pullCard: pullCard)
        case .code(let language, let text):
            // A Mermaid fence is the diagram it describes.
            if Diagram.isMermaid(language) {
                DiagramView(source: text)
            } else {
                CodeBlockView(code: text, language: language, direction: Bidi.codeDirection(language: language, text: text))
            }
        case .quote(let blocks):
            HStack(alignment: .top, spacing: 10) {
                RoundedRectangle(cornerRadius: 1.5).fill(theme.faint.opacity(0.5)).frame(width: 3)
                // Quieter than what's said around it; in words that are quiet already (ah's own), no louder.
                MarkdownView(blocks: blocks, compact: true).foregroundStyle(theme.muted).environment(\.proseInk, ink == theme.text ? nil : ink)
            }
            // As tall as its words: the bar is a shape, and takes any height it's offered.
            .fixedSize(horizontal: false, vertical: true)
        case .list(let ordered, let start, let items) where textMenu != nil && points.lists && Markdown.points(items) != nil:
            pointList(Markdown.points(items) ?? [], items, start: ordered ? start : nil)
        case .list(let ordered, let start, let items):
            BlockStack(spacing: 6, container: Bidi.direction(block).map(LayoutDirection.init) ?? layoutDirection) {
                ForEach(Array(items.enumerated()), id: \.offset) { index, item in
                    // Each item reads its own way, its marker at the side it starts from.
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        if let task = item.task {
                            Image(systemName: task ? "checkmark.square.fill" : "square")
                                .foregroundStyle(task ? theme.done : theme.muted)
                                .accessibilityLabel(task ? "Done" : "To do")
                        } else {
                            Text(ordered ? "\(start + index)." : "•").foregroundStyle(theme.muted).monospacedDigit()
                        }
                        MarkdownView(blocks: item.blocks, compact: true)
                    }
                    .background {
                        if let items = source?.items, items.indices.contains(index) { QuoteMark(source: items[index]) }
                    }
                    .readingDirection(Bidi.direction(item))
                }
            }
        case .table(let header, let alignments, let rows):
            TableBlock(header: header, alignments: alignments, rows: rows, points: points, pullCard: pullCard)
        case .rule:
            Divider()
        case .html(let raw):
            Text(raw).font(theme.mono).foregroundStyle(theme.muted).textSelection(.enabled)
        }
    }
}

extension BlockView {
    /// Points whose items hold more than words (code, a table, a picture): as `ProseText` draws the others.
    private func pointList(_ all: [MarkdownPoint], _ items: [MarkdownBlock.ListItem], start: Int?) -> some View {
        let column = start.map { ProseText.numbers($0, items.count) } ?? 0
        let marked = ProseText.marked(all, ordered: start != nil, points)
        return BlockStack(spacing: 10, container: Bidi.direction(block).map(LayoutDirection.init) ?? layoutDirection) {
            ForEach(Array(items.enumerated()), id: \.offset) { index, item in
                VStack(alignment: .leading, spacing: 6) {
                    let first = item.blocks[0].withoutImages
                    // Its number and its mark are among its words, so a selection takes them together.
                    SelectableProse(blocks: [first.words], compact: true, menu: textMenu!,
                                    points: points.opening(.init(number: start.map { $0 + index }, column: column, marked: marked)), pullCard: pullCard)
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(Array(first.pictures.enumerated()), id: \.offset) { _, picture in HostImage(source: picture.src, alt: picture.alt) }
                        if item.blocks.count > 1 { MarkdownView(blocks: Array(item.blocks.dropFirst()), compact: true) }
                    }
                    .padding(.leading, ProseText.edge(numbered: start != nil, column: column, marked: marked))
                }
                .background {
                    if let items = source?.items, items.indices.contains(index) { QuoteMark(source: items[index]) }
                }
                .readingDirection(Bidi.direction(item))
            }
        }
    }
}

private extension MarkdownBlock {
    /// A paragraph's words, and the pictures drawn after them: those in it, and those its code names.
    var withoutImages: (words: MarkdownBlock, pictures: [(alt: String, src: String)]) {
        guard case .paragraph(let inlines) = self else { return (self, []) }
        return (.paragraph(inlines.filter { if case .image = $0 { false } else { true } }), inlines.compactMap(\.picture))
    }
}

/// Paragraph text; images inside it, and pictures its code names, are drawn after the text.
private struct ParagraphView: View {
    let inlines: [MarkdownInline]
    var points = ProsePoints.none
    var pullCard: (@MainActor (PullRef, UIView, CGRect) -> Void)? = nil
    @Environment(\.theme) private var theme
    @Environment(\.textMenu) private var textMenu
    @Environment(\.proseInk) private var ink
    @Environment(\.tapTaken) private var tapTaken

    var body: some View {
        let images = inlines.compactMap(\.picture)
        VStack(alignment: .leading, spacing: 8) {
            if let textMenu {
                let words = inlines.filter { if case .image = $0 { false } else { true } }
                if !words.isEmpty { SelectableProse(blocks: [.paragraph(words)], menu: textMenu, points: points, pullCard: pullCard) }
            } else {
                let direction = Bidi.direction(inlines)
                InlineText.text(inlines, theme: theme, direction: direction, pressed: tapTaken)
                    .foregroundStyle(ink ?? theme.text2)
                    .chips(InlineText.hasChips(inlines), font: AhType.uiFont(.body), colors: theme.mention, rightToLeft: direction == .rightToLeft)
                    // Room between its lines for the chips on them, as SelectableProse has.
                    .lineSpacing(MentionChip.leading(AhType.uiFont(.body)))
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                    .linkPresses(tapTaken && inlines.contains(where: InlineText.linked))
            }
            ForEach(Array(images.enumerated()), id: \.offset) { _, image in
                HostImage(source: image.src, alt: image.alt)
            }
        }
    }
}

extension LayoutDirection {
    init(_ direction: TextDirection) {
        self = direction == .rightToLeft ? .rightToLeft : .leftToRight
    }
}

/// The direction a block's words read in, which `BlockStack` places it by.
private struct BlockDirectionKey: LayoutValueKey {
    static let defaultValue: TextDirection? = nil
}

extension View {
    /// Draws this content in its words' own direction (`Bidi`): right-to-left content
    /// right-aligned, its list markers, quote bar and indents mirrored; and tells a `BlockStack`
    /// which side to place it at. nil keeps the place's own direction.
    @ViewBuilder func readingDirection(_ direction: TextDirection?) -> some View {
        if let direction {
            environment(\.layoutDirection, LayoutDirection(direction)).layoutValue(key: BlockDirectionKey.self, value: direction)
        } else {
            self
        }
    }

    /// An agent's words across the room they have, from the side `text` starts on: Hebrew at the right, as in the
    /// message over it. What stands beside them (a mark, a key) keeps the app's side.
    func onItsOwnSide(_ text: String) -> some View {
        frame(maxWidth: .infinity, alignment: .leading).readingDirection(Bidi.firstStrong(text))
    }
}

/// The room between two blocks: a heading stands off what's over it and close to what it heads.
enum MarkdownRhythm {
    static func space(after: MarkdownBlock, before: MarkdownBlock, compact: Bool) -> CGFloat {
        if case .heading = after { return compact ? 6 : 8 }
        if case .heading = before { return compact ? 10 : 16 }
        return compact ? 6 : 10
    }
}

/// The room a block wants over it in a `BlockStack`; nil takes the stack's own.
private struct SpaceOverKey: LayoutValueKey {
    static let defaultValue: CGFloat? = nil
}

extension View {
    fileprivate func spaceOver(_ space: CGFloat?) -> some View { layoutValue(key: SpaceOverKey.self, value: space) }
}

/// Blocks one under another, as a leading `VStack` stacks them, but each at the side its own
/// words start from: a Hebrew paragraph narrower than the stack sits at its right, an English
/// one under it at its left. The stack is as wide as its widest block (a bubble hugs its words).
struct BlockStack: Layout {
    var spacing: CGFloat
    /// The stack's own direction, which a block of no direction (`readingDirection(nil)`) keeps.
    var container: LayoutDirection

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        var width: CGFloat = 0
        var height: CGFloat = 0
        for (i, view) in subviews.enumerated() {
            let size = view.sizeThatFits(ProposedViewSize(width: proposal.width, height: nil))
            width = max(width, size.width)
            height += size.height + (i > 0 ? view[SpaceOverKey.self] ?? spacing : 0)
        }
        return CGSize(width: width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for (i, view) in subviews.enumerated() {
            if i > 0 { y += view[SpaceOverKey.self] ?? spacing }
            let size = view.sizeThatFits(ProposedViewSize(width: bounds.width, height: nil))
            // SwiftUI mirrors a layout's placements in a right-to-left place, so its leading side
            // is always minX here: a block reading against the stack's way goes to the far side.
            let against = view[BlockDirectionKey.self].map { LayoutDirection($0) != container } ?? false
            let x = against ? bounds.maxX - size.width : bounds.minX
            view.place(at: CGPoint(x: x, y: y), anchor: .topLeading, proposal: ProposedViewSize(width: min(size.width, bounds.width), height: size.height))
            y += size.height
        }
    }
}

enum InlineText {
    /// Inline runs as one `Text`, its @files marked for `MentionChipRenderer` to draw their
    /// chips (a mark a `Text` carries, not an attributed string). `points`: how the pull requests it names stand,
    /// each chip's mark (drawn for `scheme`).
    ///
    /// `direction`: the paragraph's (`Bidi.direction`). In a right-to-left one, code and each
    /// chip are isolated runs of their own (so `foo.bar()` and a path keep their order), and the
    /// room at a chip's sides is made by the letters outside it: its own last letter, kerned, sits
    /// at whichever side its own words end.
    ///
    /// `pressed`: each link marked with where it leads (`LinkPlace`), for `linkPresses`.
    static func text(_ inlines: [MarkdownInline], theme: Theme, style: Font.TextStyle = .body, direction: TextDirection? = nil, points: ProsePoints = .none, scheme: ColorScheme = .dark, pressed: Bool = false) -> Text {
        let rtl = direction == .rightToLeft
        let marked = pressed ? Self.linked : Self.marked
        guard inlines.contains(where: marked) else { return Text(attributed(inlines, theme: theme, style: style, isolating: rtl)) }
        let font = AhType.uiFont(style)
        /// Where a link goes, before its words (`LinkMark`).
        func lead(_ url: String) -> Text? {
            if let pull = PullLinks.target(fromLink: url)?.pull, points.marks(pull),
               let mark = PointMark.text(points[pull], font: font, theme: theme, traits: UITraitCollection(userInterfaceStyle: scheme == .dark ? .dark : .light)) { return mark }
            return LinkMark.of(url).flatMap { LinkMarkImage.text($0, font: font, chip: MentionChip.isChip(url), tint: MentionChip.isChip(url) ? Color(uiColor: theme.mention.words) : theme.link, ink: theme.text) }
        }
        enum Part {
            case words(AttributedString)
            /// A chip's words, and the mark before them.
            case chip(AttributedString, lead: Text?)
            case text(Text)
        }
        var parts: [Part] = []
        for inline in inlines {
            switch inline {
            case .link(_, let url) where MentionChip.isChip(url):
                // Its chip in place of the band an attributed background draws.
                var words = attributed(inline, theme: theme, style: style)
                words.backgroundColor = nil
                parts.append(.chip(words, lead: lead(url)))
            case .link(_, let url) where pressed || LinkMark.of(url) != nil:
                // A link that isn't a chip: its mark, then its words.
                let words = attributed(inline, theme: theme, style: style, isolating: rtl)
                parts.append(.text((lead(url).map { Text("\($0)\(Text(words))") } ?? Text(words)).leading(to: words)))
            case .emphasis(let children) where children.contains(where: marked):
                parts.append(.text(text(children, theme: theme, style: style, direction: direction, points: points, scheme: scheme, pressed: pressed).italic()))
            case .strong(let children) where children.contains(where: marked):
                parts.append(.text(text(children, theme: theme, style: style, direction: direction, points: points, scheme: scheme, pressed: pressed).bold()))
            case .strike(let children) where children.contains(where: marked):
                parts.append(.text(text(children, theme: theme, style: style, direction: direction, points: points, scheme: scheme, pressed: pressed).strikethrough()))
            default:
                if case .words(let before) = parts.last {
                    parts[parts.count - 1] = .words(before + attributed(inline, theme: theme, style: style, isolating: rtl))
                } else {
                    parts.append(.words(attributed(inline, theme: theme, style: style, isolating: rtl)))
                }
            }
        }
        // A chip reaches past its letters at its sides: the letter before it and its own last
        // letter are kerned wider by as much (a space between two chips for both), and a "(" or
        // "." right against it (no space) a little more, off its edge.
        let size = font.pointSize
        let reach = MentionChip.reach(size)
        func room(_ neighbour: Character?) -> CGFloat {
            reach + (neighbour.map { $0.isWhitespace } ?? true ? 0 : MentionChip.apart(size))
        }
        // The room after each chip, for its last letter (below).
        var after: [Int: CGFloat] = [:]
        for i in parts.indices {
            guard case .chip = parts[i] else { continue }
            if i > 0, case .words(var before) = parts[i - 1], !before.characters.isEmpty {
                // Through `.kern`: the attribute's key type spelled out crashed Swift 6.4's type
                // checker (constraints.size() == 1 in bindOverloadType), so the app didn't build.
                let last = before.characters.index(before: before.endIndex)
                before[last..<before.endIndex].kern = (before[last..<before.endIndex].kern ?? 0) + room(before.characters.last)
                parts[i - 1] = .words(before)
            }
            if rtl {
                // Right to left, its last letter may be at either end of it (a path reads from the
                // left inside a Hebrew sentence): the letter after it is kerned instead, which
                // stands what follows off its far side.
                if i + 1 < parts.count, case .words(var next) = parts[i + 1], !next.characters.isEmpty {
                    let first = next.characters.startIndex
                    let end = next.characters.index(after: first)
                    next[first..<end].kern = (next[first..<end].kern ?? 0) + reach
                    parts[i + 1] = .words(next)
                }
                after[i] = 0
            } else if i + 1 < parts.count, case .words(let next) = parts[i + 1] {
                after[i] = room(next.characters.first)
            } else {
                after[i] = reach
            }
        }
        var out = Text(verbatim: "")
        for (i, part) in parts.enumerated() {
            let piece: Text
            switch part {
            case .words(let words): piece = Text(words)
            case .chip(let words, let lead) where rtl && !words.characters.isEmpty:
                // Isolated, in its own words' direction (FSI … PDI), its letters unkerned.
                let chip = lead.map { Text("\($0)\(Text(words))") } ?? Text(words)
                piece = Text("\(Text(verbatim: Bidi.firstStrongIsolate))\(chip.customAttribute(MentionChipAttribute()).leading(to: words))\(Text(verbatim: Bidi.popIsolate))")
            case .chip(let words, let lead) where !words.characters.isEmpty:
                // Its last letter apart, kerned, and marked so: the renderer ends the chip short of that.
                let last = words.characters.index(before: words.endIndex)
                let trail = after[i] ?? reach
                var end = AttributedString(words[last..<words.endIndex])
                end.kern = (end.kern ?? 0) + trail
                let first = Text(AttributedString(words[words.startIndex..<last]))
                let head = lead.map { Text("\($0)\(first)") } ?? first
                piece = Text("\(head.customAttribute(MentionChipAttribute()))\(Text(end).customAttribute(MentionChipAttribute(trail: trail)))").leading(to: words)
            case .chip(let words, _): piece = Text(words)
            case .text(let text): piece = text
            }
            out = Text("\(out)\(piece)")
        }
        return out
    }

    /// Whether any of it needs `MentionChipRenderer`.
    static func hasChips(_ inlines: [MarkdownInline]) -> Bool { inlines.contains(where: marked) }

    /// Whether a chip, or a link with a mark (`LinkMark`), is in it, at any depth.
    private static func marked(_ inline: MarkdownInline) -> Bool {
        switch inline {
        case .link(_, let url): MentionChip.isChip(url) || LinkMark.of(url) != nil
        case .emphasis(let children), .strong(let children), .strike(let children): children.contains(where: marked)
        default: false
        }
    }

    /// Whether a link is in it, at any depth.
    static func linked(_ inline: MarkdownInline) -> Bool {
        switch inline {
        case .link: true
        case .emphasis(let children), .strong(let children), .strike(let children): children.contains(where: linked)
        default: false
        }
    }

    /// Inline runs as one attributed string: links tappable, code monospaced. `style` is the
    /// text style the run is drawn in, so code sits at the size of the words around it.
    /// `isolating`: in a right-to-left paragraph, code is an isolated left-to-right run (LRI … PDI)
    /// and a link a run in its own words' direction (FSI … PDI).
    static func attributed(_ inlines: [MarkdownInline], theme: Theme, style: Font.TextStyle = .body, isolating: Bool = false) -> AttributedString {
        var out = AttributedString()
        for inline in inlines { out += attributed(inline, theme: theme, style: style, isolating: isolating) }
        return out
    }

    static func attributed(_ inline: MarkdownInline, theme: Theme, style: Font.TextStyle = .body, isolating: Bool = false) -> AttributedString {
        switch inline {
        case .text(let s):
            return AttributedString(s.replacingOccurrences(of: "\n", with: " "))
        case .code(let s):
            // ah's mono a point under the text (it runs wider than Rubik), brighter than the
            // prose around it: SF Mono at body size stood a size above the sentence.
            var a = AttributedString(isolating ? Bidi.leftToRightIsolate + s + Bidi.popIsolate : s)
            a.font = .ahMono(style)
            a.foregroundColor = theme.text
            a.backgroundColor = theme.raised
            return a
        case .emphasis(let children):
            var a = attributed(children, theme: theme, style: style, isolating: isolating)
            a.inlinePresentationIntent = .emphasized
            return a
        case .strong(let children):
            var a = attributed(children, theme: theme, style: style, isolating: isolating)
            a.inlinePresentationIntent = .stronglyEmphasized
            return a
        case .strike(let children):
            var a = attributed(children, theme: theme, style: style, isolating: isolating)
            a.strikethroughStyle = .single
            return a
        case .link(let text, let url) where isolating && MentionChip.isChip(url):
            var a = AttributedString(Bidi.firstStrongIsolate)
            a += attributed(.link(text: text, url: url), theme: theme, style: style)
            a += AttributedString(Bidi.popIsolate)
            return a
        case .link(let text, let url):
            var a = attributed(text, theme: theme, style: style, isolating: isolating)
            if let target = URL(string: url) ?? URL(string: url.addingPercentEncoding(withAllowedCharacters: .urlFragmentAllowed) ?? "") {
                a.link = target
                a.foregroundColor = MentionChip.isChip(url) ? Color(uiColor: theme.mention.words) : theme.link
                // An @file or #session chip reads as a chip.
                if MentionChip.isChip(url) { a.backgroundColor = Color(uiColor: theme.mention.fill) }
            }
            return a
        case .image:
            // Drawn under the paragraph by ParagraphView.
            return AttributedString()
        case .lineBreak:
            return AttributedString("\n")
        }
    }
}

/// Where the link leads that a run of a `Text` belongs to.
private struct LinkPlace: TextAttribute { let url: URL }

extension Text {
    /// Marked with where `words`' link leads.
    fileprivate func leading(to words: AttributedString) -> Text {
        words.runs.lazy.compactMap(\.link).first.map { customAttribute(LinkPlace(url: $0)) } ?? self
    }
}

extension EnvironmentValues {
    /// These words stand in a place with a tap of its own (your bubble, whose tap shows the message's menu). It took a
    /// press on a link in them too, and the link opened nothing.
    @Entry var tapTaken = false
}

extension View {
    /// Each link of a `Text` made with `pressed` takes its own press (`tapTaken`).
    @ViewBuilder fileprivate func linkPresses(_ any: Bool) -> some View {
        if any { modifier(LinkPresses()) } else { self }
    }
}

private struct LinkPresses: ViewModifier {
    @Environment(\.openURL) private var openURL

    func body(content: Content) -> some View {
        content.overlayPreferenceValue(Text.LayoutKey.self) { texts in
            GeometryReader { geometry in
                ForEach(Array(places(texts, geometry).enumerated()), id: \.offset) { _, place in
                    Color.clear
                        .frame(width: place.rect.width, height: place.rect.height)
                        .contentShape(Rectangle())
                        .onTapGesture { openURL(place.url) }
                        .position(x: place.rect.midX, y: place.rect.midY)
                }
            }
            // A run's place counts from the left in a right-to-left paragraph too, where `position` counts from the right.
            .environment(\.layoutDirection, .leftToRight)
            // The words' own link is what's read out, and opened from there.
            .accessibilityHidden(true)
        }
    }

    /// Each run of a link, a line of it at a time, and a little around it as its chip has.
    private func places(_ texts: Text.LayoutKey.Value, _ geometry: GeometryProxy) -> [(url: URL, rect: CGRect)] {
        texts.flatMap { text in
            let at = geometry[text.origin]
            return text.layout.flatMap { line in
                line.compactMap { run in
                    run[LinkPlace.self].map { ($0.url, run.typographicBounds.rect.offsetBy(dx: at.x, dy: at.y).insetBy(dx: -3, dy: -4)) }
                }
            }
        }
    }
}

extension View {
    /// A horizontal scroll view's edge fades where there is more to scroll to (as the web's tables
    /// do), so a cut-off column reads as more, not as the end.
    func scrollEdgeFade() -> some View { modifier(ScrollEdgeFade()) }
}

private struct ScrollEdgeFade: ViewModifier {
    @State private var offset: CGFloat = 0
    @State private var overflow: CGFloat = 0
    func body(content: Content) -> some View {
        content
            .onScrollGeometryChange(for: [CGFloat].self) { g in
                [g.contentOffset.x, max(0, g.contentSize.width - g.containerSize.width)]
            } action: { _, v in offset = v[0]; overflow = v[1] }
            .mask {
                HStack(spacing: 0) {
                    LinearGradient(colors: [.clear, .black], startPoint: .leading, endPoint: .trailing)
                        .frame(width: offset > 1 ? 28 : 0)
                    Color.black
                    LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing)
                        .frame(width: overflow - offset > 1 ? 28 : 0)
                }
            }
    }
}

private struct TableBlock: View {
    let header: [[MarkdownInline]]
    let alignments: [MarkdownBlock.Alignment]
    let rows: [[[MarkdownInline]]]
    var points = ProsePoints.none
    var pullCard: (@MainActor (PullRef, UIView, CGRect) -> Void)? = nil
    @Environment(\.theme) private var theme
    @Environment(\.colorScheme) private var scheme
    @Environment(\.selectsAcross) private var selectsAcross
    @Environment(\.proseInk) private var ink
    /// Tells this table's cells from another's, in what a selection copies.
    @State private var key = Int.random(in: 0..<Int.max)
    @State private var width: CGFloat = 0

    /// Pictures keep their columns side by side, a before beside its after.
    private var least: CGFloat {
        guard !rows.contains(where: { $0.contains { $0.contains { $0.picture != nil } } }) else { return 0 }
        let lengths = header.indices.map { c in ([header] + rows).map { $0.indices.contains(c) ? TableFit.length($0[c].map(\.plain).joined()) : 0 } }
        return TableFit.width(columns: lengths, spacing: 14) + 2 * Self.inset
    }

    /// On a Mac it's part of the page, without a ground of its own.
    private static let inset: CGFloat = MacCheck.on ? 0 : 10

    var body: some View {
        FittedTable(columns: header.count, rows: rows.count, least: least, inset: Self.inset) {
            ScrollView(.horizontal) {
                TableLayout(room: width > 0 ? width - 2 * Self.inset : 480, alignments: header.indices.map(alignment)) {
                    ForEach(header.indices, id: \.self) { i in
                        cell(header[i], row: 0, column: i).font(.ah(.callout).weight(.semibold)).layoutValue(key: TableLayout.Cell.self, value: .init(row: 0, column: i))
                    }
                    ForEach(rows.indices, id: \.self) { r in
                        ForEach(rows[r].indices, id: \.self) { i in
                            cell(rows[r][i], row: r + 1, column: i).font(.ah(.callout)).foregroundStyle(ink ?? theme.text2).layoutValue(key: TableLayout.Cell.self, value: .init(row: r + 1, column: i))
                        }
                    }
                    Divider()
                }
                .padding(.vertical, MacCheck.on ? 4 : 10).padding(.horizontal, Self.inset)
            }
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            .scrollEdgeFade()
        } cell: { row, column in
            if let row {
                if rows[row].indices.contains(column) {
                    cell(rows[row][column], row: row + 1, column: column, style: column == 1 ? .footnote : .callout)
                        .font(.ah(column == 1 ? .footnote : .callout))
                        .foregroundStyle(column == 0 ? theme.text : ink ?? theme.text2)
                }
            } else {
                words(header[column], style: .footnote).font(.ah(.footnote)).foregroundStyle(theme.muted)
            }
        } said: { row, column in
            row.map { rows[$0].indices.contains(column) ? rows[$0][column] : [] } .map { $0.map(\.plain).joined() } ?? header[column].map(\.plain).joined()
        }
        .padding(.horizontal, MacCheck.on ? 0 : 2)
        .background(theme.sunken.opacity(MacCheck.on ? 0 : 0.5), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    /// A cell's words: its chips drawn as a paragraph's are, each link led by its mark (`LinkMark`).
    private func words(_ inlines: [MarkdownInline], style: Font.TextStyle = .callout) -> some View {
        let direction = Bidi.direction(inlines)
        let font = AhType.uiFont(style)
        return InlineText.text(inlines, theme: theme.inTable, style: style, direction: direction, points: points, scheme: scheme)
            .chips(InlineText.hasChips(inlines), font: font, colors: theme.inTable.mention, rightToLeft: direction == .rightToLeft)
            .lineSpacing(MentionChip.leading(font))
            .modifier(OpensPullCard(pullCard: points.live && !Markdown.pulls(in: [.paragraph(inlines)]).isEmpty ? pullCard : nil))
    }

    /// A cell's words, and under them its pictures (a table of screenshots, side by side).
    /// Row 0 is the header. Its words are marked for the row's selection (`selectsAcross`).
    @ViewBuilder private func cell(_ inlines: [MarkdownInline], row: Int, column: Int, style: Font.TextStyle = .callout) -> some View {
        let pictures = inlines.compactMap(\.picture)
        if pictures.isEmpty {
            words(inlines, style: style)
                .background { mark(inlines, row: row, column: column) }
        } else {
            VStack(alignment: .leading, spacing: 6) {
                let words = inlines.filter { if case .image = $0 { false } else { true } }
                if words.contains(where: { !$0.plain.trimmingCharacters(in: .whitespaces).isEmpty }) {
                    self.words(words)
                        .background { mark(words, row: row, column: column) }
                }
                ForEach(Array(pictures.enumerated()), id: \.offset) { _, picture in
                    // Two side by side on a phone, as a before and after is read.
                    HostImage(source: picture.src, alt: picture.alt, maxHeight: 300, maxWidth: 170).frame(maxWidth: 170, alignment: .leading)
                }
            }
        }
    }

    @ViewBuilder private func mark(_ inlines: [MarkdownInline], row: Int, column: Int) -> some View {
        if selectsAcross { CellMark(text: inlines.map(\.plain).joined(), table: key, row: row, column: column) }
    }

    private func alignment(_ i: Int) -> HorizontalAlignment {
        switch alignments.indices.contains(i) ? alignments[i] : nil {
        case .center: return .center
        case .trailing: return .trailing
        case .leading: return .leading
        // Not said by whoever wrote it: numbers line up on the right, as in a widget's table.
        default: return TableFit.isNumbers(rows.map { $0.indices.contains(i) ? $0[i].map(\.plain).joined() : "" }) ? .trailing : .leading
        }
    }
}

/// A pull request's name pressed in a table opens its card, as one in a sentence does (`SelectableProse`): beside the
/// cell's words, since a `Text` doesn't say where in them its link is.
private struct OpensPullCard: ViewModifier {
    let pullCard: (@MainActor (PullRef, UIView, CGRect) -> Void)?
    @Environment(\.openURL) private var openURL
    @State private var place = Place()

    final class Place { weak var view: UIView? }

    func body(content: Content) -> some View {
        if let pullCard {
            content
                .background { Spot(place: place) }
                .environment(\.openURL, OpenURLAction { url in
                    if let pull = PullLinks.target(fromLink: url.absoluteString)?.pull, let view = place.view {
                        pullCard(pull, view, view.bounds)
                    } else {
                        openURL(url)
                    }
                    return .handled
                })
        } else {
            content
        }
    }

    private struct Spot: UIViewRepresentable {
        let place: Place

        func makeUIView(context: Context) -> UIView {
            let view = UIView()
            view.isUserInteractionEnabled = false
            view.isAccessibilityElement = false
            place.view = view
            return view
        }

        func updateUIView(_ view: UIView, context: Context) { place.view = view }
    }
}

/// A code block: scrolls sideways rather than wrapping, selectable, one-tap copy, and in a
/// live session's messages, Run in Terminal.
struct CodeBlockView: View {
    let code: String
    var language: String?
    var tone: Tone = .plain
    /// What Run types when the block shows more than the command: a tool's, under its `$ `.
    var command: String?
    /// The way its lines read: code, a command and a tool's output left to right; a fence of
    /// words in Hebrew or Arabic from the right (`Bidi.codeDirection`). Its buttons stay put.
    var direction: TextDirection = .leftToRight
    /// What an answer approves: its lines wrap, and what's past the first eight is behind Show all
    /// (`WholeText`), so none of it is out of sight without a word. It has no box: its card draws a
    /// band under it, from edge to edge (`decisionGround`), and its words start where the card's do.
    var whole = false
    @Environment(\.theme) private var theme
    @Environment(\.snippetRun) private var snippetRun
    @Environment(\.selectsAcross) private var selectsAcross
    @State private var copied = Copied()

    enum Tone { case plain, command, error }

    /// What Run in Terminal would type: a shell's code, not Swift or JSON, and never an error.
    private var runs: String? {
        guard snippetRun != nil, tone != .error else { return nil }
        if let command { return command }
        return ShellRun.runs(language: language) ? code : nil
    }

    var body: some View {
        // The buttons sit beside the first line rather than on a row of their own, so a
        // one-line command is evenly padded, not a blank strip over it. A language names
        // the block above the code.
        VStack(alignment: .leading, spacing: 2) {
            if let language, !language.isEmpty {
                Text(language).font(.ahMono(.caption2)).foregroundStyle(theme.faint)
                    .padding(.horizontal, 12)
                    .padding(.top, 8)
            }
            HStack(alignment: .top, spacing: 0) {
                if whole {
                    WholeText(text: code) { codeText }
                        .padding(.trailing, 4)
                        .padding(.vertical, 11)
                        // Another request starts folded.
                        .id(code)
                } else {
                    ScrollView(.horizontal, showsIndicators: false) {
                        codeText
                            .padding(.leading, 12)
                            .padding(.trailing, 4)
                            .padding(.vertical, 11)
                    }
                    .environment(\.layoutDirection, LayoutDirection(direction))
                }
                if let runs, let snippetRun {
                    Button {
                        Haptics.tap()
                        snippetRun.run(runs)
                    } label: {
                        glyph("terminal", tint: theme.muted)
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel("Send to terminal")
                    .accessibilityHint("Runs in this session’s attached shell in \(snippetRun.place)")
                    .modifier(SnippetTypeMenu(snippet: runs, run: snippetRun))
                }
                Button {
                    UIPasteboard.general.string = code
                    copied.say()
                    Haptics.tap()
                } label: {
                    glyph(copied.isShown ? "checkmark" : "doc.on.doc", tint: copied.isShown ? theme.done : theme.muted)
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(copied.isShown ? "Copied" : "Copy code")
                // Its mark ends where the words do; its reach goes on into the card's own room.
                .padding(.trailing, whole ? -12 : 0)
            }
        }
        .modifier(CodeGround(banded: whole))
        // Code is laid out left to right wherever it is (a Hebrew list's item, a quote).
        .environment(\.layoutDirection, .leftToRight)
    }

    /// The code: selectable by itself, or marked for the row's selection (`selectsAcross`), which
    /// runs on into the words around it.
    @ViewBuilder private var codeText: some View {
        let text = Text(code)
            .font(theme.mono)
            .foregroundStyle(tone == .error ? theme.danger : theme.text)
        if selectsAcross {
            text.background { CodeMark(code: code, language: language, font: theme.uiMono) }
        } else {
            text.textSelection(.enabled)
        }
    }

    private func glyph(_ name: String, tint: Color) -> some View {
        Image(systemName: name)
            .font(.ah(.footnote).weight(.medium))
            .contentTransition(.symbolEffect(.replace))
            .foregroundStyle(tint)
            // Grows with the glyph: at the largest text sizes a fixed 40 points let it spill
            // over the code beside it.
            .padding(.horizontal, 8)
            .frame(minWidth: 40, minHeight: 40)
            .contentShape(Rectangle())
    }
}

/// Under a block of code: a box of its own, or its request's card's band.
private struct CodeGround: ViewModifier {
    let banded: Bool
    @Environment(\.theme) private var theme

    func body(content: Content) -> some View {
        if banded {
            content.requestBand()
        } else {
            content.background(theme.sunken, in: RoundedRectangle(cornerRadius: Corner.code, style: .continuous))
        }
    }
}

/// Text that is all in sight, wrapped, up to eight lines. Longer, it fades out at the foot over a
/// button that shows the rest. Which of the two is settled as it's laid out: a card that grew once
/// it had been measured would move the answers under a finger.
struct WholeText<Words: View>: View {
    static var lines: Int { 8 }

    let text: String
    @ViewBuilder let words: Words
    @Environment(\.theme) private var theme
    @State private var open = false

    var body: some View {
        if open {
            VStack(alignment: .leading, spacing: 0) {
                all
                button("Show less")
            }
        } else {
            UpToHeight {
                ViewThatFits(in: .vertical) {
                    all
                    VStack(alignment: .leading, spacing: 0) {
                        eightLines
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .overlay(alignment: .topLeading) { all }
                            .clipped()
                            .mask { fade }
                        button(count > Self.lines ? "Show all \(count) lines" : "Show all")
                    }
                }
                eightLines
            }
        }
    }

    private var count: Int { text.components(separatedBy: "\n").count }

    private var all: some View {
        words.fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
    }

    /// As tall as eight lines of it are, at any text size.
    private var eightLines: some View {
        Text(Array(repeating: "M", count: Self.lines).joined(separator: "\n")).font(theme.mono).fixedSize(horizontal: false, vertical: true)
            .hidden()
            .accessibilityHidden(true)
    }

    /// The last two lines go out.
    private var fade: some View {
        LinearGradient(stops: [.init(color: .black, location: 0), .init(color: .black, location: 0.75), .init(color: .clear, location: 1)], startPoint: .top, endPoint: .bottom)
    }

    private func button(_ title: String) -> some View {
        Button {
            Haptics.tap()
            open.toggle()
        } label: {
            Text(title).font(.ah(.callout).weight(.semibold)).foregroundStyle(theme.text)
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, minHeight: MacCheck.on ? 28 : 44, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// Offers its first view the height of its second, which isn't drawn.
private struct UpToHeight: Layout {
    private func offer(_ width: CGFloat?, _ subviews: Subviews) -> ProposedViewSize {
        let limit = subviews[1].sizeThatFits(ProposedViewSize(width: width, height: nil)).height
        return ProposedViewSize(width: width, height: limit)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        subviews[0].sizeThatFits(offer(proposal.width, subviews))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let offered = offer(bounds.width, subviews)
        subviews[0].place(at: bounds.origin, proposal: offered)
        subviews[1].place(at: bounds.origin, proposal: offered)
    }
}

/// Held, a snippet's terminal button runs it or only types it there, to look at or change
/// before Return. Only where the host can type without running.
private struct SnippetTypeMenu: ViewModifier {
    let snippet: String
    let run: SnippetRun

    func body(content: Content) -> some View {
        if let type = run.type {
            content
                .contextMenu {
                    Button("Run in Terminal", systemImage: "play") {
                        Haptics.tap()
                        run.run(snippet)
                    }
                    Button("Type in Terminal Without Running", systemImage: "keyboard") {
                        Haptics.tap()
                        type(snippet)
                    }
                }
                .accessibilityAction(named: "Type in Terminal Without Running") { type(snippet) }
        } else {
            content
        }
    }
}

/// Where each line of a diff begins in it, as it was last laid out. Written by the layout, on whatever thread that is.
final class LineTops: Sendable {
    private let kept = OSAllocatedUnfairLock(initialState: [CGFloat]())
    var all: [CGFloat] {
        get { kept.withLock { $0 } }
        set { kept.withLock { $0 = newValue } }
    }
}

/// The lines one under another, noting where each begins. Asked of the lines themselves, every one would answer again
/// at each step of a scroll; the layout knows, and is only asked when they move in it.
private struct LineStack: Layout {
    let tops: LineTops

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let sizes = subviews.map { $0.sizeThatFits(.init(width: proposal.width, height: nil)) }
        return CGSize(width: proposal.width ?? sizes.map(\.width).max() ?? 0, height: sizes.reduce(0) { $0 + $1.height })
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y: CGFloat = 0
        var tops: [CGFloat] = []
        for view in subviews {
            let size = view.sizeThatFits(.init(width: bounds.width, height: nil))
            view.place(at: CGPoint(x: bounds.minX, y: bounds.minY + y), anchor: .topLeading, proposal: .init(width: bounds.width, height: size.height))
            if view[IsLine.self] { tops.append(y) }
            y += size.height
        }
        self.tops.all = tops
    }

    struct IsLine: LayoutValueKey { static let defaultValue = false }
}

/// Numbered diff lines: additions and removals tinted, long lines scroll sideways together.
struct DiffLinesView: View {
    let lines: [DiffLine]
    var maxLines: Int? = nil
    /// Tap a line to act on it (comment, attach to the reviewer).
    var onLine: ((DiffLine) -> Void)? = nil
    /// The same, with the line's place among `lines` (what `selected` counts in).
    var onLineAt: ((Int, DiffLine) -> Void)? = nil
    var selected: Set<Int> = []
    /// The selected line is kept in sight: scrolled there each time this changes (the place of what lies over
    /// the list: a box, on the keyboard).
    var inSightOver: CGRect? = nil
    /// The keyboard cursor's line, outlined.
    var cursor: Int? = nil
    /// Gives each line a scroll id "<prefix>:<index>" so the cursor can be kept in view.
    var idPrefix: String? = nil
    /// Lines something is said about (a review's findings), marked at their edge in its color.
    var marks: [Int: Color] = [:]
    /// What's said about a line, drawn right under it.
    var below: [Int: AnyView] = [:]
    /// Where the lines' tops are noted, for a page that goes back to one.
    var tops: LineTops? = nil
    /// Shows them all, where the page remembers it; else this view does, as long as it's there.
    var all: (() -> Void)? = nil
    @Environment(\.theme) private var theme
    @State private var showAll = false

    var body: some View {
        let shown = (showAll || maxLines == nil) ? lines : Array(lines.prefix(maxLines!))
        VStack(alignment: .leading, spacing: 0) {
            // Long lines wrap under their own text (numbers and signs stay put): a side panel
            // or a phone is narrow, and sideways scrolling hides half of every change.
            let stack = tops.map { AnyLayout(LineStack(tops: $0)) } ?? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
            stack {
                ForEach(Array(shown.enumerated()), id: \.offset) { index, line in
                    DiffLineRow(line: line, selected: selected.contains(index))
                        .background { if let inSightOver, selected.contains(index) { KeptInSight(from: inSightOver) } }
                        .overlay { if cursor == index { Rectangle().strokeBorder(theme.accentStrong, lineWidth: 1.5) } }
                        .overlay(alignment: .leading) { if let mark = marks[index] { Rectangle().fill(mark).frame(width: 3) } }
                        .contentShape(Rectangle())
                        .onTapGesture {
                            onLine?(line)
                            onLineAt?(index, line)
                        }
                        .id(idPrefix.map { "\($0):\(index)" } ?? "\(index)")
                        .layoutValue(key: LineStack.IsLine.self, value: true)
                    if let note = below[index] { note }
                }
            }
            if let maxLines, lines.count > maxLines, !showAll {
                Button("Show all \(lines.count) lines") { if let all { all() } else { showAll = true } }
                    .font(.ah(.caption))
                    .padding(8)
            }
        }
        // On a Mac it's on the page's own ground: a change is a band across it.
        #if !targetEnvironment(macCatalyst)
        .background(theme.sunken, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        #endif
    }
}

/// Behind a part of a list's row: scrolls it above what lies over the list. A list scrolls to its rows only,
/// and a file's lines are one row; told a point of it, it left a line near the file's end behind the box.
private struct KeptInSight: UIViewRepresentable {
    /// Looked at again whenever this changes.
    let from: CGRect

    func makeUIView(context: Context) -> SightView { SightView() }
    func updateUIView(_ view: SightView, context: Context) { view.keep(from) }
}

private final class SightView: UIView {
    private var from: CGRect?
    private var looking: Task<Void, Never>?

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    func keep(_ from: CGRect) {
        guard from != self.from else { return }
        self.from = from
        looking?.cancel()
        // The box, the keyboard and a phone's sheet each take their room in their own time, and the list's
        // new insets end a scroll that's under way: looked at until they rest.
        looking = Task { [weak self] in
            for wait in [0, 350, 350, 350] {
                try? await Task.sleep(for: .milliseconds(wait))
                guard !Task.isCancelled, let self, self.scroll() else { return }
            }
        }
    }

    override func willMove(toWindow window: UIWindow?) {
        super.willMove(toWindow: window)
        if window == nil { looking?.cancel() }
    }

    /// Whether to look again: not once a finger moves the list.
    private func scroll() -> Bool {
        var above = superview
        while let parent = above, !(parent is UIScrollView) { above = parent.superview }
        guard let list = above as? UIScrollView, window != nil, !list.isTracking, !list.isDecelerating else { return false }
        // In the list's own measure: where the window has it is a moment old while its sheet moves.
        let line = convert(bounds, to: list), air = min(line.height, 24)
        let top = list.contentOffset.y + list.adjustedContentInset.top
        let bottom = list.contentOffset.y + list.bounds.height - list.adjustedContentInset.bottom
        var by: CGFloat = 0
        if line.maxY + air > bottom { by = line.maxY + air - bottom }
        // Never its start out of sight for its end.
        if line.minY - air < top + by { by = line.minY - air - top }
        guard abs(by) > 0.5 else { return true }
        let y = max(-list.adjustedContentInset.top, list.contentOffset.y + by)
        list.setContentOffset(CGPoint(x: list.contentOffset.x, y: y), animated: !UIAccessibility.isReduceMotionEnabled)
        return true
    }
}

struct DiffLineRow: View {
    let line: DiffLine
    var selected = false
    @Environment(\.theme) private var theme
    /// Room for a four-digit line number at any text size.
    @ScaledMetric(relativeTo: .footnote) private var numberWidth: CGFloat = 38

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 0) {
            Text(line.number.map(String.init) ?? "")
                .frame(width: numberWidth, alignment: .trailing)
                .foregroundStyle(theme.faint)
                .padding(.trailing, 6)
            Text(sign)
                .frame(width: 14)
                .foregroundStyle(signColor)
            Text(line.text.isEmpty ? " " : line.text)
                .foregroundStyle(line.kind == .hunk || line.kind == .file ? theme.muted : theme.text)
                .fontWeight(line.kind == .file ? .semibold : .regular)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.trailing, 10)
        }
        .font(.ahMono(.footnote))
        .padding(.vertical, MacCheck.on ? 1.5 : 1)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(background, in: Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibility)
    }

    private var sign: String {
        switch line.kind {
        case .add: return "+"
        case .del: return "−"
        default: return ""
        }
    }

    private var signColor: Color { line.kind == .add ? theme.done : theme.danger }

    private var background: Color {
        if selected { return theme.accent.opacity(0.22) }
        switch line.kind {
        case .add: return theme.done.opacity(0.12)
        case .del: return theme.danger.opacity(0.12)
        case .hunk, .file: return MacCheck.on ? .clear : theme.raised.opacity(0.6)
        case .ctx: return .clear
        }
    }

    private var accessibility: String {
        let kind = line.kind == .add ? "Added" : line.kind == .del ? "Removed" : line.kind == .file ? "File" : ""
        let number = line.number.map { "line \($0), " } ?? ""
        return "\(kind) \(number)\(line.text)"
    }
}

/// An image from the host (authenticated) or inline data at once; one from the web (https)
/// only once it's tapped, since an agent's URL can carry what it read to whoever serves it.
struct HostImage: View {
    let source: String
    var alt = ""
    var maxHeight: CGFloat = 360
    /// Given, the picture is drawn at its own shape within this width and `maxHeight`, no
    /// taller (a table's cell, whose row took the whole of `maxHeight` around a wide picture).
    var maxWidth: CGFloat?
    @Environment(\.hostFiles) private var hostFiles

    var body: some View {
        if hostFiles?.away == true, case .hostFile = WidgetModel.imageSource(source) {
            if !alt.isEmpty { Text(alt).font(.ah(.caption)).foregroundStyle(.secondary) }
        } else {
            let key = PictureKey.of(source, in: hostFiles?.place ?? "")
            PlacedImage(source: source, key: key, alt: alt, maxHeight: maxHeight, maxWidth: maxWidth).id(key)
        }
    }
}

private struct PlacedImage: View {
    let source: String
    /// What it's kept under (`PictureKey`).
    let key: String
    let alt: String
    let maxHeight: CGFloat
    let maxWidth: CGFloat?
    @Environment(\.hostFiles) private var hostFiles
    @Environment(\.theme) private var theme
    @Environment(\.openURL) private var openURL
    @State private var image: UIImage?
    /// Why it isn't here; nil while it's on its way.
    @State private var fault: PictureFault?
    /// Between two askings, by itself.
    @State private var pausing = false
    /// Goes up to ask anew: a tap, the host back, the app in front again.
    @State private var round = 0
    /// A remote picture the person asked for: fetched, and kept asked while the app runs.
    @State private var asked = false

    /// Drawn again (a row laid out anew), it starts as it last ended: the picture, or the box
    /// saying it isn't there.
    init(source: String, key: String, alt: String, maxHeight: CGFloat, maxWidth: CGFloat?) {
        self.source = source
        self.key = key
        self.alt = alt
        self.maxHeight = maxHeight
        self.maxWidth = maxWidth
        _image = State(initialValue: Self.shown.object(forKey: key as NSString))
        _fault = State(initialValue: PictureMisses.shared.recent(key))
        _asked = State(initialValue: Self.askedFor.contains(key))
    }

    /// The web address of a remote picture (read without decoding an inline one's data).
    private var remote: URL? {
        guard source.prefix(8).lowercased() == "https://", case .remote(let url) = WidgetModel.imageSource(source) else { return nil }
        return url
    }

    var body: some View {
        Group {
            if let image {
                // Tapped, in full (Quick Look: zoom, share, save); one from the web in the browser.
                Button {
                    Haptics.tap()
                    if let remote { openURL(remote); return }
                    guard let open = hostFiles?.open else { return }
                    Task { await open(source) }
                } label: {
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFit()
                        .frame(width: fitted(image)?.width, height: fitted(image)?.height)
                        .frame(maxHeight: maxHeight)
                        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .ahHover(RoundedRectangle(cornerRadius: 10, style: .continuous), lift: true)
                }
                .buttonStyle(TilePress())
                .disabled(remote == nil && hostFiles?.open == nil)
                .accessibilityLabel(alt.isEmpty ? "Image" : alt)
                .accessibilityHint(remote == nil && hostFiles?.open == nil ? "" : "Opens it")
            } else if let remote, !asked {
                // Named, not fetched: a tap asks for it.
                Button {
                    Haptics.tap()
                    Self.askedFor.insert(key)
                    asked = true
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: "photo").font(.ah(.title3)).foregroundStyle(theme.accent)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(alt.isEmpty ? "Load Image" : alt).font(.ah(.subheadline).weight(.semibold)).foregroundStyle(theme.text).lineLimit(2)
                            Text(remote.host() ?? remote.absoluteString).font(.ah(.caption)).foregroundStyle(theme.muted).lineLimit(1)
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(12)
                    .frame(maxWidth: 360, alignment: .leading)
                    .background(theme.sunken, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
                .buttonStyle(TilePress())
                .ahHover(mac: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .accessibilityLabel("\(alt.isEmpty ? "Image" : alt), from \(remote.host() ?? "the web")")
                .accessibilityHint("Loads it")
                .accessibilityIdentifier("remote-image")
            } else {
                PictureNotice(state: notice, name: name) { again() }
                    .frame(maxWidth: maxWidth ?? 360, alignment: .leading)
            }
        }
        .task(id: Ask(source: source, asked: asked, round: round)) { await load() }
        .onChange(of: hostFiles?.returns?() ?? 0) { retryUnreached() }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in retryUnreached() }
    }

    private struct Ask: Equatable {
        let source: String
        let asked: Bool
        let round: Int
    }

    private var notice: PictureNotice.State {
        switch fault {
        case nil: pausing ? .pausing : .loading
        case .unreached: .unreached
        case .absent(let words): .absent(words)
        case .refused: .refused
        }
    }

    private var name: String {
        if !alt.isEmpty { return alt }
        if source.hasPrefix("data:") { return "Picture" }
        return Uploads.stripTimestamp((source as NSString).lastPathComponent)
    }

    private func again() {
        fault = nil
        round += 1
    }

    /// One on its way is left to come (a slow transfer isn't started over).
    private func retryUnreached() {
        guard image == nil, fault == .unreached || pausing else { return }
        again()
    }

    /// The picture's size within `maxWidth` and `maxHeight`, when there's a width to keep to.
    private func fitted(_ image: UIImage) -> CGSize? {
        guard let maxWidth, image.size.width > 0, image.size.height > 0 else { return nil }
        let scale = min(maxWidth / image.size.width, maxHeight / image.size.height)
        return CGSize(width: (image.size.width * scale).rounded(), height: (image.size.height * scale).rounded())
    }

    /// Remote pictures asked for while the app runs: scrolled back to, they load again unasked.
    @MainActor private static var askedFor: Set<String> = []

    /// Pictures already shown: a row scrolled back into view had fetched and decoded its
    /// picture again each time. Held to a size, not only a count: a session of screenshots
    /// held sixty of up to 20 MB each.
    private static let shown: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.countLimit = 60
        cache.totalCostLimit = 120 << 20
        return cache
    }()

    private func load() async {
        if let seen = Self.shown.object(forKey: key as NSString) {
            image = seen
            return
        }
        // Never a broken connection's: one of those is asked for whenever there's reason to.
        if let miss = PictureMisses.shared.recent(key) {
            fault = miss
            return
        }
        guard remote == nil || asked else { return }
        fault = nil
        // A picture the agent drew comes inline, megabytes of base64: read off the main thread.
        let found = await Task.detached(priority: .userInitiated) { [source] in WidgetModel.imageSource(source) }.value
        let answer = await PictureAsk.run(asking: { pausing = false }, pausing: { pausing = true }) {
            let data: Data? = switch found {
            case .inline(let data): data
            case .hostFile(let path): try await hostFiles?.load(path)
            case .remote(let url): try await Self.fetch(url)
            case .unavailable: nil
            }
            guard let data, let decoded = await Self.decode(data) else { throw PictureFault.refused }
            return decoded
        }
        switch answer {
        case .success(let decoded):
            let bytes = decoded.cgImage.map { $0.bytesPerRow * $0.height } ?? 0
            Self.shown.setObject(decoded, forKey: key as NSString, cost: bytes)
            image = decoded
        case .failure(let why):
            PictureMisses.shared.note(why, for: key)
            fault = why
        case nil:
            break
        }
    }

    /// A remote picture, asked for: no cookies, cache or credentials go with it, and no more
    /// than 20 MB comes back.
    private nonisolated static func fetch(_ url: URL) async throws -> Data {
        let session = URLSession(configuration: .ephemeral)
        defer { session.finishTasksAndInvalidate() }
        var request = URLRequest(url: url, timeoutInterval: 30)
        request.httpShouldHandleCookies = false
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw PictureFault.refused }
        if http.statusCode == 404 { throw PictureFault.absent(nil) }
        if http.statusCode >= 500 { throw PictureFault.unreached }
        guard (200..<300).contains(http.statusCode), data.count <= 20 << 20 else { throw PictureFault.refused }
        return data
    }

    /// Decoded off the main thread, at no more pixels than it's ever drawn at (a screenshot
    /// came in at full size, to be shown 360 points tall: a little over 1,000 pixels on a
    /// phone, and a reading column's width on an iPad).
    private nonisolated static func decode(_ data: Data) async -> UIImage? {
        await Task.detached(priority: .userInitiated) {
            let options = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: 1440] as CFDictionary
            guard let source = CGImageSourceCreateWithData(data as CFData, nil),
                  let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options) else { return UIImage(data: data) }
            return UIImage(cgImage: image)
        }.value
    }
}

/// Where a picture will be, and why it isn't yet: one box for every state, so the row keeps
/// its height between them.
private struct PictureNotice: View {
    enum State: Equatable {
        case loading, pausing, unreached, refused
        case absent(String?)
    }

    let state: State
    let name: String
    let retry: () -> Void
    @Environment(\.theme) private var theme

    var body: some View {
        if state == .unreached {
            Button {
                Haptics.tap()
                retry()
            } label: {
                box
            }
            .buttonStyle(TilePress())
            .ahHover(mac: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .accessibilityLabel("Couldn’t load \(name)")
            .accessibilityHint("Tries again")
            .accessibilityIdentifier("picture-retry")
        } else {
            box.accessibilityElement(children: .combine)
        }
    }

    private var box: some View {
        HStack(spacing: 10) {
            Group {
                switch state {
                case .loading, .pausing: ProgressView()
                case .unreached: Image(systemName: "arrow.clockwise").foregroundStyle(theme.accent)
                case .absent, .refused: Image(systemName: "photo.badge.exclamationmark").foregroundStyle(theme.muted)
                }
            }
            .font(.ah(.title3))
            .frame(width: 28)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.ah(.subheadline).weight(.semibold)).foregroundStyle(theme.text).lineLimit(2)
                Text(detail).font(.ah(.caption)).foregroundStyle(theme.muted).lineLimit(3)
            }
            Spacer(minLength: 0)
        }
        .padding(12)
        .frame(minHeight: 60)
        .background(theme.sunken, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    private var title: String {
        switch state {
        case .loading: "Loading picture…"
        case .pausing: "Trying again…"
        case .unreached: "Couldn’t load the picture"
        case .absent: "Picture not found"
        case .refused: "Can’t show this picture"
        }
    }

    private var detail: String {
        switch state {
        case .unreached: "Tap to try again"
        case .absent(let words): words ?? "\(name) isn’t on your host"
        case .loading, .pausing, .refused: name
        }
    }
}

/// A list's empty state: what's missing and what to do.
struct EmptyState: View {
    let symbol: String
    let title: String
    let message: String
    var action: (title: String, run: () -> Void)? = nil
    @Environment(\.theme) private var theme

    var body: some View {
        ContentUnavailableView {
            Label(title, systemImage: symbol)
        } description: {
            if !message.isEmpty { Text(message) }
        } actions: {
            if let action {
                #if targetEnvironment(macCatalyst)
                // The system's came out 16 pt high here, and grey.
                Button(action.title, action: action.run).buttonStyle(MacRaisedStyle())
                #else
                Button(action.title, action: action.run).ahFilled()
                #endif
            }
        }
        #if targetEnvironment(macCatalyst)
        // In a list's row the Mac leaves it as wide as its words, at the row's start.
        .frame(maxWidth: .infinity)
        #endif
    }
}

/// Where sessions would be, with nothing read yet and no host to ask (`HubStore.unreached`). Retry
/// stands in the banner over it.
struct NotConnected: View {
    let scene: SceneModel

    var body: some View {
        // Its sessions' boxes can't be opened: what was written for them can be read all the same.
        let unsent = scene.hub.map { scene.app.outbox.unsent.count(origin: $0.api.origin.absoluteString) } ?? 0
        EmptyState(symbol: "wifi.slash", title: "Not Connected", message: "Your sessions show here once your host answers.",
                   action: unsent == 0 ? nil : ("Show Unsent Messages", { scene.sheet = .unsent }))
    }
}

/// A search snippet with its matched words picked out (the host marks them \u{1}…\u{2}).
struct HighlightedSnippet: View {
    let snippet: String
    var lines = 2
    @Environment(\.theme) private var theme

    var body: some View {
        SwitcherSearch.highlights(snippet).reduce(Text("")) { text, run in
            text + (run.marked ? Text(run.text).bold().foregroundColor(theme.accent) : Text(run.text))
        }
        .font(.ah(.caption))
        .foregroundStyle(theme.text2)
        .lineLimit(lines)
    }
}

