import Foundation

// What a session asks you itself (`ask_user`, `ah ask`) stands in its conversation too, not only in the
// Inbox: the same question, answered in either place by the same call. Once it's over the host tells the
// session, and what it types there is what the conversation keeps ("You answered …"). Until that's in, the
// state says how it ended (`jobs.over`), a question the session took back included. The app says it itself for
// the moment until the state does, and for a host that doesn't.

/// A session's question that's over, in the words ah has for it.
struct QuestionOver: Equatable, Sendable, Identifiable {
    /// The question's run.
    let id: String
    let from: MessageFrom
    let text: String
    /// The newest thing in the conversation when it ended: it stands after that. Nil where this device
    /// says it first and the host's own word of it is about to come: at the foot.
    let after: Int?

    /// Nil while it still waits, whatever the state's list says (a host that has just started).
    /// `here`: answered on this device. Otherwise who did isn't known (the host's own word of it says that),
    /// and it isn't said to be you.
    init?(_ asked: JobsStateDTO.Waiting, run: JobRunDTO, session: String, newest: Int, here: Bool = false) {
        let question = asked.title.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        func about(_ kind: String, _ event: String? = nil) -> MessageFrom {
            MessageFrom(kind: kind, session: session, title: "Agent House", event: event, by: "ah", question: question, run: run.id)
        }
        let how = run.outcome, note = how.note.map { "\n\nNote: \($0)" } ?? ""
        id = asked.runId
        switch how.decision {
        case "answered":
            from = here ? about("answer") : about("event", "answered")
            text = (how.answer ?? how.choice ?? "") + note
        case "approved":
            from = about("event", here ? "decided" : "answered")
            text = (here ? "You told it to go ahead." : "It was told to go ahead.") + note
        case "expired":
            from = about("event", "expired")
            text = "It got no answer in the time it had."
        case "declined":
            from = about("event", "closed")
            text = "You closed it without an answer." + note
        default:
            guard run.state == "cancelled" else { return nil }
            from = about("event", "withdrawn")
            text = "It was taken back: it needs no answer any more."
        }
        // The session is told how its question ended, unless it took it back or is over itself (a cancelled
        // run). Of a plain go-ahead it's told nothing.
        after = asked.isQuestion && run.state != "cancelled" ? nil : newest
    }

    private init(_ over: JobsStateDTO.Over, after: Int) {
        id = over.runId
        from = over.from
        text = over.text
        self.after = after
    }

    /// The host's list of them (every one of the last day) as a conversation with these entries shows it: each
    /// at its own time, but for those with a message there (its run says so, nothing else does), and those from
    /// before the first entry here. That one's message may be on a page not read yet, or it's from before a `/clear`.
    static func said(_ over: [JobsStateDTO.Over], in entries: [FeedEntry]) -> [QuestionOver] {
        guard !over.isEmpty, let first = entries.first else { return [] }
        let told = Set(entries.compactMap { $0.from?.run })
        return over.filter { $0.at * 1000 >= first.at && !told.contains($0.runId) }
            .sorted { $0.at < $1.at }
            .map { ended in QuestionOver(ended, after: entries.last { $0.at <= ended.at * 1000 }?.seq ?? first.seq) }
    }

    /// The host's own word of what this device says is in the conversation. (An older host doesn't say which run it's about.)
    func isTold(in entries: [FeedEntry]) -> Bool {
        entries.contains { entry in
            guard let told = entry.from, told.isAh else { return false }
            return told.run.map { $0 == id } ?? (told.question == from.question && Self.answers(told) == Self.answers(from) && (Self.answers(told) || told.event == from.event))
        }
    }
    /// It says what was answered, whoever did.
    private static func answers(_ from: MessageFrom) -> Bool { from.kind == "answer" || from.event == "answered" }
}

extension JobsStateDTO {
    /// What a session asks you itself, the oldest first.
    func asked(by uid: String) -> [Waiting] {
        Self.oldestFirst(waiting.filter { $0.from?.uid == uid })
    }

    static func oldestFirst(_ questions: [Waiting]) -> [Waiting] {
        questions.enumerated()
            .sorted { ($0.element.askedAt ?? 0, $0.offset) < ($1.element.askedAt ?? 0, $1.offset) }
            .map(\.element)
    }
}

/// Where a conversation's rows about its questions go.
enum QuestionRows {
    /// What's over and stays where it was, by the block it comes after (its place in `starts`, each block's
    /// first entry); -1: before them all.
    static func places(_ over: [QuestionOver], starts: [Int]) -> [Int: [QuestionOver]] {
        Dictionary(grouping: over.filter { $0.after != nil }) { note in
            (starts.firstIndex { $0 > note.after! } ?? starts.count) - 1
        }
    }
}
