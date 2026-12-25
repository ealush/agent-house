import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// Jobs (`apps/server/server/jobs`, feature `jobs` 1): the shapes the host sends (`JobView`, `RunView`,
// `JobsState`), the state stream's `jobs`, and the New/Edit Job form's round trip. Synthetic.

private let nightlyJSON = #"""
{"id":"jb-0a1b2c3d","name":"Nightly tests","state":"scheduled",
 "action":{"kind":"launch","preset":"claude","cwd":"/home/dev/orbit-api","prompt":"Run the tests and fix what fails.","model":"opus","effort":"high","worktree":true},
 "trigger":{"kind":"cron","expr":"30 2 * * *","tz":"Europe/London"},
 "policy":{"retries":2,"timeoutSeconds":3600,"notify":true,"concurrencyKey":"orbit"},
 "nextRunAt":1795000000,"runCount":4,"createdAt":1794000000,"updatedAt":1794500000,
 "lastRun":{"id":"jr-11112222","jobId":"jb-0a1b2c3d","seq":4,"state":"succeeded","triggeredBy":"schedule","scheduledFor":1794900000,"attempt":1,"sessionUid":"u-1","delivery":{"mark":10},"outcome":{"reply":"All 212 tests pass.\nNothing to fix."},"error":null,"startedAt":1794900001,"endedAt":1794900300,"createdAt":1794900000}}
"""#

private let deployJSON = #"""
{"id":"jb-99990000","name":"Deploy staging","state":"waiting",
 "action":{"kind":"decide","title":"Deploy orbit-web to staging?","body":"The nightly run passed.","then":{"kind":"send","target":"u-2","text":"Deploy to staging."}},
 "trigger":{"kind":"after","job":"jb-0a1b2c3d","on":"success"},
 "policy":{},"nextRunAt":null,"runCount":1,"createdAt":1794000000,"updatedAt":1794000000,"lastRun":null}
"""#

private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try JSONDecoder().decode(type, from: Data(json.utf8))
}

@Test func jobsDecodeAsTheHostSendsThem() throws {
    let nightly = try decode(JobDTO.self, nightlyJSON)
    #expect(nightly.name == "Nightly tests")
    guard case .launch(let launch) = nightly.action else { Issue.record("not a launch"); return }
    #expect(launch.preset == "claude" && launch.model == "opus" && launch.worktree == true)
    #expect(nightly.trigger == .cron(expr: "30 2 * * *", tz: "Europe/London"))
    #expect(nightly.policy.retries == 2 && nightly.policy.timeoutSeconds == 3600 && nightly.policy.concurrencyKey == "orbit")
    #expect(nightly.lastRun?.outcome.reply?.hasPrefix("All 212") == true)
    #expect(nightly.nextRunAt == 1795000000)

    let deploy = try decode(JobDTO.self, deployJSON)
    #expect(deploy.action == .decide(title: "Deploy orbit-web to staging?", body: "The nightly run passed.", then: .send(target: "u-2", text: "Deploy to staging.")))
    #expect(deploy.trigger == .after(job: "jb-0a1b2c3d", on: "success"))
    #expect(deploy.nextRunAt == nil && deploy.lastRun == nil)
}

@Test func aNewerHostsKindsDecodeAsUnknownNotAFailure() throws {
    let job = try decode(JobDTO.self, #"{"id":"jb-1","name":"x","state":"scheduled","action":{"kind":"webhook","url":"x"},"trigger":{"kind":"file","path":"/x"},"policy":{"retries":"many"},"nextRunAt":null,"runCount":0,"createdAt":0,"updatedAt":0,"lastRun":null}"#)
    #expect(job.action == .unknown("webhook"))
    #expect(job.trigger == .unknown("file"))
    #expect(job.policy.retries == nil, "a value of a shape it doesn't expect is left out")
    #expect(JobDraft(job) == nil, "nothing this build can't say is offered to edit")
    #expect(!JobsModel.editable(job))
}

@Test func aJobsDetailCarriesItsRuns() throws {
    let detail = try decode(JobDetailDTO.self, String(nightlyJSON.dropLast()) + #","runs":[{"id":"jr-a","jobId":"jb-0a1b2c3d","seq":2,"state":"uncertain","triggeredBy":"manual","scheduledFor":5,"attempt":2,"sessionUid":null,"delivery":{},"outcome":{},"error":null,"startedAt":6,"endedAt":null,"createdAt":5}]}"#)
    #expect(detail.job.id == "jb-0a1b2c3d")
    #expect(detail.runs.map(\.state) == ["uncertain"])
    #expect(detail.runs.first?.attempt == 2)
}

@Test func theStateStreamCarriesJobsAndPatchesThem() throws {
    var reducer = HubStateReducer()
    try reducer.apply(ServerSentEvent(name: "state", data: #"""
    {"api":28,"hostname":"hub","hosts":[{"name":"hub","self":true,"online":true}],"windows":[],"features":{"jobs":1},
     "jobs":{"next":[{"id":"jb-1","name":"Nightly","at":10}],"running":[],"waiting":[{"id":"jb-2","name":"Deploy","runId":"jr-2","title":"Deploy?","body":""}],"uncertain":[]}}
    """#))
    #expect(reducer.state?.jobs?.waiting.first?.runId == "jr-2")
    #expect(reducer.state?.jobs?.next.first?.at == 10)
    try reducer.apply(ServerSentEvent(name: "patch", data: #"{"windows":[]}"#))
    #expect(reducer.state?.jobs?.waiting.count == 1, "a patch that leaves jobs out keeps them")
    try reducer.apply(ServerSentEvent(name: "patch", data: #"{"jobs":{"next":[],"running":[{"id":"jb-2","name":"Deploy","runId":"jr-3","sessionUid":null}],"waiting":[],"uncertain":[{"id":"jb-1","name":"Nightly","runId":"jr-9"}]}}"#))
    #expect(reducer.state?.jobs?.waiting.isEmpty == true)
    #expect(reducer.state?.jobs?.uncertain.first?.runId == "jr-9")
    // A list this build can't read is no change to the others, and never a broken stream.
    try reducer.apply(ServerSentEvent(name: "patch", data: #"{"jobs":{"next":"soon","uncertain":[{"id":"jb-1","name":"Nightly","runId":"jr-9"}]}}"#))
    #expect(reducer.state?.jobs?.uncertain.count == 1)
    #expect(reducer.state?.jobs?.next.isEmpty == true)
    try reducer.apply(ServerSentEvent(name: "patch", data: #"{"jobs":null}"#))
    #expect(reducer.state?.jobs == nil)
}

@Test func anOlderHostHasNoJobs() throws {
    var reducer = HubStateReducer()
    try reducer.apply(ServerSentEvent(name: "state", data: #"{"api":28,"hostname":"hub","hosts":[{"name":"hub","self":true,"online":true}],"windows":[]}"#))
    let state = try #require(reducer.state)
    #expect(state.jobs == nil)
    #expect(!state.supports("jobs"))
}

@Test func actionsAndTriggersEncodeAsTheHostReadsThem() throws {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    func json(_ value: some Encodable) throws -> String { String(decoding: try encoder.encode(value), as: UTF8.self) }
    #expect(try json(JobActionDTO.launch(JobLaunchDTO(preset: "codex", cwd: "~/x", prompt: "Go"))) == #"{"cwd":"~\/x","kind":"launch","preset":"codex","prompt":"Go"}"#)
    #expect(try json(JobActionDTO.decide(title: "Ship?", body: nil, then: .launch(JobLaunchDTO(preset: "claude", cwd: "/a", prompt: "Ship it")))) == #"{"kind":"decide","then":{"cwd":"\/a","kind":"launch","preset":"claude","prompt":"Ship it"},"title":"Ship?"}"#)
    #expect(try json(JobTriggerDTO.at(1795000000.7)) == #"{"at":1795000000,"kind":"at"}"#)
    #expect(try json(JobTriggerDTO.session(uid: "u-1", on: "ended")) == #"{"kind":"session","on":"ended","uid":"u-1"}"#)
    #expect(try json(JobTriggerDTO.manual) == #"{"kind":"manual"}"#)
    #expect(try json(JobPolicyDTO(retries: 3)) == #"{"retries":3}"#, "what isn't set is left to the host")
}

@Test func aJobComesBackFromTheFormAsItWent() throws {
    for text in [nightlyJSON, deployJSON] {
        let job = try decode(JobDTO.self, text)
        let draft = try #require(JobDraft(job))
        let body = draft.request()
        #expect(body.name == job.name)
        #expect(body.action == job.action)
        #expect(body.trigger == job.trigger)
        #expect(body.policy == job.policy, "what the form doesn't show (a concurrency key) is kept")
    }
    let nightly = try #require(JobDraft(try decode(JobDTO.self, nightlyJSON)))
    #expect(nightly.when == .daily && nightly.hour == 2 && nightly.minute == 30 && nightly.timeZone == "Europe/London")
    #expect(nightly.timeoutMinutes == 60 && nightly.notify)
}

@Test func aJobOnAnotherMachineStaysThereWhenEdited() throws {
    let job = JobDTO(id: "jb-9", name: "Nightly", action: .launch(JobLaunchDTO(preset: "claude", cwd: "~/tides", prompt: "Run the tests", hostId: "h-mac")), trigger: .manual)
    var draft = try #require(JobDraft(job))
    draft.prompt = "Run the slow tests"
    let sent = String(decoding: try JSONEncoder().encode(draft.request()), as: UTF8.self)
    #expect(sent.contains(#""hostId":"h-mac""#), "saved without its machine, it would start on the host")
    draft.machine = nil
    #expect(!String(decoding: try JSONEncoder().encode(draft.request()), as: UTF8.self).contains("hostId"), "an older host is never asked for one")
    #expect(JobsModel.actionWords(job.action, presets: []) == "Starts claude on another machine")
}

@Test func aJobWhoseMachineLeftAsksForAnother() throws {
    func state(_ machines: String) throws -> HubStateDTO {
        try decode(HubStateDTO.self, #"{"api":28,"hostname":"box","windows":[],"history":[],"features":{"multiHostExecution":8},"executionHosts":\#(machines)}"#)
    }
    let box = #"{"id":"h-box","name":"box","kind":"local","online":true}"#, nas = #"{"id":"h-nas","name":"nas","kind":"runner","online":true}"#
    let job = JobDTO(id: "jb-9", name: "Nightly", action: .launch(JobLaunchDTO(preset: "claude", cwd: "~/tides", prompt: "Run the tests", hostId: "h-mac")), trigger: .manual)
    let gone = "Choose a machine: the one this starts on isn’t in this House any more."
    // It left, others are still there; and it was the last one, when the host lists nobody.
    for listed in ["[\(box),\(nas)]", "null"] {
        var draft = try #require(JobDraft(job))
        let machines = try #require(Machines.jobs(state(listed), chosen: draft.machine), "there's one to choose: \(listed)")
        draft.settle(hub: machines.hub.id)
        #expect(draft.missing(on: machines) == gone, "not saved for a machine that's gone")
        draft.kind = .decide
        draft.title = "Run them?"
        #expect(draft.missing(on: machines) == gone)
        draft.followUp = .none
        #expect(draft.missing(on: machines) == nil, "nothing starts anywhere")
        draft.followUp = .launch
        draft.machine = nil
        #expect(draft.missing(on: machines) == nil)
    }
    // The host's own id (`ah job … --on box`) is no machine that left.
    var draft = try #require(JobDraft(job))
    draft.machine = "h-box"
    let machines = try #require(Machines.jobs(state("[\(box),\(nas)]"), chosen: draft.machine))
    draft.settle(hub: machines.hub.id)
    #expect(draft.machine == nil && draft.missing(on: machines) == nil)
    #expect(Machines.jobs(try state("null")) == nil, "with only the host there's still nothing to choose")
}

@Test func theFormSaysWhatsMissing() {
    var draft = JobDraft(preset: "claude", cwd: "~/code/orbit")
    #expect(draft.missing == "Say what to ask the agent.")
    draft.prompt = "Run the tests."
    #expect(draft.missing == nil)
    #expect(draft.shownName == "Run the tests.", "an unnamed job takes its first line")
    draft.cwd = "orbit"
    #expect(draft.missing == "Choose a folder (a full path).")
    draft.cwd = "/srv/orbit"
    draft.when = .after
    #expect(draft.missing == "Choose the job it follows.")
    draft.afterJob = "jb-1"
    #expect(draft.missing == nil)
    draft.kind = .decide
    #expect(draft.missing == "Say what to ask you.")
    draft.title = "Deploy?"
    draft.followUp = .send
    #expect(draft.missing == "Choose a session to message.")
    draft.followUp = .none
    #expect(draft.missing == nil)
    #expect(draft.action == .decide(title: "Deploy?", body: nil, then: nil))
    draft.when = .cron
    draft.cronExpr = "every morning"
    #expect(draft.missing?.hasPrefix("A schedule has five fields") == true)
}

@Test func theFormsWhenBecomesTheHostsTrigger() {
    var draft = JobDraft(preset: "claude", cwd: "/a")
    draft.timeZone = "UTC"
    draft.hour = 7
    draft.minute = 5
    draft.when = .weekdays
    #expect(draft.trigger == .cron(expr: "5 7 * * 1-5", tz: "UTC"))
    draft.when = .daily
    #expect(draft.trigger == .cron(expr: "5 7 * * *", tz: "UTC"))
    draft.when = .now
    #expect(draft.trigger == .manual, "now is a manual job run once on creation")
    draft.when = .session
    draft.sessionUid = "u-7"
    #expect(draft.trigger == .session(uid: "u-7", on: "idle"))
}

@Test func jobsReadAsTheWebSaysThem() throws {
    let utc = TimeZone(identifier: "UTC")!
    let british = Locale(identifier: "en_GB")
    let jobs = [try decode(JobDTO.self, nightlyJSON)]
    #expect(JobsModel.triggerWords(.cron(expr: "0 9 * * 1-5", tz: "UTC"), jobs: jobs, timeZone: utc, locale: british) == "Weekdays at 09:00")
    #expect(JobsModel.triggerWords(.cron(expr: "30 2 * * *", tz: "Europe/London"), jobs: jobs, timeZone: utc, locale: british) == "Every day at 02:30 (Europe/London)")
    #expect(JobsModel.triggerWords(.cron(expr: "*/15 * * * *", tz: "UTC"), jobs: jobs, timeZone: utc, locale: british) == "Every 15 minutes")
    #expect(JobsModel.triggerWords(.cron(expr: "0 10 * * 1", tz: "Europe/London"), jobs: jobs, timeZone: utc, locale: british) == "Mondays at 10:00 (Europe/London)")
    #expect(JobsModel.triggerWords(.cron(expr: "0 9 1 * *", tz: "UTC"), jobs: jobs, timeZone: utc, locale: british) == "On schedule 0 9 1 * *", "no short sentence: as it was written")
    #expect(JobsModel.triggerWords(.after(job: "jb-0a1b2c3d", on: "failure"), jobs: jobs) == "After Nightly tests fails")
    #expect(JobsModel.triggerWords(.after(job: "jb-gone", on: "any"), jobs: jobs) == "After jb-gone")
    #expect(JobsModel.triggerWords(.manual, jobs: jobs) == "When you run it")
    let claude = try decode(PresetDTO.self, #"{"id":"claude","name":"Claude Code","command":"claude","available":true}"#)
    #expect(JobsModel.actionWords(jobs[0].action, presets: [claude]) == "Starts Claude Code")
    #expect(JobsModel.actionWords(.decide(title: "x", body: nil, then: nil), presets: []) == "Asks you")
    #expect(JobsModel.runWord("uncertain") == "Not sure it arrived")
    #expect(JobsModel.stateWord("waiting") == "Needs you")
    let run = try #require(jobs[0].lastRun)
    #expect(JobsModel.runDetail(run, now: Date(timeIntervalSince1970: 1794900001 + 7200), locale: Locale(identifier: "en_US")) == "2 hours ago · All 212 tests pass.")
}

@Test func aJobsActionsFollowItsState() {
    #expect(JobsModel.verbs(for: "scheduled") == [.run, .pause, .cancel])
    #expect(JobsModel.verbs(for: "paused") == [.run, .resume, .cancel])
    #expect(JobsModel.verbs(for: "done") == [.run])
    #expect(JobsModel.verbs(for: "cancelled") == [])
    let weekdays = Cron.daily("0 9 * * 1-5")
    #expect(weekdays?.hour == 9 && weekdays?.minute == 0 && weekdays?.weekdays == true)
    #expect(Cron.daily("0 9 1 * *") == nil)
    #expect(Cron.daily("61 9 * * *") == nil)
}

@Test func aDecisionFromAnOlderHostIsAGoAhead() throws {
    let old = try JSONDecoder().decode(JobsStateDTO.Waiting.self, from: Data(#"{"id":"jb-2","name":"Deploy","runId":"jr-2","title":"Deploy?","body":""}"#.utf8))
    #expect(!old.isQuestion)
    #expect(old.from == nil)
}

@Test func anAnswerSaysOnlyWhatYouChose() throws {
    func json(_ answer: DecisionAnswer) throws -> String { String(decoding: try JSONEncoder().encode(answer), as: UTF8.self) }
    #expect(try json(.approve(false)) == #"{"approve":false}"#)
    #expect(try json(.choice("SQLite")) == #"{"choice":"SQLite"}"#)
    #expect(try json(.text("Neither")) == #"{"text":"Neither"}"#)
}

@Test func noticesFollowTheStreamAndLeadWithWhatNeedsAttention() throws {
    var reducer = HubStateReducer()
    try reducer.apply(ServerSentEvent(name: "state", data: #"""
    {"api":28,"hostname":"h","windows":[],"features":{"notices":1},"notices":{"count":2,"open":[
     {"id":"nt-2","level":"info","text":"Drafted","at":20,"from":{"uid":"u-1","title":"Notes","agent":null}},
     {"id":"nt-1","level":"attention","text":"Red","at":10}]}}
    """#))
    #expect(reducer.state?.notices?.ordered.map(\.id) == ["nt-1", "nt-2"])
    try reducer.apply(ServerSentEvent(name: "patch", data: #"{"home":"/h"}"#))
    #expect(reducer.state?.notices?.count == 2, "a patch that leaves them out keeps them")
    try reducer.apply(ServerSentEvent(name: "patch", data: #"{"notices":{"count":0,"open":[]}}"#))
    #expect(reducer.state?.notices?.open.isEmpty == true)
}

@Test func aScheduleIsSaidInWordsOnlyWhenTheyAreExact() {
    let british = Locale(identifier: "en_GB")
    #expect(Cron.words("0 10 * * 1", locale: british) == "Mondays at 10:00")
    #expect(Cron.words("5 7 * * 5,1,3", locale: british) == "Mondays, Wednesdays and Fridays at 07:05")
    #expect(Cron.words("0 10 * * 0", locale: british) == "Sundays at 10:00")
    #expect(Cron.words("0 10 * * 6,7", locale: british) == "Saturdays and Sundays at 10:00", "cron's Sunday is 0 or 7")
    #expect(Cron.words("0 10 * * 1-5", locale: british) == "Weekdays at 10:00")
    #expect(Cron.words("0 10 * * 0-6", locale: british) == "Every day at 10:00")
    #expect(Cron.words("0 * * * *", locale: british) == "Every hour")
    #expect(Cron.words("*/30 * * * *", locale: british) == "Every 30 minutes")
    // 7 doesn't divide the hour: :56 is followed by :00, four minutes on.
    for odd in ["*/7 * * * *", "0 9 1 * *", "0 9 * 6 *", "0 9,17 * * *", "0 9 * * 5-1", "0 9 * * MON", "0 9 * * 1,", "61 9 * * *", "0 9 * *"] {
        #expect(Cron.words(odd) == nil, "\(odd)")
    }
}

/// A schedule and the run it leads to stand on one row: both say the time as the device does.
@Test func aJobsTimesAreAllWrittenTheDevicesWay() {
    let utc = TimeZone(identifier: "UTC")!
    // Some systems put a narrow space before AM.
    func plain(_ s: String) -> String { s.replacingOccurrences(of: "\u{202F}", with: " ").replacingOccurrences(of: "\u{A0}", with: " ") }
    let half2 = 1_766_543_400.0 // 24 December 2025, 02:30 UTC
    for (locale, time) in [("en_US", "2:30 AM"), ("en_GB", "02:30")] {
        let locale = Locale(identifier: locale)
        #expect(plain(JobsModel.clock(hour: 2, minute: 30, locale: locale)) == time)
        #expect(plain(JobsModel.triggerWords(.cron(expr: "30 2 * * *", tz: "UTC"), jobs: [], timeZone: utc, locale: locale)) == "Every day at \(time)")
        #expect(plain(JobsModel.when(half2, timeZone: utc, locale: locale)).hasSuffix(time))
    }
    #expect(plain(JobsModel.clock(hour: 14, minute: 5, locale: Locale(identifier: "en_US"))) == "2:05 PM")
}

@Test func aClosedOptionsRowNamesOnlyWhatIsNotAsUsual() {
    var draft = JobDraft(preset: "claude", cwd: "~/code/app")
    #expect(draft.changedOptions(nil).isEmpty, "a new job has nothing to say")
    draft.worktree = true
    draft.retries = 1
    draft.timeoutMinutes = 30
    draft.notify = true
    #expect(draft.changedOptions(nil) == ["Its own worktree", "1 retry", "30 min at most", "Tells your devices"])
    draft.kind = .send
    #expect(draft.changedOptions(nil) == ["1 retry", "30 min at most", "Tells your devices"], "a message starts nothing, so it has no worktree")
}

/// Due again, its row still says that its last run went wrong, as the web's does.
@Test func aJobThatRunsOnSaysItsLastRunFailed() throws {
    let job = { (state: String, last: String) in
        try decode(JobDTO.self, #"{"id":"jb-1","name":"x","state":"\#(state)","action":{"kind":"webhook","url":"x"},"trigger":{"kind":"file","path":"/x"},"policy":{},"nextRunAt":1794990000,"runCount":1,"createdAt":1,"updatedAt":1,"lastRun":{"id":"jr-1","jobId":"jb-1","seq":1,"state":"\#(last)","triggeredBy":"schedule","scheduledFor":1,"attempt":1,"delivery":{},"outcome":{},"createdAt":1}}"#)
    }
    #expect(try job("scheduled", "failed").lastRunFailed)
    #expect(try !job("scheduled", "succeeded").lastRunFailed)
    #expect(try !job("failed", "failed").lastRunFailed, "its state says so already")
}
