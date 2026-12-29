import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// How a session's own checkout was set up (docs/spec/18-checkouts.md, CHK-7): the words, and running it again.

@Test func aSessionSaysHowItsSetupWent() throws {
    func says(_ state: String, exit: Int? = nil, why: String? = nil, left: String = "", who: String = "agent") throws -> SetupWords.Says? {
        let json = #"{"state":"\#(state)","at":100,"command":"make","exit":\#(exit.map(String.init) ?? "null"),"why":\#(why.map { "\"\($0)\"" } ?? "null"),"left":[\#(left)],"again":null}"#
        return SetupWords.says(try JSONDecoder().decode(SessionSetupDTO.self, from: Data(json.utf8)), who: who)
    }
    let done = try says("done")
    #expect(SetupWords.says(nil) == nil && done == nil)
    #expect(try says("running")?.since == 100)
    let failed = try #require(try says("failed", exit: 2))
    #expect(failed.says == "Setup failed" && failed.failed && failed.exit == 2 && failed.note == "The agent started without it, so what it installs or makes may be missing here.")
    #expect(failed.title(again: true) == "Setup runs again" && failed.detail(again: true, on: "attic") == "The agent goes on beside it.", "not how it ended before")
    #expect(failed.title(again: false) == "Setup failed" && failed.detail(again: false, on: "attic").hasSuffix("missing here. It ran on attic: what it said is there."))
    let stopped = try says("failed", exit: 130)
    #expect(stopped?.says == "Setup stopped" && stopped?.failed == false, "you stopped it")
    #expect(try says("without", why: "changed")?.note == "It started without one. The setup this project proposes has changed, and nobody has looked at it yet.")
    #expect(failed.speaksUp(again: false, hidden: false) && !failed.speaksUp(again: false, hidden: true) && failed.speaksUp(again: true, hidden: true))
    let running = try #require(try says("running")), without = try #require(try says("without"))
    #expect(running.speaksUp(again: false, hidden: true) && !without.speaksUp(again: false, hidden: false))
    #expect(try says("running", why: "Nothing of it has run. To run it, enter this: source /home/me/go") == nil, "one that waits for you is a request, which says it")
    let left = #"{"path":".env","why":"isn’t there"}"#
    let lacks = try says("done", left: left)
    #expect(lacks?.says == "1 file not copied" && lacks?.note == ".env isn’t there.")
    let unknown = try #require(try says("finished-somehow"), "a state this build doesn't know")
    #expect(unknown.says == "Setup may be unfinished" && unknown.ran == 100 && unknown.detail(again: false).hasPrefix("It ran ") && unknown.detail(again: false).hasSuffix(". How it ended wasn’t seen, so what it installs or makes may be missing here."))
}

// As the tools print them; the same as the web's (`apps/server/test/setup-says.test.ts`).
@Test(arguments: [
    ("Error: ERR_PNPM_FETCH_404\n\n  × installing dependencies\n  ╰─▶ Failed to resolve dependency tree: GET https://registry.example/harbor-tariffs: Not Found - 404\n      \n      Failed to resolve harbor-tariffs@^2.1.0\n  help: harbor-tariffs is not in the npm registry, or you have no permission to fetch it.\n\n        No authorization header was set for the request.\n",
     "Failed to resolve dependency tree: GET https://registry.example/harbor-tariffs: Not Found - 404"),
    ("npm warn deprecated inflight@1.0.6: leaks memory: error-prone\nnpm error code E404\nnpm error 404 Not Found - GET https://registry.example/harbor-tariffs - Not found\nnpm error A complete log of this run can be found in: /home/me/.npm/_logs/debug-0.log\n",
     "npm error 404 Not Found - GET https://registry.example/harbor-tariffs - Not found"),
    ("warning: unused import: `std::fs`\nerror[E0432]: unresolved import `tariffs`\nerror: could not compile `harbor` (bin \"harbor\") due to 1 previous error\n", "error[E0432]: unresolved import `tariffs`"),
    ("Traceback (most recent call last):\n    import tariffs\nModuleNotFoundError: No module named 'tariffs'\n", "ModuleNotFoundError: No module named 'tariffs'"),
    ("Found 0 errors.\nsrc/error.ts done\nleft with work to do\n", "left with work to do"),
    ("Error: ERR_SOMETHING\nbye\n", "Error: ERR_SOMETHING"),
    ("took it all away\n\n", "took it all away"),
    ("\n \n", ""),
])
func whyASetupFailedIsTheLineThatSaysIt(said: String, why: String) {
    #expect(SetupWords.reason(said) == why)
}

@Test func whatAnOlderHostDoesntSayIsNothing() throws {
    let old = try JSONDecoder().decode(SessionDTO.self, from: Data(#"{"id":"@1","uid":"a","name":"a","statusSource":"hook","project":"p","projectPath":"~/p","status":"idle"}"#.utf8))
    #expect(old.setup == nil)
}

@Test func runningItAgainNamesTheLineYouWereShown() async throws {
    let host = SetupHost()
    host.now = #"{"command":"pnpm install","said":"No such package","cut":false,"now":{"command":"pnpm install --offline","env":{"id":"e1","names":["CI"],"lines":[{"line":"CI=1","drawn":[{"text":"CI=1"}],"secret":false}]},"why":null,"root":"~/copies/box-one","project":"~/code/box"}}"#
    let api = APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: nil, onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c"))
    let said = try await api.setupSaid("s1")
    #expect(said.now.command == "pnpm install --offline" && said.command == "pnpm install")
    #expect(said.now.root == "~/copies/box-one" && said.now.project == "~/code/box", "where it runs, and whose it is")
    try await api.setUpAgain("s1", command: said.now.command!, env: said.now.env?.id)
    #expect(host.sent.first?["command"] as? String == "pnpm install --offline")
    host.now = #"{"command":"pnpm install","said":null,"cut":false,"now":{"command":null,"why":"This project’s setup has no command any more."}}"#
    #expect(try await api.setupSaid("s1").now.why == "This project’s setup has no command any more.")
    // Its own copy is gone: it runs nowhere.
    host.now = #"{"command":"pnpm install","said":null,"cut":false,"now":{"command":null,"env":null,"why":"Its checkout is gone, so its setup runs nowhere.","root":null,"project":"~/code/box"}}"#
    #expect(try await api.setupSaid("s1").now.root == nil)
    // One that started without a setup has none that ran, and its project's can be looked at all the same.
    host.now = #"{"command":null,"said":null,"cut":false,"now":{"command":"make","why":null,"project":"~/code/box"}}"#
    let without = try await api.setupSaid("s1")
    #expect(without.command == nil && without.now.command == "make" && without.now.project == "~/code/box")
}

@Test func lastWordsWithAKeyInThemWaitForAPress() {
    let key = "ghp_" + String(repeating: "k3Yh", count: 9)
    #expect(SetupWords.openly(SetupWords.reason("installing\nerror: the registry said no to \(key) just now\n")) == nil)
    #expect(SetupWords.openly(SetupWords.reason("error: the registry said no to you just now")) == "error: the registry said no to you just now")
}

/// Its page lies over the chat's Send: the second of two quick taps on Save sent a draft.
@MainActor
@Test func whatTheSetupPageLayOverTakesNoTapForAMoment() async throws {
    let api = APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: SetupHost(), credentials: AccountCredentials(token: nil, onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c"))
    let session = SessionModel(key: "s1", hub: HubStore(api: api), outbox: Outbox(), surface: .gui)
    #expect(!session.settles)
    let went = Date()
    session.setupPageWent()
    #expect(session.settles)
    for _ in 0..<1000 where session.settles { try await Task.sleep(for: .milliseconds(10)) }
    #expect(!session.settles && Date().timeIntervalSince(went) >= SetupWords.rest)
}
