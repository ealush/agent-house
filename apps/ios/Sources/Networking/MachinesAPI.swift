import Foundation

// One House (docs/spec/20-one-house.md, feature `multiHostExecution`): the machines that run
// sessions for the host this app talks to. They aren't peers (`HostDTO`, `/h/<peer>`): a session
// on one is the hub's own, by its uid, and only says where it runs.

/// A machine sessions run on: the hub itself (`local`), or one that joined it (`runner`).
struct ExecutionHostDTO: Codable, Equatable, Sendable, Identifiable {
    let id: String
    let name: String
    /// "local" or "runner"; a kind this build doesn't know is left out of the choices.
    let kind: String
    var os: String? = nil
    let online: Bool
    var lastSeenAt: Double? = nil
    /// It takes no new sessions; the ones there go on.
    var draining: Bool? = nil
    /// Why it can't connect, when that's known.
    var problem: String? = nil
    /// The presets a joined machine can run; nil for the hub.
    var agents: [String]? = nil
    /// The folders sessions start in on a joined machine; nil for the hub.
    var roots: [String]? = nil
    /// Those presets as they are there (`hostPresets`): its own models, efforts, modes and
    /// defaults. Nil for the hub, and for a machine whose ah is too old to say.
    var presets: Presets? = nil

    /// Read one by one: a preset this build can't read is left out, not the machine with it.
    struct Presets: Codable, Equatable, Sendable {
        var list: [PresetDTO]

        private struct Maybe: Decodable {
            let preset: PresetDTO?
            init(from decoder: any Decoder) throws { preset = try? PresetDTO(from: decoder) }
        }
        init(_ list: [PresetDTO]) { self.list = list }
        init(from decoder: any Decoder) throws { list = try [Maybe](from: decoder).compactMap(\.preset) }
        func encode(to encoder: any Encoder) throws { try list.encode(to: encoder) }
    }
    /// Goes up each time a joined machine connects: what `machines()` says of it may be new. Nil from an older hub.
    var connection: Int? = nil
}

/// The joined machine a session runs on (`host` on sessions and History); nil: the hub.
struct SessionHostDTO: Codable, Equatable, Sendable {
    let id: String
    let name: String
    let online: Bool
    var lastSeenAt: Double? = nil
}

/// A machine as Settings → Hosts lists it: the hub, or one that joined, with what it last said
/// of itself (`version`, `agents`, `roots`; the hub says none of those here).
struct HouseHostDTO: Codable, Equatable, Sendable, Identifiable {
    struct Agent: Codable, Equatable, Hashable, Sendable {
        let id: String
        let name: String
        let available: Bool
    }
    /// One thing that keeps it out of step with the hub, in the hub's words.
    struct Attention: Codable, Equatable, Hashable, Sendable {
        let kind: String
        let text: String
    }
    let id: String
    let name: String
    let kind: String
    var os: String? = nil
    let online: Bool
    var lastSeenAt: Double? = nil
    var draining: Bool? = nil
    var problem: String? = nil
    var version: String? = nil
    var agents: [Agent]? = nil
    var roots: [String]? = nil
    /// What its ah has, by name and version.
    var features: [String: Int]? = nil
    /// Nil for the hub, and from a hub too old to say (`hostPresets` 3); empty: in step.
    var attention: [Attention]? = nil
}

/// The machines of a House, and the House in one line (`hostPresets` 3): who needs attention, who's away.
struct HouseDTO: Codable, Equatable, Sendable {
    struct Summary: Codable, Equatable, Sendable {
        let attention: Int
        let text: String
    }
    let hosts: [HouseHostDTO]
    var summary: Summary? = nil
}

/// A one-time code a machine joins with. A secret: shown while it's needed, never kept.
struct HostPairingDTO: Codable, Equatable, Sendable {
    let code: String
    let ttlMinutes: Int
}

/// Where you last started a session on a project, and its folder on each machine (by id).
struct ProjectMachinesDTO: Codable, Equatable, Sendable {
    var last: String? = nil
    var folders: [String: String] = [:]
}

/// What moving a session to a machine would do; nothing has changed.
struct MovePlanDTO: Codable, Equatable, Sendable {
    struct Requirement: Codable, Equatable, Hashable, Sendable {
        let code: String
        let blocking: Bool
        let message: String
        /// What isn't blocking has a mark of exactly what it's about, sent back as accepted
        /// (`moveAccepted`). Absent from hosts before it.
        var state: String? = nil
        /// `goes`, `stays` or the list of secrets says it already.
        var told: Bool? = nil
    }
    /// What would go of its unfinished work (`moveWork`), asked for with `bring`.
    struct Work: Codable, Equatable, Sendable {
        /// Looks like a secret: it stays, unless it's ticked.
        struct Secret: Codable, Equatable, Hashable, Sendable {
            let path: String
            /// Its name as it can be read: nothing in it hides or turns around what's ticked.
            var shown: String {
                String(String.UnicodeScalarView(path.unicodeScalars.map { scalar in
                    switch scalar.properties.generalCategory {
                    case .control, .format, .lineSeparator, .paragraphSeparator: "\u{FFFD}"
                    default: scalar
                    }
                }))
            }
        }
        /// In plain words, what goes and what stays; absent with nothing unfinished.
        var goes: String? = nil
        var stays: String? = nil
        var secrets: [Secret]? = nil
        /// Whoever asked may tick a secret.
        var tick: Bool? = nil
    }
    /// What the machine makes for it first, having no folder for it (`movePrepare`): its checkout,
    /// cloned from its origin; its own worktree; or a folder.
    struct Prepare: Codable, Equatable, Sendable {
        let kind: String
        let cwd: String
        let message: String
    }
    let ok: Bool
    let hostId: String
    let host: String
    /// Its folder there; nil when the machine can't tell which it is.
    let cwd: String?
    let requirements: [Requirement]
    /// Absent from hubs before `movePrepare`, and when a folder was named.
    var prepare: Prepare? = nil
    /// Absent when its work wasn't asked for, and when none can go.
    var work: Work? = nil
    /// What goes and what stays when its work isn't brought. Absent from hosts before it.
    var goes: String? = nil
    var stays: String? = nil

    /// What goes and what stays, in two plain sentences.
    var short: (goes: String, stays: String)? {
        if let goes = work?.goes, let stays = work?.stays { return (goes, stays) }
        if let goes, let stays { return (goes, stays) }
        return nil
    }
    /// What there is to know besides them.
    var untold: [Requirement] { requirements.filter { $0.told != true } }
    /// Something besides them is to be agreed to by itself, as a secret in a commit that isn't
    /// pushed, or work that can't be brought. A host that doesn't say them only lists it.
    var asks: Bool { short != nil && untold.contains { !$0.blocking } }
}

/// A session that moved: the same uid, on `hostId` now.
struct MovedSessionDTO: Codable, Equatable, Sendable {
    let uid: String
    let hostId: String
    var cwd: String? = nil
    /// It was running, and was started again there.
    let resumed: Bool
    /// It moved, and something after that didn't go: for the person to read.
    var problem: String? = nil
}

extension APIClient {
    // MARK: Machines (`features.multiHostExecution`)

    /// Where you last started a session on the project at `cwd`, from any device.
    func projectMachines(cwd: String) async throws -> ProjectMachinesDTO {
        try await call("GET", "/api/hosts/last", query: [URLQueryItem(name: "cwd", value: cwd)])
    }

    /// Project folders to start in: the host's own, or a joined machine's (by id).
    func projects(on machine: String?) async throws -> [String] {
        guard let machine else { return try await projects() }
        return try await call("GET", "/api/hosts/\(Self.enc(machine))/projects")
    }

    func dir(_ path: String, on machine: String?) async throws -> DirStatus {
        guard let machine else { return try await dir(path) }
        return try await call("GET", "/api/hosts/\(Self.enc(machine))/dir", query: [URLQueryItem(name: "path", value: path)])
    }

    func list(path: String?, hidden: Bool, on machine: String?) async throws -> FsListing {
        guard let machine else { return try await list(path: path, hidden: hidden) }
        var query: [URLQueryItem] = []
        if let path { query.append(URLQueryItem(name: "path", value: path)) }
        if hidden { query.append(URLQueryItem(name: "hidden", value: "1")) }
        return try await call("GET", "/api/hosts/\(Self.enc(machine))/list", query: query)
    }

    func folderFiles(_ dir: String, query: String, on machine: String?) async throws -> [String] {
        guard let machine else { return try await folderFiles(dir, query: query) }
        return try await call("GET", "/api/hosts/\(Self.enc(machine))/complete", query: [URLQueryItem(name: "dir", value: dir), URLQueryItem(name: "q", value: query)])
    }

    /// What moving a session to `machine` would do (`multiHostExecution` 4). `cwd`: its folder
    /// there, when it isn't the one the machine finds by itself.
    ///
    /// With no folder named it asks for `prepare`: the plan is the one where that machine makes
    /// the folder it has none for. A hub from before `movePrepare` doesn't read it.
    ///
    /// `secrets`: its unfinished work is to go too (`moveWork`), with these of what looks like a
    /// secret in it. Nil: its work isn't asked for.
    func movePlan(_ uid: String, to machine: String, cwd: String? = nil, secrets: [String]? = nil) async throws -> MovePlanDTO {
        try await call("POST", "/api/sessions/\(Self.enc(uid))/move", json: MoveBody(hostId: machine, cwd: cwd, preview: true, prepare: cwd == nil ? true : nil, bring: secrets.map(MoveBody.Bring.init)))
    }

    /// Moves it: stopped, carried over and started again there when it runs, which can take a
    /// minute. Asked again after an answer that was lost, it answers as done.
    /// A clone there first can take as long as the network does.
    ///
    /// `accepting`: the warnings that were shown. The host stops at any other it finds on the way;
    /// one from before `moveAccepted` gives them no marks, and accepts what there is.
    func move(_ uid: String, to machine: String, cwd: String? = nil, secrets: [String]? = nil, accepting shown: [MovePlanDTO.Requirement]) async throws -> MovedSessionDTO {
        let marks = shown.filter { !$0.blocking }.compactMap(\.state)
        let body = MoveBody(hostId: machine, cwd: cwd, acceptWarnings: !shown.isEmpty, accepted: marks.isEmpty ? nil : marks, prepare: cwd == nil ? true : nil, bring: secrets.map(MoveBody.Bring.init))
        return try await call("POST", "/api/sessions/\(Self.enc(uid))/move", json: body, timeout: cwd == nil ? 900 : 240)
    }
}

extension APIClient {
    // MARK: Settings → Hosts (`multiHostExecution` 2)

    private struct HostChange: Encodable {
        var name: String? = nil
        var draining: Bool? = nil
    }
    private struct HostAnswer: Decodable { let ms: Double }

    func machines() async throws -> HouseDTO { try await call("GET", "/api/hosts") }

    /// Asks each agent's CLI on a joined machine its version again (`hostPresets` 2).
    func checkAgents(on id: String) async throws {
        _ = try await call("POST", "/api/harnesses/check", query: [URLQueryItem(name: "host", value: id)], timeout: 120, as: Harnesses.self)
    }

    func pairMachine() async throws -> HostPairingDTO { try await call("POST", "/api/hosts/pair") }

    func renameMachine(_ id: String, _ name: String) async throws -> HouseHostDTO {
        try await call("PATCH", "/api/hosts/\(Self.enc(id))", json: HostChange(name: name))
    }

    /// Draining: no new sessions start there; the ones it has go on.
    func drainMachine(_ id: String, _ draining: Bool) async throws -> HouseHostDTO {
        try await call("PATCH", "/api/hosts/\(Self.enc(id))", json: HostChange(draining: draining))
    }

    /// How long it took to answer, in milliseconds.
    func testMachine(_ id: String) async throws -> Double {
        try await call("POST", "/api/hosts/\(Self.enc(id))/test", as: HostAnswer.self).ms
    }

    /// Lets it go: its sessions keep running there, and the hub no longer sees them.
    func removeMachine(_ id: String) async throws { try await perform("DELETE", "/api/hosts/\(Self.enc(id))") }
}

private struct MoveBody: Encodable {
    struct Bring: Encodable { let secrets: [String] }
    let hostId: String
    let cwd: String?
    var preview: Bool? = nil
    var acceptWarnings: Bool? = nil
    var accepted: [String]? = nil
    var prepare: Bool? = nil
    var bring: Bring? = nil
}
