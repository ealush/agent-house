import Foundation

/// A Space an outside agent may be let into, as the approval card ticks it.
struct OutsideSpace: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    let name: String
}

/// A registration asking to be let in (`GET /api/external/agents`): who it says it is, and
/// what it asked for. The Spaces it asked for are marked on the card, never pre-ticked.
struct OutsideRequest: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    let avatarType: String?
    let icon: String?
    let about: String?
    let fingerprint: String?
    let source: String?
    /// The Spaces it asked for, by id.
    let spaceIds: [String]
    let permissions: [String]
    /// Epoch seconds, as the host says it.
    let expiresAt: Double?
    /// This name was an agent here before, and was revoked: approving starts a new agent.
    let wasRevoked: Bool

    var askedSpaceIds: [String] { spaceIds }
    var expires: Date? { expiresAt.map { Date(timeIntervalSince1970: $0 < 1e12 ? $0 : $0 / 1000) } }
    /// The host's picture for its type, the same catalog a claimed sender's stands from.
    var avatarPath: String? { OutsideAgentMark.path(type: avatarType) }

    private enum CodingKeys: String, CodingKey {
        case id, name, avatarType, type, icon, about, fingerprint, source, spaceIds, askedSpaceIds
        case permissions, requestedPermissions, expiresAt, wasRevoked
    }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        avatarType = Self.word(c, .avatarType) ?? Self.word(c, .type)
        icon = Self.word(c, .icon)
        about = Self.word(c, .about)
        fingerprint = Self.word(c, .fingerprint)
        source = Self.word(c, .source)
        spaceIds = Self.words(c, .askedSpaceIds) ?? Self.words(c, .spaceIds) ?? []
        permissions = Self.words(c, .permissions) ?? Self.words(c, .requestedPermissions) ?? []
        expiresAt = Self.number(c, .expiresAt)
        wasRevoked = ((try? c.decodeIfPresent(Bool.self, forKey: .wasRevoked)) ?? nil) == true
    }

    init(id: String, name: String, avatarType: String? = nil, icon: String? = nil, about: String? = nil,
         fingerprint: String? = nil, source: String? = nil, spaceIds: [String] = [],
         permissions: [String] = [], expiresAt: Double? = nil, wasRevoked: Bool = false) {
        self.id = id; self.name = name; self.avatarType = avatarType; self.icon = icon
        self.about = about; self.fingerprint = fingerprint; self.source = source
        self.spaceIds = spaceIds; self.permissions = permissions; self.expiresAt = expiresAt; self.wasRevoked = wasRevoked
    }

    private static func word(_ c: KeyedDecodingContainer<CodingKeys>, _ key: CodingKeys) -> String? {
        let value = try? c.decodeIfPresent(String.self, forKey: key)
        return value.flatMap { $0.isEmpty ? nil : $0 }
    }
    private static func words(_ c: KeyedDecodingContainer<CodingKeys>, _ key: CodingKeys) -> [String]? {
        (try? c.decodeIfPresent([String].self, forKey: key)) ?? nil
    }
    private static func number(_ c: KeyedDecodingContainer<CodingKeys>, _ key: CodingKeys) -> Double? {
        if let value = try? c.decodeIfPresent(Double.self, forKey: key) { return value }
        if let value = try? c.decodeIfPresent(String.self, forKey: key) {
            return Double(value) ?? ISO8601DateFormatter().date(from: value)?.timeIntervalSince1970
        }
        return nil
    }
}

/// An outside agent the owner already decided on.
struct OutsideAgent: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    let avatarType: String?
    let icon: String?
    let about: String?
    let state: String
    let fingerprint: String?
    /// Epoch seconds, as the host says it.
    let lastSeenAt: Double?
    /// The Spaces it's let into, by id ("" is no Space).
    let spaceIds: [String]
    /// Let into every Space, including ones made later.
    let allSpaces: Bool

    /// Where it's let in, in words: all/future first, else the Space names it holds.
    func letInto(spaces: [OutsideSpace]) -> String {
        if allSpaces { return "All spaces (including future)" }
        let names = spaceIds.filter { !$0.isEmpty }.map { id in spaces.first { $0.id == id }?.name ?? id }
        return names.isEmpty ? "no Space" : names.joined(separator: ", ")
    }

    var avatarPath: String? { OutsideAgentMark.path(type: avatarType) }
    var lastSeen: Date? { lastSeenAt.map { Date(timeIntervalSince1970: $0 < 1e12 ? $0 : $0 / 1000) } }

    private enum CodingKeys: String, CodingKey {
        case id, name, avatarType, type, icon, about, state, fingerprint, lastSeenAt, spaceIds, allSpaces, grants
    }
    private struct Grant: Decodable { let spaceId: String? }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        avatarType = Self.word(c, .avatarType) ?? Self.word(c, .type)
        icon = Self.word(c, .icon)
        about = Self.word(c, .about)
        state = Self.word(c, .state) ?? "active"
        fingerprint = Self.word(c, .fingerprint)
        lastSeenAt = Self.number(c, .lastSeenAt)
        let listed: [String] = Self.words(c, .spaceIds) ?? Self.grantSpaceIds(c)
        spaceIds = listed.filter { $0 != "*" }
        allSpaces = Self.flag(c, .allSpaces) || listed.contains("*")
    }

    private static func word(_ c: KeyedDecodingContainer<CodingKeys>, _ key: CodingKeys) -> String? {
        let value: String?? = try? c.decodeIfPresent(String.self, forKey: key)
        return value ?? nil
    }
    private static func words(_ c: KeyedDecodingContainer<CodingKeys>, _ key: CodingKeys) -> [String]? {
        let value: [String]?? = try? c.decodeIfPresent([String].self, forKey: key)
        return value ?? nil
    }
    private static func number(_ c: KeyedDecodingContainer<CodingKeys>, _ key: CodingKeys) -> Double? {
        let value: Double?? = try? c.decodeIfPresent(Double.self, forKey: key)
        return value ?? nil
    }
    private static func flag(_ c: KeyedDecodingContainer<CodingKeys>, _ key: CodingKeys) -> Bool {
        let value: Bool?? = try? c.decodeIfPresent(Bool.self, forKey: key)
        return (value ?? nil) == true
    }
    private static func grantSpaceIds(_ c: KeyedDecodingContainer<CodingKeys>) -> [String] {
        let grants: [Grant]?? = try? c.decodeIfPresent([Grant].self, forKey: .grants)
        return (grants ?? nil)?.compactMap(\.spaceId) ?? []
    }
}

enum OutsideAgentMark {
    /// Only a plain type word names a picture; anything else is no picture, never a path.
    static func path(type: String?) -> String? {
        guard let type, !type.isEmpty, type.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }) else { return nil }
        return "/api/avatars/v1/\(type)-idle.png"
    }
}

/// The legacy claimed-sender door on this host: open or closed, and when its default flips.
struct ClaimedState: Decodable, Equatable, Sendable {
    let open: Bool
    /// Epoch seconds, as the host says it; absent where the owner set it either way.
    let flipAt: Double?

    /// The door in words, for the card and the agent page (the web's `claimedWords`).
    var words: String {
        if !open {
            return "Claimed senders are closed on this host: a sender nobody can name writes nothing here. Registered agents, your sessions and you still can."
        }
        var until = ""
        if let flipAt {
            let f = DateFormatter()
            f.locale = Locale(identifier: "en_GB"); f.timeZone = TimeZone(identifier: "UTC")
            f.dateFormat = "d MMMM yyyy"
            until = " until \(f.string(from: Date(timeIntervalSince1970: flipAt < 1e12 ? flipAt : flipAt / 1000)))"
        }
        return "Claimed senders are still open on this host\(until): a name said with the host token is taken at its word. Registering replaces that with a key you approve."
    }
}

/// `GET /api/external/agents`, read defensively as the web reads it: a row missing its id
/// or name is no row at all rather than a card nobody can decide on.
struct OutsideAgents: Decodable, Equatable, Sendable {
    var pending: [OutsideRequest] = []
    var agents: [OutsideAgent] = []
    var spaces: [OutsideSpace] = []
    var claimed: ClaimedState?

    private enum CodingKeys: String, CodingKey { case pending, requests, agents, approved, spaces, claimed }

    init(pending: [OutsideRequest] = [], agents: [OutsideAgent] = [], spaces: [OutsideSpace] = [], claimed: ClaimedState? = nil) {
        self.pending = pending; self.agents = agents; self.spaces = spaces; self.claimed = claimed
    }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        pending = Self.rows(c, .pending) ?? Self.rows(c, .requests) ?? []
        agents = Self.rows(c, .agents) ?? Self.rows(c, .approved) ?? []
        spaces = (Self.rows(c, .spaces) ?? []).filter { !$0.id.isEmpty && !$0.name.isEmpty }
        pending = pending.filter { !$0.id.isEmpty && !$0.name.isEmpty }
        agents = agents.filter { !$0.id.isEmpty && !$0.name.isEmpty }
        claimed = (try? c.decodeIfPresent(ClaimedState.self, forKey: .claimed)) ?? nil
    }

    /// Rows one by one: one bad row doesn't take the rest with it.
    private static func rows<T: Decodable>(_ c: KeyedDecodingContainer<CodingKeys>, _ key: CodingKeys) -> [T]? {
        guard var list = try? c.nestedUnkeyedContainer(forKey: key) else { return nil }
        var out: [T] = []
        while !list.isAtEnd {
            if let row = try? list.decode(T.self) { out.append(row) }
            else { _ = try? list.decode(Ignored.self) }
        }
        return out
    }

    private struct Ignored: Decodable {
        init(from decoder: any Decoder) throws {
            let c = try decoder.singleValueContainer()
            if c.decodeNil() { return }
            if (try? c.decode(Bool.self)) != nil { return }
            if (try? c.decode(Double.self)) != nil { return }
            if (try? c.decode(String.self)) != nil { return }
            if var list = try? decoder.unkeyedContainer() {
                while !list.isAtEnd { _ = try? list.decode(Ignored.self) }
                return
            }
            if let map = try? decoder.container(keyedBy: AnyKey.self) {
                for key in map.allKeys { _ = try? map.decode(Ignored.self, forKey: key) }
            }
        }
        private struct AnyKey: CodingKey {
            var stringValue: String
            var intValue: Int? { nil }
            init?(stringValue: String) { self.stringValue = stringValue }
            init?(intValue: Int) { return nil }
        }
    }
}

extension APIClient {
    /// Who's waiting to join this host, who's in, and the Spaces a card may tick. Only
    /// where the host announces `externalAgents`: elsewhere it answers 404.
    func outsideAgents() async throws -> OutsideAgents {
        try await call("GET", "/api/external/agents")
    }

    /// Approving sends exactly the Spaces ticked, and no others: none ticked is a plain
    /// yes. All spaces (including future) is its own word, never a Space id invented here.
    func approveOutside(_ id: String, spaceIds: [String], allSpaces: Bool = false) async throws {
        try await perform("POST", "/api/external/requests/\(Self.enc(id))/approve",
                          json: OutsideGrantBody(spaceIds: allSpaces ? [] : spaceIds, allSpaces: allSpaces))
    }

    /// Settings: save an agent's whole grant, All spaces (including future) or the ticks.
    func setOutsideGrants(_ id: String, spaceIds: [String], allSpaces: Bool) async throws {
        try await perform("PUT", "/api/external/agents/\(Self.enc(id))/grants",
                          json: OutsideGrantBody(spaceIds: allSpaces ? [] : spaceIds, allSpaces: allSpaces))
    }

    func changeOutside(_ id: String, action: String) async throws {
        switch action {
        case "pause": try await perform("POST", "/api/external/agents/\(Self.enc(id))/pause")
        case "resume": try await perform("POST", "/api/external/agents/\(Self.enc(id))/resume")
        default: try await perform("POST", "/api/external/agents/\(Self.enc(id))/revoke")
        }
    }

    /// A one-time registration code: how a revoked or lost key rejoins as a new agent.
    func outsideCode() async throws -> OutsideCode {
        try await call("POST", "/api/external/codes")
    }

    func denyOutside(_ id: String) async throws {
        try await perform("POST", "/api/external/requests/\(Self.enc(id))/deny")
    }
}


struct OutsideGrantBody: Encodable, Sendable {
    let spaceIds: [String]
    let allSpaces: Bool
}

struct OutsideCode: Decodable, Equatable, Sendable {
    let code: String
    let expiresAt: Double
    var expires: Date { Date(timeIntervalSince1970: expiresAt < 1e12 ? expiresAt : expiresAt / 1000) }
}
