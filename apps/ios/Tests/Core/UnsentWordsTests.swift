import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

/// A host that keeps drafts and what's typed into its sessions, and can go away. `answers` false: it takes a
/// message and its answer never comes (the app is ended meanwhile).
actor WordsHost {
    struct Sent: Equatable { let session: String, text: String, id: String? }
    private(set) var drafts: [String: (text: String, at: Double, device: String, client: String)] = [:]
    /// What the agent was given; a message asked again under its id is answered, not typed twice (`sendId`).
    private(set) var typed: [Sent] = []
    private var times: [Date] = []
    /// How many ids it remembers of each session (`DELIVERED_KEEP`), a restart of its own or not.
    static let remembered = 64
    private(set) var uploads: [String] = []
    private(set) var sends = 0
    var here = true
    var answers = true
    var takes = true
    /// The host's queue and conversation tell of what arrived.
    var tells = true
    var refuses = false
    /// What its queue holds: a message sent is answered as queued, and dies with it (`restart`) unless it's written.
    private var waiting: [Sent] = []
    private var waitingSince: [String: Date] = [:]
    /// Listed with the queue though the agent never took it (`unsent`): taken out, it isn't counted as one that waited.
    private var stuck: Set<String> = []
    func getStuck() { stuck = Set(waiting.compactMap(\.id)) }
    var queues = false
    func queue(_ on: Bool) { queues = on }
    /// What it's asked to take out of the queue is out, and the answer lost.
    private var losesAnswers = false
    func loseAnswers(_ on: Bool) { losesAnswers = on }
    /// The agent takes the message just as it's asked to be taken out, or the host is gone after that.
    enum JustThen: Sendable { case nothing, agentTakes, goesAway }
    private var justThen = JustThen.nothing
    func when(asked: JustThen) { justThen = asked }
    func restart() { waiting = [] }

    /// How far its clock is ahead of this device's.
    private var clock: TimeInterval = 0
    func setClock(ahead: TimeInterval) { clock = ahead }
    func type(_ text: String, in session: String) { type(Sent(session: session, text: text, id: "elsewhere")) }

    private func type(_ sent: Sent) {
        typed.append(sent)
        times.append(.now + clock)
    }

    /// As many messages from another device.
    func hear(_ count: Int, in session: String) { for i in 0..<count { type(Sent(session: session, text: "Another one, \(i)", id: UUID().uuidString)) } }
    func refuse(_ on: Bool) { refuses = on }

    func set(here: Bool? = nil, answers: Bool? = nil, takes: Bool? = nil, tells: Bool? = nil) {
        if let here { self.here = here }
        if let answers { self.answers = answers }
        if let takes { self.takes = takes }
        if let tells { self.tells = tells }
    }

    func write(_ text: String, in session: String, device: String, at: Date = .now) {
        drafts[session] = (text, at.timeIntervalSince1970 * 1000, device, "elsewhere")
    }

    func draft(_ session: String) -> String? { drafts[session]?.text }
    /// As the state lists it (`DraftPreview.at`).
    func listed(_ session: String) -> Double? { drafts[session]?.at }

    /// Reads of a draft asked for so far, and whether their answers are held.
    private(set) var reading = 0
    private var slow = false
    func holdReads(_ on: Bool) { slow = on }
    /// Saves are on its disk, their answers held.
    private var slowToAnswerSaves = false
    func holdSaves(_ on: Bool) { slowToAnswerSaves = on }
    /// Those held are lost; the next are answered.
    private var cuts = 0
    func cutReads() { (cuts, slow) = (cuts + 1, false) }

    /// Asked for something while it was away.
    private(set) var missed = 0

    func answer(_ request: URLRequest) async throws -> Data {
        guard here else {
            missed += 1
            throw URLError(.cannotConnectToHost)
        }
        let path = request.url!.path, parts = path.split(separator: "/").map(String.init)
        let session = parts.firstIndex(of: "sessions").flatMap { parts.indices.contains($0 + 1) ? parts[$0 + 1] : nil } ?? ""
        let body = (try? JSONSerialization.jsonObject(with: request.httpBody ?? Data())) as? [String: Any]
        if path.hasSuffix("/draft") {
            if request.httpMethod == "PUT" {
                let text = body?["text"] as? String ?? ""
                drafts[session] = text.isEmpty ? nil : (text, Date().timeIntervalSince1970 * 1000, body?["device"] as? String ?? "", body?["client"] as? String ?? "")
            }
            let d = drafts[session]
            if request.httpMethod == "PUT" { while slowToAnswerSaves { try? await Task.sleep(for: .milliseconds(10)) } }
            if request.httpMethod != "PUT" {
                reading += 1
                // Read, and its answer is long on the way.
                let before = cuts
                while slow, cuts == before { try? await Task.sleep(for: .milliseconds(10)) }
                guard cuts == before else { throw URLError(.networkConnectionLost) }
            }
            guard let d else { return Data(#"{"draft":null}"#.utf8) }
            return try JSONSerialization.data(withJSONObject: ["draft": ["text": d.text, "at": d.at, "device": d.device, "client": d.client]])
        }
        if path.hasSuffix("/send") {
            sends += 1
            let sent = Sent(session: session, text: body?["text"] as? String ?? "", id: body?["id"] as? String)
            if refuses { throw APIError.conflict("its agent isn’t running") }
            if queues {
                waiting.append(sent)
                waitingSince[sent.id ?? "x"] = .now
                return Data(#"{"outcome":"queued","windowId":"@1","resumed":false,"queued":1,"queueId":"\#(sent.id ?? "x")"}"#.utf8)
            }
            if takes, sent.id == nil || !typed.filter({ $0.session == session }).suffix(Self.remembered).contains(where: { $0.id == sent.id }) { type(sent) }
            // As the request of an app that has ended: never answered, and never failed either.
            while !answers { try? await Task.sleep(for: .seconds(30)) }
            return Data(#"{"outcome":"delivered","windowId":"@1","resumed":false,"queued":0}"#.utf8)
        }
        if request.httpMethod == "DELETE", parts.dropLast().last == "queue" {
            if justThen == .agentTakes { waiting.filter { $0.id == parts.last }.forEach(type) } else if justThen == .goesAway { here = false }
            let removed = justThen == .agentTakes ? 0 : waiting.count { $0.id == parts.last && !stuck.contains($0.id ?? "") }
            waiting.removeAll { $0.id == parts.last }
            if losesAnswers { throw URLError(.networkConnectionLost) }
            return Data(#"{"ok":true,"removed":\#(removed)}"#.utf8)
        }
        if path.hasSuffix("/queue") {
            return try JSONSerialization.data(withJSONObject: waiting.filter { $0.session == session && (request.url!.query == "unsent=1" || !stuck.contains($0.id ?? "")) }.map { ["id": $0.id ?? "x", "text": $0.text, "enter": true, "at": (waitingSince[$0.id ?? "x"] ?? .now).timeIntervalSince1970, "unsent": stuck.contains($0.id ?? "")] as [String: Any] })
        }
        if path.hasSuffix("/feed") {
            let query = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
            let before = query.first { $0.name == "before" }?.value.flatMap(Int.init) ?? .max, limit = query.first { $0.name == "limit" }?.value.flatMap(Int.init) ?? 200
            let all: [[String: Any]] = tells ? typed.indices.filter { typed[$0].session == session && $0 + 1 < before }.map { i in
                ["seq": i + 1, "id": "\(i + 1)", "role": "user", "step": "message", "at": times[i].timeIntervalSince1970 * 1000, "parts": [["type": "text", "text": typed[i].text]]]
            } : []
            let entries = all.suffix(limit)
            return try JSONSerialization.data(withJSONObject: ["entries": Array(entries), "hasOlder": entries.count < all.count])
        }
        return Data("[]".utf8)
    }

    private(set) var uploading = 0
    private var held = false
    func hold(_ on: Bool) { held = on }

    func upload(_ name: String) async throws -> Data {
        uploading += 1
        while held { try? await Task.sleep(for: .milliseconds(20)) }
        guard here else { throw URLError(.cannotConnectToHost) }
        uploads.append(name)
        return Data(#"{"path":"/home/me/.local/state/ah/uploads/1-\#(name)"}"#.utf8)
    }
}

/// One start of the app to its end: from then on it asks for nothing more, whatever of it a test still holds.
@MainActor
private final class Life { var over = false }

private struct ToWordsHost: HTTPTransport {
    let host: WordsHost
    let life: Life
    private func ok(_ request: URLRequest) -> HTTPURLResponse { HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)! }
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        while await life.over { try await Task.sleep(for: .seconds(30)) }
        return (try await host.answer(request), ok(request))
    }
    func upload(for request: URLRequest, body: UploadBody, progress: @escaping @Sendable (Double) -> Void) async throws -> (Data, HTTPURLResponse) {
        let name = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "name" }?.value ?? "photo.png"
        return (try await host.upload(name), ok(request))
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.cannotConnectToHost) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

/// This device: what it wrote down outlives the app, which is `launch`ed as often as it's ended.
@MainActor
final class WordsDevice {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent("unsent-\(UUID().uuidString)")
    private(set) var app: AppModel!
    private var life = Life()

    init() throws { try launch() }

    /// The app is started, the one before it ended where it was: nothing of it is asked to save or to stop.
    func launch() throws {
        life.over = true
        life = Life()
        let secrets = MemorySecretStore()
        app = AppModel(services: AppServices(
            database: try AppDatabase(directory: directory), vault: CredentialVault(store: secrets), keys: MemoryDeviceKeyStore(),
            transport: URLSessionTransport(), device: DeviceDescriptor(name: "iPhone", client: UUID().uuidString), allowLoopback: true
        ))
        // What the host has doesn't change while it's looked for here: nothing to wait for.
        app.outbox.lookAgainAfter = .milliseconds(10)
    }

    func box(_ session: String, on host: WordsHost, uid: String? = nil, origin: String = "https://desk.example.ts.net", debounce: Duration = .milliseconds(20)) -> ComposerModel {
        let api = APIClient(origin: URL(string: origin)!, transport: ToWordsHost(host: host, life: life), credentials: AccountCredentials(token: "t", onRejected: {}), device: app.services.device)
        return ComposerModel(api: api, outbox: app.outbox, key: session, uid: uid ?? (session == "new" ? "" : session), isShell: false, draftDebounce: debounce)
    }
}

@MainActor
func eventually(_ what: Comment, _ done: () async -> Bool) async {
    for _ in 0..<600 {
        if await done() { return }
        try? await Task.sleep(for: .milliseconds(10))
    }
    Issue.record(what)
}

/// Long enough for what's typed to be written down, far less than a save to the host waits.
private func aMoment() async { try? await Task.sleep(for: .milliseconds(120)) }

// Team B's report (2026-12-25): typed while the host was away, the app then ended by iOS; the half sentence the host
// had came back in its place, and nothing said so.
@MainActor
@Test func wordsTypedWhileTheHostIsAwayOutliveTheApp() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    box.text = "Before you deploy, keep the"
    await eventually("the half sentence is on the host") { await host.draft("u1") == "Before you deploy, keep the" }
    await host.set(here: false)
    box.text = "Before you deploy, keep the old index until Friday"
    await aMoment()

    try device.launch()
    let again = device.box("u1", on: host)
    #expect(again.text == "Before you deploy, keep the old index until Friday", "there before the host answers")
    await again.open()
    #expect(again.text == "Before you deploy, keep the old index until Friday", "and while it's away")
    await host.set(here: true)
    await again.foreground()
    #expect(again.text == "Before you deploy, keep the old index until Friday", "the host's older half doesn't take its place")
    await eventually("the host has them all") { await host.draft("u1") == "Before you deploy, keep the old index until Friday" }
}

@MainActor
@Test func aMessageThatCouldntGoOutlivesTheApp() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    box.text = "Before you deploy, keep the"
    await eventually("the half sentence is on the host") { await host.draft("u1") != nil }
    await host.set(here: false)
    box.text = "Offline send: please run the import check first"
    box.submit(working: false)
    await box.settle()
    #expect(box.text == "Offline send: please run the import check first" && box.failedMessage != nil)
    await aMoment()

    try device.launch()
    await host.set(here: true)
    let again = device.box("u1", on: host)
    await again.open()
    #expect(again.text == "Offline send: please run the import check first")
    #expect(again.failedMessage == "Offline send: please run the import check first", "and it says it didn't go")
    #expect(await host.typed.isEmpty)
    again.submit(working: false)
    await again.settle()
    #expect(await host.typed.map(\.text) == ["Offline send: please run the import check first"])
    #expect(again.failedMessage == nil)
}

// A box writes over a draft only after it has read it once: another device's words were gone from the host, and with that
// from everywhere, when something was typed here first.

@MainActor
@Test func wordsTypedWhileTheDraftIsReadDontWriteOverIt() async throws {
    let host = WordsHost(), device = try WordsDevice()
    await host.write("From the iPad: ask about the index", in: "u1", device: "iPad")
    await host.holdReads(true)
    let box = device.box("u1", on: host, debounce: .milliseconds(400))
    let opening = Task { await box.open() }
    await eventually("it's being read") { await host.reading == 1 }
    box.text = "Typed at once"
    await host.holdReads(false)
    await opening.value
    #expect(box.text == "Typed at once", "nothing is swapped under what's typed")
    #expect(box.aside.map(\.words) == ["From the iPad: ask about the index"])
    #expect(box.aside.first?.device == "iPad")
    await eventually("the host has these") { await host.draft("u1") == "Typed at once" }
}

@MainActor
@Test func aDraftReadSlowlyIsntWrittenOverFirst() async throws {
    let host = WordsHost(), device = try WordsDevice()
    await host.write("From the iPad: ask about the index", in: "u1", device: "iPad")
    await host.holdReads(true)
    let box = device.box("u1", on: host)
    let opening = Task { await box.open() }
    await eventually("it's being read") { await host.reading == 1 }
    box.text = "Typed at once"
    // Many times what a save waits.
    try await Task.sleep(for: .milliseconds(300))
    #expect(await host.draft("u1") == "From the iPad: ask about the index")
    box.text = "Typed at once, and on"
    await host.holdReads(false)
    await opening.value
    await eventually("the host has these") { await host.draft("u1") == "Typed at once, and on" }
    #expect(box.text == "Typed at once, and on")
    #expect(box.aside.map(\.words) == ["From the iPad: ask about the index"], "once")
}

@MainActor
@Test func aDraftThatCouldntBeReadIsntWrittenOver() async throws {
    let host = WordsHost(), device = try WordsDevice()
    await host.write("From the iPad: ask about the index", in: "u1", device: "iPad")
    await host.set(here: false)
    let box = device.box("u1", on: host)
    await box.open()
    #expect(box.text == "")
    await host.set(here: true)
    box.text = "Typed once it's back"
    await eventually("the host has these") { await host.draft("u1") == "Typed once it's back" }
    #expect(box.aside.map(\.words) == ["From the iPad: ask about the index"])
}

// The box left open here, the app never away: another device's draft is only in the state.
@MainActor
@Test func aDraftTheStateTellsOfIsReadBeforeItsWrittenOver() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    var listed: Double?
    box.drafts.listed = { listed }
    await box.open()
    box.text = "Here"
    await eventually("the host has it") { await host.draft("u1") == "Here" }
    listed = await host.listed("u1")
    let read = await host.reading
    box.text = "Here, and more"
    await eventually("the host has it") { await host.draft("u1") == "Here, and more" }
    #expect(await host.reading == read, "its own is no news")

    await host.write("From the iPad: ask about the index", in: "u1", device: "iPad", at: .now + 1)
    listed = await host.listed("u1")
    box.text = "Here, and more still"
    await eventually("the host has it") { await host.draft("u1") == "Here, and more still" }
    #expect(box.aside.map(\.words) == ["From the iPad: ask about the index"])
}

// Back to the app while a read from before is still on its way, and lost.
@MainActor
@Test func aReadThatIsLostDoesntAnswerForTheNext() async throws {
    let host = WordsHost(), device = try WordsDevice()
    await host.write("From the iPad: ask about the index", in: "u1", device: "iPad")
    await host.holdReads(true)
    let box = device.box("u1", on: host)
    box.text = "Mine"
    await eventually("its save reads first") { await host.reading == 1 }
    let back = Task { await box.foreground() }
    await aMoment()
    await host.cutReads()
    await back.value
    #expect(box.aside.map(\.words) == ["From the iPad: ask about the index"])
    #expect(box.text == "Mine")
}

// It lands on the host after the read was made and before its answer is here: that answer hasn't seen it.
@MainActor
@Test func aDraftThatLandsDuringTheReadIsStillNews() async throws {
    let host = WordsHost(), device = try WordsDevice()
    await host.holdReads(true)
    let box = device.box("u1", on: host)
    var listed: Double?
    box.drafts.listed = { listed }
    let opening = Task { await box.open() }
    await eventually("it's being read") { await host.reading == 1 }
    await host.write("From the iPad: ask about the index", in: "u1", device: "iPad")
    listed = await host.listed("u1")
    await host.holdReads(false)
    await opening.value
    box.text = "Typed after"
    await eventually("the host has these") { await host.draft("u1") == "Typed after" }
    #expect(box.aside.map(\.words) == ["From the iPad: ask about the index"])
}

// E's list on the browser's drafts (2026-12-26), where the app could do the same.

/// A queued message about to be edited, with half a thought in the box.
@MainActor
private func aQueuedMessage(_ device: WordsDevice, _ host: WordsHost) async throws -> (ComposerModel, QueueModel, QueueItem) {
    let box = device.box("u1", on: host)
    await host.queue(true)
    box.text = "Queued: run the checks"
    box.submit(working: true)
    await box.settle()
    let queue = QueueModel(api: box.api, outbox: device.app.outbox, uid: "u1", key: "u1", hostShowsUnsent: { true })
    queue.lookAgainAfter = .milliseconds(10)
    await queue.load()
    box.text = "Half a thought"
    return (box, queue, try #require((queue.listed + queue.unsent).first))
}

// `stuck`: a row the agent never took, which the host takes out and doesn't count.
@MainActor
@Test(arguments: [false, true], [false, true])
func editingAQueuedMessageLosesNothing(answerLost: Bool, stuck: Bool) async throws {
    let host = WordsHost(), device = try WordsDevice()
    var (box, queue, item) = try await aQueuedMessage(device, host)
    if stuck {
        await host.getStuck()
        await queue.load()
        item = try #require(queue.unsent.first)
    }
    await host.loseAnswers(answerLost)
    await queue.edit(item, into: box)
    #expect(box.text == "Queued: run the checks")
    #expect(box.aside.map(\.words) == ["Half a thought"], "what was in the box")
    #expect((queue.listed + queue.unsent).isEmpty && box.failures.isEmpty)
}

@MainActor
@Test(arguments: [false, true])
func aMessageTheAgentJustTookIsntPutInTheBox(answerLost: Bool) async throws {
    let host = WordsHost(), device = try WordsDevice()
    let (box, queue, item) = try await aQueuedMessage(device, host)
    await host.when(asked: .agentTakes)
    await host.loseAnswers(answerLost)
    await queue.edit(item, into: box)
    #expect(await host.typed.map(\.text) == ["Queued: run the checks"])
    #expect(box.text == "Half a thought", "Return would send it twice")
    #expect(box.aside.isEmpty && box.failures.isEmpty)
    #expect(box.takeEvents().contains(.notice("It had already left the queue, so the agent may have it")))
}

@MainActor
@Test func whenNobodyCanSayWhereAnEditedMessageIsItSaysSo() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let (box, queue, item) = try await aQueuedMessage(device, host)
    await host.when(asked: .goesAway)
    await host.loseAnswers(true)
    await queue.edit(item, into: box)
    #expect(box.text == "Half a thought")
    #expect(box.failures.map(\.words) == ["Queued: run the checks"])
    #expect(box.failures.first?.asked == true, "it may have been sent")
    #expect(box.failures.first?.id == item.id, "sent again it's the same message to the host")
}

// The app is ended in the middle of it: the same question at its next start.
@MainActor
@Test func anEditTheAppEndedInLosesNothing() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let (box, _, item) = try await aQueuedMessage(device, host)
    _ = box.keepCopy(of: item)
    #expect(box.aside.isEmpty && box.failures.isEmpty, "nothing over the box while it's asked")
    await device.app.outbox.unsent.written()
    try await box.api.clearQueue("u1", item: item.id)
    try device.launch()
    let again = device.box("u1", on: host)
    await eventually("it's still there") { again.failures.map(\.words) == ["Queued: run the checks"] }
}

@MainActor
@Test func whatsUnsentGoesOnWithASessionStartedAgain() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    await host.set(here: false)
    box.text = "Didn't go"
    box.submit(working: false)
    await box.settle()
    await host.set(here: true)
    box.text = "On the host, as typed"
    await eventually("the host has it") { box.drafts.has("On the host, as typed") }
    await host.write("From the iPad", in: "u1", device: "iPad", at: .now + 1)
    box.hasCaret = true
    await box.foreground()
    #expect(box.aside.count == 1 && box.failures.count == 1)
    // Another model: the host ends it and starts it again under an id of its own.
    box.goOn(as: "u2")
    let next = device.box("u2", on: host)
    #expect(next.text == "On the host, as typed")
    #expect(next.failures.map(\.words) == ["Didn't go"])
    #expect(next.aside.map(\.words) == ["From the iPad"])
    await next.open()
    await eventually("under its new id") { await host.draft("u2") == "On the host, as typed" }
    #expect(box.isEmpty && box.failures.isEmpty && box.aside.isEmpty)
}

@MainActor
@Test func theSameWordsTwiceArentTakenForOne() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    box.text = "go on"
    box.submit(working: false)
    await box.settle()
    await host.set(answers: false, takes: false)
    box.text = "go on"
    box.submit(working: false)
    await eventually("it set out") { await host.sends == 2 }
    #expect(await host.typed.count == 1, "and never arrived")

    try device.launch()
    await host.set(answers: true, takes: true)
    let again = device.box("u1", on: host)
    await again.open()
    await eventually("nobody can tell, so it says so") { again.failures.map(\.words) == ["go on"] }
    #expect(again.failures.first?.asked == true)
}

@MainActor
@Test(arguments: [("no", true), ("not", false), ("not now", false), ("not no", true)])
func onlyWordsTheBoxHoldsWholeGiveWay(theirs: String, areKept: Bool) async throws {
    let host = WordsHost(), device = try WordsDevice()
    await host.write(theirs, in: "u1", device: "iPad")
    let box = device.box("u1", on: host)
    box.text = "not now"
    await eventually("the host has these") { await host.draft("u1") == "not now" && box.drafts.has("not now") }
    #expect(box.aside.map(\.words) == (areKept ? [theirs] : []))
}

// New session is starting with these when the next one is begun there; then the first doesn't start.
@MainActor
@Test func theNextNewSessionsWordsArentWrittenOver() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let first = device.box("new", on: host)
    first.text = "Fix the login page"
    first.hold(true)
    first.text = ""
    let next = device.box("new", on: host)
    #expect(next.isEmpty, "those are on their way")
    next.text = "And the footer"
    first.text = "Fix the login page"
    first.hold(false)
    await aMoment()
    #expect(next.text == "And the footer")
    #expect(Set(device.app.outbox.unsent.everything(origin: "https://desk.example.ts.net").map(\.words)) == ["Fix the login page", "And the footer"])
}

// Seen in the app (2026-12-26): it reached the agent after the app had last looked, and the line stood under its own turn.
@MainActor
@Test func whatMayHaveBeenSentGoesOnceTheConversationShowsIt() async throws {
    let host = WordsHost(), device = try WordsDevice()
    var message = UnsentWords(id: "m1", origin: "https://desk.example.ts.net", key: "u1", kind: .failed)
    message.words = "go on"
    message.text = "go on"
    message.asked = true
    var twin = message
    twin.id = "m2"
    twin.twin = true
    var never = message
    never.id = "m3"
    never.asked = false
    let others = device.box("u1", on: host)
    others.text = "Half a thought"
    for one in [message, twin, never] { device.app.outbox.unsent.put(one) }
    let now = message.at
    others.shown(turns: [(seq: 1, at: now - 60, text: "go on"), (seq: 2, at: now + 5, text: "something else")])
    #expect(others.failures.map(\.id) == ["m1", "m2", "m3"], "an older one isn't this one")
    others.shown(turns: [(seq: 3, at: now + 40, text: "go on")])
    #expect(others.failures.map(\.id) == ["m2", "m3"], "the same words sent twice can't be told apart, and one that never left isn't there")
    #expect(others.text == "Half a thought")
}

// The Chief's doubt, and 8b of E's list: the same short words were said before, and the two clocks don't agree.
@MainActor
@Test(arguments: [-60.0, 60], [false, true])
func whoseWordsTheyAreDoesntGoByTheClock(hostAhead: Double, arrives: Bool) async throws {
    let host = WordsHost(), device = try WordsDevice()
    await host.setClock(ahead: hostAhead)
    await host.type("go on", in: "u1")
    let box = device.box("u1", on: host)
    box.conversation = { (last: 1, waiting: []) }
    await host.set(answers: false, takes: arrives)
    box.text = "go on"
    box.submit(working: false)
    await eventually("it set out") { await host.sends == 1 }

    try device.launch()
    await host.set(answers: true, takes: true)
    let again = device.box("u1", on: host)
    await again.open()
    await again.settle()
    #expect(again.failures.map(\.words) == (arrives ? [] : ["go on"]))
    #expect(again.text == (arrives ? "" : "go on"))

    // The same, told by the conversation on screen.
    var message = UnsentWords(id: "m1", origin: "https://desk.example.ts.net", key: "u2", kind: .failed)
    (message.words, message.text, message.asked, message.after) = ("go on", "go on", true, 4)
    let other = device.box("u2", on: host)
    other.text = "Half a thought"
    device.app.outbox.unsent.put(message)
    let there = message.at + hostAhead
    other.shown(turns: [(seq: 4, at: there - 5, text: "go on")] + (arrives ? [(seq: 7, at: there, text: "go on")] : []))
    #expect(other.failures.isEmpty == arrives)
}

// Another device's, still in the queue: its turn comes after this one was sent, and isn't this one.
@MainActor
@Test func theSameWordsWaitingInTheQueueArentTakenForThese() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    box.conversation = { (last: 0, waiting: ["Go on"]) }
    await host.set(answers: false, takes: false)
    box.text = "go on"
    box.submit(working: true)
    await eventually("it set out") { await host.sends == 1 }
    await host.type("Go on", in: "u1")
    try device.launch()
    await host.set(answers: true, takes: true)
    let again = device.box("u1", on: host)
    await again.open()
    await again.settle()
    #expect(again.failures.map(\.words) == ["go on"])
}

// Sent again from the box, it's still the message it was: what was there before it first set out doesn't change.
@MainActor
@Test func sentAgainFromTheBoxItKeepsWhatWasThereBefore() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    var last = 3
    box.conversation = { (last: last, waiting: []) }
    await host.set(here: false)
    var message = UnsentWords(id: "m1", origin: "https://desk.example.ts.net", key: "u1", kind: .failed)
    (message.words, message.text, message.asked, message.after) = ("go on", "go on", true, 3)
    device.app.outbox.unsent.put(message)
    box.text = "go on"
    last = 9
    box.submit(working: false)
    await box.settle()
    #expect(box.failures.map(\.after) == [3])
}

// Seen in the app (2026-12-26): the host had it in its own list of what the agent never took, to send again or let go, and it
// stood over the box as well, once more to send again.
@MainActor
@Test(arguments: [false, true])
func whatTheHostListsAsNeverTakenIsTheHosts(appEnds: Bool) async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    await host.queue(true)
    box.text = "Half a thought sent offline"
    box.submit(working: false)
    await box.settle()
    await host.getStuck()
    if appEnds { try device.launch() } else { await eventually("it's looked for") { device.app.outbox.unsent.isEmpty } }
    let again = appEnds ? device.box("u1", on: host) : box
    await again.open()
    await again.settle()
    #expect(again.failures.isEmpty && again.isEmpty)
    #expect(device.app.outbox.unsent.isEmpty)
    #expect(await host.sends == 1)
}

// The ✕ over the box, and its Undo: what was attached and isn't up yet comes back with it.
@MainActor
@Test func whatWasDeletedComesBackWhole() async throws {
    let host = WordsHost(), device = try WordsDevice()
    await host.set(here: false)
    let box = device.box("u1", on: host)
    await box.attach(name: "photo.png", data: Data("a picture".utf8), image: true)
    box.text = "See this"
    box.submit(working: false)
    await box.settle()
    let message = try #require(box.failures.first)
    let copy = try #require(message.files.first?.copy)
    box.empty()
    box.delete(message)
    await device.app.outbox.unsent.written()
    #expect(box.failures.isEmpty)
    box.takeBack(message)
    await device.app.outbox.unsent.written()
    #expect(box.failures == [message])
    let file = try #require(device.app.outbox.unsent.copy(copy))
    #expect(try Data(contentsOf: file) == Data("a picture".utf8))
}

// Two sent while the host is away: the second's failure took the first one's place.
@MainActor
@Test func everyMessageThatCouldntGoComesBack() async throws {
    let host = WordsHost(), device = try WordsDevice()
    await host.set(here: false)
    let box = device.box("u1", on: host)
    for words in ["one", "two", "three"] {
        box.text = words
        box.submit(working: false)
    }
    await box.settle()
    await aMoment()

    try device.launch()
    await host.set(here: true)
    let again = device.box("u1", on: host)
    await again.open()
    // Each sent again from where it says it failed.
    for _ in 0..<3 {
        if again.isEmpty == false { again.submit(working: false) }
        await again.settle()
        if let failed = again.failedMessage { again.text = failed; again.dismissFailure() }
    }
    #expect(Set(await host.typed.map(\.text)) == ["one", "two", "three"])
}

@MainActor
@Test func aMessageThatArrivedAsTheAppEndedIsntBackInTheBox() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    await host.set(answers: false)
    box.text = "run the migration"
    box.submit(working: false)
    await eventually("the host has it") { await host.typed.count == 1 }

    try device.launch()
    await host.set(answers: true)
    let again = device.box("u1", on: host)
    await again.open()
    await again.settle()
    #expect(again.isEmpty && again.failedMessage == nil, "it's in the conversation")
    #expect(device.app.outbox.items(for: "u1").isEmpty)
    #expect(await host.typed.count == 1)
}

// Opened with the host still away, nobody can say whether it arrived: back in the box, until the host can.
@MainActor
@Test func aMessageThatArrivedLeavesTheBoxOnceTheHostCanSay() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    await host.set(answers: false)
    box.text = "run the migration"
    box.submit(working: false)
    await eventually("the host has it") { await host.typed.count == 1 }

    try device.launch()
    await host.set(here: false, answers: true)
    let again = device.box("u1", on: host)
    await again.open()
    await again.settle()
    #expect(again.text == "run the migration" && again.failedMessage != nil)
    await host.set(here: true)
    await again.foreground()
    #expect(again.isEmpty && again.failedMessage == nil, "it's in the conversation")
    #expect(await host.typed.count == 1)
    await eventually("nor is it a draft") { await host.draft("u1") == nil }
}

@MainActor
@Test func aMessageThatNeverArrivedAsTheAppEndedIsBackInTheBox() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    await host.set(answers: false, takes: false)
    box.text = "run the migration"
    box.submit(working: false)
    // On its way, not later: the host would take it then.
    await eventually("the host was asked") { await host.sends == 1 }

    try device.launch()
    await host.set(answers: true, takes: true)
    let again = device.box("u1", on: host)
    await again.open()
    await again.settle()
    #expect(again.text == "run the migration" && again.failedMessage != nil)
    again.submit(working: false)
    await again.settle()
    #expect(await host.typed.map(\.text) == ["run the migration"])
}

@MainActor
@Test func wordsStayWithTheirSessionAndTheirHost() async throws {
    let desk = WordsHost(), studio = WordsHost(), device = try WordsDevice()
    await desk.set(here: false)
    await studio.set(here: false)
    device.box("u1", on: desk).text = "desk, first"
    device.box("u2", on: desk).text = "desk, second"
    device.box("u1", on: studio, origin: "https://studio.example.ts.net").text = "studio, first"
    await aMoment()

    try device.launch()
    #expect(device.box("u1", on: desk).text == "desk, first")
    #expect(device.box("u2", on: desk).text == "desk, second")
    #expect(device.box("u1", on: studio, origin: "https://studio.example.ts.net").text == "studio, first")
    #expect(device.box("u3", on: desk).text.isEmpty)
}

@MainActor
@Test func whatWasSentIsntAWordLeftBehind() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    box.text = "ship it"
    await eventually("a draft first") { await host.draft("u1") == "ship it" }
    box.submit(working: false)
    await box.settle()
    await eventually("the host's draft is cleared") { await host.draft("u1") == nil }

    try device.launch()
    let again = device.box("u1", on: host)
    await again.open()
    #expect(again.isEmpty && again.failedMessage == nil)
}

// New Session's box has no session yet, so no draft on any host: only this device ever had its words.
@MainActor
@Test func newSessionsWordsOutliveTheApp() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("new", on: host)
    box.text = "Rewrite the importer to stream rows"
    box.addSnippet(kind: .quote, body: "p95 is 412 ms")
    await aMoment()

    try device.launch()
    let again = device.box("new", on: host)
    #expect(again.message == "Rewrite the importer to stream rows\n\n> p95 is 412 ms" && again.snippets.map(\.body) == ["p95 is 412 ms"])
    // While it starts a session the box shows them gone; ended then, they're back.
    again.hold(true)
    again.text = ""
    await aMoment()
    try device.launch()
    let third = device.box("new", on: host)
    #expect(third.message == "Rewrite the importer to stream rows\n\n> p95 is 412 ms")
    third.movedOut()
    await aMoment()
    try device.launch()
    #expect(device.box("new", on: host).isEmpty, "they're the session's now")
}

@MainActor
@Test func aNotesBoxAndAReviewsAreNotWrittenDown() async throws {
    let host = WordsHost(), device = try WordsDevice()
    device.box("note:\(UUID().uuidString.lowercased())", on: host, uid: "").text = "a note's own words"
    device.box("reviewer", on: host, uid: "").text = "for the reviewer"
    await aMoment()
    #expect(try UnsentRepository(database: device.app.services.database).all().words.isEmpty)
}

// Both sides have words the other hasn't seen: the newer in the box, the other over it.
@MainActor
@Test(arguments: [true, false])
func aDraftWrittenElsewhereMeanwhileIsntLost(theirsIsNewer: Bool) async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    box.text = "Before you deploy"
    await eventually("on the host") { await host.draft("u1") == "Before you deploy" }
    await host.set(here: false)
    box.text = "Before you deploy, keep the old index"
    await eventually("it was tried") { await host.missed > 0 }
    await host.write("Written on the iPad", in: "u1", device: "iPad", at: .now.addingTimeInterval(theirsIsNewer ? 60 : -60))

    try device.launch()
    let again = device.box("u1", on: host)
    await host.set(here: true)
    await again.open()
    let mine = "Before you deploy, keep the old index", theirs = "Written on the iPad"
    #expect(again.text == (theirsIsNewer ? theirs : mine))
    #expect(again.aside.map(\.words) == [theirsIsNewer ? mine : theirs])
    #expect(again.aside.map(\.device) == [theirsIsNewer ? nil : "iPad"])
    await eventually("the host has what's in the box") { await host.draft("u1") == again.text }
    // Still there after another end, and one tap away; the box's own words then wait in turn.
    try device.launch()
    let third = device.box("u1", on: host)
    await third.open()
    let other = try #require(third.aside.first)
    third.swap(other)
    #expect(third.text == (theirsIsNewer ? mine : theirs))
    #expect(third.aside.map(\.words) == [theirsIsNewer ? theirs : mine])
    third.letGo(try #require(third.aside.first))
    #expect(third.aside.isEmpty)
}

// The host has the message, its answer was lost, and its conversation doesn't say so yet: sent again, it's the same one.
@MainActor
@Test func aMessageThatMayHaveArrivedIsntTypedTwice() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    await host.set(answers: false, tells: false)
    box.text = "run the migration"
    box.submit(working: false)
    await eventually("the host has it") { await host.typed.count == 1 }

    try device.launch()
    await host.set(answers: true)
    let again = device.box("u1", on: host)
    await again.open()
    await again.settle()
    #expect(again.text == "run the migration" && again.failedMessage != nil)
    again.submit(working: false)
    await again.settle()
    #expect(await host.typed.map(\.text) == ["run the migration"], "asked again under its id")
    // Changed, it's another message.
    again.text = "run the migration twice"
    again.submit(working: false)
    await again.settle()
    #expect(await host.typed.map(\.text) == ["run the migration", "run the migration twice"])
    #expect(Set(await host.typed.map(\.id)).count == 2)
}

@MainActor
@Test func whatWasAttachedWhileTheHostIsAwayOutlivesTheApp() async throws {
    let host = WordsHost(), device = try WordsDevice()
    await host.set(here: false)
    let box = device.box("u1", on: host)
    box.text = "look at "
    box.caret = 8
    await box.attach(name: "photo.png", data: Data([1, 2, 3]), image: true)
    #expect(box.attachments.map(\.name) == ["photo.png"], "kept, though it can't go up")
    box.submit(working: false)
    await box.settle()
    await aMoment()

    try device.launch()
    let again = device.box("u1", on: host)
    #expect(again.text == "look at @photo.png " && again.attachments.map(\.token) == ["photo.png"])
    await host.set(here: true)
    await again.open()
    again.submit(working: false)
    await again.settle()
    #expect(await host.uploads == ["photo.png"])
    let typed = await host.typed.map(\.text)
    #expect(typed == ["look at /home/me/.local/state/ah/uploads/1-photo.png "], "its path where its chip was")
    await device.app.outbox.unsent.written()
    let folder = device.directory.appendingPathComponent("unsent")
    #expect(try FileManager.default.contentsOfDirectory(atPath: folder.path).isEmpty, "the host has it: no copy stays here")
    #expect(try UnsentRepository(database: device.app.services.database).all().words.allSatisfy(\.isEmpty))
}

// Emptied while the host was away: what it still has isn't a draft any more.
@MainActor
@Test func aBoxEmptiedWhileTheHostIsAwayStaysEmpty() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    box.text = "never mind"
    await eventually("on the host") { await host.draft("u1") != nil }
    await host.set(here: false)
    box.text = ""
    await aMoment()

    try device.launch()
    await host.set(here: true)
    let again = device.box("u1", on: host)
    await again.open()
    #expect(again.isEmpty && again.aside.isEmpty)
    await eventually("the host is told") { await host.draft("u1") == nil }
}

@MainActor
@Test func leavingAHostTakesItsWordsAndPairingAgainKeepsThem() async throws {
    let host = WordsHost(), device = try WordsDevice()
    await host.set(here: false)
    let desk = "https://desk.example.ts.net", studio = "https://studio.example.ts.net"
    for origin in [desk, studio] {
        try device.app.services.accounts.save(Account(origin: origin, hostname: origin, deviceId: "d", label: "iPhone", enrolledAt: 0, lastUsedAt: 0))
    }
    try device.launch()
    let box = device.box("u1", on: host, origin: desk)
    box.text = "for the desk"
    device.box("u1", on: host, origin: studio).text = "for the studio"
    #expect(device.app.unsentWarning(desk) == "A message you wrote and haven’t sent is deleted too.")
    await device.app.removeLocally(try #require(device.app.accounts.first { $0.origin == desk }))
    #expect(device.app.unsentWarning(desk) == nil)
    box.text = "typed as it closes"
    await device.app.pairAgain(try #require(device.app.accounts.first { $0.origin == studio }))
    await aMoment()

    try device.launch()
    #expect(device.box("u1", on: host, origin: desk).isEmpty, "gone with the host")
    #expect(device.box("u1", on: host, origin: studio).text == "for the studio", "it's coming back")
}

// A save that fails isn't typing: words from before another device's stay the older ones.
@MainActor
@Test func aSaveThatFailsDoesntMakeOldWordsNew() async throws {
    let host = WordsHost(), device = try WordsDevice()
    await host.set(here: false)
    let box = device.box("u1", on: host)
    box.text = "typed first"
    // After the typing and before the save that fails sets out (20 ms later).
    await host.write("Written on the iPad", in: "u1", device: "iPad", at: .now.addingTimeInterval(0.01))
    try await Task.sleep(for: .milliseconds(300))

    try device.launch()
    let again = device.box("u1", on: host)
    await host.set(here: true)
    await again.open()
    #expect(again.text == "Written on the iPad" && again.aside.map(\.words) == ["typed first"])
}

// The host remembers a session's last 64 ids: a 65th message later it can't say, but its conversation can.
@MainActor
@Test func aMessageIsFoundBehindMoreThanTheHostRemembers() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    await host.set(answers: false)
    box.text = "run the migration"
    box.submit(working: false)
    await eventually("the host has it") { await host.typed.count == 1 }
    await host.hear(300, in: "u1")

    try device.launch()
    await host.set(answers: true)
    let again = device.box("u1", on: host)
    await again.open()
    await again.settle()
    #expect(again.isEmpty && again.failures.isEmpty)
    #expect(await host.typed.count { $0.text == "run the migration" } == 1)
}

// Nobody can say: it's told so, and nothing goes until it's pressed.
@MainActor
@Test func aMessageNobodyCanTellOfWaitsAndSaysSo() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    await host.set(answers: false, tells: false)
    box.text = "ok, do it"
    box.submit(working: false)
    await eventually("the host has it") { await host.typed.count == 1 }
    await host.hear(70, in: "u1")

    try device.launch()
    await host.set(answers: true)
    let again = device.box("u1", on: host)
    await again.open()
    await again.foreground()
    await again.settle()
    #expect(again.failures.map(\.asked) == [true], "it may have been sent")
    #expect(await host.typed.count { $0.text == "ok, do it" } == 1, "not sent again by itself")
    // Its conversation can say by the time it's pressed: still not twice.
    await host.set(tells: true)
    again.submit(working: false)
    await again.settle()
    #expect(await host.typed.count { $0.text == "ok, do it" } == 1)
    #expect(again.isEmpty && again.failures.isEmpty)
}

// Never out of the device, or refused: it wasn't sent, and that's what it says.
@MainActor
@Test(arguments: [true, false])
func aMessageThatSurelyDidntGoSaysSo(offline: Bool) async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    await host.set(here: !offline)
    await host.refuse(true)
    box.text = "ok, do it"
    box.submit(working: false)
    await box.settle()
    #expect(box.failures.map(\.asked) == [false])

    try device.launch()
    await host.refuse(false)
    await host.set(here: true)
    let again = device.box("u1", on: host)
    await again.open()
    await again.foreground()
    await again.settle()
    #expect(again.text == "ok, do it" && again.failures.map(\.asked) == [false])
    #expect(await host.typed.isEmpty, "however long ago, it waits to be pressed")
}

// "2" to a question on screen is an answer to that question and to no other: it isn't kept.
@MainActor
@Test func aChoiceThatCouldntGoIsntKept() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    box.choosing = { $0 == "2" }
    await host.set(here: false)
    box.text = "2"
    box.submit(working: false)
    await box.settle()
    #expect(box.failures.isEmpty && box.isEmpty)
    #expect(box.takeEvents().contains { if case .failed = $0 { true } else { false } }, "it says it didn't go")
    await box.background()

    try device.launch()
    let again = device.box("u1", on: host)
    #expect(again.isEmpty && again.failures.isEmpty && device.app.outbox.unsent.count(origin: "https://desk.example.ts.net") == 0)
}

@Test func aKeyPicksARowAsTheHostTakesIt() throws {
    let ask = try JSONDecoder().decode(AskDTO.self, from: Data(#"{"kind":"command","text":"Run it?","options":[{"key":"1","label":"Yes"},{"key":"n","label":"No"},{"key":"nav:2","label":"Other"}]}"#.utf8))
    #expect(ask.picks("1") && ask.picks(" N ") && ask.picks("3"))
    #expect(!ask.picks("2") && !ask.picks("yes") && !ask.picks("12") && !ask.picks(""))
}

// Moved to another machine, a session has its uid there.
@MainActor
@Test func wordsFollowTheirSessionToAnotherMachine() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    await host.set(here: false)
    box.text = "first"
    box.submit(working: false)
    await box.settle()
    await box.background()

    try device.launch()
    let there = device.box("studio/u1", on: host, uid: "u1")
    #expect(there.text == "first" && there.failures.count == 1)
    let other = device.box("studio/u2", on: host, uid: "u2")
    #expect(other.isEmpty && other.failures.isEmpty)
}

@MainActor
@Test func aMessageThatDidntGoIsTakenBackToEdit() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    await host.set(here: false)
    for text in ["one", "two"] {
        box.text = text
        box.submit(working: false)
        await box.settle()
    }
    box.text = "being written"
    #expect(box.failures.map(\.words) == ["one", "two"], "in the order they were sent")
    box.edit(try #require(box.failures.last))
    #expect(box.text == "two" && box.failures.map(\.words) == ["one"] && box.aside.map(\.words) == ["being written"])
    await box.background()

    try device.launch()
    let again = device.box("u1", on: host)
    #expect(again.text == "two" && again.failures.map(\.words) == ["one"] && again.aside.map(\.words) == ["being written"])
}

@MainActor
@Test func aDeviceWithoutRoomSaysSoOnce() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    await host.set(here: false)
    try device.app.services.database.pool.close()
    for text in ["a", "ab", "abc"] {
        box.text = text
        await device.app.outbox.unsent.written()
    }
    await eventually("it's said") { !device.app.outbox.unsent.isKept }
    box.text = "abcd"
    await device.app.outbox.unsent.written()
    let said = box.takeEvents().filter { if case .notice = $0 { true } else { false } }
    #expect(said.count == 1, "\(said)")
}

@MainActor
@Test func everyMessageHasAnIDOfItsOwn() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    for text in ["one", "two"] {
        box.text = text
        box.submit(working: false)
        await box.settle()
    }
    // What isn't a box's: a widget's reply, a comment, a shortcut.
    _ = try await box.api.send("u1", text: "three")
    let ids = await host.typed.compactMap(\.id)
    #expect(ids.count == 3 && Set(ids).count == 3 && ids.allSatisfy { $0.count <= 40 })
}

// The host said "queued" and was gone before it had written that down.
@MainActor
@Test func aMessageTheHostAnsweredForIsKeptUntilItShows() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    await host.queue(true)
    box.text = "run the migration"
    box.submit(working: true)
    await box.settle()
    await host.restart()
    await device.app.outbox.unsent.written()
    #expect(box.isEmpty && box.failures.isEmpty)
    #expect(device.app.outbox.unsent.count(origin: "https://desk.example.ts.net") == 0, "the host answered: nothing to warn of")

    try device.launch()
    let again = device.box("u1", on: host)
    await again.open()
    await again.settle()
    #expect(again.failures.map(\.words) == ["run the migration"] && again.failures.map(\.asked) == [true])
    // In its queue now: let go, with no press.
    again.submit(working: true)
    await again.settle()
    await eventually("seen there") { device.app.outbox.unsent.isEmpty }
    #expect(again.isEmpty && again.failures.isEmpty)
}

@MainActor
@Test(arguments: [true, false])
func nothingIsSwappedUnderTheCaret(saved: Bool) async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    await host.set(here: saved)
    box.text = "Mine, half written"
    await eventually("it was tried") { saved ? box.drafts.has("Mine, half written") : await host.missed > 0 }
    await host.write("Newer, from the iPad", in: "u1", device: "iPad", at: .now.addingTimeInterval(5))
    await host.set(here: true)
    box.hasCaret = true
    await box.foreground()
    #expect(box.text == "Mine, half written")
    #expect(box.aside.map(\.words) == ["Newer, from the iPad"])
    #expect(box.aside.map(\.device) == ["iPad"])
    await box.foreground()
    #expect(box.text == "Mine, half written" && box.aside.count == 1, "nor the next time")
}

// Its photo went up, but the session asked something meanwhile: it isn't the answer to that.
@MainActor
@Test(arguments: [true, false])
func aMessageThatWaitedForItsPhotoIsntAnAnswer(asks: Bool) async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    var asked: String?
    box.asking = { asked }
    await host.hold(true)
    let up = Task { await box.attach(name: "photo.png", data: Data([1, 2, 3]), image: true) }
    defer { up.cancel() }
    await eventually("it goes up") { await host.uploading == 1 }
    box.text = box.text + "look at this"
    box.submit(working: false)
    await aMoment()
    if asks { asked = "a1" }
    await host.hold(false)
    await box.settle()
    #expect(await host.typed.count == (asks ? 0 : 1))
    #expect(box.failures.map(\.asked) == (asks ? [false] : []))
}

// Written from an alert or a shortcut, with no box to go back to.
@MainActor
@Test func aReplyFromOutsideABoxIsKeptToo() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let api = device.box("u9", on: host).api
    await host.set(here: false)
    await #expect(throws: (any Error).self) { try await device.app.outbox.send("on my way", key: "u1", uid: "u1", api: api) }
    await #expect(throws: (any Error).self) { try await device.app.outbox.send("2", key: "u1", uid: "u1", api: api, keeps: false) }
    await device.app.outbox.unsent.written()

    try device.launch()
    let box = device.box("u1", on: host)
    #expect(box.text == "on my way" && box.failures.map(\.words) == ["on my way"])
}

@MainActor
@Test func wordsOfASessionThatsGoneAreStillReadable() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let origin = "https://desk.example.ts.net"
    let box = device.box("u1", on: host), other = device.box("u2", on: host)
    await host.set(here: false)
    box.text = "a failed one"
    box.submit(working: false)
    await box.settle()
    other.text = "half a thought"
    await box.background()

    try device.launch()
    let unsent = device.app.outbox.unsent
    #expect(Set(unsent.everything(origin: origin).map(\.words)) == ["a failed one", "half a thought"], "each once")
    #expect(unsent.everything(origin: origin).count == unsent.count(origin: origin))
    // One of them open in a window: its box is emptied with it.
    let open = device.box("u2", on: host)
    for words in unsent.everything(origin: origin) { unsent.delete(words) }
    #expect(unsent.everything(origin: origin).isEmpty && open.isEmpty)
    await unsent.written()
    try device.launch()
    #expect(device.app.outbox.unsent.count(origin: origin) == 0)
}

// Emptied, or put back as it was, while a save is on its way: the box differs from what the host is getting, not from
// what it had.
@MainActor
@Test(arguments: ["", "never"])
func aBoxPutBackWhileItsSavedIsPutBackOnTheHost(to first: String) async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    if !first.isEmpty {
        box.text = first
        await eventually("the host has it, and the box knows") { await host.draft("u1") == first && box.drafts.has(first) }
    }
    await host.holdSaves(true)
    box.text = "never mind"
    await eventually("the host has it") { await host.draft("u1") == "never mind" }
    box.text = first
    #expect(!box.drafts.has(first))
    await host.holdSaves(false)
    await eventually("and what was put back") { await (host.draft("u1") ?? "") == first && box.drafts.has(first) }
    #expect(device.app.outbox.unsent.isEmpty)
}

// Emptied with the host there: it answers that there's no draft, which is no failure.
@MainActor
@Test func aBoxEmptiedLeavesNothingBehind() async throws {
    let host = WordsHost(), device = try WordsDevice()
    let box = device.box("u1", on: host)
    box.text = "never mind"
    await eventually("the host has it") { await host.draft("u1") == "never mind" }
    box.text = ""
    await eventually("nor the host") { await host.draft("u1") == nil }
    await box.background()
    #expect(device.app.outbox.unsent.isEmpty && box.drafts.has(""))
}
