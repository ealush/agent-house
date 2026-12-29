import OSLog
import SwiftUI

/// What a waiting agent asks, the same everywhere: what it wants, the command (with its own
/// description) or its question, and the screen text only on request.
struct AskSummaryView: View {
    let parts: AskParts
    var showTerminalText = true
    /// To the session's terminal, for a request that isn't whole here.
    var terminal: (() -> Void)?
    /// It stands over that terminal: what's missing is right above it.
    var overTerminal = false
    @Environment(\.theme) private var theme
    @State private var showRaw = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                RequestMark().modifier(BeginsRequest(on: parts.command == nil && parts.approves == nil))
                Group {
                    if let title = parts.title { AskWords.text(title.question, theme, style: .callout, links: true) } else { Text(parts.kind) }
                }
                .foregroundStyle(theme.text).fixedSize(horizontal: false, vertical: true)
            }
            .font(.ah(MacCheck.on ? .body : .callout).weight(.semibold))
            if let lead = parts.title?.lead {
                AskWords.text(lead, theme, style: .callout, links: true).font(.ah(.callout)).foregroundStyle(theme.text)
                    .fixedSize(horizontal: false, vertical: true)
            }
            // A screen in front of the prompt is read whole: its words are the instructions.
            if let gate = parts.gate {
                // Why a folder you know asks again.
                if gate.another == true { Text(SetupWords.anotherCopy).font(.ah(.callout)).foregroundStyle(theme.text).fixedSize(horizontal: false, vertical: true) }
                GateTextView(lines: parts.gateLines, gate: gate)
            }
            if let description = parts.description {
                AskWords.text(description, theme, style: .footnote).font(.ah(.footnote)).foregroundStyle(theme.text2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if parts.cut { CutNote(unread: parts.unread, terminal: overTerminal ? nil : terminal, overTerminal: overTerminal) }
            // Last, right above the answers: what "Yes" runs.
            if let command = parts.command {
                CodeBlockView(code: "$ \(command)", tone: .command, whole: true).modifier(BeginsRequest())
            } else if let approves = parts.approves {
                CodeBlockView(code: approves, tone: .command, whole: true).modifier(BeginsRequest())
            }
            if !parts.review.isEmpty {
                ReviewList(items: parts.review)
            }
            if parts.title == nil, let question = parts.question {
                AskWords.text(question, theme, style: .callout, links: true).font(.ah(.callout).weight(.semibold)).foregroundStyle(theme.text)
            }
            if let says = parts.says {
                if says.contains("   ") {
                    // Laid out in columns: as it's drawn.
                    CodeBlockView(code: says, tone: .command, whole: true)
                } else {
                    Text(AskParts.keepingPaths(says)).font(.ah(.footnote)).foregroundStyle(theme.text2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            if showTerminalText, parts.says == nil, let context = parts.context, parts.command != nil || context != parts.question {
                DisclosureGroup("Show terminal text", isExpanded: $showRaw) {
                    CodeBlockView(code: context)
                }
                .font(.ah(.caption))
                .foregroundStyle(theme.muted)
            }
        }
    }
}

/// Said over a request whose beginning isn't on its screen, with the way to where it is.
private struct CutNote: View {
    let unread: Bool
    let terminal: (() -> Void)?
    let overTerminal: Bool
    @Environment(\.theme) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("\(unread ? "What it asks can’t be read from here." : "Part of this may be missing.") Read it \(overTerminal ? "above" : "in the terminal") before you answer.")
                .font(.ah(.callout)).foregroundStyle(theme.text)
                .fixedSize(horizontal: false, vertical: true)
            if let terminal {
                Button(action: terminal) {
                    // At the largest text it takes two lines: cut, it read "Open Ter…".
                    Label { Text("Open Terminal").fixedSize(horizontal: false, vertical: true) } icon: { Image(systemName: "apple.terminal") }
                        .font(.ah(.callout).weight(.semibold)).foregroundStyle(theme.text)
                        .frame(minHeight: MacCheck.on ? 28 : 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .ahHover()
            }
        }
    }
}

/// What answering needs: the waiting session's row, its host's API, and where to say how it went.
/// Light enough for every Inbox card (no transcript stream).
@MainActor
struct AskTarget {
    let row: SessionRow
    let api: APIClient
    let hub: HubStore
    let notify: (String, Bool) -> Void
    /// Where a session keeps its form, so a form drawn again keeps what's been picked.
    var forms: AskFormStore?
    /// Holds back a key pressed before the request was up (an Inbox card takes none).
    var gate: AnswerGate?
    /// Where its session is told that the request is in sight; none for an Inbox card, which no key answers from elsewhere.
    var sight: AskSight?
    /// The card's (`through`), which each press asks as it answers. Without one of its own it's shut to a first press.
    private(set) var door = AnswerDoor()
    /// What the card stands among (`EnvironmentValues.stands`).
    private var among = ""

    init(row: SessionRow, hub: HubStore, notify: @escaping (String, Bool) -> Void) {
        self.row = row
        self.hub = hub
        api = hub.client(forKey: row.key)
        self.notify = notify
    }

    init(session: SessionModel) {
        self.init(row: session.row!, hub: session.hub) { text, error in session.notify(text, tone: error ? .error : .info) }
        forms = session.askForms
        gate = session.answerGate
        sight = session.sight
    }

    /// Whether the key being pressed may answer this request.
    func keyAnswers() -> Bool {
        guard let gate else { return true }
        gate.asks(row.asking)
        return gate.takes()
    }

    /// The same for a key on the card itself, which may have been scrolled out of sight since it took the keyboard: then
    /// it comes back into it, and nothing is answered. A question's form has its own keys, and is picked in first.
    func keyAnswersInSight(yes: Bool) -> Bool {
        guard keyAnswers() else { return false }
        guard let sight, let ask = row.dto.ask, !AskParts.isForm(ask) else { return true }
        let verdict = sight.verdict(for: row.asked, yes: yes)
        if verdict == .calls { sight.call() }
        return verdict == .answers
    }

    /// Whether the press behind what happens now may answer: it came down after what's asked had stood for a moment.
    func takesPress() -> Bool { door.takes(asked, of: shown) }

    /// The request itself, for its door: what a session asks next after your answer stands there for longer.
    var shown: AskOnCard? { row.sessionAsk.map { AskOnCard(ask: $0, yours: hub.yours) } }

    func through(_ door: AnswerDoor, among: String = "") -> AskTarget {
        var target = self
        target.door = door
        target.among = among
        return target
    }

    /// What its card asks, answers and all: another one is another request to the door.
    var asked: String { row.asked + among }

    /// The answer on its way to this request, from here or anywhere else in the app.
    var answering: String? { hub.answering(row) }

    /// Sends an answer and says how it went, when there's something to say. True once the host took it.
    @discardableResult
    private func give(_ what: String, _ choice: String, last: Bool = true, _ send: () async throws -> Void) async -> Bool {
        gate?.answered()
        let outcome = await hub.answer(row.key, choice, prompt: row.dto.askId, last: last, send: send)
        // Felt here and nowhere else, so an answer is felt once: the press was only a press.
        if let worked = outcome.worked { worked ? Haptics.success() : Haptics.failure() }
        if let said = outcome.said(what) { notify(said.text, said.failed) }
        return outcome == .taken
    }

    /// What goes to a screen in front of the prompt, which may ask on: true once the host took it.
    @discardableResult
    private func run(_ what: String, _ body: () async throws -> Void) async -> Bool {
        gate?.answered()
        if let ask = row.sessionAsk { hub.yours.answered(ask) }
        do {
            try await body()
            hub.refresh(host: row.isLocal ? nil : row.host)
            return true
        } catch APIError.promptChanged {
            hub.resync()
            notify(AnswerOutcome.changedWords, false)
        } catch APIError.notWaiting {
            hub.resync()
            notify(AnswerOutcome.overWords, false)
        } catch {
            notify("Couldn’t \(what): \(APIError.wrap(error).message)", true)
        }
        Haptics.failure()
        return false
    }

    // `row` is the one the card was drawn from, so its `askId` is the request that was read,
    // whatever has come in since.

    /// Only for an answerable permission prompt; the host re-checks it's this one still showing.
    func answer(approve: Bool) async {
        let choice = approve ? "approve" : "deny"
        await give(choice, choice) { try await api.answer(row.uid, approve: approve, prompt: row.dto.askId) }
    }

    /// True once the host took it.
    func choose(_ option: AskDTO.ScreenOption) async -> Bool {
        await give("answer", option.key) { _ = try await api.choose(row.uid, key: option.key, prompt: row.dto.askId) }
    }

    /// What the screen in front of the prompt asks to have typed. True once the host took it.
    func answerGate(_ text: String) async -> Bool {
        await run("send that") { try await api.answerGate(row.uid, text: text) }
    }

    func gateBack() async {
        await run("go back") { try await api.gateBack(row.uid) }
    }

    /// Hands the host the address the browser stopped on. True once the host took it.
    func finishSignIn(_ address: String) async -> Bool {
        await run("finish the sign-in") { try await api.gateCallback(row.uid, address: address) }
    }

    func answerQuestions(_ answers: [QuestionAnswer]) async -> Bool {
        await give("answer", "questions") { try await api.answerQuestions(row.uid, answers, prompt: row.dto.askId) }
    }

    func answerDialog(question: String, answer: QuestionAnswer) async -> Bool {
        // A dialog asked a question at a time goes on to the next.
        let last = row.dto.ask?.dialog.map { $0.answered + 1 >= $0.total } ?? true
        return await give("answer", "question", last: last) { try await api.answerQuestion(row.uid, question: question, answer: answer, prompt: row.dto.askId) }
    }

    /// "Chat about this": no answer; the conversation goes on in words.
    func chatAbout(question: String?) async -> Bool {
        await give("open the chat", "chat") { try await api.chatAboutQuestions(row.uid, question: question, prompt: row.dto.askId) }
    }
}

/// Where the keyboard comes from and goes back to: the window's focus requests (`.ask(key)`
/// gives the panel the keyboard) and, on Esc, the input it came from.
@MainActor
struct AskKeyboard {
    let scene: SceneModel
    let key: String
    /// Esc: back to the composer (GUI) or the terminal.
    let leave: SceneModel.FocusTarget

    /// The keys that approve and deny from anywhere in the window (Approve and Deny's own
    /// commands), shown on the buttons when a keyboard is attached and this is the session
    /// they'd answer: the focused one.
    @MainActor
    var answerHints: (approve: Chord?, deny: Chord?)? {
        guard scene.hardwareKeyboard, scene.workspace.focusedKey == key else { return nil }
        let bindings = scene.app.keyBindings
        return (bindings.hint("approve"), bindings.hint("deny"))
    }
}

/// The panel's keyboard: whether it has it, and what the choices on show do with a key.
/// A UIKit responder holds the keyboard (as the composer and terminal do), so a hardware
/// keyboard reaches the choices on iPhone and iPad alike.
@MainActor
@Observable
final class AskKeyInput {
    private(set) var focused = false
    /// Bumped to take the keyboard.
    private(set) var wanted = 0
    /// The choices on show: true when they used the key.
    @ObservationIgnored var handle: ((AskKey) -> Bool)?
    /// Whether the key being pressed was pressed for the request on show (`AnswerGate`).
    @ObservationIgnored var takes: () -> Bool = { true }

    /// A key for the choices: one that would answer only when it was pressed for this request.
    func press(_ key: AskKey) {
        if key.answers, !takes() { return }
        _ = handle?(key)
    }

    /// The newest choices to register: a form on its way out (the question just answered)
    /// can still update while the next one is on show, and must not take the keys back.
    @ObservationIgnored private(set) var newest = 0
    func register() -> Int {
        newest += 1
        return newest
    }

    func take() { wanted += 1 }
    func didChange(_ on: Bool) { focused = on }
}

/// Answering a waiting agent without its terminal (`apps/server/web/AskPanel.tsx`): its question
/// dialog as a form, a numbered picker as buttons, or Approve / Deny. Keyboard first: given
/// the keyboard (opening a waiting session, Reply), digits pick, arrows move, Space and
/// Return choose, Esc goes back to the input. The host re-checks the screen before typing
/// anything, so a stale tap never lands in a live agent.
struct AskPanelView: View {
    /// Which form it is: the request, and every row an answer can name by its number (the host's id
    /// doesn't cover a dialog's rows). Another one starts with nothing picked.
    static func form(_ askId: String?, _ questions: [(question: String, options: [String])]) -> String {
        AskParts.form(askId, questions)
    }

    private let given: AskTarget
    @State private var door = AnswerDoor()
    @Environment(\.stands) private var among
    /// Every answer on the card goes through its door.
    private var target: AskTarget { given.through(door, among: among) }
    var compact = false
    /// Over the terminal: how tall it can be. Its words scroll in that, and its answers are held at its foot.
    var room: CGFloat? = nil
    var keyboard: AskKeyboard? = nil
    var onReply: (() -> Void)? = nil
    var onUseTerminal: (() -> Void)? = nil
    @Environment(\.theme) private var theme
    @State private var keys = AskKeyInput()

    init(target: AskTarget, compact: Bool = false, room: CGFloat? = nil, keyboard: AskKeyboard? = nil, onReply: (() -> Void)? = nil, onUseTerminal: (() -> Void)? = nil) {
        given = target
        self.compact = compact
        self.room = room
        self.keyboard = keyboard
        self.onReply = onReply
        self.onUseTerminal = onUseTerminal
    }

    /// How tall the answers are, with the space round them.
    @State private var answersHeight: CGFloat = 0
    /// Where the command starts, from the card's top; nil without one.
    @State private var commandTop: CGFloat?
    /// The space over its first line, that line and the short fade under it; or a heading and a line about it.
    @ScaledMetric(relativeTo: .body) private var firstLine: CGFloat = 38
    @ScaledMetric(relativeTo: .body) private var firstWords: CGFloat = 72
    /// An answer. The space under it, where the next one shows, is all that fades.
    @ScaledMetric(relativeTo: .body) private var firstAnswer: CGFloat = 48

    /// Over the terminal the answers stand under the words, and the first of those stay in sight with them. With less
    /// room (a phone on its side, the keyboard up) the answers scroll there; with none for that it all scrolls as one,
    /// from the top, and no yes is in it.
    private var stands: AnswerRoom? {
        room.map { AnswerRoom(room: $0, beginning: commandTop.map { $0 + firstLine } ?? firstWords, answers: answersHeight, first: (MacCheck.on ? 32 : firstAnswer) + 28) }
    }

    var body: some View {
        let row = target.row
        if let ask = row.dto.ask, row.dto.status == .waiting {
            let parts = AskParts(ask, detail: row.dto.detail)
            VStack(alignment: .leading, spacing: 12) {
                let review = !parts.review.isEmpty
                let questions = review ? [] : (ask.questions ?? [])
                let dialog = !review && ask.kind == .choice && questions.isEmpty ? ask.dialog : nil
                if ask.kind == .choice, !questions.isEmpty {
                    let id = Self.form(row.dto.askId, questions.map { ($0.question, $0.options.map(\.label)) })
                    QuestionFormView(form: QuestionForm(questions: questions), progress: nil, keys: keys, takesPress: target.takesPress, edge: edge, leave: leave, chat: { await target.chatAbout(question: nil) }, terminal: onUseTerminal, kept: target.forms.map { ($0, id) }) { answers in
                        await target.answerQuestions(answers)
                    }
                    .modifier(BeginsRequest())
                    .modifier(CardScroll(on: room != nil, toTheFoot: true))
                    .id(id)
                } else if let dialog {
                    // Read off the screen, only the highlighted option's preview is known; the
                    // others still answer as a preview question does.
                    let options = dialog.previews == true ? dialog.options.map { AskDTO.Option(label: $0.label, description: $0.description, checked: $0.checked, preview: $0.preview ?? "") } : dialog.options
                    let id = "dialog\n" + Self.form(row.dto.askId, [(dialog.question, dialog.options.map(\.label))])
                    let question = AskDTO.Question(question: dialog.question, header: nil, multiSelect: dialog.multiSelect, options: options)
                    QuestionFormView(
                        form: QuestionForm(questions: [question], initial: [dialog.options.enumerated().compactMap { $0.element.checked == true ? $0.offset : nil }]),
                        progress: dialog.total > 1 ? "Question \(min(dialog.answered + 1, dialog.total)) of \(dialog.total)" : nil,
                        keys: keys,
                        takesPress: target.takesPress,
                        edge: edge,
                        leave: leave,
                        chat: { await target.chatAbout(question: dialog.question) },
                        terminal: onUseTerminal,
                        kept: target.forms.map { ($0, id) }
                    ) { answers in
                        guard let answer = answers.first else { return false }
                        return await target.answerDialog(question: dialog.question, answer: answer)
                    }
                    .modifier(BeginsRequest())
                    .modifier(CardScroll(on: room != nil, toTheFoot: true))
                    .id(id)
                } else if compact {
                    answers(ask, row: row)
                } else {
                    // A question speaks for itself: its form starts with it.
                    // With a command, nothing comes between it and the answers: the terminal's own text is
                    // in the terminal, under More ways to answer.
                    let stands = self.stands
                    let asOne = stands?.yes == false
                    // Its height is told from inside, as tall as it would be: 12 over it and 16 under it.
                    let under: CGFloat? = stands?.under.flatMap { $0 < Double(answersHeight) ? CGFloat($0) - 28 : nil }
                    // Another request starts at its beginning, wherever the last one was scrolled to.
                    let request = row.dto.askId ?? ask.text
                    // So does one that's called for (`AskSight`), where it scrolls in its card.
                    let shown = "\(room == nil ? 0 : target.sight?.calls ?? 0) \(request)"
                    VStack(alignment: .leading, spacing: 12) {
                        AskSummaryView(parts: parts, showTerminalText: parts.command == nil || onUseTerminal == nil, terminal: onUseTerminal, overTerminal: room != nil)
                        if asOne {
                            if withholds(ask, row: row) {
                                Text("There’s too little room here for this and a Yes to it. Read it in the terminal and answer there, or make more room.")
                                    .font(.ah(.callout)).foregroundStyle(theme.text)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            answers(ask, row: row, yes: false)
                        }
                    }
                    .modifier(CardScroll(on: room != nil, toTheFoot: asOne, fade: CGFloat(stands?.fade ?? 24)) { commandTop = $0 })
                    .id(shown)
                    if !asOne {
                        answers(ask, row: row)
                            .modifier(CardScroll(on: under != nil, toTheFoot: true, fade: 16))
                            .frame(height: under)
                            .id(request)
                    }
                }
            }
            .environment(\.requestInSight, target.sight.map { RequestInSight(sight: $0, request: row.asked, among: among, door: door, yes: stands?.yes ?? true) })
            .settles(as: target.asked, by: door, of: target.shown)
            // Its answers' column is narrower than the card on a Mac: the card keeps its width.
            .frame(maxWidth: MacCheck.on ? .infinity : nil, alignment: .leading)
            .padding(compact ? 0 : 16)
            .background {
                // The request count goes in as a value, so a new one always reaches the view.
                if keyboard != nil { AskKeyCatcher(keys: keys, wanted: keys.wanted) }
            }
            .onAppear { target.gate?.shown() }
            #if DEBUG
            // `cmd:ask-key:down|up` in the debug route hook: the arrow keys' move, for a snapshot.
            .onReceive(NotificationCenter.default.publisher(for: Notification.Name("dev.ealush.ah.debug.askKey"))) { note in
                if keyboard != nil { keys.press((note.object as? String) == "up" ? .up : .down) }
            }
            #endif
            .onChange(of: target.asked, initial: true) { keys.takes = { [target] in target.keyAnswersInSight(yes: false) } }
            .environment(\.theme, compact ? theme : theme.inRequest)
            // The keyboard's place is a ring on the answer it's at, never one around the card.
            .modifier(OwnGround(on: !compact))
            .accessibilityElement(children: .contain)
            .accessibilityLabel("\(row.title) needs you")
            // The window asks for the answer controls: take the keyboard.
            .task(id: keyboard?.scene.focusRequest?.nonce) {
                guard let keyboard, let request = keyboard.scene.focusRequest, request.target == .ask(keyboard.key) else { return }
                keys.take()
            }
            .onChange(of: keys.focused) { _, on in
                guard let keyboard else { return }
                if on { keyboard.scene.didFocus(.ask(keyboard.key)) } else { keyboard.scene.didBlur(.ask(keyboard.key)) }
            }
            // Answered (or moved on) while it had the keyboard: back to where you'd type.
            // With a hardware keyboard only: on a touch screen that would put the on-screen
            // keyboard up after a tap, unasked.
            .onDisappear { if keys.focused, keyboard?.scene.hardwareKeyboard == true { leave() } }
        }
    }

    /// Whether there's a yes to leave out.
    private func withholds(_ ask: AskDTO, row: SessionRow) -> Bool {
        if let options = ask.options, !options.isEmpty { return options.contains { AskParts.permits($0.label) } }
        return ask.gate == nil && row.dto.answerable
    }

    /// What it takes, its answers and the way to more of them.
    private func answers(_ ask: AskDTO, row: SessionRow, yes: Bool = true) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            if let gate = ask.gate {
                GateActionsView(target: target, gate: gate)
            }
            if let options = ask.options, !options.isEmpty {
                ScreenChoicesView(target: target, options: options, keys: keys, showsKeys: keyboard?.scene.hardwareKeyboard == true, yes: yes, leave: leave)
                    .padding(.leading, edge)
                    // A new request starts with nothing picked, the same words or not.
                    .id((row.dto.askId ?? "") + ask.text + options.map(\.label).joined(separator: "\n"))
            } else if ask.gate == nil {
                ApproveDenyView(target: target, onReply: onReply, keys: keys, leave: leave, hints: keyboard?.answerHints, yes: yes)
                    .padding(.leading, edge)
                    .id((row.dto.askId ?? "") + ask.text)
            }
            if ask.gate?.back == true || onUseTerminal != nil {
                HStack(spacing: 16) {
                    if ask.gate?.back == true { GateBackButton(target: target).modifier(AskSecondaryAction()).takesSteadyTaps() }
                    if let onUseTerminal { MoreWaysToAnswer(terminal: onUseTerminal) }
                }
            }
        }
        .fixedSize(horizontal: false, vertical: room != nil)
        // 12 over them, 16 under them.
        .onGeometryChange(for: CGFloat.self) { $0.size.height + 28 } action: { if room != nil { answersHeight = $0 } }
    }

    /// In a Mac's Inbox what's asked and its answers start where the name does, right of the marks.
    private var edge: CGFloat { MacCheck.on && compact ? 32 : 0 }

    /// Esc from the answer controls: back to where you'd type.
    private var leave: () -> Void {
        { [keyboard] in
            guard let keyboard else { return }
            keyboard.scene.requestFocus(keyboard.leave)
        }
    }
}

/// What a card has no room for scrolls in it, from the first line. It goes out where it's cut, so it's seen that
/// there's more. It takes the card's own 16 round it, for the bands of its commands go from edge to edge.
private struct CardScroll: ViewModifier {
    let on: Bool
    /// Nothing stands under it on the card.
    let toTheFoot: Bool
    /// How far it goes out: over no answer and no first line that has to be read there (`AnswerRoom.fade`).
    var fade: CGFloat = 24
    /// Told where its first command starts.
    var command: (CGFloat?) -> Void = { _ in }
    @State private var cut = Cut()

    private struct Cut: Equatable {
        var above = false, below = false
    }

    func body(content: Content) -> some View {
        if on {
            ScrollView {
                content
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding([.horizontal, .top], 16)
                    .padding(.bottom, toTheFoot ? 16 : 0)
                    .drawsRequestBands(first: command)
            }
            .scrollBounceBehavior(.basedOnSize)
            .onScrollGeometryChange(for: Cut.self) { Cut(above: $0.contentOffset.y > 1, below: $0.contentOffset.y + $0.containerSize.height < $0.contentSize.height - 1) } action: { cut = $1 }
            .mask {
                VStack(spacing: 0) {
                    LinearGradient(colors: [cut.above ? .clear : .black, .black], startPoint: .top, endPoint: .bottom).frame(height: fade)
                    Color.black
                    LinearGradient(colors: [.black, cut.below ? .clear : .black], startPoint: .top, endPoint: .bottom).frame(height: fade)
                }
            }
            .padding([.horizontal, .top], -16)
            .padding(.bottom, toTheFoot ? -16 : 0)
        } else {
            content
        }
    }
}

/// What a card tells its session of its place on screen (`AskSight`).
struct RequestInSight {
    let sight: AskSight
    let request: String
    let among: String
    let door: AnswerDoor
    /// Whether a yes stands on it.
    let yes: Bool
}

extension EnvironmentValues {
    @Entry var requestInSight: RequestInSight?
}

/// Where the beginning of what a yes would run stands: the command's first line, or a request's own mark without one.
private struct BeginsRequest: ViewModifier {
    var on = true
    @Environment(\.requestInSight) private var told

    func body(content: Content) -> some View {
        content.background {
            if on, let told { RequestBeginning(told: told).accessibilityHidden(true) }
        }
    }
}

private struct RequestBeginning: UIViewRepresentable {
    let told: RequestInSight

    func makeUIView(context: Context) -> RequestBeginningView { RequestBeginningView() }

    func updateUIView(_ view: RequestBeginningView, context: Context) {
        view.sight = told.sight
        told.sight.stands(.init(request: told.request, among: told.among, door: told.door, yes: told.yes, begins: { [weak view] in view?.isInSight == true }), of: ObjectIdentifier(view))
    }

    static func dismantleUIView(_ view: RequestBeginningView, coordinator: ()) { view.sight?.left(ObjectIdentifier(view)) }
}

final class RequestBeginningView: UIView {
    weak var sight: AskSight?

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:)") }

    static func inside(_ view: UIView) -> RequestBeginningView? {
        if let view = view as? RequestBeginningView { return view }
        for child in view.subviews { if let found = inside(child) { return found } }
        return nil
    }

    /// Whether its first line is within everything that cuts it, and clear of what a page keeps for its bars. What lies
    /// over the page for a while (the palette that has just been used) doesn't count.
    var isInSight: Bool {
        guard let window, bounds.width > 0, bounds.height > 0 else { return false }
        let line = CGRect(x: bounds.minX, y: bounds.minY, width: min(bounds.width, 24), height: min(bounds.height, 20))
        var view: UIView = self
        while let above = view.superview {
            if view.isHidden || view.alpha < 0.01 { return false }
            if above.clipsToBounds || above is UIScrollView {
                let seen = (above as? UIScrollView).map { $0.bounds.inset(by: $0.adjustedContentInset) } ?? above.bounds
                // A line at the very edge, or a pixel over it, can be read.
                guard seen.insetBy(dx: -1, dy: -4).contains(convert(line, to: above)) else { return false }
            }
            view = above
        }
        return view === window && window.bounds.contains(convert(line, to: window))
    }
}

/// The panel on a card of its own; in the Inbox it's on the row's.
private struct OwnGround: ViewModifier {
    let on: Bool

    func body(content: Content) -> some View {
        if on { content.decisionGround() } else { content }
    }
}

private let keyboardLog = Logger(subsystem: "dev.ealush.ah.native", category: "keyboard")

/// The responder behind the panel that holds the keyboard for it. Keys the choices don't
/// use go on up the chain, so the window's shortcuts (⌘K, ⌘N…) still work from here.
private struct AskKeyCatcher: UIViewRepresentable {
    let keys: AskKeyInput
    let wanted: Int

    func makeUIView(context: Context) -> CatcherView {
        let view = CatcherView()
        view.keys = keys
        return view
    }

    func updateUIView(_ view: CatcherView, context: Context) {
        view.keys = keys
        if wanted != context.coordinator.handled {
            context.coordinator.handled = wanted
            DispatchQueue.main.async { view.claim() }
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    final class Coordinator {
        var handled = 0
    }

    final class CatcherView: UIView {
        weak var keys: AskKeyInput?

        override var canBecomeFirstResponder: Bool { true }

        override func becomeFirstResponder() -> Bool {
            let became = super.becomeFirstResponder()
            if became {
                heldAt = Date()
                keys?.didChange(true)
            }
            return became
        }

        override func resignFirstResponder() -> Bool {
            let resigned = super.resignFirstResponder()
            if resigned {
                keyboardLog.debug("ask panel lost the keyboard")
                keys?.didChange(false)
                // Lost while claiming: UIKit's focus engine moving to the sidebar, not someone
                // choosing a text box or terminal. Take it back.
                if Date() < claimUntil { DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self] in self?.attempt() } }
            }
            return resigned
        }

        /// Takes the keyboard, and keeps at it for a moment (`apps/server/web/Session.tsx`
        /// claimKeyboard): the panel may not be in its window yet, and a view settling around
        /// it can pull focus away once. It gives way only to a text input, which someone chose.
        private var claimUntil = Date.distantPast

        /// What had the keyboard when the claim began (the composer it takes over from).
        private weak var displaced: UIResponder?
        /// When the panel took the keyboard in this claim (nil until it has).
        private var heldAt: Date?

        func claim() {
            claimUntil = Date().addingTimeInterval(1.5)
            heldAt = nil
            displaced = UIResponder.current
            keyboardLog.debug("ask panel claims the keyboard from \(String(describing: self.displaced.map { type(of: $0) }), privacy: .public)")
            attempt()
        }

        private func attempt() {
            guard !isFirstResponder, Date() < claimUntil else { return }
            // A text box or terminal chosen since the claim began wins; so does the composer it
            // took over from, tapped again once the panel had the keyboard (straight away, that's
            // the view settling). Taken back each time, the keyboard went up and down until the
            // claim ran out.
            if let holder = UIResponder.current, holder !== self, holder is UITextInput,
               holder !== displaced || heldAt.map({ Date().timeIntervalSince($0) > 0.3 }) == true {
                keyboardLog.debug("ask panel gives way to \(String(describing: type(of: holder)), privacy: .public)")
                return
            }
            keyboardLog.debug("ask panel takes the keyboard (in window: \(self.window != nil, privacy: .public))")
            if window == nil || !becomeFirstResponder() {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self] in self?.attempt() }
            }
        }

        override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
            let rest = presses.filter { press in press.key.map { AskKey(KeyPress($0)) == nil } ?? true }
            if !rest.isEmpty { super.pressesEnded(rest, with: event) }
        }

        override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
            var rest = Set<UIPress>()
            for press in presses {
                // Every key the choices understand stays here, used or not: passed on, an
                // arrow would move the system's focus (to the sidebar) and a Space or Return
                // would then act on whatever it reached, another session included.
                if let key = press.key, let ask = AskKey(KeyPress(key)) {
                    keys?.press(ask)
                    continue
                }
                rest.insert(press)
            }
            if !rest.isEmpty { super.pressesBegan(rest, with: event) }
        }
    }
}

/// Hands the panel's keyboard to the choices on show. A UIKit view's update runs every time
/// they're built or rebuilt (where `onAppear` can be skipped); only the newest choices hold it.
private struct KeyHandler: UIViewRepresentable {
    let keys: AskKeyInput
    let handle: (AskKey) -> Bool

    func makeUIView(context: Context) -> UIView {
        context.coordinator.generation = keys.register()
        let view = UIView(frame: .zero)
        view.isUserInteractionEnabled = false
        view.isAccessibilityElement = false
        return view
    }

    func updateUIView(_ view: UIView, context: Context) {
        if context.coordinator.generation == keys.newest { keys.handle = handle }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    final class Coordinator {
        var generation = 0
    }
}

/// The question dialog's review: each question and what you answered.
private struct ReviewList: View {
    let items: [AskParts.Reviewed]
    @Environment(\.theme) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(items, id: \.self) { item in
                VStack(alignment: .leading, spacing: 2) {
                    AskWords.text(item.question, theme, style: .caption).font(.ah(.caption)).foregroundStyle(theme.muted)
                    AskWords.text(item.answer, theme, style: .callout).font(.ah(.callout).weight(.medium)).foregroundStyle(theme.text)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
            }
        }
    }
}

/// The ways to answer that aren't one of the answers, behind one quiet word: talking it over, and
/// the terminal.
private struct MoreWaysToAnswer: View {
    var chat: (() -> Void)? = nil
    var terminal: (() -> Void)? = nil
    @Environment(\.theme) private var theme
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        if chat != nil || terminal != nil {
            if MacCheck.on {
                menu.buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
                    .font(.ah(.caption)).foregroundStyle(theme.muted)
                    .accessibilityLabel("More ways to answer")
            } else {
                menu.modifier(AskSecondaryAction())
            }
        }
    }

    private var menu: some View {
        Menu {
            if let chat { Button("Chat About This", systemImage: "bubble.left.and.text.bubble.right", action: chat) }
            if let terminal { Button("Answer in Terminal", systemImage: "apple.terminal", action: terminal) }
        } label: {
            HStack(spacing: 6) {
                Text("More ways to answer").multilineTextAlignment(typeSize.isAccessibilitySize ? .leading : .center)
                Image(systemName: "chevron.down").font(MacCheck.on ? .system(size: 9, weight: .semibold) : .ah(.caption2).weight(.semibold)).accessibilityHidden(true)
            }
            .frame(height: MacCheck.on ? 28 : nil).contentShape(Rectangle())
        }
        .menuOrder(.fixed)
        .menuStyle(.button)
    }
}

/// Approve / Deny for a plain permission prompt (or Reply when it needs words). With the
/// keyboard: ←/→ move between them, Return chooses.
/// A row cursor the keyboard moves, and the row already sent. A reference, so the key
/// handler and the view always read and write the same one.
@MainActor
@Observable
final class RowCursor {
    /// Nothing until an arrow moves it: Space or Return right after a session opens must not
    /// approve the first row of a permission prompt nobody has read.
    var index: Int?
    var sent: String?

    func move(_ by: Int, among standing: [Int]) { index = AnswerRing.moved(index, by: by, among: standing) }
}

/// Approve / Deny for a plain permission prompt (or Reply when it needs words). With the
/// keyboard: ←/→ move between them, Return chooses.
struct ApproveDenyView: View {
    let target: AskTarget
    let onReply: (() -> Void)?
    let keys: AskKeyInput
    let leave: () -> Void
    /// Approve's and Deny's keys, on the buttons beside their names.
    var hints: (approve: Chord?, deny: Chord?)? = nil
    /// Whether a yes may stand here (`AnswerRoom`).
    var yes = true
    @Environment(\.theme) private var theme
    @State private var cursor = RowCursor()

    /// The answer on its way, from these buttons or the same request's somewhere else.
    private var sent: String? { cursor.sent ?? target.answering }

    var body: some View {
        let sent = sent
        HStack(spacing: AnswerLayout.apart) {
            if target.row.dto.answerable {
                if yes {
                    Button {
                        answer(true)
                    } label: {
                        HStack(spacing: 8) {
                            AnswerLabel("Approve", symbol: "checkmark", sending: sent == "approve", ink: theme.accentInk)
                            if let chord = hints?.approve { AnswerKeys(chord: chord) }
                        }
                        .fontWeight(.semibold)
                        .frame(maxWidth: .infinity)
                    }
                    .answer(look: .filled, ring: keys.focused && cursor.index == 0, centered: true)
                    .modifier(StepsBack(on: sent != nil && sent != "approve"))
                }
                Button(role: .destructive) {
                    answer(false)
                } label: {
                    HStack(spacing: 8) {
                        AnswerLabel("Deny", symbol: "xmark", sending: sent == "deny", ink: theme.text)
                        if let chord = hints?.deny { AnswerKeys(chord: chord) }
                    }
                    .frame(maxWidth: .infinity)
                }
                .answer(ring: keys.focused && cursor.index == 1, centered: true)
                .modifier(StepsBack(on: sent != nil && sent != "deny"))
            } else if let onReply {
                Button("Reply", action: onReply).answer(look: .filled, centered: true)
            }
        }
        .frame(maxWidth: AnswerLayout.column, alignment: .leading)
        .disabled(sent != nil)
        .background(KeyHandler(keys: keys) { [cursor, target, yes, onReply, leave] key in Self.key(key, cursor: cursor, target: target, yes: yes, onReply: onReply, leave: leave) })
    }

    private static func key(_ key: AskKey, cursor: RowCursor, target: AskTarget, yes: Bool, onReply: (() -> Void)?, leave: () -> Void) -> Bool {
        switch key {
        case .left, .up: cursor.index = yes ? 0 : 1
        case .right, .down: cursor.index = 1
        case .choose:
            if !target.row.dto.answerable {
                onReply?()
            } else if let index = cursor.index, yes || index != 0 {
                answer(index == 0, cursor: cursor, target: target)
            }
        case .leave: leave()
        default: return false
        }
        return true
    }

    private func answer(_ approve: Bool) { Self.answer(approve, cursor: cursor, target: target) }

    static func answer(_ approve: Bool, cursor: RowCursor, target: AskTarget) {
        guard cursor.sent == nil, target.takesPress() else { return }
        // Felt as pressed. Whether it worked is felt when the host has replied (`AskTarget.give`).
        if approve { Haptics.tap() } else { Haptics.threshold() }
        cursor.sent = approve ? "approve" : "deny"
        Task {
            await target.answer(approve: approve)
            // The next request, if one took its place, starts with nothing picked.
            cursor.index = nil
            cursor.sent = nil
        }
    }
}

/// Approve's or Deny's words behind its mark, whose place a spinner takes while it's on its way.
private struct AnswerLabel: View {
    let title: String
    let symbol: String
    let sending: Bool
    let ink: Color

    init(_ title: String, symbol: String, sending: Bool, ink: Color) {
        self.title = title
        self.symbol = symbol
        self.sending = sending
        self.ink = ink
    }

    var body: some View {
        Label {
            Text(title)
        } icon: {
            Image(systemName: symbol)
                .opacity(sending ? 0 : 1)
                .overlay { if sending { ProgressView().controlSize(.mini).tint(ink).accessibilityHidden(true) } }
        }
        .accessibilityValue(sending ? "Sending" : "")
    }
}

/// A key hint on Approve or Deny: its keycaps, with the Mac keyboard's glyph for a key the
/// shortcut table spells out (⌫, not "Backspace"), so it fits on the button.
private struct AnswerKeys: View {
    let chord: Chord

    var body: some View {
        Keycaps(parts: (chord.steps.first?.parts(mac: true) ?? []).map { $0 == "Backspace" ? "⌫" : $0 })
            .accessibilityLabel(chord.formatted(mac: true))
    }
}

/// One answer to a permission, which acts as soon as it's tapped. "Yes" is the filled one. Its key is
/// at the end when there's a keyboard, and the spinner takes that place while it's sent, so the
/// words never re-wrap or slide.
/// An answer that wasn't the one, while the one is on its way: which it was is seen at a glance.
struct StepsBack: ViewModifier {
    let on: Bool
    func body(content: Content) -> some View { content.opacity(on ? 0.4 : 1) }
}

struct ScreenChoiceRow: View {
    let label: String
    let description: String?
    /// The key that picks it; nil with no keyboard.
    let key: String?
    /// The filled one.
    let primary: Bool
    let sending: Bool
    @Environment(\.theme) private var theme
    @ScaledMetric(relativeTo: .caption) private var keycap: CGFloat = 22

    private var quiet: Color { primary ? theme.accentInk : theme.answer(\.quiet) }

    var body: some View {
        HStack(spacing: 10) {
            // Every choice reads in full, even with the keyboard up: the transcript gives way.
            VStack(alignment: .leading, spacing: 2) {
                AskWords.text(AskParts.choiceLabel(label), theme, film: primary ? theme.answer(\.filledPressed) : nil).fontWeight(primary ? .semibold : .regular)
                if let description { AskWords.text(description, theme, film: primary ? theme.answer(\.filledPressed) : nil, style: .footnote).font(.ah(.footnote)).foregroundStyle(quiet) }
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, minHeight: AnswerLayout.words(described: description != nil), alignment: .leading)
            Text(key ?? "")
                .font(.ahMono(.caption).weight(.semibold))
                .foregroundStyle(quiet)
                .opacity(sending ? 0 : 1)
                // Square at any text size: a fixed 22 points cut the digit at the largest. With no key it's the
                // spinner's place alone, which doesn't grow: the rest is the words'.
                .frame(minWidth: key == nil ? 22 : keycap, minHeight: key == nil ? 22 : keycap)
                .overlay {
                    if sending {
                        ProgressView().controlSize(.small).tint(primary ? theme.accentInk : theme.text).accessibilityHidden(true)
                    }
                }
                .accessibilityHidden(true)
        }
    }
}

/// A permission picker's rows as buttons; digits (or a row's own hotkey) pick, arrows move.
struct ScreenChoicesView: View {
    let target: AskTarget
    let options: [AskDTO.ScreenOption]
    let keys: AskKeyInput
    /// Whether the rows show their keys: there's a keyboard to press them on.
    var showsKeys = false
    /// Whether a yes may stand here (`AnswerRoom`): left out, its key answers nothing either.
    var yes = true
    let leave: () -> Void
    @State private var cursor = RowCursor()

    private var shown: [AskDTO.ScreenOption] { yes ? options : options.filter { !AskParts.permits($0.label) } }

    /// The filled answer: a leading "Yes" (or "Allow"…), which says do it. A picker that asks
    /// something else has none, so nothing in it looks like the way to go.
    private var primary: Int? {
        guard let first = shown.first, AskParts.approves(first.label) else { return nil }
        return 0
    }

    /// The answer on its way, from these rows or the same request's somewhere else.
    private var sent: String? { cursor.sent ?? target.answering }

    var body: some View {
        let sent = sent, ring = AnswerRing.on(cursor.index, among: Self.standing(shown, of: options))
        VStack(alignment: .leading, spacing: AnswerLayout.apart) {
            ForEach(Array(shown.enumerated()), id: \.element.key) { index, option in
                Button {
                    Self.pick(option, cursor: cursor, target: target)
                } label: {
                    ScreenChoiceRow(
                        label: option.label,
                        description: option.description,
                        key: showsKeys ? (option.key.hasPrefix("nav:") ? "\((options.firstIndex { $0.key == option.key } ?? index) + 1)" : option.key.uppercased()) : nil,
                        primary: index == primary,
                        sending: sent == option.key
                    )
                }
                .answer(look: index == primary ? .filled : .plain, ring: keys.focused && ring.map { options[$0].key } == option.key)
                .disabled(sent != nil)
                .modifier(StepsBack(on: sent != nil && sent != option.key))
            }
        }
        .frame(maxWidth: AnswerLayout.column, alignment: .leading)
        .background(KeyHandler(keys: keys) { [cursor, options, shown, target, leave] key in Self.key(key, cursor: cursor, options: options, shown: shown, target: target, leave: leave) })
    }

    private static func standing(_ shown: [AskDTO.ScreenOption], of options: [AskDTO.ScreenOption]) -> [Int] {
        options.indices.filter { index in shown.contains { $0.key == options[index].key } }
    }

    /// `options`: all it has, which its numbers count; `shown`: those that stand here.
    private static func key(_ key: AskKey, cursor: RowCursor, options: [AskDTO.ScreenOption], shown: [AskDTO.ScreenOption], target: AskTarget, leave: () -> Void) -> Bool {
        func stands(_ option: AskDTO.ScreenOption) -> Bool { shown.contains { $0.key == option.key } }
        let standing = standing(shown, of: options)
        switch key {
        case .up: cursor.move(-1, among: standing)
        case .down: cursor.move(1, among: standing)
        case .choose:
            guard let index = AnswerRing.on(cursor.index, among: standing) else { return false }
            pick(options[index], cursor: cursor, target: target)
        case .leave: leave()
        case .digit(let n):
            // A row's own hotkey wins over its position ("(y)" on row 1).
            guard let hit = options.first(where: { $0.key == String(n) }) ?? options[safe: n - 1] else { return false }
            guard stands(hit) else { return true }
            pick(hit, cursor: cursor, target: target)
        case .letter(let l):
            guard let hit = options.first(where: { $0.key == l }) else { return false }
            guard stands(hit) else { return true }
            pick(hit, cursor: cursor, target: target)
        default: return false
        }
        return true
    }

    static func pick(_ option: AskDTO.ScreenOption, cursor: RowCursor, target: AskTarget) {
        guard cursor.sent == nil, target.takesPress() else { return }
        cursor.sent = option.key
        Haptics.selection()
        Task {
            // From a host that doesn't say which request it is, the same one still up a while later
            // means the key didn't take: another try then.
            if await target.choose(option), target.row.dto.askId == nil { try? await Task.sleep(for: .seconds(4)) }
            cursor.index = nil
            cursor.sent = nil
        }
    }
}

/// One question form's state: the answers so far, the keyboard's cursor, which "Something
/// else" rows are open, and whether it's been sent. A reference, so keys and taps change the
/// same one the view draws.
@MainActor
@Observable
final class QuestionFormModel {
    var form: QuestionForm
    /// Nothing until an arrow (or a pick) puts it somewhere.
    var cursor: QuestionForm.Spot?
    var otherOpen: Set<Int> = []
    var phase: Phase = .idle
    /// The typed-answer field that should take the keyboard (the view moves focus there).
    var typing: Int?
    /// True once the host took them.
    @ObservationIgnored let submit: ([QuestionAnswer]) async -> Bool

    enum Phase { case idle, sending, sent }

    init(form: QuestionForm, submit: @escaping ([QuestionAnswer]) async -> Bool) {
        self.form = form
        self.submit = submit
    }

    func key(_ key: AskKey, leave: () -> Void) -> Bool {
        guard phase == .idle else { return false }
        switch key {
        case .up: cursor = cursor.map { form.step($0, by: -1) } ?? form.spots.first
        case .down: cursor = cursor.map { form.step($0, by: 1) } ?? form.spots.first
        case .choose:
            guard let cursor else { return true }
            activate(cursor)
        case .submit: Task { await send() }
        case .leave: leave()
        case .digit(let digit):
            let qi = cursor.flatMap(QuestionForm.question(of:)) ?? form.firstOpen ?? form.questions.indices.last ?? 0
            let count = form.questions[qi].options.count
            if digit - 1 < count {
                cursor = .option(qi, digit - 1)
                choose(qi, digit - 1)
            } else if digit - 1 == count {
                openOther(qi)
            } else {
                return false
            }
        default: return false
        }
        return true
    }

    func activate(_ spot: QuestionForm.Spot) {
        switch spot {
        case .option(let qi, let oi): choose(qi, oi)
        case .other(let qi): openOther(qi)
        case .submit: Task { await send() }
        }
    }

    func choose(_ qi: Int, _ oi: Int) {
        otherOpen.remove(qi)
        Haptics.selection()
        if form.choose(qi, oi) {
            Task { await send() }
        } else if !form.questions[qi].multiSelect {
            // A single choice is answered: the cursor moves on, as the agent's dialog does.
            cursor = form.after(qi)
        }
    }

    func openOther(_ qi: Int) {
        otherOpen.insert(qi)
        form.setOther(qi, text: form.drafts[qi].text)
        cursor = .other(qi)
        typing = qi
    }

    /// Return in a typed answer: send when that's everything, else on to what's still open.
    /// True when the keyboard should go back to the rows.
    func typed(_ qi: Int) -> Bool {
        if form.complete && (form.instant || form.questions.count == 1) {
            Task { await send() }
            return false
        }
        cursor = form.after(qi)
        return true
    }

    /// The Answer button.
    func tapAnswer() {
        guard form.complete, phase == .idle else { return }
        Haptics.tap()
        Task { await send() }
    }

    func send() async {
        guard form.complete, phase == .idle else { return }
        phase = .sending
        phase = await submit(form.answers) ? .sent : .idle
    }
}

/// The agent's questions as one form. With the keyboard: digits pick in the question the
/// cursor is in, ↑/↓ move, Space and Return choose the row, ⌘Return answers.
struct QuestionFormView: View {
    @State private var model: QuestionFormModel
    let progress: String?
    let keys: AskKeyInput
    /// What its card's door says, asked by the press itself and not by what it sends: a form kept with the session
    /// outlives its card.
    let takesPress: () -> Bool
    /// Where the question and its answers start.
    let edge: CGFloat
    var leave: () -> Void = {}
    /// The dialog's "Chat about this": decline the questions and talk it over instead.
    var chat: (() async -> Bool)? = nil
    /// To the session's terminal, where there is one to go to.
    var terminal: (() -> Void)? = nil
    @Environment(\.theme) private var theme
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.dynamicTypeSize) private var typeSize
    @FocusState private var typing: Int?
    @FocusState private var noting: Int?
    @State private var chatting = false

    /// `kept`: the session's store and this form's identity there, so the form drawn again (a
    /// transcript row scrolled back to) has what was picked.
    init(form: QuestionForm, progress: String?, keys: AskKeyInput, takesPress: @escaping () -> Bool, edge: CGFloat = 0, leave: @escaping () -> Void = {}, chat: (() async -> Bool)? = nil, terminal: (() -> Void)? = nil, kept: (AskFormStore, String)? = nil, submit: @escaping ([QuestionAnswer]) async -> Bool) {
        let make = { QuestionFormModel(form: form, submit: submit) }
        _model = State(initialValue: kept.map { $0.0.model($0.1, make: make) } ?? make())
        self.progress = progress
        self.keys = keys
        self.takesPress = takesPress
        self.edge = edge
        self.leave = leave
        self.chat = chat
        self.terminal = terminal
    }

    /// From the answers to what isn't one: sending them, the other ways out.
    private static let apart: CGFloat = 14

    var body: some View {
        Group {
            if chatting {
                Label("Back to the conversation: say what you’d like instead.", systemImage: "bubble.left.and.text.bubble.right").font(.ah(.callout)).foregroundStyle(theme.muted)
            } else if model.phase == .sent {
                Label("Answer sent.", systemImage: "checkmark").font(.ah(.callout)).foregroundStyle(theme.muted)
            } else {
                VStack(alignment: .leading, spacing: Self.apart) {
                    if let progress { Text(progress).font(.ah(.caption).weight(.regular)).foregroundStyle(theme.muted).padding(.leading, edge).padding(.bottom, 4 - Self.apart) }
                    ForEach(Array(model.form.questions.enumerated()), id: \.offset) { qi, question in
                        VStack(alignment: .leading, spacing: 12) {
                            VStack(alignment: .leading, spacing: 2) {
                                if let header = question.header {
                                    AskWords.text(header, theme, style: .caption, breaksWords: true).font(.ah(.caption).weight(.regular)).foregroundStyle(theme.muted).onItsOwnSide(header)
                                }
                                // The whole question, however long: it's what you're answering.
                                ((RequestMark.among(theme) + AskWords.text(question.question, theme, style: MacCheck.on ? .body : .callout, links: true, breaksWords: true)).font(.ah(MacCheck.on ? .body : .callout).weight(.semibold)) + Text(question.multiSelect ? "  Pick any." : "").font(.ah(.caption)).foregroundStyle(theme.muted))
                                    .fixedSize(horizontal: false, vertical: true)
                                    .onItsOwnSide(question.question)
                            }
                            if question.hasPreviews {
                                previewed(qi, question)
                            } else {
                                VStack(alignment: .leading, spacing: AnswerLayout.apart) {
                                    ForEach(Array(question.options.enumerated()), id: \.offset) { oi, option in
                                        optionRow(qi, oi, option, multi: question.multiSelect)
                                    }
                                    otherRow(qi)
                                }
                                .frame(maxWidth: AnswerLayout.column, alignment: .leading)
                                // Under the question, whichever side it starts on.
                                .frame(maxWidth: .infinity, alignment: Bidi.firstStrong(question.question) == .rightToLeft ? .trailing : .leading)
                            }
                        }
                        .padding(.leading, edge)
                        // Two questions are two groups.
                        .padding(.top, qi > 0 ? 24 - Self.apart : 0)
                    }
                    // Beside each other, both break at the accessibility sizes.
                    (typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 16)) : AnyLayout(HStackLayout(spacing: 16))) {
                        if !model.form.instant {
                            Button {
                                if takesPress() { model.tapAnswer() }
                            } label: {
                                Text(model.phase == .sending ? "Sending…" : "Answer").fontWeight(.semibold).lineLimit(1)
                            }
                            .answer(look: model.form.complete ? .filled : .waiting, ring: keys.focused && model.cursor == .submit, centered: true)
                            .disabled(!model.form.complete || model.phase == .sending)
                            // ⌘Return, from a typed answer too, is a key: held back as the card's
                            // others are (`AnswerGate`). It has no size: hidden from accessibility, a
                            // second Answer over the middle of this one was still found there.
                            .background {
                                Button("Answer") { keys.press(.submit) }
                                    .keyboardShortcut(.return, modifiers: .command)
                                    .disabled(!model.form.complete || model.phase == .sending)
                                    .opacity(0)
                                    .frame(width: 0, height: 0)
                                    .allowsHitTesting(false)
                                    .accessibilityHidden(true)
                            }
                            .padding(.leading, edge)
                        }
                        MoreWaysToAnswer(chat: chat.map { chat in
                            {
                                // Declines the questions and goes back to the conversation.
                                guard takesPress() else { return }
                                Task {
                                    chatting = true
                                    chatting = await chat()
                                }
                            }
                        }, terminal: terminal)
                        .disabled(model.phase != .idle)
                        .padding(.leading, model.form.instant || typeSize.isAccessibilitySize ? edge : 0)
                    }
                }
            }
        }
        .background(KeyHandler(keys: keys) { [model, leave, takesPress] key in (key.answers && !takesPress()) || model.key(key, leave: leave) })
        .onChange(of: model.typing) { _, field in
            guard let field else { return }
            typing = field
            model.typing = nil
        }
    }

    /// The key that picks a row, at its end while the keyboard answers this form. Its room is
    /// always there, so the words don't re-wrap as it comes and goes; not at the accessibility
    /// sizes, where that room breaks a word.
    @ViewBuilder private func digit(_ n: Int) -> some View {
        if keys.focused || !typeSize.isAccessibilitySize {
            Text("\(n)")
                .font(.ahMono(.caption).weight(.semibold))
                .foregroundStyle(theme.answer(\.quiet))
                .opacity(keys.focused ? 1 : 0)
                .accessibilityHidden(true)
        }
    }

    private func optionRow(_ qi: Int, _ oi: Int, _ option: AskDTO.Option, multi: Bool) -> some View {
        let draft = model.form.drafts[qi]
        let on = draft.picked.contains(oi) && !(draft.other && !multi)
        return Button {
            if takesPress() { model.choose(qi, oi) }
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                // Only where you pick first and answer after: a lone question is answered by the press.
                if !model.form.instant {
                    Image(systemName: multi ? (on ? "checkmark.square.fill" : "square") : (on ? "largecircle.fill.circle" : "circle"))
                        .foregroundStyle(on ? theme.accent : theme.answer(\.strong))
                        .modifier(AnswerMark())
                }
                VStack(alignment: .leading, spacing: 2) {
                    AskWords.text(option.label, theme, breaksWords: true).onItsOwnSide(option.label)
                    if let d = option.description { AskWords.text(d, theme, style: .footnote, breaksWords: true).font(.ah(.footnote)).foregroundStyle(theme.answer(\.quiet)).onItsOwnSide(d) }
                }
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, minHeight: AnswerLayout.words(described: option.description != nil), alignment: .leading)
                digit(oi + 1)
            }
        }
        .answer(look: on ? .picked : .plain, ring: keys.focused && model.cursor == .option(qi, oi))
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    /// A question whose options carry previews: the options, the picked one's preview beside
    /// them (under them on a phone), and notes on the pick.
    @ViewBuilder
    private func previewed(_ qi: Int, _ question: AskDTO.Question) -> some View {
        let options = VStack(alignment: .leading, spacing: AnswerLayout.apart) {
            ForEach(Array(question.options.enumerated()), id: \.offset) { oi, option in
                optionRow(qi, oi, option, multi: false)
            }
        }
        let picked = model.form.drafts[qi].picked.first ?? question.options.firstIndex { $0.preview != nil } ?? 0
        let preview = VStack(alignment: .leading, spacing: 8) {
            PreviewBox(text: question.options[safe: picked]?.preview, label: question.options[safe: picked]?.label ?? "")
            TextField("Add notes on this design…", text: Binding(get: { model.form.drafts[qi].notes }, set: { model.form.setNotes(qi, $0) }))
                .textFieldStyle(.roundedBorder)
                .font(.ah(.callout))
                .focused($noting, equals: qi)
                .submitLabel(.done)
                .onSubmit { keys.take() }
                .accessibilityLabel("Notes on your pick for: \(question.question)")
        }
        if sizeClass == .regular {
            HStack(alignment: .top, spacing: 14) {
                options.frame(maxWidth: 260, alignment: .leading)
                preview
            }
        } else {
            VStack(alignment: .leading, spacing: 10) {
                options
                preview
            }
        }
    }

    @ViewBuilder
    private func otherRow(_ qi: Int) -> some View {
        if model.otherOpen.contains(qi) {
            (typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: AnswerLayout.apart)) : AnyLayout(HStackLayout(spacing: AnswerLayout.apart))) {
                AnswerField(hint: "Type your answer", empty: model.form.drafts[qi].text.isEmpty, focus: { typing = qi }) {
                    TextField("Type your answer", text: Binding(get: { model.form.drafts[qi].text }, set: { model.form.setOther(qi, text: $0.replacingOccurrences(of: "\n", with: " ")) }), prompt: Text(verbatim: ""))
                        .focused($typing, equals: qi)
                        .submitLabel(model.form.complete ? .send : .next)
                        .onSubmit { if takesPress(), model.typed(qi) { keys.take() } }
                        .accessibilityLabel("Your answer to: \(model.form.questions[qi].question)")
                }
                // A form with more to it has its own Answer under everything.
                if model.form.instant, model.form.complete {
                    Button { if takesPress() { model.tapAnswer() } } label: { Text("Answer").fontWeight(.semibold).lineLimit(1).fixedSize() }
                        .answer(look: .filled, centered: true)
                        .disabled(model.phase == .sending)
                        .transition(.moves(.opacity))
                }
            }
            .animation(.moves(.snappy(duration: 0.18)), value: model.form.complete)
        } else {
            // One more choice, drawn as the others are: its own glyph where their circles are.
            Button { model.openOther(qi) } label: {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    if !model.form.instant { Image(systemName: "square.and.pencil").foregroundStyle(theme.answer(\.quiet)).modifier(AnswerMark()) }
                    Text("Something else…").frame(maxWidth: .infinity, alignment: .leading)
                    digit(model.form.questions[qi].options.count + 1)
                }
            }
            .answer(ring: keys.focused && model.cursor == .other(qi))
        }
    }
}

/// An option's preview as Claude Code draws it: monospaced, in a box, scrolling sideways
/// rather than wrapping a mockup.
private struct PreviewBox: View {
    let text: String?
    let label: String
    @Environment(\.theme) private var theme

    var body: some View {
        Group {
            if let text, !text.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    Text(text)
                        .font(.ahMono(.footnote))
                        .foregroundStyle(theme.text)
                        .fixedSize()
                        .textSelection(.enabled)
                        .padding(12)
                }
            } else {
                // A dialog read off the screen only shows the highlighted option's preview.
                Text("\(label)’s preview shows in the terminal when it’s highlighted.")
                    .font(.ah(.caption))
                    .foregroundStyle(theme.muted)
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(theme.sunken, in: RoundedRectangle(cornerRadius: Corner.code, style: .continuous))
        .accessibilityElement(children: .combine)
        .accessibilityLabel(text.flatMap { $0.isEmpty ? nil : "Preview of \(label): \($0)" } ?? "No preview of \(label) here")
    }
}

/// The ways out of a question that aren't an answer (talk it over, the terminal): one quiet
/// style, so neither reads as disabled or as the answer itself.
struct AskSecondaryAction: ViewModifier {
    @Environment(\.theme) private var theme
    func body(content: Content) -> some View {
        content
            .labelStyle(AskActionLabel())
            .font(.ah(.footnote).weight(.regular))
            .foregroundStyle(theme.text2)
            .buttonStyle(.borderless)
            .tint(theme.text2)
            .frame(minHeight: InboxView.answerRow)
            .contentShape(Rectangle())
            // A finger's height round one small line stood 40 from the answers and 38 from the card's
            // edge: it keeps the reach, and takes the card's own room for it.
            .padding(.top, MacCheck.on ? 0 : -10)
            .padding(.bottom, MacCheck.on ? 0 : -13)
    }
}

/// The column every glyph in a question sits in (choices' circles, Something else's pencil, the other
/// actions' icons), so their words start on one line. Both grow with the text, up to twice their size.
private struct AnswerMark: ViewModifier {
    func body(content: Content) -> some View { content.modifier(Column()).dynamicTypeSize(...DynamicTypeSize.accessibility2) }

    private struct Column: ViewModifier {
        @ScaledMetric(relativeTo: .body) private var width: CGFloat = 20
        func body(content: Content) -> some View { content.frame(width: max(20, width)) }
    }
}

private struct AskActionLabel: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 10) {
            configuration.icon.modifier(AnswerMark())
            configuration.title
        }
    }
}

/// What a waiting session asks, as the conversation's last row, just above the composer: it
/// scrolls with the page like the rest of the conversation.
struct AskRow: View {
    let session: SessionModel
    let scene: SceneModel

    static func shows(_ session: SessionModel) -> Bool { session.waiting && session.row?.dto.ask != nil }

    var body: some View {
        if Self.shows(session) {
            AskPanelView(target: AskTarget(session: session), keyboard: AskKeyboard(scene: scene, key: session.key, leave: .composer(session.key)), onReply: { scene.requestFocus(.composer(session.key)) }, onUseTerminal: { scene.setSurface(.terminal, for: session.key) })
                .environment(\.stands, session.questionCards.map(\.runId).joined(separator: " "))
        }
    }
}
