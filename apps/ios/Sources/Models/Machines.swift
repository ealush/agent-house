import Foundation

// Which machine of a House a session starts on, and where (docs/spec/20-one-house.md, HSE-7):
// the choices New session and Move to Another Machine make, apart from their screens.

/// The machines sessions can run on: the hub and the ones that joined it. There only when at
/// least one has, on a host that says what each can run.
struct Machines: Equatable, Sendable {
    let hub: ExecutionHostDTO
    let joined: [ExecutionHostDTO]
    /// A session can be moved from one to another.
    let moves: Bool
    /// Files go to any of them, and are read there.
    let files: Bool
    /// A session's unfinished work goes with it.
    let brings: Bool

    /// `chosen`: the joined machine picked already. Should the last one leave with it picked,
    /// there's still the hub (which lists nothing then, itself neither) to choose in its place.
    init?(_ state: HubStateDTO?, chosen: String? = nil) {
        guard let state, state.supports("multiHostExecution", version: 3) else { return nil }
        let joined = (state.executionHosts ?? []).filter { $0.kind == "runner" }
        guard !joined.isEmpty || chosen != nil else { return nil }
        let alone = joined.isEmpty ? ExecutionHostDTO(id: "", name: state.hostname, kind: "local", online: true) : nil
        guard let hub = state.executionHosts?.first(where: { $0.kind == "local" }) ?? alone else { return nil }
        self.hub = hub
        self.joined = joined
        moves = state.supports("multiHostExecution", version: 4)
        files = state.supports("multiHostExecution", version: 6)
        brings = state.supports("moveWork")
    }

    /// The machines a page about one of them (Usage, Worktrees) can be asked for.
    static func pages(_ state: HubStateDTO?) -> Machines? {
        state?.supports("multiHostExecution", version: 7) == true ? Machines(state) : nil
    }

    /// The machines a job can start an agent on.
    static func jobs(_ state: HubStateDTO?, chosen: String? = nil) -> Machines? {
        state?.supports("multiHostExecution", version: 8) == true ? Machines(state, chosen: chosen) : nil
    }

    /// The host can have machines join it, whether or not one has (Settings → Hosts).
    static func managed(_ state: HubStateDTO?) -> Bool { state?.supports("multiHostExecution", version: 2) == true }

    var all: [ExecutionHostDTO] { [hub] + joined }

    /// A machine by id; nil is the hub.
    func machine(_ id: String?) -> ExecutionHostDTO? {
        guard let id else { return hub }
        return all.first { $0.id == id }
    }

    /// A joined machine by id; nil for the hub's own, and for one that's gone.
    func joinedMachine(_ id: String?) -> ExecutionHostDTO? { joined.first { $0.id == id } }
}

/// What works for something by the machine it's on: all of it on the host itself, and on a joined
/// machine what the host carries there. A screen leaves out the rest.
struct MachineReach: Equatable, Sendable {
    /// The joined machine; nil: the host itself.
    let machine: SessionHostDTO?
    /// Fork, relaunch, snapshots, its terminal, preview, usage, branches, restore, a side chat.
    let actions: Bool
    /// Its files: opening, browsing and attaching them.
    let files: Bool
    /// Its stack, commits and reviews: made of the host's own clone of its repository.
    let reviews: Bool

    static let here = MachineReach(nil, on: nil)
    /// On one of the House's machines, not known which yet: nothing is read off the wrong one.
    static let unknown = MachineReach(machine: nil, actions: false, files: false, reviews: false)

    private init(machine: SessionHostDTO?, actions: Bool, files: Bool, reviews: Bool) {
        self.machine = machine
        self.actions = actions
        self.files = files
        self.reviews = reviews
    }

    init(_ machine: SessionHostDTO?, on state: HubStateDTO?) {
        self.machine = machine
        actions = machine == nil || state?.supports("multiHostExecution", version: 5) == true
        files = machine == nil || state?.supports("multiHostExecution", version: 6) == true
        reviews = machine == nil || state?.supports("multiHostExecution", version: 9) == true
    }

    /// What opens in this host's own tmux: never another machine's.
    var isHere: Bool { machine == nil && actions }
    /// Why nothing can be attached, in a few words; nil when it can.
    var noFiles: String? { files ? nil : machine.map { MachineChoice.noFiles(on: $0.name) } }
}

extension ExecutionHostDTO {
    var isHub: Bool { kind == "local" }
    /// A session can start on it, or move to it, now.
    var takesSessions: Bool { online && draining != true }

    /// Why it takes no sessions now, as its row says it; nil when it does.
    var stateWord: String? {
        if !online { return "Unavailable" }
        return draining == true ? "Draining" : nil
    }

    /// The same as a sentence's start: "mac is unavailable".
    var stateLine: String? {
        if !online { return "\(name) is unavailable" }
        return draining == true ? "\(name) is draining: it takes no new sessions" : nil
    }
}

/// Where New session starts, and what it says about it.
struct MachineChoice: Equatable, Sendable {
    /// A joined machine's id; nil: the hub.
    var machine: String?
    var folder: String
    /// Why it isn't the machine last used.
    var note: String? = nil

    /// What New session opens on for the project at `asked`: the machine you last started a
    /// session on there, with the project's folder on it. One that can't take a session now
    /// isn't picked, and neither is one the first message's files (`holdsFiles`) can't go to or
    /// that lacks the agent asked for (`lacks`): it stays on the hub and says why.
    ///
    /// `seenOn`: the joined machine that folder is known from, when no session of the hub's is in
    /// it. It stands in for a project you've started nothing on yourself (a Chief did).
    static func opening(_ asked: String, machines: Machines, project: ProjectMachinesDTO?, seenOn: String? = nil, holdsFiles: Bool = false, lacks: ((ExecutionHostDTO) -> String?)? = nil) -> MachineChoice {
        let folders = project?.folders ?? [:]
        var stay = MachineChoice(machine: nil, folder: hubFolder(asked, hub: machines.hub, folders: folders))
        guard let there = machines.joinedMachine(project?.last ?? seenOn) else { return stay }
        if let line = there.stateLine {
            stay.note = "\(line). This starts on \(machines.hub.name)."
        } else if holdsFiles, !machines.files {
            stay.note = "Files can’t go to \(there.name) yet. This starts on \(machines.hub.name)."
        } else if let agent = lacks?(there) {
            stay.note = "\(there.name) doesn’t have \(agent). This starts on \(machines.hub.name)."
        } else {
            return MachineChoice(machine: there.id, folder: folder(on: there, from: asked, folders: folders))
        }
        return stay
    }

    /// A folder asked for that is another machine's, as the hub has it; any other stays as it is.
    private static func hubFolder(_ asked: String, hub: ExecutionHostDTO, folders: [String: String]) -> String {
        guard let own = folders[hub.id], folders.contains(where: { $0.key != hub.id && $0.value == asked }) else { return asked }
        return own
    }

    /// The machine it was on before this one, its folder there, and the folder that became here.
    struct Before: Equatable, Sendable {
        let machine: String
        let folder: String
        let became: String
    }

    /// The folder after changing to `machine`: the project's folder there when it's known, else
    /// the same path where sessions may start, else the first folder they may. Going straight
    /// back (`before`) puts back the folder that was there.
    static func folder(on machine: ExecutionHostDTO, from folder: String, folders: [String: String], before: Before? = nil) -> String {
        if let before, before.machine == machine.id, before.became == folder { return before.folder }
        if let known = folders[machine.id] { return known }
        let path = folder.trimmingCharacters(in: .whitespaces)
        guard !path.isEmpty, let roots = machine.roots, let first = roots.first else { return folder }
        return roots.contains { holds($0, path) } ? folder : first
    }

    /// `path` is `root` or inside it, as both are written (from `~` or absolute): two machines'
    /// homes aren't compared.
    private static func holds(_ root: String, _ path: String) -> Bool {
        guard !path.split(separator: "/").contains("..") else { return false }
        func clean(_ p: String) -> String { p.count > 1 && p.hasSuffix("/") ? String(p.dropLast()) : p }
        let root = clean(root), path = clean(path)
        return path == root || path.hasPrefix(root == "/" ? "/" : root + "/")
    }

    /// The joined machine `folder` is known from: its newest session's, when none of the hub's
    /// own sessions is in that folder.
    static func seen(_ folder: String, rows: [SessionRow]) -> String? {
        let there = rows.filter { $0.isLocal && LaunchState.canonicalProjectPath($0.dto.projectPath) == folder }
        guard !there.contains(where: { $0.dto.host == nil }) else { return nil }
        return there.max { $0.dto.activity < $1.dto.activity }?.dto.host?.id
    }

    /// The agents to offer: the hub's, as installed and shown there; on a joined machine the ones
    /// it can run, whether or not the hub can, with its own models, efforts and modes. A machine too
    /// old to say those has the hub's.
    static func presets(_ all: [PresetDTO], on machine: ExecutionHostDTO?) -> [PresetDTO] {
        guard let machine, !machine.isHub else { return all.filter(\.offered) }
        guard let own = machine.presets?.list else { return all.filter { $0.hidden != true && machine.agents?.contains($0.id) == true } }
        return own.filter { $0.offered && machine.agents?.contains($0.id) == true }.map { there in there.switched(as: all.first { $0.id == there.id }) }
    }

    /// Said when the machine picked doesn't have what was chosen for its agent.
    static func lackingNote(_ agent: String, on machine: String, lacks: [String]) -> String? {
        lacks.isEmpty ? nil : "\(agent) on \(machine) doesn’t have \(lacks.joined(separator: " or ")): its own default is used."
    }

    /// Why a session can't start in the folder a machine was asked about (nil: the host itself).
    static func folderProblem(_ state: DirState?, on joined: ExecutionHostDTO?) -> String? {
        switch state {
        case .file: return "That’s a file, not a folder."
        case .missing: return "No such folder. A new one goes inside a folder that exists."
        case .outside:
            guard let joined else { return "Agent House creates folders only inside the browsable folders (files.roots in the config)." }
            return "\(joined.name) creates folders only inside \((joined.roots ?? []).joined(separator: ", "))."
        case .dir, .new, nil: return nil
        }
    }

    /// Why files can't be attached there, in a few words.
    static func noFiles(on name: String) -> String { "Files can’t go to \(name) yet" }
}

private extension PresetDTO {
    /// With how `hub` switches it while it runs (`/model`), which a machine doesn't say: the same agent.
    func switched(as hub: PresetDTO?) -> PresetDTO {
        PresetDTO(
            id: id, name: name, command: command, resume: resume, modes: modes, models: models, effort: effort,
            defaultModel: defaultModel, defaultEffort: defaultEffort, switchModel: hub?.switchModel, switchEffort: hub?.switchEffort,
            resetModel: hub?.resetModel, resetEffort: hub?.resetEffort, modeCycle: hub?.modeCycle, modelArgs: modelArgs,
            settingsCommands: hub?.settingsCommands, feed: feed, available: available, hidden: hidden, trust: trust, version: version)
    }
}

/// One start and its name (`requestId`): a press of Send names a start, and pressing again when
/// the answer was lost asks about the same one, so it's never started twice. Any other answer
/// ends it, and so does asking for something else.
struct LaunchAttempt: Equatable, Sendable {
    private(set) var unsettled: NewSessionRequest?

    /// `request` with its name, when it goes to a joined machine.
    mutating func name(_ request: NewSessionRequest, fresh: () -> String = { UUID().uuidString.lowercased() }) -> NewSessionRequest {
        guard request.placement != nil else {
            unsettled = nil
            return request
        }
        var named = request
        if let unsettled {
            named.requestId = unsettled.requestId
            if named == unsettled { return named }
        }
        named.requestId = fresh()
        unsettled = named
        return named
    }

    /// How it ended: forgotten unless it may have started all the same.
    mutating func ended(_ error: APIError?) {
        if error.map(Self.mayHaveStarted) != true { unsettled = nil }
    }

    /// The host was asked and nobody knows what came of it (`launch_uncertain`, or no answer).
    static func mayHaveStarted(_ error: APIError) -> Bool {
        switch error {
        case .transport, .decoding, .server(status: 504, _): return true
        default: return false
        }
    }

    /// What a start that didn't answer with a session says.
    static func words(_ error: APIError, for request: NewSessionRequest) -> String {
        guard request.placement != nil, mayHaveStarted(error) else { return "Couldn’t start it: \(error.message)" }
        // `launch_uncertain` is the host's own account of it.
        if case .server = error { return error.message }
        return "\(error.message) It may have started: sending again won’t start a second one."
    }
}

/// Whether a session can move to another machine, and what stands in the way for now.
enum MoveRules {
    /// The agents that can pick a conversation up on another machine.
    static let agents: Set<String> = ["claude", "codex", "muse"]

    /// Offered for one of these agents' sessions on the hub or a joined machine that's there.
    static func offered(agent: String?, on host: SessionHostDTO?, machines: Machines?) -> Bool {
        guard let machines, machines.moves, let agent, agents.contains(agent) else { return false }
        return host?.online != false
    }

    static func offered(_ row: SessionRow, machines: Machines?) -> Bool {
        row.isLocal && offered(agent: row.dto.agent, on: row.dto.host, machines: machines)
    }

    /// An ended session ah ran, unless it's on its way already; a conversation only found on disk has no session to move.
    static func offered(_ item: HistoryRow, machines: Machines?) -> Bool {
        item.isLocal && item.dto.kind == .ended && item.dto.moving == nil && offered(agent: item.dto.harness, on: item.dto.host, machines: machines)
    }

    /// Why it can't move at the moment; nil when it's idle or has ended.
    static func wait(_ status: SessionDTO.Status?) -> String? {
        switch status {
        case .busy: return "It’s working. Wait until it’s done, or stop it, then move it."
        case .waiting: return "It’s waiting for an answer. Answer it first, then move it."
        case .idle, .attention, nil: return nil
        }
    }
}

extension SessionRow {
    /// Where it is, as a row says it: the joined machine it runs on, else its host when the list
    /// has several.
    func place(multiHost: Bool) -> String? { dto.host?.name ?? (multiHost ? host : nil) }
    /// Its machine isn't there: what it shows is as it was last seen.
    var unavailable: Bool { dto.host?.online == false }
}

extension HistoryRow {
    func place(multiHost: Bool) -> String? { dto.host?.name ?? (multiHost ? host : nil) }
}
