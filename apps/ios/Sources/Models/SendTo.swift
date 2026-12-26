import Foundation
import Observation

/// Send To: words from one session to another you pick, or to a new one (`SendToSheet`).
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

    var text = ""
    var target: Target = .new {
        didSet {
            guard target != oldValue else { return }
            if case .session(let key) = target, let row = hub?.row(key) { (title, host) = (row.title, row.host) }
            if target != .unchosen { error = nil }
        }
    }
    private(set) var error: String?
    private(set) var busy = false
    /// The one picked, as it was called when it was.
    private var title = ""
    private var host = ""
    private weak var hub: HubStore?
    /// Sent again after a lost answer, it's the same message.
    @ObservationIgnored private var messageID = MessageID()

    init(hub: HubStore?) { self.hub = hub }

    var body: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    var canSend: Bool { !busy && target != .unchosen && !body.isEmpty }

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
