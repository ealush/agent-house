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

    /// The sidebar's second line, which every row has: what it asks, has in its box or last said, else what runs there, a
    /// shell's folder (`web/Sidebar.tsx`).
    static func doing(_ dto: SessionDTO, open: Bool = false) -> String {
        if let said = line(dto, open: open) { return said }
        if dto.panes > 1 { return "\(dto.panes) panes" }
        guard let agent = dto.agent else { return dto.project.isEmpty ? "Shell" : dto.project }
        return [agent.capitalized, LaunchState.shortModel(dto.model)].compactMap { $0 }.joined(separator: " · ")
    }

    /// What a session at work does now, if its host says: a command as code ("$ pnpm test").
    static func now(_ dto: SessionDTO) -> (words: String, code: Bool)? {
        guard dto.status == .busy, let detail = dto.detail?.replacingOccurrences(of: "\n", with: " "), !detail.isEmpty else { return nil }
        return (detail, detail.hasPrefix("$ "))
    }

    /// "3 files": with changes not committed.
    static func changed(_ dto: SessionDTO) -> String? {
        guard let files = dto.scm?.dirty, files > 0 else { return nil }
        return files == 1 ? "1 file" : "\(files) files"
    }

    /// What a draft's line begins with; a row draws it in the accent.
    static let draftLabel = "Draft:"

    /// The line is the session's draft (`line` begins with `draftLabel`).
    static func showsDraft(_ dto: SessionDTO, open: Bool = false) -> Bool {
        guard !open, dto.draft?.text.isEmpty == false else { return false }
        // What it asks still leads: it's waiting on you, whatever you'd started to say.
        return !(dto.status == .waiting && !AskParts.line(dto.ask, detail: dto.detail).isEmpty)
    }

    /// The line is its plan's limit ("Session limit · resets at 14:00"): a row draws it in the limit's color, and
    /// needs no other word for it.
    static func showsLimit(_ dto: SessionDTO, open: Bool = false) -> Bool {
        guard dto.status != .busy, dto.status != .waiting, let limit = dto.limit, !limit.isEmpty else { return false }
        return said(dto, open: open) == limit
    }

    /// A line that stops on a colon ("Two findings worth fixing first:") goes on in the
    /// message, below: in a list it trails off, as a cut line does, instead of pointing at
    /// nothing.
    static func ending(_ line: String) -> String {
        let text = line.trimmingCharacters(in: .whitespaces)
        return text.hasSuffix(":") ? String(text.dropLast()) + "…" : text
    }

    /// The host sends a message as one line with its marks taken out, but a table comes as its bars
    /// and dashes. A list says what stands around it; a message that's only a table, its headings.
    static func plain(_ line: String) -> String {
        let text = line.replacing(/(^|[\s(])\*([^\s*](?:[^*]*[^\s*])?)\*(?=$|[\s).,:;!?])/) { "\($0.output.1)\($0.output.2)" }
        guard let dashes = text.firstMatch(of: /\|?(?:\s*:?-{2,}:?\s*\|)+(?:\s*:?-{2,}:?(?=\s|$))?/) else { return text }
        let columns = String(dashes.output).split(separator: "|").filter { $0.contains("--") }.count
        // The headings are that many cells back from the dashes, between their bars.
        var start = dashes.range.lowerBound, bars = 0
        while start > text.startIndex, bars < columns + 1 {
            let before = text.index(before: start)
            if text[before] == "|" { bars += 1 }
            start = before
        }
        guard bars == columns + 1 else { return text }
        let ahead = text[..<start].trimmingCharacters(in: .whitespaces)
        // Cut short by the host inside the table, its end is a piece of a cell.
        let cut = text.hasSuffix("…")
        let after = cut ? "" : text.lastIndex(of: "|").map { text[text.index(after: $0)...].trimmingCharacters(in: .whitespaces) } ?? ""
        if ahead.isEmpty, after.isEmpty {
            return text[start..<dashes.range.lowerBound].split(separator: "|").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.joined(separator: ", ")
        }
        return after.isEmpty ? ahead : ahead.isEmpty ? after : "\(ending(ahead)) \(after)"
    }

    private static func said(_ dto: SessionDTO, open: Bool) -> String? {
        if dto.status == .waiting {
            let ask = AskParts.line(dto.ask, detail: dto.detail)
            if !ask.isEmpty { return ask }
        }
        if showsDraft(dto, open: open), let draft = dto.draft?.text { return "\(draftLabel) \(draft)" }
        if dto.status != .busy, let limit = dto.limit, !limit.isEmpty { return limit }
        if let reply = dto.reply, !reply.text.isEmpty {
            let words = plain(reply.text)
            return reply.isYours ? "You: \(words)" : words
        }
        // A host without last messages, or an agent without a transcript: what it's doing,
        // only while it's doing it. What it last did isn't what it asks for now.
        guard dto.status == .busy, let detail = dto.detail, !detail.isEmpty else { return nil }
        return detail
    }
}
