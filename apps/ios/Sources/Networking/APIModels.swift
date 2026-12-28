import Foundation

// Typed request/response bodies for `apps/server/web/api.ts`. Names follow the web client so a
// reader can move between the two. Unknown fields are ignored; absent optionals stay nil.

/// What a send did (`server/core.ts` SendResult). `delivered` means typed into the agent's
/// terminal: never presented as "the agent got it" until its transcript shows the message.
struct SendResult: Codable, Equatable, Sendable {
    enum Outcome: String, Codable, Sendable { case delivered, queued }
    let outcome: Outcome
    let windowId: String
    let resumed: Bool
    let queued: Int
    let queueId: String?
    /// Queued only because a new agent's UI isn't up yet.
    let starting: Bool?
    /// Queued because a screen is in front of the agent's prompt ("signin", "trust", "setup")
    /// or a picker is up ("picker"); it goes in once that's answered.
    var held: String? = nil
}

struct QueueItem: Codable, Equatable, Sendable, Identifiable {
    let id: String
    let text: String
    let enter: Bool
    /// Seconds since the epoch.
    let at: Double
    /// Typed in, but the agent's conversation never showed it: not queued. Send Now types it
    /// again; removing it lets it go. Only listed when asked for (`queueAndUnsent`).
    var unsent: Bool?
    /// What the host typed for another session or about one (`messageFrom`): it waits behind
    /// yours, in its own lane, and isn't yours to edit or move. Its `text` is its words.
    var from: MessageFrom? = nil
}

extension QueueItem {
    private enum CodingKeys: String, CodingKey { case id, text, enter, at, unsent, from }

    /// A `from` this app can't read is ignored: the row is shown as before hosts said.
    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        text = try c.decode(String.self, forKey: .text)
        enter = try c.decode(Bool.self, forKey: .enter)
        at = try c.decode(Double.self, forKey: .at)
        unsent = try c.decodeIfPresent(Bool.self, forKey: .unsent)
        from = try? c.decodeIfPresent(MessageFrom.self, forKey: .from)
    }
}

struct CreatedWindow: Codable, Equatable, Sendable {
    let id: String
    let uid: String
}

struct ResumeResult: Codable, Equatable, Sendable {
    let id: String
    let uid: String
    let resumed: Bool
    /// Its shell wasn't free for the agent's line (something half typed): the session went on in a new window, and this is
    /// the old one, a terminal of its own now.
    let left: String?
    /// What to say of it: nothing where it went on in its own window.
    var said: String? { left == nil ? nil : "Resumed in a new window. Your old terminal is still open beside it." }
}

struct NewSessionRequest: Encodable, Equatable, Sendable {
    var preset: String
    var cwd: String
    var session: String
    var label: String
    var resume: Bool = false
    var worktree: Bool? = nil
    var create: Bool? = nil
    var git: Bool? = nil
    var mode: String? = nil
    var model: String? = nil
    var effort: String? = nil
    var extraArgs: String? = nil
    /// "Trust the folder automatically": the host accepts the agent's folder-trust prompt.
    var trust: Bool? = nil
    /// Explicit virtual Space membership (`spaces` 2): assigns the new session to this Space regardless of cwd.
    var space: String? = nil
    /// Initial supervision metadata (`features.supervision` 1): Chief of Staff, worker, Space scope.
    var supervision: SupervisionDTO? = nil
    /// The joined machine to start on (`multiHostExecution`); nil: the host itself.
    var placement: Placement? = nil
    /// Names this start: asked again with the same one, the host answers with the first result and
    /// never starts a second session (`LaunchAttempt`). An older one doesn't read it without a `placement`.
    var requestId: String? = nil

    struct Placement: Encodable, Equatable, Sendable { let hostId: String }
}

struct ForkInfo: Codable, Equatable, Sendable {
    let canFork: Bool
    let reason: String?
    let harness: String
    let title: String
    let suggestedName: String
    let branch: String?
    let head: String?
    let dirty: Int
    let busy: Bool
    let mode: String?
    let model: String?
    let effort: String?
    let dangerous: Bool
}

struct ForkRequest: Encodable, Equatable, Sendable {
    /// Names this fork: asked again by it, it's answered with the one there is.
    var requestId: String? = nil
    var name: String? = nil
    var prompt: String? = nil
    var model: String? = nil
    var effort: String? = nil
    var mode: String? = nil
}

struct ForkResult: Codable, Equatable, Sendable {
    let uid: String
    let id: String
    let harnessId: String
    let worktree: String
    let branch: String
    let base: String
    let prompt: SendResult.Outcome?
}

struct QuestionAnswer: Codable, Equatable, Sendable {
    var picked: [Int]
    var text: String? = nil
    /// Notes on the pick of a question with previews (the dialog's "n to add notes").
    var notes: String? = nil
}

struct SlashCommand: Codable, Equatable, Sendable, Hashable {
    let name: String
    let description: String
    let source: String
}

struct Draft: Codable, Equatable, Sendable {
    let text: String
    /// Milliseconds since the epoch.
    let at: Double
    let device: String
    let client: String
    /// The chips the box held over the words, which the text begins with (`draftParts`); none
    /// from an older host, or a box with no chips (the web's).
    var parts: [DraftPart]? = nil
    /// Who wrote it, as the host knows it and never as they say; none from an older host, or where
    /// sign-in is off.
    var by: Writer? = nil

    struct Writer: Codable, Equatable, Sendable {
        /// `you` (signed in, on `device`) or `unknown`; a later host may say more.
        let kind: String
        /// It's this very sign-in's own.
        var here: Bool? = nil
    }
}

/// A chip in a saved draft: what kind (quote, reuse, paste), its text, and where it came from.
struct DraftPart: Codable, Equatable, Sendable {
    let kind: String
    let body: String
    var source: String? = nil
}

struct DraftEnvelope: Codable, Equatable, Sendable { let draft: Draft? }

struct PromptRecord: Codable, Equatable, Sendable, Hashable {
    let text: String
    let at: Double
}

struct Changes: Codable, Equatable, Sendable {
    struct File: Codable, Equatable, Sendable, Hashable {
        let code: String
        let path: String
        /// ah copied it in from the project's main checkout, and the agent staged it: named, its contents never here.
        var copied: Bool? = nil
    }
    let root: String
    let branch: String
    let files: [File]
    let stat: String
    let patch: String
    let truncated: Bool
}

struct BranchList: Codable, Equatable, Sendable {
    struct Branch: Codable, Equatable, Sendable, Hashable {
        let name: String
        let current: Bool
        let remote: Bool
        let worktree: String?
    }
    let current: String?
    let branches: [Branch]
    let dirty: Int
}

struct PullInfo: Codable, Equatable, Sendable {
    let number: Int?
    let url: String?
}

struct SnapshotInfo: Codable, Equatable, Sendable, Identifiable {
    let id: Int
    let uid: String
    let turn: Int
    let commit: String
    let kind: String
    let promptExcerpt: String
    let branch: String
    let createdAt: Double
    let filesChanged: Int
    let insertions: Int
    let deletions: Int
    let skipped: [String]
    let submodules: Bool
}

struct SnapshotList: Codable, Equatable, Sendable {
    let snapshots: [SnapshotInfo]
    let enabled: Bool
    let available: Bool
    let partial: Bool
    let branch: String?
}

struct SnapshotRestore: Codable, Equatable, Sendable {
    let safety: SnapshotInfo
    let restored: SnapshotInfo
    let notified: Bool
}

struct PreviewDTO: Codable, Equatable, Sendable {
    let uid: String
    let target: Int
    let port: Int
}

struct PreviewInfo: Codable, Equatable, Sendable {
    let preview: PreviewDTO?
    let ports: [Int]
    let live: Bool
}

struct Subscription: Codable, Equatable, Sendable, Identifiable {
    let id: String
    let name: String
    let baseUrl: String
    let model: String
    let hasKey: Bool
    let keyHint: String
    let isDefault: Bool
    let envName: String?
}

struct SubscriptionDraft: Encodable, Equatable, Sendable {
    var id: String? = nil
    var name: String
    var baseUrl: String
    var model: String
    /// Only when the user typed a new key; omitted keeps the saved one.
    var apiKey: String? = nil
    var envName: String? = nil
}

struct EnvVar: Codable, Equatable, Sendable, Identifiable {
    var id: String { name }
    let name: String
    /// Null for a secret: the server returns only `hint`.
    let value: String?
    let secret: Bool
    let hint: String?
}

struct EnvState: Codable, Equatable, Sendable {
    struct Export: Codable, Equatable, Sendable, Hashable {
        let name: String
        let subscriptionId: String
        let subscription: String
    }
    struct Stale: Codable, Equatable, Sendable, Hashable {
        let uid: String
        let title: String
        let agent: String
        /// Null when it can restart now; otherwise why not.
        let restart: String?
    }
    let vars: [EnvVar]
    let exports: [Export]
    let stale: [Stale]
}

struct ChatMessage: Codable, Equatable, Sendable, Hashable {
    enum Role: String, Codable, Sendable { case user, assistant }
    let role: Role
    let text: String
    let at: Double
    let id: Int?
}

struct Followup: Codable, Equatable, Sendable, Hashable {
    let title: String
    let kind: String
    let text: String
}

struct ChatReply: Codable, Equatable, Sendable {
    let message: ChatMessage
    let followups: [Followup]
}

struct ChatThread: Codable, Equatable, Sendable {
    let messages: [ChatMessage]
    let subscriptionId: String?
}

struct ChatSummary: Codable, Equatable, Sendable, Identifiable {
    var id: String { uid }
    let uid: String
    let title: String
    let count: Int
    let lastAt: Double
    let preview: String
}

struct SearchQuery: Equatable, Sendable, Codable, Hashable {
    var q: String
    var scope: String? = nil
    var role: String? = nil
    var project: String? = nil
    var host: String? = nil
    var model: String? = nil
    var limit: Int? = nil
    var offset: Int? = nil
    var from: Double? = nil
    var to: Double? = nil

    /// The query string `web/api.ts search()` builds.
    var queryItems: [URLQueryItem] {
        var items = [URLQueryItem(name: "q", value: q)]
        func add(_ name: String, _ value: String?) { if let value, !value.isEmpty { items.append(URLQueryItem(name: name, value: value)) } }
        add("in", scope)
        add("role", role)
        add("p", project)
        add("h", host)
        add("m", model)
        add("limit", limit.map(String.init))
        add("offset", offset.map(String.init))
        add("from", from.map { $0.plainString })
        add("to", to.map { $0.plainString })
        return items
    }
}

struct SearchExcerpt: Codable, Equatable, Sendable, Hashable {
    let seq: Int?
    let msgId: Int?
    let role: String
    let at: Double
    let snippet: String
}

struct SearchHit: Codable, Equatable, Sendable, Hashable {
    let kind: String
    let host: String
    let ref: String?
    let uid: String?
    let harness: String?
    let harnessId: String?
    let title: String
    let cwd: String
    let at: Double
    let matches: Int
    let excerpts: [SearchExcerpt]
    /// The joined machine its session runs on (`multiHostExecution` 7): `host` is then that
    /// machine's name, and `uid` opens it.
    var hostId: String? = nil
}

struct SearchResponse: Codable, Equatable, Sendable {
    struct Note: Codable, Equatable, Sendable, Hashable { let host: String; let error: String }
    let enabled: Bool
    let building: Bool
    let results: [SearchHit]
    let total: Int
    let tookMs: Double
    let notes: [Note]
}

extension SearchHit {
    /// The conversation it was found in, whatever was found there.
    var conversation: [String?] { [kind, host, ref, uid, harness, harnessId] }
}

extension SearchResponse {
    /// How soon the same is asked again while the index is being brought up to date.
    static let askAgainPace: Duration = .seconds(2)

    /// This answer with what a later one to the same question adds: the rows shown stay where they are, and
    /// what's new comes after them, so nothing moves under a finger or the keyboard.
    func broughtUpToDate(by fresh: SearchResponse) -> SearchResponse {
        guard fresh.enabled else { return fresh }
        let news = Dictionary(fresh.results.map { ($0.conversation, $0) }, uniquingKeysWith: { first, _ in first })
        let shown = Set(results.map(\.conversation))
        let all = results.map { news[$0.conversation] ?? $0 } + fresh.results.filter { !shown.contains($0.conversation) }
        return SearchResponse(enabled: true, building: fresh.building, results: all, total: max(fresh.total, all.count), tookMs: tookMs, notes: fresh.notes)
    }
}

struct SearchStatus: Codable, Equatable, Sendable {
    let enabled: Bool
    let building: Bool
    let sourcesIndexed: Int
    let sourcesKnown: Int
    let entries: Int
    let chatEntries: Int
    let lastBuiltAt: Double
}

struct WorktreeInfo: Codable, Equatable, Sendable, Identifiable {
    var id: String { path }
    struct Live: Codable, Equatable, Sendable, Hashable { let id: String; let name: String }
    struct Owner: Codable, Equatable, Sendable, Hashable { let id: String; let title: String; let lifecycle: String }
    let path: String
    let branch: String
    let repo: String
    let head: String
    let dirty: Int
    let ahead: Int
    let sizeBytes: Double?
    let sizePartial: Bool
    let sizeTooLarge: Bool
    let lastActivityAt: Double
    let live: [Live]
    let sessions: [Owner]
    let orphan: Bool
}

struct BulkRemoveResult: Codable, Equatable, Sendable {
    let path: String
    let ok: Bool
    let error: String?
    let gone: Bool?
}

struct FsEntry: Codable, Equatable, Sendable, Hashable {
    enum Kind: String, Codable, Sendable { case dir, file, other }
    let name: String
    let type: Kind
    let size: Double
    let mtime: Double
}

struct FsListing: Codable, Equatable, Sendable {
    let path: String
    let parent: String?
    let entries: [FsEntry]
    let roots: [String]?
}

enum DirState: String, Codable, Sendable { case dir, new, file, missing, outside }

struct DirStatus: Codable, Equatable, Sendable {
    let state: DirState
    let root: String
    let git: Bool?
    let hasHead: Bool?
    /// Whether a session starts in a checkout of its own there unless it's told otherwise (`checkouts.autoIsolate`); nil from an older host.
    var isolates: Bool? = nil
}

struct HarnessInfo: Codable, Equatable, Sendable, Identifiable {
    let id: String
    let name: String
    let command: String
    let custom: Bool
    let installed: Bool
    let hidden: Bool
    let version: String?
    let changes: [String]
}

struct Harnesses: Codable, Equatable, Sendable {
    struct Suggestion: Codable, Equatable, Sendable, Hashable { let command: String; let name: String }
    let agents: [HarnessInfo]
    let suggestions: [Suggestion]
}

struct HooksStatus: Codable, Equatable, Sendable {
    struct Claude: Codable, Equatable, Sendable { let wired: Int; let of: Int; let file: String }
    struct Codex: Codable, Equatable, Sendable { let wired: Bool; let otherNotify: Bool; let file: String }
    struct Audit: Codable, Equatable, Sendable {
        struct Last: Codable, Equatable, Sendable { let at: Double; let ask: String; let screen: String }
        let checked: Int
        let missed: Int
        let last: Last?
    }
    let claude: Claude
    let codex: Codex
    let audit: [String: Audit]?
}

struct OmarchyTheme: Codable, Equatable, Sendable {
    let name: String
    let mode: String
    let colors: [String: String]
    let font: String?
}

struct UploadedPath: Codable, Equatable, Sendable { let path: String }

/// The checkout a host runs (`GET /api/system/version`, feature `serverUpdate`).
struct HostVersion: Codable, Equatable, Sendable {
    /// Sent by the version route; an update check's `current` leaves it out.
    var api: Int?
    let commit: String
    /// Nil on a detached commit.
    let branch: String?
    /// ISO 8601.
    let committedAt: String
    let subject: String
    /// No tracked file differs from the commit.
    let clean: Bool
    /// App releases (`ios/v<version>` tags) the checkout contains, oldest first.
    let appReleases: [String]
    /// What the server runs: the commit it started from, which a checkout moved on by hand
    /// (without a build and a restart) isn't. Nil from a host that doesn't say (then: `commit`).
    var running: HostRunning?
    /// On a hub (`houseUpdate` 1): each joined machine, the commit it runs, and its part in the
    /// last House update. Nil from a host before it, or from an update check's `current`.
    var hosts: [HouseMachine]?
    /// That House update; nil when there was none.
    var house: HouseUpdateState?

    var short: String { String(commit.prefix(8)) }
    /// What runs here: the commit the server loaded, else the checkout's.
    var runs: String { running?.commit ?? commit }
}

/// A House update (`apps/server/server/houseUpdate.ts`): the commit every machine goes to, and
/// the hub's own part (`updating`, `updated`, or `failed`: then no other machine was asked).
struct HouseUpdateState: Codable, Equatable, Sendable {
    let to: String
    let startedAt: Double
    let hub: String
}

/// One joined machine, as the hub's Version lists it.
struct HouseMachine: Codable, Equatable, Sendable, Identifiable {
    let id: String
    let name: String
    let online: Bool
    let os: String?
    /// What it runs; nil from a host before House updates (then `version`, short).
    let commit: String?
    let version: String?
    /// Whether its config lets its hub update it; nil when it didn't say.
    let updates: Bool?
    let update: HouseMachineUpdate?

    var short: String { commit.map { String($0.prefix(8)) } ?? version ?? "unknown" }
}

/// Its part in the House update: `waiting`, `asked`, `updating`, `updated`, `refused`, `failed`,
/// `rolled_back` or `by_hand`, and why, in its own words, when it didn't take.
struct HouseMachineUpdate: Codable, Equatable, Sendable {
    let phase: String
    let at: Double
    let reason: String?
    let code: String?

    /// Asked and not back yet to say how it went.
    var onItsWay: Bool { phase == "asked" || phase == "updating" }
    /// It didn't take there.
    var failed: Bool { phase == "refused" || phase == "failed" || phase == "rolled_back" }
}

/// What a host's server loaded (`running`): its checkout's commit when it started.
struct HostRunning: Codable, Equatable, Sendable {
    let commit: String
    /// ISO 8601.
    let startedAt: String

    var short: String { String(commit.prefix(8)) }
}

/// What updating the host from GitHub would do (`POST /api/system/update`, `check: true`). Moves nothing.
struct HostUpdateCheck: Codable, Equatable, Sendable {
    struct Target: Codable, Equatable, Sendable {
        let commit: String
        let committedAt: String
        let subject: String
    }
    struct Blocked: Codable, Equatable, Sendable {
        let code: String
        let message: String
    }
    /// Why the checkout as it is needs building and restarting into, though GitHub has nothing
    /// newer: `checkout_moved` (it isn't what runs), `build_older` (the page predates its last move).
    struct Rebuild: Codable, Equatable, Sendable {
        let code: String
        let message: String
    }
    let current: HostVersion
    /// What the server runs. Nil from a host that doesn't say: then `behind` counts from `current`.
    let running: HostRunning?
    /// GitHub's main as just fetched.
    let target: Target
    /// Commits the host is behind it; 0: up to date.
    let behind: Int
    /// What GitHub's main lacks of what this app sent, as "name version". Empty: it serves the app.
    let missing: [String]
    /// Why the host's checkout can't move to it (another branch, local changes, commits of its own).
    let blocked: Blocked?
    /// Set when an update would build and restart into the checkout as it is. Nil from a host that doesn't say.
    let rebuild: Rebuild?

    /// What the check says, in a line: why it can't, what GitHub has, what needs building, or up to date.
    var summary: String {
        if let blocked { return blocked.message }
        if !missing.isEmpty { return "GitHub’s main doesn’t have \(AppProtocol.inWords(missing)) yet, so updating wouldn’t help." }
        if behind > 0 { return "GitHub’s main is \(behind) commit\(behind == 1 ? "" : "s") ahead: \(target.commit.prefix(8)), “\(target.subject)”." }
        return rebuild?.message ?? "Up to date with GitHub."
    }
}

/// An update's answer: the host built `to` and restarts into it, or was already there.
struct HostUpdated: Codable, Equatable, Sendable {
    let ok: Bool
    let updated: Bool
    let from: String
    let to: String
    let restarting: Bool
}

struct ClearedUploads: Codable, Equatable, Sendable {
    let ok: Bool
    let removed: Int
}

struct Hello: Codable, Equatable, Sendable {
    let ah: Bool
    let hostname: String
    let auth: Bool
}

struct AuthStatus: Codable, Equatable, Sendable {
    let enabled: Bool
    let enrolled: Bool
    let authenticated: Bool
    let password: Bool
}

/// Settings → Security (`server/auth.ts` overview + recent audit).
struct AuthOverview: Codable, Equatable, Sendable {
    struct Passkey: Codable, Equatable, Sendable, Identifiable {
        let id: String
        let label: String
        let createdAt: Double
        let lastUsedAt: Double
    }
    struct SignIn: Codable, Equatable, Sendable, Identifiable {
        let id: String
        let label: String
        let via: String
        let createdAt: Double
        let lastSeenAt: Double
        let expiresAt: Double
        let current: Bool
        let native: Bool?
        let deviceId: String?
        /// An app's unused too long to get in: only its alerts go on, until `expiresAt`. Older hosts don't say.
        var alertsOnly: Bool?
        /// The passkeys that can have made it: more than one when the host can't tell. Older hosts don't say.
        let madeWith: [String]?
    }
    struct Device: Codable, Equatable, Sendable, Identifiable {
        let id: String
        let label: String
        let createdAt: Double
        let lastUsedAt: Double
        let current: Bool
    }
    struct Token: Codable, Equatable, Sendable, Identifiable {
        let id: String
        let name: String
        let createdAt: Double
        let lastUsedAt: Double
    }
    let passkeys: [Passkey]
    let sessions: [SignIn]
    let devices: [Device]?
    let tokens: [Token]
    let password: Bool
    let enabled: Bool
    let idleHours: Double
    let maxDays: Double
    let audit: [JSONValue]?
    /// Where Tailscale Serve publishes the host; null when it doesn't, absent from older hosts.
    var address: String? = nil
}

struct SetupCode: Codable, Equatable, Sendable {
    let code: String
    let ttlMinutes: Int
}

struct APNsStatus: Codable, Equatable, Sendable {
    struct Registration: Codable, Equatable, Sendable {
        struct Events: Codable, Equatable, Sendable { let waiting: Bool; let done: Bool }
        let environment: String
        let events: Events
        let preview: String
        let at: Double
    }
    let configured: Bool
    let registration: Registration?
}

/// Alerts through the relay (`features.pushRelay`), for this sign-in.
struct RelayStatus: Codable, Equatable, Sendable {
    struct Registration: Codable, Equatable, Sendable {
        let events: RelayRegistration.Events
        /// `full` or `private`.
        let preview: String
        let at: Double
        /// Why nothing is sent any more: `ticket` (the relay refused it) or `gone` (Apple no longer takes
        /// the device token). Nil while it's on.
        let stopped: String?
    }
    /// This host has a relay, and no Apple key of its own.
    let configured: Bool
    /// What a ticket names, so that only this host can use it.
    let sender: String?
    let registration: Registration?
}

struct RelayRegistration: Codable, Equatable, Sendable {
    struct Events: Codable, Equatable, Sendable { let waiting: Bool; let done: Bool }
    let ticket: String
    let secret: String
    let events: Events
    let preview: String
}

struct ActivityRegistration: Codable, Equatable, Sendable {
    let uid: String
    let token: String
    let environment: String
}

struct SummaryResult: Codable, Equatable, Sendable { let summary: String }
struct SummaryUsed: Codable, Equatable, Sendable {
    /// "No summary", among them.
    static let none = "none"
    let used: [String]
}
struct ModelsResult: Codable, Equatable, Sendable { let models: [String] }
struct SwitchModeResult: Codable, Equatable, Sendable { let switched: Bool }
struct RelaunchResult: Codable, Equatable, Sendable { let uid: String; let id: String }
struct ChooseResult: Codable, Equatable, Sendable { let ok: Bool; let label: String }
struct BranchSwitch: Codable, Equatable, Sendable { let branch: String }
struct PromptsResult: Codable, Equatable, Sendable { let prompts: [FeedPrompt] }
struct PreviewStart: Codable, Equatable, Sendable { let preview: PreviewDTO }
struct BulkRemoveResponse: Codable, Equatable, Sendable { let results: [BulkRemoveResult] }
struct HooksAction: Codable, Equatable, Sendable { let messages: [String]; let status: HooksStatus }

/// `bind`: a Hyprland binding to paste by hand (the host never edits its bindings).
struct DesktopStatus: Codable, Equatable, Sendable {
    let installed: Bool
    let omarchy: Bool
    let url: String
    let file: String
    let bind: String
}

struct DesktopAction: Codable, Equatable, Sendable { let messages: [String]; let status: DesktopStatus }

/// Settings → System → Developer: the host's log (`server/devlog.ts`), feature `logging`.
struct LoggingStatus: Codable, Equatable, Sendable {
    struct LogFile: Codable, Equatable, Sendable { let name: String; let bytes: Int }
    struct Day: Codable, Equatable, Sendable { let day: String; let files: [LogFile] }
    let server: Bool
    let dir: String
    let keepDays: Int
    let days: [Day]
}

/// A stretch of this device's log, sent for the host to keep beside its own.
struct ClientLogBundle: Encodable, Sendable {
    let client: ClientLog.Sender
    let note: String?
    let entries: [[String: JSONValue]]
}

/// Where the host kept a bundle: the file an agent on it reads.
struct ClientLogSaved: Codable, Equatable, Sendable { let file: String; let entries: Int }

struct CreatedToken: Codable, Sendable { let token: String }
