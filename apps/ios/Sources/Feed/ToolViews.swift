import Foundation

/// What each tool call looks like in the GUI (`apps/server/web/gui/tools.tsx`): a router from
/// tool name to a view kind, its verbs and its one-line summary. The UI layer renders
/// `ToolPresentation`; adding a view is adding a case here.
enum ToolKind: Equatable, Sendable {
    case shell, edit, write, patch, read, search, web, webSearch, webExtract, todos, question, plan, agent, generic
    /// Codex looking in on a command that's still running, when that command isn't in view to carry it.
    case waiting

    init(name: String) {
        switch name {
        case "Bash", "shell", "exec", "exec_command", "local_shell", "run_terminal_command", "run_shell_command", "run_command", "bash", "terminal", "developer__shell": self = .shell
        case "Edit", "MultiEdit", "NotebookEdit", "search_replace", "replace", "edit", "edit_file", "replace_file_content", "developer__text_editor": self = .edit
        case "Write", "write_file", "write": self = .write
        case "apply_patch": self = .patch
        case "Read", "read_file", "view_file", "read": self = .read
        case "Grep", "Glob", "grep", "grep_search", "glob", "search_files", "find_by_name": self = .search
        case "WebFetch", "web_fetch", "read_url_content": self = .web
        case "WebSearch", "web_search", "search_web": self = .webSearch
        case "web_extract": self = .webExtract
        case "TodoWrite", "update_plan": self = .todos
        case "AskUserQuestion": self = .question
        case "ExitPlanMode", "exit_plan_mode": self = .plan
        case "Task", "Agent": self = .agent
        case "wait": self = .waiting
        default: self = .generic
        }
    }

    /// What the agent did ("Ran a command"), what it's doing ("Running a command"), and what it wants
    /// to do or never got to ("Run a command"): in words anyone reads, as the web's rows.
    var verbs: (done: String, now: String?, ask: String?) {
        switch self {
        case .shell: return ("Ran", "Running", "Run")
        case .edit, .patch: return ("Edited", "Editing", "Edit")
        case .write: return ("Wrote", "Writing", "Write")
        case .read: return ("Read", nil, nil)
        case .search: return ("Searched", "Searching", "Search")
        case .web, .webExtract: return ("Fetched", "Fetching", "Fetch")
        case .webSearch: return ("Searched the web", "Searching the web", "Search the web")
        case .todos: return ("Updated the plan", "Updating the plan", "Update the plan")
        case .question: return ("Asked", nil, nil)
        case .plan: return ("Proposed a plan", "Propose a plan", "Propose a plan")
        case .agent: return ("Delegated", "Delegating", "Delegate")
        case .waiting: return ("Waited for a command", "Waiting for a command", "Wait for a command")
        case .generic: return ("", nil, nil)
        }
    }

    /// Its one-line summary names a file: cut from the middle, keeping the file's name.
    /// Anything else (a command, a question, a query) reads from the start, cut at the end.
    var summaryIsPath: Bool { self == .edit || self == .write || self == .patch || self == .read }

    /// Expanded without a tap: plans and questions are the point of the call.
    var opensByDefault: Bool { self == .todos || self == .question || self == .plan }
    /// Folds once approved: an approved plan reads fine as one line. An answered question stays
    /// open: its answers are what you said.
    var foldsWhenDone: Bool { self == .plan }
}

/// Semantic working activity inferred preferentially from structured `ToolKind` state, falling back
/// to the host's live detail text when unopened, and to `.generic` when unknown.
enum ActivityKind: Equatable, Sendable {
    case generic
    case command
    case files

    static func resolve(toolKind: ToolKind? = nil, detail: String? = nil) -> ActivityKind {
        if let toolKind {
            switch toolKind {
            case .shell: return .command
            case .edit, .write, .patch, .read, .search: return .files
            default: return .generic
            }
        }
        guard let raw = detail?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
            return .generic
        }
        let lower = raw.lowercased()
        if lower.contains("bash") || lower.contains("shell") || lower.contains("running") || lower.contains("exec") || lower.contains("command") || lower.contains("test") || lower.contains("build") || lower.hasPrefix("$") {
            return .command
        }
        if lower.contains("edit") || lower.contains("write") || lower.contains("read") || lower.contains("grep") || lower.contains("glob") || lower.contains("search") || lower.contains("find") || lower.contains("diff") || lower.contains("patch") || lower.contains("file") {
            return .files
        }
        return .generic
    }
}

enum ToolStatus: String, Equatable, Sendable {
    /// A permission prompt is asking about this call right now.
    case awaiting
    /// No result, and the turn is over: denied or interrupted.
    case stopped
    /// You said no, or the agent's own rules did: it never ran, which is no failure.
    case refused
    case running, error, done

    var accessibilityLabel: String {
        switch self {
        case .awaiting: return "Waiting for you"
        case .stopped: return "Didn’t finish"
        case .refused: return "Refused"
        case .running: return "Running"
        case .error: return "Failed"
        case .done: return "Done"
        }
    }
}

struct ChecklistItem: Equatable, Sendable, Hashable {
    enum State: String, Sendable { case done, active, todo }
    let text: String
    let state: State
}

/// The expanded content of one call, as data.
enum ToolBody: Equatable, Sendable {
    case shell(command: String, description: String?, output: ToolResult?)
    case fileDiff(path: String, lines: [DiffLine], error: ToolResult?)
    case patch(lines: [DiffLine], error: ToolResult?)
    case file(path: String, output: ToolResult?)
    case search(scope: String?, output: ToolResult?)
    case web(url: String?, prompt: String?, output: ToolResult?)
    case checklist([ChecklistItem])
    case questions([AnsweredQuestion], waiting: Bool)
    /// A plan put up for approval (Claude's plan mode), as Markdown.
    case plan(String)
    case delegated(prompt: String?, result: String?)
    case generic(arguments: String?, output: ToolResult?)
}

struct AnsweredQuestion: Equatable, Sendable, Hashable {
    let question: String
    let choices: [String]
    let descriptions: [String?]
    let answer: String?

    /// The options the answer names. A multiple choice's answer is its labels joined by ", ", and
    /// a label may hold ", " itself ("Yes, all of it"): split at the commas, that one matched none
    /// of its own options. Read label by label instead, the longest that fits first; a part that is
    /// no label (words typed as the answer) is passed over to the next ", ".
    var pickedLabels: Set<String> {
        guard let answer else { return [] }
        let labels = choices.filter { !$0.isEmpty }.sorted { $0.count > $1.count }
        var rest = Substring(answer)
        var out = Set<String>()
        while !rest.isEmpty {
            if let label = labels.first(where: { rest == $0 || rest.hasPrefix($0 + ", ") }) {
                out.insert(label)
                rest = rest.dropFirst(label.count)
            } else if let comma = rest.range(of: ", ") {
                rest = rest[comma.lowerBound...]
            } else {
                break
            }
            if rest.hasPrefix(", ") { rest = rest.dropFirst(2) }
        }
        return out
    }

    func picked(_ label: String) -> Bool { pickedLabels.contains(label) }
}

struct ToolPresentation: Equatable, Sendable {
    let kind: ToolKind
    let label: String
    let summary: String
    let status: ToolStatus
    let truncated: Bool
    /// How it stands, in words, at the row's end; nil for one done in no time.
    let state: String?
    private let call: ToolCall
    private let result: ToolResult?

    /// What the card shows opened, worked out only when it's asked for: a diff of the edit, the
    /// file written, the arguments laid out. Every card was built again on each update, open
    /// or not, and an edit's line diff cost milliseconds.
    var body: ToolBody { ToolPresentation.body(kind: kind, call: call, result: result) }
    /// The call's own id: a Delegate card's subagent is found by it (`SubagentNodeDTO.toolCallId`).
    var callId: String { call.id }

    /// `awaiting`: the call a permission prompt asks about; `turnLive`: the session still works or waits.
    init(call: ToolCall, result: ToolResult?, awaiting: Bool = false, turnLive: Bool = true) {
        let kind = ToolKind(name: call.name)
        self.kind = kind
        // A command that handed back what it had so far is still going.
        let running = result == nil || result?.running == true
        let refused = !running && result?.refused == true
        let verbs = kind.verbs
        let going = !awaiting && turnLive
        let shown = (running ? (going ? verbs.now : verbs.ask) : refused ? verbs.ask : nil) ?? verbs.done
        let tests = kind == .shell && call["description"].text.isEmpty
            ? Self.testTarget((call["command"] ?? call["cmd"]).text) : nil
        if tests != nil && !refused && (!running || going) {
            label = running ? "Testing" : "Ran tests"
        } else {
            label = shown.isEmpty ? ToolPresentation.displayName(call.name) : kind == .shell ? "\(shown) \(ToolPresentation.runs(call))" : shown
        }
        let detail = tests ?? ToolPresentation.summary(kind: kind, call: call, result: result)
        summary = detail.firstMatch(of: /^\s*(?:[\[{]|(?:await\s+)?[\w$.]+\s*\()/) == nil ? detail : ""
        if running {
            status = awaiting ? .awaiting : (turnLive ? .running : .stopped)
        } else {
            status = refused ? .refused : result?.isError == true ? .error : .done
        }
        // Under a tenth of a second is no time at all (a task handed off and answered for at once).
        let took = result?.ms.flatMap { $0 < 100 ? nil : Self.took($0) }
        switch status {
        // A quick one says nothing more than its mark: that it's done is what's expected.
        case .done: state = took.map { tests == nil ? "Done in \($0)" : "Passed in \($0)" }
        case .error: state = took.map { "Failed after \($0)" } ?? "Failed"
        default: state = status.accessibilityLabel
        }
        truncated = result?.truncated ?? false
        self.call = call
        self.result = result
    }

    /// "a command", "3 commands", or "a script" when what it runs can't be told from it (Codex).
    static func runs(_ call: ToolCall) -> String {
        if case .number(let n)? = call["commands"] { return "\(Int(n)) commands" }
        return (call["command"] ?? call["cmd"]) != nil || call["input"] == nil ? "a command" : "a script"
    }

    static func testTarget(_ command: String) -> String? {
        guard let match = command.trimmingCharacters(in: .whitespacesAndNewlines)
            .wholeMatch(of: #/(?:pnpm|npm|yarn|bun) (?:run )?test(?: ((?!-)[\w./-]+))?(?: --(?:filter|testNamePattern) ([\w./-]+))?(?: --runInBand)?/#)
        else { return nil }
        let parts = [match.1, match.2].compactMap { $0 }
        return parts.isEmpty ? "project" : parts.joined(separator: " · ")
    }

    /// "6s", "2m 5s", "1h 2m".
    static func took(_ ms: Double) -> String {
        if ms < 1000 { return "\(Int(ms.rounded()))ms" }
        if ms < 10_000 {
            let tenths = Int((ms / 100).rounded())
            if tenths % 10 != 0 { return "\(tenths / 10).\(tenths % 10)s" }
        }
        let s = Int((ms / 1000).rounded())
        if s < 60 { return "\(s)s" }
        if s < 3600 { return "\(s / 60)m" + (s % 60 > 0 ? " \(s % 60)s" : "") }
        return "\(s / 3600)h" + (s % 3600 / 60 > 0 ? " \(s % 3600 / 60)m" : "")
    }

    /// `mcp__server__some_tool` → "some tool (server)"; a tool's name as words otherwise.
    static func displayName(_ name: String) -> String {
        func words(_ s: some StringProtocol) -> String { s.split(separator: "_").joined(separator: " ") }
        guard name.hasPrefix("mcp__") else { return words(name) }
        let rest = name.dropFirst(5)
        guard let split = rest.range(of: "__") else { return words(name) }
        return "\(words(rest[split.upperBound...])) (\(words(rest[..<split.lowerBound])))"
    }

    static func base(_ path: String) -> String {
        path.split(separator: "/").last.map(String.init) ?? path
    }

    static func firstLine(_ text: String, max: Int = 120) -> String {
        let line = text.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: "\n", omittingEmptySubsequences: false).first.map(String.init) ?? ""
        return line.count > max ? String(line.prefix(max - 1)) + "…" : line
    }

    private static func pathArg(_ call: ToolCall) -> String { (call["file_path"] ?? call["path"]).text }

    static func summary(kind: ToolKind, call: ToolCall, result: ToolResult?) -> String {
        switch kind {
        // What it's for when the agent said, else the command; a script's own text is a tap away.
        case .shell:
            let why = call["description"].text
            return firstLine(why.isEmpty ? (call["command"] ?? call["cmd"]).text : why)
        case .waiting: return ""
        case .edit, .write, .read: return base(pathArg(call))
        case .patch:
            let files = DiffParser.patchLines((call["input"] ?? call["patch"]).text).filter { $0.kind == .file }.map { base($0.text) }
            return files.isEmpty ? "files" : files.joined(separator: ", ")
        case .search: return (call["pattern"] ?? call["query"]).text
        case .web: return (call["url"] ?? call["query"]).text
        case .webSearch: return call["query"].text
        case .webExtract: return call["urls"]?.array?.map(\.text).joined(separator: ", ") ?? call["url"].text
        case .todos:
            guard let items = (call["todos"] ?? call["plan"])?.array else { return "" }
            let done = items.count { $0["status"]?.string == "completed" }
            return "\(done)/\(items.count) done"
        case .question:
            let first = firstLine(AskParts.plain(call["questions"]?[0]?["question"].text ?? ""), max: 80)
            // In the order it asked them (a JSON object keeps none here).
            let picked = result?.data?["answers"]?.object ?? [:]
            let answers = (call["questions"]?.array ?? []).compactMap { picked[$0["question"].text]?.text }.map { AskParts.plain($0).replacingOccurrences(of: "\n", with: " ") }
            return answers.isEmpty ? first : "\(first) → \(answers.joined(separator: " · "))"
        case .agent: return (call["description"] ?? call["subagent_type"]).text
        case .plan:
            // Its title: the first heading, else its first line.
            let plan = call["plan"].text
            let lines = plan.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
            let heading = lines.first { $0.hasPrefix("#") }.map { $0.drop { $0 == "#" }.trimmingCharacters(in: .whitespaces) }
            return firstLine(heading ?? lines.first ?? "", max: 80)
        case .generic:
            // The first string argument; keys in a stable order since JSON objects have none here.
            let preferred = ["command", "file_path", "path", "query", "pattern", "url", "description", "prompt", "input"]
            let value = preferred.compactMap { call[$0]?.string }.first
                ?? call.args.keys.sorted().compactMap { call[$0]?.string }.first
            return firstLine(value ?? "", max: 80)
        }
    }

    static func body(kind: ToolKind, call: ToolCall, result: ToolResult?) -> ToolBody {
        let failure = result?.isError == true ? result : nil
        switch kind {
        case .shell:
            let description = call["description"].text
            return .shell(command: (call["command"] ?? call["cmd"] ?? call["input"]).text, description: description.isEmpty ? nil : description, output: result)
        case .edit:
            let lines = DiffParser.structuredLines(result?.data?["structuredPatch"])
                ?? DiffParser.replaceLines(before: call["old_string"].text, after: call["new_string"].text)
            return .fileDiff(path: pathArg(call), lines: lines, error: failure)
        case .write:
            let lines = DiffParser.structuredLines(result?.data?["structuredPatch"]) ?? DiffParser.replaceLines(before: "", after: call["content"].text)
            return .fileDiff(path: pathArg(call), lines: lines, error: failure)
        case .patch:
            return .patch(lines: DiffParser.patchLines((call["input"] ?? call["patch"]).text), error: failure)
        case .read:
            return .file(path: pathArg(call), output: result)
        case .search:
            let scope = call["path"].text
            return .search(scope: scope.isEmpty ? nil : scope, output: result)
        case .web, .webSearch, .webExtract:
            let url = call["url"].text
            let prompt = call["prompt"].text
            return .web(url: url.isEmpty ? nil : url, prompt: prompt.isEmpty ? nil : prompt, output: result)
        case .todos:
            let items = (call["todos"] ?? call["plan"])?.array ?? []
            return .checklist(items.map { item in
                let status = item["status"]?.string
                let text = status == "in_progress" ? (item["activeForm"] ?? item["content"] ?? item["step"]).text : (item["content"] ?? item["step"]).text
                return ChecklistItem(text: text, state: status == "completed" ? .done : status == "in_progress" ? .active : .todo)
            })
        case .question:
            let answers = result?.data?["answers"]?.object ?? [:]
            let questions = (call["questions"]?.array ?? []).map { q in
                let options = q["options"]?.array ?? []
                let question = q["question"].text
                return AnsweredQuestion(
                    question: question,
                    choices: options.map { $0["label"].text },
                    descriptions: options.map { $0["description"]?.string },
                    answer: answers[question].map(\.text)
                )
            }
            return .questions(questions, waiting: result == nil)
        case .plan:
            return .plan(call["plan"].text)
        case .agent:
            let prompt = call["prompt"].text
            return .delegated(prompt: prompt.isEmpty ? nil : prompt, result: result?.text)
        case .generic, .waiting:
            return .generic(arguments: call.args.isEmpty ? nil : JSONValue.object(call.args).json(pretty: true), output: result)
        }
    }
}

/// A run of consecutive calls: shown as its last few (the rest a tap away), or, with
/// steps hidden, as one line unless something in it is asking you.
struct ToolGroupSummary: Equatable, Sendable {
    let count: Int
    let running: Bool
    let failed: Int
    /// Counted by themselves: they never ran, so none of them failed.
    let refused: Int
    let asking: Bool

    init(calls: [ToolCall], results: [String: ToolResult], awaitingCall: String?, turnLive: Bool) {
        count = calls.count
        running = turnLive && calls.contains { !results.finished($0.id) }
        failed = calls.count { results[$0.id]?.isError == true && results[$0.id]?.refused != true }
        refused = calls.count { results[$0.id]?.refused == true }
        asking = calls.contains { call in
            call.id == awaitingCall || (ToolKind(name: call.name) == .question && results[call.id] == nil && turnLive)
        }
    }

    /// "4 steps · 1 failed · 1 refused".
    var foldedLabel: String {
        var text = "\(count) step\(count == 1 ? "" : "s")"
        if failed > 0 { text += " · \(failed) failed" }
        if refused > 0 { text += " · \(refused) refused" }
        return text
    }

    /// A run of calls as it's shown: the finished ones next to each other are one line, and what
    /// runs, failed, waits on you or is worth its own row (a question, a plan, a delegated task,
    /// which is a session) stays out of it.
    enum Step: Equatable, Sendable, Identifiable {
        case one(ToolCall)
        case finished([ToolCall])

        var id: String {
            switch self {
            case .one(let call): call.id
            case .finished(let calls): "finished:\(calls[0].id)"
            }
        }
    }

    static func steps(_ calls: [ToolCall], results: [String: ToolResult], awaitingCall: String?) -> [Step] {
        var steps: [Step] = [], run: [ToolCall] = []
        func close() {
            if run.count > 1 { steps.append(.finished(run)) } else { steps += run.map(Step.one) }
            run = []
        }
        for call in calls {
            let folds = switch ToolKind(name: call.name) {
            case .question, .plan, .todos, .agent: false
            default: call.id != awaitingCall && results.finished(call.id) && results[call.id]?.isError != true
            }
            if folds { run.append(call) } else { close(); steps.append(.one(call)) }
        }
        close()
        return steps
    }

    /// What finished steps did, in the order it began: "Read 3 files, ran 2 commands".
    static func said(_ calls: [ToolCall]) -> String {
        var order: [String] = [], said: [String: (one: String, many: String, things: [String])] = [:]
        for call in calls {
            let kind = ToolKind(name: call.name)
            let words: (key: String, one: String, many: String) = switch kind {
            case .shell: ("ran", "ran a command", "ran # commands")
            case .edit, .patch: ("edited", "edited a file", "edited # files")
            case .write: ("wrote", "wrote a file", "wrote # files")
            case .read: ("read", "read a file", "read # files")
            case .search: ("searched", "searched", "searched # times")
            case .web, .webExtract: ("fetched", "fetched a page", "fetched # pages")
            case .webSearch: ("web", "searched the web", "searched the web # times")
            case .waiting: ("waited", "waited for a command", "waited for a command")
            default: ("used", "used a tool", "used # tools")
            }
            if said[words.key] == nil { order.append(words.key); said[words.key] = (words.one, words.many, []) }
            // The same file read twice is one file; the same command run twice is two.
            let path = ToolPresentation.summary(kind: kind, call: call, result: nil)
            if !kind.summaryIsPath || path.isEmpty || said[words.key]?.things.contains(path) == false { said[words.key]?.things.append(path) }
        }
        let text = order.compactMap { said[$0] }.map { $0.things.count == 1 ? $0.one : $0.many.replacing("#", with: "\($0.things.count)") }.joined(separator: ", ")
        return text.prefix(1).uppercased() + text.dropFirst()
    }
}
