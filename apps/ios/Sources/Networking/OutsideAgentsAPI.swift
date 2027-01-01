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

    var askedSpaceIds: [String] { spaceIds }
    var expires: Date? { expiresAt.map { Date(timeIntervalSince1970: $0 < 1e12 ? $0 : $0 / 1000) } }
    /// The host's picture for its type, the same catalog a claimed sender's stands from.
    var avatarPath: String? { OutsideAgentMark.path(type: avatarType) }

    private enum CodingKeys: String, CodingKey {
        case id, name, avatarType, type, icon, about, fingerprint, source, spaceIds, askedSpaceIds
        case permissions, requestedPermissions, expiresAt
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
    }

    init(id: String, name: String, avatarType: String? = nil, icon: String? = nil, about: String? = nil,
         fingerprint: String? = nil, source: String? = nil, spaceIds: [String] = [],
         permissions: [String] = [], expiresAt: Double? = nil) {
        self.id = id; self.name = name; self.avatarType = avatarType; self.icon = icon
        self.about = about; self.fingerprint = fingerprint; self.source = source
        self.spaceIds = spaceIds; self.permissions = permissions; self.expiresAt = expiresAt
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

    var avatarPath: String? { OutsideAgentMark.path(type: avatarType) }
    var lastSeen: Date? { lastSeenAt.map { Date(timeIntervalSince1970: $0 < 1e12 ? $0 : $0 / 1000) } }

    private enum CodingKeys: String, CodingKey {
        case id, name, avatarType, type, icon, about, state, fingerprint, lastSeenAt, spaceIds, grants
    }
    private struct Grant: Decodable { let spaceId: String? }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        avatarType = ((try? c.decodeIfPresent(String.self, forKey: .avatarType)) ?? nil) ?? ((try? c.decodeIfPresent(String.self, forKey: .type)) ?? nil)
        icon = (try? c.decodeIfPresent(String.self, forKey: .icon)) ?? nil
        about = (try? c.decodeIfPresent(String.self, forKey: .about)) ?? nil
        state = ((try? c.decodeIfPresent(String.self, forKey: .state)) ?? nil) ?? "active"
        fingerprint = (try? c.decodeIfPresent(String.self, forKey: .fingerprint)) ?? nil
        lastSeenAt = (try? c.decodeIfPresent(Double.self, forKey: .lastSeenAt)) ?? nil
        spaceIds = ((try? c.decodeIfPresent([String].self, forKey: .spaceIds)) ?? nil)
            ?? (((try? c.decodeIfPresent([Grant].self, forKey: .grants)) ?? nil)?.compactMap(\.spaceId) ?? [])
    }
}

enum OutsideAgentMark {
    /// Only a plain type word names a picture; anything else is no picture, never a path.
    static func path(type: String?) -> String? {
        guard let type, !type.isEmpty, type.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }) else { return nil }
        return "/api/avatars/v1/\(type)-idle.png"
    }
}

/// `GET /api/external/agents`, read defensively as the web reads it: a row missing its id
/// or name is no row at all rather than a card nobody can decide on.
struct OutsideAgents: Decodable, Equatable, Sendable {
    var pending: [OutsideRequest] = []
    var agents: [OutsideAgent] = []
    var spaces: [OutsideSpace] = []

    private enum CodingKeys: String, CodingKey { case pending, requests, agents, approved, spaces }

    init(pending: [OutsideRequest] = [], agents: [OutsideAgent] = [], spaces: [OutsideSpace] = []) {
        self.pending = pending; self.agents = agents; self.spaces = spaces
    }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        pending = Self.rows(c, .pending) ?? Self.rows(c, .requests) ?? []
        agents = Self.rows(c, .agents) ?? Self.rows(c, .approved) ?? []
        spaces = (Self.rows(c, .spaces) ?? []).filter { !$0.id.isEmpty && !$0.name.isEmpty }
        pending = pending.filter { !$0.id.isEmpty && !$0.name.isEmpty }
        agents = agents.filter { !$0.id.isEmpty && !$0.name.isEmpty }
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

    /// Approving sends exactly the Spaces ticked, and no others: none ticked is a plain yes.
    func approveOutside(_ id: String, spaceIds: [String]) async throws {
        try await perform("POST", "/api/external/requests/\(Self.enc(id))/approve", json: ["spaceIds": spaceIds])
    }

    func denyOutside(_ id: String) async throws {
        try await perform("POST", "/api/external/requests/\(Self.enc(id))/deny")
    }
}
