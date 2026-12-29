import Foundation
import Observation

/// The words of a project's setup (`apps/server/web/setupWords.ts`), the same wherever they stand.
enum SetupWords {
    /// How long what a press would do has to have stood there before one counts, as after an answer (`YourAnswers.rest`): Save, Send under its page, Run Again and Hide alike.
    static let rest: TimeInterval = 1

    /// The first words of a line, as many as a chip has room for beside others: the page shows all of it.
    static func first(_ line: String, room: Int = 20) -> String {
        let flat = line.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard flat.count > room else { return flat }
        let head = flat.prefix(room + 1)
        var cut = head.lastIndex(of: " ").map { flat[..<$0] } ?? flat.prefix(room)
        while let last = cut.last, " ;&|".contains(last) { cut.removeLast() }
        return cut + "…"
    }

    /// Beside "Setup" in New session: what a new session's checkout gets. `asks`: it waits for you to look.
    static func value(_ v: CheckoutSetupDTO) -> (says: String, asks: Bool) {
        switch v.state {
        case .changed: return (v.onlyVariables && v.unshown ? "Look again" : "Changed", v.trusted)
        case .ask: return v.proposal == nil ? ("None yet", false) : ("Proposed", v.trusted)
        case .set, .none, .other:
            let files = v.files.isEmpty ? nil : "\(v.files.count) file\(v.files.count == 1 ? "" : "s")"
            let parts = [v.command.map { first($0.line) }, files].compactMap(\.self)
            // One this app is too old to know says what's known of it, and not that there's none.
            return (parts.isEmpty ? (v.state == .other ? "Look at it" : "None") : parts.joined(separator: ", "), false)
        }
    }

    /// The same on a chip of its own, where no "Setup" stands beside it. Nil: there's none yet, so it says what it sets.
    static func chip(_ v: CheckoutSetupDTO) -> String? {
        switch v.state {
        case .changed: v.onlyVariables && v.unshown ? "Setup: look again" : "Setup changed"
        case .ask: v.proposal == nil ? nil : "Setup proposed"
        case .set, .none, .other: v.command == nil && v.files.isEmpty ? (v.state == .other ? "Setup" : "No setup") : value(v).says
        }
    }

    /// Said once under New session's settings, until you answer. Nil when there's nothing to say, or nothing to be done about it yet.
    static func asks(_ v: CheckoutSetupDTO) -> String? {
        guard v.trusted, let name = v.project?.name else { return nil }
        if v.onlyVariables, v.unshown { return "\(name) sets variables for its setup that you haven’t been shown. Until you’ve looked at them, new sessions start without it." }
        if v.onlyVariables { return "The variables \(name) sets for its setup have changed. Until you’ve looked at them, new sessions start without it." }
        if v.state == .changed { return "\(v.was == nil ? "\(name) proposes a setup for its new checkouts now." : "The setup \(name) proposes has changed.") Until you’ve looked at it, new sessions start without one." }
        guard v.state == .ask else { return nil }
        if v.proposal != nil { return "\(name) proposes a setup for its new checkouts. Nothing runs until you save it." }
        let lacks = (v.suggestion == nil ? [] : ["installed packages"]) + v.offered.filter { $0.secret && !$0.large }.prefix(2).map(\.path)
        guard let last = lacks.last else { return nil }
        return "No setup yet. An agent here starts without \(lacks.count > 1 ? "\(lacks.dropLast().joined(separator: ", ")) or \(last)" : last)."
    }

    /// It couldn't be read just now, or the folder itself couldn't be looked at. `before`: what it was the last time is shown.
    static func unread(folder: Bool, before: Bool) -> String {
        if folder { return "This folder couldn’t be looked at just now, so its project’s setup isn’t known.\(before ? " This is what it was." : "")" }
        return "The setup of this project couldn’t be read\(before ? " just now: this is what it was" : "")."
    }

    /// Under the variables a line runs with: where they're from, and that it's the line alone that waits for a yes.
    static func variables(_ v: CheckoutSetupDTO) -> String {
        let count = v.env?.names.count ?? 0, name = v.project?.name ?? "this project"
        if count > 0 { return "Set for it in the .ah/workspace.json of \(name). New sessions have \(count > 1 ? "them" : "it") with or without a setup." }
        return "\(name) sets no variables for it now.\(v.unshown ? " It isn’t known which it had when you agreed to the command." : "")"
    }

    private static func and(_ names: [String]) -> String {
        guard names.count > 1, let last = names.last else { return names.first ?? "" }
        return "\(names.dropLast().joined(separator: ", ")) and \(last)"
    }
    /// The first three, and how many more: one more than that is named too.
    private static func some(_ names: [String]) -> String { names.count <= 4 ? and(names) : "\(names.prefix(3).joined(separator: ", ")) and \(names.count - 3) more" }
    static func count(_ n: Int) -> String { "\(n) variable\(n == 1 ? "" : "s")" }

    /// What stands there now, beside what this page had shown before it: also where nobody had answered yet, so that the host has nothing to compare with.
    static func since(shown: CheckoutSetupDTO, _ now: CheckoutSetupDTO) -> CheckoutSetupDTO {
        guard now.state == .ask || now.state == .changed else { return now }
        var now = now
        if now.was == nil { now.was = now.proposal?.id == shown.proposal?.id ? shown.was : shown.proposal }
        if now.wasEnv == nil { now.wasEnv = now.env?.id == shown.env?.id ? shown.wasEnv : shown.env }
        return now
    }

    /// Which of the variables changed since they were agreed to, by name. Empty where that isn't known.
    static func changed(_ v: CheckoutSetupDTO) -> String {
        guard let before = v.wasEnv, before.shown != false else { return "" }
        func pairs(_ s: CheckoutSetupDTO.Variables?) -> [(name: String, line: String?)] {
            guard let s else { return [] }
            return s.names.enumerated().map { at, name in
                (name, s.lines.flatMap { lines in lines.indices.contains(at) ? lines[at].line : nil })
            }
        }
        let was = pairs(before), now = pairs(v.env)
        func says(_ names: [String], _ one: String, _ more: String) -> String? { names.isEmpty ? nil : "\(some(names)) \(names.count > 1 ? more : one)." }
        return [
            says(now.map(\.name).filter { n in !was.contains { $0.name == n } }, "is new", "are new"),
            says(now.filter { n in was.contains { $0.name == n.name && $0.line != n.line } }.map(\.name), "has another value", "have other values"),
            says(was.map(\.name).filter { n in !now.contains { $0.name == n } }, "is gone", "are gone"),
        ].compactMap(\.self).joined(separator: " ")
    }

    /// The first words of the page: what's there to be seen, before anything can be agreed to. `line`: what stands in its box.
    /// `newer`: another was saved while this stood open. `on`: its machine, a joined one. `now`, in bold, is nil once it runs.
    static func opens(_ v: CheckoutSetupDTO, line: String, newer: Bool = false, on machine: String? = nil) -> (now: String?, then: String) {
        let name = v.project?.name ?? "this project", n = v.env?.names.count ?? 0
        let place = "in every new checkout of \(name)\(machine.map { " on \($0)" } ?? "")", then = ", before its agent starts"
        let with = n > 0 && (!line.allSatisfy(\.isWhitespace) || v.proposal != nil) ? ", with the \(count(n)) below" : ""
        if newer { return ("Yours isn’t saved.", "Until you save it, the one saved meanwhile runs \(place)\(then).") }
        if v.onlyVariables {
            let which = changed(v)
            return which.isEmpty ? ("You haven’t been shown the \(count(n)) \(name) sets.", "Nothing runs until you save.") : ("The variables \(name) sets have changed.", "\(which) Nothing runs until you save.")
        }
        if v.state == .set, v.command != nil { return (nil, "Runs \(place)\(with)\(then).") }
        // The project's stands right under these words, and the box with yours can be out of sight.
        let own = v.proposal.map { !line.allSatisfy(\.isWhitespace) && $0.line != line } ?? false
        return ("Nothing runs until you save.", "From then on \(own ? "your own line" : "this") runs \(place)\(with)\(then).")
    }

    /// What's different by now from what stood here: its command, its files, or that it was removed. Nil: nothing of the answer itself.
    static func meanwhile(_ was: CheckoutSetupDTO, _ now: CheckoutSetupDTO) -> String? {
        guard was.at != now.at else { return nil }
        let had = was.files.map(\.path), has = now.files.map(\.path)
        if now.command == nil, has.isEmpty { return was.command != nil || !had.isEmpty ? "The setup was removed." : "It was saved without a setup." }
        let more = has.filter { !had.contains($0) }, less = had.filter { !has.contains($0) }
        let says = [
            was.command?.line == now.command?.line ? nil : now.command == nil ? "The command was removed." : was.command != nil ? "Another command." : "A command.",
            more.isEmpty ? nil : "\(some(more)) \(more.count > 1 ? "are" : "is") copied now.",
            less.isEmpty ? nil : "\(some(less)) \(less.count > 1 ? "aren’t" : "isn’t") copied any more.",
        ].compactMap(\.self)
        return says.isEmpty ? "The same as before." : says.joined(separator: " ")
    }

    /// This very answer is what holds there: the one that got none did arrive, or somebody gave the same.
    static func holds(_ now: CheckoutSetupDTO, command: String?, files: [String]) -> Bool {
        (now.state == .set || (now.state == .none && command == nil && files.isEmpty)) && now.command?.line == command && now.files.map(\.path).sorted() == files.sorted()
    }

    static let anotherCopy = "You trusted a project at this path before. This is another copy of it."

    /// Tokens by the shape whoever gives them out made to be found, and private keys (`apps/server/server/migrate/secretText.ts`).
    private static let tokens = [
        #"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----"#, #"\bgh[pousr]_[A-Za-z0-9]{36}"#, #"\bgithub_pat_[A-Za-z0-9_]{60}"#,
        #"\bglpat-[A-Za-z0-9_-]{20}"#, #"\bsk-(?:ant-|proj-|svcacct-)?[A-Za-z0-9_-]{32}"#, #"\b[sr]k_live_[A-Za-z0-9]{20}"#,
        #"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b"#, #"\bAIza[A-Za-z0-9_-]{35}"#, #"\bxox[abeoprs]-[A-Za-z0-9-]{20}"#, #"\bnpm_[A-Za-z0-9]{36}"#,
        #"\bpypi-[A-Za-z0-9_-]{50}"#, #"\bhf_[A-Za-z0-9]{30}"#, #"\btskey-[a-z]+-[A-Za-z0-9-]{20}"#,
    ]
    static func holdsKey(_ text: String) -> Bool { tokens.contains { text.range(of: $0, options: .regularExpression) != nil } }
}

/// Setting up a project's new checkouts, as you're at it (`apps/server/web/SetupPage.tsx`): the line and the files,
/// answering exactly the proposal and the variables that are on screen. What has changed since comes back to be looked at,
/// and what you wrote and ticked stays, but for a file that has turned into a secret.
@MainActor
@Observable
final class CheckoutSetupModel: Identifiable {
    struct FileRow: Identifiable, Equatable {
        let path: String
        let secret: Bool
        /// Nil: it isn't at the top of the project now.
        let bytes: Double?
        let large: Bool
        /// It's a secret only since you ticked it.
        var turned = false
        var id: String { path }
    }

    private let api: APIClient
    let cwd: String
    /// A joined machine's name: each keeps its own.
    let machine: String?
    private(set) var view: CheckoutSetupDTO
    var line: String {
        didSet {
            guard line != oldValue else { return }
            from = nil
            forget()
        }
    }
    /// What suggests the line it opened on.
    private(set) var from: String?
    /// The line as it stood when what's proposed now was shown, once that differs from what you were asked before.
    private var stood: String?
    private(set) var ticked: Set<String>
    /// What was saved while this stood open, on another page or device.
    private(set) var newer: CheckoutSetupDTO.Line?
    /// It was, and that's shown until yours is saved.
    private(set) var overtaken = false
    /// What's different in it from what stood here, by name.
    private(set) var differs = ""
    private(set) var busy = false
    /// It has taken a while: it says so, and what closing this means.
    private(set) var slow = false
    enum Sight { case comes, read }
    /// What has been read as it stands here now, by its key, and what is in a moment if it stays in sight: a yes is to all of it.
    private var sighted: [String: Sight] = [:]
    private(set) var error: String?
    /// How often something else came up here than what stood here.
    private(set) var changes = 0
    private let answered: (CheckoutSetupDTO) -> Void
    /// What an answer goes through: it's one only to what stood here to be read before its press.
    let door: AnswerDoor

    init(api: APIClient, cwd: String, machine: String? = nil, view: CheckoutSetupDTO, door: AnswerDoor = AnswerDoor(moment: SetupWords.rest), answered: @escaping (CheckoutSetupDTO) -> Void) {
        self.api = api
        self.door = door
        self.cwd = cwd
        self.machine = machine
        self.view = view
        self.answered = answered
        let first = Self.firstLine(view)
        line = first.line
        from = first.from
        stood = view.state == .changed && !view.onlyVariables ? first.line : nil
        ticked = Self.ticks(view)
    }

    /// What stands ticked as it opens: what you ticked before, less what holds a secret only since. That one is ticked as one, or not at all.
    nonisolated static func ticks(_ v: CheckoutSetupDTO) -> Set<String> {
        Set(v.files.filter { f in f.secret || !v.offered.contains { $0.path == f.path && $0.secret } }.map(\.path))
    }

    /// The line it opens on: what you set, else what's proposed, else what a lockfile suggests.
    nonisolated static func firstLine(_ v: CheckoutSetupDTO) -> (line: String, from: String?) {
        if v.state != .ask { return (v.command?.line ?? "", nil) }
        // One with something in it that can't be seen is shown with its marks, not put where they'd be lost.
        if let p = v.proposal { return (p.seen ? p.line : "", nil) }
        if let s = v.suggestion { return (s.line, "Suggested by \((s.from ?? []).joined(separator: " and ")).") }
        return ("", nil)
    }

    /// What's offered, and what you ticked before that isn't at the top any more: that can be unticked.
    var files: [FileRow] {
        view.offered.map { o in FileRow(path: o.path, secret: o.secret, bytes: o.bytes, large: o.large, turned: o.secret && view.files.contains { $0.path == o.path && !$0.secret }) }
            + view.files.filter { f in !view.offered.contains { $0.path == f.path } }.map { FileRow(path: $0.path, secret: $0.secret, bytes: nil, large: false) }
    }

    func tick(_ path: String, _ on: Bool) {
        // Come up while this stood open, a row may be where another was.
        guard changes == 0 || door.takes(standing) else { return }
        if on { ticked.insert(path) } else { ticked.remove(path) }
    }

    /// What the project proposes, while it isn't what runs: then it's the command.
    var proposed: CheckoutSetupDTO.Line? { (view.state == .set || view.onlyVariables) && view.command?.line == view.proposal?.line ? nil : view.proposal }

    /// Nothing is written: no command.
    var none: Bool { line.allSatisfy(\.isWhitespace) }

    /// The variables the line runs with, and those you agreed to before they changed, where that's known. Nil: there are none, or no line for them.
    var variables: (now: [CheckoutSetupDTO.Line], was: [CheckoutSetupDTO.Line]?)? {
        guard !none || proposed?.seen == true, view.env != nil || view.wasEnv != nil else { return nil }
        return (view.env?.rows ?? [], view.unshown ? nil : view.wasEnv?.rows)
    }
    /// They stand right under the command they're for: the one proposed, or else the one in the box.
    var underProposal: Bool { proposed?.seen == true }

    /// What has to have been read before a yes to it counts: all of it, since it last changed (`ReadSoFar`).
    enum Part: Hashable { case command, proposed, variables }
    nonisolated static func key(line: String) -> String { "line \(line)" }
    nonisolated static func key(variable: String) -> String { "variable \(variable)" }
    nonisolated static func key(gone: String) -> String { "gone \(gone)" }
    nonisolated static let noVariables = "no variables"
    /// Each by itself, so that one that changes is the one to look at: those that are gone since, and those there are now.
    var variableKeys: [String] {
        guard let sets = variables else { return [] }
        let now = view.env?.names ?? []
        let gone = zip(view.wasEnv?.names ?? [], sets.was ?? []).filter { !now.contains($0.0) }.map { Self.key(gone: $0.1.line) }
        let all = gone + sets.now.map { Self.key(variable: $0.line) }
        return all.isEmpty ? [Self.noVariables] : all
    }
    /// What of it has to be read for a yes to what stands here, part by part.
    private var needed: [(part: Part, keys: [String])] {
        if none { return [] }
        // Yours instead of what's proposed answers that too.
        let theirs = proposed.flatMap { $0.seen ? [Self.key(line: $0.line)] : nil } ?? []
        return [(.command, [Self.key(line: line)]), (.proposed, theirs), (.variables, variableKeys)]
    }

    /// `sight`: nil where it isn't in sight, or not all that's left of it.
    func saw(_ key: String, _ sight: Sight? = .read) {
        guard sighted[key] != .read, sighted[key] != sight, shown.contains(key) else { return }
        sighted[key] = sight
    }
    /// All that can be read here by now.
    private var shown: Set<String> { Set([proposed, overtaken ? newer : nil].compactMap { $0.map { Self.key(line: $0.line) } } + needed.flatMap(\.keys)) }
    /// What went from here and comes again was changed in between: it's read anew.
    private func forget() {
        let shown = shown
        sighted = sighted.filter { shown.contains($0.key) }
    }

    /// The first part that isn't read yet, and what of it isn't.
    private var next: (part: Part, keys: [String])? {
        for (part, keys) in needed {
            let left = keys.filter { sighted[$0] == nil }
            if !left.isEmpty { return (part, left) }
        }
        return nil
    }
    var unseen: Part? { next?.part }
    var unread: [String] { next?.keys ?? [] }
    /// What was missing stands in sight just now, and is read in a moment.
    var comes: Bool { needed.contains { $0.keys.contains { sighted[$0] == .comes } } }

    /// All that an answer here is to, but for the line in the box, which changes by your own hand alone. Whatever is new in it was
    /// never read by the press that comes with it: the second of two quick taps on Save.
    var standing: String { "\(view) \(newer.map { "\($0)" } ?? "") \(error ?? "") \(unseen.map { "\($0)" } ?? "")" }

    /// "Use this line": what's proposed goes in the box, where it can still be changed.
    func useProposed() { if let p = proposed, p.seen { line = p.line } }
    func useNewer() { if let newer { line = newer.line } }

    /// What a press on Save does, on its button: it saves only what has been in sight, and takes you to the rest first.
    /// While another line than yours is proposed, it says that yours stays, until you take that one or write another.
    var saves: String {
        if slow { return "Saving…" }
        switch unseen {
        case .command, .proposed: return "Look at the Whole Command First"
        case .variables: return unread.count == 1 ? "Look at the Variable First" : "Look at the Variables First"
        case nil: break
        }
        if none { return files.contains { ticked.contains($0.path) } ? "Save the Files Only" : "Save" }
        guard let p = proposed, line == stood, line != p.line else { return "Save" }
        return "Keep Mine"
    }

    /// What stands first: what there is to see, and that nothing runs yet, until what's here does. `now` is nil once it does.
    var first: (now: String?, then: String) { SetupWords.opens(view, line: line, newer: overtaken && newer != nil && newer?.line != line, on: machine) }

    /// Nobody has answered this yet, or not as it is now: closing it is no answer.
    var asked: Bool { view.state == .ask || view.state == .changed }

    /// The other answer, on its button. Nil: there's no setup to do without.
    var without: String? {
        switch view.state {
        case .none: nil
        case .set: "Remove Setup"
        case .ask, .changed, .other: "No Setup for This Project"
        }
    }

    /// Saves the line and the files ticked, or no setup at all. Whether it was taken.
    func save(none: Bool = false) async -> Bool {
        guard !busy, none || (unseen == nil && !comes), door.takes(standing) else { return false }
        let rows = none ? [] : files.filter { ticked.contains($0.path) }
        let command = none || self.none ? nil : line
        // Nothing at all is no answer: that there's to be none is one of its own.
        guard none || command != nil || !rows.isEmpty else {
            error = "Write a command, or turn on a file to copy. \(without.map { "For neither, choose “\($0)”." } ?? "There’s no setup now.")"
            return false
        }
        busy = true
        error = nil
        let long = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(400))
            if !Task.isCancelled { self?.slow = true }
        }
        defer {
            long.cancel()
            (busy, slow) = (false, false)
        }
        func saved(_ now: CheckoutSetupDTO) -> Bool {
            view = now
            overtaken = false
            forget()
            answered(now)
            return true
        }
        do {
            return saved(try await api.answerSetup(CheckoutSetupAnswer(cwd: cwd, command: command, files: rows.map(\.path), secrets: rows.filter(\.secret).map(\.path), proposal: view.proposal?.id, env: command == nil ? nil : view.env?.id, at: view.at)))
        } catch {
            let wrapped = APIError.wrap(error), said = wrapped.message
            // No word of it is no word that it wasn't saved: looked at, and then it's known.
            let now = try? await api.checkoutSetup(cwd)
            if let now, now.at != view.at, SetupWords.holds(now, command: command, files: rows.map(\.path)) { return saved(now) }
            self.error = said.prefix(1).uppercased() + said.dropFirst() + (said.last.map { ".!?".contains($0) } == true ? "" : ".")
            if case .transport = wrapped, now == nil { self.error! += " It may have been saved: the next Save looks first." }
            // Something there isn't as it was shown: what it is now.
            if let now {
                if now.proposal?.id != view.proposal?.id { stood = line }
                if let differs = SetupWords.meanwhile(view, now) { (newer, overtaken, self.differs) = (now.command, true, differs) }
                // Ticked when it held none: Save isn't a yes to that.
                let secrets = files.filter(\.secret).map(\.path)
                ticked.subtract(now.offered.filter { $0.secret && !secrets.contains($0.path) }.map(\.path))
                view = SetupWords.since(shown: view, now)
                forget()
                changes += 1
                answered(now)
            }
            return false
        }
    }
}
