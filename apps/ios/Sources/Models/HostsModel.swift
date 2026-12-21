import Foundation
import Observation

/// Settings → Hosts (docs/spec/20-one-house.md, HSE-7): the hub and the machines that joined it,
/// and what can be done with each. Peers aren't here: they're other Houses.
@MainActor
@Observable
final class HostsModel {
    enum Answer: Equatable, Sendable {
        case asking
        case answered(Int)
        case failed(String)
    }

    let api: APIClient
    private(set) var machines: [HouseHostDTO] = []
    /// The House in one line; nil while no machine joined, and from a hub too old to say.
    private(set) var summary: HouseDTO.Summary?
    private(set) var loaded = false
    private(set) var error: String?
    /// Where another machine reaches this ah; nil when only this one can.
    private(set) var address: URL?
    /// What each machine said when tested, by id.
    private(set) var answers: [String: Answer] = [:]
    /// The machine being changed.
    private(set) var changing: String?

    init(api: APIClient) { self.api = api }

    /// `endpoint`: how this app reaches the hub, for the address it doesn't report itself.
    func load(endpoint: HostEndpoint?) async {
        do {
            let house = try await settled { [api] in try await api.machines() }
            machines = HouseRules.ordered(house.hosts)
            summary = house.summary
            error = nil
            loaded = true
        } catch {
            self.error = APIError.shown(error)
        }
        guard address == nil else { return }
        let reported = try? await settled { [api] in try await api.authOverview().address }
        address = endpoint?.address(reported: reported ?? nil)
    }

    func machine(_ id: String) -> HouseHostDTO? { machines.first { $0.id == id } }

    func clearError() { error = nil }

    func rename(_ machine: HouseHostDTO, to name: String) async {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, name != machine.name else { return }
        await change(machine) { try await api.renameMachine(machine.id, name) }
    }

    func setDraining(_ machine: HouseHostDTO, _ draining: Bool) async {
        await change(machine) { try await api.drainMachine(machine.id, draining) }
    }

    /// True once it's gone from the House.
    func remove(_ machine: HouseHostDTO) async -> Bool {
        await change(machine) {
            try await api.removeMachine(machine.id)
            return nil
        }
    }

    /// The machine whose agents are being asked their versions.
    private(set) var checking: String?

    /// Its agents asked again, then what the hub makes of them.
    func checkAgents(_ machine: HouseHostDTO) async {
        guard checking == nil else { return }
        checking = machine.id
        defer { checking = nil }
        do {
            try await api.checkAgents(on: machine.id)
            let house = try await api.machines()
            machines = HouseRules.ordered(house.hosts)
            summary = house.summary
            error = nil
        } catch {
            self.error = APIError.wrap(error).message
        }
    }

    func test(_ machine: HouseHostDTO) async {
        guard answers[machine.id] != .asking else { return }
        answers[machine.id] = .asking
        do {
            answers[machine.id] = .answered(Int(try await api.testMachine(machine.id).rounded()))
        } catch {
            answers[machine.id] = .failed(APIError.wrap(error).message)
        }
    }

    /// The machine as the host has it after a change, or nil when it was let go.
    @discardableResult
    private func change(_ machine: HouseHostDTO, _ body: () async throws -> HouseHostDTO?) async -> Bool {
        guard changing == nil else { return false }
        changing = machine.id
        defer { changing = nil }
        do {
            let now = try await body()
            if let at = machines.firstIndex(where: { $0.id == machine.id }) {
                if var now {
                    // A change's answer doesn't say it; the list does.
                    now.attention = now.attention ?? machines[at].attention
                    machines[at] = now
                } else { machines.remove(at: at) }
            }
            error = nil
            return true
        } catch {
            self.error = APIError.wrap(error).message
            return false
        }
    }
}

/// Adding a machine: the command that joins it, with a one-time code. The code is a secret: it's
/// here while the sheet is open and nowhere else.
@MainActor
@Observable
final class AddMachineModel {
    @ObservationIgnored private let api: APIClient
    private(set) var command: String?
    /// When the code stops working.
    private(set) var until: Date?
    private(set) var minutes = 0
    /// The last one ran out, and there's no new one yet.
    private(set) var ranOut = false
    private(set) var error: String?
    private(set) var asking = false
    /// The machine that joined while this was open.
    private(set) var joined: HouseHostDTO?
    /// The ones there before it opened.
    @ObservationIgnored private let before: Set<String>
    @ObservationIgnored private var closed = false

    init(api: APIClient, machines: [HouseHostDTO]) {
        self.api = api
        before = Set(machines.map(\.id))
    }

    func expired(at now: Date) -> Bool { until.map { $0 <= now } ?? false }

    /// Past its time the command goes, as it does when the machine joined or this closed.
    func runOut(at now: Date) {
        guard expired(at: now) else { return }
        forget()
        ranOut = true
    }

    /// A new code, for the hub at `address`. The last one stays good until it runs out.
    func ask(address: URL, now: Date = .now) async {
        guard !asking else { return }
        asking = true
        defer { asking = false }
        do {
            let pairing = try await api.pairMachine()
            // Closed meanwhile: not kept.
            guard !closed else { return }
            command = HouseRules.joinCommand(address: address, code: pairing.code)
            minutes = pairing.ttlMinutes
            until = now.addingTimeInterval(Double(pairing.ttlMinutes) * 60)
            ranOut = false
            error = nil
        } catch {
            self.error = APIError.wrap(error).message
        }
    }

    /// The House's machines as they are now: one that wasn't there is the one that joined.
    func seen(_ machines: [HouseHostDTO]) {
        guard joined == nil, let new = machines.first(where: { !$0.isHub && !before.contains($0.id) }) else { return }
        joined = new
        forget()
    }

    func close() {
        closed = true
        forget()
    }

    private func forget() {
        command = nil
        until = nil
    }
}

/// What the page says of a machine.
enum HouseRules {
    /// The hub first, then the machines by when they joined (the host's own order). One of a kind
    /// this build doesn't know is left out.
    static func ordered(_ machines: [HouseHostDTO]) -> [HouseHostDTO] {
        machines.filter(\.isHub) + machines.filter { $0.kind == "runner" }
    }

    /// What to run on the other machine.
    static func joinCommand(address: URL, code: String) -> String {
        var hub = address.absoluteString
        while hub.hasSuffix("/") { hub.removeLast() }
        return "ah join \(hub) \(code)"
    }

    /// The sessions running on it, of the hub's own list.
    static func sessions(on machine: HouseHostDTO, rows: [SessionRow]) -> Int {
        rows.count { $0.isLocal && (machine.isHub ? $0.dto.host == nil : $0.dto.host?.id == machine.id) }
    }

    static func sessionWords(_ count: Int) -> String { count == 0 ? "No sessions" : count == 1 ? "1 session" : "\(count) sessions" }

    static func system(_ os: String?) -> String? {
        switch os {
        case nil, "": return nil
        case "darwin": return "macOS"
        case "linux": return "Linux"
        case "win32": return "Windows"
        case let other?: return other
        }
    }

    /// "Online", "Draining", "Unavailable".
    static func status(_ machine: HouseHostDTO) -> String {
        guard machine.online else { return "Unavailable" }
        return machine.draining == true ? "Draining" : "Online"
    }

    /// When a machine that's away was last there; nil for one that's here, or never was.
    static func lastSeen(_ machine: HouseHostDTO) -> Date? { machine.online ? nil : machine.lastSeenAt.map(ElapsedWords.date(epoch:)) }

    /// The agents it can run, by name.
    static func agents(_ machine: HouseHostDTO) -> [HouseHostDTO.Agent] { (machine.agents ?? []).filter { $0.available && $0.id != "shell" } }

    /// Whether its agents can be checked again from here: the hub and the machine both have it.
    static func checksAgents(_ machine: HouseHostDTO, state: HubStateDTO?) -> Bool {
        !machine.isHub && machine.online && state?.supports("hostPresets", version: 2) == true && (machine.features?["hostPresets"] ?? 0) >= 2
    }

    /// What removing it does, before it's confirmed.
    static func removal(_ machine: HouseHostDTO, sessions: Int) -> String {
        let running = sessions == 0 ? "Anything that runs on it keeps running" : sessions == 1 ? "Its running session keeps running there" : "Its \(sessions) running sessions keep running there"
        return "\(running), but this host no longer sees them. To use \(machine.name) again, add it with a new code."
    }

    /// Changes when the host's live list does, so the page is read again: a machine joined, left,
    /// came back, connected again (maybe as another version), was renamed or drained.
    static func changes(_ state: HubStateDTO?) -> String {
        (state?.executionHosts ?? []).map { "\($0.id)|\($0.name)|\($0.online)|\($0.draining == true)|\($0.problem ?? "")|\($0.connection ?? 0)|\(($0.presets?.list ?? []).map { "\($0.id) \($0.available) \($0.version ?? "")" }.joined(separator: ","))" }.joined(separator: "\n")
    }
}

extension HouseHostDTO {
    var isHub: Bool { kind == "local" }
}
