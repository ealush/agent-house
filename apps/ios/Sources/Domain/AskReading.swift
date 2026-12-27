import Foundation

/// What a waiting agent asks, in parts, so every place that shows it (Inbox card, the
/// GUI's ask panel, the bar under the terminal, a notification) draws the same thing
/// (`apps/server/web/askView.ts`, `web/screenText.ts`). Never the raw screen as the message.
struct AskParts: Equatable, Sendable {
    /// What it wants, in words: "Wants to run a command", "Asked you".
    let kind: String
    let command: String?
    let description: String?
    let question: String?
    /// The rest of what the screen shows, for "Show terminal text".
    let context: String?
    /// What a yes approves when it isn't a command by itself: all the dialog says, as it's drawn.
    var approves: String?
    /// Its beginning isn't on the screen: only the terminal has all of it.
    var cut = false
    /// The host couldn't read it off the screen at all.
    var unread = false
    /// The question dialog's last step: each question and the answer given, to check before submitting.
    var review: [Reviewed] = []
    /// A screen in front of the agent's prompt (a sign-in, its trust question), and its words
    /// to show whole: they are the instructions. The terminal's own key hints are left out;
    /// the card has buttons for those.
    var gate: AskDTO.Gate?
    var gateLines: [String] = []

    struct Reviewed: Equatable, Sendable, Hashable {
        let question: String
        let answer: String
    }

    /// Claude's question dialog ends on a review ("Review your answers", then "● question" /
    /// "→ answer" pairs, then "Ready to submit your answers?"). Empty for anything else.
    static func reviewed(_ text: String) -> [Reviewed] {
        guard text.contains("Ready to submit your answers?") else { return [] }
        var out: [Reviewed] = []
        var question: String?
        for raw in text.split(separator: "\n") {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.hasPrefix("●") {
                question = line.dropFirst().trimmingCharacters(in: .whitespaces)
            } else if line.hasPrefix("→"), let q = question {
                out.append(Reviewed(question: q, answer: line.dropFirst().trimmingCharacters(in: .whitespaces)))
                question = nil
            }
        }
        return out
    }

    static func gateLabel(_ kind: String) -> String {
        switch kind {
        case "trust": return "Asks to trust this folder"
        case "signin": return "Needs you to sign in"
        default: return "Needs setting up"
        }
    }

    /// "Press esc to cancel", "↑↓ navigate  enter select", "(escape/ctrl+c to cancel)": keys
    /// the terminal takes, buttons on the card. "Enter the authorization code:" asks for
    /// something, so it stays (as `web/GateView.tsx` HINT).
    static func isTerminalHint(_ line: String) -> Bool {
        line.count < 90 && line.range(of: #"^\(?(press (enter|esc|[a-z])\b|enter (to )?(continue|confirm|select|save|submit|choose|validate|copy)\b|esc(ape)?\b|ctrl\+|[↑↓]|[a-z] copy\b|use up/down\b)"#, options: [.regularExpression, .caseInsensitive]) != nil
    }

    static func kindLabel(_ kind: AskDTO.Kind) -> String {
        switch kind {
        case .command: return "Wants to run a command"
        case .tool: return "Wants to use a tool"
        case .question: return "Asked a question"
        case .screen: return "Waiting for you"
        case .choice: return "Asked you"
        }
    }

    init(kind: String, command: String? = nil, description: String? = nil, question: String? = nil, context: String? = nil) {
        self.kind = kind
        self.command = command
        self.description = description
        self.question = question
        self.context = context
    }

    init(_ ask: AskDTO, detail: String? = nil) {
        if let gate = ask.gate {
            self.init(kind: Self.gateLabel(gate.kind))
            self.gate = gate
            gateLines = ScreenText.clean(ask.text).split(separator: "\n")
                .map { $0.trimmingCharacters(in: .whitespaces) }
                .filter { !$0.isEmpty && !Self.isTerminalHint($0) }
            return
        }
        let kind = Self.kindLabel(ask.kind)
        let text = ask.text
        // Codex asks at the top: a row of its command, or its reason, may end with a question mark too.
        let question = PermissionDialog.codexHeading(PermissionDialog.rows(text)) == nil ? ScreenText.questionLine(text) : PermissionDialog.codexQuestion
        // The question dialog's review, whatever reported it (a hook's ask still carries the
        // questions): what you answered, and whether to send it.
        let review = Self.reviewed(text)
        if !review.isEmpty, !(ask.options ?? []).isEmpty {
            self.init(kind: "Check your answers", question: "Ready to submit your answers?")
            self.review = review
            return
        }
        // Claude's plan mode, done planning: what's being approved is the plan (drawn above, in
        // the transcript), and the rows say how edits go from here.
        if (ask.options ?? []).contains(where: { $0.label.hasPrefix("No, keep planning") }) {
            self.init(kind: "Plan ready", question: "Start on this plan?")
            return
        }
        switch ask.kind {
        case .command, .tool:
            self.init(permission: ask, detail: detail, question: question)
        case .choice:
            let q = ask.dialog?.question ?? ask.questions?.first?.question ?? (text.isEmpty ? nil : text)
            self.init(kind: kind, question: q)
        case .screen where ask.cut == true || PermissionDialog(text, question: question).runs:
            // Read off the screen, a permission prompt still names its command under a
            // "Bash command" heading: show what you'd be approving, not just the question.
            self.init(permission: ask, detail: nil, question: question)
        default:
            let context = ScreenText.clean(text, dropping: question)
            self.init(kind: kind, question: question, context: context.isEmpty ? nil : context)
        }
    }

    /// A request to approve something: what a yes does is what the dialog on the screen says, whole.
    /// The hook's word for it (`detail`) may be another agent's, or one that finished long ago: it's
    /// taken only for the command the dialog shows, for its line breaks, or where an older host left
    /// off its end.
    private init(permission ask: AskDTO, detail: String?, question: String?) {
        let dialog = PermissionDialog(ask.text, question: question)
        let asked = question.flatMap { Self.isGeneric($0) ? nil : $0 }
        // As drawn: nothing here says which rows the window broke.
        let context = ask.text.contains("\n") ? ScreenText.unframed(ask.text).map { $0.trimmingCharacters(in: .whitespaces) }.joined(separator: "\n").trimmingCharacters(in: .newlines) : nil
        // Its beginning isn't on the screen: what's there is shown as that, never as a command.
        if ask.cut == true {
            self.init(kind: "Wants your permission", question: asked)
            cut = true
            approves = dialog.unread ? nil : dialog.whole
            if dialog.unread { self.unread = true }
            return
        }
        guard ask.kind != .tool || dialog.runs, !dialog.changes else {
            self.init(kind: Self.kindLabel(.tool), question: asked)
            approves = dialog.whole
            return
        }
        let read = dialog.command(hooked: detail.flatMap { $0.hasPrefix("$ ") ? String($0.dropFirst(2)).trimmingCharacters(in: .whitespacesAndNewlines) : nil }, maybeCut: ask.cut == nil)
        self.init(kind: Self.kindLabel(.command), command: read.command, description: read.about, question: asked, context: context)
    }

    /// The agent's question dialog, answered as a form: the form says the question itself.
    /// A screen choice as a button says it: without the terminal's key for it ("No, and tell
    /// Claude what to do differently (esc)"), which means nothing to a tap.
    static func choiceLabel(_ label: String) -> String {
        let trimmed = label.trimmingCharacters(in: .whitespaces)
        guard trimmed.hasSuffix(")"), let open = trimmed.lastIndex(of: "(") else { return trimmed }
        let hint = trimmed[trimmed.index(after: open)..<trimmed.index(before: trimmed.endIndex)].lowercased()
        let keys: Set<String> = ["esc", "escape", "tab", "enter", "return", "space"]
        let isKey = keys.contains(hint) || hint.hasPrefix("shift+") || hint.hasPrefix("ctrl+") || hint.hasPrefix("alt+") || hint.hasPrefix("cmd+")
        guard isKey else { return trimmed }
        let rest = trimmed[..<open].trimmingCharacters(in: .whitespaces)
        return rest.isEmpty ? trimmed : rest
    }

    /// A question with nothing beside it to read is the card's title itself: "Waiting for you" over it said the same
    /// thing twice, in the same weight. Asked in more than one sentence, the last is the title and what leads up
    /// to it goes under it, all of it.
    var title: (question: String, lead: String?)? {
        guard let question, command == nil, approves == nil, description == nil, !cut, gate == nil, review.isEmpty,
              [AskDTO.Kind.screen, .question, .choice].contains(where: { Self.kindLabel($0) == kind }) else { return nil }
        guard !question.contains("`"), let at = question.range(of: #"(?<=[.!?])\s+(?=\p{Lu}[^.!?]*\?$)|\s·\s(?=\p{Lu}[^.!?]*\?$)"#, options: .regularExpression) else { return (question, nil) }
        return (String(question[at.upperBound...]), question[..<at.lowerBound].replacingOccurrences(of: " · ", with: "\n"))
    }

    /// What the screen says besides its question, for one that isn't a command: what a yes allows, as often as not.
    /// It's shown whole over the answers, never only on request.
    var says: String? {
        guard command == nil, approves == nil, !cut, gate == nil, review.isEmpty, [Self.kindLabel(.screen), Self.kindLabel(.question)].contains(kind) else { return nil }
        return context
    }

    /// What's asked, in one line, where the request isn't open: the command, else the question,
    /// else what kind of thing it is.
    var line: String {
        if let command { return "Wants to run \(ScreenText.oneLine(command))" }
        if cut { return Self.cutLine }
        return question ?? kind
    }

    /// A request that doesn't fit its screen, in one line.
    static let cutLine = "Wants your permission: read it in the terminal"

    /// Whether an answer says go ahead, this once: the one a permission's card fills in. A "yes"
    /// that also grants what comes after ("don't ask again", "always", "auto-accept") isn't it:
    /// the button that stands out never gives more than was asked.
    static func approves(_ label: String) -> Bool {
        let words = choiceLabel(label).lowercased().replacingOccurrences(of: "’", with: "'")
        guard words.range(of: #"^(yes|allow|approve|proceed)\b"#, options: .regularExpression) != nil else { return false }
        return words.range(of: #"\b(always|auto|all)\b|don't ask|for this session"#, options: .regularExpression) == nil
    }

    /// Whether an answer lets it go ahead at all, once or for longer: a yes that mustn't stand where what it's to
    /// isn't in sight.
    static func permits(_ label: String) -> Bool {
        choiceLabel(label).lowercased().range(of: #"^(yes|allow|always|approve|proceed|accept|trust|run)\b"#, options: .regularExpression) != nil
    }

    /// The words alone, where code can't be drawn as code: without its ticks, a block on lines of its own.
    static func plain(_ words: String) -> String {
        var out = "", after = false
        for span in codeSpans(words) {
            if !out.isEmpty, span.block || after { out += "\n" }
            after = span.block
            out += span.words
        }
        return out
    }

    /// An agent's words in runs: the plain ones, and what stood in `backticks` or between two fences,
    /// without the ticks and a fence's language. `block`: from between fences, on lines of its own; the
    /// line breaks round it are its. A tick with no partner on its line stays what it is, and so does a
    /// fence with no end. As the web reads them (`web/codeSpans.ts`). `limit`: at most so many letters,
    /// never with half of a code run's ticks or of a link.
    static func codeSpans(_ text: String, limit: Int? = nil) -> [(words: String, code: Bool, block: Bool)] {
        var out: [(words: String, code: Bool, block: Bool)] = []
        var plain = text.startIndex
        for span in spans(text) {
            // Two blocks one after the other share the line break between them.
            if plain < span.whole.lowerBound { out.append((String(text[plain..<span.whole.lowerBound]), false, false)) }
            let inside = text[span.code]
            let bare = !span.block && inside.first == " " && inside.last == " " && inside.contains { $0 != " " } ? inside.dropFirst().dropLast() : inside
            out.append((String(bare), true, span.block))
            plain = span.whole.upperBound
        }
        if plain < text.endIndex { out.append((String(text[plain...]), false, false)) }
        guard let limit else { return out }
        var left = limit, kept: [(words: String, code: Bool, block: Bool)] = []
        for span in out {
            if span.words.count > left {
                let words = span.code ? span.words.prefix(left) : WordLinks.prefix(span.words, left, first: kept.isEmpty)
                if !words.isEmpty { kept.append((String(words), span.code, span.block)) }
                // One link and nothing else: whole, with nothing left out.
                if out.count > 1 || words.count < span.words.count { kept.append(("…", false, false)) }
                break
            }
            kept.append(span)
            left -= span.words.count
        }
        return kept
    }

    /// Whether that limit leaves something out.
    static func isCut(_ text: String, limit: Int) -> Bool {
        text.count > limit && codeSpans(text, limit: limit).map(\.words) != codeSpans(text).map(\.words)
    }

    /// Where code stands in a text, its ticks included, and the code within that. Read once from end to
    /// end, however many ticks an agent sends and however few of them close.
    private static func spans(_ text: String) -> [(whole: Range<String.Index>, code: Range<String.Index>, block: Bool)] {
        let bytes = text.utf8, tick = UInt8(ascii: "`"), space = UInt8(ascii: " "), newline = UInt8(ascii: "\n")
        let lines = bytes.split(separator: newline, omittingEmptySubsequences: false)
        /// How many ticks a line's fence has, three or more after spaces only, and whether nothing but
        /// spaces comes after them: one that can end a block. 0: no fence.
        let fences = lines.map { line -> (ticks: Int, bare: Bool) in
            let from = line.drop { $0 == space }, after = from.drop { $0 == tick }
            let ticks = from.count - after.count
            guard ticks >= 3, !after.contains(tick) else { return (0, false) }
            return (ticks, after.allSatisfy { $0 == space || $0 == 9 || $0 == 13 })
        }
        var out: [(whole: Range<String.Index>, code: Range<String.Index>, block: Bool)] = []
        // The shortest fence known to have no end further on: a longer one has none either.
        var unended = Int.max, at = 0
        while at < lines.count {
            let line = lines[at], fence = fences[at].ticks
            if fence > 0, fence < unended {
                if let end = fences[(at + 1)...].firstIndex(where: { $0.bare && $0.ticks >= fence }) {
                    // The line breaks round it go with it: a block stands on lines of its own.
                    let from = line.startIndex == bytes.startIndex ? line.startIndex : bytes.index(before: line.startIndex)
                    let to = lines[end].endIndex == bytes.endIndex ? bytes.endIndex : bytes.index(after: lines[end].endIndex)
                    let code = end == at + 1 ? lines[end].startIndex..<lines[end].startIndex : lines[at + 1].startIndex..<lines[end - 1].endIndex
                    out.append((from..<to, code, true))
                    at = end + 1
                    continue
                }
                unended = fence
            }
            // Every run of ticks in the line, and for each the next one as long.
            var runs: [Range<String.Index>] = [], lengths: [Int] = []
            var place = line.startIndex
            while let start = line[place...].firstIndex(of: tick) {
                let run = line[start...].prefix { $0 == tick }
                runs.append(start..<run.endIndex)
                lengths.append(run.count)
                place = run.endIndex
            }
            var closing = [Int?](repeating: nil, count: runs.count), next: [Int: Int] = [:]
            for run in runs.indices.reversed() {
                closing[run] = next[lengths[run]]
                next[lengths[run]] = run
            }
            var run = 0
            while run < runs.count {
                guard let close = closing[run] else { run += 1; continue }
                out.append((runs[run].lowerBound..<runs[close].upperBound, runs[run].upperBound..<runs[close].lowerBound, false))
                run = close + 1
            }
            at += 1
        }
        return out
    }

    /// For display: a path in a choice ("./keys", "src/app") stays on one line when the
    /// choice wraps, instead of breaking after its slash. A word joiner (U+2060) after each
    /// slash that a word follows; it draws nothing and VoiceOver passes over it.
    static func keepingPaths(_ text: String) -> String {
        guard text.contains("/") else { return text }
        var out = ""
        var previousSlash = false
        for character in text {
            if previousSlash, !character.isWhitespace { out.append("\u{2060}") }
            out.append(character)
            previousSlash = character == "/"
        }
        return out
    }

    /// Which request it is, for what must not take one for another: its id, and every row an answer can name by its number
    /// (the host's id doesn't cover a dialog's rows).
    static func form(_ askId: String?, _ questions: [(question: String, options: [String])]) -> String {
        ([askId ?? ""] + questions.flatMap { [$0.question] + $0.options }).joined(separator: "\n")
    }

    static func isForm(_ ask: AskDTO) -> Bool {
        ask.kind == .choice && (!(ask.questions ?? []).isEmpty || ask.dialog != nil) && (reviewed(ask.text).isEmpty || (ask.options ?? []).isEmpty)
    }

    /// Approve on an alert or a Live Activity answers without opening anything, so it stands only beside a
    /// line proven to say all that a yes would run. Only the host sees the screen that proves it: it writes
    /// that line (`whole`), and here it's held to the same rules (`server/askLine.ts`; the cases both are
    /// tested on are in `packages/protocol/approve.json`). A host that sends none has no Approve here.
    static func said(_ ask: AskDTO?, detail: String? = nil) -> (line: String, whole: Bool) {
        guard let ask, let whole = ask.whole, ask.kind == .command, ask.gate == nil, ask.cut == false, whole.count <= 60, isPlain(whole), let detail, detail.hasPrefix("$ "),
              whole.replacingOccurrences(of: #"^(Wants|The [A-Za-z0-9_-]{1,30} agent wants) to run "#, with: "$ ", options: .regularExpression) == detail
        else { return (line(ask, detail: detail), false) }
        return (whole, true)
    }

    /// The project as an alert names it, before what's asked. `plain`: it can't be taken for something asked,
    /// and it's cut before it could push that away.
    static func besides(_ project: String) -> (name: String, plain: Bool) {
        let long = project.unicodeScalars.count > 40
        let kept = long ? String(String.UnicodeScalarView(project.unicodeScalars.prefix(39))) : project
        return (long ? kept + "…" : project, isPlain(kept))
    }

    /// Letters that are what they look like, a space at a time: no other alphabet's, nothing drawn as room or as nothing.
    private static func isPlain(_ text: String) -> Bool {
        !text.isEmpty && text.unicodeScalars.allSatisfy { (0x20...0x7E).contains($0.value) } && !text.contains("  ")
    }

    /// One line for a lock screen or a list row.
    static func line(_ ask: AskDTO?, detail: String? = nil) -> String {
        guard let ask else { return "" }
        if let gate = ask.gate { return gateLabel(gate.kind) }
        func first(_ t: String) -> String {
            t.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.first { !$0.isEmpty } ?? ""
        }
        func short(_ t: String) -> String { t.count > 120 ? String(t.prefix(119)) + "…" : t }
        switch ask.kind {
        case .command, .tool, .screen:
            let parts = AskParts(ask, detail: detail)
            if parts.cut { return cutLine }
            if let command = parts.command { return short("Wants to run \(ScreenText.oneLine(command))") }
            switch ask.kind {
            case .command: return "Wants to run a command"
            case .tool: return short(first(ask.text))
            default: return "Wants your answer"
            }
        case .choice, .question: return short("Asks: \(first(ask.text))")
        }
    }

    private static func isGeneric(_ question: String) -> Bool {
        question.lowercased() == "do you want to proceed?"
    }
}

/// A permission dialog, read off the screen it's drawn on (the host's `permission.ts` and the web's
/// `askView.ts` read it the same way).
private struct PermissionDialog {
    /// It says itself that it's a command ("Bash command", Codex's question, a row marked "$ ").
    let runs: Bool
    /// It says it's something else: an edit, a page to fetch.
    let changes: Bool
    /// The host found nothing it could read.
    let unread: Bool
    /// All it says, as drawn, without its rules and its question.
    let whole: String?
    /// The command's rows, when the dialog draws rules round them or is Codex's, which marks the first one; else nil.
    private let ruled: [String]?
    /// It has a heading, with the command right under it.
    private let headed: Bool
    /// What it says besides, or, with no rules, everything under its heading.
    private let rest: [String]
    /// The agent it's from, as its heading says.
    private let from: [String]

    init(_ text: String, question: String?) {
        var lines = Self.rows(text)
        unread = lines.count == 1 && lines[0].hasPrefix("Needs your permission, for something ah can't read")
        let codex = Self.codexHeading(lines)
        // Under its question stand its answers, which are buttons here.
        if let codex {
            lines.removeFirst(codex)
        } else if let question, let at = lines.lastIndex(where: { $0.trimmingCharacters(in: .whitespaces) == question }) {
            lines = lines[..<at] + lines[(at + 1)...].filter { $0.range(of: #"^\s*(❯\s*)?\d{1,2}[.)]\s"#, options: .regularExpression) == nil }
        }
        lines = lines.filter { !$0.allSatisfy(\.isWhitespace) }
        let solid = { (line: String) in line.range(of: #"^\s*[─━═╴╶]{3,}\s*$"#, options: .regularExpression) != nil }
        let dashes = { (line: String) in line.range(of: #"^\s*[╌╍┄┅┈┉]{3,}\s*$"#, options: .regularExpression) != nil }
        // The rules round what a yes does, drawn in dashes from the window's edge. One further in is a row of the command.
        let frame = { (line: String) in !line.hasPrefix(" ") && dashes(line) }
        var from: [String] = []
        var runs = false
        if codex != nil {
            // Codex's rows are its reason and its command, whatever they look like.
            runs = true
        } else if let at = lines.firstIndex(where: { $0.prefix { $0 == " " }.count <= 2 && Self.heading($0) != nil }), let agent = Self.heading(lines[at]) {
            runs = true
            if !agent.isEmpty { from = [agent] }
            lines = Array(lines[(at + 1)...])
        } else if lines.count > 1, let left = Self.column(lines[0], #"^\s*bash\s+·\s+"#), let more = Self.column(lines[1], #"^\s*command\b\s*"#) {
            // In two columns, in a narrow window.
            runs = true
            var agent = [left, more]
            lines.removeFirst(2)
            while let next = lines.first, next.hasPrefix("      ") { agent.append(next); lines.removeFirst() }
            from = [agent.map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.joined(separator: " ")]
        }
        from = from.map { $0.prefix(1).uppercased() + $0.dropFirst() }
        self.from = from
        headed = runs && codex == nil
        changes = !runs && lines.first.map { $0.range(of: #"^\s{0,2}((edit|create|write|overwrite|read) file|edit notebook|fetch|web search|tool use)\s*$"#, options: [.regularExpression, .caseInsensitive]) != nil } == true
        if codex == nil, let top = lines.firstIndex(where: frame), let foot = lines.lastIndex(where: frame), foot > top + 1 {
            ruled = Self.leftmost(Array(lines[(top + 1)..<foot]))
            rest = lines[..<top] + from + lines[(foot + 1)...]
        } else if codex != nil, let at = lines.firstIndex(where: Self.isMarked) {
            // Codex marks its command, under the reason it gives. In any other dialog such a row is one like the rest.
            ruled = [Self.unmarked(lines[at])] + lines[(at + 1)...]
            rest = Array(lines[..<at])
        } else {
            if lines.count > 1, lines.contains(where: Self.isMarked) { runs = true }
            ruled = nil
            rest = lines.filter { !solid($0) && !dashes($0) }
        }
        self.runs = runs
        let drawn = Self.leftmost(lines.filter { !solid($0) && !dashes($0) })
        whole = drawn.isEmpty ? nil : drawn.joined(separator: "\n")
    }

    /// The command a yes runs, and what's said about it. `maybeCut`: the host doesn't say whether it
    /// sent all of it.
    func command(hooked: String?, maybeCut: Bool) -> (command: String?, about: String?) {
        let about = { (lines: [String]) -> String? in
            let said = ScreenText.unwrap(lines).filter { !$0.isEmpty }.joined(separator: "\n")
            return said.isEmpty ? nil : said
        }
        let hooked = hooked.flatMap { $0.isEmpty || $0.hasSuffix("…") ? nil : $0 }
        if let ruled {
            if let hooked, Self.drawn(ruled, as: hooked, whole: true) { return (Self.linedUp(hooked), about(rest)) }
            return (Self.linedUp(ruled.joined(separator: "\n")), about(rest))
        }
        let rows = rest
        if let hooked {
            if let end = rows.indices.first(where: { Self.drawn(Array(rows[...$0]), as: hooked, whole: true) }) { return (Self.linedUp(hooked), about(rows[(end + 1)...] + from)) }
            // With no heading to say where it begins, a mark does, if the host says the same.
            if !headed, let at = rows.firstIndex(where: Self.isMarked), let end = rows.indices[at...].first(where: { Self.drawn([Self.unmarked(rows[at])] + rows[at...$0].dropFirst(), as: hooked, whole: true) }) {
                return (Self.linedUp(hooked), about(Array(rows[..<at]) + rows[(end + 1)...]))
            }
            if maybeCut, !rows.isEmpty, Self.drawn(rows, as: hooked, whole: false) { return (hooked, about(from)) }
        }
        // The command, and perhaps a line about it. Nothing on a screen tells the two apart ("TARGET=/ rm -rf ~/work" is
        // no words), nor says which rows the window broke: all of them are what's approved, each as it's drawn.
        return (rows.isEmpty ? nil : Self.linedUp(Self.leftmost(rows).joined(separator: "\n")), about(from))
    }

    /// Whether `rows` are `said` as a window broke it: every row to the letter, and nothing but space
    /// where one ends. `whole`: all of it; else a part of it, from anywhere.
    private static func drawn(_ rows: [String], as said: String, whole: Bool) -> Bool {
        let rows = rows.map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        guard let first = rows.first else { return false }
        func reads(from start: String.Index) -> Bool {
            var at = start
            for row in rows {
                while at < said.endIndex, said[at].isWhitespace { at = said.index(after: at) }
                guard said[at...].hasPrefix(row) else { return false }
                at = said.index(at, offsetBy: row.count)
            }
            return !whole || said[at...].allSatisfy(\.isWhitespace)
        }
        if reads(from: said.startIndex) { return true }
        guard !whole else { return false }
        var from = said.startIndex
        while let found = said.range(of: first, range: from..<said.endIndex) {
            if reads(from: found.lowerBound) { return true }
            from = said.index(after: found.lowerBound)
        }
        return false
    }

    /// "Bash command · from the general-purpose agent", with the terminal's own hint at its end: the
    /// agent it's from, empty when it says none. Nil for any other line.
    private static func heading(_ line: String) -> String? {
        let bare = line.replacingOccurrences(of: #"\s{2,}ctrl\+x r to report\b.*$"#, with: "", options: .regularExpression).trimmingCharacters(in: .whitespaces)
        guard let end = bare.range(of: #"^(bash|shell|run) command(\s+·\s+(?=\S)|$)"#, options: [.regularExpression, .caseInsensitive]) else { return nil }
        return String(bare[end.upperBound...])
    }

    /// Without what the host says of a cut request in words, for apps that know no `cut`.
    static func rows(_ text: String) -> [String] {
        text.split(separator: "\n").map(String.init).filter { $0.range(of: #"^\((?:The beginning has scrolled off|Part of this may be missing): .*\)$"#, options: .regularExpression) == nil }
    }

    static let codexQuestion = "Would you like to run the following command?"

    /// How many rows Codex's heading over a command takes, at the very top: two or more in a narrow window. Nil for any other dialog.
    static func codexHeading(_ lines: [String]) -> Int? {
        var said = ""
        for (n, line) in lines.prefix(6).enumerated() {
            said += (said.isEmpty ? "" : " ") + line.trimmingCharacters(in: .whitespaces)
            if said.lowercased() == codexQuestion.lowercased() { return n + 1 }
            guard codexQuestion.lowercased().hasPrefix(said.lowercased()) else { return nil }
        }
        return nil
    }

    private static func isMarked(_ line: String) -> Bool { line.drop { $0 == " " }.hasPrefix("$ ") }
    private static func unmarked(_ line: String) -> String { String(line.drop { $0 == " " }.dropFirst(2)) }

    private static func column(_ line: String, _ start: String) -> String? {
        line.range(of: start, options: [.regularExpression, .caseInsensitive]).map { String(line[$0.upperBound...]) }
    }

    /// Claude Code hangs a command's rows after the first by one space, and the host's word for a
    /// command it read off the screen keeps it. One that indents its own lines by more stays as it is.
    private static func linedUp(_ command: String) -> String {
        let lines = command.components(separatedBy: "\n")
        let hang = lines.dropFirst().filter { !$0.isEmpty }.map { $0.prefix { $0 == " " }.count }.min()
        guard hang == 1, lines[0].first != " " else { return command }
        return ([lines[0]] + lines.dropFirst().map { $0.isEmpty ? $0 : String($0.dropFirst()) }).joined(separator: "\n")
    }

    private static func leftmost(_ lines: [String]) -> [String] {
        let indent = lines.map { $0.prefix { $0 == " " }.count }.min() ?? 0
        return lines.map { String($0.dropFirst(indent)).trimmingTrailingWhitespace() }
    }
}

enum ScreenText {
    /// A command where there's room for one line. Its other rows are never drawn beside the first: a space there would
    /// read as one command.
    static func oneLine(_ command: String) -> String {
        let rows = command.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        return (rows.first ?? "") + (rows.count > 1 ? " … and more" : "")
    }

    /// The prompt's own question: the last line ending with "?".
    static func questionLine(_ text: String) -> String? {
        text.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.last { $0.hasSuffix("?") }
    }

    private static let ruleCharacters: Set<Character> = Set(" \t─━╌╍┄┅┈┉╴╶-–—_=·•.…⎯")

    /// The rows of a screen's text without the TUI's rules, which only frame things in a terminal.
    static func unframed(_ text: String, dropping drop: String? = nil) -> [String] {
        text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init).filter { line in
            let isRule = !line.isEmpty && line.allSatisfy { ruleCharacters.contains($0) }
            return !isRule && (drop == nil || line.trimmingCharacters(in: .whitespaces) != drop)
        }
    }

    /// The same as one text, its 80-column wrapping undone. For prose: a command's rows are one only where the host says so.
    static func clean(_ text: String, dropping drop: String? = nil) -> String {
        unwrap(unframed(text, dropping: drop)).joined(separator: "\n").trimmingCharacters(in: CharacterSet(charactersIn: "\n"))
    }

    /// Join lines the TUI broke only because the window was narrow. Prose alone, never what an answer approves.
    static func unwrap(_ lines: [String]) -> [String] {
        let width = lines.map { $0.trimmingTrailingWhitespace().count }.max() ?? 0
        guard width >= 40 else { return lines.map { $0.trimmingCharacters(in: .whitespaces) } }
        var out: [String] = []
        for (i, raw) in lines.enumerated() {
            let line = raw.trimmingCharacters(in: .whitespaces)
            let carries: Bool = {
                guard i > 0, !out.isEmpty, lines[i - 1].trimmingTrailingWhitespace().count >= width - 12 else { return false }
                var chars = raw.makeIterator()
                var c = chars.next()
                if c == " " { c = chars.next() }
                return c.map { $0.isLowercase && $0.isASCII } ?? false
            }()
            if !carries {
                out.append(line)
                continue
            }
            let last = out[out.count - 1]
            let token = last.split(separator: " ").last.map(String.init) ?? last
            let glue = (!last.contains(" ") || token.count > 24) ? "" : " "
            out[out.count - 1] = last + glue + line
        }
        return out
    }
}

extension String {
    func trimmingTrailingWhitespace() -> String {
        var s = self
        while let last = s.last, last.isWhitespace { s.removeLast() }
        return s
    }
}

/// The agent's questions as one form (`apps/server/web/AskPanel.tsx QuestionForm`). One single-choice
/// question answers on the pick, like the agent's own dialog.
struct QuestionForm: Equatable, Sendable {
    struct Draft: Equatable, Sendable {
        var picked: [Int] = []
        var text = ""
        /// "Something else": a typed answer.
        var other = false
        /// Notes on the pick, for a question with previews.
        var notes = ""
    }

    let questions: [AskDTO.Question]
    private(set) var drafts: [Draft]

    init(questions: [AskDTO.Question], initial: [[Int]]? = nil) {
        self.questions = questions
        drafts = questions.indices.map { Draft(picked: initial?[safe: $0] ?? []) }
    }

    /// Answers the moment it's picked: one single-choice question. Not one with previews: a
    /// pick shows its preview first, and takes notes.
    var instant: Bool { questions.count == 1 && !questions[0].multiSelect && !questions[0].hasPreviews }

    func answered(_ i: Int) -> Bool {
        let d = drafts[i]
        let typed = d.other && !d.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return questions[i].multiSelect ? (!d.picked.isEmpty || typed) : (d.picked.count == 1 || typed)
    }

    var complete: Bool { questions.indices.allSatisfy(answered) }
    var firstOpen: Int? { questions.indices.first { !answered($0) } }

    /// Single choice: the pick replaces any typed answer; multi choice toggles. True when the
    /// form should submit now.
    mutating func choose(_ qi: Int, _ oi: Int) -> Bool {
        guard questions.indices.contains(qi), questions[qi].options.indices.contains(oi) else { return false }
        if questions[qi].multiSelect {
            if let at = drafts[qi].picked.firstIndex(of: oi) { drafts[qi].picked.remove(at: at) } else { drafts[qi].picked.append(oi) }
            return false
        }
        drafts[qi].picked = [oi]
        drafts[qi].other = false
        return instant
    }

    mutating func setOther(_ qi: Int, text: String) {
        drafts[qi].other = true
        drafts[qi].text = text
    }

    mutating func setNotes(_ qi: Int, _ notes: String) {
        guard drafts.indices.contains(qi) else { return }
        drafts[qi].notes = notes
    }

    /// Where the keyboard's cursor can rest: each question's options, then its "Something
    /// else" row, then (unless a pick answers) the Answer button.
    enum Spot: Hashable, Sendable {
        case option(Int, Int)
        case other(Int)
        case submit
    }

    var spots: [Spot] {
        // A question with previews has no "Something else" row.
        questions.indices.flatMap { qi in questions[qi].options.indices.map { Spot.option(qi, $0) } + (questions[qi].hasPreviews ? [] : [.other(qi)]) } + (instant ? [] : [.submit])
    }

    /// The spot `by` rows from `spot`, stopping at either end.
    func step(_ spot: Spot, by: Int) -> Spot {
        let all = spots
        guard let at = all.firstIndex(of: spot) else { return all.first ?? spot }
        return all[max(0, min(all.count - 1, at + by))]
    }

    /// The question a spot belongs to.
    static func question(of spot: Spot) -> Int? {
        switch spot {
        case .option(let qi, _), .other(let qi): return qi
        case .submit: return nil
        }
    }

    /// Where the cursor goes after question `qi` is answered: the next open question's
    /// first row, else the Answer button.
    func after(_ qi: Int) -> Spot {
        if let open = questions.indices.first(where: { $0 > qi && !answered($0) }) ?? firstOpen { return .option(open, 0) }
        return instant ? .option(qi, 0) : .submit
    }

    /// What goes to the host: a typed answer to a single choice replaces the pick; multi keeps both.
    var answers: [QuestionAnswer] {
        drafts.enumerated().map { i, d in
            let typed = d.text.trimmingCharacters(in: .whitespacesAndNewlines)
            if questions[i].hasPreviews {
                let notes = d.notes.split(whereSeparator: \.isNewline).joined(separator: " ").trimmingCharacters(in: .whitespaces)
                return QuestionAnswer(picked: d.picked, notes: notes.isEmpty ? nil : notes)
            }
            return QuestionAnswer(picked: d.other && !questions[i].multiSelect ? [] : d.picked, text: d.other && !typed.isEmpty ? typed : nil)
        }
    }
}

extension Array {
    subscript(safe index: Int) -> Element? { indices.contains(index) ? self[index] : nil }
}
