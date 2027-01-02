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
    /// The latest `yourLatest` this app has seen of it (`YourTimes`).
    var yoursSeen: Double = 0

    var id: String { key }
    /// The Space it's in, as lists group and label it (docs/spec/17-spaces.md): on a `spaces` 3
    /// host the host's `space` (nil: in none, never its project); on an older one its explicit
    /// `space`, else its project.
    var spaceName: String? {
        if let space = dto.space, !space.isEmpty { return space }
        return hostPlacesSpaces || dto.project.isEmpty ? nil : dto.project
    }
    /// The project to name beside its Space. Nil when the Space's name says it.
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
    /// When you last wrote to it, in epoch seconds (`web/sessionOrder.ts` `yoursAt`), or 0 where you never have:
    /// one an agent started, until you do. Never earlier than it was seen to be (`YourTimes`): an answer, a host
    /// that starts again or /clear hides what you wrote.
    var yourLatest: Double { max(yoursSaid, yoursSeen) }

    /// The host's own answer where it gives one, else the last message when it's yours. A terminal, and an older
    /// host's session, go by when they were opened: nothing tells whether you wrote there.
    fileprivate var yoursSaid: Double {
        if hostSendsUserAt, let at = dto.reply?.userAt, at > 0 { return at / 1000 }
        if let reply = dto.reply, reply.isYours, reply.at > 0 { return reply.at / 1000 }
        return dto.agent == nil || !hostSendsUserAt ? max(dto.createdAt, 0) : 0
    }
}

/// When you last wrote to each session, as far as this app has seen while it runs: it only goes up.
struct YourTimes: Equatable, Sendable {
    private var seen: [String: Double] = [:]
    private var started: [String: Double] = [:]

    /// You started it here: yours before you've written a word.
    mutating func start(_ key: String, at: Double) { started[key] = at }

    mutating func keep(_ rows: [SessionRow]) -> [SessionRow] {
        var now: [String: Double] = [:]
        let rows = rows.map { row in
            var row = row
            row.yoursSeen = max(seen[row.key] ?? 0, started[row.key] ?? 0, row.yoursSaid)
            now[row.key] = row.yoursSeen
            return row
        }
        seen = now
        return rows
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

    /// The latest first. By yours, those you never wrote to come after them, the first opened first: one an agent
    /// starts comes in at the end, not over what you see.
    private static func byTime(_ rows: [SessionRow], _ order: DevicePreferences.SessionOrder) -> [SessionRow] {
        rows.filter { time($0, order) > 0 }.sorted { time($0, order) != time($1, order) ? time($0, order) > time($1, order) : $0.key < $1.key }
            + byOpening(rows.filter { time($0, order) <= 0 })
    }

    /// Who stands where in every list (docs/spec/03-attention.md, "The list stands still"): the pinned ones,
    /// each Chief with its workers, the rest. Each session is in one of them, and none by how it stands: a
    /// state, an agent's message or a clock moves no row.
    struct Placed: Equatable, Sendable {
        /// As you arranged them; a pinned Chief brings its workers.
        var pinned: [SessionRow] = []
        /// With workers or without: else one would move as its first worker starts.
        var chiefs: [SessionRow] = []
        /// By their Chief's key, in the order they were opened: a new one comes last.
        var workers: [String: [SessionRow]] = [:]
        /// The one you wrote to last first, or as Settings asks.
        var rest: [SessionRow] = []

        /// Top to bottom, workers right under their Chief.
        var rows: [SessionRow] { (pinned + chiefs).flatMap { [$0] + (workers[$0.key] ?? []) } + rest }
    }

    /// Who stands under whom among these: whoever a Chief on the same host manages, whatever its role is called (a
    /// reviewer; one started in a Chief's Space says none). Not a pinned one, nor a Chief: each has a place of its own.
    /// The web's `inTeam`. Every list asks this, so none has a session twice.
    struct Leads {
        private let chiefs: [String: SessionRow]

        init(_ rows: [SessionRow]) {
            chiefs = Dictionary(rows.filter(\.isChief).map { ($0.host + "/" + $0.uid, $0) }, uniquingKeysWith: { first, _ in first })
        }

        func chief(over row: SessionRow) -> SessionRow? {
            guard !row.dto.pinned, !row.isChief, let owner = row.dto.supervision?.managedBy else { return nil }
            return chiefs[row.host + "/" + owner]
        }
    }

    /// Each Chief's own, by its key, in the order they were opened: a new one comes last.
    static func teams(_ rows: [SessionRow]) -> [String: [SessionRow]] {
        let leads = Leads(rows)
        return rows.reduce(into: [String: [SessionRow]]()) { teams, row in
            if let chief = leads.chief(over: row) { teams[chief.key, default: []].append(row) }
        }.mapValues(byOpening)
    }

    static func placed(_ rows: [SessionRow], order: DevicePreferences.SessionOrder = .yours) -> Placed {
        var placed = Placed()
        var pinned: [SessionRow] = [], chiefs: [SessionRow] = [], rest: [SessionRow] = []
        let leads = Leads(rows)
        for row in rows {
            if row.dto.pinned { pinned.append(row) }
            else if row.isChief { chiefs.append(row) }
            else if leads.chief(over: row) == nil { rest.append(row) }
        }
        placed.pinned = arrange(pinned)
        placed.chiefs = arrange(chiefs)
        placed.workers = teams(rows)
        placed.rest = order == .manual ? arrange(rest) : byTime(rest, order)
        return placed
    }

    static func byOpening(_ rows: [SessionRow]) -> [SessionRow] {
        rows.sorted { created($0) != created($1) ? created($0) < created($1) : $0.key < $1.key }
    }

    /// A block's rows, top to bottom (`Placed`). `order` rules the rest alone.
    static func sorted(_ rows: [SessionRow], order: DevicePreferences.SessionOrder = .manual) -> [SessionRow] { placed(rows, order: order).rows }

    /// The rows one can be dragged among: the pinned ones, the Chiefs, or the rest. None for a worker, whose place is its Chief's.
    static func arranged(with key: String, in rows: [SessionRow], order: DevicePreferences.SessionOrder) -> [SessionRow] {
        let placed = placed(rows, order: order)
        return [placed.pinned, placed.chiefs, order == .manual ? placed.rest : []].first { $0.contains { $0.key == key } } ?? []
    }

    /// Order keys to persist once the row at `from` is let go before the one at `to` (a list's own move), among
    /// the rows it can be dragged among. `ids`: the lines as drawn.
    static func dropped(_ ids: [String], from: Int, to: Int, in rows: [SessionRow], order: DevicePreferences.SessionOrder) -> [(key: String, order: Double)] {
        guard ids.indices.contains(from), (0...ids.count).contains(to) else { return [] }
        let own = arranged(with: ids[from], in: rows, order: order), keys = Set(own.map(\.key))
        var lines = ids
        let dragged = lines.remove(at: from)
        lines.insert(dragged, at: to > from ? to - 1 : to)
        let next = lines.filter(keys.contains)
        guard next.count > 1, let index = next.firstIndex(of: dragged) else { return [] }
        return index == 0 ? movedOrders(own, dragged: dragged, target: next[1], after: false) : movedOrders(own, dragged: dragged, target: next[index - 1], after: true)
    }

    struct Section: Equatable, Sendable, Identifiable {
        let id: String
        let rows: [SessionRow]

        /// Its rows as they stand, a Chief's workers here apart from the others.
        var families: (sessions: [SessionRow], workers: [String: [SessionRow]]) {
            let leads = Leads(rows)
            return (rows.filter { leads.chief(over: $0) == nil }, SessionOrdering.teams(rows))
        }

        /// `now` as `held` had it (`InboxSections.standing`).
        static func standing(_ now: [Section], as held: [Section]?, closed: Set<String> = []) -> [Section] {
            guard let held, held.map(\.id) != now.map(\.id) || held.map({ $0.rows.map(\.key) }) != now.map({ $0.rows.map(\.key) }) else { return now }
            let had = Set(held.map(\.id)), has = Set(now.map(\.id))
            guard held.map(\.id).filter(has.contains) == now.map(\.id).filter(had.contains),
                  !isRearranged(now.flatMap(\.rows), from: held.flatMap(\.rows)) else { return now }
            let rows = Dictionary(now.flatMap(\.rows).map { ($0.key, $0) }, uniquingKeysWith: { first, _ in first })
            return held.map { Section(id: $0.id, rows: $0.rows.filter { !closed.contains($0.key) }.map { rows[$0.key] ?? $0 }) }
        }
    }

    /// Whether you moved something yourself: a pin, a drag.
    static func isRearranged(_ now: [SessionRow], from held: [SessionRow]) -> Bool {
        let before = Dictionary(held.map { ($0.key, $0.dto) }, uniquingKeysWith: { first, _ in first })
        return now.contains { row in before[row.key].map { $0.pinned != row.dto.pinned || $0.order != row.dto.order } ?? false }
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

    /// The one block of the list of all: it has no header.
    static let recentSection = ""

    /// The sidebar's blocks for `sort`: per project (or host), or one list of all.
    static func sections(_ rows: [SessionRow], multiHost: Bool, saved: [String] = [], sort: DevicePreferences.SessionSort, order: DevicePreferences.SessionOrder = .manual) -> [Section] {
        switch sort {
        case .project: return sections(rows, multiHost: multiHost, saved: saved, within: order)
        // One list has no blocks to arrange within: "as arranged" is your latest message there.
        case .recent: return rows.isEmpty ? [] : [Section(id: recentSection, rows: sorted(rows, order: order == .manual ? .yours : order))]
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

/// How a session stands, as the Inbox's line of counts has it. Only ever said, never a place.
enum Standing: String, CaseIterable, Sendable {
    case working, finished
    /// It can't go on, and not for want of an answer: its plan's limit, a message that wasn't sent,
    /// or messages waiting in a session at rest.
    case held

    init?(_ row: SessionRow) {
        if row.dto.status == .waiting { return nil }
        if row.word == .limited || row.dto.unsent > 0 || (row.dto.queued > 0 && row.dto.status != .busy) { self = .held }
        else if row.dto.status == .busy { self = .working }
        else if row.dto.status == .attention { self = .finished }
        else { return nil }
        // Whether one whose machine can't be reached still works, nobody knows.
        if self == .working, row.unavailable { return nil }
    }

    /// Its name in the filter, and the heading over its sessions.
    var title: String { self == .held ? "Held up" : rawValue.capitalized }

    /// "3 working", "1 held up".
    func said(_ count: Int) -> String { "\(count) \(self == .held ? "held up" : rawValue)" }
}

/// The sessions behind one count, once it's tapped: one whose state changes stays, with its new mark, and one
/// that comes to it joins.
struct StandingPick: Equatable, Sendable {
    let standing: Standing
    private(set) var keys: Set<String> = []

    init(_ standing: Standing, among rows: [SessionRow]) {
        self.standing = standing
        join(rows)
    }

    mutating func join(_ rows: [SessionRow]) { keys.formUnion(rows.filter { Standing($0) == standing }.map(\.key)) }
}

/// The Inbox's lists (`apps/server/web/Inbox.tsx`): what needs you on top, then every session where it always
/// stands (`SessionOrdering.placed`), also one that has a card.
struct InboxSections: Equatable, Sendable {
    let waiting: [SessionRow]
    /// A Space's page: its Chiefs, each a card with its box and its workers over the lists, and so in none of them.
    private(set) var leads: [SessionRow]
    private(set) var pinned: [SessionRow]
    private(set) var chiefs: [SessionRow]
    /// The rows under each Chief, by its key (`SessionOrdering.Leads`), here or in another Space.
    private(set) var workers: [String: [SessionRow]]
    private(set) var rest: [SessionRow]
    /// Those of the rest you did nothing in for a day (`OlderFold`): one line.
    private(set) var older: [SessionRow]
    let reviews: [ReviewStateDTO.Alert]
    /// "1 of 2 hosts online." when some aren't: a phone has no sidebar to say it.
    private let hosts: String

    /// `among`: every session, when `rows` are only a Space's. A Chief's workers are its own in any. `leading`: on
    /// a Space's page, the Chiefs whose charge it is; one can be in another Space itself.
    init(rows: [SessionRow], among all: [SessionRow]? = nil, leading: [SessionRow]? = nil, order: DevicePreferences.SessionOrder = .yours, older fold: OlderFold = OlderFold(), reviews: [ReviewStateDTO.Alert], hostsOnline: Int, hostsTotal: Int, narrow: Bool) {
        waiting = rows.filter { $0.dto.status == .waiting && $0.dto.pinned } + rows.filter { $0.dto.status == .waiting && !$0.dto.pinned }
        let own = Set(rows.map(\.key))
        let placed = SessionOrdering.placed(rows + (leading ?? []).filter { !own.contains($0.key) }, order: order)
        // A Chief that's here but has another Space for its charge is a session like the others.
        let led = Set((leading ?? []).map(\.key))
        leads = (placed.pinned + placed.chiefs).filter { led.contains($0.key) }
        pinned = placed.pinned.filter { !led.contains($0.key) }
        chiefs = placed.chiefs.filter { !led.contains($0.key) }
        if let all {
            let here = Set((leads + pinned + chiefs).map(\.key))
            workers = SessionOrdering.teams(all).filter { here.contains($0.key) }
        } else {
            workers = placed.workers
        }
        rest = placed.rest.filter { !fold.holds($0) }
        older = placed.rest.filter(fold.holds)
        self.reviews = reviews
        hosts = narrow && hostsOnline < hostsTotal ? "\(hostsOnline) of \(hostsTotal) hosts online." : ""
    }

    /// The line by the Inbox's title. What needs you is right under it, and what works or finished on the
    /// line of counts, so this says only what those don't: that nothing needs you, and hosts that aren't
    /// there. `asked`: what else waits on you (a job's decision, sessions cut off together). `here`:
    /// narrowed to a Space, where that's all it can say.
    func summary(asked: Int, here: Bool = false) -> String {
        let quiet = waiting.isEmpty && reviews.isEmpty && asked == 0 && !everyone.isEmpty
        return [hosts, quiet ? "Nothing needs you\(here ? " here" : "")." : ""].filter { !$0.isEmpty }.joined(separator: " ")
    }

    /// Every session of the page once, top to bottom, folded or not.
    var everyone: [SessionRow] {
        var seen = Set<String>()
        return ((leads + pinned + chiefs).flatMap { [$0] + (workers[$0.key] ?? []) } + rest + older).filter { seen.insert($0.key).inserted }
    }

    /// Those the page's lists have: no card over them, nor a worker in one.
    var listed: [SessionRow] {
        let led = Set(leads.flatMap { [$0] + (workers[$0.key] ?? []) }.map(\.key))
        return led.isEmpty ? everyone : everyone.filter { !led.contains($0.key) }
    }

    /// "Working 3", "Finished 1", "Held up": what the filter's menu says, always all three.
    var counts: [StandingCount] { StandingCount.of(everyone) }

    /// "6 older · 1 working"; opened, their rows say the rest.
    static func older(_ rows: [SessionRow], open: Bool) -> String {
        let working = rows.count { Standing($0) == .working }
        return "\(rows.count) older" + (open || working == 0 ? "" : " · \(working) working")
    }

    /// The sessions the filter shows, in the page's order: a Chief's card stands over them whatever it does, its
    /// workers are among them. The menu's numbers have the Chief too (the web's are the same).
    func rows(of pick: StandingPick) -> [SessionRow] {
        let cards = Set(leads.map(\.key))
        return everyone.filter { pick.keys.contains($0.key) && !cards.contains($0.key) }
    }

    /// What the filter's heading counts: those, and the Chiefs on their cards that do it.
    func counted(of pick: StandingPick) -> [SessionRow] { everyone.filter { pick.keys.contains($0.key) } }

    /// The app icon's badge: sessions that need you.
    var badge: Int { waiting.count }

    /// Which session stands where: what a row that comes, goes or moves changes (the page animates it,
    /// rather than cutting).
    var order: [String] {
        (leads + pinned + chiefs).flatMap { row in ["\(row.dto.pinned ? "p" : "c") \(row.key)"] + (workers[row.key] ?? []).map { "t \($0.key)" } } + rest.map { "r \($0.key)" } + older.map { "o \($0.key)" }
    }

    /// The rows as `held` had them, each with what it says now: one that came since waits, and one that went
    /// stands as it was. What you did yourself isn't kept waiting: one you closed (`closed`) is gone, and
    /// after a pin or a drag nothing is held.
    func standing(as held: InboxSections?, closed: Set<String> = []) -> InboxSections {
        guard let held, held.order != order, !SessionOrdering.isRearranged(everyone, from: held.everyone) else { return self }
        let now = Dictionary(everyone.map { ($0.key, $0) }, uniquingKeysWith: { first, _ in first })
        func asNow(_ rows: [SessionRow]) -> [SessionRow] { rows.filter { !closed.contains($0.key) }.map { now[$0.key] ?? $0 } }
        var drawn = self
        drawn.leads = asNow(held.leads)
        drawn.pinned = asNow(held.pinned)
        drawn.chiefs = asNow(held.chiefs)
        drawn.workers = held.workers.mapValues(asNow).filter { !$0.value.isEmpty }
        drawn.rest = asNow(held.rest)
        drawn.older = asNow(held.older)
        return drawn
    }

    /// While you write to the Chief `key` in its card's box: nothing comes, goes or moves over that box since `held`,
    /// when you began. All under it is as it is now, but for this: each session stands once. One held over the box isn't
    /// under it too, and one that would have gone up there meanwhile keeps a place in the list; one that's new waits.
    func standing(writingTo key: String?, since held: InboxSections?, closed: Set<String> = []) -> InboxSections {
        guard let held, let key, !closed.contains(key), let place = held.leads.firstIndex(where: { $0.key == key }), !SessionOrdering.isRearranged(everyone, from: held.everyone) else { return self }
        let now = Dictionary(everyone.map { ($0.key, $0) }, uniquingKeysWith: { first, _ in first })
        func asNow(_ rows: some Sequence<SessionRow>) -> [SessionRow] { rows.filter { !closed.contains($0.key) }.map { now[$0.key] ?? $0 } }
        let stand = asNow(held.leads[...place]), over = Set(stand.dropLast().map(\.key))
        let teams = held.workers.filter { over.contains($0.key) }.mapValues { asNow($0) }
        let there = Set(stand.map(\.key) + teams.values.joined().map(\.key))
        func under(_ rows: [SessionRow]) -> [SessionRow] { rows.filter { !there.contains($0.key) } }
        var drawn = self
        drawn.leads = stand + under(leads)
        drawn.pinned = under(pinned)
        drawn.chiefs = under(chiefs)
        drawn.rest = under(rest)
        drawn.older = under(older)
        drawn.workers = workers.filter { !over.contains($0.key) }.mapValues(under).merging(teams) { $1 }.filter { !$0.value.isEmpty }
        let shown = Set(drawn.everyone.map(\.key))
        for row in held.everyone where !shown.contains(row.key) {
            guard let row = now[row.key] else { continue }
            drawn.rest.insert(row, at: min(held.rest.firstIndex { $0.key == row.key } ?? .max, drawn.rest.count))
        }
        return drawn
    }
}

struct StandingCount: Equatable, Sendable, Identifiable {
    let standing: Standing
    let count: Int
    var id: Standing { standing }
}

extension StandingCount {
    /// How many of `rows` do each.
    static func of(_ rows: [SessionRow]) -> [StandingCount] {
        let all = rows.compactMap(Standing.init)
        return Standing.allCases.map { standing in StandingCount(standing: standing, count: all.count { $0 == standing }) }
    }
}

/// What stands over a filtered list, true of the rows under it: "Working 1", "Working 1 · 2 changed" once two of them do
/// something else and stay, and "Nothing working" only where there's no row.
struct FilteredWords: Equatable, Sendable {
    let title: String
    /// How many of the shown do it now.
    let now: Int?
    let changed: String?

    init(_ standing: Standing, shown rows: [SessionRow]) {
        let still = rows.count { Standing($0) == standing }, others = rows.count - still
        title = rows.isEmpty ? "Nothing \(standing.title.lowercased())" : standing.title
        now = rows.isEmpty ? nil : still
        changed = others > 0 ? "\(others) changed" : nil
    }

    var spoken: String { [title, now.map(String.init), changed].compactMap { $0 }.joined(separator: ", ") }
}

/// Which of the rest are folded away as "6 older": nothing goes on there, and you did nothing in it for a day.
/// Settled when the page comes to be looked at, not while it is: one that starts to work stays where it is.
struct OlderFold: Equatable, Sendable {
    private var keys: Set<String> = []
    private var since: Double = 0
    static let first = 5

    init() {}

    init(_ rows: [SessionRow], now: Double) {
        since = now - 86_400
        // The first few stand there however long ago it was: a list that's all folded shows nothing.
        keys = Set(SessionOrdering.placed(rows).rest.dropFirst(Self.first).filter { row in
            // Nobody said when you last wrote there: then its last word counts, whoever's.
            let unsaid = !row.hostSendsUserAt || row.dto.reply?.userAt == nil
            // What was said in it isn't read yet: nobody knows.
            if row.dto.agent != nil, row.dto.reply == nil { return false }
            return row.dto.status == .idle && Standing(row) == nil && row.yourLatest < since && (!unsaid || row.lastActive < since)
        }.map(\.key))
    }

    /// Until you write there.
    func holds(_ row: SessionRow) -> Bool { keys.contains(row.key) && row.yourLatest < since }
}

extension SessionRow {
    var isChief: Bool { dto.supervision?.role == .chief }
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
