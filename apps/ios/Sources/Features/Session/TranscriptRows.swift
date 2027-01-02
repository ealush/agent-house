import SwiftUI
import UIKit

// The transcript's rows: what `TranscriptController` (TranscriptCollection.swift) lays out, one
// cell each, and the pieces around them (the rail, the catching-up pill, the empty states).

/// A glass pill at the top of the transcript while the host's copy is on its way, there once
/// the wait is long enough to notice (a quick link never shows it).
struct CatchingUp: View {
    let scene: SceneModel
    let key: String
    @Environment(\.theme) private var theme

    var body: some View {
        // Not while the host isn't answering: the bar says Offline, and a spinner here said it
        // was on its way. Asked here, not in the transcript's body, so the host's state ticking
        // draws this pill again and not the whole transcript.
        if scene.connectionNote(key) == nil {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text("Catching up").font(.ah(.footnote)).foregroundStyle(theme.text2)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .ahGlass(in: Capsule())
            .accessibilityElement(children: .combine)
            .afterABeat()
        }
    }
}

/// The conversation's outline (`web/gui/MessageRail.tsx`): one tick per message you sent on
/// the transcript's leading edge; the bright one is the turn in view. Tap a tick, or press
/// and slide like an iPhone's section index, to go there. Past fifteen it's a window that
/// follows the reading, faded where more lie beyond.
struct MessageRail: View {
    let items: [RailItem]
    let active: Int
    let jump: (RailItem) -> Void
    @State private var hover: Int?
    @State private var scrub: Int?
    /// The pointer is on the edge it stands at: only then does a Mac draw it.
    @State private var near = false
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private let pitch: CGFloat = 12

    var body: some View {
        let range = FeedProjection.railRange(count: items.count, lead: scrub ?? active)
        let tip = scrub ?? hover
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(range), id: \.self) { i in
                let isScrubbed = i == scrub
                Capsule()
                    .fill(i == active || isScrubbed ? theme.mark : theme.faint.opacity(i == tip ? 0.95 : 0.55))
                    .frame(width: isScrubbed ? 18 : (i == active || i == tip ? 14 : 8), height: isScrubbed ? 3.5 : 2.5)
                    .opacity(!MacCheck.on || near || scrub != nil ? 1 : 0)
                    .frame(width: 26, height: pitch, alignment: .leading)
                    .contentShape(Rectangle())
                    .onHover { inside in
                        if inside { hover = i } else if hover == i { hover = nil }
                    }
                    .accessibilityElement()
                    // Its attachments as the bubble says them ("1 image · …"), not their paths.
                    .accessibilityLabel("Message \(i + 1) of \(items.count): \(FeedProjection.railPreview(items[i].text).prefix(120))")
                    .accessibilityAddTraits(i == active ? [.isButton, .isSelected] : .isButton)
                    .accessibilityAction { jump(items[i]) }
            }
        }
        .padding(.vertical, 4)
        .onHover { near = $0 }
        .mask {
            LinearGradient(stops: [
                .init(color: range.lowerBound > 0 ? .clear : .black, location: 0),
                .init(color: .black, location: 0.12),
                .init(color: .black, location: 0.88),
                .init(color: range.upperBound < items.count ? .clear : .black, location: 1),
            ], startPoint: .top, endPoint: .bottom)
        }
        // A finger covers what's beside it, so a press shows the bubble above it (its bottom
        // edge on the rail's, moved up); a pointer's hover, beside the tick (centre on centre).
        .overlay(alignment: scrub != nil ? .bottomLeading : .leading) {
            if let tip, range.contains(tip) {
                let height = 8 + CGFloat(range.count) * pitch
                let tick = 4 + (CGFloat(tip - range.lowerBound) + 0.5) * pitch
                RailBubble(text: FeedProjection.railPreview(items[tip].text))
                    // Its own width: an overlay is offered the rail's 28 points, and the words
                    // wrapped there a letter to a line.
                    .frame(width: 280, alignment: .leading)
                    .offset(x: scrub != nil ? 12 : 30, y: scrub != nil ? tick - height - 28 : tick - height / 2)
                    .animation(reduceMotion ? nil : .interactiveSpring(response: 0.22, dampingFraction: 0.85), value: tip)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
        }
        .gesture(DragGesture(minimumDistance: 0).onChanged { value in
            if scrub == nil { Haptics.prepare(.light) }
            let i = range.lowerBound + Int((value.location.y - 4) / pitch)
            let clamped = min(items.count - 1, max(0, i))
            if scrub != clamped {
                scrub = clamped
                Haptics.tick()
            }
        }.onEnded { _ in
            if let scrub {
                Haptics.tap()
                jump(items[scrub])
            }
            scrub = nil
        })
        .animation(reduceMotion ? nil : .spring(duration: 0.2, bounce: 0.3), value: scrub)
        .animation(reduceMotion ? nil : .snappy(duration: 0.15), value: active)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.15), value: near)
        .padding(.leading, 2)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Your messages")
    }
}

/// A tick's message as a small copy of its bubble in the conversation: your words on ah's
/// raised card with a hairline, two lines at most, then an ellipsis.
private struct RailBubble: View {
    let text: String
    @Environment(\.theme) private var theme

    var body: some View {
        Text(text)
            .font(.ah(.subheadline))
            .foregroundStyle(theme.text)
            .lineLimit(2)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(theme.raised, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(theme.line, lineWidth: 1))
            .shadow(color: .black.opacity(0.18), radius: 10, y: 4)
            // Both its lines, however short the rail it hangs from.
            .fixedSize(horizontal: false, vertical: true)
    }
}

struct BlockRow: View {
    let block: FeedBlock
    let session: SessionModel
    let scene: SceneModel
    let stepsHidden: Bool
    let isLast: Bool
    /// What you said next, which may be the answer to a choice in it.
    var answer: String? = nil
    @Environment(\.theme) private var theme
    @Environment(\.messageTapped) private var messageTapped

    var body: some View {
        switch block {
        case .user(_, _, let at, let parts):
            let text = parts.compactMap { if case .text(let t) = $0 { return t } else { return nil } }.joined(separator: "\n")
            UserBubble(text: text, at: at, media: parts)
                // A brief tap: the message's actions where the finger was (`MessageActions`).
                .onTapGesture { messageTapped?() }
                .macHoverActions(alignment: .topLeading) { copyAction(text) }
                .contextMenu {
                    Button("Copy", systemImage: "doc.on.doc") { scene.copy(text, say: "the message") }
                    LinkButtons(place: messagePlace, scene: scene)
                    if session.isLive {
                        Button("Edit & Send Again", systemImage: "pencil") {
                            session.composer.compose(text)
                            Haptics.tap()
                        }
                        Button("Quote in Composer", systemImage: "text.quote") {
                            session.composer.quoteOwn(text)
                            scene.requestFocus(.composer(session.key))
                            Haptics.tap()
                        }
                        Button("Send Again", systemImage: "arrow.clockwise") {
                            session.composer.compose(text)
                            session.composer.submit(working: session.working)
                            Haptics.tap()
                        }
                        if !session.isShell, session.reach.actions {
                            Divider()
                            Button("Restore Files from Before This…", systemImage: "clock.arrow.circlepath") {
                                session.restoreRequest = text
                                session.panel = .snapshots
                            }
                        }
                    }
                }
        case .from(_, _, let at, let parts, let from):
            let text = parts.compactMap { if case .text(let t) = $0 { return t } else { return nil } }.joined(separator: "\n")
            Group {
                if from.isAh { AhSays(from: from, text: text) } else { FromCard(from: from, text: text, at: at, session: session, scene: scene) }
            }
            .contextMenu {
                Button("Copy", systemImage: "doc.on.doc") { scene.copy(text, say: "the message") }
                if !from.isAh, !from.isUnknown {
                    Button("Open \(from.title ?? "Session")", systemImage: "arrow.up.right.square") {
                        scene.open(session.sessionKey(for: from.session))
                    }
                }
                LinkButtons(place: messagePlace, scene: scene)
            }
        case .agent(_, _, _, let items):
            VStack(alignment: .leading, spacing: 8) {
                ForEach(items) { item in
                    switch item {
                    case .part(_, let part):
                        if part.isWords {
                            // The reply's words select under a finger (press, hold, drag); the
                            // message's actions join their edit menu instead of a context menu,
                            // which would take the press first. VoiceOver keeps them as actions.
                            // A swipe on a paragraph, a list's item or a code block quotes
                            // that alone (`TranscriptCell`). The row selects (`WideSelection`):
                            // a drag runs on across paragraphs, code and tables, as on the web.
                            PartView(part: part, session: session, stepsHidden: stepsHidden, answered: !isLast, answer: answer)
                                .environment(\.textMenu, wordsMenu)
                                .environment(\.selectsAcross, true)
                                .environment(\.quotesBlocks, true)
                                .accessibilityActions { agentMenu }
                        } else {
                            // Not words (thinking, a picture, a widget): nothing a swipe quotes.
                            PartView(part: part, session: session, stepsHidden: stepsHidden, answered: !isLast, answer: answer)
                                .background { QuoteMark(source: "") }
                                .contextMenu { agentMenu }
                        }
                    case .tools(_, let calls):
                        ToolGroupView(calls: calls, session: session, stepsHidden: stepsHidden)
                            .background { QuoteMark(source: "") }
                            .contextMenu { agentMenu }
                    }
                }
            }
            .environment(\.snippetRun, snippetRun)
            .macHoverActions { copyAction(block.text) }
        case .notice(_, _, _, let kind, let text):
            HStack(spacing: 8) {
                Image(systemName: kind == .compacted ? "arrow.down.right.and.arrow.up.left" : kind == .interrupted ? "stop.circle" : "info.circle")
                Text(text)
            }
            .font(.ah(.footnote))
            .foregroundStyle(theme.muted)
            .frame(maxWidth: .infinity)
        }
    }
}

extension BlockRow {
    /// Copy, over a message under the pointer (the Mac).
    @ViewBuilder fileprivate func copyAction(_ text: String) -> some View {
        #if targetEnvironment(macCatalyst)
        HoverAction(title: "Copy", symbol: "doc.on.doc") { scene.copy(text, say: "the message") }
        #endif
    }

    /// This message, as a link names it: the session's GUI at the block's first entry.
    fileprivate var messagePlace: Place { Place(.session(session.key), message: block.seq) }

    /// The agent's message, on a long press of its steps, pictures and widgets.
    @ViewBuilder fileprivate var agentMenu: some View {
        Button("Copy", systemImage: "doc.on.doc") { scene.copy(block.text, say: "the message") }
        if session.hostReadsAloud, Spoken.hasWords(block) {
            let reading = MessageReader.shared.reading == ReadAloud.id(of: block, in: session)
            Button(reading ? "Stop Reading" : "Read Aloud", systemImage: reading ? "stop.fill" : "speaker.wave.2") {
                ReadAloud.toggle(block, in: session, scene: scene)
            }
        }
        LinkButtons(place: messagePlace, scene: scene)
        if session.isLive && block.hasText {
            Button("Quote in Reply", systemImage: "text.quote") {
                session.composer.addSnippet(kind: .quote, body: block.text)
                scene.requestFocus(.composer(session.key))
                Haptics.tap()
            }
        }
    }

    /// Run in Terminal on the code in the agent's message, in a shell in the session's folder.
    fileprivate var snippetRun: SnippetRun? {
        guard session.isLive, !session.isShell, scene.attachedTerminal(session), let row = session.row else { return nil }
        let (session, scene) = (session, scene)
        let place = [row.dto.project, row.dto.branch ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
        let run: @MainActor @Sendable (String) -> Void = { code in
            Task { await scene.runInShell(code, from: session) }
        }
        var type: (@MainActor @Sendable (String) -> Void)?
        if scene.terminalChat(session) {
            type = { code in Task { await scene.runInShell(code, from: session, run: false) } }
        }
        return SnippetRun(place: place.isEmpty ? "its folder" : place, run: run, type: type)
    }

    /// After Copy in the edit menu of words selected in the agent's message: quoting just
    /// those words, and the message's own actions folded under one item.
    fileprivate var wordsMenu: TextMenu {
        // The message's text is joined up when an item is picked, not each time the row draws.
        let (session, scene, block, place) = (session, scene, block, messagePlace)
        return TextMenu { selected in
            var items: [UIMenuElement] = []
            if session.isLive {
                items.append(UIAction(title: "Quote in Reply", image: UIImage(systemName: "text.quote")) { _ in
                    session.composer.addSnippet(kind: .quote, body: selected.markdown)
                    scene.requestFocus(.composer(session.key))
                    Haptics.tap()
                })
                items.append(MessageActions.reactions(to: selected.markdown, session: session))
            }
            if session.isLive && !session.isShell && scene.attachedTerminal(session) {
                items.append(UIAction(title: "Send to terminal", image: UIImage(systemName: "terminal")) { _ in
                    Haptics.tap()
                    Task { await scene.runInShell(selected.plain, from: session) }
                })
                if scene.terminalChat(session) {
                    items.append(UIAction(title: "Type in terminal", image: UIImage(systemName: "keyboard")) { _ in
                        Haptics.tap()
                        Task { await scene.runInShell(selected.plain, from: session, run: false) }
                    })
                }
            }
            var messageItems: [UIMenuElement] = [
                UIAction(title: "Copy Message", image: UIImage(systemName: "doc.on.doc")) { _ in UIPasteboard.general.string = block.text },
                UIAction(title: "Copy Link", image: UIImage(systemName: "link")) { _ in scene.copyLink(to: place) },
                UIAction(title: "Share Link…", image: UIImage(systemName: "square.and.arrow.up")) { _ in scene.shareLink(to: place) },
            ]
            if session.isLive && block.hasText {
                messageItems.insert(UIAction(title: "Quote in Composer", image: UIImage(systemName: "text.quote")) { _ in
                    if block.isUser { session.composer.quoteOwn(block.text) }
                    else { session.composer.addSnippet(kind: .quote, body: block.text) }
                    scene.requestFocus(.composer(session.key))
                    Haptics.tap()
                }, at: 0)
                if block.isUser {
                    messageItems.insert(UIAction(title: "Reuse in Composer", image: UIImage(systemName: "arrow.uturn.left")) { _ in
                        session.composer.addSnippet(kind: .reuse, body: block.text)
                        scene.requestFocus(.composer(session.key))
                        Haptics.tap()
                    }, at: 1)
                }
            }
            if session.hostReadsAloud, Spoken.hasWords(block) { messageItems.insert(ReadAloud.action(block, in: session, scene: scene), at: messageItems.count - 2) }
            items.append(UIMenu(title: "Message", image: UIImage(systemName: "text.bubble"), children: messageItems))
            return items
        }
    }
}

/// Copy Link and Share Link for a place, in a context menu.
struct LinkButtons: View {
    let place: Place
    let scene: SceneModel

    var body: some View {
        Button("Copy Link", systemImage: "link") { scene.copyLink(to: place) }
        Button("Share Link…", systemImage: "square.and.arrow.up") { scene.shareLink(to: place) }
    }
}

/// A message sent before its attachments were up, under its bubble: how far they've got, with a
/// determinate radial transfer ring beside the live percentage. It goes once they're all there;
/// meanwhile you can go anywhere, even put the app away.
struct UploadBar: View {
    let outbox: Outbox
    let item: Outbox.Item
    @Environment(\.theme) private var theme

    var body: some View {
        let fraction = outbox.progress(item) ?? 1
        let percent = Int((fraction * 100).rounded())
        let count = item.waitingOn.count
        HStack(spacing: 8) {
            // Every byte out, the host's answer still to come: it isn't stuck at 100%.
            Text(fraction >= 0.995 ? "Finishing the upload" : "Uploading \(count == 1 ? "the attachment" : "\(count) attachments") · \(percent)%")
                .font(.ah(.caption2))
                .monospacedDigit()
                .foregroundStyle(theme.faint)
                .contentTransition(.numericText())
            RadialTransferRing(fraction: fraction)
        }
        .animation(.moves(.spring(duration: 0.35, bounce: 0)), value: fraction)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(fraction >= 0.995 ? "Finishing upload" : "Uploading \(count == 1 ? "attachment" : "\(count) attachments")")
        .accessibilityValue("\(percent) percent")
    }
}

/// Compact rotating radial transfer ring whose arc fills smoothly around a morphing center glyph.
/// Stops spinning under Reduce Motion while keeping determinate progress and completion morph.
struct RadialTransferRing: View {
    let fraction: Double
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let done = fraction >= 0.995
        ZStack {
            Circle()
                .fill(theme.accentTint)
            TimelineView(.animation(minimumInterval: 1 / 60, paused: reduceMotion || done)) { context in
                let spin = reduceMotion || done ? 0 : (context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.6) / 1.6) * 360
                ZStack {
                    Circle()
                        .stroke(theme.accent.opacity(0.22), lineWidth: 2)
                    Circle()
                        .trim(from: 0, to: CGFloat(done ? 1 : max(0.08, fraction)))
                        .stroke(done ? theme.accent : theme.accentStrong, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                        .rotationEffect(.degrees(-90 + spin))
                }
            }
            Image(systemName: done ? "checkmark" : "arrow.up")
                .font(.system(size: 10, weight: .bold))
                .foregroundStyle(done ? theme.accent : theme.accentStrong)
                .contentTransition(.symbolEffect(.replace))
        }
        .frame(width: 24, height: 24)
        .accessibilityHidden(true)
    }
}

/// A claimed name with its doubt, everywhere one is shown (the card, the queue's rows, the
/// panel): the name gives way, "name not verified" is never cut. At accessibility
/// text sizes the doubt stands on a line of its own under the name, and wraps, so the name keeps
/// some room and nothing after it is pushed out.
struct ClaimedSenderLine: View {
    let name: String
    /// What stands beside the name: its doubt, or, for a registered outside agent, what it is.
    var beside: String = "name not verified"
    let nameFont: Font
    let nameColor: Color
    let doubtFont: Font
    let doubtColor: Color
    @Environment(\.dynamicTypeSize) private var typeSize

    private var claimed: some View {
        Text(name)
            .font(nameFont)
            .foregroundStyle(nameColor)
            .lineLimit(1)
            .truncationMode(.tail)
            .accessibilityIdentifier("claimed-name")
    }
    private var doubt: some View {
        Text(beside)
            .font(doubtFont)
            .foregroundStyle(doubtColor)
            // On its own line at the largest sizes it wraps: never cut, and never wider than what holds it.
            .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
            .fixedSize(horizontal: !typeSize.isAccessibilitySize, vertical: true)
            .multilineTextAlignment(.leading)
            .layoutPriority(1)
            .accessibilityIdentifier("claimed-doubt")
    }

    var body: some View {
        if typeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 0) {
                claimed
                doubt
            }
        } else {
            HStack(spacing: 5) { claimed; doubt }
        }
    }
}

/// A claimed sender's card is spoken as one sentence; any other card keeps its own words.
private struct ClaimedSpoken: ViewModifier {
    let from: MessageFrom
    func body(content: Content) -> some View {
        if from.claimedName != nil {
            content.accessibilityLabel(from.spoken)
        } else {
            content
        }
    }
}

/// What the host typed into this session for another session, or about one (`FeedBlock.from`,
/// the host's `server/envelope.ts`): theirs, on the left, under its agent's mark and its name,
/// which opens it. Never your bubble. The host's events about a session ("finished its turn")
/// start folded to a line: a Chief gets one each time a worker stops.
struct FromCard: View {
    let from: MessageFrom
    let text: String
    let at: Double
    let session: SessionModel
    let scene: SceneModel
    /// Nil until you fold or unfold it: then events are folded, messages and mail open.
    @State private var open: Bool?
    @State private var showsOutside = false
    @Environment(\.theme) private var theme
    @Environment(\.rowWillResize) private var rowWillResize

    private var isOpen: Bool { open ?? !from.isEvent }

    /// Folded or open at once: only the list animates, its cell growing or folding over the card,
    /// clipped. Animated here as well, the card's own layout moved under the cell's and the words
    /// passed over the head on their way.
    private func toggle() {
        rowWillResize?()
        open = !isOpen
    }
    private var name: String { from.title ?? from.session }
    private var peek: String { from.peek(text) }

    var body: some View {
        // The head stays where it is; under it, the words or their one line.
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                FromMark(from: from, size: 18)
                if let claimed = from.claimedName {
                    if from.isOutsideAgent {
                        // A registered outside agent's name opens its page; a claimed name opens nothing.
                        Button { showsOutside = true } label: {
                            ClaimedSenderLine(name: claimed, beside: "outside agent",
                                              nameFont: .ah(.subheadline).weight(.semibold), nameColor: theme.accent,
                                              doubtFont: .ah(.footnote), doubtColor: theme.muted)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("\(claimed), outside agent")
                        .accessibilityHint("Opens its page")
                    } else {
                        ClaimedSenderLine(name: claimed, beside: "name not verified",
                                          nameFont: .ah(.subheadline).weight(.semibold), nameColor: theme.text,
                                          doubtFont: .ah(.footnote), doubtColor: theme.muted)
                    }
                } else if from.isUnknown {
                    Text(MessageFrom.senderUnknown)
                        .font(.ah(.subheadline).weight(.semibold))
                        .foregroundStyle(theme.text2)
                        .lineLimit(1)
                } else {
                    Button {
                        scene.open(session.sessionKey(for: from.session))
                    } label: {
                        Text((from.role == "chief" ? "♛ " : "#") + name)
                            .font(.ah(.subheadline).weight(.semibold))
                            .foregroundStyle(theme.accent)
                            .lineLimit(1)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(name)
                    .accessibilityHint("Opens that session")
                }
                Text(from.what)
                    .font(.ah(.footnote))
                    .foregroundStyle(theme.muted)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Image(systemName: "chevron.down")
                    .font(.ah(.caption))
                    .foregroundStyle(theme.muted)
                    .rotationEffect(.degrees(isOpen ? 180 : 0))
                    .animation(.moves(.snappy), value: isOpen)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 12)
            .padding(.top, 10)
            .padding(.bottom, 6)
            .frame(minHeight: 36)
            .contentShape(Rectangle())
            // The head folds and unfolds it; the name is its own button, which opens the session.
            .onTapGesture { toggle() }
            .sheet(isPresented: $showsOutside) { OutsideAgentPage(from: from, api: session.api) }
            if isOpen {
                MarkdownView(text, compact: true, keepingLineBreaks: true)
                    .said()
                    .padding(.horizontal, 12)
                    .padding(.bottom, 10)
            } else {
                Text(peek)
                    .font(.ah(.subheadline))
                    .foregroundStyle(theme.muted)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 12)
                    .padding(.bottom, 10)
                    .contentShape(Rectangle())
                    .onTapGesture { toggle() }
            }
        }
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .modifier(FromEdge())
        .accessibilityElement(children: .contain)
        // Only a claimed name is spoken as one sentence; the others stay as they were.
        .modifier(ClaimedSpoken(from: from))
        .accessibilityAction(named: isOpen ? "Fold" : "Unfold") { toggle() }
        .accessibilityIdentifier("from-card")
    }
}

/// What ah typed into this session itself (`MessageFrom.isAh`), on the left under ah's own mark, with
/// no session to open. What it's about, a question, is there to read under its first line, up to
/// five lines of it. Your answer to one is a card, with what you said under the question; it unfolds only where the
/// question is longer, from its first four. The rest (a question that expired, a note that it was interrupted) unfolds to ah's words.
struct AhSays: View {
    let from: MessageFrom
    let text: String
    @State private var open = false
    @Environment(\.theme) private var theme
    @Environment(\.rowWillResize) private var rowWillResize
    @Environment(\.dynamicTypeSize) private var typeSize

    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1
    private static let mark: CGFloat = 16
    /// A question of so many lines is shown whole; a longer one's first lines, fewer, so a tap never brings just one more.
    static let lines = (whole: 5, first: 4)
    /// Between a question's lines, on top of the font's own: 1.4 of its size in all, as the web's.
    private var leading: CGFloat { AhType.size(.subheadline) * scale * 0.2 }

    private var answer: Bool { from.isAnswer }
    private var question: String? { from.question.flatMap { $0.isEmpty ? nil : $0 } }
    /// The first of ah's own words, where it's about no question. An answer's words are under it already.
    private var peek: String? { question == nil && !answer ? from.peek(text) : nil }
    /// At the largest text sizes the two don't fit beside each other.
    private var stacked: Bool { typeSize.isAccessibilitySize }
    /// Under the words of the first line, past its mark; in a card, from the card's edge.
    private var under: CGFloat { answer ? 0 : AgentMark.side(Self.mark, scale: scale) + 8 }

    var body: some View {
        if answer {
            content
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .modifier(FromEdge())
        } else {
            content
        }
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: 0) {
            // Whether it folds is known as it's laid out (`Longer`), so it never changes its height after.
            head.accessibilityHidden(true)
                .overlayPreferenceValue(Longer.self) { longer in
                    if !answer || longer {
                        Button {
                            rowWillResize?()
                            open.toggle()
                        } label: { chevron }
                        .buttonStyle(.plain)
                        .accessibilityLabel(spoken)
                        .accessibilityValue(open ? "Unfolded" : "Folded")
                        .accessibilityHint(open ? "Folds it" : answer ? "Shows the whole question" : "Shows all of it")
                    } else {
                        Color.clear.allowsHitTesting(false).accessibilityElement().accessibilityLabel(spoken)
                    }
                }
            if answer || open {
                MarkdownView(text, compact: true, keepingLineBreaks: true)
                    .environment(\.proseInk, answer ? theme.text : theme.muted)
                    .padding(.leading, under)
                    .padding(.top, answer ? 6 : 0)
                    .padding(.bottom, answer ? 0 : 6)
            }
        }
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("ah-says")
    }

    private var spoken: String {
        let about = from.asked ?? peek ?? ""
        return about.isEmpty ? from.ahLabel : "\(from.ahLabel): \(about)"
    }

    private var head: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: stacked ? .firstTextBaseline : .center, spacing: 8) {
                AhGlyph(size: Self.mark)
                if stacked {
                    VStack(alignment: .leading, spacing: 2) { words }
                } else {
                    HStack(alignment: .firstTextBaseline, spacing: 8) { words }
                }
                Spacer(minLength: 4)
                // The chevron's room.
                mark.hidden()
            }
            if let question { asked(question).padding(.leading, under) }
        }
        .padding(.vertical, answer ? 0 : 8)
        .frame(minHeight: answer ? nil : MacCheck.on ? 32 : 44)
    }

    private var mark: some View { Image(systemName: "chevron.down").font(.ah(.caption)).foregroundStyle(theme.muted) }

    /// At the first line's end, over all of the head, which it folds and unfolds.
    private var chevron: some View {
        ZStack(alignment: .trailing) {
            // As tall as the first line.
            AhGlyph(size: Self.mark).hidden()
            Text(from.ahLabel).font(.ah(.subheadline)).lineLimit(1).hidden()
            mark.rotationEffect(.degrees(open ? 180 : 0)).animation(.moves(.snappy), value: open)
        }
        .padding(.vertical, answer ? 0 : 8)
        // A line alone is centred in its row, as its words are.
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: question != nil || stacked ? .topTrailing : .trailing)
        .contentShape(Rectangle())
    }

    @ViewBuilder private var words: some View {
        Text(from.ahLabel).font(.ah(.subheadline)).foregroundStyle(theme.text).lineLimit(stacked ? nil : 1).layoutPriority(1)
        if !open, let peek, !peek.isEmpty {
            AskWords.text(peek, theme, style: .subheadline).font(.ah(.subheadline)).foregroundStyle(theme.muted).lineLimit(1)
        }
    }

    @ViewBuilder private func asked(_ question: String) -> some View {
        // All three have the same spacing: what's hidden measures what's drawn.
        let words = AskWords.text(question, theme, style: .subheadline).font(.ah(.subheadline)).foregroundStyle(theme.muted).lineSpacing(leading)
        let whole = words.fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
        if open {
            // Unfolded it can be folded again, and only what's longer was.
            whole.preference(key: Longer.self, value: true)
        } else {
            AsTallAsFirst {
                words.lineLimit(Self.lines.whole).fixedSize(horizontal: false, vertical: true).hidden().accessibilityHidden(true)
                ViewThatFits(in: .vertical) {
                    whole
                    words.lineLimit(Self.lines.first).fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .preference(key: Longer.self, value: true)
                }
            }
        }
    }
}

/// The question goes on past what's shown.
private struct Longer: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}

/// Its second view, offered no more height than its first takes. The first is only measured.
private struct AsTallAsFirst: Layout {
    private func offer(_ width: CGFloat?, _ views: Subviews) -> ProposedViewSize {
        ProposedViewSize(width: width, height: views[0].sizeThatFits(ProposedViewSize(width: width, height: nil)).height + 1)
    }
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        subviews[1].sizeThatFits(offer(proposal.width, subviews))
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for view in subviews { view.place(at: bounds.origin, proposal: offer(bounds.width, subviews)) }
    }
}

/// The edge round what others wrote into this session.
private struct FromEdge: ViewModifier {
    @Environment(\.theme) private var theme

    func body(content: Content) -> some View {
        content
            // What folds stays inside the card: unclipped, it slid over the head and past the edge.
            .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            .environment(\.theme, theme.inOther)
            .background(theme.other, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(theme.line, style: StrokeStyle(lineWidth: 1, dash: [4, 3])))
    }
}

/// ah's mark in a line of words, in the accent, growing with them as an agent's does (`AgentMark`).
struct AhGlyph: View {
    let size: CGFloat
    @Environment(\.theme) private var theme
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    var body: some View {
        let size = AgentMark.side(size, scale: scale)
        AhMark()
            .stroke(theme.accent, style: StrokeStyle(lineWidth: size * 90 / 1024, lineCap: .round, lineJoin: .round))
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

/// A claimed sender's picture, as the host resolved it: fetched from the host and kept by
/// path, so a conversation of one sender asks once. It never opens anything; where it won't
/// load (an older host, a type it doesn't have) the emoji or terminal mark stands instead.
struct ClaimedAvatar: View {
    let path: String
    let size: CGFloat
    @Environment(\.hostFiles) private var hostFiles
    @State private var image: UIImage?

    private static let kept = NSCache<NSString, UIImage>()

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image).resizable().interpolation(.none).scaledToFit()
            } else {
                Image(systemName: "terminal").font(.system(size: size * 0.75))
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
        .task(id: path) {
            if let kept = Self.kept.object(forKey: path as NSString) { image = kept; return }
            guard let load = hostFiles?.avatar, let data = await load(path), let drawn = UIImage(data: data) else { return }
            Self.kept.setObject(drawn, forKey: path as NSString)
            image = drawn
        }
    }
}

/// Whose a message is, before its line: ah's own mark, or its agent's; a terminal's for nobody known.
struct FromMark: View {
    let from: MessageFrom?
    let size: CGFloat

    var body: some View {
        if from?.isAh == true {
            AhGlyph(size: size)
        } else if let avatar = from?.claimedAvatar {
            ClaimedAvatar(path: avatar, size: size * 1.25)
        } else if let icon = from?.claimedIcon {
            // Its chosen emoji stands where the terminal mark was.
            Text(icon).font(.system(size: size * 0.9)).frame(width: size, height: size).accessibilityHidden(true)
        } else if from?.isUnknown == true {
            Image(systemName: "terminal").font(.system(size: size * 0.75)).frame(width: size, height: size).accessibilityHidden(true)
        } else {
            AgentMark(agent: from?.agent, size: size)
        }
    }
}

/// Your message: right-aligned, what you attached over your words as tiles that open (a
/// picture pasted into the agent's own terminal among them).
struct UserBubble: View {
    let text: String
    var at: Double? = nil
    var pending: String? = nil
    /// The message's parts: its pictures are drawn with what you attached.
    var media: [FeedPart] = []
    /// The line under it hangs in the room below its row, taking none of its own: the bubble
    /// is as tall as the host's copy of it, which has no line, and the swap moves nothing.
    var captionHangs = false
    @Environment(\.theme) private var theme
    @Environment(\.hostFiles) private var hostFiles
    @Environment(\.goesToQuoted) private var goesToQuoted

    var body: some View {
        // What you attached: tiles above, and chips where you put them in the words.
        let split = Attachment.placed(text, media: media)
        VStack(alignment: .trailing, spacing: 6) {
            if !split.attachments.isEmpty {
                AttachmentStrip(attachments: split.attachments, alignment: .trailing)
            }
            if !split.rest.isEmpty {
                // Your line breaks as you typed them: a new line in the box is one here too.
                MarkdownView(split.rest, compact: true, keepingLineBreaks: true, uploads: split.uploads, gallery: split.attachments.filter { $0.look != .file }.map(\.source))
                    .said()
                    .environment(\.quoteTapped, goesToQuoted)
                    .environment(\.tapTaken, true)
                    .environment(\.theme, theme.inBubble)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(theme.bubble, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            }
            if let pending, !captionHangs {
                Text(pending).font(.ah(.caption2)).foregroundStyle(theme.faint)
            }
        }
        .overlay(alignment: .bottomTrailing) {
            if let pending, captionHangs {
                // A line of no height on the bubble's bottom edge, the words hanging from it.
                Text(pending).font(.ah(.caption2)).foregroundStyle(theme.faint)
                    .fixedSize()
                    .padding(.top, 2)
                    .frame(height: 0, alignment: .top)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 40)
        .opacity(pending != nil ? 0.75 : 1)
        // One element a message, as the agent's are; what it carries opens from its actions.
        .accessibilityElement(children: .combine)
        .accessibilityLabel("You: \(Uploads.summary(images: split.attachments.count { $0.look == .picture }, files: split.attachments.count { $0.look != .picture }, words: split.rest))\(pending.map { ". \($0)" } ?? "")")
        .accessibilityActions {
            if let open = hostFiles?.open {
                ForEach(Array(split.attachments.enumerated()), id: \.offset) { _, attachment in
                    Button("Open \(attachment.name)") { Task { await open(attachment.source) } }
                }
            }
            if let goesToQuoted {
                let quotes = Markdown.quotes(in: Markdown.remembered(split.rest, keepingLineBreaks: true))
                ForEach(Array(quotes.enumerated()), id: \.offset) { _, quote in
                    Button(quotes.count == 1 ? "Go to the quoted text" : "Go to the quoted text: \(String(QuotedWords.bare(quote).prefix(40)))") { goesToQuoted(quote) }
                }
            }
        }
    }
}

private struct PartView: View {
    let part: FeedPart
    let session: SessionModel
    let stepsHidden: Bool
    /// A turn the conversation has moved past: its choices are history, not buttons.
    var answered = false
    var answer: String? = nil
    @Environment(\.theme) private var theme
    @Environment(\.rowWillResize) private var rowWillResize
    @State private var showReasoning = false

    var body: some View {
        switch part {
        case .text(let text):
            MarkdownView(text)
                .said()
                .environment(\.drawsPoints, true)
        case .reasoning(let text):
            if !stepsHidden {
                // Folded like a tool step: what it thought about, a line of it, and the same
                // small chevron.
                VStack(alignment: .leading, spacing: 8) {
                    Button {
                        // As a step's fold does: the list moves with the row as it grows,
                        // instead of the rows under it jumping to the new height at once.
                        rowWillResize?()
                        withAnimation(.moves(.snappy)) { showReasoning.toggle() }
                    } label: {
                        HStack(spacing: 8) {
                            Image(systemName: "brain").foregroundStyle(theme.faint)
                            // Whole at any text size: what it thought gives way, not the word.
                            Text("Thinking").foregroundStyle(theme.muted).lineLimit(1).layoutPriority(1)
                            if !showReasoning {
                                Text(text.split(whereSeparator: \.isWhitespace).joined(separator: " "))
                                    .foregroundStyle(theme.faint)
                                    .lineLimit(1)
                            }
                            Spacer(minLength: 0)
                            Image(systemName: "chevron.right").font(.ah(.caption2)).foregroundStyle(theme.faint).rotationEffect(.degrees(showReasoning ? 90 : 0))
                        }
                        .font(.ah(.footnote))
                        .frame(minHeight: ToolRowView.height)
                        .contentShape(Rectangle().inset(by: -ToolRowView.reach))
                    }
                    .buttonStyle(.plain)
                    .ahHover()
                    .accessibilityLabel(showReasoning ? "Hide thinking" : "Show thinking")
                    if showReasoning {
                        MarkdownView(text, compact: true).foregroundStyle(theme.muted)
                            .padding(.leading, 12)
                            .overlay(alignment: .leading) { Rectangle().fill(theme.faint.opacity(0.3)).frame(width: 2) }
                            .transition(.moves(.opacity))
                    }
                }
            }
        case .media(_, let src, let alt):
            AttachmentStrip(attachments: [.picture(src, alt: alt)])
        case .widget(let widget):
            WidgetView(model: WidgetModel(widget), answered: answered, answer: answer, reply: { text in Task { await session.reply(text) } })
        case .notice(_, let text):
            Text(text).font(.ah(.footnote)).foregroundStyle(theme.muted)
        case .toolCall, .toolResult:
            EmptyView()
        case .unknown(let type):
            Text("Unsupported content (\(type))").font(.ah(.caption)).foregroundStyle(theme.faint)
        }
    }
}

/// A run of tool calls: what finished is one line saying what was done, what runs, failed or asks
/// is a row. With steps hidden, all of it is one line (never while one asks you; a question you
/// answered stays out of the line, with your answers).
private struct ToolGroupView: View {
    let calls: [ToolCall]
    let session: SessionModel
    let stepsHidden: Bool
    @State private var unfolded: Set<String> = []
    @ScaledMetric(relativeTo: .footnote) private var scale: CGFloat = 1
    @Environment(\.theme) private var theme
    @Environment(\.rowWillResize) private var rowWillResize

    var body: some View {
        // Looked up once for the lot, not once a row: finding the call a prompt waits on reads
        // the whole feed.
        let awaiting = session.awaitingCall, turnLive = session.turnLive, results = session.feed.results
        let summary = ToolGroupSummary(calls: calls, results: results, awaitingCall: awaiting, turnLive: turnLive)
        VStack(alignment: .leading, spacing: 0) {
            if stepsHidden && !summary.asking {
                let said = calls.filter { ToolKind(name: $0.name) == .question }
                let steps = calls.filter { ToolKind(name: $0.name) != .question }
                let folded = ToolGroupSummary(calls: steps, results: results, awaitingCall: awaiting, turnLive: turnLive)
                if !steps.isEmpty {
                    fold("steps", folded.foldedLabel, running: folded.running, failed: folded.failed > 0, refused: folded.refused == folded.count)
                    if unfolded.contains("steps") { rows(steps, awaiting, turnLive, results) }
                }
                rows(said, awaiting, turnLive, results)
            } else {
                ForEach(ToolGroupSummary.steps(calls, results: results, awaitingCall: awaiting)) { step in
                    switch step {
                    case .one(let call):
                        rows([call], awaiting, turnLive, results)
                    case .finished(let calls):
                        fold(step.id, ToolGroupSummary.said(calls), running: false, failed: false)
                        if unfolded.contains(step.id) { rows(calls, awaiting, turnLive, results).padding(.leading, StepMark.column(scale) + 8) }
                    }
                }
            }
        }
    }

    private func fold(_ id: String, _ words: String, running: Bool, failed: Bool, refused: Bool = false) -> some View {
        let open = unfolded.contains(id)
        return Button {
            rowWillResize?()
            withAnimation(.moves(.snappy)) { _ = open ? unfolded.remove(id) : unfolded.insert(id).memberAfterInsert }
        } label: {
            HStack(spacing: 8) {
                Group {
                    if running { ProgressView().controlSize(.mini) } else if refused {
                        Circle().strokeBorder(theme.faint, lineWidth: 1.5).frame(width: StepMark.side(8, scale), height: StepMark.side(8, scale))
                    } else {
                        Image(systemName: failed ? "xmark" : "checkmark").font(.system(size: StepMark.side(9, scale), weight: .bold)).foregroundStyle(failed ? theme.danger : theme.faint)
                    }
                }
                .frame(width: StepMark.column(scale))
                Text(words).lineLimit(1)
                Image(systemName: "chevron.right").font(.ah(.caption2)).foregroundStyle(theme.faint).rotationEffect(.degrees(open ? 90 : 0))
                Spacer(minLength: 0)
            }
            .font(.ah(.footnote))
            .foregroundStyle(failed ? theme.danger : theme.muted)
            .frame(minHeight: ToolRowView.height)
            .contentShape(Rectangle().inset(by: -ToolRowView.reach))
        }
        .buttonStyle(.plain)
        .ahHover()
        .accessibilityIdentifier("tool-steps")
        .accessibilityLabel(words)
        .accessibilityHint(open ? "Hides each step" : "Shows each step")
    }

    private func rows(_ calls: [ToolCall], _ awaiting: String?, _ turnLive: Bool, _ results: [String: ToolResult]) -> some View {
        ForEach(calls) { call in
            ToolRowView(view: ToolPresentation(call: call, result: results[call.id], awaiting: awaiting == call.id, turnLive: turnLive))
        }
    }
}

/// The small mark before a step's words, growing with them as an agent's mark does.
private enum StepMark {
    static func side(_ size: CGFloat, _ scale: CGFloat) -> CGFloat { AgentMark.side(size, scale: scale) }
    /// What it stands in: the words after it, and what unfolds under them, start 8 past it.
    static func column(_ scale: CGFloat) -> CGFloat { side(14, scale) }
}

/// One tool call: what the agent did, its one-line summary, status, and the details on tap.
struct ToolRowView: View {
    let view: ToolPresentation
    @State private var open: Bool
    @ScaledMetric(relativeTo: .footnote) private var scale: CGFloat = 1
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.theme) private var theme
    @Environment(\.rowWillResize) private var rowWillResize
    @Environment(\.openSubagent) private var openSubagent

    /// A line, not a card. A finger's reach goes past it, over and under (`reach`).
    static let height: CGFloat = 32
    #if targetEnvironment(macCatalyst)
    static let reach: CGFloat = 0
    #else
    static let reach: CGFloat = 6
    #endif

    /// What a tap does on a delegated task: opens the agent it started.
    private var opens: (() -> Void)? {
        guard view.kind == .agent, let openSubagent else { return nil }
        return { openSubagent(view.callId) }
    }

    /// The row's word, for what isn't seen without it: that a test passed, that it failed or never ran. Its ring says that
    /// it runs, and the card under it that it waits for you; VoiceOver says both.
    private var said: String? {
        switch view.status {
        case .done: view.state.flatMap { $0.hasPrefix("Passed") ? $0 : nil }
        case .running, .awaiting: view.state
        case .stopped, .refused, .error: view.state ?? view.status.accessibilityLabel
        }
    }

    init(view: ToolPresentation) {
        self.view = view
        _open = State(initialValue: (view.kind.opensByDefault && !(view.kind.foldsWhenDone && view.status == .done)) || (view.status == .awaiting && view.kind != .shell))
    }

    var body: some View {
        // The whole card's top is the button (its padding in the label): a tap on the card's
        // edge, beside the 16-point line of text, used to miss.
        VStack(alignment: .leading, spacing: 0) {
            // Folded or open at once: only the list animates, the cell growing or folding over
            // the card, clipped (as `MessageCard`). Animated here as well, the row's layout moved
            // under the cell's as it went: the details passed over the header, the rows above
            // and below them slid apart and then jumped back. Without animation even in the
            // button's own: from it, the header was drawn halfway down the card as it opened and
            // rose back up over the details.
            Button {
                // A delegated task is a session of its own: its row opens it, whole.
                if let opens { return opens() }
                rowWillResize?()
                var still = Transaction()
                still.disablesAnimations = true
                withTransaction(still) { open.toggle() }
            } label: {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    statusMark
                    if typeSize.isAccessibilitySize {
                        // Under one another: side by side, how it went left no room for what it was.
                        VStack(alignment: .leading, spacing: 0) {
                            label
                            summary
                            status
                        }
                        Spacer(minLength: 0)
                    } else {
                        label
                        summary
                        if !MacCheck.on { Spacer(minLength: 0) }
                        status
                    }
                    Image(systemName: "chevron.right").font(.ah(.caption2)).foregroundStyle(theme.faint).rotationEffect(.degrees(open && opens == nil ? 90 : 0))
                    if MacCheck.on { Spacer(minLength: 0) }
                }
                .frame(minHeight: Self.height)
                .contentShape(Rectangle().inset(by: -Self.reach))
            }
            .buttonStyle(.plain)
            .ahHover()
            .accessibilityLabel("\(view.label) \(view.summary), \(view.state ?? view.status.accessibilityLabel)")
            .accessibilityHint(opens != nil ? "Opens the conversation of the agent this spawned" : open ? "Collapses the details" : "Shows the details")
            .contextMenu {
                if opens != nil {
                    Button(open ? "Hide Details" : "Show Details", systemImage: "text.justify.left") {
                        rowWillResize?()
                        open.toggle()
                    }
                }
            }
            if open {
                VStack(alignment: .leading, spacing: 8) {
                    ToolBodyView(body: view.body)
                    if view.status == .done, let state = view.state {
                        Text(state).font(.ah(.caption)).foregroundStyle(theme.faint)
                    }
                }
                .padding(.leading, StepMark.column(scale) + 8)
                .padding(.bottom, 10)
            }
        }
        // The details fold up under the row: unclipped, they slid up over it as it closed.
        .clipped()
    }

    /// Its room comes first: the summary beside it is the one to be cut.
    private var label: some View {
        Text(view.label).font(.ah(.footnote).weight(.medium)).foregroundStyle(theme.text2).layoutPriority(1)
    }

    private var summary: some View {
        Text(view.summary).font(MacCheck.on && !view.kind.summaryIsPath ? .ah(.footnote) : .ahMono(.footnote)).foregroundStyle(theme.muted).lineLimit(1).truncationMode(view.kind.summaryIsPath ? .middle : .tail)
    }

    /// Done is its mark; how long it took is with the details.
    @ViewBuilder
    private var status: some View {
        if let said {
            Text(said).font(.ah(.caption)).foregroundStyle(view.status == .awaiting ? theme.accent : theme.muted).lineLimit(typeSize.isAccessibilitySize ? nil : 1).fixedSize(horizontal: !typeSize.isAccessibilitySize, vertical: true)
        }
        if view.truncated { Text("trimmed").font(.ah(.caption2)).foregroundStyle(theme.faint) }
    }

    /// The row's state as a shape of its own: a green check done, a cyan ring running, pink waiting on you, red
    /// failed, an empty ring when it ended without a result or never ran.
    @ViewBuilder
    private var statusMark: some View {
        Group {
            switch view.status {
            case .running: Circle().strokeBorder(theme.run, lineWidth: 2).overlay { PulseRing(color: theme.run) }
            case .awaiting: if MacCheck.on { Circle().strokeBorder(theme.muted, lineWidth: 1.5) } else { Circle().fill(theme.brand) }
            case .stopped, .refused: Circle().strokeBorder(theme.faint, lineWidth: 1.5)
            // Failed has a shape of its own: red against green is the pair color blindness
            // takes away.
            case .error: Image(systemName: "xmark").font(.system(size: StepMark.side(7, scale), weight: .black)).foregroundStyle(theme.danger).frame(width: StepMark.side(8, scale), height: StepMark.side(8, scale))
            case .done: Image(systemName: "checkmark").font(.system(size: StepMark.side(9, scale), weight: .bold)).foregroundStyle(theme.faint)
            }
        }
        .frame(width: StepMark.side(8, scale), height: StepMark.side(8, scale))
        .frame(width: StepMark.column(scale))
    }
}

private struct ToolBodyView: View {
    let body_: ToolBody
    @Environment(\.theme) private var theme
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.hostFiles) private var hostFiles

    init(body: ToolBody) { body_ = body }

    /// An answered question's small words: `code` as code, as while it waited.
    private func words(_ text: String) -> Text { AskWords.text(text, theme, on: .surface, style: .caption) }

    var body: some View {
        switch body_ {
        case .shell(let command, let description, let output):
            if let description { Text(description).font(.ah(.caption)).foregroundStyle(theme.muted) }
            CodeBlockView(code: "$ \(command)", tone: .command, command: command)
            OutputView(result: output)
        case .fileDiff(let path, let lines, let error):
            FileLink(path: path)
            DiffLinesView(lines: lines, maxLines: 80)
            OutputView(result: error)
        case .patch(let lines, let error):
            DiffLinesView(lines: lines, maxLines: 120)
            OutputView(result: error)
        case .file(let path, let output):
            FileLink(path: path)
            OutputView(result: output)
        case .search(let scope, let output):
            if let scope { Text("in \(scope)").font(.ah(.caption)).foregroundStyle(theme.muted) }
            OutputView(result: output, empty: "No matches")
        case .web(let url, let prompt, let output):
            if let url { MarkdownView("<\(url)>", compact: true) }
            if let prompt { Text(prompt).font(.ah(.caption)).foregroundStyle(theme.muted) }
            OutputView(result: output)
        case .checklist(let items):
            ChecklistView(title: nil, items: items)
        case .questions(let questions, let waiting):
            if waiting {
                Text("Waiting for your answer below.").font(.ah(.caption)).foregroundStyle(theme.muted)
            } else {
                ForEach(questions, id: \.question) { q in
                    VStack(alignment: .leading, spacing: 4) {
                        AskWords.text(q.question, theme, on: .surface, style: .callout).font(.ah(.callout).weight(.semibold))
                        ForEach(Array(q.choices.enumerated()), id: \.offset) { i, choice in
                            let picked = q.picked(choice)
                            // Beside its name, an explanation leaves both a word's width at the largest sizes: under it there.
                            let under = typeSize.isAccessibilitySize
                            HStack(alignment: under ? .firstTextBaseline : .center) {
                                Image(systemName: picked ? "checkmark.circle.fill" : "circle").foregroundStyle(picked ? theme.done : theme.faint)
                                if under {
                                    VStack(alignment: .leading, spacing: 2) {
                                        words(choice)
                                        if let d = q.descriptions[i] { words(d).foregroundStyle(theme.muted) }
                                    }
                                    .fixedSize(horizontal: false, vertical: true)
                                } else {
                                    words(choice)
                                    if let d = q.descriptions[i] { words("— \(d)").foregroundStyle(theme.muted) }
                                }
                            }
                            .font(.ah(.caption))
                        }
                        if let answer = q.answer { words("Answer: \(answer)").font(.ah(.caption)) }
                    }
                }
            }
        case .plan(let plan):
            MarkdownView(plan, compact: true)
        case .delegated(let prompt, let result):
            if let prompt { MarkdownView(prompt, compact: true) }
            if let result { MarkdownView(result, compact: true) }
        case .generic(let arguments, let output):
            if let arguments { CodeBlockView(code: arguments, language: "json") }
            OutputView(result: output)
        }
    }

    private struct FileLink: View {
        let path: String
        @Environment(\.hostFiles) private var hostFiles
        @Environment(\.theme) private var theme
        var body: some View {
            Button {
                Task { await hostFiles?.open?(path) }
            } label: {
                Label(path, systemImage: "doc.text").font(.ahMono(.caption)).lineLimit(1).truncationMode(.head)
            }
            .buttonStyle(.plain)
            .ahHover()
            .foregroundStyle(hostFiles?.open == nil ? theme.muted : theme.link)
            .disabled(hostFiles?.open == nil)
        }
    }

    private struct OutputView: View {
        let result: ToolResult?
        var empty = "No output"
        @Environment(\.theme) private var theme
        var body: some View {
            if let result {
                let text = result.text.replacingOccurrences(of: "\n+$", with: "", options: .regularExpression)
                if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Text(empty).font(.ah(.caption)).foregroundStyle(theme.faint)
                } else {
                    // What a command printed isn't one to run.
                    CodeBlockView(code: text, tone: result.isError ? .error : .plain)
                        .environment(\.snippetRun, nil)
                }
                // What a tool saw (a screenshot it took): thumbnails that open.
                if let images = result.images, !images.isEmpty {
                    AttachmentStrip(attachments: images.map { .picture($0) })
                }
            }
        }
    }
}

struct ChecklistView: View {
    let title: String?
    let items: [ChecklistItem]
    @Environment(\.theme) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let title, !title.isEmpty { Text(title).font(.ah(.subheadline).weight(.semibold)) }
            ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Image(systemName: item.state == .done ? "checkmark.circle.fill" : item.state == .active ? "circle.dotted.circle" : "circle")
                        .foregroundStyle(item.state == .done ? theme.done : item.state == .active ? theme.run : theme.faint)
                    Text(item.text)
                        .foregroundStyle(item.state == .done ? theme.muted : theme.text)
                        .fontWeight(item.state == .active ? .semibold : .regular)
                }
                .font(.ah(.callout))
                .accessibilityElement(children: .combine)
                .accessibilityLabel("\(item.state == .done ? "Done" : item.state == .active ? "In progress" : "To do"): \(item.text)")
            }
        }
    }
}

/// The end of an answered turn: when it finished, the one time a turn shows. How long the agent
/// took is said by VoiceOver and shown under a pointer.
struct TurnFooter: View {
    let end: TurnEnd
    @Environment(\.theme) private var theme

    var body: some View {
        let clock = end.clock(), took = end.seconds.map { WorkingRow.elapsed($0) }
        Text(clock)
            .monospacedDigit()
            .font(.ah(.caption))
            .foregroundStyle(theme.muted)
            .lineLimit(1)
            .help(took.map { "Took \($0)" } ?? "")
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(took.map { "The agent took \($0), finished at \(clock)" } ?? "The agent finished at \(clock)")
    }
}

/// Where the conversation crosses into another day: the date between two rules.
struct DayDivider: View {
    /// When the day's first message came (ms since 1970); named on this device's calendar.
    let at: Double
    @Environment(\.theme) private var theme
    @Environment(\.displayScale) private var displayScale

    var body: some View {
        let label = FeedProjection.dayLabel(at)
        HStack(spacing: 10) {
            rule
            Text(label)
                .font(.ah(.caption2).weight(.medium))
                .foregroundStyle(theme.faint)
                // All of it at any text size: on one line, it stretched its row past the screen's edges.
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .layoutPriority(1)
            rule
        }
        .padding(.horizontal, 4)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityAddTraits(.isHeader)
    }

    private var rule: some View {
        Rectangle().fill(theme.lineStrong).frame(height: 1 / displayScale).frame(maxWidth: .infinity)
    }
}

/// The agent at work: what it says it's doing (with a slow shimmer), how long it's been at
/// it, and how to stop or steer from the keyboard. Still under Reduce Motion.
struct WorkingTime: View {
    let since: Double
    /// Where a heading says that it works.
    var quiet = false
    /// "1m", as a list has it: no seconds.
    var brief = false
    @Environment(\.theme) private var theme

    var body: some View {
        TimelineView(.periodic(from: .now, by: brief ? 15 : 1)) { context in
            let now = context.date.timeIntervalSince1970
            let value = brief ? ElapsedWords.working(since: since, now: now) : WorkingRow.elapsed(now - since)
            Text(verbatim: value)
                .font(.ah(.caption).monospacedDigit())
                .foregroundStyle(quiet ? theme.said : theme.run)
                .accessibilityLabel("Working for \(value)")
        }
    }
}

struct WorkingRow: View {
    let since: Double?
    let detail: String?
    var toolKind: ToolKind? = nil
    let queued: Int
    let hardwareKeyboard: Bool
    /// In focus mode, whether the steps it's taking show (a tap shows or hides them); nil
    /// otherwise, where it's only a line.
    var steps: Bool? = nil
    var toggleSteps: () -> Void = {}
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var appeared = Date()

    var body: some View {
        if let steps {
            Button(action: toggleSteps) { line.contentShape(Rectangle()) }
                .buttonStyle(.plain)
                .ahHover()
                .accessibilityHint(steps ? "Hides its steps" : "Shows its steps")
        } else {
            line
        }
    }

    private var line: some View {
        HStack(spacing: 10) {
            ActivityGlyph(kind: ActivityKind.resolve(toolKind: toolKind, detail: detail), color: theme.run)
            Text(detail.flatMap { $0.isEmpty ? nil : $0 } ?? "Working")
                .font(.ah(.footnote).weight(.medium))
                .foregroundStyle(theme.text2)
                .lineLimit(1)
                // Its own word is whole; what a step says gives way to the keys.
                .layoutPriority(detail?.isEmpty == false ? 0 : 1)
            WorkingTime(since: since.flatMap { $0 > 0 ? $0 : nil } ?? appeared.timeIntervalSince1970)
            Spacer(minLength: 8)
            if let steps {
                // What a tap does: the steps it's taking, out or away again.
                Image(systemName: steps ? "eye.slash" : "eye")
                    .font(.ah(.caption))
                    .foregroundStyle(theme.faint)
            }
            if hardwareKeyboard {
                // In a narrow pane "steer next" went over two lines: without room for both, Esc alone.
                ViewThatFits(in: .horizontal) {
                    if queued > 0 { keys(steers: true) }
                    keys(steers: false)
                }
            }
        }
        // A quiet line in the agent's column, not a card: the pulse and the clock say enough.
        .padding(.vertical, 6)
        .transition(.moves(.opacity.combined(with: .move(edge: .bottom))))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("The agent is working. \(detail ?? "")")
    }

    private func keys(steers: Bool) -> some View {
        HStack(spacing: 4) {
            Keycaps(parts: ["esc"])
            Text("stop").font(.ah(.caption2)).foregroundStyle(theme.faint)
            if steers {
                Keycaps(parts: ["↵"]).padding(.leading, 6)
                Text("steer next").font(.ah(.caption2)).foregroundStyle(theme.faint)
            }
        }
        .fixedSize()
    }

    static func elapsed(_ seconds: TimeInterval) -> String {
        let s = max(0, Int(seconds))
        if s < 60 { return "\(s)s" }
        return s < 3600 ? String(format: "%d:%02d", s / 60, s % 60) : String(format: "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60)
    }
}

/// A light band that sweeps across text now and then: something is happening. Its own
/// keyframes (see `PulseRing`): begun as a repeating animation, it took the transcript's
/// layout in the same update along with it, again and again.
private struct Shimmer: ViewModifier {
    let active: Bool

    func body(content: Content) -> some View {
        if active {
            content
                .overlay {
                    KeyframeAnimator(initialValue: -1.0, repeating: true) { phase in
                        GeometryReader { proxy in
                            LinearGradient(colors: [.clear, .white.opacity(0.55), .clear], startPoint: .leading, endPoint: .trailing)
                                .frame(width: proxy.size.width * 0.5)
                                .offset(x: phase * proxy.size.width * 1.5)
                                .blendMode(.plusLighter)
                        }
                    } keyframes: { _ in
                        LinearKeyframe(-1, duration: 0.4)
                        LinearKeyframe(1, duration: 1.6, timingCurve: .easeInOut)
                    }
                    .mask(content)
                    .allowsHitTesting(false)
                }
        } else {
            content
        }
    }
}

/// A fresh conversation: who's ready and where, a few ways to start, and this project's
/// recent conversations to pick up instead (`Blank` in `apps/server/web/gui/GuiSurface.tsx`).
struct StartConversation: View {
    let session: SessionModel
    let scene: SceneModel
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var appeared = false

    private static let corner: CGFloat = 14
    private static let starters: [(symbol: String, text: String)] = [
        ("sparkles", "Explain how this project fits together"),
        ("checklist", "Run the tests and fix what fails"),
        ("magnifyingglass", "Find TODOs worth doing next"),
    ]

    private var recent: [HistoryRow] {
        guard let row = session.row else { return [] }
        return session.hub.history
            .filter { $0.dto.project == row.dto.project && $0.dto.harness == (row.dto.agent ?? "") }
            .sorted { $0.dto.at > $1.dto.at }
            .prefix(3)
            .map { $0 }
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 24) {
                // Whose session it is and where are in its header: here, only what to start with.
                if !session.working { startingPoints }
            }
            .frame(maxWidth: 460)
            .padding(.horizontal, 24)
            .padding(.vertical, 48)
            .frame(maxWidth: .infinity)
            .opacity(appeared ? 1 : 0)
        }
        .scrollBounceBehavior(.basedOnSize)
        .onAppear {
            if reduceMotion { appeared = true } else { withAnimation(.spring(duration: 0.5, bounce: 0.3)) { appeared = true } }
        }
    }

    #if targetEnvironment(macCatalyst)
    /// Flat rows on one edge: what to start with, then the way to the sessions before this one.
    private var startingPoints: some View {
        VStack(alignment: .leading, spacing: MacSpace.s) {
            VStack(spacing: 0) {
                ForEach(Self.starters, id: \.text) { starter in
                    row(starter.symbol, starter.text) {
                        session.composer.compose(starter.text)
                        scene.requestFocus(.composer(session.key))
                    }
                    .help("Puts it in the box")
                }
            }
            // The rest is Search's: every session, running or past.
            if !recent.isEmpty {
                row("clock.arrow.circlepath", "Pick up an earlier session…", quiet: true) { scene.perform("go-search") }
                    .help("Search every session, running or past")
            }
        }
    }

    private func row(_ symbol: String, _ words: String, quiet: Bool = false, act: @escaping () -> Void) -> some View {
        Button(action: act) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Image(systemName: symbol).font(.system(size: 13, weight: .medium)).foregroundStyle(theme.muted).frame(width: 22)
                Text(words).font(.ah(.body)).foregroundStyle(quiet ? theme.muted : theme.text).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: MacSpace.s)
            }
            .padding(.horizontal, MacSpace.m).padding(.vertical, 6)
            .frame(minHeight: 36)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .ahHover(mac: MacInboxRow.shape)
    }
    #else
    /// What to start with, and earlier conversations here to pick up.
    @ViewBuilder private var startingPoints: some View {
        VStack(spacing: 8) {
            ForEach(Self.starters, id: \.text) { starter in
                Button {
                    session.composer.compose(starter.text)
                    scene.requestFocus(.composer(session.key))
                    Haptics.tap()
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: starter.symbol).foregroundStyle(theme.muted).frame(width: 22)
                        Text(starter.text).foregroundStyle(theme.text)
                        Spacer()
                        Image(systemName: "arrow.up.left").font(.ah(.caption)).foregroundStyle(theme.faint)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 11)
                    .background(theme.raised, in: RoundedRectangle(cornerRadius: Self.corner, style: .continuous))
                }
                .buttonStyle(.plain)
                .ahHover(mac: RoundedRectangle(cornerRadius: Self.corner, style: .continuous))
            }
        }
        if !recent.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                Text("Or pick up where you left off").font(.ah(.footnote).weight(.semibold)).foregroundStyle(theme.muted)
                ForEach(recent, id: \.id) { item in
                    Button {
                        Task { await scene.resume(item) }
                    } label: {
                        HStack(spacing: 10) {
                            Image(systemName: "clock.arrow.circlepath").foregroundStyle(theme.faint).frame(width: 22)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(item.dto.title).foregroundStyle(theme.text).lineLimit(1)
                                Text(ElapsedWords.date(epoch: item.dto.at).formatted(.relative(presentation: .named))).font(.ah(.caption)).foregroundStyle(theme.faint)
                            }
                            Spacer()
                            Text("Resume").font(.ah(.caption).weight(.semibold)).foregroundStyle(theme.accent)
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 9)
                        // The whole row resumes it, not only its words.
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .ahHover()
                }
            }
        }
    }
    #endif
}

/// The agent's folder-trust prompt on the first screen: its question and choices sit above
/// the composer, and a message sent meanwhile waits in Up next.
struct UnavailableFeed: View {
    let reason: String?
    let useTerminal: () -> Void

    var body: some View {
        let message: String = switch reason {
        case "no-adapter": "This agent has no structured transcript, so it’s terminal-only."
        case "no-transcript": "The agent hasn’t written its transcript yet."
        case "unreadable": "Its transcript couldn’t be read here. The terminal shows everything."
        default: "There’s no transcript for this session."
        }
        EmptyState(symbol: "terminal", title: "No GUI for This Session", message: message, action: ("Use the Terminal", useTerminal))
    }
}

extension EnvironmentValues {
    /// Set by the UIKit transcript for each row: one about to fold or unfold (in `.snappy`) says
    /// so, and the rows around it and the view's place move in the same animation. Otherwise
    /// the row's new height arrived at once and everything around it jumped while it was still
    /// folding.
    @Entry var rowWillResize: (@MainActor @Sendable () -> Void)? = nil
    /// Set by the UIKit transcript for each row: a brief tap on the message (its words, your
    /// bubble, the line under it) says so, and the transcript shows its actions there.
    @Entry var messageTapped: (@MainActor @Sendable () -> Void)? = nil
    /// Set by the UIKit transcript for each row: a tap on something you quoted goes to where it's from.
    @Entry var goesToQuoted: (@MainActor @Sendable ([MarkdownBlock]) -> Void)? = nil
    /// Set by the UIKit transcript when its session's host reads subagents: a Delegate card opens
    /// the subagent its call spawned, by the call's id.
    @Entry var openSubagent: (@MainActor @Sendable (String) -> Void)? = nil
}

/// Read Aloud on an agent's message: its words read by the host's reading subscription
/// (`MessageReader`), or stopped if they're the ones being read. Offered when the host can
/// (`voice` 2).
@MainActor
enum ReadAloud {
    static func id(of block: FeedBlock, in session: SessionModel) -> String { "\(session.key)/\(block.id)" }

    static func toggle(_ block: FeedBlock, in session: SessionModel, scene: SceneModel) {
        let told: @MainActor (MessageReader.Notice) -> Void = { [weak scene] notice in scene?.toast(notice.text, error: notice.error) }
        guard MessageReader.shared.toggle(Spoken.passages(of: block), id: id(of: block, in: session), preferences: scene.app.preferences.readAloud, host: MessageReader.Host(api: session.api), told: told) else {
            scene.toast("Can’t read aloud while you’re dictating", error: true)
            return
        }
        Haptics.tap()
    }

    static func action(_ block: FeedBlock, in session: SessionModel, scene: SceneModel) -> UIAction {
        let reading = MessageReader.shared.reading == id(of: block, in: session)
        return UIAction(title: reading ? "Stop Reading" : "Read Aloud", image: UIImage(systemName: reading ? "stop.fill" : "speaker.wave.2")) { _ in
            toggle(block, in: session, scene: scene)
        }
    }
}

/// What a brief tap on a message offers, in UIKit's edit menu where the finger was
/// (`TranscriptController`): all of it copied, quoted in your reply, a link to it. The same
/// actions as a long press, without the press.
enum MessageActions {
    @MainActor
    static func menu(for block: FeedBlock, session: SessionModel, scene: SceneModel) -> [UIMenuElement] {
        guard block.isUser || block.isAgent else { return [] }
        let place = Place(.session(session.key), message: block.seq)
        var items: [UIMenuElement] = []
        if block.hasText {
            items.append(UIAction(title: "Copy", image: UIImage(systemName: "doc.on.doc")) { _ in
                scene.copy(block.text, say: "the message")
            })
        }
        if session.hostReadsAloud, Spoken.hasWords(block) { items.append(ReadAloud.action(block, in: session, scene: scene)) }
        if session.isLive, block.hasText {
            if block.isAgent {
                items.append(UIAction(title: "Quote in Reply", image: UIImage(systemName: "text.quote")) { _ in
                    session.composer.addSnippet(kind: .quote, body: block.text)
                    scene.requestFocus(.composer(session.key))
                    Haptics.tap()
                })
                items.append(reactions(to: block.text, session: session))
            } else {
                items.append(UIAction(title: "Quote in Reply", image: UIImage(systemName: "text.quote")) { _ in
                    session.composer.quoteOwn(block.text)
                    scene.requestFocus(.composer(session.key))
                    Haptics.tap()
                })
                items.append(UIAction(title: "Edit & Send Again", image: UIImage(systemName: "pencil")) { _ in
                    session.composer.addSnippet(kind: .reuse, body: block.text)
                    Haptics.tap()
                })
            }
        }
        items.append(UIAction(title: "Copy Link", image: UIImage(systemName: "link")) { _ in scene.copyLink(to: place) })
        items.append(UIAction(title: "Share Link…", image: UIImage(systemName: "square.and.arrow.up")) { _ in scene.shareLink(to: place) })
        return items
    }

    /// The reactions to `text` (VIEW-5), as a swipe left on a block offers them: one picked is
    /// sent at once, the text quoted over it.
    @MainActor
    static func reactions(to text: String, session: SessionModel) -> UIMenu {
        UIMenu(title: "React", image: UIImage(systemName: "face.smiling"), children: Reaction.all.map { reaction in
            UIAction(title: reaction.words) { _ in
                if session.composer.react(to: text, with: reaction, working: session.working) { Haptics.tap() }
            }
        })
    }
}
