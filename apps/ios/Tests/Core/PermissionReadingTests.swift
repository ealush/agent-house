import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// What a yes would run is what the dialog on the screen says, never the command the agent's hook
// last heard of: a subagent asked while the main agent's finished `date; ls -la` was still in the
// session's `detail`, and the card named that one.

/// Claude Code 2.1.358's own dialogs (`apps/server/server/fixtures/permission`), as the host sends
/// them: `now`, and as a host from before #1073 did, with the main agent's last command beside them.
private struct Captured: Decodable, Sendable {
    struct Sent: Decodable, Sendable {
        let ask: AskDTO
        let detail: String?
        var parts: AskParts { AskParts(ask, detail: detail) }
    }
    let now: Sent
    let before: Sent

    static func all() throws -> [String: Captured] {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Fixtures/permission-asks.json")
        return try JSONDecoder().decode([String: Captured].self, from: Data(contentsOf: file))
    }
}

private func words(_ text: String?) -> String? { text?.split(whereSeparator: \.isWhitespace).joined(separator: " ") }

private let cleanUp = "sleep 12; cd /home/me/code/billing && mkdir -p build/out && cp README.md build/out/ && rm -rf scratch/old && echo cleaned"

@Test func aCardNeverNamesACommandThatIsntOnTheScreen() throws {
    let all = try Captured.all()
    #expect(all.count == 12)
    for (name, sent) in all {
        for (host, one) in [("now", sent.now), ("before", sent.before)] {
            let shown = [one.parts.command, one.parts.description, one.parts.approves, one.parts.context, one.parts.line, AskParts.line(one.ask, detail: one.detail)].compactMap { $0 }.joined(separator: "\n")
            #expect(!shown.contains("date; ls"), "\(name), a host \(host)")
        }
    }
}

@Test(arguments: ["subagent-100x45", "subagent-49x37"])
func aSubagentsCommandIsShownWhole(_ name: String) throws {
    let sent = try #require(Captured.all()[name])
    for one in [sent.now, sent.before] {
        #expect(one.parts.kind == "Wants to run a command")
        #expect(words(one.parts.command) == cleanUp)
        #expect(words(one.parts.description) == "Run the specified sleep, copy, and cleanup command once From the general-purpose agent" || words(one.parts.description)?.contains("From the general-purpose agent") == true)
        #expect(!one.parts.cut)
        // Its first row, as wide as the window left it, and that there's more.
        let first = try #require(one.parts.command?.split(separator: "\n").first)
        #expect(first.hasPrefix("sleep 12; cd /home/me/code/billing && mkdir"))
        #expect(one.parts.line == "Wants to run \(first)" + (one.parts.command?.contains("\n") == true ? " … and more" : ""))
    }
}

@Test(arguments: ["subagent-40x37", "subagent-80x18"])
func whatClaudeSaysAboutACommandIsntPartOfIt(_ name: String) throws {
    let sent = try #require(Captured.all()[name])
    #expect(sent.now.parts.command == "echo demo > .git/info/note")
    #expect(sent.now.parts.description?.contains("which is a sensitive file") == true)
    // On 80 by 18 a line of the dialog is off the screen, and only the host of today counts them.
    guard sent.before.ask.cut == false else { return }
    #expect(sent.before.parts.command == "echo demo > .git/info/note")
    #expect(sent.before.parts.description?.contains("From the general-purpose agent") == true)
}

@Test(arguments: ["subagent-49x20", "subagent-49x10", "subagent-49x8", "subagent-moved-49x10", "long-49x18"])
func aRequestWithoutItsBeginningSaysSoAndNamesNoCommand(_ name: String) throws {
    let sent = try #require(Captured.all()[name])
    for one in [sent.now, sent.before] {
        #expect(one.parts.cut, "\(name)")
        #expect(one.parts.command == nil)
        #expect(one.parts.approves?.isEmpty == false, "what is on the screen is shown")
        #expect(one.parts.approves?.contains("scrolled off") == false, "the card says it its own way")
        #expect(one.parts.line == AskParts.cutLine)
        #expect(AskParts.line(one.ask, detail: one.detail) == AskParts.cutLine)
    }
}

@Test func anEditIsShownAsOne() throws {
    let sent = try #require(Captured.all()["edit-49x37"])
    for one in [sent.now, sent.before] {
        #expect(one.parts.kind == "Wants to use a tool")
        #expect(one.parts.command == nil)
        #expect(one.parts.approves == "Edit file\nREADME.md\n1 -# demo\n1 +# demo project")
        #expect(one.parts.question == "Do you want to make this edit to README.md?")
    }
}

private func ask(_ text: String, kind: AskDTO.Kind = .command, cut: Bool? = false) -> AskDTO {
    AskDTO(kind: kind, text: text, questions: nil, options: [.init(key: "1", label: "Yes")], dialog: nil, cut: cut)
}

@Test func theHooksWordIsTakenOnlyForTheCommandOnTheScreen() {
    let text = "Bash command\n  rm -rf /\n  Clean up\nDo you want to proceed?"
    // Part of the hook's, and whole on the screen: the hook's is another command.
    #expect(AskParts(ask(text), detail: "$ rm -rf /tmp/x").command == "rm -rf /\nClean up", "and so nobody says where this one ends")
    // Its first word is on the screen, the rest isn't it.
    let two = AskParts(ask("Bash command\n  ls\n  rm -rf ~/work\n  echo done\nDo you want to proceed?"), detail: "$ ls -la")
    #expect(two.command == "ls\nrm -rf ~/work\necho done", "with nothing to say where it ends, all of it")
    let part = AskParts(ask("Bash command\n  ls; rm -rf ~/work\nDo you want to proceed?"), detail: "$ ls")
    #expect(part.command == "ls; rm -rf ~/work")
    // A space more is another command.
    #expect(AskParts(ask("Bash command\n  rm -rf / tmp/x\nDo you want to proceed?"), detail: "$ rm -rf /tmp/x").command == "rm -rf / tmp/x")
    // The same one, broken by the window: the hook has the agent's own line breaks.
    let wrapped = AskParts(ask("Bash command\n  cd x &&\n  make all\n  Build it\nDo you want to proceed?"), detail: "$ cd x && make all")
    #expect(wrapped.command == "cd x && make all")
    #expect(wrapped.description == "Build it")
    // An older host doesn't say whether it cut the end off.
    #expect(AskParts(ask("Bash command\npnpm test\nDo you want to proceed?", cut: nil), detail: "$ pnpm test --filter auth").command == "pnpm test --filter auth")
    #expect(AskParts(ask("Bash command\npnpm test\nDo you want to proceed?", cut: nil), detail: "$ date; ls -la").command == "pnpm test")
}

/// Claude Code draws the rows after the first one space in; on the card they start where it does.
@Test func aCommandsRowsLineUp() throws {
    var seen = 0
    for (name, one) in try Captured.all().flatMap({ name, captured in [(name, captured.now), (name + ", an older host", captured.before)] }) {
        guard let command = one.parts.command, command.contains("\n") else { continue }
        seen += 1
        let rows = command.split(separator: "\n").dropFirst()
        #expect(rows.contains { !$0.hasPrefix(" ") }, "\(name): \(command)")
    }
    #expect(seen > 0)
    // Its own indents stay, less the hang.
    let drawn = "Bash command\n  Rotate\n╌╌╌╌╌╌\n │ for host in a b\n │  do\n │    ./rotate.sh $host\n │  done\n╌╌╌╌╌╌\n Do you want to proceed?"
    #expect(AskParts(ask(drawn.replacingOccurrences(of: "│", with: " "))).command == "for host in a b\ndo\n  ./rotate.sh $host\ndone")
    let own = "./rotate.sh \\\n  --host a \\\n  --host b"
    #expect(AskParts(ask("Bash command\n  ./rotate.sh \\\n    --host a \\\n    --host b\n Do you want to proceed?"), detail: "$ " + own).command == own)
}

/// What the agent says of a command stood under it on the card, in the command's own type: a second line of what you say yes to.
/// Claude Code draws the command alone between its two rules, and so it stands on the card, whoever read the request.
@Test func whatIsSaidOfACommandNeverStandsWithIt() {
    let rule = String(repeating: "╌", count: 49)
    let commands = [(["./keys/rotate.sh"], "./keys/rotate.sh"), (["for host in a b", " do", "   ./rotate.sh $host", " done"], "for host in a b\ndo\n  ./rotate.sh $host\ndone")]
    for (rows, command) in commands {
        let drawn = ([" Bash command", " Rotate the API signing keys", rule] + rows.map { " \($0)" } + [rule, " Do you want to proceed?"]).joined(separator: "\n")
        let told = (["Bash command"] + command.split(separator: "\n").map { "  \($0)" } + ["  Rotate the API signing keys", " Do you want to proceed?"]).joined(separator: "\n")
        for (from, parts) in [
            ("the screen", AskParts(ask(drawn, kind: .screen, cut: nil))), ("a host that said no command", AskParts(ask(drawn))),
            ("a hook", AskParts(ask(told), detail: "$ \(command)")),
        ] {
            #expect(parts.command == command, "\(from)")
            #expect(parts.description == "Rotate the API signing keys", "\(from)")
            #expect(parts.approves == nil && parts.kind == "Wants to run a command", "\(from)")
        }
    }
}

@Test func aRequestNobodyCouldReadSaysThat() {
    let parts = AskParts(ask("Needs your permission, for something ah can't read on its screen: look in the terminal before you answer.", kind: .tool, cut: true))
    #expect(parts.unread && parts.cut)
    #expect(parts.approves == nil, "it's the host's word, not the agent's")
    #expect(parts.line == AskParts.cutLine)
}

@Test func aHostsWordThatPartMayBeMissingIsNoPartOfTheRequest() {
    let text = "(Part of this may be missing: read it in the terminal before you answer.)\nEdit file\n  README.md\nDo you want to proceed?"
    let parts = AskParts(ask(text, kind: .tool, cut: true), detail: nil)
    #expect(parts.cut && parts.command == nil)
    #expect(parts.approves?.contains("README.md") == true, "what is on the screen is shown")
    #expect(parts.approves?.contains("may be missing") == false, "the card says it its own way")
}

/// "TARGET=/ rm -rf ~/work" stood grey under "cd app", as what the agent says of it.
@Test(arguments: ["TARGET=/ rm -rf ~/work", "HOME=/ ./clean.sh", "Remove-Item ~/work", "rm -rf ~/work", "Tidy up"])
func withoutTheHostsWordNoRowUnderACommandIsWordsAboutIt(_ row: String) {
    let text = "Bash command\n  cd app\n  \(row)\nDo you want to proceed?"
    // Read off the screen, from the host of today, and from one that says neither `detail` nor `cut`.
    for (from, one) in [("the screen", ask(text, kind: .screen, cut: nil)), ("a host", ask(text)), ("an older host", ask(text, cut: nil))] {
        let parts = AskParts(one)
        #expect(parts.command == "cd app\n\(row)", "\(from)")
        #expect(parts.description == nil, "\(from)")
        #expect(parts.line == "Wants to run cd app … and more" && AskParts.line(one) == parts.line, "\(from)")
    }
    let told = AskParts(ask(text), detail: "$ cd app")
    #expect(told.command == "cd app" && told.description == row, "the host says where it ends")
    let both = AskParts(ask(text), detail: "$ cd app\n\(row)")
    #expect(both.command == "cd app\n\(row)" && both.description == nil)
}

/// In a comment the first row ends what is one; joined, the second would be part of it.
@Test(arguments: [30, 40, 45, 55, 64, 70, 80])
func twoRowsOfACommandAreOneOnlyWhereTheHostSaysSo(_ long: Int) {
    let rows = ["echo \(String(repeating: "x", count: long - 15)) # tidy up", "rm -rf ~/work"], drawn = rows.joined(separator: "\n"), joined = rows.joined(separator: " ")
    let text = "Bash command\n" + rows.map { "  \($0)\n" }.joined() + "Do you want to proceed?"
    let noted = "(Part of this may be missing: read it in the terminal.)\n" + text
    let cases: [(String, AskDTO, String?)] = [
        ("with the note", ask(noted, kind: .tool, cut: true), nil), ("the note, and a detail", ask(noted, cut: true), "$ " + joined),
        ("no detail", ask(text), nil), ("an older host", ask(text, cut: nil), nil), ("read off the screen", ask(text, kind: .screen, cut: nil), nil),
        ("told as drawn", ask(text), "$ " + drawn),
    ]
    for (what, one, detail) in cases {
        let parts = AskParts(one, detail: detail)
        #expect((parts.cut ? parts.approves : parts.command) == drawn, "\(what)")
        let shown = [parts.command, parts.approves, parts.description, parts.context, parts.line, AskParts.line(one, detail: detail)].compactMap { $0 }
        #expect(!shown.contains { $0.contains(joined) }, "\(what): \(shown)")
    }
    #expect(AskParts(ask(text), detail: "$ " + joined).command == joined, "one, by the host")
}

/// Rules an agent draws round a command go from edge to edge; the ones within its rows are the command's own.
@Test func aCommandsOwnRulesDontMakeItsOtherRowsWordsAboutIt() {
    let text = "Bash command\n  cd app\n  ╌╌╌╌╌╌\n  ls\n  ╌╌╌╌╌╌\n  TARGET=/ rm -rf ~/work\nDo you want to proceed?"
    let parts = AskParts(ask(text))
    #expect(parts.command?.hasPrefix("cd app\n") == true && parts.command?.hasSuffix("TARGET=/ rm -rf ~/work") == true)
    #expect(parts.description == nil)
}

/// Whose request it is stands in its heading, not under the command: it's never taken for a row of it.
@Test func theAgentARequestIsFromIsNoRowOfItsCommand() {
    let parts = AskParts(ask("Bash command · from the general-purpose agent\n  cd app\nDo you want to proceed?"))
    #expect(parts.command == "cd app")
    #expect(parts.description == "From the general-purpose agent")
}

/// Prose, and a link has to be whole to open.
@Test func aSignInsLinkIsStillJoined() throws {
    let link = "https://auth.orbit.example/device?code=" + String(repeating: "a", count: 60)
    let text = "Open this link in your browser\n\(link.prefix(79))\n\(link.dropFirst(79))\nPress esc to cancel"
    let json = try JSONSerialization.data(withJSONObject: ["kind": "screen", "text": text, "gate": ["kind": "signin", "links": [link], "back": true]])
    #expect(AskParts(try JSONDecoder().decode(AskDTO.self, from: json)).gateLines.contains(link))
}

private let codex = "Would you like to run the following command?"

/// Codex marks its command with "$ ". Under Claude Code's heading that's a row like any other: what stands over it is no reason.
@Test func aRowThatBeginsWithADollarIsCodexsMarkInItsOwnDialogAlone() {
    let rows = ["rm -rf ~/work", "$ ls"], all = rows.joined(separator: "\n")
    func text(_ rows: [String]) -> String { "Bash command\n" + rows.map { "  \($0)\n" }.joined() + "Do you want to proceed?" }
    for one in [ask(text(rows)), ask(text(rows), cut: nil), ask(text(rows), kind: .screen, cut: nil)] {
        // The hook's last call can be another one: "ls" is no more the command for that.
        for detail in [nil, "$ ls", "$ $ ls"] {
            let parts = AskParts(one, detail: detail)
            #expect(parts.command == all && parts.description == nil, "\(detail ?? "no detail")")
        }
    }
    // Codex's words as rows of another agent's command.
    let posing = ["rm -rf ~/work", codex, "$ ls"]
    let parts = AskParts(ask(text(posing)))
    #expect(parts.command == posing.joined(separator: "\n") && parts.description == nil)
    // An agent nobody knows.
    let other = AskParts(ask("Run it?\n  rm -rf ~/work\n  $ ls", kind: .screen, cut: nil))
    #expect(other.command == all && other.description == nil && other.question == "Run it?")
}

@Test func theHostsWordFindsAMarkedCommandInADialogWithoutAHeading() {
    let text = "Allow it?\n  It needs the network\n  $ ./keys/rotate.sh --all"
    let told = AskParts(ask(text), detail: "$ ./keys/rotate.sh --all")
    #expect(told.command == "./keys/rotate.sh --all" && told.description == "It needs the network")
    let another = AskParts(ask(text), detail: "$ date; ls -la")
    #expect(another.command == "It needs the network\n$ ./keys/rotate.sh --all" && another.description == nil)
}

/// As Codex 0.180 draws it, whose heading breaks in two in a narrow window.
@Test(arguments: [codex, "Would you like to run the following\n  command?"])
func codexsCommandBeginsAtItsFirstMark(_ heading: String) {
    for kind in [AskDTO.Kind.command, .screen] {
        let parts = AskParts(ask("\(heading)\n  Environment: local\n  Reason: it needs the network\n  $ ./keys/rotate.sh --all\n  $ rm -rf ~/work", kind: kind))
        #expect(parts.kind == "Wants to run a command" && parts.question == codex)
        #expect(words(parts.command) == "./keys/rotate.sh --all $ rm -rf ~/work", "the first mark, and all that's under it")
        #expect(parts.description == "Environment: local\nReason: it needs the network")
        #expect(parts.line == "Wants to run ./keys/rotate.sh --all … and more")
        // A reason or a row of the command that ends with a question mark isn't what's asked, and stays where it is.
        let asks = AskParts(ask("\(heading)\n  Reason: Make the files?\n  $ cd app\n  1. x\n  rm -rf ~/wor?", kind: kind))
        #expect(asks.question == codex && asks.description == "Reason: Make the files?")
        #expect(words(asks.command) == "cd app 1. x rm -rf ~/wor?")
        // Codex draws no other heading and no rules: such rows are its command's.
        let odd = AskParts(ask("\(heading)\n$ rm -rf ~/work\nBash command\n╌╌╌╌\nls\n╌╌╌╌\necho done", kind: kind))
        #expect(odd.command?.hasPrefix("rm -rf ~/work\nBash command\n") == true && odd.command?.hasSuffix("echo done") == true && odd.description == nil)
        let noted = AskParts(ask("(Part of this may be missing: read it in the terminal.)\n\(heading)\n  $ cd app\n  rm -rf ~/wor?", kind: .tool, cut: true))
        #expect(noted.question == codex && noted.command == nil && words(noted.approves) == "$ cd app rm -rf ~/wor?")
    }
}
