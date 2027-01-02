import Foundation

/// Pure configuration, prerequisite evaluation, output parsing, and macOS LaunchAgent
/// generation for hosting `ah` locally on the same Mac. Kept portable so `swift test`
/// covers every rule on Linux and macOS.
enum LocalHostConfig {
    static let defaultPort = 7681
    static let defaultOrigin = "http://127.0.0.1:\(defaultPort)"
    static let repoURL = "https://github.com/ealush/agent-house.git"
    static let serverLabel = "dev.ealush.ah"
    static let tmuxLabel = "dev.ealush.ah-tmux"
    static let minNodeVersion = (major: 23, minor: 6)

    /// Where a managed Mac install clones `ah`, relative to `HOME`.
    static let defaultInstallRelativePath = ".local/share/ah/server"

    /// Candidate checkout locations checked in priority order, relative to `HOME`.
    static let candidateRelativePaths = [
        ".local/share/ah/server",
        "code/ah",
        "code/agent-house",
        "Code/ah",
        "Code/agent-house",
    ]

    /// Standard Homebrew/mise/system directories searched when launched from Finder/Dock.
    static func searchPaths(home: String, extra: [String] = []) -> [String] {
        var seen: Set<String> = []
        let raw = extra + [
            "\(home)/.local/share/mise/shims",
            "\(home)/.local/bin",
            "/opt/homebrew/bin",
            "/opt/homebrew/sbin",
            "/usr/local/bin",
            "/usr/bin",
            "/bin",
            "/usr/sbin",
            "/sbin",
        ]
        return raw.filter { !$0.isEmpty && seen.insert($0).inserted }
    }

    struct Prereq: Equatable, Identifiable, Sendable {
        let id: String
        let name: String
        let brewFormula: String
        let path: String?
        let version: String?
        let satisfied: Bool
        let detail: String
    }

    /// Parses Node's `node -v` output (e.g. `v26.1.0\n` or `23.6.0`).
    static func parseNodeVersion(_ raw: String) -> (major: Int, minor: Int)? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let stripped = trimmed.hasPrefix("v") || trimmed.hasPrefix("V") ? String(trimmed.dropFirst()) : trimmed
        let parts = stripped.split(separator: ".")
        guard parts.count >= 2, let major = Int(parts[0]), let minor = Int(parts[1]) else { return nil }
        return (major, minor)
    }

    static func isNodeSupported(_ raw: String) -> Bool {
        guard let v = parseNodeVersion(raw) else { return false }
        if v.major != minNodeVersion.major { return v.major > minNodeVersion.major }
        return v.minor >= minNodeVersion.minor
    }

    /// A new Mac has a `git` in `/usr/bin` that isn't Git: until Apple's command line tools are
    /// installed (`xcode-select -p` names their folder), it only offers to install them.
    static func isAppleStub(_ path: String, developerDir: String?) -> Bool {
        path.hasPrefix("/usr/bin/") && (developerDir ?? "").isEmpty
    }

    /// What Homebrew calls the missing prerequisites, in stable order.
    static func missingFormulas(_ prereqs: [Prereq]) -> [String] {
        var seen: Set<String> = []
        return prereqs.filter { !$0.satisfied }.map(\.brewFormula).filter { !$0.isEmpty && seen.insert($0).inserted }
    }

    /// Homebrew's installer ends at once where `uname -m` isn't `arm64`, so an Intel Mac without
    /// Homebrew can't be given the missing tools that way. One that has Homebrew already still can.
    static func homebrewRefuses(machine: String, brewPath: String?, missing: [String]) -> Bool {
        machine != "arm64" && brewPath == nil && !missing.isEmpty
    }

    /// `/bin/bash`'s arguments for the missing tools: Homebrew first when there is none, by its own
    /// installer as its site gives it, then the formulas. It runs in a terminal (`LocalTerminal`):
    /// the installer asks for a Return and your password.
    static func toolsArguments(brewPath: String?, formulas: [String]) -> [String] {
        ["-c", toolsScript, "ah-setup", brewPath ?? ""] + formulas
    }

    private static let toolsScript = """
    brew="$1"; shift
    if [ -z "$brew" ]; then
      installer="$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" || {
        echo "Couldn't download Homebrew. Check this Mac's connection."; exit 1; }
      /bin/bash -c "$installer" || exit 1
      for found in /opt/homebrew/bin/brew /usr/local/bin/brew; do
        if [ -x "$found" ]; then brew="$found"; break; fi
      done
      if [ -z "$brew" ]; then echo "Homebrew's installer finished, but there is no brew."; exit 1; fi
    fi
    [ $# -eq 0 ] || exec "$brew" install "$@"
    """

    /// Its environment: this app's, in a real terminal. Homebrew asks nothing, and so installs
    /// nothing that needs your password, when it thinks it runs by itself.
    static func toolsEnvironment(_ inherited: [String: String], home: String, path: String) -> [String: String] {
        var environment = inherited
        for name in ["CI", "NONINTERACTIVE", "NO_COLOR"] { environment[name] = nil }
        environment["HOME"] = home
        environment["PATH"] = path
        environment["TERM"] = "xterm-256color"
        environment["LANG"] = environment["LANG"] ?? "en_US.UTF-8"
        return environment
    }

    /// Extracts a one-time setup code (`XXXXX-XXXXX`) from `node bin/ah.js auth code` output.
    static func parseSetupCode(from output: String) -> String? {
        let pattern = #/\b([A-Z0-9]{4,8}-[A-Z0-9]{4,8})\b/#
        for line in output.split(whereSeparator: \.isNewline).reversed() {
            let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
            if let match = trimmed.firstMatch(of: pattern) {
                return String(match.1)
            }
        }
        return nil
    }

    /// Extracts a Tailscale Serve `.ts.net` HTTPS origin from `setup tailscale` or `tailscale serve status`.
    static func parseTailscaleURL(from output: String) -> URL? {
        let pattern = #/https://[A-Za-z0-9.-]+\.ts\.net\b/#
        for line in output.split(whereSeparator: \.isNewline) {
            if let match = line.firstMatch(of: pattern),
               let endpoint = try? HostEndpoint(String(match.0)) {
                return endpoint.url
            }
        }
        return nil
    }

    /// Extracts a Tailscale admin enablement link if `tailscale serve` asks the user to enable Serve first.
    static func parseTailscaleActionURL(from output: String) -> URL? {
        let pattern = #/https://login\.tailscale\.com/[^\s]+/#
        for line in output.split(whereSeparator: \.isNewline) {
            if let match = line.firstMatch(of: pattern) {
                let raw = String(match.0).trimmingCharacters(in: CharacterSet(charactersIn: ".,;:)\"'"))
                if let url = URL(string: raw) { return url }
            }
        }
        return nil
    }

    /// Minimal XML escaping for LaunchAgent plist string values.
    static func xmlEscape(_ value: String) -> String {
        value
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
            .replacingOccurrences(of: "\"", with: "&quot;")
            .replacingOccurrences(of: "'", with: "&apos;")
    }

    /// macOS LaunchAgent equivalent of `apps/server/contrib/ah-tmux.service`: starts the tmux
    /// server with `exit-empty off` and `AbandonProcessGroup` so tmux survives `ah` restarts
    /// and app quits.
    static func tmuxLaunchAgentPlist(home: String, tmuxPath: String, pathEnv: String) -> String {
        let logPath = "\(home)/.local/state/ah/tmux.log"
        return """
        <?xml version="1.0" encoding="UTF-8"?>
        <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
        <plist version="1.0">
        <dict>
            <key>Label</key>
            <string>\(xmlEscape(tmuxLabel))</string>
            <key>ProgramArguments</key>
            <array>
                <string>\(xmlEscape(tmuxPath))</string>
                <string>start-server</string>
                <string>;</string>
                <string>set-option</string>
                <string>-s</string>
                <string>exit-empty</string>
                <string>off</string>
            </array>
            <key>EnvironmentVariables</key>
            <dict>
                <key>HOME</key>
                <string>\(xmlEscape(home))</string>
                <key>PATH</key>
                <string>\(xmlEscape(pathEnv))</string>
            </dict>
            <key>RunAtLoad</key>
            <true/>
            <key>AbandonProcessGroup</key>
            <true/>
            <key>StandardOutPath</key>
            <string>\(xmlEscape(logPath))</string>
            <key>StandardErrorPath</key>
            <string>\(xmlEscape(logPath))</string>
        </dict>
        </plist>
        """
    }

    /// What ah runs to restart, stop and start itself and to read its own log (an update and its
    /// watchdog, Settings → System), as launchd commands for this job. Without them ah calls
    /// `systemctl` and `journalctl`, which a Mac hasn't. Each is a `/bin/sh -c` line
    /// (`apps/server/server/api/system.ts`).
    static func serverCommands(home: String) -> [(key: String, value: String)] {
        let job = "gui/$(id -u)/\(serverLabel)"
        let plist = "\(home)/Library/LaunchAgents/\(serverLabel).plist"
        return [
            ("AH_RESTART_CMD", "/bin/launchctl kickstart -k \(job)"),
            ("AH_STOP_CMD", "/bin/launchctl bootout \(job)"),
            ("AH_START_CMD", "/bin/launchctl bootstrap gui/$(id -u) '\(plist)'"),
            ("AH_UPDATE_LOG_CMD", "/usr/bin/tail -n 40 '\(home)/.local/state/ah/ah.log'"),
        ]
    }

    /// macOS LaunchAgent equivalent of `apps/server/contrib/ah.service`: runs `node bin/ah.js serve`
    /// (which listens on loopback only, `127.0.0.1:7681`), restarts it when it fails, and keeps
    /// what it starts out of its kill scope (`AbandonProcessGroup`, the unit's `KillMode=process`).
    static func serverLaunchAgentPlist(home: String, checkoutPath: String, nodePath: String, pathEnv: String) -> String {
        let logPath = "\(home)/.local/state/ah/ah.log"
        let commands = serverCommands(home: home).map { key, value in
            "        <key>\(key)</key>\n        <string>\(xmlEscape(value))</string>"
        }.joined(separator: "\n")
        return """
        <?xml version="1.0" encoding="UTF-8"?>
        <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
        <plist version="1.0">
        <dict>
            <key>Label</key>
            <string>\(xmlEscape(serverLabel))</string>
            <key>WorkingDirectory</key>
            <string>\(xmlEscape(checkoutPath))</string>
            <key>ProgramArguments</key>
            <array>
                <string>\(xmlEscape(nodePath))</string>
                <string>bin/ah.js</string>
                <string>serve</string>
            </array>
            <key>EnvironmentVariables</key>
            <dict>
                <key>HOME</key>
                <string>\(xmlEscape(home))</string>
                <key>PATH</key>
                <string>\(xmlEscape(pathEnv))</string>
        \(commands)
            </dict>
            <key>RunAtLoad</key>
            <true/>
            <key>KeepAlive</key>
            <dict>
                <key>SuccessfulExit</key>
                <false/>
            </dict>
            <key>ThrottleInterval</key>
            <integer>3</integer>
            <key>AbandonProcessGroup</key>
            <true/>
            <key>StandardOutPath</key>
            <string>\(xmlEscape(logPath))</string>
            <key>StandardErrorPath</key>
            <string>\(xmlEscape(logPath))</string>
        </dict>
        </plist>
        """
    }
}
