import Foundation
import Observation

/// Send To: words from one session to another you pick, or to a new one (`SendToSheet`): which session it's from, a summary of
/// it, its latest reply. What you change in them stays.
@MainActor
@Observable
final class SendToModel {
    /// Where it goes. `unchosen`: the one picked has ended, and Send waits for another.
    enum Target: Hashable { case new, session(String), unchosen }
    enum Outcome: Equatable {
        /// A new session's sheet is to open with the words.
        case new
        case sent(queued: Bool, title: String)
        /// Still here, with the words and why.
        case stays
    }

    /// The session it's handed on from, as it's called when the sheet opens.
    struct Source {
        let title: String
        /// Its own host's name for it, and its key there.
        let uid: String
        let host: String?
        let api: APIClient
        /// Its host keeps what was used last; if not, this device's own list.
        let hostKeeps: Bool
        var kept: [String] = []
        var keep: ([String]) -> Void = { _ in }
    }

    var text = ""
    var target: Target = .new {
        didSet {
            guard target != oldValue else { return }
            if case .session(let key) = target, let row = hub?.row(key) { (title, host) = (row.title, row.host) }
            if target != .unchosen { error = nil }
            aim()
        }
    }
    /// Who writes the summary: a subscription, or `SendToWords.noSummary`. Nil while it isn't known, and with none connected.
    private(set) var pick: String?
    private(set) var subscriptions: [Subscription] = []
    /// What it's doing, until the words are there.
    private(set) var doing: String?
    /// The first words are there: until then none are known to be missing.
    private(set) var begun = false
    /// Why there's no summary; and what else to know of it: whose it is instead, or that yours stayed.
    private(set) var summaryError: String?
    private(set) var note: String?
    private(set) var error: String?
    private(set) var busy = false
    /// The one picked, as it was called when it was.
    private var title = ""
    private var host = ""
    private weak var hub: HubStore?
    /// Sent again after a lost answer, it's the same message.
    @ObservationIgnored private var messageID = MessageID()

    @ObservationIgnored private var source: Source?
    /// The first line put in: a link where the session is known, its name elsewhere; nil once you took it out.
    @ObservationIgnored private var line: String? = ""
    /// The summary in the message now, and what it's made of.
    @ObservationIgnored private var summary = ""
    @ObservationIgnored private var read: (latest: String, transcript: String) = ("", "")
    /// The summary asked for last: an older one's answer is let go.
    @ObservationIgnored private var asked = 0

    init(hub: HubStore?) { self.hub = hub }

    /// Its first line, by link and by name.
    var from: SendToWords.From? { source.map { .init(link: SendToWords.fromLine(title: $0.title, uid: $0.uid), name: SendToWords.fromLine(title: $0.title, uid: nil)) } }

    /// The first line for the target: none for a shell, which would run it; without the link for another machine, whose ah
    /// doesn't know the session.
    private var wanted: String? {
        guard let source, let from else { return nil }
        switch target {
        case .unchosen: return nil
        case .new: return from.link
        case .session(let key):
            if let row = hub?.row(key), row.dto.agent == nil { return "" }
            return SessionKey(key)?.host == source.host ? from.link : from.name
        }
    }

    private func aim() {
        guard let was = line, let wanted, was != wanted else { return }
        guard was.isEmpty || SendToWords.begins(text, with: was) else { return line = nil }
        line = wanted
        text = SendToWords.aimed(text, was: was, now: wanted)
    }

    /// The sheet opened: the line, then the summary by what you used last, then the latest reply.
    func open(_ source: Source) async {
        self.source = source
        doing = "Reading the session…"
        aim()
        let api = source.api, uid = source.uid, hostKeeps = source.hostKeeps, kept = source.kept
        async let listed = try? api.subscriptions()
        async let used = hostKeeps ? (try? api.summaryUsed()) ?? [] : kept
        do {
            read = try await FeedProjection.readHandoff { before, limit in try await api.feedPage(uid, before: before, limit: limit) }
        } catch {
            if case .cancelled = APIError.wrap(error) { return }
            summaryError = "Couldn’t read the session: \(APIError.wrap(error).message)"
        }
        let before = await used
        subscriptions = await listed ?? []
        guard let first = SendToWords.firstPick(subscriptions, used: before) else {
            begin("")
            return doing = nil
        }
        await draft(first, before: before)
    }

    /// Another summary, or none, picked by you.
    func choose(_ id: String) async {
        guard id != pick else { return }
        // Nothing is asked for that couldn't go in.
        guard SendToWords.withSummary(text, line: line ?? "", was: summary, now: "", latest: read.latest) != nil else {
            return note = "You changed the summary in the message, so it stays."
        }
        await draft(id, before: nil)
    }

    /// The summary by `id`, into the message. `before`: what was used, when `id` is the one it opened with: if that one fails, the
    /// next of them is asked, once, and it says so. One you picked yourself says why, and the reply stands there.
    private func draft(_ id: String, before: [String]?) async {
        guard let api = source?.api, let hostKeeps = source?.hostKeeps else { return }
        asked += 1
        let mine = asked
        func name(_ id: String) -> String { subscriptions.first { $0.id == id }?.name ?? "It" }
        var by = id, came = "", failed: String?, instead: String?
        pick = id
        note = nil
        if before == nil { summaryError = nil }
        if id != SendToWords.noSummary, !read.transcript.isEmpty {
            doing = "Summarizing the session…"
            do { came = try await api.summarize(read.transcript, subscriptionId: id) } catch {
                let error = APIError.wrap(error)
                if case .cancelled = error { return }
                // The host itself out of reach is no model's fault, and no other would do better.
                var away = false
                if case .transport = error { away = true }
                let why = away ? error.message : SendToWords.couldnt(name(id), error.message)
                failed = why
                if !away, mine == asked, let next = before.flatMap({ SendToWords.nextPick(subscriptions, used: $0, failed: id) }) {
                    doing = "\(why) Asking \(next.name)…"
                    do {
                        came = try await api.summarize(read.transcript, subscriptionId: next.id)
                        (by, failed, instead) = (next.id, nil, SendToWords.fellBack(name(id), error.message, to: next.name))
                    } catch {
                        failed = "\(why) \(SendToWords.couldnt(next.name, APIError.wrap(error).message))"
                    }
                }
            }
        }
        guard mine == asked else { return }
        let none = id == SendToWords.noSummary && before == nil
        if !hostKeeps, failed == nil, !came.isEmpty || none { keep(by) }
        pick = by
        if let failed { summaryError = failed }
        note = instead
        if !begun { begin(came) } else if let next = SendToWords.withSummary(text, line: line ?? "", was: summary, now: came, latest: read.latest) {
            (summary, text) = (came, next)
        } else { note = "You changed the summary in the message, so it stays." }
        doing = nil
        // Of a summary, the host that wrote it knows already.
        if hostKeeps, none { try? await api.useNoSummary() }
    }

    /// The first words, under what's there: the line, and what you wrote meanwhile.
    private func begin(_ came: String) {
        summary = came
        begun = true
        text = [text.trimmingCharacters(in: .whitespacesAndNewlines), FeedProjection.handoffText(summary: came, latest: read.latest)].filter { !$0.isEmpty }.joined(separator: "\n\n")
    }

    /// What the next Send To on this device starts with, for a host that doesn't keep it.
    private func keep(_ id: String) {
        guard let source else { return }
        let list = [id] + source.kept.filter { $0 != id }
        self.source?.kept = list
        source.keep(list)
    }

    var body: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    var canSend: Bool { !busy && doing == nil && target != .unchosen && !body.isEmpty }

    /// The one picked while its machine is away, which takes it out of every list: still picked, and this is what it's called.
    var away: (key: String, name: String)? {
        guard case .session(let key) = target, let hub, hub.row(key) == nil else { return nil }
        return (key, hub.multiHost ? "\(title) · \(host)" : title)
    }
    /// Its own host says that the one picked has ended.
    var pickedEnded: Bool {
        guard case .session(let key) = target else { return false }
        return hub?.hasEnded(key) == true
    }

    /// The one picked has ended while this was open: it says so, and nothing else is picked for you.
    func look() {
        guard !busy, pickedEnded else { return }
        target = .unchosen
        error = "“\(title)” has ended. Choose where this goes."
    }

    func send() async -> Outcome {
        look()
        guard canSend, let hub else { return .stays }
        guard case .session(let key) = target else { return .new }
        // Its machine away, it's sent all the same: the host says that it can't be reached, and the choice stays.
        guard let uid = SessionKey(key)?.uid else { return .stays }
        busy = true
        defer { busy = false }
        do {
            let result = try await hub.client(forKey: key).send(uid, text: body, id: messageID.of(body, to: key))
            messageID.gone()
            return .sent(queued: result.outcome == .queued, title: hub.row(key)?.title ?? title)
        } catch {
            self.error = APIError.wrap(error).message
            return .stays
        }
    }
}
