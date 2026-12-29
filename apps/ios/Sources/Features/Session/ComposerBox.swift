import SwiftUI

/// Whose box a composer is: a live session's, or New session's before there is one. Every box
/// is the one view (`ComposerBox`, its text `ComposerTextField`), with the same chips, pasting,
/// suggestions, dictation and attachments; this is only what differs between them: what Return
/// does, what the box says before anything's in it, and where it takes the keyboard from.
@MainActor
enum ComposerRole {
    /// A live session's box: on its own screen, or a Chief's on its Space's home.
    case session(SessionModel)
    /// New session's: no session yet. Return starts it, with what's in the box or without.
    case newSession(NewSessionDraft, start: () -> Void)
    /// A message with no session's box behind it: Review's to the agent, its question to the
    /// reviewer. What Send does is its own.
    case message(ComposerMessage)

    var session: SessionModel? {
        if case .session(let session) = self { return session }
        return nil
    }

    var focusTarget: SceneModel.FocusTarget {
        switch self {
        case .session(let session): .composer(session.key)
        case .newSession: .composer(SceneModel.newSessionKey)
        case .message(let message): .composer(message.identifier)
        }
    }

    /// For UI tests: a session's box is "composer" wherever it is.
    var identifier: String {
        switch self {
        case .session: "composer"
        case .newSession: "new-session-message"
        case .message(let message): message.identifier
        }
    }

    /// Commands, not messages: a shell's box, or New session's starting one.
    var isShell: Bool {
        switch self {
        case .session(let session): session.composer.isShell
        case .newSession(let draft, _): draft.preset?.isShell == true
        case .message: false
        }
    }

    /// Dictation into the box; none for a shell's, whose box takes commands.
    var dictation: DictationModel? {
        switch self {
        case .session(let session): session.isShell ? nil : session.dictation
        case .newSession(let draft, _): draft.dictates
        case .message(let message): message.dictation
        }
    }

    /// Pictures and files go in: a session's, a shell's too (their paths in the command), and
    /// New session's unless it starts a shell (a first command takes none).
    var takesFiles: Bool {
        switch self {
        case .session(let session): session.reach.files
        case .newSession(let draft, _): draft.attached != nil
        case .message(let message): message.takesFiles
        }
    }

    /// Why files don't go in, where they would otherwise: on a joined machine the host can't
    /// send them to.
    var noFiles: String? {
        switch self {
        case .session(let session): session.reach.noFiles
        case .newSession(let draft, _): draft.noFiles
        case .message: nil
        }
    }

    /// The box takes typing: New session's not while it starts.
    var editable: Bool {
        switch self {
        case .session: true
        case .newSession(let draft, _): draft.phase == .ready
        case .message(let message): !message.busy
        }
    }

    /// A session at work: the box's light says so (New session's while it starts).
    var working: Bool {
        switch self {
        case .session(let session): session.working && !session.isShell
        case .newSession(let draft, _): draft.phase == .starting
        case .message(let message): message.busy
        }
    }

    var accessibilityLabel: String {
        switch self {
        case .session: isShell ? "Command" : "Message"
        case .newSession: isShell ? "First command" : "Message"
        case .message: "Message"
        }
    }

    /// What Send does here, with something in the box: Return, and words said into an empty
    /// box once they're in (where the box has no Send of its own to do it, `sendDictated`).
    func send(_ composer: ComposerModel) {
        switch self {
        case .session(let session):
            composer.submit(working: session.working)
        case .newSession(let draft, let start):
            // Left to the box, Return went on to the sidebar's list, which opened its first
            // session instead.
            if draft.canStart { start() }
        case .message(let message):
            if !composer.isEmpty, !message.busy { message.send() }
        }
    }

    func notify(_ text: String, in scene: SceneModel) {
        if let session { session.notify(text) } else { scene.toast(text) }
    }
}

/// What a message box with no session behind it is (`ComposerRole.message`): Review's message to
/// the agent, its question to the reviewer.
struct ComposerMessage {
    /// For UI tests, and the box's name in focus requests.
    let identifier: String
    let placeholder: String
    var dictation: DictationModel? = nil
    /// Files go in (to a host that takes them with the message).
    var takesFiles = false
    /// Sending: the box waits, its light on.
    var busy = false
    /// Return, with a keyboard: what Send does.
    let send: () -> Void
}

/// A composer's box, wherever there's one: a session's (`ComposerView`), a Chief's on its Space's
/// home (`ChiefComposer`), New session's (`NewSessionScreen`), and Review's (to the agent, to the
/// reviewer). One glass field, the same in
/// each: what's attached and the chips (a quoted message, a reused prompt, a long paste) above the
/// text, + (✕ while dictating) in its leading corner, the microphone and the role's Send in its
/// trailing one, dictation's waves along its foot; / @ # suggestions as you type, a long paste
/// made a chip, pasted and dropped files attached. Only what Send does is the role's (`action`).
struct ComposerBox<Action: View>: View {
    @Bindable var composer: ComposerModel
    let role: ComposerRole
    let scene: SceneModel
    /// The most the text may take (the room the conversation has); past it, it scrolls inside.
    /// Nil: no taller than the box is offered (New session's, whose stage gives way above it).
    var maxTextHeight: CGFloat? = .infinity
    /// The + menu offers ↑'s Previous Message.
    var recall = false
    /// Whom it says it messages, where no session round it does (a Chief's, on its Space's page).
    var whom: String? = nil
    /// Opens the message in a larger editor once it's outgrown the box.
    var expand: (() -> Void)? = nil
    /// What the message goes out with, before the microphone (the Mac's: elsewhere it's over the box).
    var options: AnyView? = nil
    /// What Send does once words said into an empty box are in (a session's, which flies them
    /// up into the conversation); nil, the role's (`ComposerRole.send`).
    var sendDictated: (@MainActor () -> Void)? = nil
    /// Just before dictation starts listening (a session's box folds its settings away).
    var willDictate: () -> Void = {}
    /// Changed for each ask for the keyboard, where the box is asked directly (New session's).
    var keyboardAsk: Int? = nil
    /// While what was said is written down, the ring is around the microphone: a box whose Send
    /// is elsewhere (a sheet's bar) has nothing else to put it on.
    var micRings = false
    /// A request is up over it, which needs the room more (`folded`).
    var givesWay = false
    /// The / and @ suggestions are up over it, with less than two rows' room (`folded`).
    var givesWayToList = false
    /// Send says in words what it does, which leaves a phone's box no room beside them: the message has a line of its own.
    var sendSays = false
    /// Told where the words start, from the box's leading edge, and again when that changes: a line
    /// over the box stands over them.
    var wordsStart: ((CGFloat) -> Void)? = nil
    /// Told when its text takes the keyboard, and when it lets it go.
    var writes: ((Bool) -> Void)? = nil
    /// Send, or what's in its place (Queue, Run, Stop, Start): the role's, beside the microphone.
    @ViewBuilder var action: () -> Action
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The round controls and the box's corner grow with the text, as the system's own do: at
    /// the largest sizes a fixed + sat small beside a box twice its height.
    @ScaledMetric(relativeTo: .body) private var control: CGFloat = ComposerSize.control
    /// The box at rest, a line of text in it: a touch taller than the controls in its corners,
    /// which it centres. As tall as them, it read as a thin strip under the conversation.
    @ScaledMetric(relativeTo: .body) private var least: CGFloat = ComposerSize.box
    @ScaledMetric(relativeTo: .body) private var corner: CGFloat = ComposerSize.corner
    /// About a line of the text, by its size.
    @ScaledMetric(relativeTo: .body) private var line: CGFloat = 22
    /// How wide the box is, as laid out.
    @State private var width: CGFloat = 0
    /// Its text has the keyboard.
    @State private var typing = false
    /// The quote opened to edit.
    @State private var editingQuote: ComposerModel.Snippet?
    /// How wide Send (with the microphone) is in the box's corner: the text wraps short of it.
    @State private var sendSize = CGSize.zero
    /// How wide + is in the box's other corner: the text starts past it.
    @State private var attachSize = CGSize.zero
    /// How tall the box and the text in it are, as laid out: a box of one line centres what
    /// sits in its corners.
    @State private var boxHeight: CGFloat = 0
    @State private var textHeight: CGFloat = 0
    /// A file is being dragged over the box.
    @State private var dropTargeted = false
    @Namespace private var glass

    private var dictation: DictationModel? { role.dictation }
    /// Dictating: the box's foot is ✕, the waves and ✓, and the words go in above them.
    private var listening: Bool { dictation?.showsWaves == true }
    /// Dictation is starting or listening: the box's corners are its controls (✕ and ✓).
    private var dictating: Bool { dictation?.isDictating == true }
    private var pending: Bool { dictation.map { DictationPending.shows($0) } == true }
    /// Dictating with words in the box: they sit over the row, not beside its controls.
    private var overRow: Bool { listening && (!composer.text.isEmpty || pending) }
    /// Between + and Send there's no room for words: a phone's box at the largest text sizes, whose
    /// controls grow with them. The words have a line of their own over the row then, the box's whole
    /// width. By the width and the text size alone, so nothing moves as Send comes and goes.
    private var narrow: Bool {
        let controls = control * (role.dictation == nil ? 2 : 3)
        // Narrower than one of them, it has no width of its own yet: measured then, it had the line too.
        return width > control && width - controls < line * (sendSays ? 20 : 4)
    }
    /// Where the words have a line of their own, an empty box under a request is that line alone, so the answers
    /// have the room. + and the microphone are back with the keyboard, a tap away.
    private var folded: Bool {
        // So is any box under suggestions with no room: + and Send are back once one is picked, or the / is gone.
        if givesWayToList, narrow, !dictating { return true }
        return givesWay && narrow && !typing && !dictating && !role.working && composer.isEmpty && composer.attachments.isEmpty && composer.snippets.isEmpty
    }
    private var ownLine: Bool { overRow || narrow && !listening && !folded }
    /// What's in the words' way at the line's start: + in its corner, or nothing on a line of their own.
    private var leadingRoom: CGFloat { narrow ? 4 : attachSize.width > 0 ? attachSize.width + 2 : 0 }
    /// Where the words start: the box's margin, the text view's own (`ComposerTextField`) and its line's.
    private var wordsEdge: CGFloat { 6 + 2 + leadingRoom + 5 }
    /// What the row under the words leaves of the height they may have, a line of them at the least.
    private var maxWords: CGFloat? { narrow ? maxTextHeight.map { max(line * 1.25 + 12, $0 - (least - 6)) } : maxTextHeight }
    /// Beside the words on their own line there's only the larger editor's button.
    private var expandRoom: CGFloat { outgrown && expand != nil ? 34 : 0 }
    /// What's in the box shows: New session's goes with the first message as it starts.
    private var showsContent: Bool { role.editable }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            // As tall as its tiles, always: a sideways scroll view takes whatever height it's
            // given, and with the bar short of room (a long queue, the keyboard up) the tiles
            // were squeezed to a sliver over + while the text spilled out under the box.
            if showsContent, !composer.attachments.isEmpty {
                AttachmentTiles(composer: composer) { removed in
                    scene.toast("Removed \(removed.name)", symbol: "paperclip")
                }
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 2)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("attachments")
            }
            if showsContent, composer.snippets.contains(where: { $0.kind != .quote }) {
                SnippetChips(composer: composer)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 2)
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("composer-snippets")
            }
            // The text wraps short of Send, which sits in the box's corner (as Messages has it):
            // beside it in a row, the box was measured at one width and laid out at another,
            // and a long message lost its first line.
            ComposerTextField(
                composer: composer, role: role, scene: scene,
                leadingRoom: leadingRoom,
                trailingRoom: narrow ? expandRoom : sendSize.width > 0 ? sendSize.width + 4 : 0,
                cornerHeight: ownLine || folded ? 0 : sendSize.height, maxHeight: maxWords, keyboardAsk: keyboardAsk,
                whom: whom,
                typing: { typing = $0; writes?($0) }, openQuote: { editingQuote = $0 }
            )
                .popover(item: $editingQuote, arrowEdge: .bottom) { quote in
                    SnippetEditorPopover(snippet: quote) { updated in
                        composer.updateSnippet(quote.id, body: updated)
                        editingQuote = nil
                    } onRemove: {
                        composer.removeSnippet(quote.id)
                        editingQuote = nil
                    }
                    .presentationCompactAdaptation(.popover)
                }
                // Dictating with nothing in it yet, the text is the row's height, unseen under
                // the waves (the placeholder gone): the box is the row alone, as tall as at rest.
                .frame(minHeight: folded ? nil : listening && !overRow ? least - 12 : control - 12)
                .opacity(listening && !overRow ? 0 : 1)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { textHeight = $0 }
            // Held to start: what you're saying now, under what's in, over the waves.
            if listening, pending, let dictation {
                DictationPending(dictation: dictation)
                    .padding(.leading, attachSize.width + 8)
                    .padding(.trailing, 8)
                    .transition(.moves(.opacity))
            }
            // The row the words stand over: ✕, the waves and ✓, or + and Send (in the corners, below).
            if ownLine { Color.clear.frame(height: least - 12).accessibilityHidden(true) }
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 6)
        .frame(minHeight: folded ? nil : least)
        // The box is as tall as what's in it: short of room, the bar grows up over the
        // conversation rather than the box shrinking under its own text and tiles. With no cap
        // of its own, as tall as it's offered at most.
        .fixedSize(horizontal: false, vertical: maxTextHeight != nil)
        .onGeometryChange(for: CGSize.self) { $0.size } action: { boxHeight = $0.height; width = $0.width }
        .onChange(of: wordsEdge, initial: true) { _, edge in wordsStart?(edge) }
        // While dictation listens, the box says so: waves the width of its foot, between ✕ and
        // ✓, in the one place from the tap on, the words going in above them.
        .overlay(alignment: .bottom) {
            if listening, let dictation {
                DictationWaves(levels: dictation.levels, count: dictation.levelCount, color: theme.accent)
                    .frame(height: 24)
                    .frame(height: least - 12)
                    .padding(.leading, 6 + attachSize.width + 8)
                    .padding(.trailing, 6 + sendSize.width + 8)
                    .padding(.bottom, 6)
                    .allowsHitTesting(false)
                    .transition(.moves(.opacity))
            }
        }
        .animation(DictationBoxLayout.motion(dictating: listening), value: listening)
        .animation(DictationBoxLayout.motion(dictating: listening), value: overRow)
        .overlay(alignment: .bottomLeading) {
            // While dictating, + is Cancel: the same size in the same place, so nothing moves.
            Group {
                if dictating, let dictation {
                    DictationCancel(dictation: dictation, composer: composer)
                } else if role.takesFiles {
                    AttachMenu(composer: composer, recall: recall, mentions: true).disabled(!role.editable)
                } else if let reason = role.noFiles {
                    AttachOff(reason: reason) { role.notify(reason, in: scene) }
                }
            }
            .onGeometryChange(for: CGSize.self) { $0.size } action: { attachSize = $0 }
            .padding(.horizontal, 6)
            .padding(.bottom, cornerInset(for: attachSize.height))
            .modifier(FoldedAway(on: folded))
        }
        .overlay(alignment: .topTrailing) { expandButton.padding(.top, 4).padding(.trailing, 6) }
        .overlay(alignment: .bottomTrailing) {
            // The microphone beside Send, in the same corner: alone there while the box is
            // empty, as Messages has it, and still there to add to a draft.
            HStack(spacing: ButtonGroup.corner) {
                if let options, role.editable, !dictating { options }
                if let dictation, role.editable {
                    DictationMic(dictation: dictation, composer: composer, ringsWhileWriting: micRings) {
                        // Its Send, for words said into an empty box and ended with ✓: once they're
                        // in, they go, even with the box (or the app) left by then.
                        dictation.boxSend = sendDictated ?? { [role, composer] in role.send(composer) }
                        willDictate()
                    }
                }
                action()
            }
            // As dictation moves on (it starts, ✓ or ✕ ends it, its words come in), the box takes
            // its new height in one step, and so does its corner: eased (Send coming back, ✓
            // going), it slid from where it sat in the old box, under the new one's foot, and back.
            .transaction(value: dictation?.phase) { $0.animation = nil }
            // Sent, the box is back to a line in one step: so is the corner (a long message's
            // Send fading out under the box, the microphone sliding back up to it).
            .transaction(value: composer.justSent) { $0.animation = nil }
            .onGeometryChange(for: CGSize.self) { $0.size } action: { sendSize = $0 }
            .animation(.moves(.snappy(duration: 0.22)), value: composer.isEmpty)
            .padding(.horizontal, 6)
            .padding(.bottom, cornerInset(for: sendSize.height))
            .modifier(FoldedAway(on: folded))
        }
        .ahGlass(in: RoundedRectangle(cornerRadius: corner, style: .continuous))
        .glassEffectID("field", in: glass)
        .overlay { ThinkingBorder(corner: corner, active: role.working) }
        // A file held over the box: the box says it will take it.
        .overlay {
            if dropTargeted {
                RoundedRectangle(cornerRadius: corner, style: .continuous).strokeBorder(theme.accent, lineWidth: 2)
                    .transition(.moves(.opacity))
            }
        }
        .animation(.fades(.snappy(duration: 0.15)), value: dropTargeted)
        .animation(.moves(.snappy(duration: 0.2)), value: outgrown)
        .onDrop(of: [.image, .fileURL, .item], isTargeted: $dropTargeted) { providers in
            guard role.takesFiles, role.editable else { return false }
            return AttachDrop.attach(providers, to: composer)
        }
        // What's typed brings up its / @ # suggestions, the first highlighted.
        .onChange(of: composer.text) { _, _ in
            if composer.suggestionIndex != 0 { composer.suggestionIndex = 0 }
            composer.updateSuggestions()
        }
        // The host's Voice settings, read as the box shows, so the first tap knows who hears it.
        .task(id: dictation.map(ObjectIdentifier.init)) { await dictation?.refresh() }
        .onChange(of: dictation?.last) { _, last in
            if last != nil {
                Haptics.selection()
                AccessibilityNotification.Announcement("Dictation added to the message").post()
            }
        }
        // Left while listening, what was said goes into the box; a start still waiting stops.
        .onDisappear {
            guard let dictation else { return }
            switch role {
            case .session:
                if dictation.isListening { Task { await dictation.finish(into: composer) } }
                // Still waiting to start (a permission prompt, a language's download): not after leaving.
                else if dictation.phase == .starting { Task { await dictation.cancel(in: composer) } }
            case .newSession, .message:
                // Its dictation goes with the screen: one that went wrong is put away too.
                dictation.close(into: composer)
            }
        }
    }

    /// How far up from the box's bottom edge something in a corner sits (Send, +), by its own
    /// height: centred on a line of text, so in a one-line box it's centred in the box, and in a
    /// longer one it's on the last line. A fixed inset left it low, since a line of body text
    /// with its insets is taller than the button plus twice the inset; measured against Send's,
    /// + rode high while Send was folded away to nothing. A box of one line, nothing above it,
    /// centres them in itself as it's really laid out: a line worked out from the font left them
    /// a point or two low.
    private func cornerInset(for height: CGFloat) -> CGFloat {
        // Dictating, the corners are the ends of the row along the box's foot, as tall as the
        // box at rest: they stay put as the words come in above. So too under words on their own line.
        if listening || narrow { return (least - height) / 2 }
        let lineHeight = AhType.uiFont(.body).lineHeight
        if boxHeight > 0, composer.attachments.isEmpty, composer.snippets.isEmpty, textHeight < lineHeight * 2 + 12 {
            return max(6, (boxHeight - height) / 2)
        }
        let line = max(control, lineHeight + 24)
        return max(6, ((line - height) / 2).rounded())
    }

    /// A message past the box's eight lines (it scrolls there) opens in a larger editor.
    private var outgrown: Bool {
        composer.text.count > 600 || composer.text.filter { $0 == "\n" }.count >= 7
    }

    @ViewBuilder
    private var expandButton: some View {
        if outgrown, let expand {
            Button(action: expand) {
                Image(systemName: "arrow.up.left.and.arrow.down.right")
                    .font(.ah(.caption2).weight(.semibold))
                    .foregroundStyle(theme.muted)
                    .frame(width: 24, height: 24)
                    .contentShape(Circle())
                    .ahHover(mac: Circle())
                    .touchTarget()
            }
            .buttonStyle(.plain)
            .transition(.moves(.opacity))
            .accessibilityLabel("Open the message in a larger editor")
        }
    }
}

/// A corner's controls while the box is a line of words: not seen, not tapped, not read out. They keep their size,
/// which the text's room is measured from.
private struct FoldedAway: ViewModifier {
    let on: Bool
    func body(content: Content) -> some View {
        content.opacity(on ? 0 : 1).allowsHitTesting(!on).accessibilityHidden(on)
    }
}
