import Foundation

/// The line a list shows under a session's title, as a chat list shows a conversation's
/// last message: what it asks while it waits on you, its usage limit, else the last thing
/// said (the agent's reply, or your message it's working on). Not the last tool it ran:
/// "$ git push …" says little about where a conversation is. Text you left in its box comes
/// before what was said, as "Draft: …", the way a chat list shows a draft once you've stepped
/// out of the conversation.
enum SessionSnippet {
    /// `open`: the session is on screen beside the list (the iPad sidebar's selected row), its
    /// box in view, so the draft isn't news there.
    static func line(_ dto: SessionDTO, open: Bool = false) -> String? {
        said(dto, open: open).map(ending)
    }

    /// What a draft's line begins with; a row draws it in the accent.
    static let draftLabel = "Draft:"

    /// The line is the session's draft (`line` begins with `draftLabel`).
    static func showsDraft(_ dto: SessionDTO, open: Bool = false) -> Bool {
        guard !open, dto.draft?.text.isEmpty == false else { return false }
        // What it asks still leads: it's waiting on you, whatever you'd started to say.
        return !(dto.status == .waiting && !AskParts.line(dto.ask).isEmpty)
    }

    /// A line that stops on a colon ("Two findings worth fixing first:") goes on in the
    /// message, below: in a list it trails off, as a cut line does, instead of pointing at
    /// nothing.
    static func ending(_ line: String) -> String {
        let text = line.trimmingCharacters(in: .whitespaces)
        return text.hasSuffix(":") ? String(text.dropLast()) + "…" : text
    }

    private static func said(_ dto: SessionDTO, open: Bool) -> String? {
        if dto.status == .waiting {
            let ask = AskParts.line(dto.ask)
            if !ask.isEmpty { return ask }
        }
        if showsDraft(dto, open: open), let draft = dto.draft?.text { return "\(draftLabel) \(draft)" }
        if dto.status != .busy, let limit = dto.limit, !limit.isEmpty { return limit }
        if let reply = dto.reply, !reply.text.isEmpty { return reply.isYours ? "You: \(reply.text)" : reply.text }
        // A host without last messages, or an agent without a transcript: what it's doing,
        // only while it's doing it.
        guard dto.status == .busy || dto.status == .waiting, let detail = dto.detail, !detail.isEmpty else { return nil }
        return detail
    }
}
