#if targetEnvironment(macCatalyst)
import Darwin
import Foundation

/// Installs, configures, and controls a local `ah` host on this Mac via macOS LaunchAgents
/// (`dev.ealush.ah-tmux` + `dev.ealush.ah`), so a Mac-only setup needs no separate terminal
/// install while sessions still live in tmux and survive quitting this app.
@MainActor
@Observable
final class LocalHostManager {
    static let shared = LocalHostManager()

    enum ServerState: Equatable {
        case checking
        case running
        case installedStopped
        case notInstalled
    }

    private(set) var state: ServerState = .checking
    private(set) var checkoutPath: String?
    private(set) var isBuilt = false
    private(set) var launchAgentInstalled = false
    private(set) var prereqs: [LocalHostConfig.Prereq] = []
    private(set) var brewPath: String?
    private(set) var tailscalePath: String?
    private(set) var tailscaleURL: URL?
    private(set) var tailscaleActionURL: URL?

    private(set) var busy = false
    private(set) var phase: String?
    private(set) var logLines: [String] = []
    private(set) var error: String?

    /// Homebrew at work, or what it said when it failed.
    private(set) var terminal: LocalTerminal?

    @ObservationIgnored private var activePID: pid_t?

    var allPrereqsSatisfied: Bool {
        !prereqs.isEmpty && prereqs.allSatisfy(\.satisfied)
    }

    var missingPrereqs: [LocalHostConfig.Prereq] {
        prereqs.filter { !$0.satisfied }
    }

    /// An Intel Mac without Homebrew, which Homebrew no longer installs on: the page says so before it starts.
    var homebrewRefuses: Bool {
        LocalHostConfig.homebrewRefuses(machine: Self.machine, brewPath: brewPath, missing: LocalHostConfig.missingFormulas(prereqs))
    }

    /// What `uname -m` says, which is what Homebrew's installer asks.
    private static let machine: String = {
        #if DEBUG
        if let folder = emptyMac, FileManager.default.fileExists(atPath: "\(folder)/intel") { return "x86_64" }
        #endif
        var name = utsname()
        guard uname(&name) == 0 else { return "arm64" }
        return withUnsafeBytes(of: &name.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    }()

    var realHome: String {
        if let pw = getpwuid(getuid()), let dir = pw.pointee.pw_dir {
            return String(cString: dir)
        }
        return ProcessInfo.processInfo.environment["HOME"] ?? NSHomeDirectory()
    }

    var defaultInstallPath: String {
        "\(realHome)/\(LocalHostConfig.defaultInstallRelativePath)"
    }

    var serverLogPath: String {
        "\(realHome)/.local/state/ah/ah.log"
    }

    private var launchAgentsDir: String {
        "\(realHome)/Library/LaunchAgents"
    }

    private var tmuxPlistPath: String {
        "\(launchAgentsDir)/\(LocalHostConfig.tmuxLabel).plist"
    }

    private var serverPlistPath: String {
        "\(launchAgentsDir)/\(LocalHostConfig.serverLabel).plist"
    }

    // MARK: Inspection

    func refresh() async {
        let home = realHome
        let snapshot = await Task.detached(priority: .userInitiated) {
            await Self.inspect(home: home)
        }.value

        checkoutPath = snapshot.checkoutPath
        isBuilt = snapshot.isBuilt
        launchAgentInstalled = snapshot.launchAgentInstalled
        prereqs = snapshot.prereqs
        brewPath = snapshot.brewPath
        tailscalePath = snapshot.tailscalePath
        tailscaleURL = snapshot.tailscaleURL
        if snapshot.running {
            state = .running
        } else if snapshot.checkoutPath != nil {
            state = .installedStopped
        } else {
            state = .notInstalled
        }
    }

    // MARK: Actions

    func cancelActiveCommand() {
        terminal?.cancel()
        guard let pid = activePID, pid > 0 else { return }
        kill(pid, SIGTERM)
    }

    /// Installs what's missing with Homebrew, and Homebrew first when there is none, in a terminal
    /// the setup page shows: its installer asks for your password there. Part of `setupAndStart`.
    private func installTools() async -> Bool {
        let formulas = LocalHostConfig.missingFormulas(prereqs)
        phase = brewPath == nil ? "Installing Homebrew. It needs your password…" : "Installing \(formulas.joined(separator: ", ")) with Homebrew…"
        var arguments = LocalHostConfig.toolsArguments(brewPath: brewPath, formulas: formulas)
        #if DEBUG
        if let folder = Self.emptyMac { arguments = ["\(folder)/install"] + formulas }
        #endif
        do {
            let terminal = try LocalTerminal(
                executable: "/bin/bash",
                arguments: arguments,
                environment: LocalHostConfig.toolsEnvironment(ProcessInfo.processInfo.environment, home: realHome, path: Self.buildPath(home: realHome))
            )
            self.terminal = terminal
            let code = await terminal.exit()
            if terminal.cancelled {
                self.terminal = nil
                await refresh()
                return false
            }
            await refresh()
            guard code == 0 else {
                // The terminal stays, with what it said.
                error = "Homebrew didn’t finish. The terminal below says why. Fix that, then try again."
                return false
            }
            self.terminal = nil
            guard allPrereqsSatisfied else {
                error = "Homebrew finished, but \(ListFormatter.localizedString(byJoining: missingPrereqs.map(\.name))) still isn’t right. An older copy may come first on this Mac."
                return false
            }
            return true
        } catch {
            self.error = error.localizedDescription
            return false
        }
    }

    /// Clones (if needed), builds (if needed), installs the tmux + server LaunchAgents, starts
    /// `ah` on `127.0.0.1:7681`, waits until it answers, and optionally installs agent hooks.
    /// Missing tools are installed first only where the page shows the terminal that asks for your
    /// password (`installTools`).
    func setupAndStart(installHooks: Bool = true, installTools: Bool = false) async -> Bool {
        guard !busy else { return false }
        busy = true
        error = nil
        logLines = []
        terminal = nil
        defer {
            busy = false
            phase = nil
        }

        await refresh()
        if installTools, !allPrereqsSatisfied, !homebrewRefuses {
            guard await self.installTools() else { return false }
        }
        guard allPrereqsSatisfied else {
            error = "Install the missing prerequisites first."
            return false
        }
        #if DEBUG
        if Self.emptyMac != nil {
            error = "The tools are here. AH_DEBUG_TOOLS stops before it changes this Mac."
            return false
        }
        #endif
        guard let git = prereqs.first(where: { $0.id == "git" })?.path,
              let tmux = prereqs.first(where: { $0.id == "tmux" })?.path,
              let node = prereqs.first(where: { $0.id == "node" })?.path,
              let pnpm = prereqs.first(where: { $0.id == "pnpm" })?.path else {
            error = "Couldn’t locate git, tmux, node, or pnpm."
            return false
        }

        do {
            let targetDir: String
            if let existing = checkoutPath {
                targetDir = existing
                appendLog("Using existing Agent House checkout at \(existing)")
            } else {
                targetDir = defaultInstallPath
                let parent = (targetDir as NSString).deletingLastPathComponent
                try FileManager.default.createDirectory(atPath: parent, withIntermediateDirectories: true)
                phase = "Cloning Agent House…"
                appendLog("$ git clone \(LocalHostConfig.repoURL) \(targetDir)")
                try await runStreaming(executable: git, arguments: ["clone", LocalHostConfig.repoURL, targetDir])
            }

            if !Self.isCheckoutBuilt(targetDir) {
                phase = "Installing dependencies and building Agent House…"
                appendLog("$ pnpm build")
                try await runStreaming(executable: pnpm, arguments: ["build"], workingDirectory: targetDir)
            }

            phase = "Installing LaunchAgents…"
            try installLaunchAgents(checkoutPath: targetDir, tmuxPath: tmux, nodePath: node)

            phase = "Starting local Agent House server…"
            try await bootstrapLaunchAgents()

            phase = "Waiting for Agent House on 127.0.0.1:\(LocalHostConfig.defaultPort)…"
            let ready = await waitForServer(timeoutSeconds: 25)
            guard ready else {
                throw Failure("Agent House started, but didn’t answer on 127.0.0.1:\(LocalHostConfig.defaultPort) within 25 seconds. Check \(serverLogPath).")
            }

            if installHooks {
                phase = "Installing agent hooks…"
                appendLog("$ node bin/ah.js hooks install")
                _ = try? await runStreaming(executable: node, arguments: ["bin/ah.js", "hooks", "install"], workingDirectory: targetDir)
            }

            await refresh()
            return true
        } catch {
            self.error = error.localizedDescription
            await refresh()
            return false
        }
    }

    /// Starts the local server (installing LaunchAgents if needed) and enrolls this Mac app via
    /// a one-time setup code generated by `node bin/ah.js auth code`.
    func connectThisMac(app: AppModel, label: String, installHooks: Bool = true, installTools: Bool = false) async -> AccountSession? {
        if state != .running {
            guard await setupAndStart(installHooks: installHooks, installTools: installTools) else { return nil }
        }
        guard !busy else { return nil }
        busy = true
        error = nil
        phase = "Issuing one-time setup code…"
        defer {
            busy = false
            phase = nil
        }

        do {
            let code = try await issueSetupCode()
            phase = "Enrolling this Mac…"
            let session = try await app.enroll(address: LocalHostConfig.defaultOrigin, code: code, label: label)
            // Not waited for: the window moves to this Mac when this returns (`AppModel.pair`).
            Task { await PushRegistrar.shared.registerIfAuthorized() }
            return session
        } catch {
            self.error = (error as? LocalizedError)?.errorDescription ?? APIError.wrap(error).message
            return nil
        }
    }

    func issueSetupCode() async throws -> String {
        guard let dir = checkoutPath else {
            throw Failure("No local Agent House installation was found. Enter a setup code from the host manually.")
        }
        guard let node = prereqs.first(where: { $0.id == "node" })?.path else {
            throw Failure("Node.js wasn’t found on this Mac.")
        }
        let home = realHome
        let pathEnv = Self.buildPath(home: home)
        let result = try await Task.detached(priority: .userInitiated) {
            try Self.runSync(executable: node, arguments: ["bin/ah.js", "auth", "code"], workingDirectory: dir, home: home, pathEnv: pathEnv)
        }.value
        guard result.exitCode == 0, let code = LocalHostConfig.parseSetupCode(from: result.output) else {
            let detail = result.output.trimmingCharacters(in: .whitespacesAndNewlines)
            throw Failure(detail.isEmpty ? "Couldn’t generate a setup code from the local server." : detail)
        }
        return code
    }

    func start() async {
        guard !busy else { return }
        if !launchAgentInstalled {
            _ = await setupAndStart(installHooks: false)
            return
        }
        busy = true
        error = nil
        phase = "Starting local server…"
        defer { busy = false; phase = nil }
        do {
            try await bootstrapLaunchAgents()
            let ready = await waitForServer(timeoutSeconds: 20)
            if !ready { error = "The local server didn’t answer within 20 seconds. Check \(serverLogPath)." }
        } catch {
            self.error = error.localizedDescription
        }
        await refresh()
    }

    func restart() async {
        guard !busy else { return }
        busy = true
        error = nil
        phase = "Restarting local server…"
        defer { busy = false; phase = nil }
        do {
            // As ah's own restart does (AH_RESTART_CMD): the job stays loaded, tmux untouched.
            try await kickstart(label: LocalHostConfig.serverLabel)
            let ready = await waitForServer(timeoutSeconds: 20)
            if !ready { error = "The local server didn’t come back within 20 seconds." }
        } catch {
            self.error = error.localizedDescription
        }
        await refresh()
    }

    func stop() async {
        guard !busy else { return }
        busy = true
        error = nil
        phase = "Stopping local server…"
        defer { busy = false; phase = nil }
        do {
            // Only stop `ah`; leave `ah-tmux` alone so live agent sessions keep running.
            try await bootout(plistPath: serverPlistPath)
            try? await Task.sleep(for: .milliseconds(500))
        } catch {
            self.error = error.localizedDescription
        }
        await refresh()
    }

    func setupTailscale() async {
        guard !busy else { return }
        guard let dir = checkoutPath, let node = prereqs.first(where: { $0.id == "node" })?.path else {
            error = "Install the local server first."
            return
        }
        busy = true
        error = nil
        tailscaleActionURL = nil
        logLines = []
        phase = "Configuring Tailscale Serve…"
        defer { busy = false; phase = nil }

        let home = realHome
        let pathEnv = Self.buildPath(home: home)
        do {
            let result = try await Task.detached(priority: .userInitiated) {
                try Self.runSync(executable: node, arguments: ["bin/ah.js", "setup", "tailscale"], workingDirectory: dir, home: home, pathEnv: pathEnv)
            }.value
            for line in result.output.split(whereSeparator: \.isNewline) { appendLog(String(line)) }
            if let url = LocalHostConfig.parseTailscaleURL(from: result.output) {
                tailscaleURL = url
            } else if let action = LocalHostConfig.parseTailscaleActionURL(from: result.output) {
                tailscaleActionURL = action
                error = "Enable Tailscale Serve in your tailnet, then run Set Up Tailscale again."
            } else if result.exitCode != 0 {
                let text = result.output.trimmingCharacters(in: .whitespacesAndNewlines)
                error = text.isEmpty ? "Tailscale setup failed (exit \(result.exitCode))." : text
            }
        } catch {
            self.error = error.localizedDescription
        }
        await refresh()
    }

    func readRecentServerLog(maxLines: Int = 80) -> String {
        guard let text = try? String(contentsOfFile: serverLogPath, encoding: .utf8) else {
            return "No log file at \(serverLogPath) yet."
        }
        let lines = text.split(whereSeparator: \.isNewline)
        return lines.suffix(maxLines).joined(separator: "\n")
    }

    // MARK: LaunchAgents

    private func installLaunchAgents(checkoutPath: String, tmuxPath: String, nodePath: String) throws {
        let fm = FileManager.default
        try fm.createDirectory(atPath: launchAgentsDir, withIntermediateDirectories: true)
        try fm.createDirectory(atPath: "\(realHome)/.local/state/ah", withIntermediateDirectories: true)
        let extraDirs = [tmuxPath, nodePath].map { ($0 as NSString).deletingLastPathComponent }
        let pathEnv = Self.buildPath(home: realHome, extra: extraDirs)
        let tmuxXML = LocalHostConfig.tmuxLaunchAgentPlist(home: realHome, tmuxPath: tmuxPath, pathEnv: pathEnv)
        let serverXML = LocalHostConfig.serverLaunchAgentPlist(home: realHome, checkoutPath: checkoutPath, nodePath: nodePath, pathEnv: pathEnv)
        try tmuxXML.write(toFile: tmuxPlistPath, atomically: true, encoding: .utf8)
        try serverXML.write(toFile: serverPlistPath, atomically: true, encoding: .utf8)
    }

    private func bootstrapLaunchAgents() async throws {
        // Ensure tmux server is started first; ignoring bootout error if not loaded yet.
        try? await bootout(plistPath: tmuxPlistPath)
        try await bootstrap(plistPath: tmuxPlistPath)
        try? await bootout(plistPath: serverPlistPath)
        try await bootstrap(plistPath: serverPlistPath)
    }

    private func bootstrap(plistPath: String) async throws {
        let domain = "gui/\(getuid())"
        let home = realHome
        let pathEnv = Self.buildPath(home: home)
        let result = try await Task.detached(priority: .userInitiated) {
            try Self.runSync(executable: "/bin/launchctl", arguments: ["bootstrap", domain, plistPath], workingDirectory: nil, home: home, pathEnv: pathEnv)
        }.value
        if result.exitCode != 0 {
            // `launchctl bootstrap` returns 5 (EIO) or 37 if already loaded; try kickstart as fallback.
            let label = ((plistPath as NSString).lastPathComponent as NSString).deletingPathExtension
            do {
                try await kickstart(label: label)
            } catch {
                let detail = result.output.trimmingCharacters(in: .whitespacesAndNewlines)
                throw Failure(detail.isEmpty ? "launchctl bootstrap failed (exit \(result.exitCode))." : detail)
            }
        }
    }

    /// Restarts a loaded job (`kickstart -k`: stop it if it runs, then start it).
    private func kickstart(label: String) async throws {
        let target = "gui/\(getuid())/\(label)"
        let home = realHome
        let pathEnv = Self.buildPath(home: home)
        let result = try await Task.detached(priority: .userInitiated) {
            try Self.runSync(executable: "/bin/launchctl", arguments: ["kickstart", "-k", target], workingDirectory: nil, home: home, pathEnv: pathEnv)
        }.value
        if result.exitCode != 0 {
            let detail = result.output.trimmingCharacters(in: .whitespacesAndNewlines)
            throw Failure(detail.isEmpty ? "launchctl kickstart failed (exit \(result.exitCode))." : detail)
        }
    }

    private func bootout(plistPath: String) async throws {
        let domain = "gui/\(getuid())"
        let home = realHome
        let pathEnv = Self.buildPath(home: home)
        _ = try await Task.detached(priority: .userInitiated) {
            try Self.runSync(executable: "/bin/launchctl", arguments: ["bootout", domain, plistPath], workingDirectory: nil, home: home, pathEnv: pathEnv)
        }.value
    }

    private func waitForServer(timeoutSeconds: Int) async -> Bool {
        let deadline = Date().addingTimeInterval(TimeInterval(timeoutSeconds))
        while Date() < deadline {
            if await Self.probeLocalServer() { return true }
            try? await Task.sleep(for: .milliseconds(500))
        }
        return false
    }

    // MARK: Process execution

    private func appendLog(_ line: String) {
        logLines.append(line)
        if logLines.count > 200 { logLines.removeFirst(logLines.count - 200) }
    }

    private func runStreaming(executable: String, arguments: [String], workingDirectory: String? = nil) async throws {
        let home = realHome
        let pathEnv = Self.buildPath(home: home)
        let onPID: @Sendable (pid_t) -> Void = { [weak self] pid in
            Task { @MainActor in self?.activePID = pid }
        }
        let onLine: @Sendable (String) -> Void = { [weak self] line in
            Task { @MainActor in self?.appendLog(line) }
        }
        let exitCode = try await Task.detached(priority: .userInitiated) { () throws -> Int32 in
            try Self.spawnAndStream(
                executable: executable,
                arguments: arguments,
                workingDirectory: workingDirectory,
                home: home,
                pathEnv: pathEnv,
                onPID: onPID,
                onLine: onLine
            )
        }.value
        activePID = nil
        if exitCode != 0 {
            let tail = logLines.suffix(6).joined(separator: "\n")
            throw Failure(tail.isEmpty ? "Command failed with exit code \(exitCode)." : tail)
        }
    }

    private struct Snapshot: Sendable {
        let running: Bool
        let checkoutPath: String?
        let isBuilt: Bool
        let launchAgentInstalled: Bool
        let prereqs: [LocalHostConfig.Prereq]
        let brewPath: String?
        let tailscalePath: String?
        let tailscaleURL: URL?
    }

    private struct CommandResult: Sendable {
        let exitCode: Int32
        let output: String
    }

    struct Failure: LocalizedError {
        let message: String
        init(_ message: String) { self.message = message }
        var errorDescription: String? { message }
    }

    // MARK: Nonisolated inspection & posix_spawn helpers

    #if DEBUG
    /// The setup page of a Mac with nothing on it, on one that has it all: the tools are looked for in
    /// this folder, its `install` runs in place of Homebrew's, and nothing is set up after it. With a
    /// file named `intel` in it, that Mac has an Intel processor.
    nonisolated static let emptyMac = ProcessInfo.processInfo.environment["AH_DEBUG_TOOLS"]
    #endif

    private nonisolated static func inspect(home: String) async -> Snapshot {
        var running = await probeLocalServer()
        var checkout = findCheckout(home: home)
        #if DEBUG
        if emptyMac != nil {
            running = false
            checkout = nil
        }
        #endif
        let built = checkout.map(isCheckoutBuilt) ?? false
        let agentPath = "\(home)/Library/LaunchAgents/\(LocalHostConfig.serverLabel).plist"
        let agentInstalled = FileManager.default.fileExists(atPath: agentPath)
        let dirs = allSearchDirs(home: home)
        let pathEnv = dirs.joined(separator: ":")

        func which(_ name: String, except: (String) -> Bool = { _ in false }) -> String? {
            let fm = FileManager.default
            for dir in dirs {
                let candidate = "\(dir)/\(name)"
                if !except(candidate), fm.isExecutableFile(atPath: candidate) { return candidate }
            }
            return nil
        }

        func version(_ path: String?, args: [String]) -> String? {
            guard let path else { return nil }
            guard let res = try? runSync(executable: path, arguments: args, workingDirectory: nil, home: home, pathEnv: pathEnv),
                  res.exitCode == 0 else { return nil }
            return res.output.split(whereSeparator: \.isNewline).first.map { String($0).trimmingCharacters(in: .whitespacesAndNewlines) }
        }

        // Never run to find out: the stub answers with a dialog of its own.
        let developerDir = version("/usr/bin/xcode-select", args: ["-p"])
        let gitPath = which("git", except: { LocalHostConfig.isAppleStub($0, developerDir: developerDir) })
        let gitVer = version(gitPath, args: ["--version"])
        let tmuxPath = which("tmux")
        let tmuxVer = version(tmuxPath, args: ["-V"])
        let nodePath = which("node")
        let nodeVer = version(nodePath, args: ["-v"])
        let nodeOK = nodeVer.map(LocalHostConfig.isNodeSupported) ?? false
        let pnpmPath = which("pnpm")
        let pnpmVer = version(pnpmPath, args: ["-v"])
        let brewPath = which("brew")
        let tsPath = which("tailscale")
        var tsURL: URL?
        if let tsPath, let res = try? runSync(executable: tsPath, arguments: ["serve", "status"], workingDirectory: nil, home: home, pathEnv: pathEnv), res.exitCode == 0 {
            tsURL = LocalHostConfig.parseTailscaleURL(from: res.output)
        }

        let prereqs: [LocalHostConfig.Prereq] = [
            .init(id: "git", name: "Git", brewFormula: "git", path: gitPath, version: gitVer, satisfied: gitPath != nil, detail: gitVer ?? "Not installed"),
            .init(id: "tmux", name: "tmux", brewFormula: "tmux", path: tmuxPath, version: tmuxVer, satisfied: tmuxPath != nil, detail: tmuxVer ?? "Not installed"),
            .init(id: "node", name: "Node.js (23.6+)", brewFormula: "node", path: nodePath, version: nodeVer, satisfied: nodeOK, detail: nodeVer.map { nodeOK ? $0 : "\($0) — needs 23.6+" } ?? "Not installed"),
            .init(id: "pnpm", name: "pnpm", brewFormula: "pnpm", path: pnpmPath, version: pnpmVer, satisfied: pnpmPath != nil, detail: pnpmVer.map { "v\($0)" } ?? "Not installed"),
        ]

        return Snapshot(
            running: running,
            checkoutPath: checkout,
            isBuilt: built,
            launchAgentInstalled: agentInstalled,
            prereqs: prereqs,
            brewPath: brewPath,
            tailscalePath: tsPath,
            tailscaleURL: tsURL
        )
    }

    private nonisolated static func allSearchDirs(home: String) -> [String] {
        #if DEBUG
        if let emptyMac { return [emptyMac, "/usr/bin", "/bin", "/usr/sbin", "/sbin"] }
        #endif
        var extra: [String] = []
        let fm = FileManager.default
        let nvmDir = "\(home)/.nvm/versions/node"
        if let versions = try? fm.contentsOfDirectory(atPath: nvmDir) {
            for v in versions.sorted().reversed() {
                extra.append("\(nvmDir)/\(v)/bin")
            }
        }
        extra.append("\(home)/.volta/bin")
        extra.append("\(home)/.asdf/shims")
        if let envPath = ProcessInfo.processInfo.environment["PATH"] {
            extra.append(contentsOf: envPath.split(separator: ":").map(String.init))
        }
        return LocalHostConfig.searchPaths(home: home, extra: extra)
    }

    private nonisolated static func buildPath(home: String, extra: [String] = []) -> String {
        LocalHostConfig.searchPaths(home: home, extra: extra + allSearchDirs(home: home)).joined(separator: ":")
    }

    private nonisolated static func findCheckout(home: String) -> String? {
        let fm = FileManager.default
        for rel in LocalHostConfig.candidateRelativePaths {
            let dir = "\(home)/\(rel)"
            if fm.fileExists(atPath: "\(dir)/bin/ah.js"),
               fm.fileExists(atPath: "\(dir)/apps/server/package.json") {
                return dir
            }
        }
        return nil
    }

    private nonisolated static func isCheckoutBuilt(_ dir: String) -> Bool {
        let fm = FileManager.default
        return fm.fileExists(atPath: "\(dir)/apps/server/node_modules")
            && fm.fileExists(atPath: "\(dir)/apps/server/dist/index.html")
    }

    private struct AuthStatusProbe: Decodable {
        let authenticated: Bool
        let enabled: Bool
        let enrolled: Bool
        let password: Bool
    }

    private nonisolated static func probeLocalServer() async -> Bool {
        guard let url = URL(string: "\(LocalHostConfig.defaultOrigin)/api/auth/status") else { return false }
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 2
        config.timeoutIntervalForResource = 2
        config.httpCookieStorage = nil
        config.urlCache = nil
        let session = URLSession(configuration: config)
        defer { session.finishTasksAndInvalidate() }
        do {
            let (data, response) = try await session.data(from: url)
            guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else { return false }
            _ = try JSONDecoder().decode(AuthStatusProbe.self, from: data)
            return true
        } catch {
            return false
        }
    }

    private final class LineCollector: @unchecked Sendable {
        private let lock = NSLock()
        private var lines: [String] = []
        func append(_ line: String) {
            lock.lock()
            lines.append(line)
            lock.unlock()
        }
        var joined: String {
            lock.lock()
            defer { lock.unlock() }
            return lines.joined(separator: "\n")
        }
    }

    private nonisolated static func runSync(
        executable: String,
        arguments: [String],
        workingDirectory: String?,
        home: String,
        pathEnv: String
    ) throws -> CommandResult {
        let collector = LineCollector()
        let code = try spawnAndStream(
            executable: executable,
            arguments: arguments,
            workingDirectory: workingDirectory,
            home: home,
            pathEnv: pathEnv,
            onPID: { _ in },
            onLine: { collector.append($0) }
        )
        return CommandResult(exitCode: code, output: collector.joined)
    }

    private nonisolated static func spawnAndStream(
        executable: String,
        arguments: [String],
        workingDirectory: String?,
        home: String,
        pathEnv: String,
        onPID: @Sendable (pid_t) -> Void,
        onLine: @Sendable (String) -> Void
    ) throws -> Int32 {
        var pipeFDs: [Int32] = [0, 0]
        guard pipe(&pipeFDs) == 0 else {
            throw Failure("Couldn’t create pipe (errno \(errno)).")
        }
        let readFD = pipeFDs[0]
        let writeFD = pipeFDs[1]

        var actions: posix_spawn_file_actions_t?
        posix_spawn_file_actions_init(&actions)
        defer { posix_spawn_file_actions_destroy(&actions) }
        posix_spawn_file_actions_addclose(&actions, readFD)
        posix_spawn_file_actions_adddup2(&actions, writeFD, STDOUT_FILENO)
        posix_spawn_file_actions_adddup2(&actions, writeFD, STDERR_FILENO)
        posix_spawn_file_actions_addclose(&actions, writeFD)

        let spawnExec: String
        let argvStrings: [String]
        if let workingDirectory {
            spawnExec = "/bin/sh"
            argvStrings = ["/bin/sh", "-c", "cd \"$1\" && shift && exec \"$@\"", "_", workingDirectory, executable] + arguments
        } else {
            spawnExec = executable
            argvStrings = [executable] + arguments
        }

        var env = ProcessInfo.processInfo.environment
        env["HOME"] = home
        env["PATH"] = pathEnv
        env["NO_COLOR"] = "1"
        env["CI"] = "1"
        let envStrings = env.map { "\($0.key)=\($0.value)" }

        let cArgs = argvStrings.map { strdup($0) } + [nil]
        let cEnv = envStrings.map { strdup($0) } + [nil]
        defer {
            for p in cArgs { if let p { free(p) } }
            for p in cEnv { if let p { free(p) } }
        }

        var pid: pid_t = 0
        let status = posix_spawn(&pid, spawnExec, &actions, nil, cArgs, cEnv)
        close(writeFD)
        guard status == 0 else {
            close(readFD)
            throw Failure("Couldn’t launch \(executable) (errno \(status)).")
        }
        onPID(pid)

        var pending = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while true {
            let count = read(readFD, &buffer, buffer.count)
            if count < 0 && errno == EINTR { continue }
            if count > 0 {
                pending.append(contentsOf: buffer[0..<count])
                while let nl = pending.firstIndex(of: 0x0A) {
                    let lineData = pending[..<nl]
                    pending.removeSubrange(...nl)
                    let line = String(decoding: lineData, as: UTF8.self).trimmingCharacters(in: CharacterSet(charactersIn: "\r"))
                    if !line.isEmpty { onLine(line) }
                }
            } else {
                break
            }
        }
        close(readFD)
        if !pending.isEmpty {
            let line = String(decoding: pending, as: UTF8.self).trimmingCharacters(in: CharacterSet(charactersIn: "\r\n"))
            if !line.isEmpty { onLine(line) }
        }

        var waitStatus: Int32 = 0
        while waitpid(pid, &waitStatus, 0) == -1 && errno == EINTR {}
        if (waitStatus & 0x7f) == 0 {
            return (waitStatus >> 8) & 0xff
        }
        return 1
    }
}

extension DeviceDescriptor {
    /// This Mac as other devices list it: the Computer Name in System Settings (readable by
    /// any app outside a sandbox), else its host name.
    static var thisMacName: String {
        let preferences = NSDictionary(contentsOfFile: "/Library/Preferences/SystemConfiguration/preferences.plist")
        let system = (preferences?["System"] as? [String: Any])?["System"] as? [String: Any]
        return macName(computerName: system?["ComputerName"] as? String, hostName: kernelHostName)
    }

    /// The host name as the kernel has it. `ProcessInfo.hostName` asks the network for one, and
    /// waits: half a minute with the app's main thread stopped, at every launch, where DNS is slow.
    private static var kernelHostName: String {
        var name = [CChar](repeating: 0, count: 256)
        guard gethostname(&name, name.count - 1) == 0 else { return "" }
        return String(decoding: name.prefix { $0 != 0 }.map(UInt8.init(bitPattern:)), as: UTF8.self)
    }
}
#endif
