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
        let question = ScreenText.questionLine(text)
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
        case .command:
            let lines = ScreenText.clean(text).split(separator: "\n", omittingEmptySubsequences: false)
                .map { $0.trimmingCharacters(in: .whitespaces) }
                .filter { !$0.isEmpty && !Self.isHeading($0) && $0 != question }
            // A hook's detail ("$ pnpm test") is the command exactly; the screen's first line otherwise.
            let hooked = detail.flatMap { $0.hasPrefix("$ ") ? String($0.dropFirst(2)).trimmingCharacters(in: .whitespaces) : nil }
            let command = hooked ?? lines.first
            let rest = hooked.map { h in lines.filter { !h.contains($0) } } ?? Array(lines.dropFirst())
            self.init(
                kind: kind,
                command: command,
                description: rest.count == 1 ? rest[0] : nil,
                question: question.flatMap { Self.isGeneric($0) ? nil : $0 },
                context: text.contains("\n") ? ScreenText.clean(text) : nil
            )
        case .choice:
            let q = ask.dialog?.question ?? ask.questions?.first?.question ?? (text.isEmpty ? nil : text)
            self.init(kind: kind, question: q)
        case .screen:
            // Read off the screen, a permission prompt still names its command under a
            // "Bash command" heading: show what you'd be approving, not just the question.
            let lines = ScreenText.clean(text).split(separator: "\n", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
            if let heading = lines.lastIndex(where: Self.isHeading), heading + 1 < lines.count, !lines[heading + 1].isEmpty, lines[heading + 1] != question {
                let after = lines[(heading + 2)...].prefix { !$0.isEmpty && $0 != question }
                self.init(
                    kind: Self.kindLabel(.command),
                    command: lines[heading + 1],
                    description: after.count == 1 ? after.first : nil,
                    question: question.flatMap { Self.isGeneric($0) ? nil : $0 },
                    context: ScreenText.clean(text)
                )
            } else {
                let context = ScreenText.clean(text, dropping: question)
                self.init(kind: kind, question: question, context: context.isEmpty ? nil : context)
            }
        default:
            let context = ScreenText.clean(text, dropping: question)
            self.init(kind: kind, question: question, context: context.isEmpty ? nil : context)
        }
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

    /// What's asked, in one line, where the request isn't open: the command, else the question,
    /// else what kind of thing it is.
    var line: String {
        if let command { return "Wants to run \(command)" }
        return question ?? kind
    }

    /// Whether an answer says go ahead, this once: the one a permission's card fills in. A "yes"
    /// that also grants what comes after ("don't ask again", "always", "auto-accept") isn't it:
    /// the button that stands out never gives more than was asked.
    static func approves(_ label: String) -> Bool {
        let words = choiceLabel(label).lowercased().replacingOccurrences(of: "’", with: "'")
        guard words.range(of: #"^(yes|allow|approve|proceed)\b"#, options: .regularExpression) != nil else { return false }
        return words.range(of: #"\b(always|auto|all)\b|don't ask|for this session"#, options: .regularExpression) == nil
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
    /// never with half of a code run's ticks.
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
                kept.append((String(span.words.prefix(left)), span.code, span.block))
                kept.append(("…", false, false))
                break
            }
            kept.append(span)
            left -= span.words.count
        }
        return kept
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

    static func isForm(_ ask: AskDTO) -> Bool {
        ask.kind == .choice && (!(ask.questions ?? []).isEmpty || ask.dialog != nil) && (reviewed(ask.text).isEmpty || (ask.options ?? []).isEmpty)
    }

    /// One line for a lock screen or a list row (`server/push.ts askLine`).
    static func line(_ ask: AskDTO?) -> String {
        guard let ask else { return "" }
        if let gate = ask.gate { return gateLabel(gate.kind) }
        func first(_ t: String) -> String {
            t.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.first { !$0.isEmpty } ?? ""
        }
        func short(_ t: String) -> String { t.count > 120 ? String(t.prefix(119)) + "…" : t }
        switch ask.kind {
        case .command:
            let lines = ask.text.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
            let cmd = lines.first == "Bash command" ? (lines.count > 1 ? lines[1] : nil) : lines.first
            return cmd.map { short("Wants to run \($0)") } ?? "Wants to run a command"
        case .choice, .question: return short("Asks: \(first(ask.text))")
        case .tool: return short(first(ask.text))
        case .screen:
            let lines = ask.text.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
            if let heading = lines.lastIndex(where: isHeading), heading + 1 < lines.count { return short("Wants to run \(lines[heading + 1])") }
            return "Wants your answer"
        }
    }

    private static func isHeading(_ line: String) -> Bool {
        ["bash command", "shell command", "run command"].contains(line.lowercased())
    }

    private static func isGeneric(_ question: String) -> Bool {
        question.lowercased() == "do you want to proceed?"
    }
}

enum ScreenText {
    /// The prompt's own question: the last line ending with "?".
    static func questionLine(_ text: String) -> String? {
        text.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.last { $0.hasSuffix("?") }
    }

    private static let ruleCharacters: Set<Character> = Set(" \t─━╌╍┄┅┈┉╴╶-–—_=·•.…⎯")

    /// Screen text without the TUI's rules and with its 80-column wrapping undone.
    static func clean(_ text: String, dropping drop: String? = nil) -> String {
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init).filter { line in
            let isRule = !line.isEmpty && line.allSatisfy { ruleCharacters.contains($0) }
            return !isRule && (drop == nil || line.trimmingCharacters(in: .whitespaces) != drop)
        }
        return unwrap(lines).joined(separator: "\n").trimmingCharacters(in: CharacterSet(charactersIn: "\n"))
    }

    /// Join lines the TUI broke only because the window was narrow.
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
