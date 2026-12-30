import Foundation
import Observation
#if canImport(ImageIO)
import ImageIO
#endif

/// Messages sent from this device, shown before the server has them (`apps/server/web/outbox.ts`).
/// The composer adds one the moment you send; the transcript draws it as your bubble (or the
/// queue tray as a queued row) until the real thing arrives. A failed send takes it back.
/// Shared by every window, so a pane anywhere shows what any composer sent.
@MainActor
@Observable
final class Outbox {
    struct Item: Equatable, Identifiable, Sendable {
        enum State: String, Sendable {
            /// The request is in flight.
            case sending
            /// Typed into the agent; waiting for its transcript to show it.
            case sent
            /// Held until the agent is free.
            case queued
        }
        let id: Int
        let key: String
        /// The message as it goes (its attachments' paths and your words): while it waits on
        /// an upload, the paths so far.
        var text: String
        /// Seconds since the epoch.
        let at: Double
        var state: State
        /// When the server answered; a queue fetch that started later has the real row.
        var confirmedAt: Double?
        var queueID: String?
        /// The uploads it waits on before it goes (see `uploads`); none once they're up.
        var waitingOn: [Int] = []
        /// Held by the host (its queue item's id) only until a just-started agent is up: it's
        /// sent as far as you're concerned, and goes in on its own.
        var heldAs: String?
        /// The id it's sent under (`UnsentWords.id`).
        var message: String?
    }

    /// The words this device's boxes have that their hosts don't, messages that couldn't go among them.
    let unsent: UnsentStore

    init(unsent: UnsentStore? = nil) { self.unsent = unsent ?? UnsentStore() }

    private(set) var items: [Item] = []
    private var nextID = 0
    var now: () -> Double = { Date().timeIntervalSince1970 }

    /// Every attachment's upload under way, by id, and how much of it has gone up (0 to 1).
    /// Here, not in a composer: a message sent before its photo is up still goes once it is,
    /// whichever session or screen you've gone to meanwhile.
    private(set) var uploads: [Int: Double] = [:]
    private var nextUpload = 0

    /// Asked for while a message here is under way (by its id), so it can finish with the app
    /// put away and say how it's going outside it: returns what to call once it's done. (The
    /// app's layer sets it; none in tests.)
    var keepAlive: (@MainActor (Int) -> (@MainActor () -> Void))?
    /// The same for an attachment uploading before anything's sent (named for iOS): one
    /// switched away from mid-upload was suspended, failed, and its tile went.
    var keepUploading: (@MainActor (String) -> (@MainActor () -> Void))?

    func add(key: String, text: String, state: Item.State, waitingOn: [Int] = [], message: String? = nil, at: Double? = nil) -> Int {
        nextID += 1
        let item = Item(id: nextID, key: key, text: text, at: at ?? now(), state: state, waitingOn: waitingOn, message: message)
        items.append(item)
        if state == .queued { join(item) }
        return nextID
    }

    /// Your newest message to join a queue, for a moment: the queue says so also where it's folded or has no room.
    private(set) var joined: Item?
    /// How long that moment is, from the press and again from the host's word.
    @ObservationIgnored var namesJoinedFor: Duration = .seconds(4)

    private func join(_ item: Item) {
        joined = item
        Task { [weak self, namesJoinedFor] in
            try? await Task.sleep(for: namesJoinedFor)
            if self?.joined == item { self?.joined = nil }
        }
    }

    /// Its uploads are up: the message as it goes now.
    func ready(_ id: Int, text: String) {
        guard let i = items.firstIndex(where: { $0.id == id }) else { return }
        items[i].text = text
        items[i].waitingOn = []
    }

    func beginUpload() -> Int {
        nextUpload += 1
        uploads[nextUpload] = 0
        return nextUpload
    }

    /// In steps of a percent at least: every packet would have drawn its bar again.
    func progressed(_ upload: Int, _ fraction: Double) {
        guard let was = uploads[upload], fraction >= 1 || fraction - was >= 0.01 else { return }
        uploads[upload] = min(1, fraction)
    }

    func endUpload(_ upload: Int) { uploads[upload] = nil }

    /// How far a message's uploads have got together, or nil when it waits on none.
    func progress(_ item: Item) -> Double? {
        guard !item.waitingOn.isEmpty else { return nil }
        let each = item.waitingOn.map { uploads[$0] ?? 1 }
        return each.reduce(0, +) / Double(each.count)
    }

    func update(_ id: Int, state: Item.State, confirmedAt: Double?, heldAs: String? = nil, queueID: String? = nil) {
        guard let i = items.firstIndex(where: { $0.id == id }) else { return }
        items[i].state = state
        items[i].confirmedAt = confirmedAt
        items[i].heldAs = heldAs
        items[i].queueID = queueID
        if state == .queued { join(items[i]) } else if joined?.id == id { joined = nil }
    }

    /// The host says it has it. Kept until it's seen there: one that ends just after saying so may not have written it down.
    func took(_ message: UnsentWords, _ result: SendResult, shell: Bool, api: APIClient, uid: String) {
        // What no conversation shows as it was sent (a command, a picture's path, a shell's line): typed in, it's there.
        let shows = !shell && message.files.isEmpty && !message.text.hasPrefix("/")
        guard result.outcome == .queued || shows else {
            unsent.remove([message.id])
            return
        }
        var message = message
        message.answered = true
        unsent.put(message, owner: self)
        Task { [unsent, seenAfter, lookAgainAfter] in
            try? await Task.sleep(for: seenAfter)
            guard await ComposerModel.landed(message, api: api, uid: uid, apart: lookAgainAfter) != nil else { return }
            unsent.remove([message.id])
        }
    }

    /// Whether the same words went to its session just before, so close that a clock a little off leaves open whose they are.
    func isTwin(_ message: UnsentWords) -> Bool {
        let now = Date().timeIntervalSince1970
        lately.removeAll { $0.at < now - 20 }
        defer { if !lately.contains(where: { $0.id == message.id }) { lately.append((message.id, message.origin + message.key, message.text, now)) } }
        return lately.contains { $0.id != message.id && $0.session == message.origin + message.key && Self.sameText($0.text, message.text) }
    }
    @ObservationIgnored private var lately: [(id: String, session: String, text: String, at: Double)] = []

    /// How long after its answer a message is looked for: past what a host needs to write it down.
    @ObservationIgnored var seenAfter: Duration = .seconds(1)
    /// Not found, it's looked for again after this long: a turn takes a moment to be written.
    @ObservationIgnored var lookAgainAfter: Duration = .seconds(2)

    /// Sends a message written outside a box (an alert's reply, a shortcut, a new session's first). Kept as a box's is, and
    /// over its session's box if it doesn't go. `keeps` false: an answer to what's asked now, and to nothing else. `prompt`: the
    /// request its writer saw.
    func send(_ text: String, key: String, uid: String, api: APIClient, keeps: Bool = true, prompt: String? = nil) async throws -> SendResult {
        guard keeps else { return try await api.send(uid, text: text, prompt: prompt) }
        var message = UnsentWords(id: MessageID.new(), origin: api.origin.absoluteString, key: key, kind: .sending)
        message.words = text
        message.text = text
        message.place = api.scope
        message.asked = true
        if isTwin(message) { message.twin = true }
        unsent.put(message, owner: self)
        await unsent.written()
        do {
            let result = try await api.send(uid, text: text, id: message.id, prompt: prompt)
            took(message, result, shell: false, api: api, uid: uid)
            return result
        } catch {
            message.kind = .failed
            message.asked = ComposerModel.mayHaveArrived(error, before: false)
            message.reason = APIError.wrap(error).message
            unsent.put(message)
            await unsent.written()
            throw error
        }
    }

    func remove(_ ids: [Int]) {
        guard !ids.isEmpty else { return }
        let drop = Set(ids)
        items.removeAll { drop.contains($0.id) }
        if let joined, drop.contains(joined.id) { self.joined = nil }
    }

    func items(for key: String) -> [Item] { items.filter { $0.key == key } }

    /// The same message, as a transcript may have written it: whitespace reflowed, and past
    /// that, its letters and digits alone (a paste's wrapper, invisible joiners and punctuation
    /// an input box changed left out).
    static func sameText(_ a: String, _ b: String) -> Bool {
        func squash(_ s: String) -> String { seen(s).split(whereSeparator: \.isWhitespace).joined(separator: " ") }
        if squash(a) == squash(b) { return true }
        let x = letters(a)
        return !x.isEmpty && x == letters(b)
    }

    /// Without what nobody sees: characters from copied text (a word joiner, a zero-width space)
    /// that an agent leaves out of its transcript, and what stands for something a paste left
    /// behind. As the host matches them (`squash`, `apps/server/server/feed/landed.ts`).
    private static func seen(_ s: String) -> String {
        String(String.UnicodeScalarView(s.unicodeScalars.filter { c in
            if c.properties.isWhitespace { return true }
            let kind = c.properties.generalCategory
            return kind != .format && kind != .control && c != "\u{FFFC}"
        }))
    }

    private static func letters(_ s: String) -> String {
        let unwrapped = s.replacingOccurrences(of: #"</?pasted_content\b[^>]*>"#, with: "", options: .regularExpression)
        return String(String.UnicodeScalarView(unwrapped.unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) })).lowercased()
    }

    /// Sent bubbles leave once the transcript shows a user turn with the same text from
    /// around then (an older identical message isn't this one), or after 30 seconds. One still
    /// sending leaves too when the transcript has it: it landed, and waiting for the request to
    /// answer drew the message twice until the next update. Each turn answers for one bubble.
    ///
    /// One the host has taken (sent) also leaves for a turn of yours that came after it and
    /// matches nothing here by its words: an agent can write what it was given its own way (a
    /// paste wrapped and kept whole, a picture as a placeholder), and the bubble stayed beside
    /// its own turn, the message drawn twice, for the half minute. Oldest bubble first.
    func retireSent(key: String, userTurns: [(at: Double, text: String)]) {
        var shown: [String] = []
        defer { if !shown.isEmpty { unsent.remove(shown) } }
        let t = now()
        let mine = items.filter { $0.key == key && ($0.state == .sent || $0.state == .sending) }.sorted { $0.at < $1.at }
        var done = Set<Int>()
        var answered = Set<Int>()
        for item in mine {
            if item.state == .sent, t - item.at > 30 {
                done.insert(item.id)
                continue
            }
            if let i = userTurns.indices.first(where: { !answered.contains($0) && (userTurns[$0].at == 0 || userTurns[$0].at >= item.at - 10) && Outbox.sameText(userTurns[$0].text, item.text) }) {
                answered.insert(i)
                done.insert(item.id)
                if let message = item.message, unsent[message]?.answered == true { shown.append(message) }
            }
        }
        // By order, only for a turn after it was sent (a couple of seconds' clock between the
        // device and the host): the turn of the message before it, sent a moment earlier,
        // isn't this one's.
        for item in mine where item.state == .sent && !done.contains(item.id) {
            if let i = userTurns.indices.first(where: { !answered.contains($0) && userTurns[$0].at >= item.at - 2 && !matchedElsewhere(userTurns[$0], key: key) }) {
                answered.insert(i)
                done.insert(item.id)
            }
        }
        remove(Array(done))
    }

    /// A turn whose words are another message still on its way here (it's that one's).
    private func matchedElsewhere(_ turn: (at: Double, text: String), key: String) -> Bool {
        items.contains { $0.key == key && $0.state == .queued && Outbox.sameText(turn.text, $0.text) }
    }

    /// Queued copies leave once a queue fetch that began after the server confirmed them returns.
    func retireQueued(key: String, fetchStarted: Double) {
        // `joined` stays: it's in the queue now.
        let listed = items.filter { $0.key == key && $0.state == .queued && ($0.confirmedAt ?? .infinity) <= fetchStarted }.map(\.id)
        if !listed.isEmpty { items.removeAll { listed.contains($0.id) } }
    }

    /// Something of ours is still landing: a new message should show as queued too.
    func isLanding(key: String) -> Bool {
        let t = now()
        return items.contains { $0.key == key && ($0.state == .queued || (t - $0.at < 5 && ($0.state == .sending || $0.state == .sent))) }
    }
}

/// Keeps a composer's unsent text on the host (`apps/server/web/useDraftSync.ts`), so a message
/// started on one device is on the next. The host's copy only fills a box nobody typed in
/// since the last sync: what's typed here wins. When both have words the other hasn't seen, the
/// newer is in the box and the other is set aside, never lost.
@MainActor
@Observable
final class DraftSync {
    private let api: APIClient
    let uid: String
    private let debounce: Duration
    /// The text last saved to or loaded from the host.
    private(set) var synced = ""
    /// The last text a save set out with, until the host says it has it: it may, and is then this box's own, older.
    private(set) var tried: String?
    /// Typed and not on the host yet, a save that failed included.
    private var pending: String?
    /// When it was typed.
    private var editedAt = Date().timeIntervalSince1970
    /// What the host has may be another device's: this box hasn't read it yet, or the host wasn't there for a while (a save
    /// failed), or its state lists a newer one. It's read before it's written over.
    private var unsure = true
    /// When the newest draft read or saved here was saved there.
    private var seen = 0.0
    /// One such read at a time, and what it does with it.
    private var meeting: Task<String?, Never>?
    /// When the draft the host's state lists was saved there (`DraftPreview.at`): newer than any read or saved here, it's
    /// another device's.
    @ObservationIgnored var listed: @MainActor () -> Double? = { nil }
    /// What it has of the box changed (`synced`, `tried`): the box writes that down.
    @ObservationIgnored var changed: @MainActor () -> Void = {}
    /// Another device's draft gives way to this box's words, or (nil) this box's words to it: keep it, on disk when this returns.
    @ObservationIgnored var setAside: @MainActor (Draft?) async -> Void = { _ in }
    /// The caret is in the box: nothing in it is swapped under it, and newer words from elsewhere are set aside instead.
    @ObservationIgnored var hasCaret = false
    /// The chips that go with it (`draftParts`).
    private var pendingParts: [DraftPart]?
    /// The chips of the draft last taken from the host, for the box to put back over its words.
    private(set) var pulledParts: [DraftPart]?
    /// The host keeps a draft's chips (`draftParts`): an older one is sent the text alone.
    @ObservationIgnored var sendsParts: @MainActor () -> Bool = { false }
    private var timer: Task<Void, Never>?
    /// The save going out: each waits for the one before, so a late PUT of a message can't
    /// land after the clear that sent it (the box then filled with it again on the next open).
    private var saving: Task<Void, Never>?
    /// The device a pulled draft came from ("Continued from iPhone"), when it's another one.
    private(set) var from: String?
    /// What's said over the box of words this device didn't write.
    var line: String? { from.map { $0 == MessageFrom.senderUnknown ? "\($0) · read it before you send" : "Continued from \($0)" } }

    init(api: APIClient, uid: String, debounce: Duration = .milliseconds(700)) {
        self.api = api
        self.uid = uid
        self.debounce = debounce
    }

    /// As the box was when it was last written down.
    func resume(_ text: String, parts: [DraftPart]?, synced: String, tried: String?, at: Double) {
        self.synced = synced
        self.tried = tried
        guard text != synced || tried != nil else { return }
        pending = text
        pendingParts = parts
        editedAt = at
    }

    /// The host has `text` as this box's draft.
    func has(_ text: String) -> Bool { pending == nil && tried == nil && text == synced }

    /// On open and on returning to the foreground. Returns the text to show, or nil to keep the box as is.
    func pull(current here: String) async -> String? {
        if pending != nil { return await meet(here: here) }
        let asked = editedAt
        // A failed read changes nothing; no draft at all (sent or cleared elsewhere) is adopted as "".
        guard case .success(let draft) = await read() else { return nil }
        // Typed in meanwhile, and maybe saved already: what was read isn't dropped, nor put under the caret.
        if pending != nil { return await meet(here: nil) }
        guard editedAt == asked else { return nil }
        unsure = false
        if hasCaret, pending == nil, !here.isEmpty {
            guard let draft, draft.client != api.device.client, draft.text != here, draft.text != synced else { return nil }
            if !Self.holds(here, draft.text) { await setAside(draft) }
            // Seen. The box's words go to the host with the next one typed.
            synced = draft.text
            changed()
            return nil
        }
        return adopt(draft, current: here)
    }

    private func read() async -> Result<Draft?, any Error> {
        // As the state is now: one that lands while this is on its way hasn't been read by it.
        let known = listed() ?? 0
        do {
            let draft = try await api.draft(uid)
            seen = max(seen, known, draft?.at ?? 0)
            return .success(draft)
        } catch { return .failure(error) }
    }

    /// Words here the host hasn't got, and maybe words there this box hasn't seen. Its own older draft just gives way.
    /// Another's: the newer of the two is in the box, and the other is set aside first. `here`: what's in a box being opened,
    /// which may be given the host's (returned then); nil while it's typed in.
    private func meet(here: String?) async -> String? {
        while let meeting {
            _ = await meeting.value
            // It saw to these words too. Lost on its way, it says nothing of the host now.
            if !unsure { return nil }
        }
        let task = Task {
            defer { meeting = nil }
            return await self.met(here: here)
        }
        meeting = task
        return await task.value
    }

    private func met(here: String?) async -> String? {
        timer?.cancel()
        timer = nil
        _ = await saving?.value
        let asked = editedAt
        guard case .success(let draft) = await read() else { return nil }
        guard let mine = pending else { return here.flatMap { adopt(draft, current: $0) } }
        let theirs = draft?.text ?? ""
        if let draft, !theirs.isEmpty, theirs != synced, theirs != tried, !Self.holds(mine, theirs) {
            let blank = mine.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            if here != nil, blank || (!hasCaret && editedAt == asked && draft.at / 1000 > editedAt) {
                if !blank { await setAside(nil) }
                // Typed in while that was written: this box's are the newer after all.
                if editedAt == asked {
                    pending = nil
                    pendingParts = nil
                    unsure = false
                    synced = theirs
                    tried = nil
                    pulledParts = draft.parts
                    from = draft.device != api.device.name ? draft.device : nil
                    return theirs
                }
            }
            await setAside(draft)
        }
        unsure = false
        await put()
        return nil
    }

    /// Whether `words` go on from all of the other's, to its last word: "not now" isn't "no" with more behind it.
    nonisolated static func holds(_ words: String, _ other: String) -> Bool {
        guard words.hasPrefix(other) else { return false }
        guard let last = other.last, let next = words.dropFirst(other.count).first else { return true }
        return !(last.isLetter || last.isNumber) || !(next.isLetter || next.isNumber)
    }

    /// The host keeps nothing for this box. It can't be asked: false. Not through `read`: what's there hasn't been
    /// seen here by this, and is still to be read before anything is written over it.
    func nothingThere() async -> Bool {
        await flush()
        do { return try await api.draft(uid)?.text.isEmpty ?? true } catch { return false }
    }

    /// Applies a fetched draft (testable without the network).
    func adopt(_ draft: Draft?, current here: String) -> String? {
        guard pending == nil, here == synced else { return nil }
        // No draft there: sent or cleared elsewhere, and an untouched box follows. One this
        // device saved is its own echo, except into a box opened afresh (the session left
        // and come back to): there it's what you'd typed, and an empty box lost it.
        let fresh = synced.isEmpty && here.isEmpty
        let there: String? = draft == nil ? "" : (draft!.client == api.device.client && !fresh ? nil : draft!.text)
        guard let there, there != here else { return nil }
        synced = there
        tried = nil
        pulledParts = draft?.parts
        from = draft.flatMap { draft in
            switch draft.by?.kind {
            // An older host says a device's name and no more.
            case nil: draft.device != api.device.name ? draft.device : nil
            // Another of yours may go by this one's name.
            case "you": draft.by?.here == true ? nil : draft.device
            // Also a kind this app doesn't know yet: the device it names is only a claim.
            default: MessageFrom.senderUnknown
            }
        }
        return there
    }

    /// The text changed here: save shortly after typing stops. `parts`: the chips the text
    /// begins with.
    func edited(_ text: String, parts: [DraftPart]? = nil) {
        if has(text) { return }
        if text != synced { from = nil }
        pending = text
        pendingParts = parts
        editedAt = Date().timeIntervalSince1970
        timer?.cancel()
        timer = Task { [weak self, debounce] in
            try? await Task.sleep(for: debounce)
            guard !Task.isCancelled else { return }
            // Not flush(): that cancels the timer, which is this task, and the save with it.
            self?.timer = nil
            await self?.save()
        }
    }

    /// Sent or cleared: tell the host now, not after the debounce.
    func saveNow(_ text: String) async {
        pending = text
        pendingParts = nil
        editedAt = Date().timeIntervalSince1970
        await flush()
    }

    /// Going to the background: what was typed is saved before it's picked up elsewhere.
    func flush() async {
        timer?.cancel()
        timer = nil
        await save()
        // One already on its way counts too: the app may be stopped once this returns.
        _ = await saving?.value
    }

    private func save() async {
        if let listed = listed(), listed > seen { unsure = true }
        if unsure, pending != nil {
            _ = await meet(here: nil)
            guard !unsure else { return }
        }
        await put()
    }

    private func put() async {
        guard let text = pending else { return }
        let parts = sendsParts() ? pendingParts : nil
        pending = nil
        tried = text
        changed()
        let previous = saving
        let put = Task { [api, uid] in
            _ = await previous?.value
            // Noted in here: whoever waits for this save finds it noted.
            defer { changed() }
            do {
                // An empty one saved answers with no draft: that's no failure.
                let saved = try await api.saveDraft(uid, text: text, parts: parts)
                seen = max(seen, saved?.at ?? 0)
                synced = text
                if tried == text { tried = nil }
            } catch {
                unsure = true
                // Not on the host: still typed here, so the host's older copy (or none) isn't taken
                // for its echo and put over it, and the next save tries again.
                if pending == nil { pending = text }
            }
        }
        saving = put
        await put.value
    }
}

/// A session's queued follow-ups (`apps/server/web/QueueTray.tsx`): send now (steer), edit,
/// cancel, cancel all, reorder. Polled while anything is queued; mid-drag the rows stay put.
/// Above them, from a host that says (`unsent` 1), what was typed in and never reached the
/// agent: send again (steer), edit, or let go (cancel).
@MainActor
@Observable
final class QueueModel {
    private let api: APIClient
    private let outbox: Outbox
    let uid: String
    let key: String
    /// The queue as the host lists it.
    private(set) var listed: [QueueItem] = []
    /// What was typed in and the agent never took, oldest first; never among `listed`, whose
    /// positions are the queue's own.
    private(set) var unsent: [QueueItem] = []
    private let hostShowsUnsent: () -> Bool
    /// The host starts an exited agent again on Resume (`resumeInPlace`).
    private let hostResumesInPlace: () -> Bool
    /// Send Now met a session whose agent has exited (`agent_gone`), on a host that can bring it
    /// back: the tray offers Resume beside why it couldn't send.
    private(set) var offersResume = false
    /// Send Now met a prompt in its terminal that no card shows (`answer_in_terminal`): the
    /// tray offers its terminal beside why it couldn't send.
    private(set) var offersTerminal = false
    /// The queue as shown, in the order it goes in: yours, and what the host typed for another
    /// session or about one (`from`), which keeps its place but isn't yours to edit or move. Less
    /// a message waiting only for a just-started agent to be up, which shows as your message in
    /// the conversation (it goes in on its own), and less any other that shows there: the host lists
    /// one under the id it was sent with, before its answer is here.
    var items: [QueueItem] {
        let held = Set(outbox.items(for: key).flatMap { [$0.heldAs, $0.state == .queued ? nil : $0.message] }.compactMap(\.self))
        return held.isEmpty ? listed : listed.filter { !held.contains($0.id) }
    }
    /// Whether everything queued is another session's: the tray's line says so.
    var onlyTheirs: Bool { !items.isEmpty && items.allSatisfy { $0.from != nil } }
    /// Being sent now (a steer can take seconds): a second press goes to the next row.
    private(set) var sending: Set<String> = []
    var isDragging = false
    /// Every queued message in the tray, not only the next two: kept here, with the session, so
    /// going to another session and back (or changing the model) leaves the tray as it was.
    var expanded = false
    /// What went wrong: the last thing you did to the queue ("Couldn’t send it now: …"), kept
    /// until your next one, or else the last read of it. A reload clears only its own: the one
    /// right after a failed Send Now cleared why it failed, and the tap looked like nothing.
    var error: String? { failed ?? unreadable }
    private var failed: String?
    private var unreadable: String?
    private var poll: Task<Void, Never>?

    init(api: APIClient, outbox: Outbox, uid: String, key: String, hostShowsUnsent: @escaping () -> Bool = { false }, hostResumesInPlace: @escaping () -> Bool = { false }) {
        self.api = api
        self.outbox = outbox
        self.uid = uid
        self.key = key
        self.hostShowsUnsent = hostShowsUnsent
        self.hostResumesInPlace = hostResumesInPlace
    }

    /// Our queued messages the server hasn't listed yet.
    var pendingRows: [Outbox.Item] {
        Self.pending(outbox.items(for: key), listed: items + unsent)
    }

    /// What you just added, in its words: until the host lists it, and a moment longer while it waits there.
    var added: String? {
        if let sending = pendingRows.last { return sending.text }
        guard let joined = outbox.joined, joined.key == key, items.contains(where: { $0.id == joined.queueID ?? joined.message || $0.text == joined.text }) else { return nil }
        return joined.text
    }

    /// A repeated prompt is still a separate message. Reserve exact ids first and consume
    /// a matching row only once on older hosts that don't return queue ids.
    static func pending(_ mine: [Outbox.Item], listed: [QueueItem]) -> [Outbox.Item] {
        var ids = Set(listed.map(\.id))
        let unmatched = mine.filter { item in
            guard item.state == .queued else { return false }
            guard let id = item.queueID ?? item.message else { return true }
            return ids.remove(id) == nil
        }
        return unmatched.filter { item in
            guard item.queueID == nil, item.confirmedAt != nil,
                  let match = listed.first(where: { ids.contains($0.id) && $0.at >= item.at - 10 && $0.text == item.text })
            else { return true }
            ids.remove(match.id)
            return false
        }
    }

    private var loadRevision = 0
    /// Moves the host hasn't answered. Until it has, the order shown is yours, and a read says only
    /// who is there: one that set out before the last move has the order from before it, and rows that
    /// jumped back put another message under a finger on its way to Remove.
    private var moving = 0

    var isEmpty: Bool { items.isEmpty && pendingRows.isEmpty && unsent.isEmpty }
    /// Nothing waits, only what wasn't seen to arrive: the queue's line speaks of that, and its rows needn't.
    var onlyUnsent: Bool { items.isEmpty && pendingRows.isEmpty && !unsent.isEmpty }

    func load() async {
        loadRevision += 1
        let revision = loadRevision
        let started = Date().timeIntervalSince1970
        do {
            let list = hostShowsUnsent() ? try await api.queueAndUnsent(uid) : try await api.queue(uid)
            guard revision == loadRevision, !isDragging else { return }
            unsent = list.filter { $0.unsent == true }
            let queued = list.filter { $0.unsent != true }
            listed = moving == 0 ? queued : listed.compactMap { mine in queued.first { $0.id == mine.id } } + queued.filter { new in !listed.contains { $0.id == new.id } }
            outbox.retireQueued(key: key, fetchStarted: started)
            unreadable = nil
        } catch {
            if revision == loadRevision { unreadable = APIError.wrap(error).message }
        }
    }

    /// Keep polling while the session reports a queue, ours is landing, or the host lists rows
    /// (shown or not: a row held for a starting agent, hidden, was left listed after it went in,
    /// and came back as stale once its message was in the conversation).
    func watch(queued: Int) {
        let active = queued > 0 || outbox.items(for: key).contains { $0.state == .queued } || !listed.isEmpty || !unsent.isEmpty
        if !active {
            poll?.cancel()
            poll = nil
            return
        }
        guard poll == nil else { return }
        poll = Task { [weak self] in
            while !Task.isCancelled {
                await self?.load()
                try? await Task.sleep(for: .seconds(3))
            }
        }
    }

    func stop() {
        poll?.cancel()
        poll = nil
    }

    private func act(_ what: String, _ body: () async throws -> Void) async {
        do {
            try await body()
            failed = nil
            offersResume = false
            offersTerminal = false
        } catch {
            let wrapped = APIError.wrap(error)
            failed = "Couldn’t \(what): \(wrapped.message)"
            if case .agentGone = wrapped { offersResume = hostResumesInPlace() } else { offersResume = false }
            if case .answerInTerminal = wrapped { offersTerminal = true } else { offersTerminal = false }
        }
        await load()
    }

    /// Resume, offered when Send Now met an exited agent: the host starts it again in its window,
    /// on its conversation, and what's queued goes in once it's back (`resumeInPlace`). What to
    /// say of it (`ResumeResult.said`).
    @discardableResult
    func resumeAgent() async -> String? {
        var said: String?
        await act("resume it") { said = try await api.resume(uid).said }
        return said
    }

    @discardableResult
    func steer(_ item: QueueItem) async -> SendResult? {
        guard !sending.contains(item.id) else { return nil }
        sending.insert(item.id)
        defer { sending.remove(item.id) }
        var result: SendResult?
        await act("send it now") { result = try await api.sendNow(uid, item: item.id) }
        return result
    }

    /// Empty Enter, ⌃⌥S: the oldest one not already on its way. False when there's none.
    @discardableResult
    func steerFirst() -> Bool {
        guard let next = items.first(where: { !sending.contains($0.id) }) else { return false }
        Task { await steer(next) }
        return true
    }

    func cancel(_ item: QueueItem) async {
        await act("cancel it") { try await api.clearQueue(uid, item: item.id) }
    }

    func cancelAll() async {
        await act("cancel the queue") { try await api.clearQueue(uid) }
    }

    /// Shown at once, then the server's order.
    func move(_ id: String, to: Int) async {
        let shown = items
        guard let at = shown.firstIndex(where: { $0.id == id }), at != to, shown.indices.contains(to),
              let from = listed.firstIndex(where: { $0.id == id }), let onto = listed.firstIndex(where: { $0.id == shown[to].id }) else { return }
        let item = listed.remove(at: from)
        listed.insert(item, at: onto)
        moving += 1
        await act("reorder the queue") {
            defer { moving -= 1 }
            // Not shown from its answer: that may be from before a message you've removed since. The read after it is newer.
            _ = try await api.moveQueued(uid, item: id, to: to)
        }
    }

    /// A row let go of in the panel: the one at `from` in `rows`, the list as it was drawn there, before the one at
    /// `to`. By their ids: the queue may have changed under the drag, where a place is another message's, or nobody's.
    func drop(_ from: Int, before to: Int, of rows: [QueueItem]) async {
        guard rows.indices.contains(from), to != from, to != from + 1 else { return }
        let id = rows[from].id, shown = items
        guard let at = shown.firstIndex(where: { $0.id == id }) else { return }
        // Before the next one there that still waits; with none, at the end.
        let next = rows.dropFirst(to).lazy.compactMap { row in row.id == id ? nil : shown.firstIndex { $0.id == row.id } }.first ?? shown.count
        await move(id, to: next > at ? next - 1 : next)
    }

    /// How long between looks for a message in its conversation, where it takes a moment to be written.
    @ObservationIgnored var lookAgainAfter: Duration = .seconds(2)

    /// Edit: take it out of the queue, its text back into the box. Queued again from there, it
    /// goes back where it was (`place`), not to the end.
    func edit(_ item: QueueItem, into composer: ComposerModel) async {
        let shown = items
        // One that never went in was ahead of everything queued: queued again, it goes first.
        let next = unsent.contains(item) ? shown.first?.id : shown.firstIndex { $0.id == item.id }.flatMap { shown.indices.contains($0 + 1) ? shown[$0 + 1].id : nil }
        // Written down first: once the host lets go of it, it's nowhere else.
        let copy = composer.keepCopy(of: item)
        var refusal: String?
        do {
            let removed = try await api.clearQueue(uid, item: item.id)
            // An older host doesn't say.
            if removed != 0 {
                composer.takeBack(queued: copy, before: next)
                failed = nil
                await load()
                return
            }
            // The agent may have it: in the box as well, it would go twice.
            if !unsent.contains(item) {
                composer.hasGone(copy)
                failed = nil
                await load()
                return
            }
        } catch {
            refusal = APIError.wrap(error).message
        }
        // Refused, the answer lost, or a row that isn't counted: where it is now is for the host to say.
        let same = (listed + unsent).contains { $0.id != item.id && Outbox.sameText($0.text, item.text) }
        let now = try? await hostShowsUnsent() ? api.queueAndUnsent(uid) : api.queue(uid)
        if let now, now.contains(where: { $0.id == item.id }) {
            composer.letGo(copy)
            await load()
            failed = refusal.map { "Couldn’t edit it: \($0)" }
            return
        }
        let found = now == nil ? (state: nil, read: false)
            : await ComposerModel.search(item.text, id: item.id, since: item.at, slack: 0, inQueue: false, api: api, uid: uid, tries: refusal == nil ? 1 : 3, apart: lookAgainAfter)
        if found.state != nil, !same {
            composer.hasGone(copy)
        } else if found.state == nil, found.read {
            composer.takeBack(queued: copy, before: next)
        } else {
            composer.mayHaveGone(copy)
        }
        failed = nil
        await load()
    }

    /// An edited message queued again: before the one that followed it, if that one's still
    /// waiting (gone ahead or cancelled meanwhile, the end is as near as it gets).
    func place(_ id: String, before next: String) async {
        await load()
        guard let to = items.firstIndex(where: { $0.id == next }), let at = items.firstIndex(where: { $0.id == id }), at > to else { return }
        await move(id, to: to)
    }
}

/// The message bar under a GUI session (`apps/server/web/Composer.tsx`). It goes through the
/// server, which types the text in now (idle agent, any shell), queues it while an agent
/// works, answers a waiting prompt, or resumes an ended session first. Sending is
/// optimistic and serialized; a refused send comes back into the box.
@MainActor
@Observable
final class ComposerModel {
    /// Bumped by the Attach Files command; the attach menu opens its file picker when it changes.
    var attachFilesRequest = 0
    /// The same for the photo library and the camera, from a note's menu.
    var attachPhotosRequest = 0
    var takePhotoRequest = 0
    struct Attachment: Equatable, Identifiable, Sendable {
        let id: Int
        let name: String
        let image: Bool
        /// Set once the upload finished.
        var path: String?
        var thumbnail: Data?
        /// Its upload in the outbox (how far it's got), while one's under way.
        var upload: Int?
        /// Its name in the text ("@<token>"), a chip where it was put; none for one that goes
        /// in front of the message (one sent back by a host as only its path).
        var token: String? = nil
        /// It came as a path in words (a draft's, an earlier message's), which don't say whose:
        /// looked for before it's copied anywhere (`locate`).
        var unplaced = false
        /// This device's copy of it, until it's up (`UnsentStore.keep`).
        var copy: String? = nil
        /// Where it's being copied from, while it goes to another machine.
        var was: String? = nil
    }

    /// A compact pillbox chip held above the composer's text box so quoted messages, reused
    /// prompts, and large pasted blocks stay editable in a popover without crowding the input box.
    struct Snippet: Equatable, Identifiable, Sendable {
        enum Kind: String, Equatable, Sendable {
            case quote
            case reuse
            case paste

            var title: String {
                switch self {
                case .quote: "Quoted reply"
                case .reuse: "Reused prompt"
                case .paste: "Pasted text"
                }
            }

            var symbol: String {
                switch self {
                case .quote: "text.quote"
                case .reuse: "arrow.uturn.left"
                case .paste: "doc.plaintext"
                }
            }
        }

        let id: Int
        let kind: Kind
        var source: String? = nil
        var body: String

        /// Compact one-line summary drawn inside the pillbox.
        var preview: String {
            let collapsed = body
                .components(separatedBy: .newlines)
                .map { $0.trimmingCharacters(in: .whitespaces) }
                .filter { !$0.isEmpty }
                .joined(separator: " ")
            if collapsed.count <= 72 { return collapsed }
            return String(collapsed.prefix(71)) + "…"
        }

        /// A quote's words as its card shows them: its lines as written, without a heading's
        /// #s or a quote's >, a list's - as •, the blank ones and a code fence's ``` lines left
        /// out, the first few only.
        var quoted: String {
            body.components(separatedBy: .newlines)
                .map { line in
                    let line = line.trimmingCharacters(in: .whitespaces)
                    for bullet in ["- [ ] ", "- [x] ", "- ", "* ", "+ "] where line.hasPrefix(bullet) {
                        return "• " + line.dropFirst(bullet.count)
                    }
                    let marks = line.prefix { $0 == "#" || $0 == ">" }
                    let rest = line.dropFirst(marks.count)
                    // A heading's #s stand before a space; a quote's > before anything.
                    guard !marks.isEmpty, rest.first == " " || !marks.contains("#") else { return line }
                    return String(rest.drop { $0 == " " })
                }
                .filter { !$0.isEmpty && !$0.hasPrefix("```") && !$0.hasPrefix("~~~") }
                .prefix(6)
                .joined(separator: "\n")
        }

        /// As the host keeps it with the draft (`draftParts`).
        var draftPart: DraftPart { DraftPart(kind: kind.rawValue, body: body, source: source) }

        /// Expands cleanly into the outgoing prompt sent to the host (no server changes needed).
        var renderedForSend: String {
            let trimmed = body.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { return "" }
            switch kind {
            case .quote:
                return trimmed
                    .components(separatedBy: .newlines)
                    .map { $0.isEmpty ? ">" : "> \($0)" }
                    .joined(separator: "\n")
            case .reuse, .paste:
                return trimmed
            }
        }
    }

    /// Pastes at or above this character count (or line count) turn into an editable pillbox chip
    /// so large bodies of text never overcrowd the composer text box.
    nonisolated static let largePasteCharacterThreshold = 300
    nonisolated static let largePasteLineThreshold = 8

    nonisolated static func shouldChipPaste(_ raw: String) -> Bool {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        if raw.count >= largePasteCharacterThreshold { return true }
        return raw.components(separatedBy: .newlines).count >= largePasteLineThreshold
    }

    enum Event: Equatable, Sendable {
        case sent(SendResult)
        /// A message edited out of the queue went back into it: before this one (`QueueModel.place`).
        case requeue(String, before: String)
        case failed(String)
        case interrupted
        case notice(String)
    }

    let api: APIClient
    /// The joined machine its session is on, by id: where what's attached goes; nil: the host itself.
    private(set) var machine: String?
    /// It has been told which (`place`): until then `machine` is only what it starts as.
    private var placed = false
    /// The House's machines whose files can be read here, the host itself (nil) first; none
    /// where there's only the host.
    @ObservationIgnored var houseMachines: @MainActor () -> [String?] = { [] }
    let outbox: Outbox
    let key: String
    let uid: String
    /// A shell takes commands, an agent messages. Follows the session: a just-started agent
    /// is listed before ah knows which agent it is.
    var isShell: Bool
    let drafts: DraftSync

    /// The words in the box, and in them a `QuotedMessage.mark` for each quote, where it stands.
    var text = "" {
        didSet {
            guard text != oldValue else { return }
            caretIsKnown = false
            if !changing {
                let given = text
                matchQuotes()
                // Changed for them: that change has been told already.
                guard text == given else { return }
            }
            writtenFor = request()
            saveDraft()
            if text.isEmpty, attachments.isEmpty, snippets.isEmpty { requeueBefore = nil }
            onTextChange?(oldValue, text)
        }
    }
    /// Told of every change to the text, before and after (dictation follows what it put in).
    @ObservationIgnored var onTextChange: ((String, String) -> Void)?
    /// A queued message taken out to edit (`QueueModel.edit`): queued again from this box, it
    /// goes back before the message that followed it (this one's id). The next send takes it;
    /// a box emptied without one lets it go, so a later message isn't moved for it.
    var requeueBefore: String?
    private(set) var attachments: [Attachment] = [] {
        // A file that finished uploading (or went) changes the draft: its path is in it.
        didSet { if attachments.map(\.path) != oldValue.map(\.path) { saveDraft() } }
    }
    /// Reused prompts and large pasted text, held as editable pillbox chips over the words, then
    /// the quotes, which stand in the words: each the quote of the mark as far along in `text`.
    private(set) var snippets: [Snippet] = [] {
        didSet {
            if snippets != oldValue {
                saveDraft()
                if text.isEmpty, attachments.isEmpty, snippets.isEmpty { requeueBefore = nil }
            }
        }
    }
    /// Putting a pulled draft back: it's the host's already.
    private var restoring = false

    /// The message as it goes: the chips ahead, then the words with each quote where it stands.
    nonisolated private static func combining(_ snippets: [Snippet], with words: String) -> String {
        let quotes = snippets.filter { $0.kind == .quote }.map(\.body)
        let body = QuotedMessage(text: marked(words, quotes: quotes.count), quotes: quotes).message
        return (snippets.filter { $0.kind != .quote }.map(\.renderedForSend) + [body]).filter { !$0.isEmpty }.joined(separator: "\n\n")
    }

    /// Words with a place for every quote. Those with none (a reaction's, a box an older app wrote
    /// down) have theirs at the top, where they were.
    nonisolated private static func marked(_ words: String, quotes: Int) -> String {
        let missing = quotes - words.utf16.count { $0 == 0xFFFC }
        return missing > 0 ? String(repeating: "\(QuotedMessage.mark)\n", count: missing) + words : words
    }

    // MARK: Quotes in the words

    /// The text and its quotes are being changed together.
    @ObservationIgnored private var changing = false
    /// `caret` is where the box has it: not since the text was set from elsewhere.
    @ObservationIgnored private var caretIsKnown = false
    private var quotes: [Snippet] { snippets.filter { $0.kind == .quote } }
    private var chipsOver: [Snippet] { snippets.filter { $0.kind != .quote } }
    private var quoted: QuotedMessage { QuotedMessage(text: text, quotes: quotes.map(\.body)) }
    /// `> ` lines are a quote in a message to an agent; in a shell's box they're a command, in a note the note's.
    private var readsQuotes: Bool { !isShell && !NoteKey.isNote(key) }

    /// The words and the quotes in them as the box has them now (`ComposerTextField`: typed, a
    /// quote deleted with the words round it, or back by Undo).
    func update(_ words: String, snippets next: [Snippet]) {
        changing = true
        if snippets != next { snippets = next }
        if text != words { text = words }
        changing = false
        matchQuotes()
        saveDraft()
        if text.isEmpty, attachments.isEmpty, snippets.isEmpty { requeueBefore = nil }
    }

    /// Text set from elsewhere: a quote whose mark went goes, and a mark with no quote to it.
    private func matchQuotes() {
        let held = quotes, box = quoted
        if box.quotes.count < held.count { snippets = chipsOver + held.prefix(box.quotes.count) }
        if box.text != text { text = box.text }
    }

    /// The words with their quotes as they're sent (`> ` lines), without the chips over them: to
    /// put them aside and back, or to edit them where quotes aren't drawn.
    var words: String {
        get { quoted.message }
        set {
            let read = Self.chips(quotes.map(\.draftPart), in: newValue, reads: readsQuotes)
            update(read.words, snippets: chipsOver + read.chips.map(snippet))
        }
    }

    /// Another box's words and chips, all of them (New session's, for another host).
    func take(_ other: ComposerModel) { update(other.text, snippets: other.snippets.map { snippet($0.draftPart) }) }

    /// What's in the box as a message: the chips' text, then the words. The files go as
    /// themselves (a box that hands them on: New session's to the session's).
    var message: String { Self.combining(snippets, with: text) }

    /// The draft as the host keeps it: the message it would send, each uploaded file's path
    /// where its chip is, so a box opened afresh (the session left and come back to, another
    /// device) has its pictures back, not chips naming files it no longer has.
    var draftText: String {
        let body = Self.combining(snippets, with: text)
        return Uploads.placing(attachments.compactMap { file in file.path.map { (file.token, $0) } }, in: body)
    }

    private func saveDraft() {
        guard !restoring, !changing else { return }
        // A box with no session yet (New session's) has no draft on the host to keep.
        if !uid.isEmpty { drafts.edited(draftText, parts: parts) }
        keep()
    }

    /// The chips and the quotes the draft begins with: what a client that draws them over the
    /// words puts back. Quotes further down are in the text alone.
    private var parts: [DraftPart]? {
        let leading = text.unicodeScalars.prefix { $0 == "\u{FFFC}" || CharacterSet.whitespacesAndNewlines.contains($0) }.count { $0 == "\u{FFFC}" }
        let parts = (chipsOver + quotes.prefix(leading)).map(\.draftPart)
        return parts.isEmpty ? nil : parts
    }

    // MARK: Kept on this device

    /// What it's written down as (`UnsentStore`).
    private var kept = UUID().uuidString.lowercased()
    private var origin: String { api.origin.absoluteString }
    /// A session's box, and New session's. A note's words are the note's (`NotesModel`), and a review's box is its sheet's.
    private var keeps: Bool { uid.isEmpty ? key == SceneModel.newSessionKey : !NoteKey.isNote(key) }
    /// Its words are on their way into a session (New session starting one): written down as they were until they're there.
    private var leaving = false

    /// Writes down what's in the box, or lets that go once its host has it all.
    private func keep() {
        guard keeps, !leaving else { return }
        defer { sayIfNotKept() }
        let there = uid.isEmpty ? isEmpty : drafts.has(draftText) && attachments.allSatisfy { $0.path != nil }
        guard !there else {
            outbox.unsent.remove([kept])
            return
        }
        var box = written(.box, id: kept)
        // As old as its words: a save that failed isn't typing.
        if let was = outbox.unsent[kept], was.words == box.words, was.snippets == box.snippets { box.at = was.at }
        outbox.unsent.put(box, owner: self)
    }

    private func written(_ kind: UnsentWords.Kind, id: String) -> UnsentWords {
        var out = UnsentWords(id: id, origin: origin, key: key, kind: kind)
        out.words = text
        out.snippets = snippets.map(\.draftPart)
        out.files = attachments.map(Self.file)
        out.text = draftText
        out.before = requeueBefore
        out.place = api.scope
        if kind == .box {
            out.synced = drafts.synced
            out.tried = drafts.tried
        }
        return out
    }

    private static func file(_ a: Attachment) -> UnsentWords.File {
        UnsentWords.File(name: a.name, image: a.image, path: a.path ?? a.was, token: a.token, copy: a.path == nil ? a.copy : nil)
    }

    /// Written words in the box, as they were: the files that are up as tiles, the others' copies to go up again.
    private func fill(_ from: UnsentWords) {
        // Files up on another host can't be read on this one.
        let files = from.files.filter { $0.copy != nil || ($0.path != nil && from.place == api.scope) }
        attachments = files.map { file in
            nextAttachment += 1
            return Attachment(id: nextAttachment, name: file.name, image: file.image, path: file.path, token: file.token, unplaced: file.path != nil, copy: file.copy)
        }
        requeueBefore = from.before
        let chips = from.snippets.map(snippet)
        update(Self.marked(from.words, quotes: chips.count { $0.kind == .quote }), snippets: chips.filter { $0.kind != .quote } + chips.filter { $0.kind == .quote })
        // An emptied box lets it go, and this one may have been empty until its words came.
        requeueBefore = from.before
        let lost = from.files.filter { !files.contains($0) }.map(\.name)
        if !lost.isEmpty { events.append(.notice("Attach again: \(lost.joined(separator: ", "))")) }
        for file in attachments where file.path == nil && file.image {
            guard let url = file.copy.flatMap(outbox.unsent.copy) else { continue }
            Task { [weak self] in
                guard let data = await Task.detached(operation: { try? Data(contentsOf: url) }).value else { return }
                self?.setThumbnail(await Self.tile(data), file.id)
            }
        }
    }

    private func snippet(_ part: DraftPart) -> Snippet {
        nextSnippet += 1
        return Snippet(id: nextSnippet, kind: Snippet.Kind(rawValue: part.kind) ?? .paste, source: part.source, body: part.body)
    }

    /// What an app that ended (or a box since closed) left of this session: its words in the box, what was on its way sent
    /// or back here.
    private func takeUp() {
        let unsent = outbox.unsent
        let boxes = unsent.left(.box, origin: origin, key: key)
        if let last = boxes.first {
            kept = last.id
            restoring = true
            fill(last)
            restoring = false
            if !uid.isEmpty { drafts.resume(draftText, parts: parts, synced: last.synced ?? "", tried: last.tried, at: last.at) }
            unsent.put(last, owner: self)
        }
        // Two windows had one each: New session's next box takes the other, a session has it over its box.
        if !uid.isEmpty { for other in boxes.dropFirst() { putAside(other) } }
        for message in unsent.left(.sending, origin: origin, key: key).reversed() {
            if message.asked { ask(after: message) } else { failed(message, "The app was closed before it went") }
        }
        if isEmpty, let back = failures.first { putBack(back) }
    }

    /// The messages that couldn't go, oldest first, until each does or is dismissed.
    var failures: [UnsentWords] { outbox.unsent.shown(.failed, origin: origin, key: key) }
    /// Other words written for this session, here or on another device, that aren't in the box.
    var aside: [UnsentWords] { outbox.unsent.shown(.aside, origin: origin, key: key) }

    /// The message is what's in the box, to be sent from there.
    func isInBox(_ message: UnsentWords) -> Bool {
        draftText == message.text || (text == message.words && snippets.map(\.draftPart) == message.snippets && attachments.map(\.token) == message.files.map(\.token) && !isEmpty)
    }

    /// Those the host was asked to take when it couldn't say whether it had: there after all, they've gone.
    private func lookAgain() async {
        for message in outbox.unsent.answered(origin: origin, key: key) {
            if await Self.landed(message, api: api, uid: uid, tries: 1) != nil { outbox.unsent.remove([message.id]) }
        }
        for message in failures where message.asked {
            guard await Self.landed(message, api: api, uid: uid, tries: 1) != nil else { continue }
            // Unless it's been sent again, or let go, meanwhile.
            guard failures.contains(where: { $0.id == message.id }) else { continue }
            arrived(message)
        }
    }

    /// It's there after all: gone from over the box, and from the box unless it was changed.
    private func arrived(_ message: UnsentWords) {
        outbox.unsent.asOne {
            if isInBox(message) { empty() }
            letGo(message)
        }
    }

    /// The conversation as it is now: its last entry, nil when it isn't known to be up to date, and what waits in the queue.
    @ObservationIgnored var conversation: () -> (last: Int?, waiting: [String]) = { (nil, []) }

    /// Whether the conversation's turns are worth telling (`shown`).
    var waitsToBeShown: Bool { failures.contains { $0.asked && $0.twin != true } }

    /// Your turns, as the conversation has them now: one that may have been sent goes with the turn it is, which can be
    /// written long after it was last looked for. Each turn answers for one.
    func shown(turns: [(seq: Int, at: Double, text: String)]) {
        var left = turns
        for message in failures where message.asked && message.twin != true {
            guard let i = left.firstIndex(where: {
                Self.canBe(seq: $0.seq, at: $0.at, after: message.after, since: message.at, slack: 10) && Outbox.sameText($0.text, message.text)
            }) else { continue }
            left.remove(at: i)
            arrived(message)
        }
    }

    /// Back into an empty box, as a unit.
    private func putBack(_ message: UnsentWords) {
        fill(message)
        events.append(.failed("Couldn’t send: \(message.reason ?? "")"))
    }

    private func failed(_ message: UnsentWords, _ reason: String) {
        var message = message
        message.kind = .failed
        message.reason = reason
        outbox.unsent.put(message)
    }

    private func putAside(_ words: UnsentWords) {
        guard !words.isEmpty, !aside.contains(where: { $0.words == words.words && $0.snippets == words.snippets && $0.files == words.files }) else {
            outbox.unsent.remove([words.id])
            return
        }
        var words = words
        words.kind = .aside
        words.synced = nil
        words.tried = nil
        outbox.unsent.put(words)
    }

    private func putAside(_ draft: Draft?) async {
        if let draft {
            var words = UnsentWords(id: UUID().uuidString.lowercased(), origin: origin, key: key, kind: .aside)
            let (placed, rest) = Uploads.place(draft.text, taken: [])
            (words.snippets, words.words) = Self.chips(draft.parts, in: rest, reads: readsQuotes)
            words.files = placed.map { UnsentWords.File(name: $0.upload.name, image: $0.upload.image, path: $0.upload.path, token: $0.token) }
            words.text = draft.text
            words.place = api.scope
            words.device = draft.device != api.device.name ? draft.device : nil
            words.at = draft.at / 1000
            putAside(words)
        } else {
            putAside(written(.aside, id: UUID().uuidString.lowercased()))
        }
        await outbox.unsent.written()
    }

    /// Takes up words set aside; what's in the box is set aside for them.
    func swap(_ words: UnsentWords) {
        outbox.unsent.asOne {
            if !isEmpty { putAside(written(.aside, id: UUID().uuidString.lowercased())) }
            outbox.unsent.remove([words.id])
            fill(words)
        }
        resumeUploads()
    }

    func letGo(_ words: UnsentWords) { outbox.unsent.remove([words.id]) }
    /// Deleted at a press, and its Undo.
    func delete(_ words: UnsentWords) { outbox.unsent.discard(words) }
    func takeBack(_ words: UnsentWords) { outbox.unsent.put(words) }

    /// A message that didn't go, back in the box to be changed; what's there is set aside for it. One that may have been
    /// sent stays over the box as well, saying so.
    func edit(_ message: UnsentWords) {
        outbox.unsent.asOne {
            if !isEmpty { putAside(written(.aside, id: UUID().uuidString.lowercased())) }
            if !message.asked { letGo(message) }
            fill(message)
        }
        resumeUploads()
    }

    /// A queued message about to be edited, as one that may have been sent: should the app end before the host has
    /// answered, the next start asks where it is. It keeps its id, so sent again it isn't typed twice.
    func keepCopy(of queued: QueueItem) -> UnsentWords {
        var copy = UnsentWords(id: queued.id, origin: origin, key: key, kind: .sending)
        copy.words = queued.text
        copy.text = queued.text
        copy.place = api.scope
        copy.asked = true
        copy.at = queued.at
        outbox.unsent.put(copy, owner: outbox)
        return copy
    }

    /// It left the queue before it could be taken out: the agent took it, or another device did.
    func hasGone(_ copy: UnsentWords) {
        letGo(copy)
        notify("It had already left the queue, so the agent may have it")
    }

    /// Nobody can say: over the box, until it shows in the conversation or you decide.
    func mayHaveGone(_ copy: UnsentWords) {
        var message = copy
        message.kind = .failed
        message.reason = "The host didn’t say whether the agent has it"
        outbox.unsent.put(message)
    }

    /// It's out of the queue and in the box; what was there is set aside for it.
    func takeBack(queued copy: UnsentWords, before next: String?) {
        outbox.unsent.asOne {
            if !isEmpty {
                putAside(written(.aside, id: UUID().uuidString.lowercased()))
                empty()
            }
            letGo(copy)
            compose(copy.text)
            requeueBefore = next
        }
    }

    /// Its session goes on under another id (started again with another model): what's in the box and over it goes along.
    func goOn(as key: String) {
        outbox.unsent.asOne {
            if !isEmpty {
                var box = written(.box, id: UUID().uuidString.lowercased())
                box.key = key
                box.synced = nil
                box.tried = nil
                outbox.unsent.put(box)
                empty()
            }
            outbox.unsent.move(origin: origin, from: self.key, to: key)
        }
    }

    /// Emptied from the list of what's unsent.
    func empty() {
        text = ""
        attachments = []
        snippets = []
    }

    /// Once: what's typed from now on is gone if the app is ended.
    @ObservationIgnored private var saidNotKept = false
    private func sayIfNotKept() {
        let trouble = !outbox.unsent.isKept
        guard trouble != saidNotKept else { return }
        saidNotKept = trouble
        if trouble { events.append(.notice("No room left on this device: words you haven’t sent are lost if the app closes")) }
    }

    /// Its words are in the session it started, on their way or in its box.
    func movedOut() {
        leaving = true
        outbox.unsent.remove([kept])
    }

    /// New session is starting one with what's in the box: until that's done (`movedOut`) or isn't (false), it's written
    /// down as it was, though the box shows it gone.
    func hold(_ on: Bool) {
        leaving = on
        if !on { keep() }
    }

    /// A draft from the host in the box: its files as tiles again, and as chips where they
    /// were in the words. Files still uploading here stay.
    private func restore(_ draft: String) {
        restoring = true
        defer {
            restoring = false
            keep()
        }
        let kept = attachments.filter { $0.path == nil }
        let (placed, rest) = Uploads.place(draft, taken: Set(kept.compactMap(\.token)))
        attachments = kept + placed.map { p in
            nextAttachment += 1
            return Attachment(id: nextAttachment, name: p.upload.name, image: p.upload.image, path: p.upload.path, token: p.token, unplaced: true)
        }
        locate()
        let (chips, words) = Self.chips(drafts.pulledParts, in: rest, reads: readsQuotes)
        update(words, snippets: chips.map(snippet))
    }

    /// A message back in the box: the chips it was kept with, while it still begins with what they
    /// send (edited where there are none, they're words, as it reads), then its words, the quotes
    /// read from the text itself. A paste an older app sent after a quote stays words, in its place.
    nonisolated static func chips(_ parts: [DraftPart]?, in text: String, reads: Bool = true) -> (chips: [DraftPart], words: String) {
        let quote = Snippet.Kind.quote.rawValue
        var over = Array((parts ?? []).prefix { $0.kind != quote })
        let lead = combining(over.enumerated().map { i, part in Snippet(id: i, kind: Snippet.Kind(rawValue: part.kind) ?? .paste, source: part.source, body: part.body) }, with: "")
        var rest = text
        if lead.isEmpty {
            over = []
        } else if text == lead {
            rest = ""
        } else if text.hasPrefix(lead + "\n\n") {
            rest = String(text.dropFirst(lead.count + 2))
        } else {
            over = []
        }
        guard reads else { return (over, rest) }
        let read = QuotedMessage(reading: rest)
        // Where each came from is in the parts, for those that are.
        var known = (parts ?? []).filter { $0.kind == quote }
        let quotes = read.quotes.map { body in
            known.firstIndex { $0.body.trimmingCharacters(in: .whitespacesAndNewlines) == body }.map { known.remove(at: $0) } ?? DraftPart(kind: quote, body: body)
        }
        return (over + quotes, read.text)
    }
    /// Each attachment's upload while it runs, by attachment: what a message sent before it's
    /// up waits on. Not cancelled by sending (the message needs it) or by leaving.
    private var uploads: [Int: Task<String, any Error>] = [:]
    private(set) var recent: [String] = []
    private var cursor = -1
    /// What was in the box when ↑ began walking back.
    private var beforeRecall = ""
    private(set) var justSent = false
    private(set) var events: [Event] = []
    var failedMessage: String? { failures.first?.text }
    func dismissFailure(_ message: UnsentWords? = nil) { if let gone = message ?? failures.first { letGo(gone) } }
    /// The caret is in this box.
    var hasCaret: Bool {
        get { drafts.hasCaret }
        set { drafts.hasCaret = newValue }
    }
    /// What its session asks now, and how often that has changed.
    @ObservationIgnored var asking: @MainActor () -> String? = { nil }
    /// Whether these words pick a row of what its agent asks now ("2"): an answer to that question and to no other, so
    /// it's never written down, nor kept to send again.
    @ObservationIgnored var choosing: @MainActor (String) -> Bool = { _ in false }
    /// The request it waits on now (the host's `askId`), and the one that was up as the box was written in last.
    @ObservationIgnored var request: @MainActor () -> String? = { nil }
    /// Whether what the app has of its session is so now (`HubStore.isCurrent`).
    @ObservationIgnored var knowsWhetherItWorks: @MainActor () -> Bool = { true }
    @ObservationIgnored private var writtenFor: String?
    /// That request as its host reads it (`HubStore.named`).
    @ObservationIgnored var naming: @MainActor (String?) -> String? = { $0 }
    /// Whether a number that picks a row may go now: only to a request in sight (`AskSight`).
    @ObservationIgnored var mayChoose: @MainActor (String) -> Bool = { _ in true }
    private var chain: Task<Void, Never>?
    private var nextAttachment = 0
    private var nextSnippet = 0
    var caret = 0 { didSet { caretIsKnown = true } }
    /// Where the box puts its caret after a change made here mid-text (a picked suggestion, a
    /// snippet put in); any other change leaves it at the end. Taken once.
    @ObservationIgnored var placeCaret: Int?
    /// The settings over the box are out (a swipe up on it); folded on a send, or a scroll
    /// back through the transcript.
    var trayOpen = false
    private(set) var suggestions: [CompletionTrigger.Item] = []
    /// The highlighted suggestion (Return or Tab takes it): the first, each time the text changes.
    var suggestionIndex = 0
    /// Something floats over the transcript above the box: suggestions, or the settings tray.
    var floats: Bool { trayOpen || !suggestions.isEmpty }
    private var dismissedTrigger: String?
    private var commands: [SlashCommand]?
    private var suggestTask: Task<Void, Never>?

    init(api: APIClient, outbox: Outbox, key: String, uid: String, isShell: Bool, draftDebounce: Duration = .milliseconds(700), takesUp: Bool = true) {
        self.api = api
        self.outbox = outbox
        self.key = key
        self.uid = uid
        self.isShell = isShell
        drafts = DraftSync(api: api, uid: uid, debounce: draftDebounce)
        drafts.changed = { [weak self] in self?.keep() }
        drafts.setAside = { [weak self] draft in await self?.putAside(draft) }
        if keeps, takesUp { self.takeUp() }
    }

    var isEmpty: Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && attachments.isEmpty && snippets.isEmpty }
    var isUploading: Bool { attachments.contains { $0.path == nil } }
    /// Whenever there's something to send: what's still uploading goes with it once it's up.
    var canSend: Bool { !isEmpty }

    /// Stop replaces Send only for a working agent and an empty box, and not right after a send.
    func showsStop(working: Bool) -> Bool { !isShell && working && isEmpty && !justSent }

    func placeholder(working: Bool, queued: Int, touchOnly: Bool, agent: String? = nil, waiting: Bool = false, trusting: Bool = false, ended: Bool = false, onItsWay: String? = nil, settings: [String] = [], commandSends: Bool = false) -> String {
        Self.placeholder(isShell: isShell, working: working, queued: queued, touchOnly: touchOnly, agent: agent, waiting: waiting, trusting: trusting, ended: ended, onItsWay: onItsWay, settings: settings, commandSends: commandSends)
    }

    /// What Send will do now (ah's Composer): message the agent, add to its queue, answer it, or
    /// resume it. Keys are named only when there's a keyboard.
    /// `settings`: what's in force (the model, the effort), said after whom it messages. What
    /// a message goes out with is visible before it's sent, with nothing added to the box;
    /// the hints drop from the end as the box narrows.
    nonisolated static func placeholder(isShell: Bool, working: Bool, queued: Int, touchOnly: Bool, agent: String? = nil, waiting: Bool = false, trusting: Bool = false, ended: Bool = false, onItsWay: String? = nil, settings: [String] = [], commandSends: Bool = false) -> String {
        if let onItsWay { return onItsWay }
        if isShell { return "Type or paste a command" }
        // ⌘Return sends (Settings ▸ Shortcuts): sending now is ⇧⌘Return, steering ⌘Return on empty.
        let steer = commandSends ? "⌘↵" : "↵", now = commandSends ? "⇧⌘↵" : "⌘↵"
        if ended { return "Message to resume" }
        // A screen in front of the prompt (trust, a sign-in), a picker or a question dialog isn't
        // answered in words: the message waits for it.
        if trusting { return "Message \(agent ?? "the agent") · sent once you answer" }
        // With a keyboard, an empty box answers it (`PlainAnswer`).
        if waiting { return touchOnly ? "Reply to answer" : "Reply to answer · ↵ approves · esc denies" }
        if working && queued > 0 { return touchOnly ? "Add to the queue · sent when it’s free" : "Add to the queue · \(steer) on empty steers the next · \(now) sends now · esc stops" }
        if working { return touchOnly ? "Add to the queue · sent when it’s free" : "Add to the queue · sent when it’s free · \(now) sends now · esc stops" }
        // A finger finds / and @ among the settings a swipe up brings out; the box says only
        // whom it messages.
        let inForce = settings.filter { !$0.isEmpty }.map { " · " + $0 }.joined()
        return touchOnly ? "Message \(agent ?? "the agent")" + inForce : "Message \(agent ?? "the agent")" + inForce + " · / commands · @ files"
    }

    /// The longest run of a placeholder's " · " hints, from the start, that fits the width.
    nonisolated static func fitting(_ placeholder: String, width: Double, measure: (String) -> Double) -> String {
        var parts = placeholder.components(separatedBy: " · ")
        while parts.count > 1, measure(parts.joined(separator: " · ")) > width { parts.removeLast() }
        return parts.joined(separator: " · ")
    }

    /// A word for the person, shown the way the box's other notices are.
    func notify(_ message: String) { events.append(.notice(message)) }

    func takeEvents() -> [Event] {
        defer { events = [] }
        return events
    }

    // MARK: Open, foreground, background

    func open() async {
        await lookAgain()
        resumeUploads()
        // Both at once: the history ↑ walks needn't wait for the draft's round trip.
        let current = draftText
        let api = api
        let history = Task { try? await api.prompts() }
        if let pulled = await drafts.pull(current: current) { restore(pulled) }
        if let prompts = await history.value { recent = prompts.map(\.text) }
    }

    func foreground() async {
        await lookAgain()
        resumeUploads()
        if let pulled = await drafts.pull(current: draftText) { restore(pulled) }
    }

    func background() async {
        outbox.unsent.flush()
        await drafts.flush()
    }

    /// Words written somewhere else for this session, to go on with here. Only into an empty box: one just
    /// opened looks empty before it has the draft the host keeps, so the host is asked too.
    func takeIfEmpty(_ words: String) async -> Bool {
        guard isEmpty, await drafts.nothingThere(), isEmpty else { return false }
        text = words
        await drafts.flush()
        return true
    }

    // MARK: Sending

    /// Return in the box. False when there was nothing to send (an empty box steers instead).
    ///
    /// `steer`: while the agent works, don't wait for the turn to end: send this now (the turn
    /// stops, as a queued message's Send now does). ⌘Return in the box.
    ///
    /// `aside`: a message sent past the box (a reaction): what's in the box stays there, as it
    /// was. Should it fail, it comes back into the box, if the box is empty, to send again.
    @discardableResult
    func submit(working: Bool, steer: Bool = false, aside: (snippets: [Snippet], words: String)? = nil) -> Bool {
        if let aside {
            guard !aside.snippets.isEmpty || !aside.words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
            var message = UnsentWords(id: UUID().uuidString.lowercased(), origin: origin, key: key, kind: .sending)
            message.words = aside.words
            message.snippets = aside.snippets.map(\.draftPart)
            go(message, tasks: [], working: working, steer: steer)
            return true
        }
        guard !isEmpty else { return false }
        guard goesToWhatWasRead else {
            notify("Read what it asks now, then send your answer.")
            return false
        }
        resumeUploads()
        // Sent now, whatever's still uploading: it waits for that (in the outbox, which
        // outlives this box), then goes. Each attachment in its place, as it was attached.
        let sentFiles = attachments, tasks = sentFiles.map { file in file.path == nil ? uploads[file.id] : nil }
        var message = written(.sending, id: UUID().uuidString.lowercased())
        // One that couldn't go, from the box it's back in: the same message, under the id the host may know it by.
        let again = failures.first(where: isInBox)
        if let again, again.text == message.text {
            message.id = again.id
            // Asked before, it may be there since then.
            message.asked = again.asked
            if again.asked { (message.at, message.after, message.twin) = (again.at, again.after, again.twin) }
        }
        outbox.unsent.asOne {
            if let again { letGo(again) }
            go(message, tasks: tasks, uploads: sentFiles.map(\.upload), working: working, steer: steer)
            recent = [message.text] + recent.filter { $0 != message.text }
            cursor = -1
            requeueBefore = nil
            text = ""
            attachments = []
            snippets = []
        }
        justSent = true
        Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(700))
            self?.justSent = false
        }
        // The host's draft is cleared now, not after the sends before this one: what's typed
        // meanwhile (a resume can take seconds) was saved and then wiped by that late clear.
        if !uid.isEmpty { Task { [drafts] in await drafts.saveNow("") } }
        return true
    }

    /// Sends one that couldn't go, from its line over the box, whatever's in the box now.
    func retry(_ failure: UnsentWords, working: Bool) {
        if isInBox(failure) {
            submit(working: working)
            return
        }
        var message = failure
        message.kind = .sending
        message.reason = nil
        if !message.asked { message.at = Date().timeIntervalSince1970 }
        // What never got up goes up now.
        let tasks = failure.files.map { file -> Task<String, any Error>? in
            guard file.path == nil, let url = file.copy.flatMap(outbox.unsent.copy) else { return nil }
            return Task { [api = api.on(machine)] in try await api.upload(name: file.name, file: url, progress: { _ in }) }
        }
        go(message, tasks: tasks, working: working)
    }

    /// The text it goes as: the chips' words and the typed ones, each file's path where its chip is (one without a chip in
    /// the words goes in front).
    private static func composed(_ message: UnsentWords) -> String {
        let chips = message.snippets.enumerated().map { i, part in Snippet(id: i, kind: Snippet.Kind(rawValue: part.kind) ?? .paste, source: part.source, body: part.body) }
        return Uploads.placing(message.files.compactMap { file in file.path.map { (file.token, $0) } }, in: combining(chips, with: message.words))
    }

    /// A number is an answer to the request it was written for, and to no other. Held once: sent again, it's for the one
    /// that's in sight by then.
    private var goesToWhatWasRead: Bool {
        guard attachments.isEmpty, snippets.isEmpty, choosing(text) else { return true }
        let same = writtenFor == request()
        writtenFor = request()
        return mayChoose(text) && same
    }

    /// `tasks`: each of its files' upload, while one's under way.
    private func go(_ sent: UnsentWords, tasks: [Task<String, any Error>?], uploads: [Int?] = [], working: Bool, steer: Bool = false) {
        var sent = sent
        sent.text = Self.composed(sent)
        if outbox.isTwin(sent) { sent.twin = true }
        let choice = sent.files.isEmpty && choosing(sent.text)
        if choice { outbox.unsent.remove([sent.id]) } else { outbox.unsent.put(sent, owner: outbox) }
        // The server decides; this only picks where it shows until the server says: in the conversation, unless it's known to
        // wait. Behind one just sent it does (the server lets nothing in for five seconds), but not as the answer to a request.
        let itsTurnComes = working && knowsWhetherItWorks() || outbox.isLanding(key: key) && request() == nil
        let state: Outbox.Item.State = itsTurnComes && !isShell && !steer ? .queued : .sending
        let waits = zip(tasks, uploads).compactMap { task, upload in task == nil ? nil : upload }
        let id = outbox.add(key: key, text: sent.text, state: state, waitingOn: waits, message: sent.id)
        let previous = chain, asking = asking, asked = asking(), prompt = isShell ? nil : naming(request())
        chain = Task { [weak self, api, uid, outbox, isShell] in
            // The bubble is the outbox's, not this box's: its state is set through the outbox
            // whether or not the box is still here. A session's box goes with its screen (left
            // for another before the host answered: a new session's first message, sent while
            // its agent starts), and through `self?` the answer was dropped and the bubble said
            // "Sending…" for as long as the app ran (one with a picture never matches its turn).
            // Finished with the app put away, too.
            let release = outbox.keepAlive?(id)
            defer { release?() }
            await previous?.value
            var message = sent
            // One that may have been sent: there by now, it isn't sent again. The host answers for the last ids it was
            // given only, and an older one doesn't at all.
            if message.asked, let state = await Self.landed(message, api: api, uid: uid, tries: 1) {
                outbox.unsent.remove([message.id])
                outbox.update(id, state: state, confirmedAt: Date().timeIntervalSince1970)
                return
            }
            do {
                for (i, task) in tasks.enumerated() where message.files[i].path == nil {
                    guard let task else { throw APIError.transport("\(message.files[i].name) isn’t on this device any more") }
                    message.files[i].path = try await task.value
                }
                // Written before what it asks now: not the answer to that.
                if tasks.contains(where: { $0 != nil }), asking() != asked { throw APIError.device("the session asked something while your files went up") }
                message.text = Self.composed(message)
                if !waits.isEmpty { outbox.ready(id, text: message.text) }
                // Written down before it's asked: the app may end before the answer, and the host have it.
                if !message.asked, let self {
                    let now = conversation()
                    message.after = now.last
                    if now.waiting.contains(where: { Outbox.sameText($0, message.text) }) { message.twin = true }
                }
                message.asked = true
                if !choice {
                    outbox.unsent.put(message, owner: outbox)
                    await outbox.unsent.written()
                }
                let result = try await api.send(uid, text: message.text, id: message.id, prompt: prompt)
                if !choice { outbox.took(message, result, shell: isShell, api: api, uid: uid) }
                if steer, result.outcome == .queued, let queued = result.queueId {
                    // Queued behind the turn: send it now instead. If that fails it's still
                    // queued (the host keeps it), so it stays in the queue rather than coming
                    // back to the box, where sending it again sent it twice.
                    do {
                        let now = try await api.sendNow(uid, item: queued)
                        outbox.update(id, state: .sent, confirmedAt: Date().timeIntervalSince1970)
                        self?.events.append(.sent(now))
                    } catch {
                        outbox.update(id, state: .queued, confirmedAt: Date().timeIntervalSince1970, queueID: queued)
                        self?.events.append(.failed("Queued; couldn’t send it now: \(APIError.wrap(error).message)"))
                    }
                    return
                }
                // Held only for a just-started agent: sent, as your message in the conversation,
                // not a row in the queue (it goes in as soon as the agent is up).
                let held = result.outcome == .queued && result.starting == true
                outbox.update(id, state: result.outcome == .queued && !held ? .queued : .sent, confirmedAt: Date().timeIntervalSince1970, heldAs: held ? result.queueId : nil, queueID: result.queueId)
                self?.events.append(.sent(result))
                // Edited out of the queue and queued again: back in its place.
                if let before = message.before, result.outcome == .queued, !held, let queued = result.queueId {
                    self?.events.append(.requeue(queued, before: before))
                }
            } catch {
                // No answer isn't no: the connection can drop after the host has typed it in (a
                // handover from Wi-Fi to cellular), and the text back in the box was sent twice
                // when you sent it again. As the host has it: a row in its queue, or your turn in the
                // conversation (shown as sent while also queued, it was there twice).
                message.asked = message.asked && Self.mayHaveArrived(error, before: sent.asked)
                if message.asked, let state = await Self.landed(message, api: api, uid: uid, apart: outbox.lookAgainAfter) {
                    outbox.unsent.remove([message.id])
                    outbox.update(id, state: state, confirmedAt: Date().timeIntervalSince1970)
                    return
                }
                outbox.remove([id])
                if choice {
                    self?.events.append(.failed("Your answer didn’t go: \(APIError.wrap(error).message)"))
                } else {
                    Self.failed(message, error, box: self, outbox: outbox)
                }
            }
        }
    }

    /// Whether the host may have a message whose send failed so: no answer isn't no, unless it never left this device, and
    /// a gateway's error says nothing of the host behind it. `before`: it may have it since an earlier try, whatever came of this one.
    static func mayHaveArrived(_ error: any Error, before: Bool) -> Bool {
        if error is NeverSent { return before }
        switch APIError.wrap(error) {
        case .transport, .decoding, .cancelled, .server(status: 502..., _): return true
        default: return before
        }
    }

    /// It didn't go: over its session's box from now on, and in it when nothing new was typed or attached there meanwhile.
    /// The box it came from may be gone (you'd left the session): the next one there has it.
    private static func failed(_ message: UnsentWords, _ error: any Error, box: ComposerModel?, outbox: Outbox) {
        var message = message
        message.kind = .failed
        message.reason = APIError.wrap(error).message
        outbox.unsent.put(message)
        guard let box else { return }
        if box.isEmpty { box.putBack(message) } else { box.events.append(.failed("Couldn’t send: \(message.reason ?? "")")) }
    }

    /// One the host was asked to take as the app ended: there, it's sent; if not, it's one that couldn't go.
    private func ask(after message: UnsentWords) {
        outbox.unsent.put(message, owner: outbox)
        let id = outbox.add(key: key, text: message.text, state: .sending, message: message.id, at: message.at)
        chain = Task { [weak self, api, uid, outbox] in
            let state = await Self.landed(message, api: api, uid: uid, apart: outbox.lookAgainAfter)
            outbox.remove([id])
            if state == nil {
                Self.failed(message, APIError.transport("The app was closed before it was answered"), box: self, outbox: outbox)
            } else {
                outbox.unsent.remove([message.id])
            }
        }
    }

    /// Where the host has `text`, sent at `since`: `.queued` in its queue, `.sent` a turn of yours
    /// in its transcript; nil when it has neither. Asked a few times, as a turn takes a moment
    /// to be written.
    /// `tries`: a turn takes a moment to be written.
    static func landed(_ message: UnsentWords, api: APIClient, uid: String, tries: Int = 3, apart: Duration = .seconds(2)) async -> Outbox.Item.State? {
        await search(message.text, id: message.id, twin: message.twin, after: message.after, since: message.at, api: api, uid: uid, tries: tries, apart: apart).state
    }

    /// Whether a turn with a message's words can be it. `after`: the last entry there was as it was sent, so none up to
    /// there is it, by the host's own order. The two clocks may be off, and time tells only when that isn't known; else it
    /// only keeps out a conversation from another day that has taken this one's place.
    private nonisolated static func canBe(seq: Int, at: Double, after: Int?, since: Double, slack: Double) -> Bool {
        if let after { return seq > after && (at == 0 || at >= since - 600) }
        return at >= since - slack
    }

    /// `read`: at the last look all of it could be read, so with no `state` the host doesn't have it. `slack`: how far the
    /// clock behind `since` may be off from the host's; none for a time of the host's own.
    static func search(_ text: String, id: String, twin: Bool? = nil, after: Int? = nil, since: Double, slack: Double = 10, inQueue: Bool = true, api: APIClient, uid: String,
                       tries: Int, apart: Duration) async -> (state: Outbox.Item.State?, read: Bool) {
        var read = false
        for attempt in 0..<tries {
            if attempt > 0 { try? await Task.sleep(for: apart) }
            read = true
            if inQueue {
                // With what the agent never took: the host lists that itself, to send again or let go.
                if let queued = try? await api.queueAndUnsent(uid) {
                    if queued.contains(where: { $0.id == id || (twin != true && $0.at >= since - slack && Outbox.sameText($0.text, text)) }) { return (.queued, true) }
                } else { read = false }
            }
            if twin == true { continue }
            // Back to when it was sent, however much has been said since (within reason).
            var before: Int?, whole = false
            for page in 0..<10 {
                guard let part = try? await api.feedPage(uid, before: before, limit: page == 0 ? 20 : 200) else { break }
                let turns = FeedProjection.project(part.entries).filter { if case .user = $0 { return true } else { return false } }
                // A turn without a time (grok's) can be from any day: only among the last few.
                if turns.contains(where: { turn in
                    guard case .user(_, let seq, let at, _) = turn, Outbox.sameText(turn.text, text) else { return false }
                    return canBe(seq: seq, at: at / 1000, after: after, since: since, slack: slack) || (after == nil && at == 0 && page == 0)
                }) { return (.sent, true) }
                guard part.hasOlder, let first = part.entries.first, after.map({ first.seq > $0 + 1 }) ?? (first.at == 0 || first.at / 1000 >= since - slack) else {
                    whole = true
                    break
                }
                before = first.seq
            }
            if !whole { read = false }
        }
        return (nil, read)
    }

    /// The files with only this device's copy go up (again): their app ended, or their host was away.
    private func resumeUploads() {
        guard !isShell else { return }
        for file in attachments where file.path == nil && uploads[file.id] == nil {
            guard let url = file.copy.flatMap(outbox.unsent.copy) else { continue }
            begin(file.id, name: file.name) { [api = api.on(machine)] progress in try await api.upload(name: file.name, file: url, progress: progress) }
        }
    }

    /// Waits for every send so far (tests, and before leaving a session).
    func settle() async { await chain?.value }

    /// When you last stopped a turn from here: the turn that ends because of it isn't news.
    private(set) var interruptedAt: Date?
    var stoppedLately: Bool { interruptedAt.map { Date().timeIntervalSince($0) < 15 } ?? false }

    func stop() async {
        do {
            try await api.interrupt(uid)
            interruptedAt = Date()
            events.append(.interrupted)
        } catch {
            events.append(.failed("Couldn’t interrupt: \(APIError.wrap(error).message)"))
        }
    }

    /// ↑ in an empty box (or while recalling) walks back through recent prompts.
    func recall(_ step: Int) {
        guard !recent.isEmpty else { return }
        if cursor < 0 { beforeRecall = text }
        cursor = max(-1, min(recent.count - 1, cursor + step))
        // Back past the newest: what was in the box before, not an empty one.
        text = cursor < 0 ? beforeRecall : recent[cursor]
    }

    /// Typed into: a recalled message edited is a draft of its own, and ↑ moves the caret
    /// again rather than swapping it for an older one.
    func edited() {
        if cursor >= 0 && text != recent[cursor] { cursor = -1 }
    }

    var isRecalling: Bool { cursor >= 0 }

    /// A message coming back (Edit on a queued one): its uploads as tiles again, and as chips
    /// where they were in the words. `fromHost`: they're on the host itself (a note's), and are
    /// copied to the machine this goes to.
    func compose(_ message: String, fromHost: Bool = false) {
        let (uploads, rest) = Uploads.place(message, taken: Set(attachments.compactMap(\.token)))
        words = rest
        for placed in uploads {
            nextAttachment += 1
            let file = Attachment(id: nextAttachment, name: placed.upload.name, image: placed.upload.image, path: placed.upload.path, token: placed.token, unplaced: !fromHost)
            attachments.append(file)
            if fromHost, machine != nil { copy(file, from: api.on(nil)) }
        }
        locate()
    }

    /// Adds a reused prompt or a large pasted block as a chip over the words, which stay as they
    /// are; a quote goes into them, under the line the caret is on, and the caret under it.
    @discardableResult
    func addSnippet(kind: Snippet.Kind, body: String, source: String? = nil) -> Snippet? {
        let trimmed = body.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if kind == .quote { return quote(trimmed, source: source) }
        nextSnippet += 1
        let snippet = Snippet(id: nextSnippet, kind: kind, source: source, body: trimmed)
        snippets = chipsOver + [snippet] + quotes
        return snippet
    }

    /// Your own message quoted, as a swipe right on it does: the picture markers the
    /// transcript writes ("[Image #3]") say nothing, so they go; only pictures left
    /// quote as "Picture". The source is "You", as an answer's quote carries its own.
    @discardableResult
    func quoteOwn(_ text: String) -> Snippet? {
        let pattern = try! NSRegularExpression(pattern: #"\[Image #\d+\]"#)
        let range = NSRange(text.startIndex..., in: text)
        var body = pattern.stringByReplacingMatches(in: text, range: range, withTemplate: "")
        body = body.components(separatedBy: .newlines)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
            .joined(separator: "\n")
        if body.isEmpty { body = "Picture" }
        return addSnippet(kind: .quote, body: body, source: "You")
    }

    private func quote(_ body: String, source: String?) -> Snippet {
        var box = quoted
        var held = quotes
        let at = box.insert(body, at: caretIsKnown ? caret : text.utf16.count)
        let index = box.text.utf16.prefix(at).count { $0 == 0xFFFC } - 1
        // The same block quoted twice in a row (swiped again) is the quote already there.
        if box.quotes.count > held.count {
            nextSnippet += 1
            held.insert(Snippet(id: nextSnippet, kind: .quote, source: source, body: body), at: index)
        }
        update(box.text, snippets: chipsOver + held)
        // A message walked back to with ↑ is a draft of its own now.
        cursor = -1
        caret = at
        placeCaret = at
        return held[index]
    }

    /// Sends a reaction to a block of a reply at once (VIEW-5): the block quoted, the reaction
    /// under it. What's in the box stays there. False when there's no block to react to.
    @discardableResult
    func react(to block: String, with reaction: Reaction, working: Bool) -> Bool {
        let quote = block.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !quote.isEmpty else { return false }
        nextSnippet += 1
        return submit(working: working, aside: ([Snippet(id: nextSnippet, kind: .quote, body: quote)], reaction.words))
    }

    /// Updates a snippet's text from its popover editor, or removes it if cleared.
    func updateSnippet(_ id: Int, body: String) {
        let trimmed = body.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            removeSnippet(id)
            return
        }
        guard let i = snippets.firstIndex(where: { $0.id == id }) else { return }
        snippets[i].body = trimmed
    }

    func removeSnippet(_ id: Int) {
        guard let index = quotes.firstIndex(where: { $0.id == id }) else {
            snippets.removeAll { $0.id == id }
            return
        }
        var box = quoted
        guard let at = box.remove(index) else { return }
        update(box.text, snippets: snippets.filter { $0.id != id })
        caret = at
        placeCaret = at
    }

    /// Inserts a quoted excerpt or reused user prompt into the composer without mutating sent
    /// history or silently replacing an existing non-empty draft.
    func insertReuse(_ payload: String) {
        let trimmed = payload.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            compose(trimmed)
        } else {
            let separator = text.hasSuffix("\n\n") ? "" : text.hasSuffix("\n") ? "\n" : "\n\n"
            text += separator + trimmed
            caret = text.utf16.count
            placeCaret = caret
        }
    }

    /// A text's files already on the host (a note's, `NoteText.shown`): each a tile, its token
    /// where it is in the words. Those still uploading stay; one shown already keeps its tile.
    func show(uploads placed: [Uploads.Placed]) {
        let shown = placed.map { p in
            if let same = attachments.first(where: { $0.path == p.upload.path && $0.token == p.token }) { return same }
            nextAttachment += 1
            return Attachment(id: nextAttachment, name: p.upload.name, image: p.upload.image, path: p.upload.path, token: p.token)
        }
        let next = shown + attachments.filter { $0.path == nil }
        if next != attachments { attachments = next }
    }

    /// A file just attached: its token, put in the text at the caret, as a chip there.
    private func placeToken(_ id: Int) {
        guard !isShell, let i = attachments.firstIndex(where: { $0.id == id }) else { return }
        var taken = Set(attachments.compactMap(\.token))
        let token = Uploads.token(attachments[i].name, taken: &taken)
        attachments[i].token = token
        let utf16 = Array(text.utf16)
        let at = min(max(0, caret), utf16.count)
        let head = String(decoding: utf16[..<at], as: UTF16.self)
        let tail = String(decoding: utf16[at...], as: UTF16.self)
        let before = head.isEmpty || head.last?.isWhitespace == true ? "" : " "
        let after = tail.first == " " ? "" : " "
        text = head + before + "@\(token)" + after + tail
        // Past the space after it (put in or already there): a caret on its end is still typing it.
        caret = at + before.utf16.count + 1 + token.utf16.count + 1
        placeCaret = caret
    }

    /// A block of its own at the end (a terminal's text), after a blank line, the caret after it
    /// to say what it's about.
    func addBlock(_ block: String) {
        var head = text
        while let last = head.last, last.isWhitespace { head.removeLast() }
        text = head.isEmpty ? block + "\n" : head + "\n\n" + block + "\n"
        caret = text.utf16.count
        placeCaret = caret
    }

    /// Insert at the caret (a file path from Files, a diff line reference).
    func insert(_ snippet: String) {
        let utf16 = Array(text.utf16)
        let at = min(max(0, caret), utf16.count)
        let head = String(decoding: utf16[..<at], as: UTF16.self)
        let tail = String(decoding: utf16[at...], as: UTF16.self)
        let spacer = head.isEmpty || head.hasSuffix(" ") || head.hasSuffix("\n") ? "" : " "
        text = head + spacer + snippet + tail
        caret = at + spacer.utf16.count + snippet.utf16.count
        placeCaret = caret
    }

    // MARK: Attachments

    /// Upload now; a shell gets the path typed in, an agent gets a tile sent with the message.
    func attach(name: String, data: Data, image: Bool, thumbnail: Data? = nil) async {
        if isShell {
            do {
                let path = try await api.on(machine).upload(name: name, data: data)
                text += (text.isEmpty || text.hasSuffix(" ") ? "" : " ") + Uploads.shellQuote(path) + " "
            } catch {
                events.append(.failed("Couldn’t attach \(name): \(APIError.wrap(error).message)"))
            }
            return
        }
        // Made a JPEG first, as a photo on its way from the library is.
        if AgentPicture.jpegName(for: name) != nil { return await attach(name: name, image: image) { data } }
        nextAttachment += 1
        let id = nextAttachment
        // The tile shows (and holds Send) at once; its picture follows.
        let copy = newCopy
        attachments.append(Attachment(id: id, name: name, image: image, path: nil, copy: copy))
        placeToken(id)
        if let copy { Task { [unsent = outbox.unsent] in await unsent.keep(.data(data), as: copy) } }
        await upload(id, name: name, data: data, thumbnail: thumbnail)
    }

    /// A photo still coming from the library (from iCloud, that takes a while): its tile shows
    /// at once, so Send waits for it, rather than the message going without it and the photo
    /// turning up after in an empty box. A HEIC goes up as a JPEG, and is called one from the
    /// start: no agent reads a HEIC (`AgentPicture`). A shell gets the file as it is.
    func attach(name: String, image: Bool, load: @escaping @Sendable () async throws -> Data) async {
        guard !isShell else {
            if let data = try? await load() { await attach(name: name, data: data, image: image) }
            return
        }
        let jpeg = AgentPicture.jpegName(for: name)
        let name = jpeg ?? name
        nextAttachment += 1
        let id = nextAttachment
        let copy = newCopy
        attachments.append(Attachment(id: id, name: name, image: image, path: nil, copy: copy))
        placeToken(id)
        begin(id, name: name) { [weak self, unsent = outbox.unsent, api = api.on(machine)] progress in
            var data = try await load()
            if jpeg != nil { data = try await AgentPicture.jpeg(data) }
            if let copy { await unsent.keep(.data(data), as: copy) }
            if image { await self?.setThumbnail(Self.tile(data), id) }
            return try await api.upload(name: name, data: data, progress: progress)
        }
        _ = try? await uploads[id]?.value
    }

    /// The name of a new copy on this device, for a box that's written down (a shell's file is typed in once it's up).
    private var newCopy: String? { keeps && !isShell ? UUID().uuidString.lowercased() : nil }

    private func upload(_ id: Int, name: String, data: Data, thumbnail: Data?) async {
        guard attachments.contains(where: { $0.id == id }) else { return }
        begin(id, name: name) { [weak self, api = api.on(machine)] progress in
            if let thumbnail { await self?.setThumbnail(Self.tile(thumbnail), id) }
            return try await api.upload(name: name, data: data, progress: progress)
        }
        _ = try? await uploads[id]?.value
    }

    /// Starts an attachment's upload (`send` gets it to the host, telling `progress` how far):
    /// its progress kept in the outbox, its path put on the tile when it's up. Kept running
    /// when the message goes before it's done, and when the box is left.
    private func begin(_ id: Int, name: String, _ send: @escaping @Sendable (@escaping @Sendable (Double) -> Void) async throws -> String) {
        let upload = outbox.beginUpload()
        if let i = attachments.firstIndex(where: { $0.id == id }) { attachments[i].upload = upload }
        let outbox = outbox
        let release = outbox.keepUploading?("Attaching \(name)")
        uploads[id] = Task { [weak self] in
            defer {
                outbox.endUpload(upload)
                // Unless it goes again since (`place`): that upload is the attachment's now.
                if let self, self.attachments.first(where: { $0.id == id })?.upload ?? upload == upload { self.uploads[id] = nil }
                release?()
            }
            do {
                let path = try await send { fraction in Task { @MainActor in outbox.progressed(upload, fraction) } }
                if let self, let i = self.attachments.firstIndex(where: { $0.id == id && $0.upload == upload }) {
                    if self.isShell {
                        self.attachments.remove(at: i)
                        self.text += (self.text.isEmpty || self.text.hasSuffix(" ") ? "" : " ") + Uploads.shellQuote(path) + " "
                    } else {
                        self.attachments[i].path = path
                    }
                }
                return path
            } catch {
                if !Task.isCancelled { self?.didNotGoUp(id, upload: upload, error) }
                throw error
            }
        }
    }

    /// The host's away: the file is on this device, and goes up when you send, or come back. Anything else, it's let go.
    private func didNotGoUp(_ id: Int, upload: Int?, _ error: any Error) {
        guard let i = attachments.firstIndex(where: { $0.id == id && $0.upload == upload }) else { return }
        let name = attachments[i].name
        if case .transport = APIError.wrap(error), attachments[i].copy != nil {
            attachments[i].upload = nil
            events.append(.notice("\(name) is kept here, and goes up with your message"))
        } else {
            attachments.remove(at: i)
            events.append(.failed("Couldn’t attach \(name): \(APIError.wrap(error).message)"))
        }
    }

    /// The box's session is on `next` from now on: chosen in New session, or moved there. What's
    /// attached is on the machine it was on, where the agent can't read it, so each file goes
    /// again, copied from there; with `takesFiles` false nothing can, and it's all let go.
    /// Says whether it was.
    ///
    /// Told for the first time, a box that opened before its session's row came hasn't moved: a
    /// draft's files are where the draft says, and only what was attached meanwhile went to the host.
    @discardableResult
    func place(on next: String?, takesFiles: Bool = true) -> Bool {
        let first = !placed, from = api.on(machine)
        placed = true
        defer { locate() }
        guard next != machine else { return false }
        machine = next
        let moving = attachments.filter { !(first && $0.unplaced) }
        guard !moving.isEmpty else { return false }
        guard takesFiles else {
            for file in moving { removeAttachment(file.id) }
            return true
        }
        for file in moving where !file.unplaced {
            if file.path == nil, let here = file.copy.flatMap(outbox.unsent.copy), FileManager.default.fileExists(atPath: here.path) {
                uploads.removeValue(forKey: file.id)?.cancel()
            } else {
                copy(file, from: from)
            }
        }
        resumeUploads()
        return false
    }

    /// Finds the files whose machine isn't known: this box's, as a rule. One that's on another
    /// (its session moved with the draft unopened, or it's an earlier message's) is copied from
    /// there; one that's nowhere, or can't be asked about now, stays as it's written.
    private func locate() {
        guard placed else { return }
        let others = houseMachines().filter { $0 != machine }
        guard !others.isEmpty else { return }
        for file in attachments where file.unplaced {
            guard let path = file.path else { continue }
            Task { [weak self, api, machine] in
                for place in [machine] + others {
                    let there = api.on(place)
                    let found = try? await there.hasFile(path)
                    if found == nil, place == machine { return }
                    guard found == true else { continue }
                    // Unless it went, or the box moved, meanwhile.
                    guard let self, self.machine == machine, let i = self.attachments.firstIndex(where: { $0.id == file.id && $0.unplaced && $0.path == path }) else { return }
                    self.attachments[i].unplaced = false
                    if place != machine { self.copy(self.attachments[i], from: there) }
                    return
                }
            }
        }
    }

    private func copy(_ file: Attachment, from: APIClient) {
        let known = file.path, running = uploads[file.id]
        if let i = attachments.firstIndex(where: { $0.id == file.id }) {
            attachments[i].was = known
            attachments[i].path = nil
        }
        begin(file.id, name: file.name) { [to = api.on(machine)] progress in
            var path = known
            if path == nil { path = try await running?.value }
            guard let path else { throw CancellationError() }
            return try await to.copyUpload(path, name: file.name, from: from, progress: progress)
        }
    }

    /// A video: its tile shows at once, `load` brings the file to this device (from iCloud, that
    /// can take minutes), then it uploads from disk and the file goes. Removing the tile stops it.
    func attachVideo(name: String, load: @escaping @Sendable () async throws -> (file: URL, thumbnail: Data?)) {
        nextAttachment += 1
        let id = nextAttachment
        // A shell's tile too while it comes (it's typed in as a path once it's up).
        let copy = newCopy
        attachments.append(Attachment(id: id, name: name, image: false, path: nil, copy: copy))
        placeToken(id)
        begin(id, name: name) { [weak self, unsent = outbox.unsent, api = api.on(machine)] progress in
            let loaded = try await load()
            defer { try? FileManager.default.removeItem(at: loaded.file) }
            if let copy { await unsent.keep(.file(loaded.file), as: copy) }
            await self?.setThumbnail(loaded.thumbnail, id)
            return try await api.upload(name: name, file: loaded.file, progress: progress)
        }
    }

    /// A tile's picture: the photo made small once, off the main thread. The tiles are drawn
    /// again on every keystroke, and each time a 12-megapixel original was decoded for a
    /// 64-point square. Anything ImageIO can't read is kept as it came.
    nonisolated static func tile(_ data: Data) async -> Data {
        #if canImport(ImageIO)
        await Task.detached(priority: .userInitiated) {
            let options = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 256] as CFDictionary
            guard let source = CGImageSourceCreateWithData(data as CFData, nil),
                  let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options) else { return data }
            let out = NSMutableData()
            guard let destination = CGImageDestinationCreateWithData(out, "public.jpeg" as CFString, 1, nil) else { return data }
            CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
            return CGImageDestinationFinalize(destination) ? out as Data : data
        }.value
        #else
        data
        #endif
    }

    private func setThumbnail(_ thumbnail: Data?, _ id: Int) {
        if let i = attachments.firstIndex(where: { $0.id == id }) { attachments[i].thumbnail = thumbnail }
    }

    /// Taken off before it's sent: its upload stops.
    func removeAttachment(_ id: Int) {
        uploads[id]?.cancel()
        // Its chip goes with it.
        if let chip = attachmentChips.first(where: { $0.attachment.id == id }) {
            let removed = Mentions.removing(chip.mention, from: text)
            text = removed.text
            caret = removed.caret
            placeCaret = removed.caret
        }
        attachments.removeAll { $0.id == id }
        if text.isEmpty, attachments.isEmpty { requeueBefore = nil }
    }

    /// What was attached in another box: New session's, before this session existed. Its
    /// tiles move into this box, with the uploads still under way (not started again), so the
    /// first message goes with them once they're up; each keeps its name, so its path goes
    /// where its chip is in the words that come with it. The other box is left empty.
    func adopt(attachmentsOf other: ComposerModel) {
        machine = other.machine
        placed = true
        for file in other.attachments {
            nextAttachment += 1
            let id = nextAttachment
            attachments.append(Attachment(id: id, name: file.name, image: file.image, path: file.path, thumbnail: file.thumbnail, upload: file.upload, token: file.token, unplaced: file.unplaced, copy: file.copy, was: file.was))
            guard file.path == nil, let running = other.uploads[file.id] else { continue }
            uploads[id] = Task { [weak self] in
                defer { if let self, self.attachments.first(where: { $0.id == id })?.upload ?? file.upload == file.upload { self.uploads[id] = nil } }
                do {
                    let path = try await running.value
                    if let self, let i = self.attachments.firstIndex(where: { $0.id == id && $0.upload == file.upload }) { self.attachments[i].path = path }
                    return path
                } catch {
                    if !Task.isCancelled { self?.didNotGoUp(id, upload: file.upload, error) }
                    throw error
                }
            }
        }
        other.attachments = []
        other.uploads = [:]
    }

    // MARK: Completion

    var trigger: CompletionTrigger? {
        guard !isShell, let t = CompletionTrigger.at(text, caret: caret), "\(t.kind.rawValue):\(t.start)" != dismissedTrigger else { return nil }
        return t
    }

    func dismissSuggestions() {
        if let t = CompletionTrigger.at(text, caret: caret) { dismissedTrigger = "\(t.kind.rawValue):\(t.start)" }
        suggestions = []
    }

    /// Refresh suggestions for the trigger at the caret: commands once per session, files as you type.
    func updateSuggestions() {
        suggestTask?.cancel()
        guard let trigger else {
            // Only when there were some: every keystroke came here, and each write told every
            // view reading the suggestions (the transcript among them) to draw again.
            if !suggestions.isEmpty { suggestions = [] }
            return
        }
        suggestTask = Task { [weak self, api, uid] in
            guard let self else { return }
            switch trigger.kind {
            case .slash:
                // No session, no commands (a note's box).
                guard !uid.isEmpty else {
                    self.suggestions = []
                    return
                }
                // Kept only once fetched: a fetch cut short by the next keystroke (or failed)
                // was kept as no commands at all, for the rest of the session.
                if self.commands == nil, let fetched = try? await api.commands(uid) { self.commands = fetched }
                guard !Task.isCancelled else { return }
                self.suggestions = CompletionTrigger.rank(self.commands ?? [], query: trigger.query)
            case .file:
                try? await Task.sleep(for: .milliseconds(120))
                guard !Task.isCancelled else { return }
                let files: [String]
                if uid.isEmpty {
                    // A box with no session (a note's): the files in its folder, if it has one.
                    guard let folder = self.filesFolder?() else {
                        self.suggestions = []
                        return
                    }
                    let found = (try? await api.folderFiles(folder.dir, query: trigger.query, on: self.machine)) ?? []
                    let dir = folder.dir.hasSuffix("/") ? String(folder.dir.dropLast()) : folder.dir
                    files = folder.absolute ? found.map { "\(dir)/\($0)" } : found
                } else {
                    files = (try? await api.files(uid, query: trigger.query)) ?? []
                }
                guard !Task.isCancelled else { return }
                self.suggestions = CompletionTrigger.files(files)
            case .session:
                let rows = self.sessionsProvider?() ?? []
                let space = self.currentSpace?()
                let people = CompletionTrigger.sessions(rows, query: trigger.query, currentUid: uid, currentSpace: space)
                let reviews = self.reviewsProvider?(trigger.query) ?? []
                // "#1355" is a layer's number far more often than a session's id.
                self.suggestions = trigger.query.first?.isNumber == true ? reviews + people : people + reviews
            }
        }
    }

    /// Live sessions on this host for `#` session autocomplete.
    @ObservationIgnored var sessionsProvider: (@MainActor () -> [SessionRow])?
    /// The reviews on this host for `#` autocomplete, matching a query: picking one puts its link in (`ReviewLinks`).
    @ObservationIgnored var reviewsProvider: (@MainActor (String) -> [CompletionTrigger.Item])?
    /// Current session's Space name, used to prioritize same-Space sessions in `#` autocomplete.
    @ObservationIgnored var currentSpace: (@MainActor () -> String?)?

    /// Where the box's @mentions are looked up; none for a box with no session (New session's).
    @ObservationIgnored var mentionLookup: MentionLookup?
    /// Where a box with no session finds files for its @ completion (a note's Space, or home):
    /// a whole path for each when `absolute`. Nil: no @ completion.
    @ObservationIgnored var filesFolder: (@MainActor () -> (dir: String, absolute: Bool)?)?

    /// The @mentions in the text that name a file there: chips in the box. Not the one the @
    /// completion is still on (it isn't finished), nor a shell's (its @ is the shell's).
    var fileMentions: [Mention] {
        guard !isShell, let lookup = mentionLookup, let cwd = lookup.cwd() else { return [] }
        let typing = CompletionTrigger.at(text, caret: caret).flatMap { $0.kind == .file ? $0.start : nil }
        return lookup.files.found(in: text, cwd: cwd, skipping: typing)
    }

    /// Each attachment's chip where it was put: the first "@token" of each in the text.
    var attachmentChips: [(mention: Mention, attachment: Attachment)] {
        let byToken = Dictionary(attachments.compactMap { a in a.token.map { ($0, a) } }, uniquingKeysWith: { a, _ in a })
        guard !byToken.isEmpty else { return [] }
        let typing = CompletionTrigger.at(text, caret: caret).flatMap { $0.kind == .file ? $0.start : nil }
        var seen = Set<String>()
        return Mentions.find(text).compactMap { m in
            guard m.range.location != typing, let a = byToken[m.path], seen.insert(m.path).inserted else { return nil }
            return (m, a)
        }
    }

    /// Every chip in the box, in the order they're in the text: files it names and what's
    /// attached (an attachment's name wins over a file's).
    var chips: [Mention] {
        let attached = attachmentChips
        let tokens = Set(attached.map(\.mention.path))
        return (fileMentions.filter { !tokens.contains($0.path) } + attached.map(\.mention)).sorted { $0.range.location < $1.range.location }
    }

    /// The attachment a chip is, if it's one.
    func attachment(for chip: Mention) -> Attachment? { attachmentChips.first { $0.mention == chip }?.attachment }

    /// A chip's ×: an attachment goes with its tile; a file's mention goes from the text.
    func removeChip(_ chip: Mention) {
        if let attachment = attachment(for: chip) { removeAttachment(attachment.id) } else { removeMention(chip) }
    }

    /// A chip dragged to another place in the text (`to`: a UTF-16 offset).
    func moveChip(_ chip: Mention, to: Int) {
        let moved = Mentions.moving(chip, in: text, to: to, others: chips.filter { $0 != chip })
        guard moved.text != text else { return }
        text = moved.text
        caret = moved.caret
        placeCaret = moved.caret
    }

    /// A chip's ×: the mention and a space go, the caret where it was.
    func removeMention(_ mention: Mention) {
        let removed = Mentions.removing(mention, from: text)
        text = removed.text
        caret = removed.caret
        placeCaret = removed.caret
    }

    func accept(_ item: CompletionTrigger.Item) {
        guard let trigger else { return }
        let applied = trigger.applying(item, to: text)
        text = applied.text
        caret = applied.caret
        placeCaret = caret
        suggestions = []
    }
}
