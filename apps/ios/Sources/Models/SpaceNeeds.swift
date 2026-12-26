import Foundation

/// Everything that waits on you, and the Space each of it belongs to (docs/spec/03-attention.md). The Inbox
/// shows all of it; narrowed to a Space, only what's known to belong there. What can't be placed (a scheduled
/// job's question, one from a session nobody knows any more) is in the whole Inbox alone, and counts there.
struct SpaceNeeds: Equatable, Sendable {
    /// Sessions that wait for an answer, on every host.
    var asks: [SessionRow] = []
    /// The hub's own: questions and decisions, sessions cut off together, reviews, what agents told you.
    var decisions: [JobsStateDTO.Waiting] = []
    /// Of those, by run, the ones that are over: their cards only say that your answer came second.
    var over: Set<String> = []
    var interrupted: [InterruptedIncident] = []
    var reviews: [ReviewStateDTO.Alert] = []
    var notices: NoticesStateDTO?
    /// Where a session that asked or told is found: running now, else in History.
    var sessions: [SessionRow] = []
    var history: [HistoryRow] = []
    /// The hub's name, and whether it works out the Space each session is in (`spaces` 3).
    var host = ""
    var placing = false
    /// Which repository a layer is in, and the Space sessions of each repository are in (`owner/name`, lowercased).
    var branches: [ReviewStateDTO.Branch] = []
    var repos: [String: InboxProject] = [:]

    /// What "Needs you" counts; a notice asks nothing.
    var count: Int { asks.count + asked + reviews.count }
    /// Of those, the ones no session's row or review stands for.
    var asked: Int { waiting.count + interrupted.count }
    private var waiting: [JobsStateDTO.Waiting] { decisions.filter { !over.contains($0.runId) } }

    // MARK: Where each belongs

    static func place(_ row: SessionRow) -> InboxProject? {
        row.spaceName.map { InboxProject(host: row.host, name: $0) } ?? (row.hostPlacesSpaces ? .outside : nil)
    }

    static func place(_ row: HistoryRow) -> InboxProject? {
        row.spaceName.map { InboxProject(host: row.host, name: $0) } ?? (row.hostPlacesSpaces ? .outside : nil)
    }

    /// The hub's session `uid`: another host may have one with the same id, and it isn't that one.
    func place(session uid: String?) -> InboxProject? {
        guard let uid else { return nil }
        if let row = sessions.first(where: { $0.isLocal && $0.uid == uid }) { return Self.place(row) }
        return history.first { $0.isLocal && $0.dto.ref == uid }.flatMap { Self.place($0) }
    }

    /// By what the host says of it; one that says nothing, by its layer's repository.
    func place(_ alert: ReviewStateDTO.Alert) -> InboxProject? {
        if let space = alert.space, !space.isEmpty { return InboxProject(host: host, name: space) }
        if let project = alert.project, !project.isEmpty { return placing ? .outside : InboxProject(host: host, name: project) }
        return branches.first { $0.stackId == alert.stackId && $0.pr == alert.pr }.flatMap { repos[$0.repo.lowercased()] }
    }

    /// Where sessions of the project at `root` are: in the Space it's attached to, in none, or (a host older
    /// than `spaces` 3) under its own name. Nil while the host's Spaces aren't read yet.
    static func place(project root: String, host: String, placing: Bool, spaces: [SpaceDTO]?, home: String?) -> InboxProject? {
        guard placing else { return InboxProject(host: host, name: SpacePlacement.name(LaunchState.canonicalProjectPath(root))) }
        guard let spaces else { return nil }
        return SpacePlacement.attachedSpace(folder: root, spaces: spaces, home: home).map { InboxProject(host: host, name: $0) } ?? .outside
    }

    /// How many of the hub's own belong to a session or project it knows: its block's, where the list has one per
    /// host. The rest is in the whole Inbox alone.
    var placed: Int {
        waiting.filter { place(session: $0.from?.uid) != nil }.count + reviews.filter { place($0) != nil }.count
            + interrupted.filter { !$0.sessions.isEmpty }.count
    }

    // MARK: One Space's

    /// What belongs to `project`; nil: all of it.
    func narrowed(to project: InboxProject?) -> SpaceNeeds {
        guard let project else { return self }
        var mine = self
        mine.asks = asks.filter { Self.place($0) == project }
        mine.decisions = decisions.filter { place(session: $0.from?.uid) == project }
        mine.interrupted = interrupted.compactMap { $0.part(of: project) }
        mine.reviews = reviews.filter { place($0) == project }
        mine.notices = notices.flatMap { notices in
            let open = notices.open.filter { place(session: $0.from?.uid) == project }
            return open.isEmpty ? nil : NoticesStateDTO(count: open.count, open: open)
        }
        return mine
    }

    /// How many need you in each Space. Sessions of two Spaces cut off together count once in each.
    var counts: [InboxProject: Int] {
        var counts: [InboxProject: Int] = [:]
        for row in asks { if let place = Self.place(row) { counts[place, default: 0] += 1 } }
        for decision in waiting { if let place = place(session: decision.from?.uid) { counts[place, default: 0] += 1 } }
        for alert in reviews { if let place = place(alert) { counts[place, default: 0] += 1 } }
        for incident in interrupted {
            for place in Set(incident.sessions.compactMap { Self.place($0) }) { counts[place, default: 0] += 1 }
        }
        return counts
    }

    /// "2 need you", said beside a Space's name; nil for none.
    static func words(_ count: Int) -> String? {
        count > 0 ? "\(count) need\(count == 1 ? "s" : "") you" : nil
    }

    /// "2 need you elsewhere", in a Space where nothing does.
    static func elsewhere(_ count: Int) -> String? { words(count).map { "\($0) elsewhere" } }
}

extension InterruptedIncident {
    /// Its sessions in that Space, as an incident of their own: restoring or dismissing it leaves the others.
    /// Named one by one even when they're all of them: another can still join the incident.
    func part(of project: InboxProject) -> InterruptedIncident? {
        let kept = sessions.filter { SpaceNeeds.place($0) == project }
        guard !kept.isEmpty else { return nil }
        // ah brings these back while there's one it hasn't given up on.
        let reviving = incident.reviving.map { $0 && kept.contains { $0.dto.interrupted?.failed == nil } }
        let part = InterruptionsStateDTO.Incident(id: incident.id, cause: incident.cause, at: incident.at, count: kept.count,
                                                  midTurn: kept.filter { $0.dto.interrupted?.midTurn == true }.count, reviving: reviving)
        return InterruptedIncident(incident: part, sessions: kept, only: kept.map(\.dto.ref), place: project)
    }
}
