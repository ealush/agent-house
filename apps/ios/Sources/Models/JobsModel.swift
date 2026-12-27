import Foundation
import Observation

/// Scheduled and conditional agent work on the host (`apps/server/web/JobsView.tsx`, `server/jobs`):
/// the jobs and their runs, what they wait on, and the actions on them. The host's state
/// carries the summary (`state.jobs`); the list follows it.
@MainActor
@Observable
final class JobsModel {
    let api: APIClient
    /// What was answered last of each session: its questions to you count as its requests do.
    let yours: YourAnswers
    private(set) var jobs: [JobDTO] = []
    /// Runs of the jobs looked at, newest first, by job id.
    private(set) var runs: [String: [JobRunDTO]] = [:]
    private(set) var error: String?
    /// The host has listed them once: before that, "No Jobs" would be a guess.
    private(set) var loaded = false
    /// Jobs and runs with a request out: their buttons wait for it.
    private(set) var busy: Set<String> = []
    /// Your own words for a question, half-written, by its run: the same in the Inbox and in the conversation
    /// of the session that asks.
    var drafts: [String: String] = [:]
    /// Why the host didn't take an answer, by the question's run, until the next one.
    private(set) var refused: [String: String] = [:]
    /// Runs that are decided, as the host answered: over here at once, though its list may show them a moment more.
    private(set) var decided: [String: JobRunDTO] = [:]
    /// Of those, the ones whose answer was given here.
    private(set) var answeredHere: Set<String> = []

    /// A question that was over before your answer to it: it stays on its card, with what counted instead,
    /// until you put it away (`letGo`).
    struct Late: Equatable, Sendable {
        /// Your own words sent, an option pressed, or words begun and not sent.
        enum Kind: Sendable { case answer, option, begun }
        let run: JobRunDTO
        let words: String
        let kind: Kind
        /// They're in the session's box too; nil until that's known.
        var inBox: Bool?

        /// How it ended before yours came. Who did it isn't in the run.
        var first: String {
            switch run.outcome.decision {
            case "answered": "It was answered first:"
            case "approved": "It was told to go ahead first."
            case "declined": "It was dismissed first, without an answer."
            case "expired": "Its time ran out first, without an answer."
            default: run.state == "cancelled" ? "The question was taken back first." : "It was answered or closed first."
            }
        }
        /// The answer that counted.
        var counted: String? { run.outcome.decision == "answered" ? run.outcome.answer ?? run.outcome.choice : nil }

        /// What's over your words.
        var yours: String {
            if kind == .begun { return "You had begun:" }
            return inBox == true ? "Your answer didn’t count. It’s in this session’s message box, to send or delete:" : "Your answer didn’t count:"
        }
    }
    private(set) var late: [String: Late] = [:]
    /// What the host says of the questions that are over, by run: who answered, if it was you.
    private(set) var ends: [String: MessageFrom] = [:]

    /// Who was first, as far as the host says.
    func first(_ late: Late) -> String {
        guard late.run.outcome.decision == "answered", let end = ends[late.run.id] else { return late.first }
        return end.kind == "answer" ? "You answered it first, somewhere else:" : "It was answered first, not by you:"
    }
    /// Puts words in a session's box where nothing is there; says whether it did.
    @ObservationIgnored var putInBox: @MainActor (_ words: String, _ session: String) async -> Bool = { _, _ in false }

    /// Questions the host lists no more that have words of yours: their cards stay as they are until it says
    /// how they ended (one that has just started lists none), and then for as long as the words do.
    private(set) var kept: [JobsStateDTO.Waiting] = []
    @ObservationIgnored private var listed: [JobsStateDTO.Waiting] = []
    /// The cards' order as last shown, by run: one that's kept stays between its neighbours.
    @ObservationIgnored private var order: [String] = []

    init(api: APIClient, yours: YourAnswers = YourAnswers()) {
        self.api = api
        self.yours = yours
    }

    /// The host's list is this now.
    func follow(_ waiting: [JobsStateDTO.Waiting], over: [JobsStateDTO.Over] = []) {
        let told = Dictionary(over.map { ($0.runId, $0.from) }, uniquingKeysWith: { first, _ in first })
        if told != ends { ends = told }
        guard waiting != listed else { return }
        let now = Set(waiting.map(\.runId))
        if kept.contains(where: { now.contains($0.runId) }) { kept.removeAll { now.contains($0.runId) } }
        for question in listed where !now.contains(question.runId) {
            let run = question.runId, open = decided[run] == nil
            guard open ? !written(run).isEmpty : late[run] != nil else { continue }
            kept.append(question)
            if open { find(run) }
        }
        listed = waiting
        order = Self.placed(kept, in: waiting, as: order).map(\.runId)
    }

    /// The cards for what the host lists: without those that are over, but for the ones that hold words of yours.
    func cards(_ waiting: [JobsStateDTO.Waiting]) -> [JobsStateDTO.Waiting] {
        Self.placed(kept, in: waiting, as: order).filter { decided[$0.runId] == nil || late[$0.runId] != nil }
    }

    nonisolated static func placed(_ kept: [JobsStateDTO.Waiting], in waiting: [JobsStateDTO.Waiting], as order: [String]) -> [JobsStateDTO.Waiting] {
        guard !kept.isEmpty else { return waiting }
        var out = waiting
        let places = Dictionary(order.enumerated().map { ($0.element, $0.offset) }, uniquingKeysWith: { first, _ in first })
        for question in kept.sorted(by: { places[$0.runId] ?? .max < places[$1.runId] ?? .max }) where !out.contains(where: { $0.runId == question.runId }) {
            let over = order.prefix { $0 != question.runId }.reversed()
            let above = over.lazy.compactMap { run in out.firstIndex { $0.runId == run } }.first
            out.insert(question, at: above.map { $0 + 1 } ?? 0)
        }
        return out
    }

    /// Asks how a question that's off the list ended, until the host says.
    private func find(_ run: String) {
        Task { [weak self] in
            var wait = 1
            while await self?.found(run) == false {
                try? await Task.sleep(for: .seconds(wait))
                wait = min(wait * 3, 60)
            }
        }
    }

    private func found(_ run: String) async -> Bool {
        guard decided[run] == nil, kept.contains(where: { $0.runId == run }) else { return true }
        do {
            let now = try await api.jobRun(run)
            guard now.state != "waiting" else { return false }
            settle(now)
        } catch {
            // The host has let go of it.
            guard case .notFound = APIError.wrap(error) else { return false }
            settle(JobRunDTO(id: run, jobId: "", state: "gone"))
        }
        return true
    }

    /// You've read it: the card goes, and the words with it.
    func letGo(_ run: String) {
        late[run] = nil
        kept.removeAll { $0.runId == run }
    }

    private func written(_ run: String) -> String { (drafts[run] ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }

    func load() async {
        do {
            jobs = try await settled { [api] in try await api.jobs() }.jobs
            error = nil
            loaded = true
        } catch {
            if let shown = APIError.shown(error) { self.error = shown }
        }
    }

    func loadRuns(_ id: String) async {
        do {
            let detail = try await settled { [api] in try await api.job(id) }
            runs[id] = detail.runs
            if let i = jobs.firstIndex(where: { $0.id == id }) { jobs[i] = detail.job }
        } catch {
            if let shown = APIError.shown(error) { self.error = shown }
        }
    }

    func job(_ id: String) -> JobDTO? { jobs.first { $0.id == id } }

    /// Run Now, Pause, Resume, Cancel; then the list and that job's runs as the host has them.
    func act(_ id: String, _ verb: JobVerb) async -> Bool {
        await guarded(id) { [api] in try await api.jobVerb(id, verb) } then: { [self] in
            await load()
            if runs[id] != nil { await loadRuns(id) }
        }
    }

    /// Dismisses notices, on every device.
    func dismiss(notices ids: [String]) async -> Bool {
        await guarded(ids.first ?? "") { [api] in try await api.dismissNotices(ids) } then: {}
    }

    /// A decision's answer: going ahead runs its follow-up; an agent's question goes back to it.
    /// One that was over already (answered on another device, taken back) is over here too, and no failure.
    func decide(run: String, _ answer: DecisionAnswer) async -> Bool {
        guard !busy.contains(run), decided[run] == nil else { return false }
        busy.insert(run)
        defer { busy.remove(run) }
        refused[run] = nil
        if let ask = (kept + listed).first(where: { $0.runId == run })?.sessionAsk { yours.answered(ask) }
        do {
            settle(try await api.decideRun(run, answer), here: true)
            error = nil
            await load()
            return true
        } catch {
            let refusal = APIError.wrap(error)
            if case .notWaiting = refusal, let over = try? await api.jobRun(run), over.state != "waiting" {
                settle(over, against: answer)
            } else {
                // On its card: the Jobs page would say it a second time, whenever it's opened next.
                refused[run] = refusal.message
            }
            return false
        }
    }

    /// `here`: with the answer just given on this device. Otherwise what you wrote or pressed (`answer`: what
    /// was refused for it) stays on the card, unless it's word for word what counted.
    private func settle(_ run: JobRunDTO, here: Bool = false, against answer: DecisionAnswer? = nil) {
        guard decided[run.id] == nil else { return }
        let begun = written(run.id)
        let (words, kind): (String, Late.Kind) = switch answer {
        case .text(let text): (text, .answer)
        case .choice(let option) where begun.isEmpty: (option, .option)
        default: (begun, .begun)
        }
        let yours = here || (!words.isEmpty && (run.outcome.answer ?? run.outcome.choice) == words)
        if yours { answeredHere.insert(run.id) }
        if !yours, !words.isEmpty {
            // Only an answer you had sent goes on in the box.
            late[run.id] = Late(run: run, words: words, kind: kind, inBox: kind == .answer ? nil : false)
            let session = (kept + listed).first { $0.runId == run.id }?.from?.uid
            if kind == .answer {
                Task { [weak self] in
                    guard let self else { return }
                    let put = if let session { await putInBox(words, session) } else { false }
                    late[run.id]?.inBox = put
                }
            }
        } else {
            kept.removeAll { $0.runId == run.id }
        }
        decided[run.id] = run
        drafts[run.id] = nil
    }

    /// A run not sure to have arrived: send it again, or leave it.
    func resolve(run: String, resend: Bool) async -> Bool {
        await guarded(run) { [api] in _ = try await api.resolveRun(run, resend: resend) } then: { [self] in await load() }
    }

    /// Creates the job (and runs it once, for "Now"); nil when the host refused, with its reason in `error`.
    func create(_ draft: JobDraft) async -> JobDTO? {
        do {
            let job = try await api.createJob(draft.request())
            if draft.when == .now { try await api.jobVerb(job.id, .run) }
            error = nil
            await load()
            return job
        } catch {
            self.error = APIError.wrap(error).message
            return nil
        }
    }

    func update(_ id: String, _ draft: JobDraft) async -> JobDTO? {
        do {
            let job = try await api.updateJob(id, draft.request())
            error = nil
            await load()
            if runs[id] != nil { await loadRuns(id) }
            return job
        } catch {
            self.error = APIError.wrap(error).message
            return nil
        }
    }

    func clearError() { error = nil }

    private func guarded(_ key: String, _ request: @escaping @Sendable () async throws -> Void, then: () async -> Void) async -> Bool {
        guard !busy.contains(key) else { return false }
        busy.insert(key)
        defer { busy.remove(key) }
        do {
            try await request()
            error = nil
            await then()
            return true
        } catch {
            self.error = APIError.wrap(error).message
            return false
        }
    }

    // MARK: Words

    /// A job's state as the web says it.
    nonisolated static func stateWord(_ state: String) -> String {
        switch state {
        case "scheduled": return "Scheduled"
        case "waiting": return "Needs you"
        case "paused": return "Paused"
        case "done": return "Done"
        case "failed": return "Failed"
        case "cancelled": return "Cancelled"
        default: return state.capitalized
        }
    }

    nonisolated static func runWord(_ state: String) -> String {
        switch state {
        case "eligible": return "Waiting its turn"
        case "running": return "Running"
        case "succeeded": return "Done"
        case "failed": return "Failed"
        case "uncertain": return "Not sure it arrived"
        case "cancelled": return "Cancelled"
        case "skipped": return "Skipped"
        case "waiting": return "Needs you"
        default: return state.capitalized
        }
    }

    /// What can be done to a job in this state.
    nonisolated static func verbs(for state: String) -> [JobVerb] {
        var out: [JobVerb] = []
        if state != "cancelled" { out.append(.run) }
        if state == "paused" { out.append(.resume) } else if state == "scheduled" || state == "waiting" { out.append(.pause) }
        if state != "cancelled" && state != "done" { out.append(.cancel) }
        return out
    }

    /// A job that can still be changed (the host refuses an edit to a finished one).
    nonisolated static func editable(_ job: JobDTO) -> Bool {
        job.state != "done" && job.state != "cancelled" && JobDraft(job) != nil
    }

    /// A trigger as you'd say it: "Every day at 09:00", "After Nightly tests succeeds".
    nonisolated static func triggerWords(_ trigger: JobTriggerDTO, jobs: [JobDTO], timeZone: TimeZone = .current, locale: Locale = .current) -> String {
        switch trigger {
        case .at(let at): return "At \(when(at, timeZone: timeZone, locale: locale))"
        case .cron(let expr, let tz):
            let zone = TimeZone(identifier: tz) == timeZone || tz == timeZone.identifier ? "" : " (\(tz))"
            return "\(Cron.words(expr, locale: locale) ?? "On schedule \(expr)")\(zone)"
        case .after(let job, let on):
            let name = jobs.first { $0.id == job }?.name ?? job
            switch on {
            case "any": return "After \(name)"
            case "failure": return "After \(name) fails"
            default: return "After \(name) succeeds"
            }
        case .session(_, let on): return on == "ended" ? "When its session ends" : "When its session finishes a turn"
        case .manual: return "When you run it"
        case .unknown: return "On a trigger this app doesn't know"
        }
    }

    /// What a job does, in a few words: the agent's name by its preset.
    nonisolated static func actionWords(_ action: JobActionDTO, presets: [PresetDTO], machines: [ExecutionHostDTO] = []) -> String {
        func agent(_ launch: JobLaunchDTO) -> String {
            let name = presets.first { $0.id == launch.preset }?.name ?? launch.preset
            guard let machine = launch.hostId else { return name }
            return "\(name) on \(machines.first { $0.id == machine }?.name ?? "another machine")"
        }
        switch action {
        case .launch(let launch): return "Starts \(agent(launch))"
        case .send: return "Messages a session"
        case .decide(_, _, let then):
            switch then {
            case .launch(let launch): return "Asks you, then starts \(agent(launch))"
            case .send: return "Asks you, then messages a session"
            case nil: return "Asks you"
            }
        case .unknown: return "Does something this app doesn't know"
        }
    }

    /// A run's line: when, which try, and what came of it.
    nonisolated static func runDetail(_ run: JobRunDTO, now: Date = Date(), timeZone: TimeZone = .current, locale: Locale = .current) -> String {
        var parts: [String] = []
        if let started = run.startedAt { parts.append(ago(started, now: now, locale: locale)) } else if run.scheduledFor > 0 { parts.append("Due \(when(run.scheduledFor, timeZone: timeZone, locale: locale))") }
        if run.attempt > 1 { parts.append("try \(run.attempt)") }
        if let error = run.error, !error.isEmpty { parts.append(error) } else if let why = run.outcome.skippedBecause { parts.append(why) } else if let reply = run.outcome.reply {
            // Its first line as words: the agent's Markdown marks (**, `) left out.
            let line = String(reply.split(separator: "\n", omittingEmptySubsequences: true).first ?? "").replacingOccurrences(of: "**", with: "").replacingOccurrences(of: "`", with: "")
            parts.append(String(line.prefix(140)))
        }
        return parts.joined(separator: " · ")
    }

    nonisolated static func when(_ at: Double, timeZone: TimeZone = .current, locale: Locale = .current) -> String {
        let f = DateFormatter()
        f.locale = locale
        f.timeZone = timeZone
        // `j`: the hour as this device writes it, 12 or 24 (`HH` is 24 everywhere).
        f.setLocalizedDateFormatFromTemplate("EEE d MMM jmm")
        return f.string(from: Date(timeIntervalSince1970: at))
    }

    /// A time of day as this device writes it, the same way as `when`: "2:30 PM" or "14:30".
    nonisolated static func clock(hour: Int, minute: Int, locale: Locale = .current) -> String {
        let f = DateFormatter()
        f.locale = locale
        f.timeZone = TimeZone(secondsFromGMT: 0)
        f.setLocalizedDateFormatFromTemplate("jmm")
        return f.string(from: Date(timeIntervalSince1970: Double(hour * 3600 + minute * 60)))
    }

    nonisolated static func ago(_ at: Double, now: Date = Date(), locale: Locale = .current) -> String {
        #if canImport(Darwin)
        let f = RelativeDateTimeFormatter()
        f.locale = locale
        f.unitsStyle = .full
        return f.localizedString(for: Date(timeIntervalSince1970: at), relativeTo: now)
        #else
        let delta = at - now.timeIntervalSince1970
        let seconds = Int(abs(delta).rounded())
        let (n, unit): (Int, String) = switch seconds {
        case ..<60: (seconds, "second")
        case ..<3600: (seconds / 60, "minute")
        case ..<86_400: (seconds / 3600, "hour")
        case ..<604_800: (seconds / 86_400, "day")
        case ..<2_592_000: (seconds / 604_800, "week")
        case ..<31_536_000: (seconds / 2_592_000, "month")
        default: (seconds / 31_536_000, "year")
        }
        let label = "\(n) \(unit)\(n == 1 ? "" : "s")"
        return delta < 0 ? "\(label) ago" : "in \(label)"
        #endif
    }
}

/// The five-field cron shapes the form writes (daily and weekdays at a time), read back.
enum Cron {
    static func daily(_ expr: String) -> (hour: Int, minute: Int, weekdays: Bool)? {
        let f = expr.split(separator: " ").map(String.init)
        guard f.count == 5, let minute = Int(f[0]), let hour = Int(f[1]), (0..<60).contains(minute), (0..<24).contains(hour), f[2] == "*", f[3] == "*", f[4] == "*" || f[4] == "1-5" else { return nil }
        return (hour, minute, f[4] == "1-5")
    }

    /// The schedules people write most, as you'd say them: "Mondays at 10:00", "Every 15 minutes".
    /// Nil: one with no short sentence, which shows as it was written.
    static func words(_ expr: String, locale: Locale = .current) -> String? {
        let f = expr.split(separator: " ").map(String.init)
        guard f.count == 5, f[2] == "*", f[3] == "*" else { return nil }
        if f[1] == "*", f[4] == "*" {
            if f[0] == "*" || f[0] == "*/1" { return "Every minute" }
            if f[0] == "0" { return "Every hour" }
            // Only a step the hour divides by comes round evenly.
            guard f[0].hasPrefix("*/"), let step = Int(f[0].dropFirst(2)), (2..<60).contains(step), 60 % step == 0 else { return nil }
            return "Every \(step) minutes"
        }
        guard let minute = Int(f[0]), let hour = Int(f[1]), (0..<60).contains(minute), (0..<24).contains(hour), let days = days(f[4]) else { return nil }
        let names = ["Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays", "Sundays"]
        let said: String
        switch days {
        case Array(1...7): said = "Every day"
        case Array(1...5): said = "Weekdays"
        default:
            let chosen = days.map { names[$0 - 1] }
            said = chosen.count == 1 ? chosen[0] : "\(chosen.dropLast().joined(separator: ", ")) and \(chosen[chosen.count - 1])"
        }
        return "\(said) at \(JobsModel.clock(hour: hour, minute: minute, locale: locale))"
    }

    /// A day-of-week field's days, Monday 1 to Sunday 7 (cron's Sunday is 0 or 7).
    private static func days(_ field: String) -> [Int]? {
        if field == "*" { return Array(1...7) }
        var days = Set<Int>()
        for part in field.split(separator: ",", omittingEmptySubsequences: false) {
            let ends = part.split(separator: "-", omittingEmptySubsequences: false).map { Int($0) }
            guard (1...2).contains(ends.count), let first = ends[0], let last = ends[ends.count - 1], first <= last, first >= 0, last <= 7 else { return nil }
            for day in first...last { days.insert(day == 0 ? 7 : day) }
        }
        return days.sorted()
    }

    static func expr(hour: Int, minute: Int, weekdays: Bool) -> String { "\(minute) \(hour) * * \(weekdays ? "1-5" : "*")" }
}

/// A job as the New and Edit Job form holds it: every choice the host takes, in the form's
/// words, and the body it sends.
struct JobDraft: Equatable, Sendable {
    enum Kind: String, CaseIterable, Sendable { case launch, send, decide }
    enum When: String, CaseIterable, Sendable { case now, at, daily, weekdays, cron, after, session, manual }
    enum FollowUp: String, CaseIterable, Sendable { case none, launch, send }

    var name = ""
    var kind = Kind.launch
    // Start an agent (also a decision's follow-up)
    var preset = ""
    /// The joined machine it starts on; nil: the host itself.
    var machine: String?
    var cwd = ""
    var prompt = ""
    var model: String?
    var effort: String?
    var mode: String?
    var worktree = false
    // Message a session (also a decision's follow-up)
    var target = ""
    var text = ""
    // Ask me
    var title = ""
    var body = ""
    var followUp = FollowUp.launch
    // When
    var when = When.now
    var at = Date().addingTimeInterval(3600)
    var hour = 9
    var minute = 0
    var cronExpr = "0 9 * * *"
    var timeZone = TimeZone.current.identifier
    var afterJob = ""
    var afterOn = "success"
    var sessionUid = ""
    var sessionOn = "idle"
    // Policy
    var retries = 0
    var timeoutMinutes = 0
    var maxRuns = 0
    var notify = false
    var autoRecover = false
    var allowDangerous = false
    var untilDelivered = false
    /// What the job had that the form doesn't change (kept as it was).
    var keptPolicy = JobPolicyDTO()

    init(preset: String = "", cwd: String = "") {
        self.preset = preset
        self.cwd = cwd
    }

    /// A job as the form shows it; nil for an action or trigger this build can't edit.
    init?(_ job: JobDTO) {
        name = job.name
        switch job.action {
        case .launch(let l):
            kind = .launch
            fill(l)
        case .send(let target, let text):
            kind = .send
            self.target = target
            self.text = text
        case .decide(let title, let body, let then):
            kind = .decide
            self.title = title
            self.body = body ?? ""
            switch then {
            case .launch(let l): followUp = .launch; fill(l)
            case .send(let target, let text): followUp = .send; self.target = target; self.text = text
            case nil: followUp = .none
            }
        case .unknown: return nil
        }
        switch job.trigger {
        case .at(let at): when = .at; self.at = Date(timeIntervalSince1970: at)
        case .cron(let expr, let tz):
            timeZone = tz
            cronExpr = expr
            if let d = Cron.daily(expr) { when = d.weekdays ? .weekdays : .daily; hour = d.hour; minute = d.minute } else { when = .cron }
        case .after(let job, let on): when = .after; afterJob = job; afterOn = on
        case .session(let uid, let on): when = .session; sessionUid = uid; sessionOn = on
        case .manual: when = .manual
        case .unknown: return nil
        }
        let p = job.policy
        retries = p.retries ?? 0
        timeoutMinutes = (p.timeoutSeconds ?? 0) / 60
        maxRuns = p.maxRuns ?? 0
        notify = p.notify ?? false
        autoRecover = p.autoRecover ?? false
        allowDangerous = p.allowDangerous ?? false
        untilDelivered = p.until == "delivered"
        keptPolicy = p
    }

    private mutating func fill(_ l: JobLaunchDTO) {
        preset = l.preset
        machine = l.hostId
        cwd = l.cwd
        prompt = l.prompt
        model = l.model
        effort = l.effort
        mode = l.mode
        worktree = l.worktree ?? false
    }

    /// `ah job … --on` can name the host itself, which is none here.
    mutating func settle(hub: String?) { if machine != nil, machine == hub { machine = nil } }

    /// What isn't as a new job has it, in the options' order.
    func changedOptions(_ preset: PresetDTO?) -> [String] {
        var words: [String] = []
        if !name.trimmingCharacters(in: .whitespaces).isEmpty { words.append(name) }
        if needsLaunch {
            if let model { words.append(preset?.models?.first { $0.id == model }?.name ?? model) }
            if let effort { words.append("\(effort.capitalized) effort") }
            if let mode { words.append(preset?.modes?.first { $0.id == mode }?.name ?? mode) }
            if worktree { words.append("Its own worktree") }
        }
        if retries > 0 { words.append(retries == 1 ? "1 retry" : "\(retries) retries") }
        if timeoutMinutes > 0 { words.append("\(timeoutMinutes) min at most") }
        if maxRuns > 0 { words.append(maxRuns == 1 ? "1 run" : "\(maxRuns) runs") }
        if untilDelivered { words.append("Done once delivered") }
        if notify { words.append("Tells your devices") }
        if autoRecover { words.append("Goes on through limits") }
        return words
    }

    private var launch: JobLaunchDTO {
        JobLaunchDTO(preset: preset, cwd: cwd.trimmingCharacters(in: .whitespaces), prompt: prompt, model: model, effort: effort, mode: mode, worktree: worktree ? true : nil, hostId: machine)
    }

    var action: JobActionDTO {
        switch kind {
        case .launch: return .launch(launch)
        case .send: return .send(target: target, text: text)
        case .decide:
            let then: JobFollowUpDTO? = switch followUp {
            case .none: nil
            case .launch: .launch(launch)
            case .send: .send(target: target, text: text)
            }
            return .decide(title: title.trimmingCharacters(in: .whitespacesAndNewlines), body: body.isEmpty ? nil : body, then: then)
        }
    }

    var trigger: JobTriggerDTO {
        switch when {
        case .now, .manual: return .manual
        case .at: return .at(at.timeIntervalSince1970.rounded(.down))
        case .daily: return .cron(expr: Cron.expr(hour: hour, minute: minute, weekdays: false), tz: timeZone)
        case .weekdays: return .cron(expr: Cron.expr(hour: hour, minute: minute, weekdays: true), tz: timeZone)
        case .cron: return .cron(expr: cronExpr.trimmingCharacters(in: .whitespaces), tz: timeZone)
        case .after: return .after(job: afterJob, on: afterOn)
        case .session: return .session(uid: sessionUid, on: sessionOn)
        }
    }

    var policy: JobPolicyDTO {
        var p = keptPolicy
        p.retries = retries > 0 ? retries : nil
        p.timeoutSeconds = timeoutMinutes > 0 ? timeoutMinutes * 60 : nil
        p.maxRuns = maxRuns > 0 ? maxRuns : nil
        p.notify = notify ? true : nil
        p.autoRecover = autoRecover ? true : nil
        p.allowDangerous = allowDangerous ? true : nil
        p.until = untilDelivered ? "delivered" : (keptPolicy.until == "delivered" ? nil : keptPolicy.until)
        return p
    }

    /// The name it's given: what was typed, else the first line of what it says or asks.
    var shownName: String {
        let typed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if !typed.isEmpty { return typed }
        let words = kind == .decide ? title : kind == .send ? text : prompt
        let first = words.split(separator: "\n", omittingEmptySubsequences: true).first.map(String.init)?.trimmingCharacters(in: .whitespaces) ?? ""
        return first.isEmpty ? "Job" : String(first.prefix(60))
    }

    func request() -> JobDraftBody { JobDraftBody(name: shownName, action: action, trigger: trigger, policy: policy) }

    /// It starts an agent, now or once you say so.
    var needsLaunch: Bool { kind == .launch || (kind == .decide && followUp == .launch) }

    /// What's missing, its machine too: the one it starts on can leave the House.
    func missing(on machines: Machines?) -> String? {
        if needsLaunch, let machine, let machines, machines.joinedMachine(machine) == nil {
            return "Choose a machine: the one this starts on isn’t in this House any more."
        }
        return missing
    }

    /// What's missing before the host would take it, in the form's words; nil when it's complete.
    var missing: String? {
        let needsSend = kind == .send || (kind == .decide && followUp == .send)
        if kind == .decide && title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return "Say what to ask you." }
        if needsLaunch {
            if preset.isEmpty { return "Choose an agent." }
            let folder = cwd.trimmingCharacters(in: .whitespaces)
            if !(folder.hasPrefix("/") || folder.hasPrefix("~")) { return "Choose a folder (a full path)." }
            if prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return "Say what to ask the agent." }
        }
        if needsSend {
            if target.isEmpty { return "Choose a session to message." }
            if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return "Say what to send." }
        }
        switch when {
        case .after where afterJob.isEmpty: return "Choose the job it follows."
        case .session where sessionUid.isEmpty: return "Choose the session it waits on."
        case .cron where cronExpr.split(separator: " ").count != 5: return "A schedule has five fields: minute, hour, day, month, weekday."
        default: return nil
        }
    }
}
