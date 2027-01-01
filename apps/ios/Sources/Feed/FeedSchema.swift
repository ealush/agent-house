import Foundation

// The GUI's event vocabulary (`apps/server/server/feed/schema.ts`). One adapter per harness
// normalizes its transcript into these types on the host; the native GUI renders only
// these. Nothing here is derived from terminal text.

struct FeedEntry: Codable, Equatable, Sendable, Identifiable {
    enum Role: String, Codable, Sendable { case user, assistant, system, tool }
    /// Monotonic per transcript and the only ordering authority.
    let seq: Int
    let id: String
    let role: Role
    let step: String
    /// Milliseconds since the epoch as the adapter reported it.
    let at: Double
    let parts: [FeedPart]
    /// A user entry the host typed for another session or for itself (an event about a worker,
    /// a session's message, its mail): who it's from. Nil on your own messages, and from a host
    /// that doesn't say (feature `messageFrom`).
    let from: MessageFrom?

    init(seq: Int, id: String, role: Role, step: String, at: Double, parts: [FeedPart], from: MessageFrom? = nil) {
        self.seq = seq
        self.id = id
        self.role = role
        self.step = step
        self.at = at
        self.parts = parts
        self.from = from
    }

    private enum CodingKeys: String, CodingKey { case seq, id, role, step, at, parts, from }

    /// A part this app can't read (a malformed widget, a field of the wrong type) becomes an
    /// unknown part, not a failed entry: one odd part mustn't keep a whole transcript away.
    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        seq = try c.decode(Int.self, forKey: .seq)
        id = try c.decode(String.self, forKey: .id)
        role = try c.decode(Role.self, forKey: .role)
        step = try c.decode(String.self, forKey: .step)
        at = try c.decode(Double.self, forKey: .at)
        parts = try c.decode([Lossy].self, forKey: .parts).map(\.part)
        // One this app can't read is shown as it was before hosts said: a message like yours.
        from = try? c.decodeIfPresent(MessageFrom.self, forKey: .from)
    }

    private struct Lossy: Decodable {
        let part: FeedPart
        init(from decoder: any Decoder) throws {
            do {
                part = try FeedPart(from: decoder)
            } catch {
                let type = (try? decoder.container(keyedBy: AnyKey.self).decode(String.self, forKey: AnyKey("type"))) ?? "?"
                part = .unknown(type: type)
            }
        }
    }

    private struct AnyKey: CodingKey {
        let stringValue: String
        var intValue: Int? { nil }
        init(_ value: String) { stringValue = value }
        init?(stringValue: String) { self.stringValue = stringValue }
        init?(intValue: Int) { nil }
    }
}

/// Who a message the host typed into a session is from (`server/envelope.ts`): a session's
/// message or mail (`session` sent it), the host's event about a session (`session` is what it's
/// about), or what ah says itself (`by`; `session` is the one it was typed into): your answer to a
/// question that session asked, or a note. Only the host's signed ones come with this; everything
/// else is yours.
struct MessageFrom: Codable, Equatable, Sendable {
    /// `event`, `message`, `mail` or `answer`; a later host may say more.
    let kind: String
    let session: String
    /// The session's title when it was sent.
    let title: String?
    /// Its agent (`claude`, `codex`, …).
    let agent: String?
    /// Its role under supervision (`chief`, `worker`, `reviewer`).
    let role: String?
    let space: String?
    /// What happened, for an event: `idle` (finished its turn), `waiting`, …
    let event: String?
    /// A mail's subject and id.
    let subject: String?
    let mail: String?
    /// `ah`: Agent House says it itself, not another session (`messageFrom` 2; older hosts never say).
    let by: String?
    /// The question it's about (an answer, one that expired or that you closed), on one line.
    let question: String?
    /// That question's run (`JobRunDTO.id`).
    let run: String?
    /// What a sender without a session says it is (`messageFrom` 4, `event: "unknown"` only):
    /// said, never checked; `title` stays "Sender unknown".
    let claims: String?
    /// One emoji that sender chose to stand beside its claimed name.
    let icon: String?
    /// What kind of agent it says it is, and what it's doing (`messageFrom` 5): said, never checked.
    let type: String?
    let intent: String?
    /// The picture the host chose for that type and intent: a path on the host, drawn as sent.
    /// This app knows no list of types, so a new kind of agent needs no new app.
    let avatar: String?
    /// A registered outside agent's id (`xa-…`, `messageFrom` 6), set by the host alone beside
    /// its registered name in `claims`; `message` is that word's ledger id. An older host never
    /// sends them, and a sender can't claim them for itself: only the host signs them in.
    let external: String?
    let message: String?

    init(kind: String, session: String, title: String? = nil, agent: String? = nil, role: String? = nil, space: String? = nil, event: String? = nil, subject: String? = nil, mail: String? = nil, by: String? = nil, question: String? = nil, run: String? = nil, claims: String? = nil, icon: String? = nil, type: String? = nil, intent: String? = nil, avatar: String? = nil, external: String? = nil, message: String? = nil) {
        self.kind = kind
        self.session = session
        self.title = title
        self.agent = agent
        self.role = role
        self.space = space
        self.event = event
        self.subject = subject
        self.mail = mail
        self.by = by
        self.question = question
        self.run = run
        self.claims = claims
        self.icon = icon
        self.type = type
        self.intent = intent
        self.avatar = avatar
        self.external = external
        self.message = message
    }

    private enum CodingKeys: String, CodingKey {
        case kind, session, title, agent, role, space, event, subject, mail, by, question, run, claims, icon, type, intent, avatar, external, message
    }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = try c.decode(String.self, forKey: .kind)
        session = try c.decode(String.self, forKey: .session)
        title = try c.decodeIfPresent(String.self, forKey: .title)
        agent = try c.decodeIfPresent(String.self, forKey: .agent)
        role = try c.decodeIfPresent(String.self, forKey: .role)
        space = try c.decodeIfPresent(String.self, forKey: .space)
        event = try c.decodeIfPresent(String.self, forKey: .event)
        subject = try c.decodeIfPresent(String.self, forKey: .subject)
        mail = try c.decodeIfPresent(String.self, forKey: .mail)
        by = try c.decodeIfPresent(String.self, forKey: .by)
        question = try c.decodeIfPresent(String.self, forKey: .question)
        run = try c.decodeIfPresent(String.self, forKey: .run)
        // A claim of the wrong type is no claim, not a lost sender: the message stays
        // "Sender unknown", never yours.
        claims = try? c.decodeIfPresent(String.self, forKey: .claims)
        icon = try? c.decodeIfPresent(String.self, forKey: .icon)
        type = try? c.decodeIfPresent(String.self, forKey: .type)
        intent = try? c.decodeIfPresent(String.self, forKey: .intent)
        avatar = try? c.decodeIfPresent(String.self, forKey: .avatar)
        external = try? c.decodeIfPresent(String.self, forKey: .external)
        message = try? c.decodeIfPresent(String.self, forKey: .message)
    }

    var isEvent: Bool { kind == "event" }
    /// ah's own words, or yours passed on by it: under ah's mark, with no session to open.
    var isAh: Bool { by == "ah" }
    /// It came without a session and from no one signed in (`messageFrom` 3): nobody ah can name, so
    /// there's none to open. An older app reads "Sender unknown" from its title.
    var isUnknown: Bool { kind == "message" && event == "unknown" }
    /// The same words everywhere, on every client.
    static let senderUnknown = "Sender unknown"
    /// Marks that read as checked or locked, by scalar (✅ ☑ ✔ 🔒 🔐 🛡 👑): a claim may not
    /// wear one, in its name or as its emoji, however it's dressed up with combining marks or
    /// another variation (the host refuses them too; this holds against a host that doesn't).
    private static let verifiedMarks: Set<UInt32> = [0x2705, 0x2611, 0x2714, 0x1F512, 0x1F510, 0x1F6E1, 0x1F451]
    /// Direction and control characters could turn the line round so the doubt reads elsewhere.
    private static func turnsTheLine(_ scalar: Unicode.Scalar) -> Bool {
        (0x202A...0x202E).contains(scalar.value) || (0x2066...0x2069).contains(scalar.value)
            || scalar.value == 0x200E || scalar.value == 0x200F || scalar.value == 0x061C
            || scalar.properties.generalCategory == .control
    }
    /// The name an unknown sender claims, where it claims one: what it says, never who it is.
    /// A claim beside a named sender is not read, and an empty one claims nothing. One line,
    /// at most 40 scalars (one "character" can hold thousands of combining marks, so scalars
    /// are what's counted, and never three combining marks in a row).
    var claimedName: String? {
        guard isUnknown, let claims else { return nil }
        let name = claims.trimmingCharacters(in: .whitespacesAndNewlines)
        var combining = 0
        for scalar in name.unicodeScalars {
            if Self.verifiedMarks.contains(scalar.value) || Self.turnsTheLine(scalar) { return nil }
            switch scalar.properties.generalCategory {
            case .nonspacingMark, .spacingMark, .enclosingMark:
                combining += 1
                if combining > 2 { return nil }
            default:
                combining = 0
            }
        }
        guard !name.isEmpty, name.unicodeScalars.count <= 40 else { return nil }
        return name
    }
    /// Its chosen emoji, only beside a claimed name: exactly one, at most 16 scalars, and
    /// never a verified mark.
    var claimedIcon: String? {
        guard claimedName != nil, let icon else { return nil }
        let mark = icon.trimmingCharacters(in: .whitespacesAndNewlines)
        guard mark.count == 1, mark.unicodeScalars.count <= 16,
              !mark.unicodeScalars.contains(where: { Self.verifiedMarks.contains($0.value) || Self.turnsTheLine($0) }),
              mark.unicodeScalars.contains(where: { $0.properties.isEmojiPresentation || $0.value == 0x20E3 })
                || (mark.unicodeScalars.contains(where: { $0.properties.isEmoji })
                    && mark.unicodeScalars.contains(where: { $0.value == 0xFE0F }))
        else { return nil }
        return mark
    }
    /// The host's picture for a claimed sender, as a path on the host: only the host's own
    /// avatar route, beside a claimed name and never beside its chosen emoji (that stands
    /// instead). Anything else is no picture: the emoji, or the terminal mark, stands.
    var claimedAvatar: String? {
        guard claimedName != nil, claimedIcon == nil, let avatar,
              avatar.range(of: #"^/api/avatars/[\w-]+(/[\w-]+)*\.png$"#, options: .regularExpression) != nil
        else { return nil }
        return avatar
    }
    /// A registered outside agent: the host checked its key and named it in `claims`.
    /// Anything shaped otherwise stays a claimed name with its doubt, exactly as before.
    var isOutsideAgent: Bool {
        guard isUnknown, claimedName != nil, let external else { return false }
        return external.range(of: #"^xa-[\w-]{1,64}$"#, options: .regularExpression) != nil
    }
    /// As VoiceOver says it, one sentence: the name and what it is, together.
    var spoken: String {
        if let claimedName { return isOutsideAgent ? "Message from \(claimedName), outside agent." : "Message from \(claimedName), name not verified." }
        return heading
    }
    /// What you answered, which is your word whoever typed it.
    var isAnswer: Bool { isAh && kind == "answer" }

    /// How a line of ah's own opens: "You answered", "Question expired". An event this app doesn't
    /// know is Agent House's, never its raw word.
    var ahLabel: String {
        if isAnswer { return "You answered" }
        return switch event {
        case "expired": "Question expired"
        case "closed": "You closed a question"
        // Only the app says this one: the host tells nobody (`QuestionOver`).
        case "withdrawn": "Question withdrawn"
        // Decided where sign-in is off: by whom isn't known.
        case "answered": "Answered"
        case "decided": "You decided"
        case "interrupted": "Interrupted, then restarted"
        case "continue": "Told to carry on"
        case "scheduled": "Scheduled"
        case "mail": "Mail"
        default: "Agent House"
        }
    }

    /// Who and what, over its words in the queue: "Chips padding finished its turn", "You answered
    /// Which version?".
    var heading: String {
        if let claimedName { return isOutsideAgent ? "\(claimedName) · outside agent" : "\(claimedName) · name not verified" }
        if isUnknown { return Self.senderUnknown }
        guard isAh else { return "\(title ?? session) \(what)" }
        return isAnswer ? [ahLabel, asked].compactMap(\.self).joined(separator: " ") : ahLabel
    }

    /// Its question as plain words: `code` without its ticks.
    var asked: String? { question.map(AskParts.plain) }

    /// What it is, after the session's name: "finished its turn", "mail · Tests", "message".
    var what: String {
        if isUnknown { return "" }
        switch kind {
        case "event":
            switch event {
            case "idle": return "finished its turn"
            case "waiting": return "is waiting for input"
            case let event?: return event
            case nil: return "event"
            }
        case "mail": return subject.map { "mail · \($0)" } ?? "mail"
        default: return "message"
        }
    }

    /// Its words folded to one line: the first. An event's first says what happened, which `what`
    /// says already: the next one ("Latest reply: …").
    /// ah's own about a question: the question.
    func peek(_ text: String) -> String {
        if isAh, !isAnswer, let asked { return asked }
        let lines = text.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        return (isEvent && !isAh && lines.count > 1 ? lines[1] : lines.first) ?? ""
    }

    /// As one line names it: "Chips padding finished its turn", "Mail from Chips padding · Tests".
    var line: String {
        if claimedName != nil { return claimedIcon.map { "\($0) \(heading)" } ?? heading }
        if isUnknown { return Self.senderUnknown }
        let who = title ?? session
        if isAnswer { return asked.map { "User, answering “\($0)”" } ?? "User, answering a question" }
        if isAh { return "\(who): \(ahLabel)" }
        switch kind {
        case "event": return "\(who) \(what)"
        case "mail": return "Mail from \(who)" + (subject.map { " · \($0)" } ?? "")
        default: return "Message from \(who)"
        }
    }
}

struct ToolCall: Codable, Equatable, Sendable, Identifiable {
    let id: String
    let name: String
    /// Parsed arguments, or `{input: <raw>}` when they weren't JSON.
    let args: [String: JSONValue]

    subscript(key: String) -> JSONValue? { args[key] }
}

struct ToolResult: Codable, Equatable, Sendable {
    let callId: String
    let text: String
    let isError: Bool
    let data: [String: JSONValue]?
    let images: [String]?
    let truncated: Bool?
    /// What it has so far: the command is still going.
    var running: Bool? = nil
    /// From the call to this result, in milliseconds, where the host's transcript says.
    var ms: Double? = nil
    /// The agent's record says this was refused, by you or by its rules: it never ran. `isError` is true beside it.
    var refused: Bool? = nil
}

extension [String: ToolResult] {
    /// The call is over: it has a result, and not only what a running command printed so far.
    func finished(_ id: String) -> Bool { self[id].map { $0.running != true } ?? false }
}

/// An `ah-widget` object: `type` plus whatever fields it carries, kept as data.
struct Widget: Codable, Equatable, Sendable {
    let type: String
    let fields: [String: JSONValue]

    init(type: String, fields: [String: JSONValue]) {
        self.type = type
        self.fields = fields
    }

    init(from decoder: any Decoder) throws {
        let object = try [String: JSONValue](from: decoder)
        guard let type = object["type"]?.string else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "widget without a type"))
        }
        self.type = type
        fields = object
    }

    func encode(to encoder: any Encoder) throws {
        try fields.encode(to: encoder)
    }

    subscript(key: String) -> JSONValue? { fields[key] }
}

enum FeedPart: Codable, Equatable, Sendable {
    case text(String)
    case reasoning(String)
    case media(kind: String, src: String, alt: String?)
    case toolCall(ToolCall)
    case toolResult(ToolResult)
    case widget(Widget)
    case notice(kind: NoticeKind, text: String)
    /// A part type this build doesn't know: kept, never rendered as something else.
    case unknown(type: String)

    enum NoticeKind: String, Codable, Sendable { case compacted, interrupted, info }

    /// Words the agent wrote (its reply and its thinking): text you can select.
    var isWords: Bool {
        switch self {
        case .text, .reasoning: true
        default: false
        }
    }

    private enum CodingKeys: String, CodingKey { case type, text, kind, src, alt, call, result, widget }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let type = try c.decode(String.self, forKey: .type)
        switch type {
        case "text": self = .text(try c.decode(String.self, forKey: .text))
        case "reasoning": self = .reasoning(try c.decode(String.self, forKey: .text))
        case "media": self = .media(kind: try c.decode(String.self, forKey: .kind), src: try c.decode(String.self, forKey: .src), alt: try c.decodeIfPresent(String.self, forKey: .alt))
        case "tool_call": self = .toolCall(try c.decode(ToolCall.self, forKey: .call))
        case "tool_result": self = .toolResult(try c.decode(ToolResult.self, forKey: .result))
        case "widget": self = .widget(try c.decode(Widget.self, forKey: .widget))
        case "notice":
            let kind = NoticeKind(rawValue: try c.decode(String.self, forKey: .kind)) ?? .info
            self = .notice(kind: kind, text: try c.decode(String.self, forKey: .text))
        default: self = .unknown(type: type)
        }
    }

    func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .text(let text):
            try c.encode("text", forKey: .type)
            try c.encode(text, forKey: .text)
        case .reasoning(let text):
            try c.encode("reasoning", forKey: .type)
            try c.encode(text, forKey: .text)
        case .media(let kind, let src, let alt):
            try c.encode("media", forKey: .type)
            try c.encode(kind, forKey: .kind)
            try c.encode(src, forKey: .src)
            try c.encodeIfPresent(alt, forKey: .alt)
        case .toolCall(let call):
            try c.encode("tool_call", forKey: .type)
            try c.encode(call, forKey: .call)
        case .toolResult(let result):
            try c.encode("tool_result", forKey: .type)
            try c.encode(result, forKey: .result)
        case .widget(let widget):
            try c.encode("widget", forKey: .type)
            try c.encode(widget, forKey: .widget)
        case .notice(let kind, let text):
            try c.encode("notice", forKey: .type)
            try c.encode(kind, forKey: .kind)
            try c.encode(text, forKey: .text)
        case .unknown(let type):
            try c.encode(type, forKey: .type)
        }
    }

    var isNotice: Bool {
        if case .notice = self { return true }
        return false
    }

    var isToolResult: Bool {
        if case .toolResult = self { return true }
        return false
    }
}

/// Server → client stream messages (SSE event name = `type`).
enum FeedMessage: Equatable, Sendable {
    case snapshot(reason: SnapshotReason, harness: String, entries: [FeedEntry], floor: Int, head: Int, hasOlder: Bool)
    case append(entries: [FeedEntry], head: Int)
    case unavailable(reason: String)

    /// `resume`: the host carried on from this device's own copy (`?after=`), sending what
    /// came after it rather than the newest page.
    enum SnapshotReason: String, Codable, Sendable { case initial, rotated, truncated, resume }

    private struct Wire: Decodable {
        let type: String
        let reason: String?
        let harness: String?
        let entries: [FeedEntry]?
        let floor: Int?
        let head: Int?
        let hasOlder: Bool?
    }

    /// Decodes one SSE event; nil for an event name this build doesn't know.
    static func decode(_ event: ServerSentEvent) throws -> FeedMessage? {
        guard ["snapshot", "append", "unavailable"].contains(event.name) else { return nil }
        let wire = try JSONDecoder().decode(Wire.self, from: Data(event.data.utf8))
        switch wire.type {
        case "snapshot":
            return .snapshot(
                reason: SnapshotReason(rawValue: wire.reason ?? "") ?? .initial, harness: wire.harness ?? "",
                entries: wire.entries ?? [], floor: wire.floor ?? 0, head: wire.head ?? 0, hasOlder: wire.hasOlder ?? false
            )
        case "append": return .append(entries: wire.entries ?? [], head: wire.head ?? 0)
        case "unavailable": return .unavailable(reason: wire.reason ?? "not-found")
        default: return nil
        }
    }
}

/// GET /feed?before=seq: one page of older entries.
struct FeedPage: Codable, Equatable, Sendable {
    let entries: [FeedEntry]
    let hasOlder: Bool
}

/// GET /feed/prompts: every message you sent, oldest first (the message rail).
struct FeedPrompt: Codable, Equatable, Sendable, Hashable {
    let seq: Int
    let at: Double
    let text: String
}
