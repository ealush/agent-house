import Foundation

/// A live session on some host, as every list shows it: its wire data plus where it lives.
struct SessionRow: Equatable, Sendable, Identifiable {
    /// Selection/navigation key: uid on the hub, "host/uid" on a peer.
    let key: String
    /// The host's name (the hub's own hostname for local sessions).
    let host: String
    let isLocal: Bool
    let dto: SessionDTO
    /// Its host works out the Space each session is in (`spaces` 3): `space` absent means none.
    var hostPlacesSpaces = false
    /// Its host sends when you last wrote to each session (`replyUserAt`); an older one doesn't,
    /// and "your latest message" then reads from what it does send.
    var hostSendsUserAt = false

    var id: String { key }
    /// The Space it's in, as lists group and label it (docs/spec/17-spaces.md): on a `spaces` 3
    /// host the host's `space` (nil: in none, never its project); on an older one its explicit
    /// `space`, else its project.
    var spaceName: String? {
        if let space = dto.space, !space.isEmpty { return space }
        return hostPlacesSpaces || dto.project.isEmpty ? nil : dto.project
    }
    /// The project to name beside its Space: the page wears that one's color. Nil when the Space's name says it.
    var projectBesideSpace: String? { dto.project.isEmpty || dto.project == spaceName ? nil : dto.project }
    var uid: String { dto.uid }
    var title: String { dto.title }
    var word: StatusWord { StatusWord(dto) }

    /// When it last did something, in epoch seconds (`web/sessionOrder.ts` `lastActive`). Waiting for
    /// you: when it asked, so its age is how long you've kept it waiting. Else its conversation's last
    /// message once read, or its terminal's last output. Tmux's output time also ticks when an agent's
    /// screen merely redraws (a resize, a reattach), which gives every agent the same time at once; a
    /// working one is drawing its work, so that time is its own.
    var lastActive: Double {
        if dto.status == .waiting, let since = dto.waitingSince, since > 0 { return since }
        guard dto.status != .busy, let at = dto.reply?.at, at > 0 else { return dto.activity }
        return at / 1000
    }
}

extension SessionRow {
    /// When you last wrote to it, in epoch seconds (`web/sessionOrder.ts` `yoursAt`): the host's
    /// own answer where it gives one; else the last message when it's yours, else its opening.
    var yourLatest: Double {
        if hostSendsUserAt, let at = dto.reply?.userAt, at > 0 { return at / 1000 }
        if let reply = dto.reply, reply.isYours, reply.at > 0 { return reply.at / 1000 }
        return max(dto.createdAt, 0)
    }
}

/// An ended or discovered conversation with its host.
struct HistoryRow: Equatable, Sendable, Identifiable {
    let host: String
    let isLocal: Bool
    let dto: HistoryItemDTO
    /// As `SessionRow.hostPlacesSpaces`.
    var hostPlacesSpaces = false
    var id: String { isLocal ? dto.ref : "\(host)/\(dto.ref)" }
    /// The Space it was in: a `spaces` 3 host's `space` (nil: none); an older host's project.
    var spaceName: String? {
        if hostPlacesSpaces { return dto.space }
        return dto.project.isEmpty ? nil : dto.project
    }
}

/// Sessions cut off together (`web/InterruptedCard.tsx`): what did it, when, and which sessions.
struct InterruptedIncident: Equatable, Sendable, Identifiable {
    let incident: InterruptionsStateDTO.Incident
    /// Its sessions from History, the ones that were working first.
    let sessions: [HistoryRow]
    /// In one Space's Inbox, its sessions there: what's restored or dismissed. Nil: all of them.
    var only: [String]? = nil
    /// The Space this is the part of; nil: the whole incident.
    var place: InboxProject? = nil
    /// A part isn't the whole: a card that becomes the other is a new one, and is read first.
    var id: String { place.map { "\(incident.id) in \($0.host)/\($0.name)" } ?? incident.id }

    /// "3 sessions were interrupted", or one's own title; never "1 sessions" when its row isn't
    /// in History (it lists only so many).
    var title: String {
        guard incident.count == 1 else { return "\(incident.count) sessions were interrupted" }
        return sessions.first.map { "\($0.dto.title) was interrupted" } ?? "A session was interrupted"
    }

    /// "The tmux server stopped at 3:38 PM; 2 were working."
    func line(clock: (Date) -> String) -> String {
        let plural = incident.count > 1
        let why: String
        switch incident.cause {
        case "tmux_server": why = "The tmux server stopped"
        case "host_restart": why = "The host restarted"
        case "window": why = plural ? "Their windows were closed" : "Its window was closed"
        default: why = "It was cut off"
        }
        let working = incident.midTurn > 0 ? "; \(incident.midTurn) \(incident.midTurn == 1 ? "was" : "were") working" : ""
        return "\(why) at \(clock(Date(timeIntervalSince1970: incident.at)))\(working)."
    }

    /// What happens next: ah bringing them back, or yours to restore.
    var next: String {
        if incident.reviving == true { return "ah is bringing \(incident.count == 1 ? "it" : "them") back." }
        return "Restoring resumes each in its own conversation\(incident.midTurn > 0 ? ", and tells the ones that were working where they stopped" : "")."
    }

    /// Each one ah gave up on, and why.
    var failures: [(title: String, error: String)] {
        sessions.compactMap { row in row.dto.interrupted?.failed.map { (row.dto.title, $0.error) } }
    }
}

/// Sidebar and Inbox ordering (`apps/server/web/sessionOrder.ts`, `web/groupOrder.ts`).
enum SessionOrdering {
    /// Sparse key between two neighbors: midpoint, or ±100 at the ends.
    static func orderBetween(_ before: Double?, _ after: Double?) -> Double {
        switch (before, after) {
        case (nil, nil): return 100
        case (nil, let after?): return after - 100
        case (let before?, nil): return before + 100
        case (let before?, let after?): return after - before < 0.001 ? before + 0.5 : (before + after) / 2
        }
    }

    private static func created(_ row: SessionRow) -> Double {
        row.dto.createdAt > 0 ? row.dto.createdAt : .infinity
    }

    /// Inside one pin band: drag keys win; never-arranged rows slot in by opening time.
    private static func arrange(_ rows: [SessionRow]) -> [SessionRow] {
        let ordered = rows.filter { $0.dto.order != nil }.sorted {
            if $0.dto.order! != $1.dto.order! { return $0.dto.order! < $1.dto.order! }
            if created($0) != created($1) { return created($0) < created($1) }
            return $0.key < $1.key
        }
        let fresh = rows.filter { $0.dto.order == nil }.sorted {
            created($0) != created($1) ? created($0) < created($1) : $0.key < $1.key
        }
        var out = ordered
        for row in fresh {
            let at = created(row)
            let index = out.firstIndex { created($0) > at } ?? out.count
            out.insert(row, at: index)
        }
        return out
    }

    /// The time a non-manual order goes by, newest first: the latest message, or your latest.
    private static func time(_ row: SessionRow, _ order: DevicePreferences.SessionOrder) -> Double {
        order == .yours ? row.yourLatest : max(row.lastActive, row.dto.createdAt)
    }

    private static func byTime(_ rows: [SessionRow], _ order: DevicePreferences.SessionOrder) -> [SessionRow] {
        rows.sorted { time($0, order) != time($1, order) ? time($0, order) > time($1, order) : $0.key < $1.key }
    }

    /// Pins at the top of their block. The rest go by `order`: the latest message, your latest
    /// message, or as arranged (drag keys, never-arranged rows in opening order). Status alone
    /// never moves a row. Called without one, it's the arranged order, as before.
    static func sorted(_ rows: [SessionRow], order: DevicePreferences.SessionOrder = .manual) -> [SessionRow] {
        func band(_ rows: [SessionRow]) -> [SessionRow] { order == .manual ? arrange(rows) : byTime(rows, order) }
        return band(rows.filter { $0.dto.pinned }) + band(rows.filter { !$0.dto.pinned })
    }

    struct Section: Equatable, Sendable, Identifiable {
        let id: String
        let rows: [SessionRow]
    }

    /// Opening order, unless the user dragged the blocks (`applyGroupOrder`).
    static func applyGroupOrder(_ opening: [String], saved: [String]) -> [String] {
        guard !saved.isEmpty else { return opening }
        var rank: [String: Int] = [:]
        for (i, id) in saved.enumerated() where rank[id] == nil { rank[id] = i }
        let known = opening.filter { rank[$0] != nil }.sorted { rank[$0]! < rank[$1]! }
        return known + opening.filter { rank[$0] == nil }
    }

    /// Saved block order after a drag; closed blocks keep their place (`saveGroupMove`).
    static func saveGroupMove(visible: [String], saved: [String], from: String, to: String, after: Bool) -> [String] {
        guard from != to else { return saved }
        let current = applyGroupOrder(visible, saved: saved)
        guard current.contains(from), current.contains(to) else { return saved }
        var next = current.filter { $0 != from }
        var index = next.firstIndex(of: to)!
        if after { index += 1 }
        next.insert(from, at: index)
        guard !saved.isEmpty else { return next }
        let visibleSet = Set(next)
        var result = saved
        var slots = result.indices.filter { visibleSet.contains(result[$0]) }
        let known = Set(saved)
        for id in next where !known.contains(id) {
            result.append(id)
            slots.append(result.count - 1)
        }
        for (i, id) in next.enumerated() { result[slots[i]] = id }
        return result
    }

    /// One block per Space (`SessionRow.spaceName`: on a `spaces` 3 host the ones in none share a
    /// "Not in a Space" block), or per host when more than one machine is online.
    static func sections(_ rows: [SessionRow], multiHost: Bool, saved: [String] = [], within: DevicePreferences.SessionOrder = .manual) -> [Section] {
        var groups: [String: [SessionRow]] = [:]
        var blocks: [String] = []
        for row in rows {
            let id = multiHost ? row.host : (row.spaceName ?? (row.hostPlacesSpaces ? InboxProject.outsideTitle : row.dto.project))
            if groups[id] == nil { blocks.append(id) }
            groups[id, default: []].append(row)
        }
        func opened(_ id: String) -> Double { groups[id]!.map(created).min() ?? .infinity }
        let byOpening = blocks.sorted { opened($0) != opened($1) ? opened($0) < opened($1) : $0 < $1 }
        return applyGroupOrder(byOpening, saved: saved).map { Section(id: $0, rows: sorted(groups[$0]!, order: within)) }
    }

    /// The one block of the latest-active list: it has no header.
    static let recentSection = ""

    /// Latest first, as chats: pins on top, then by when each last had a message (opening time
    /// for one that hasn't), or by your latest message when `order` asks for it.
    static func byRecency(_ rows: [SessionRow], order: DevicePreferences.SessionOrder = .message) -> [SessionRow] {
        let by: DevicePreferences.SessionOrder = order == .yours ? .yours : .message
        return byTime(rows.filter { $0.dto.pinned }, by) + byTime(rows.filter { !$0.dto.pinned }, by)
    }

    /// The sidebar's blocks for `sort`: per project (or host), or one latest-active list.
    static func sections(_ rows: [SessionRow], multiHost: Bool, saved: [String] = [], sort: DevicePreferences.SessionSort, order: DevicePreferences.SessionOrder = .manual) -> [Section] {
        switch sort {
        case .project: return sections(rows, multiHost: multiHost, saved: saved, within: order)
        // One list has no blocks to arrange within: "as arranged" is the latest message there.
        case .recent: return rows.isEmpty ? [] : [Section(id: recentSection, rows: byRecency(rows, order: order))]
        }
    }

    /// Sessions in sidebar paint order, top to bottom (what Previous/Next session walks).
    static func sidebarOrder(_ rows: [SessionRow], multiHost: Bool, saved: [String] = [], order: DevicePreferences.SessionOrder = .manual) -> [SessionRow] {
        sections(rows, multiHost: multiHost, saved: saved, within: order).flatMap(\.rows)
    }

    /// Order keys to persist so `dragged` lands before/after `target` (`movedSessionOrders`).
    static func movedOrders(_ list: [SessionRow], dragged: String, target: String, after: Bool) -> [(key: String, order: Double)] {
        guard dragged != target, let moving = list.first(where: { $0.key == dragged }), list.contains(where: { $0.key == target }) else { return [] }
        let rest = list.filter { $0.key != dragged }
        var index = rest.firstIndex { $0.key == target }!
        if after { index += 1 }
        var placed = rest
        placed.insert(moving, at: index)
        if list.allSatisfy({ $0.dto.order != nil }) {
            let before = index > 0 ? rest[index - 1].dto.order : nil
            let next = index < rest.count ? rest[index].dto.order : nil
            let order = orderBetween(before, next)
            return order == moving.dto.order ? [] : [(dragged, order)]
        }
        return placed.enumerated().compactMap { i, row in
            let order = Double((i + 1) * 100)
            return row.dto.order == order ? nil : (row.key, order)
        }
    }
}

/// The Inbox's status sections (`apps/server/web/Inbox.tsx`): needs you (plus review alerts),
/// working, what finished or has something to say, then the quiet ones, by most recent activity;
/// pins on top of each.
struct InboxSections: Equatable, Sendable {
    let waiting: [SessionRow]
    /// A Chief's workers with no row of their own, by its key: listed under it, or with the quiet ones.
    let workers: [String: [SessionRow]]
    /// All of a Chief's live workers, by its key, wherever each is listed: what its line counts and opens to.
    let teams: [String: [SessionRow]]
    let running: [SessionRow]
    /// It can't go on, and not for want of an answer: its plan's limit, a message that wasn't sent,
    /// or messages waiting in a session at rest.
    let held: [SessionRow]
    /// Finished, and not seen since.
    let finished: [SessionRow]
    /// At rest, with nothing to say.
    let quiet: [SessionRow]
    var rest: [SessionRow] { held + finished + quiet }
    let reviews: [ReviewStateDTO.Alert]
    /// "1 of 2 hosts online." when some aren't: a phone has no sidebar to say it.
    private let hosts: String

    /// `among`: every session, when `rows` are only a Space's. A Chief's workers are its own in any.
    init(rows: [SessionRow], among all: [SessionRow]? = nil, reviews: [ReviewStateDTO.Alert], hostsOnline: Int, hostsTotal: Int, narrow: Bool) {
        // Pins on top of each section, as in every other list.
        func pinsFirst(_ rows: [SessionRow]) -> [SessionRow] { rows.filter(\.dto.pinned) + rows.filter { !$0.dto.pinned } }
        waiting = pinsFirst(rows.filter { $0.dto.status == .waiting })
        // Group only within the selected scope. Never bury a request, a queue or a limit.
        let chiefs = Dictionary(rows.filter { $0.dto.supervision?.role == .chief && $0.dto.status != .waiting }
            .map { ($0.host + "/" + $0.uid, $0) }, uniquingKeysWith: { first, _ in first })
        var folded: [String: [SessionRow]] = [:]
        let topLevel = rows.filter { row in
            guard row.dto.supervision?.role == .worker, let owner = row.dto.supervision?.managedBy,
                  let chief = chiefs[row.host + "/" + owner], !row.dto.pinned,
                  row.dto.queued == 0, row.dto.unsent == 0, row.word != .limited, row.word != .needsYou,
                  row.word != .working || chief.word == .working else { return true }
            folded[chief.key, default: []].append(row)
            return false
        }
        // Those at work first, in the list's own order (it doesn't move as they talk), then those with
        // news, then the ones at rest, the latest first. Who needs you is on top of the Inbox already.
        func byWhatTheyDo(_ team: [SessionRow]) -> [SessionRow] {
            let resting = team.filter { $0.word != .working }.sorted { $0.lastActive > $1.lastActive }
            return team.filter { $0.word == .working } + resting.filter { $0.word != .idle } + resting.filter { $0.word == .idle }
        }
        workers = folded.mapValues(byWhatTheyDo)
        teams = chiefs.values.reduce(into: [:]) { teams, chief in
            let team = SpacePortalLogic.workersOf(all ?? rows, chiefUid: chief.uid, host: chief.host)
            if !team.isEmpty { teams[chief.key] = byWhatTheyDo(team) }
        }
        func isHeld(_ row: SessionRow) -> Bool { row.word == .limited || row.dto.unsent > 0 || (row.dto.queued > 0 && row.dto.status != .busy) }
        held = pinsFirst(topLevel.filter { $0.dto.status != .waiting && isHeld($0) }.sorted { $0.lastActive > $1.lastActive })
        running = pinsFirst(topLevel.filter { $0.dto.status == .busy && !isHeld($0) })
        let still = topLevel.filter { $0.dto.status == .attention || $0.dto.status == .idle }.sorted { $0.lastActive > $1.lastActive }
            .filter { !isHeld($0) }
        finished = pinsFirst(still.filter { $0.word != .idle })
        quiet = pinsFirst(still.filter { $0.word == .idle })
        self.reviews = reviews
        hosts = narrow && hostsOnline < hostsTotal ? "\(hostsOnline) of \(hostsTotal) hosts online." : ""
    }

    /// The line by the Inbox's title. What needs you, works or finished is right under it, each
    /// under its own heading with its count, so this says only what those don't: that nothing
    /// needs you, and hosts that aren't there. `asked`: what else waits on you (a job's
    /// decision, sessions cut off together). `here`: narrowed to a Space, where that's all it can say.
    func summary(asked: Int, here: Bool = false) -> String {
        let quiet = waiting.isEmpty && reviews.isEmpty && asked == 0 && !(running.isEmpty && rest.isEmpty)
        return [hosts, quiet ? "Nothing needs you\(here ? " here" : "")." : ""].filter { !$0.isEmpty }.joined(separator: " ")
    }

    func visibleKeys(expanded: Set<String>, quiet showsQuiet: Bool = true) -> [String] {
        (held + running + finished + (showsQuiet ? quiet : [])).flatMap { row in
            [row.key] + (expanded.contains(row.key) ? workers[row.key]?.map(\.key) ?? [] : [])
        }
    }

    /// The sessions with a row of their own.
    var listed: Set<String> { Set((waiting + running + rest).map(\.key)) }

    /// The app icon's badge: sessions that need you.
    var badge: Int { waiting.count }

    /// Which session is in which section, in order: what a move between sections changes
    /// (the page animates it, rather than cutting).
    var order: [String] {
        waiting.map { "w \($0.key)" } + held.map { "h \($0.key)" } + running.map { "r \($0.key)" } + finished.map { "f \($0.key)" } + quiet.map { "i \($0.key)" }
            + teams.sorted { $0.key < $1.key }.flatMap { team in team.value.map { "t \($0.key)" } }
    }
}

extension SessionRow {
    /// Which request it waits on (the host's fingerprint of it, or its words from an older host);
    /// nil when it waits on none. The same request whose yes comes back, once all of it is in sight, is as new to a key as another.
    var asking: String? { dto.status == .waiting ? (dto.askId ?? dto.ask?.text ?? "waiting") + (dto.ask?.cut == true ? "\ncut" : "") : nil }

    /// What its card asks, answers and all: another one is another request to its door (`AnswerDoor`, `AskSight`).
    var asked: String {
        let ask = dto.ask
        var asked: [(question: String, options: [String])] = [(question: ask?.text ?? "", options: (ask?.options ?? []).map(\.label))]
        for question in ask?.questions ?? [] { asked.append((question: question.question, options: question.options.map(\.label))) }
        if let dialog = ask?.dialog { asked.append((question: dialog.question, options: dialog.options.map(\.label))) }
        return AskParts.form(asking, asked)
    }
}
