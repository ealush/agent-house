import Foundation

/// What a session asks, by the name that stays its own while its words are drawn anew.
struct SessionAsk: Equatable, Sendable {
    /// One part of a question that's asked a part at a time.
    struct Part: Equatable, Sendable {
        /// Since when the session's turn runs; nil from a host that doesn't say.
        let turn: Double?
        let total: Int
        let answered: Int
    }

    let session: String
    let name: String
    var part: Part?

    /// Whether this is the next part of what was asked before. Nothing names a question over its parts, so everything
    /// that can must agree: the session, its turn, how many parts, and one more of them answered.
    func goesOn(from was: SessionAsk) -> Bool {
        guard let part, let before = was.part, let turn = part.turn else { return false }
        return session == was.session && turn == before.turn && part.total == before.total && part.answered == before.answered + 1
    }
}

/// What you answered last of each session, from whichever card, by a press, a key or a number, and when. What that session
/// asks next comes up under the finger that has just answered: the second press of an impatient one gave it a yes nobody
/// had read. So it stands for a whole second first (`AnswerDoor`). The web's rule, `nextAfterYours`.
@MainActor
final class YourAnswers {
    static let rest: TimeInterval = 1
    /// With the card gone in between, that second press comes no later than this after your answer.
    static let again: TimeInterval = 5

    private var given: [String: (to: SessionAsk, at: TimeInterval)] = [:]

    /// Your answer to it is on its way. What becomes of it is all the same here: refused or lost, the request it was for is
    /// no next one, and takes your press as before.
    func answered(_ ask: SessionAsk, at now: TimeInterval = ProcessInfo.processInfo.systemUptime) { given[ask.session] = (ask, now) }

    /// Whether `ask` is what its session asks next after your answer, by its name. `was`: what stood on that card until now;
    /// if you answered that, however long ago. The next part of the same question is none.
    func isNext(_ ask: SessionAsk, after was: SessionAsk?, at now: TimeInterval) -> Bool {
        guard let mine = given[ask.session], mine.to.name != ask.name, !ask.goesOn(from: mine.to) else { return false }
        return now - mine.at < Self.again || (was?.session == ask.session && was?.name == mine.to.name)
    }
}

/// What a card shows of a session's requests, with what you answered of them.
struct AskOnCard {
    let ask: SessionAsk
    let yours: YourAnswers
}

extension JobsStateDTO.Waiting {
    /// The question by name, where a session asks it itself.
    var sessionAsk: SessionAsk? { from.map { SessionAsk(session: $0.uid, name: runId) } }
}

extension SessionRow {
    /// What it waits on, by name; nil when it waits on nothing. A sign-in is what you answer it with: the words round that
    /// move as it waits, and it's still the same one. An older host has no name for a request: there it's all it says.
    var sessionAsk: SessionAsk? {
        guard let asking else { return nil }
        let part = dto.ask?.dialog.map { SessionAsk.Part(turn: dto.turnSince, total: $0.total, answered: $0.answered) }
        if let gate = dto.ask?.gate, gate.kind == "signin" {
            let rows = (dto.ask?.options ?? []).flatMap { [$0.key, $0.label] }
            return SessionAsk(session: key, name: (["signin", gate.code, gate.input, gate.callback].map { $0 ?? "" } + (gate.links ?? []) + rows).joined(separator: "\n"), part: part)
        }
        return SessionAsk(session: key, name: dto.askId == nil ? asked : asking, part: part)
    }
}
