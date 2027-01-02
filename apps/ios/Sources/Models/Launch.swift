import Foundation

/// A session's model, effort and permission mode, and how a change applies
/// (`apps/server/web/useLaunch.ts`, `web/ModelPicker.tsx`, `web/agents.ts`): live where the agent
/// has a command for it, else a relaunch of the same conversation (only while idle, with a
/// warning for dangerous modes), else the agent's own picker in its terminal.
struct LaunchState: Equatable, Sendable {
    let preset: PresetDTO?
    let model: PresetDTO.Model?
    let modelLabel: String?
    let effort: String?
    let mode: PresetDTO.Choice?
    let levels: [String]

    /// `preferChosen`: the model was switched through ah since the agent last said what it
    /// runs (`ModelReport`), so the pick is the newer word.
    /// `restarts`: the host can relaunch it. Where it can't, only what changes live is offered.
    init(preset: PresetDTO?, session: SessionDTO?, preferChosen: Bool = false, restarts: Bool = true) {
        let models = preset?.models ?? []
        // What the agent reports it runs beats what it was launched with (a switch in its own
        // terminal changes only that), unless the model was switched through ah since.
        let live = preferChosen && session?.launchModel != nil ? nil : Self.runningModel(models, session?.model)
        let chosen: PresetDTO.Model? = preset.flatMap { p in live ?? (session?.model != nil && !preferChosen ? nil : Self.effectiveModel(p, session?.launchModel)) }
        model = chosen
        // A choice reached through an alias ("fable" for "claude-fable-5-1") is named for the
        // model really running: an alias's label names its newest model, which an older CLI
        // may not have.
        let viaAlias = live != nil && live?.id.lowercased() != session?.model?.lowercased()
        modelLabel = (viaAlias ? Self.shortModel(session?.model) : nil) ?? chosen?.name ?? Self.shortModel(session?.model)
        effort = session?.launchEffort ?? (session?.launchModel != nil ? nil : preset?.defaultEffort)
        let current = preset?.modes?.first { $0.id == (session?.launchMode ?? "default") }
        mode = current
        levels = restarts || preset?.switchEffort != nil ? preset.map { Self.levels($0, model: chosen?.id) } ?? [] : []
        self.preset = restarts ? preset : preset?.changingLive(mode: current)
    }

    /// The effort levels a model takes: its own list, else the agent's.
    static func levels(_ preset: PresetDTO, model: String?) -> [String] {
        (preset.models?.first { $0.id == model }?.efforts) ?? preset.effort?.levels ?? []
    }

    static func runningModel(_ models: [PresetDTO.Model], _ running: String?) -> PresetDTO.Model? {
        guard let running, !running.isEmpty else { return nil }
        let id = running.lowercased()
        return models.first { $0.id.lowercased() == id } ?? models.first { $0.id.count >= 4 && $0.id != "default" && id.contains($0.id.lowercased()) }
    }

    /// The model in effect: the chosen one, else the harness default.
    static func effectiveModel(_ preset: PresetDTO, _ id: String?) -> PresetDTO.Model? {
        let models = preset.models ?? []
        if let match = models.first(where: { $0.id == id }) { return match }
        if let id, id != "default" { return PresetDTO.Model(id: id, name: id, description: nil, efforts: nil, isDefault: nil) }
        return models.first { $0.isDefault == true }
    }

    private static let vendors: Set<String> = ["claude", "codex", "openai", "gpt", "gemini", "google", "grok", "xai", "muse", "meta", "hermes", "opencode", "anthropic", "kimi", "moonshot", "qwen", "mistral"]

    /// "claude-haiku-4-5-20251001" → "Haiku 4.5", "gpt-6.1-sol" → "6.1 Sol", "muse-wonder-full-1.0" → "Wonder Full 1.0".
    static func shortModel(_ model: String?) -> String? {
        guard var raw = model?.trimmingCharacters(in: .whitespaces) else { return nil }
        if raw.lowercased().hasSuffix("[1m]") { raw = String(raw.dropLast(4)) }
        guard !raw.isEmpty, raw.lowercased() != "default" else { return nil }
        let separators = CharacterSet(charactersIn: "-_/: +")
        let tokens = raw.components(separatedBy: separators).filter { t in
            !t.isEmpty && !(t.count >= 6 && t.allSatisfy(\.isNumber)) && t.lowercased() != "latest"
        }
        guard !tokens.isEmpty else { return nil }
        let kept = tokens.filter { !vendors.contains($0.lowercased()) }
        let parts = kept.isEmpty ? tokens : kept
        func title(_ t: String) -> String { t.first!.isNumber ? t : t.prefix(1).uppercased() + t.dropFirst().lowercased() }
        let family = parts[0]
        let rest = parts.dropFirst()
        let nums = rest.filter { $0.first!.isNumber }
        let word = rest.first { !$0.first!.isNumber && $0.lowercased() != family.lowercased() }
        // A qualifier said before the version stays there: "Wonder Full 1.0", but "Spark 1.3 Contributor".
        let before = word.map { w in rest.firstIndex(of: w)! < (rest.firstIndex { $0.first!.isNumber } ?? rest.endIndex) } ?? false
        var out = [title(family)]
        if let word, before { out.append(title(word)) }
        if !nums.isEmpty { out.append(nums.joined(separator: ".")) }
        if let word, !before { out.append(title(word)) }
        let label = out.joined(separator: " ")
        return label.count > 20 ? String(label.prefix(19)) + "…" : label
    }

    enum Setting: String, Sendable { case model, effort, mode }

    struct Change: Equatable, Sendable {
        var model: String? = nil
        var effort: String? = nil
        var mode: String? = nil
        /// A working or waiting session is stopped for it, and carries on after (`relaunchInterrupt`).
        var interrupt = false
    }

    /// What applying a choice takes, decided before anything is sent.
    enum Plan: Equatable, Sendable {
        case nothing
        /// The agent switches live (`/api/sessions/:uid/switch`); may be queued until it's free.
        case switchLive(Change)
        /// Restart the conversation with it (`/relaunch`); confirm first.
        case relaunch(Change, title: String, body: String, dangerous: Bool)
        /// Only the agent's own picker can do it (`/settings`), shown in its terminal.
        case terminalPicker(Setting)
        /// The server refuses a relaunch while the session works, waits or has a queue (but
        /// into a mode, on a host that stops the turn for it).
        case waitUntilIdle
        /// A live mode cycle, falling back to a relaunch (`/mode`).
        case switchMode(id: String, confirmDangerous: Bool)
    }

    func describe(_ change: Change) -> String {
        if change.model == "default" { return "the default model" }
        if let model = change.model { return preset?.models?.first { $0.id == model }?.name ?? model }
        if let mode = change.mode { return "\(preset?.modes?.first { $0.id == mode }?.name ?? mode) mode" }
        return change.effort == "default" ? "default effort" : "\(change.effort ?? "") effort"
    }

    /// A model or effort choice (`choose`).
    func plan(_ requested: Change, session: SessionDTO?) -> Plan {
        guard let preset, session != nil else { return .nothing }
        var change = requested
        let isModel = change.model != nil
        let live = isModel ? preset.switchModel : preset.switchEffort
        if (isModel ? change.model : change.effort) == "default", live != nil, (isModel ? preset.resetModel : preset.resetEffort) == nil {
            guard let named = isModel ? preset.defaultModel : preset.defaultEffort else { return .terminalPicker(isModel ? .model : .effort) }
            change = isModel ? Change(model: named) : Change(effort: named)
        }
        if live != nil {
            if let m = change.model, m != model?.id { return .switchLive(Change(model: m)) }
            if let e = change.effort, e != (effort ?? "default") { return .switchLive(Change(effort: e)) }
            return .nothing
        }
        return relaunchPlan(change, session: session!)
    }

    /// Permission mode (`chooseMode`). `stopsTurn`: the host stops a working or waiting
    /// session for a relaunch into a mode (`relaunchInterrupt`).
    func planMode(_ id: String, session: SessionDTO?, stopsTurn: Bool = false) -> Plan {
        guard let preset, let session, let target = preset.modes?.first(where: { $0.id == id }), id != mode?.id else { return .nothing }
        guard preset.modeCycle != nil else { return relaunchPlan(Change(mode: id), session: session, stopsTurn: stopsTurn) }
        return .switchMode(id: id, confirmDangerous: target.dangerous == true)
    }

    func relaunchPlan(_ change: Change, session: SessionDTO, stopsTurn: Bool = false) -> Plan {
        let same = change.model != nil ? change.model == model?.id : change.mode != nil ? change.mode == mode?.id : change.effort == (effort ?? "default")
        if same { return .nothing }
        // Only a mode: a model or effort change can wait for the turn to end.
        let interrupt = Self.engaged(session) && change.mode != nil && stopsTurn
        if Self.engaged(session) && !interrupt { return .waitUntilIdle }
        let what = describe(change)
        let dangerous = change.mode.flatMap { m in preset?.modes?.first { $0.id == m }?.dangerous } ?? false
        let restarts = interrupt ? "\(preset?.name ?? "The agent") stops what it’s doing, restarts with the new setting and carries on" : "The session restarts with the new setting"
        let body = (dangerous ? "It will run any command and edit any file without asking. " : "") + restarts + "; the conversation, queue and snapshots carry over."
        var go = change
        go.interrupt = interrupt
        return .relaunch(go, title: interrupt ? "Stop and Relaunch with \(what)?" : "Relaunch with \(what)?", body: body, dangerous: dangerous)
    }

    /// Working, waiting or holding queued prompts: what a relaunch waits out.
    static func engaged(_ session: SessionDTO) -> Bool {
        session.status == .busy || session.status == .waiting || session.queued > 0
    }

    /// What the red shield in a session's header says while a dangerous permission mode is in
    /// force; nil while the agent asks before it acts.
    var warning: String? {
        guard mode?.dangerous == true else { return nil }
        return "\(preset?.name ?? "The agent") runs with permission checks off"
    }

    /// Where a change of this setting happens, for the picker's footer.
    func footer(_ setting: Setting) -> String {
        switch setting {
        case .model: return preset?.switchModel != nil ? "Changes this session" : "Restarts this session with it"
        case .effort: return preset?.switchEffort != nil ? "Changes this session" : "Restarts this session with it"
        case .mode: return preset?.modeCycle != nil ? "Changes this session" : "Restarts this session with it"
        }
    }

    static let effortHints: [String: String] = [
        "none": "No extra reasoning", "minimal": "Fastest, least reasoning", "low": "Fast responses with lighter reasoning",
        "medium": "Balanced speed and depth", "high": "Deeper reasoning for harder problems", "xhigh": "Extended reasoning for long, agentic work",
        "max": "Maximum reasoning", "ultra": "Everything it has",
        "ultracode": "Extra-high effort with multi-agent orchestration",
        "persistent": "Runs autonomously for hours until verified",
    ]

    /// How a level reads: by its name, but "xhigh" capitalized read like a typo.
    static func effortName(_ level: String) -> String {
        level.lowercased() == "xhigh" ? "Extra high" : level.capitalized
    }
}

/// Composer completion (`apps/server/web/Suggest.tsx`): "/" at the start lists slash commands,
/// "@" after a space lists project files, "#" after a space lists sessions to reference.
struct CompletionTrigger: Equatable, Sendable {
    enum Kind: String, Sendable { case slash, file, session }
    let kind: Kind
    let query: String
    /// UTF-16 offsets of the text the pick replaces.
    let start: Int
    let end: Int

    static func at(_ text: String, caret: Int) -> CompletionTrigger? {
        let utf16 = Array(text.utf16)
        guard caret >= 0, caret <= utf16.count else { return nil }
        let before = String(decoding: utf16[..<caret], as: UTF16.self)
        if before.hasPrefix("/") {
            let query = String(before.dropFirst())
            if query.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "_" || $0 == ":" || $0 == "." || $0 == "-" }) {
                return CompletionTrigger(kind: .slash, query: query, start: 0, end: caret)
            }
        }
        // Match Web `Suggest.tsx` precedence: check `@` file mentions first, then `#` session mentions.
        for (ch, kind) in [("@" as Character, Kind.file), ("#" as Character, Kind.session)] {
            guard let idx = before.lastIndex(of: ch) else { continue }
            let query = String(before[before.index(after: idx)...])
            if query.contains(where: { $0.isWhitespace || $0 == ch }) { continue }
            if idx != before.startIndex, !before[before.index(before: idx)].isWhitespace { continue }
            let start = caret - query.utf16.count - 1
            return CompletionTrigger(kind: kind, query: query, start: start, end: caret)
        }
        return nil
    }

    struct Item: Equatable, Sendable, Hashable {
        let value: String
        let label: String
        let detail: String?
    }

    /// Ranked slash commands (`rankCommands` in web/suggestRank.ts): an exact alias,
    /// then a name prefix, then a name that contains the query or an alias that
    /// starts with it, then the description. `/t` is /theme; `/c` stays /compact.
    static func rank(_ commands: [SlashCommand], query: String) -> [Item] {
        let q = query.lowercased()
        return commands.compactMap { c -> (SlashCommand, Int)? in
            let score = commandScore(c, query: q)
            return score > 0 ? (c, score) : nil
        }
        .enumerated().sorted { a, b in a.element.1 != b.element.1 ? a.element.1 > b.element.1 : a.offset < b.offset }
        // The whole menu for this session, not a first page of it.
        .prefix(400)
        .map { pair in
            let c = pair.element.0
            let detail = [c.description, c.source == "built-in" ? "" : c.source].filter { !$0.isEmpty }.joined(separator: " · ")
            return Item(value: "/\(c.name) ", label: "/\(c.name)", detail: detail.isEmpty ? nil : detail)
        }
    }

    /// Same scores as web/suggestRank.ts. An alias is the trailing `(/clear)`.
    private static func commandScore(_ command: SlashCommand, query: String) -> Int {
        if query.isEmpty { return 1 }
        let name = command.name.lowercased()
        let byName = name.hasPrefix(query) ? 3 : name.contains(query) ? 2 : 0
        let byText = command.description.lowercased().contains(query) ? 1 : 0
        // Another's description may end in a command's name too: that's no alias of its own.
        return max(byName, byText, command.source == "built-in" ? aliasScore(command.description, query: query) : 0)
    }

    /// 4 when the query is an alias, 2 when an alias starts with it.
    private static func aliasScore(_ description: String, query: String) -> Int {
        guard !query.isEmpty, description.hasSuffix(")"), let open = description.range(of: "(/", options: .backwards) else { return 0 }
        let inside = description[open.upperBound..<description.index(before: description.endIndex)]
        var prefix = 0
        for alias in inside.split(separator: ", /") {
            let a = alias.lowercased()
            if a == query { return 4 }
            if a.hasPrefix(query) { prefix = 2 }
        }
        return prefix
    }

    static func files(_ paths: [String]) -> [Item] {
        paths.prefix(40).map { Item(value: "@\($0) ", label: $0, detail: nil) }
    }

    static func sessions(_ rows: [SessionRow], query: String, currentUid: String, currentSpace: String?) -> [Item] {
        let q = query.lowercased()
        let ranked: [(row: SessionRow, score: Int)] = rows.compactMap { row in
            guard row.uid != currentUid else { return nil }
            let title = row.title.lowercased()
            let space = (row.spaceName ?? row.dto.project).lowercased()
            let uid = row.uid.lowercased()
            let textScore = q.isEmpty ? 1 : title.hasPrefix(q) ? 4 : title.contains(q) ? 3 : uid.hasPrefix(q) ? 2 : space.contains(q) ? 1 : 0
            guard textScore > 0 else { return nil }
            let isWorker = row.dto.supervision?.managedBy == currentUid ? 20 : 0
            let sameSpace = (currentSpace != nil && row.spaceName == currentSpace) ? 10 : 0
            let isChief = row.dto.supervision?.role == .chief ? 2 : 0
            return (row, textScore + isWorker + sameSpace + isChief)
        }
        // The most recent first; among equally recent, the closer match and relation.
        .sorted { a, b in
            if a.row.dto.activity != b.row.dto.activity { return a.row.dto.activity > b.row.dto.activity }
            return a.score > b.score
        }
        return ranked.prefix(20).map { pair in
            let r = pair.row
            let roleTag: String? = r.dto.supervision?.role == .chief
                ? "Chief"
                : r.dto.supervision?.managedBy == currentUid
                    ? "Sub-session"
                    : r.dto.supervision?.role?.rawValue
            let detail = [roleTag, r.spaceName, r.spaceName == r.dto.project ? nil : r.dto.project, r.dto.agent ?? "shell", r.uid]
                .compactMap { $0 }
                .filter { !$0.isEmpty }
                .joined(separator: " · ")
            return Item(value: "#\(r.uid) ", label: r.title, detail: detail)
        }
    }

    /// The text with the pick in place, and where the caret goes.
    func applying(_ item: Item, to text: String) -> (text: String, caret: Int) {
        let utf16 = Array(text.utf16)
        let head = String(decoding: utf16[..<start], as: UTF16.self)
        let tail = String(decoding: utf16[min(end, utf16.count)...], as: UTF16.self)
        return (head + item.value + tail, start + item.value.utf16.count)
    }
}

// MARK: New session options beyond the presets (`apps/server/web/NewDialog.tsx`, `ModelPicker.tsx`)

extension LaunchState {
    /// The agent takes a model it doesn't list ("Other model version").
    static func takesCustomModel(_ preset: PresetDTO) -> Bool { preset.modelArgs != nil }

    /// A model id typed by hand: a letter or digit, then letters, digits and `_ . : / @ -`,
    /// 80 characters at most (the web's `/^[A-Za-z0-9][\w.:/@-]{0,79}$/`).
    static func isValidModelID(_ id: String) -> Bool {
        let scalars = Array(id.unicodeScalars)
        guard let first = scalars.first, scalars.count <= 80, first.isASCII, first.properties.isAlphabetic || ("0"..."9").contains(first) else { return false }
        return scalars.dropFirst().allSatisfy { s in
            s.isASCII && (s.properties.isAlphabetic || ("0"..."9").contains(s) || "_.:/@-".unicodeScalars.contains(s))
        }
    }

    /// The model a new session asks for: a valid typed id wins over the list; the
    /// default (or nothing) sends nothing, so the agent's own default stays in charge.
    /// Collapses a managed worktree path (`<parent>/.worktrees/<repo>/<slug>[/sub]`) back to its
    /// main repository (`<parent>/<repo>`), so worktrees never appear in New Session or Space headers.
    static func canonicalProjectPath(_ path: String) -> String {
        guard let range = path.range(of: "/.worktrees/") else { return path }
        let parent = String(path[..<range.lowerBound])
        let rest = path[range.upperBound...]
        let parts = rest.split(separator: "/", omittingEmptySubsequences: true)
        guard parts.count >= 2 else { return path }
        return "\(parent)/\(parts[0])"
    }

    /// Where a new session starts by default: the project of the most recently active
    /// session that has one (`newestProject` in `apps/server/web/NewDialog.tsx`).
    static func newestProject(_ rows: [SessionRow]) -> String? {
        rows
            .filter { !$0.dto.projectPath.isEmpty }
            .max { $0.dto.activity < $1.dto.activity }
            .map { canonicalProjectPath($0.dto.projectPath) }
    }

    /// What New session remembers per agent and puts back next time: model and effort as
    /// chosen, and the permission mode unless it's a dangerous one (that's always a choice
    /// made on purpose, never a leftover).
    /// `hub`: the host's own preset, when `preset` is another machine's (`fitting`).
    static func remembered(_ memory: DevicePreferences.LaunchMemory?, preset: PresetDTO, hub: PresetDTO? = nil) -> (mode: String, model: String?, effort: String?) {
        guard let memory else { return ("default", preset.defaultModel, preset.defaultEffort) }
        let mode = preset.modes?.first { $0.id == memory.mode && $0.dangerous != true }?.id ?? "default"
        let model = memory.model.flatMap { id in (preset.models ?? []).contains { $0.id == id } || (takesCustomModel(preset) && isValidModelID(id) && hub?.models?.contains { $0.id == id } != true) ? id : nil } ?? preset.defaultModel
        return (mode, model, effort(for: model, preset: preset, chosen: memory.effortsByModel, current: preset.defaultEffort))
    }

    /// What was chosen, as `preset` takes it: an agent's on the machine just picked, and what of it
    /// that one doesn't have, by name. A model not in its list can be one typed by hand; one that's in
    /// the list it was picked from (`before`) or the host's own (`hub`) isn't.
    static func fitting(mode: String, model: String?, effort: String?, before: PresetDTO?, preset: PresetDTO, hub: PresetDTO?) -> (mode: String, model: String?, effort: String?, lacks: [String]) {
        var lacks: [String] = []
        let modeThere = mode == "default" || preset.modes?.contains { $0.id == mode } == true
        if !modeThere { lacks.append([before, hub].lazy.compactMap { $0?.modes?.first { $0.id == mode }?.name }.first ?? mode) }
        let listed = [before, hub].lazy.compactMap { $0?.models?.first { $0.id == model } }.first
        let modelThere = model.map { id in preset.models?.contains { $0.id == id } == true || (listed == nil && takesCustomModel(preset) && isValidModelID(id)) } ?? true
        // An agent's own default gives way to the default there: nobody chose it.
        if !modelThere, model != before?.defaultModel { lacks.append(listed?.name ?? model ?? "") }
        let next = modelThere && model != before?.defaultModel ? model : preset.defaultModel
        let levels = levels(preset, model: next)
        let effortThere = effort.map(levels.contains) ?? true
        if !effortThere, let effort, effort != before?.defaultEffort { lacks.append("\(effort) effort") }
        let kept = effortThere && effort != before?.defaultEffort ? effort : preset.defaultEffort.flatMap { levels.contains($0) ? $0 : nil }
        return (modeThere ? mode : "default", next, kept, lacks)
    }

    /// The effort that goes with a model: the one last chosen with it, else the one already
    /// picked when this model takes it, else Default.
    static func effort(for model: String?, preset: PresetDTO, chosen: [String: String], current: String?) -> String? {
        let levels = levels(preset, model: model)
        if let last = chosen[model ?? "default"] {
            if last == "default" { return nil }
            if levels.contains(last) { return last }
        }
        return current.flatMap { levels.contains($0) ? $0 : nil }
    }

    /// What New session keeps after a start: the choices, and the effort beside the model it
    /// went with, so each model comes back with its own.
    static func remembering(_ memory: DevicePreferences.LaunchMemory?, mode: String, model: String?, effort: String?) -> DevicePreferences.LaunchMemory {
        var efforts = memory?.effortsByModel ?? [:]
        efforts[model ?? "default"] = effort ?? "default"
        return .init(mode: mode, model: model, effort: effort, efforts: efforts, trustOff: memory?.trustOff)
    }

    /// Whether the host answers this agent's folder-trust prompt with yes: it does until you turn it off.
    static func trusts(_ memory: DevicePreferences.LaunchMemory?) -> Bool { memory?.trustOff != true }

    /// Turned on or off for this agent, kept as you do it: a page closed without a start keeps it too.
    static func trusting(_ memory: DevicePreferences.LaunchMemory?, _ on: Bool) -> DevicePreferences.LaunchMemory {
        var memory = memory ?? .init()
        memory.trustOff = on ? nil : true
        return memory
    }

    /// A fork's request (`apps/server/web/ForkDialog.tsx`): the name and first message when given,
    /// the permission mode when the agent has a choice, and model or effort only where they
    /// differ from what the parent runs ("default" clears an inherited one).
    static func forkRequest(name: String, prompt: String, mode: String, modes: Int, inherited: (model: String?, effort: String?), picked: (model: String?, effort: String?)) -> ForkRequest {
        var request = ForkRequest()
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let prompt = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        if !name.isEmpty { request.name = name }
        if !prompt.isEmpty { request.prompt = prompt }
        if modes > 1 { request.mode = mode }
        if picked.model != inherited.model { request.model = picked.model ?? "default" }
        if picked.effort != inherited.effort { request.effort = picked.effort ?? "default" }
        return request
    }

    static func chosenModel(listed: String?, typed: String, preset: PresetDTO) -> String? {
        let custom = typed.trimmingCharacters(in: .whitespaces)
        if takesCustomModel(preset), !custom.isEmpty, isValidModelID(custom) { return custom }
        return listed != nil && listed != preset.defaultModel ? listed : nil
    }

    /// The tmux sessions to offer and which one starts chosen: the host's default when it
    /// exists, else the first; nil when there are none (a new one must be named).
    static func tmuxChoices(sessions: [String], defaultSession: String) -> (choices: [String], initial: String?) {
        (sessions, sessions.contains(defaultSession) ? defaultSession : sessions.first)
    }
}

/// The tmux session a new one goes into: its host's own choice, read from its state whenever that's here, until you pick one
/// or name a new one. Copied once as the page opened, it stayed empty where that came later, and nothing could be started.
struct TmuxChoice: Equatable, Sendable {
    /// Nil until you pick; nil inside it is "New…".
    private var picked: String??
    private var typed: String?

    /// Nil: a new one, by `name`.
    func session(on state: HubStateDTO?) -> String? {
        if let picked { return picked }
        return typed?.isEmpty == false ? nil : first(on: state)
    }
    func name(on state: HubStateDTO?) -> String { typed ?? (first(on: state) == nil ? state?.defaultSession ?? "" : "") }

    mutating func pick(_ session: String?) { picked = .some(session) }
    /// A field also writes back what it was given, which is no name of yours.
    mutating func write(_ name: String, on state: HubStateDTO?) { if name != self.name(on: state) { typed = name } }

    /// Pressed: what stood there is what's asked for, also after a wait, and when it's asked for again.
    mutating func hold(on state: HubStateDTO?) {
        if let session = session(on: state) { picked = .some(session) } else { typed = name(on: state) }
    }

    private func first(on state: HubStateDTO?) -> String? {
        LaunchState.tmuxChoices(sessions: state?.sessions ?? [], defaultSession: state?.defaultSession ?? "").initial
    }
}

/// Which says the model last: the pick made through ah (the session's `launchModel`) or what
/// the agent last reported it runs (`model`). The agent reports only with what it writes, so
/// after a switch mid-turn the chips went on naming the model before it until the next reply.
struct ModelReport: Equatable, Sendable {
    private var chosen: String?
    private var reported: String?
    private var seen = false
    private(set) var pickIsNewer = false

    mutating func take(chosen: String?, reported: String?) {
        defer {
            self.chosen = chosen
            self.reported = reported
            seen = true
        }
        // What a session already says when it's opened: no telling which came first.
        guard seen else { return }
        if reported != self.reported {
            pickIsNewer = false
        } else if chosen != self.chosen, chosen != nil {
            pickIsNewer = true
        }
    }
}

extension PresetDTO {
    /// The same agent with only the settings it changes without a restart, and the mode it's in.
    fileprivate func changingLive(mode: Choice?) -> PresetDTO {
        PresetDTO(
            id: id, name: name, command: command, resume: resume, modes: modeCycle == nil ? mode.map { [$0] } : modes,
            models: switchModel == nil ? nil : models, effort: switchEffort == nil ? nil : effort, defaultModel: defaultModel, defaultEffort: defaultEffort,
            switchModel: switchModel, switchEffort: switchEffort, resetModel: resetModel, resetEffort: resetEffort, modeCycle: modeCycle,
            modelArgs: switchModel == nil ? nil : modelArgs, settingsCommands: settingsCommands, feed: feed, available: available, hidden: hidden, trust: trust)
    }
}
