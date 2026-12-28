import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// What this repository's server sends, read with the app's own decoders. The fixtures are
// real answers from a disposable host (`packages/protocol/fixtures`, captured and kept in step
// with `wire-shapes.txt` by `apps/server/test/contract.test.ts` and `protocol.test.ts`), so a
// server change the app can't read fails here, in plain `swift test`, without a host. The
// integration suite (`scripts/integration.sh`) checks the same against a live one.

/// `packages/protocol`, from this file (`apps/ios/Tests/Core/…`: five levels below the root).
private let protocolDir = (0..<5).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }
    .appendingPathComponent("packages/protocol")

private func fixture(_ name: String) throws -> Data {
    try Data(contentsOf: protocolDir.appendingPathComponent(name))
}

private func decode<T: Decodable>(_ type: T.Type, _ name: String) throws -> T {
    try JSONDecoder().decode(T.self, from: fixture("fixtures/\(name)"))
}

@Test func theServersAPIVersionIsTheOneThisAppAccepts() throws {
    struct Versions: Decodable { let api: Int; let features: [String: Int] }
    let versions = try JSONDecoder().decode(Versions.self, from: fixture("versions.json"))
    #expect(versions.api == HubStateDTO.supportedAPIVersion)
    let hello = try decode(Hello.self, "hello.json")
    #expect(hello.ah)
}

/// `AppProtocol.requires` is the app's own gates (check-app.mjs holds it to them); the server at
/// this checkout announces all of them, so the app never calls it behind.
@Test func theServerAtThisCheckoutServesEverythingThisAppNeeds() throws {
    let state = try decode(HubStateDTO.self, "state.json")
    #expect(!AppProtocol.requires.isEmpty)
    #expect(AppProtocol.missing(from: state.features) == [])
    struct Versions: Decodable { let features: [String: Int] }
    #expect(AppProtocol.missing(from: try JSONDecoder().decode(Versions.self, from: fixture("versions.json")).features) == [])
}

/// What no host has to have: served here all the same, and missed by nobody.
@Test func aHostWithoutAnOptionalFeatureIsntBehind() throws {
    struct Versions: Decodable { let features: [String: Int] }
    var features = try JSONDecoder().decode(Versions.self, from: fixture("versions.json")).features
    for (name, version) in AppProtocol.optional {
        #expect(AppProtocol.requires[name] == nil)
        #expect((features.removeValue(forKey: name) ?? 0) >= version)
    }
    #expect(AppProtocol.missing(from: features) == [])
}

@Test func aHostBehindThisAppIsToldWhatItLacks() throws {
    let state = try decode(HubStateDTO.self, "state.json")
    var older = try #require(state.features)
    older["spaces"] = 2
    older.removeValue(forKey: "voice")
    #expect(AppProtocol.missing(from: older) == ["spaces 4", "voice 2"])
    // A host from before feature versions lacks every one.
    #expect(AppProtocol.missing(from: nil).count == AppProtocol.requires.count)
}

/// A new gate needs a name beside it: without one the app can only say "some newer parts".
@Test func everyFeatureThisAppNeedsHasAName() {
    #expect(Set(AppProtocol.names.keys) == Set(AppProtocol.requires.keys))
    #expect(!AppProtocol.names.values.contains(""))
    #expect(Set(AppProtocol.names.values).count == AppProtocol.names.count, "two features by one name")
}

@Test func whatAHostLacksIsSaidInPeoplesWords() {
    #expect(AppProtocol.inWords(["reviewMergePlan 1"]) == "safer merging of a whole stack")
    #expect(AppProtocol.inWords(["reviewMergePlan 1", "trustOnce 1"]) == "safer merging of a whole stack and asking about a folder only once")
    #expect(AppProtocol.inWords(["reviewMergePlan 1", "trustOnce 1", "usage 1", "voice 2", "jobs 1"]) == "safer merging of a whole stack, asking about a folder only once and 3 more")
    // One nobody named yet: counted, never by its id.
    #expect(AppProtocol.inWords(["somethingNew 1"]) == "some newer parts")
    #expect(AppProtocol.inWords(["api 9", "voice 2"]) == "reading aloud and 1 more")
}

@Test func theServersStateDecodesWithEverySessionAndAsk() throws {
    let state = try decode(HubStateDTO.self, "state.json")
    try state.validate()
    #expect(state.windows.contains { $0.name == "contract" })
    // Text left in the shell's box (`draftPreview`): its row's draft.
    #expect(state.windows.first { $0.name == "contract" }?.draft?.text == "and then the docs")
    #expect(state.supports("draftPreview"))
    // The agent asking permission: its question and choices come through.
    #expect(state.windows.contains { $0.ask?.options?.isEmpty == false })
    // Since when it waits, and only there.
    #expect(state.windows.allSatisfy { ($0.status == .waiting) == ($0.waitingSince != nil) })
    #expect(state.supports("notes"))
    #expect(state.supports("spaces"))
    #expect(state.supports("spaces", version: 2))
    #expect(state.supports("supervision"))
    #expect(state.supports("fleet"))
    #expect(state.supports("fleet", version: 2))
    #expect(state.spaces != nil, "the Spaces list's revision")
    #expect(state.fleet != nil, "the Fleet revision for live task/mail updates")
}

@Test func theServersSpacesListDecodes() throws {
    let list = try decode(SpacesListDTO.self, "spaces.json")
    #expect(list.root == "~/spaces")
    let plain = try #require(list.spaces.first { $0.name == "Contract" })
    #expect(plain.kind == .space)
    #expect(plain.path == "~/spaces/Contract")
    #expect(plain.serverId?.hasPrefix("sp-") == true)
    #expect(plain.contextPath == "~/spaces/Contract")
    // `spaces` 3: only the Spaces made there, each with the projects attached to it.
    #expect(list.spaces.allSatisfy { $0.kind == .space })
    #expect(plain.projects?.isEmpty == false)

    let attached = try decode(SpaceCreatedDTO.self, "space-projects.json")
    #expect(attached.space.name == "Contract")
    #expect(attached.space.projects == plain.projects)
}

@Test func theServersStateSaysWhichSpaceEachSessionIsIn() throws {
    let state = try decode(HubStateDTO.self, "state.json")
    #expect(state.supports("spaces", version: 3))
    #expect(HubStore.placesSpaces(state))
    let rows = state.windows.map { SessionRow(key: $0.uid, host: state.hostname, isLocal: true, dto: $0, hostPlacesSpaces: true) }
    let contract = try #require(rows.first { $0.dto.name == "contract" })
    #expect(contract.spaceName == "Contract")
    #expect(InboxProject(host: state.hostname, name: "Contract").holds(contract))
    // In no Space: its project isn't one.
    let outside = rows.filter { $0.dto.space == nil }
    #expect(!outside.isEmpty)
    #expect(outside.allSatisfy { $0.spaceName == nil && InboxProject.outside.holds($0) })
}

@Test func theServersSupervisionFleetAndSpaceBriefFixturesDecode() throws {
    let sup = try decode(SupervisionResponseDTO.self, "supervision.json")
    #expect(!sup.uid.isEmpty)
    #expect(sup.supervision?.role == .chief)
    #expect(sup.supervision?.space == "Contract")
    #expect(sup.supervision?.tags == ["space-chief"])

    let fwd = try decode(ForwardPromptResponseDTO.self, "forward.json")
    #expect(fwd.forwarded)
    #expect(!fwd.uid.isEmpty)
    #expect(fwd.answerable)
    #expect(fwd.ask?.options?.isEmpty == false)

    let task = try decode(FleetTaskDTO.self, "fleet-task.json")
    #expect(task.id.hasPrefix("tk-"))
    #expect(task.status == .todo)
    #expect(task.priority == 1)
    #expect(task.space == "Contract")
    #expect(task.verifyCmd == "true")

    let tasks = try decode(FleetTasksResponseDTO.self, "fleet-tasks.json")
    #expect(tasks.tasks.map(\.id).contains(task.id))

    let mail = try decode(FleetMailDTO.self, "fleet-mail.json")
    #expect(mail.id.hasPrefix("mb-"))
    #expect(mail.kind == .report)
    #expect(mail.subject == "Ready")

    let mailbox = try decode(FleetMailboxResponseDTO.self, "fleet-mailbox.json")
    #expect(mailbox.messages.map(\.id).contains(mail.id))

    let brief = try decode(SpaceBriefDTO.self, "space-brief.json")
    #expect(brief.space == "Contract")
    #expect(brief.brief.contains("Chief of Staff"))
    #expect(brief.contextPath == "~/spaces/Contract")

    let ctx = try decode(SpaceContextDTO.self, "space-context.json")
    #expect(ctx.space == "Contract")
    #expect(ctx.kind == .space)
    #expect(ctx.markdown.contains("# Agent House Space: Contract"))
    #expect(ctx.pointer.contains("ah space context"))
}

@Test func theServersStateStreamBuildsTheStateFromItsSnapshotAndPatches() throws {
    var parser = ServerSentEventParser()
    let events = try parser.append(fixture("fixtures/state-stream.sse"))
    #expect(events.first?.name == "state")
    #expect(events.contains { $0.name == "patch" })
    var reducer = HubStateReducer()
    for event in events { try reducer.apply(event) }
    let state = try #require(reducer.state)
    // Started after the snapshot: it arrived in a patch's windowsDelta.
    #expect(state.windows.contains { $0.name == "contract stream" })
    #expect(state.windows.contains { $0.name == "contract" })
}

/// Every field the state is read with arrives in a patch too: one the patch left out would keep
/// what the app saw at connect, whatever the host said after (the Inbox's interrupted cards did).
@Test func aPatchOfTheWholeStateGivesTheWholeState() throws {
    let full = try decode(HubStateDTO.self, "state.json")
    var reducer = HubStateReducer()
    try reducer.apply(ServerSentEvent(name: "state", data: #"{"api":\#(full.api),"hostname":"other","hosts":[],"windows":[],"history":[],"presets":[]}"#))
    try reducer.apply(ServerSentEvent(name: "patch", data: String(decoding: try fixture("fixtures/state.json"), as: UTF8.self)))
    #expect(reducer.state == full)
}

@Test func theServersAnswersToSendQueueAndCreateDecode() throws {
    let queued = try decode(SendResult.self, "send-queued.json")
    #expect(queued.outcome == .queued)
    #expect(queued.held == "picker")
    #expect(try decode(SendResult.self, "send-delivered.json").outcome == .delivered)
    let queue = try decode([QueueItem].self, "queue.json")
    #expect(queue.map(\.text) == ["after that, run the tests"])
    #expect(try decode(CreatedWindow.self, "window-created.json").uid.isEmpty == false)
    let auth = try decode(AuthStatus.self, "auth-status.json")
    #expect(auth.authenticated)
}

@Test func theServersRefusalsReadAsTheirMessage() throws {
    let answered = APIError(status: 409, body: try fixture("fixtures/error-code.json"))
    guard case .notWaiting(let message) = answered else {
        Issue.record("409 read as \(answered)")
        return
    }
    #expect(message == "that prompt was just answered")
    let bad = APIError(status: 400, body: try fixture("fixtures/error.json"))
    #expect(!bad.localizedDescription.isEmpty)
}

/// Once another machine joined (docs/spec/20-one-house.md). Its fields are read leniently, so one
/// that was renamed would only go missing here, never fail.
@Test func aHouseOfTwoMachinesDecodes() throws {
    let state = try decode(HubStateDTO.self, "house-state.json")
    let machines = try #require(state.executionHosts)
    #expect(Set(machines.map(\.kind)) == ["local", "runner"])
    let far = try #require(machines.first { $0.kind == "runner" })
    #expect(far.online && far.draining == false && far.agents?.isEmpty == false && far.roots?.isEmpty == false)
    #expect(state.windows.filter { $0.host?.id == far.id && $0.agent == "claude" }.count == 2)
    #expect(state.history.contains { $0.host?.id == far.id })
    #expect(far.presets?.list.first { $0.id == "codex" }?.models?.map(\.id) == ["gpt-x"], "each of its presets reads")
    let house = try decode(HouseDTO.self, "house-hosts.json")
    #expect(house.summary != nil)
    let listed = house.hosts.first { $0.id != machines.first { $0.kind == "local" }?.id }
    #expect(listed?.agents?.isEmpty == false && listed?.version != nil && listed?.online == true && listed?.attention != nil && listed?.features?["hostPresets"] != nil)
    let last = try decode(ProjectMachinesDTO.self, "house-last.json")
    #expect(last.last == far.id && last.folders[far.id] != nil)
    let plan = try decode(MovePlanDTO.self, "house-move-plan.json")
    #expect(plan.requirements.allSatisfy { $0.blocking || $0.state?.hasPrefix("\($0.code):") == true }, "each warning has its mark (`moveAccepted`)")
    #expect(plan.ok && plan.cwd != nil && plan.requirements.map(\.code) == ["uncommitted_changes"])
    #expect(plan.prepare == nil)
    // Its work left behind is said in two sentences, and nothing else needs reading (`moveWork`).
    #expect(plan.work == nil && plan.short?.goes.hasPrefix("Only the conversation goes") == true && plan.untold.isEmpty)
    // And brought: what goes, what stays, and what looks like a secret by itself.
    let brought = try decode(MovePlanDTO.self, "house-move-work.json")
    let work = try #require(brought.work)
    #expect(brought.short?.goes == work.goes && brought.short?.stays == work.stays && work.goes?.isEmpty == false)
    #expect(work.secrets?.map(\.path) == ["deploy.pem"] && work.tick == false, "asked with no person signed in")
    #expect(brought.requirements.count == 4 && brought.untold.map(\.code) == ["work_shared"])
    // A folder the hub has none of (`movePrepare`): what it makes first, and where it then works.
    let made = try decode(MovePlanDTO.self, "house-move-prepare.json")
    let prepare = try #require(made.prepare)
    #expect(made.ok && prepare.kind == "folder" && made.cwd == prepare.cwd && !prepare.message.isEmpty)
    #expect(made.requirements.contains { $0.code == "will_prepare" && !$0.blocking })
    #expect(try decode(MovedSessionDTO.self, "house-moved.json").resumed)
    guard case .launch(let start) = try decode(JobDTO.self, "house-job.json").action else { Issue.record("not a start"); return }
    #expect(start.hostId == far.id)
    // What its sessions made of a job's message: answered (`outcome.shared`, new since, is no trouble), or not sure.
    let asked = try decode(JobsList.self, "house-jobs.json")
    let ran = Dictionary(asked.jobs.compactMap { j in j.lastRun.map { (j.name, $0) } }) { a, _ in a }
    #expect(ran["Checks"]?.state == "succeeded" && ran["Checks"]?.outcome.reply?.hasPrefix("Got: ") == true)
    #expect(ran["Docs"]?.state == "uncertain" && ran["Docs"]?.outcome.reply == nil && ran["Docs"]?.error != nil)
    #expect(asked.state?.uncertain.map(\.name) == ["Docs"])
    // Settings → Version on the hub (`houseUpdate`): the other machine, and the commit it runs.
    let version = try decode(HostVersion.self, "house-version.json")
    let other = try #require(version.hosts?.first)
    #expect(version.hosts?.count == 1 && version.house == nil && version.branch == "main")
    #expect(other.id == far.id && other.online && other.commit?.count == 40 && other.updates == true && other.update == nil)
}

@Test func theServersQuestionsAndNoticesDecode() throws {
    let state = try decode(HubStateDTO.self, "state.json")
    #expect(state.supports("jobs", version: 3))
    // How one ended (`askUser` 2): taken back, which nothing else tells.
    let over = try #require(state.jobs?.over.first)
    #expect(state.supports("askUser", version: 2) && over.from.ahLabel == "Question withdrawn" && over.from.run == over.runId && !over.text.isEmpty)
    #expect(over.at > 1_000_000_000 && over.at < 10_000_000_000, "in seconds")
    let waiting = try #require(state.jobs?.waiting)
    let own = try #require(waiting.first { $0.title == "Ship it today?" })
    #expect(own.options == ["Yes", "Tomorrow"])
    #expect(own.freeText == true && own.isQuestion && own.expiresAt != nil && own.askedAt != nil)
    #expect(own.from?.uid.isEmpty == false, "who asked")
    // A decision a job put to you has no session that asked.
    #expect(waiting.first { $0.title == "Which database?" }?.from == nil)

    let notices = try decode(NoticesStateDTO.self, "notices.json")
    #expect(notices.count == 1)
    #expect(notices.open.first?.text == "The nightly build is red.")
    #expect(notices.open.first?.needsAttention == false)
}
