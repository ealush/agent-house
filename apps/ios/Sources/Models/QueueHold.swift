import Foundation

/// What a session's queue waits for (its row's `queueHeld`, `server/queue.ts`), as the queue's
/// line says it. The web says the same (`apps/server/web/queueHeld.ts`).
enum QueueHold {
    /// How long, in a few characters: "4 min", "2 h", "3 d".
    static func waited(_ seconds: Double) -> String {
        let min = Int(seconds / 60)
        if min < 60 { return "\(max(1, min)) min" }
        let h = min / 60
        return h < 48 ? "\(h) h" : "\(h / 24) d"
    }

    /// The line while nothing is on its way: what the queue waits for, and once its oldest message
    /// has waited a minute or more, for how long. `theirs`: only other sessions' messages wait.
    static func line(_ held: SessionDTO.QueueHeld, theirs: Bool = false, now: Date = Date()) -> String {
        let why: String
        switch held.reason {
        case "prompt": why = "Sent once you answer it"
        case "gate": why = "Sent once you answer above"
        case "limit": why = "Sent once its usage limit resets"
        case "starting": why = "Sent once its agent has started"
        case "agent-gone": why = "Its agent isn’t running: resume it to send"
        case "confirming": why = "Sent once the last one shows in its conversation"
        case "box": why = "Sent once the text in its terminal’s box is sent or cleared"
        case "covered": why = "Close what’s open in its terminal (Esc), then it goes"
        case "unread": why = "ah can’t read its terminal yet: sent within a minute"
        case "terminal": why = "Its terminal may be asking something: look there"
        default: why = theirs ? "Sent when this turn ends" : "Sent one by one when this turn ends"
        }
        let age = now.timeIntervalSince1970 - held.since
        return age >= 60 ? "Waited \(waited(age)) · \(why)" : why
    }
}

/// A message that was typed in and whose own turn wasn't found (`unsent`). It may have arrived, so
/// nothing here says it didn't.
enum QueueUnconfirmed {
    static let title = "Not confirmed"
    static let line = "This may have arrived. Check the conversation before sending it again."
    /// Under the message itself, where the queue's line speaks of what's up next.
    static let short = "May have arrived · Check before sending again"
}
