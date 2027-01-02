import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

struct LocalHostConfigTests {
    @Test func nodeVersionParsingAndMinimumCheck() {
        #expect(LocalHostConfig.parseNodeVersion("v26.1.0\n")?.major == 26)
        #expect(LocalHostConfig.parseNodeVersion("v26.1.0\n")?.minor == 1)
        #expect(LocalHostConfig.isNodeSupported("v26.0.0"))
        #expect(LocalHostConfig.isNodeSupported("v23.6.0"))
        #expect(LocalHostConfig.isNodeSupported("24.11.2"))
        #expect(!LocalHostConfig.isNodeSupported("v23.5.9"))
        #expect(!LocalHostConfig.isNodeSupported("v22.14.0"))
        #expect(!LocalHostConfig.isNodeSupported("not-a-version"))
    }

    @Test func aNewMacsGitIsAStubUntilAppleToolsAreInstalled() {
        #expect(LocalHostConfig.isAppleStub("/usr/bin/git", developerDir: nil))
        #expect(LocalHostConfig.isAppleStub("/usr/bin/git", developerDir: ""))
        #expect(!LocalHostConfig.isAppleStub("/usr/bin/git", developerDir: "/Library/Developer/CommandLineTools"))
        #expect(!LocalHostConfig.isAppleStub("/opt/homebrew/bin/git", developerDir: nil))
    }

    @Test func onlyTheMissingToolsAreInstalledAndHomebrewFirstWhenThereIsNone() {
        let prereqs: [LocalHostConfig.Prereq] = [
            .init(id: "git", name: "Git", brewFormula: "git", path: "/usr/bin/git", version: "2.48", satisfied: true, detail: "Ready"),
            .init(id: "tmux", name: "tmux", brewFormula: "tmux", path: nil, version: nil, satisfied: false, detail: "Missing"),
            .init(id: "node", name: "Node.js", brewFormula: "node", path: "/opt/homebrew/bin/node", version: "v20.11.0", satisfied: false, detail: "Needs 23.6+"),
            .init(id: "pnpm", name: "pnpm", brewFormula: "pnpm", path: nil, version: nil, satisfied: false, detail: "Missing"),
        ]
        #expect(LocalHostConfig.missingFormulas(prereqs) == ["tmux", "node", "pnpm"])
        #expect(LocalHostConfig.missingFormulas([prereqs[0]]) == [])

        let with = LocalHostConfig.toolsArguments(brewPath: "/opt/homebrew/bin/brew", formulas: ["tmux"])
        #expect(with.first == "-c")
        #expect(Array(with.dropFirst(2)) == ["ah-setup", "/opt/homebrew/bin/brew", "tmux"])
        // An empty name for brew is what makes the script install it.
        #expect(Array(LocalHostConfig.toolsArguments(brewPath: nil, formulas: ["tmux"]).dropFirst(2)) == ["ah-setup", "", "tmux"])
    }

    @Test func anIntelMacWithoutHomebrewIsToldBeforeAnythingStarts() {
        #expect(LocalHostConfig.homebrewRefuses(machine: "x86_64", brewPath: nil, missing: ["tmux"]))
        #expect(!LocalHostConfig.homebrewRefuses(machine: "x86_64", brewPath: "/usr/local/bin/brew", missing: ["tmux"]))
        #expect(!LocalHostConfig.homebrewRefuses(machine: "x86_64", brewPath: nil, missing: []))
        #expect(!LocalHostConfig.homebrewRefuses(machine: "arm64", brewPath: nil, missing: ["tmux"]))
    }

    @Test func homebrewIsNotToldItRunsByItself() {
        let environment = LocalHostConfig.toolsEnvironment(["CI": "1", "NONINTERACTIVE": "1", "NO_COLOR": "1", "USER": "me"], home: "/Users/me", path: "/usr/bin")
        #expect(environment["CI"] == nil && environment["NONINTERACTIVE"] == nil && environment["NO_COLOR"] == nil)
        #expect(environment["USER"] == "me" && environment["HOME"] == "/Users/me" && environment["PATH"] == "/usr/bin")
        #expect(environment["TERM"] == "xterm-256color")
    }

    @Test func setupCodeParsesFromNoisyOutput() {
        let output = """
        [ah] generating one-time setup code
        UB5NF-GH4XT
        """
        #expect(LocalHostConfig.parseSetupCode(from: output) == "UB5NF-GH4XT")
        #expect(LocalHostConfig.parseSetupCode(from: "no code here") == nil)
    }

    @Test func tailscaleURLParsing() {
        #expect(LocalHostConfig.parseTailscaleURL(from: "Serving at https://mac-studio.tail1234.ts.net\n")?.absoluteString == "https://mac-studio.tail1234.ts.net")
        #expect(LocalHostConfig.parseTailscaleURL(from: "http://127.0.0.1:7681") == nil)
        #expect(LocalHostConfig.parseTailscaleActionURL(from: "Serve is not enabled. Visit https://login.tailscale.com/f/serve?node=abc123 to enable it.")?.absoluteString == "https://login.tailscale.com/f/serve?node=abc123")
    }

    @Test func launchAgentPlistsAreValidPropertyLists() throws {
        let tmuxXML = LocalHostConfig.tmuxLaunchAgentPlist(
            home: "/Users/alice",
            tmuxPath: "/opt/homebrew/bin/tmux",
            pathEnv: "/opt/homebrew/bin:/usr/bin:/bin"
        )
        let tmuxPlist = try #require(try PropertyListSerialization.propertyList(from: Data(tmuxXML.utf8), format: nil) as? [String: Any])
        #expect(tmuxPlist["Label"] as? String == LocalHostConfig.tmuxLabel)
        #expect(tmuxPlist["AbandonProcessGroup"] as? Bool == true)
        #expect(tmuxPlist["ProgramArguments"] as? [String] == ["/opt/homebrew/bin/tmux", "start-server", ";", "set-option", "-s", "exit-empty", "off"])

        let serverXML = LocalHostConfig.serverLaunchAgentPlist(
            home: "/Users/alice",
            checkoutPath: "/Users/alice/.local/share/ah/server",
            nodePath: "/opt/homebrew/bin/node",
            pathEnv: "/opt/homebrew/bin:/usr/bin:/bin"
        )
        let serverPlist = try #require(try PropertyListSerialization.propertyList(from: Data(serverXML.utf8), format: nil) as? [String: Any])
        #expect(serverPlist["Label"] as? String == LocalHostConfig.serverLabel)
        #expect(serverPlist["WorkingDirectory"] as? String == "/Users/alice/.local/share/ah/server")
        // Restarted when it fails, as ah.service's Restart=on-failure: a stop stays stopped.
        #expect(serverPlist["KeepAlive"] as? [String: Bool] == ["SuccessfulExit": false])
        #expect(serverPlist["AbandonProcessGroup"] as? Bool == true)
        #expect(serverPlist["ProgramArguments"] as? [String] == ["/opt/homebrew/bin/node", "bin/ah.js", "serve"])
        // Nothing in it changes where ah listens: it binds loopback by itself.
        #expect(!serverXML.contains("AH_HOST") && !serverXML.contains("0.0.0.0"))
    }

    /// An update, its watchdog and Settings → System restart ah through these; without them it
    /// calls systemctl, which a Mac hasn't.
    @Test func serverJobCarriesLaunchdCommands() throws {
        let xml = LocalHostConfig.serverLaunchAgentPlist(home: "/Users/alice", checkoutPath: "/Users/alice/code/ah", nodePath: "/opt/homebrew/bin/node", pathEnv: "/usr/bin")
        let plist = try #require(try PropertyListSerialization.propertyList(from: Data(xml.utf8), format: nil) as? [String: Any])
        let env = try #require(plist["EnvironmentVariables"] as? [String: String])
        #expect(env["HOME"] == "/Users/alice")
        #expect(env["AH_RESTART_CMD"] == "/bin/launchctl kickstart -k gui/$(id -u)/dev.ealush.ah")
        #expect(env["AH_STOP_CMD"] == "/bin/launchctl bootout gui/$(id -u)/dev.ealush.ah")
        #expect(env["AH_START_CMD"] == "/bin/launchctl bootstrap gui/$(id -u) '/Users/alice/Library/LaunchAgents/dev.ealush.ah.plist'")
        #expect(env["AH_UPDATE_LOG_CMD"] == "/usr/bin/tail -n 40 '/Users/alice/.local/state/ah/ah.log'")
    }

    @Test func plistValuesAreEscaped() throws {
        let xml = LocalHostConfig.serverLaunchAgentPlist(home: "/Users/a&b", checkoutPath: "/Users/a&b/<ah>", nodePath: "/opt/homebrew/bin/node", pathEnv: "/usr/bin")
        let plist = try #require(try PropertyListSerialization.propertyList(from: Data(xml.utf8), format: nil) as? [String: Any])
        #expect(plist["WorkingDirectory"] as? String == "/Users/a&b/<ah>")
    }
}
