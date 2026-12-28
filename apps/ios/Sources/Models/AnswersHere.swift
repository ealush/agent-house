import Foundation

// An answer given on this device counts here as soon as the host took it. The host learns that a
// request is over by reading its agent's screen, and until it does it goes on saying "waiting":
// the card stayed, and a second tap was told the request had been answered.

/// The request a session waits on.
struct AskedRequest: Equatable, Sendable {
    /// The host's fingerprint of it (`askId`).
    let id: String
    /// How many of a dialog's questions are answered: the next one can have the same fingerprint.
    /// Nil when that isn't known.
    var step: Int?

    func matches(_ other: AskedRequest) -> Bool {
        id == other.id && (step == nil || other.step == nil || step == other.step)
    }
}

/// An answer this device gave to a session's request.
struct AnswerHere: Equatable, Sendable {
    enum Stage: Equatable, Sendable {
        /// On its way: no second one goes out for it.
        case sending
        /// The host took it: the request is over here, whatever the host's list still says.
        case taken
        /// The host still shows it well after: it shows here again, and can be answered again.
        case doubted
    }
    let stamp: Int
    /// Nil from a host that doesn't say which request it is.
    let request: AskedRequest?
    /// Which answer ("approve", "deny", a row's key), for the button that shows it's on its way.
    let choice: String
    var stage = Stage.sending
    /// The host went on to something else while it was on its way.
    var movedOn = false
}

/// What became of an answer.
enum AnswerOutcome: Equatable, Sendable {
    case taken
    /// Another one for the same request is on its way, or has just gone through from here.
    case alreadyHere
    /// The agent asks something else now; nothing was typed.
    case changed
    /// The request is over: answered on another device, or the agent moved on.
    case over
    case refused(APIError)

    /// The same as an error, for those who tell of it as one; nil when there's nothing to tell.
    var error: APIError? {
        switch self {
        case .taken, .alreadyHere: return nil
        case .changed: return .promptChanged(AnswerOutcome.changedWords)
        case .over: return .notWaiting(AnswerOutcome.overWords)
        case .refused(let error): return error
        }
    }

    /// What the finger is told of it, now that the host's reply is in: true for success, false for
    /// failure, nil when the first press tells it.
    var worked: Bool? {
        switch self {
        case .taken: return true
        case .alreadyHere: return nil
        case .changed, .over, .refused: return false
        }
    }

    static let changedWords = "It’s asking something else now. Your answer wasn’t sent."
    static let overWords = "It’s no longer waiting on that."
    static let notAYesWords = "Approve wouldn’t pick a plain yes here. Choose an answer in the session."

    /// The line that says so, and whether it's a failure. `what`: "approve", "answer".
    func said(_ what: String) -> (text: String, failed: Bool)? {
        switch self {
        case .taken, .alreadyHere: return nil
        case .changed: return (Self.changedWords, false)
        case .over: return (Self.overWords, false)
        case .refused(.notAYes): return (Self.notAYesWords, false)
        case .refused(let error): return ("Couldn’t \(what): \(error.message)", true)
        }
    }
}

extension SessionRow {
    /// The request it waits on, by the host's name for it; nil when it waits on none, or from a
    /// host that doesn't say.
    var request: AskedRequest? {
        guard dto.status == .waiting, let id = dto.askId else { return nil }
        return AskedRequest(id: id, step: dto.ask?.dialog?.answered)
    }

    /// As it stands once its request is answered: at work, until the host says where it went.
    var settled: SessionRow {
        var dto = dto
        dto.status = .busy
        dto.detail = nil
        dto.ask = nil
        dto.askId = nil
        dto.answerable = false
        return SessionRow(key: key, host: host, isLocal: isLocal, dto: dto, hostPlacesSpaces: hostPlacesSpaces, hostSendsUserAt: hostSendsUserAt, yoursSeen: yoursSeen)
    }
}
