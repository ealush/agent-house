#if targetEnvironment(macCatalyst)
import SwiftUI
import UIKit

/// Setup's This Mac page: hosting Agent House on this Mac (prerequisites, install, launchd,
/// sign-in) as a Mac form, its one main button bottom right.
struct LocalHostSetup<Top: View>: View {
    let app: AppModel
    @Binding var label: String
    let done: (AccountSession) -> Void
    @ViewBuilder let top: Top
    @State private var manager = LocalHostManager.shared
    @State private var installHooks = true
    @State private var manualCode = ""
    @State private var manualError: String?
    @State private var showLog = false
    @Environment(\.theme) private var theme

    private static var brewInstallCommand: String { "/bin/bash -c \"$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)\"" }

    private var alreadyConnected: Bool {
        app.accounts.contains { $0.origin == LocalHostConfig.defaultOrigin }
    }

    private var port: String { String(LocalHostConfig.defaultPort) }

    /// A server already running from a folder the app didn't set up: its code comes by hand.
    private var needsManualCode: Bool { manager.state == .running && manager.checkoutPath == nil }

    var body: some View {
        MacSetupPage {
            top
        } content: {
            serverGroup
            if manager.state != .running && manager.state != .checking {
                requirementsGroup
            }
            if needsManualCode {
                MacFormGroup("Setup Code", footer: Text("Agent House is running from a folder of its own. Run \(Text.code("ah auth code")) there and paste the code here.")) {
                    MacFieldRow("Setup code") {
                        TextField("XXXXX-XXXXX", text: $manualCode)
                            .font(.ahMono(.body))
                            .autocorrectionDisabled()
                            .accessibilityIdentifier("localSetupCode")
                    }
                }
            }
            MacFormGroup("This Mac", footer: Text("Other devices list this Mac by this name.")) {
                if manager.state != .running {
                    Toggle(isOn: $installHooks) {
                        VStack(alignment: .leading, spacing: MacSpace.line) {
                            Text("Install Claude Code and Codex hooks")
                            Text("Agent House then knows at once when an agent is working, waiting for approval or done.")
                                .font(.ah(.footnote))
                                .foregroundStyle(theme.muted)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .toggleStyle(.switch)
                    .tint(theme.accentStrong)
                    .disabled(manager.busy)
                }
                MacFieldRow("Device name") {
                    TextField("Name", text: $label)
                        .accessibilityIdentifier("deviceLabel")
                }
            }
            if !manager.logLines.isEmpty {
                MacFormGroup {
                    DisclosureGroup("Setup output (\(manager.logLines.count) lines)", isExpanded: $showLog) {
                        ScrollView {
                            Text(manager.logLines.joined(separator: "\n"))
                                .font(.ahMono(.caption))
                                .foregroundStyle(theme.muted)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .textSelection(.enabled)
                        }
                        .frame(maxHeight: 160)
                        .padding(.top, MacSpace.s)
                    }
                    .tint(theme.text2)
                }
            }
            if let error = manualError ?? manager.error {
                Banner(text: error, tone: .error)
            }
        } actions: {
            actionBar
        }
        .task { await manager.refresh() }
    }

    // MARK: The server

    private var serverGroup: some View {
        MacFormGroup("Local Server", footer: Text("Agent House listens only on 127.0.0.1:\(port). To reach this Mac from an iPhone or iPad, turn on Tailscale Serve later in Settings → Hosts and Security.")) {
            HStack(alignment: .center, spacing: MacSpace.m) {
                MacSymbolTile(symbol: "desktopcomputer", tint: manager.state == .running ? theme.done : theme.accent)
                VStack(alignment: .leading, spacing: MacSpace.line) {
                    Text(serverTitle).font(.ah(.body).weight(.semibold)).foregroundStyle(theme.text)
                    serverDetail
                        .font(.ah(.footnote))
                        .foregroundStyle(theme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 8)
                serverBadge
            }
            .accessibilityElement(children: .combine)
        }
    }

    private var serverTitle: String {
        switch manager.state {
        case .checking: "Checking this Mac…"
        case .running: "Agent House is running on this Mac"
        case .installedStopped: "Agent House is installed on this Mac"
        case .notInstalled: "Host Agent House on this Mac"
        }
    }

    private var serverDetail: Text {
        switch manager.state {
        case .checking:
            return Text("Looking for Agent House and the tools it needs.")
        case .running:
            if let path = manager.checkoutPath { return Text("127.0.0.1:\(port) · \(Text.code(path))") }
            return Text("127.0.0.1:\(port)")
        case .installedStopped:
            return Text(verbatim: manager.checkoutPath ?? manager.defaultInstallPath).font(.ahMono(.footnote))
        case .notInstalled:
            return Text("Installs in \(Text.code("~/.local/share/ah/server")) and runs under launchd and tmux, so your sessions keep running after you quit the app.")
        }
    }

    @ViewBuilder
    private var serverBadge: some View {
        switch manager.state {
        case .checking: ProgressView().controlSize(.small)
        case .running: MacStatusBadge(title: "Running", color: theme.done)
        case .installedStopped: MacStatusBadge(title: manager.isBuilt ? "Stopped" : "Not built", color: theme.limited)
        case .notInstalled: MacStatusBadge(title: "Not set up", color: theme.faint)
        }
    }

    // MARK: Requirements

    private var requirementsGroup: some View {
        MacFormGroup("Requirements") {
            ForEach(manager.prereqs) { req in
                HStack(spacing: MacSpace.s) {
                    Image(systemName: req.satisfied ? "checkmark.circle.fill" : "exclamationmark.circle.fill")
                        .font(.ah(.body))
                        .foregroundStyle(req.satisfied ? theme.done : theme.limited)
                        .accessibilityLabel(req.satisfied ? "Installed" : "Missing")
                    Text(req.name).foregroundStyle(theme.text)
                    Spacer(minLength: 8)
                    if req.satisfied {
                        Text(verbatim: Self.shortVersion(req))
                            .font(.ahMono(.footnote))
                            .foregroundStyle(theme.muted)
                            .textSelection(.enabled)
                    } else {
                        Text(req.detail).font(.ah(.footnote).weight(.medium)).foregroundStyle(theme.limited)
                    }
                }
                .accessibilityElement(children: .combine)
            }
            if !manager.missingPrereqs.isEmpty, manager.brewPath == nil {
                VStack(alignment: .leading, spacing: MacSpace.s) {
                    Text("Homebrew isn’t installed. Install it in Terminal, then check again:")
                        .font(.ah(.footnote))
                        .foregroundStyle(theme.muted)
                    HStack(spacing: MacSpace.s) {
                        Text(verbatim: Self.brewInstallCommand)
                            .font(.ahMono(.caption))
                            .foregroundStyle(theme.text2)
                            .lineLimit(2)
                            .textSelection(.enabled)
                            .padding(.horizontal, MacSpace.s)
                            .padding(.vertical, MacSpace.xs)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(theme.sunken, in: RoundedRectangle(cornerRadius: MacSpace.corner - MacSpace.xs, style: .continuous))
                        Button("Copy") { UIPasteboard.general.string = Self.brewInstallCommand }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                    }
                }
            }
            HStack(spacing: MacSpace.s) {
                Spacer()
                Button {
                    Task { await manager.refresh() }
                } label: {
                    Label("Check Again", systemImage: "arrow.clockwise")
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .accessibilityIdentifier("recheckPrereqs")
                if !manager.missingPrereqs.isEmpty, manager.brewPath != nil {
                    Button {
                        Task { await manager.installMissingPrereqs() }
                    } label: {
                        Label("Install with Homebrew", systemImage: "shippingbox")
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .accessibilityIdentifier("installPrereqs")
                }
            }
            .disabled(manager.busy)
        }
    }

    /// "git version 2.54.0 (Apple Git-157)" → "2.54.0"; "tmux 3.8" → "3.8".
    static func shortVersion(_ req: LocalHostConfig.Prereq) -> String {
        guard let version = req.version, let match = version.firstMatch(of: /\d+(\.\d+)+[a-z]?/) else { return req.detail }
        return String(match.output.0)
    }

    // MARK: The bottom bar

    @ViewBuilder
    private var actionBar: some View {
        if let phase = manager.phase {
            ProgressView().controlSize(.small)
            Text(phase).font(.ah(.footnote)).foregroundStyle(theme.text2).lineLimit(2)
            Spacer(minLength: 12)
            Button("Cancel", role: .cancel) { manager.cancelActiveCommand() }
                .buttonStyle(.bordered)
        } else if alreadyConnected {
            Label("This Mac is already connected.", systemImage: "checkmark.circle.fill")
                .foregroundStyle(theme.done)
            Spacer()
        } else {
            if let hint = primaryHint {
                Text(hint).font(.ah(.footnote)).foregroundStyle(theme.muted).lineLimit(2)
            }
            Spacer(minLength: 12)
            Button {
                Task { await runPrimaryAction() }
            } label: {
                Text(primaryButtonTitle).fontWeight(.semibold).frame(minWidth: MacSpace.button)
            }
            .buttonStyle(.borderedProminent)
            .tint(theme.accentStrong)
            .keyboardShortcut(.defaultAction)
            .disabled(!canRunPrimaryAction)
            .accessibilityIdentifier("setUpThisMac")
        }
    }

    /// Why the main button can't go yet.
    private var primaryHint: String? {
        guard !manager.busy else { return nil }
        switch manager.state {
        case .checking: return nil
        case .running: return needsManualCode && manualCode.trimmingCharacters(in: .whitespaces).isEmpty ? "Paste a setup code to connect." : nil
        case .installedStopped, .notInstalled:
            let missing = manager.missingPrereqs.map(\.name)
            guard !missing.isEmpty else { return nil }
            return "Install \(ListFormatter.localizedString(byJoining: missing)) to continue."
        }
    }

    private var primaryButtonTitle: String {
        switch manager.state {
        case .checking, .notInstalled: return "Set Up This Mac"
        case .running: return "Connect"
        case .installedStopped: return manager.isBuilt ? "Start and Connect" : "Build and Connect"
        }
    }

    private var canRunPrimaryAction: Bool {
        guard !manager.busy else { return false }
        switch manager.state {
        case .checking: return false
        case .running:
            if needsManualCode {
                return !manualCode.trimmingCharacters(in: .whitespaces).isEmpty
            }
            return true
        case .installedStopped, .notInstalled:
            return manager.allPrereqsSatisfied
        }
    }

    private func runPrimaryAction() async {
        showLog = true
        manualError = nil
        if needsManualCode {
            let trimmed = manualCode.trimmingCharacters(in: .whitespaces)
            guard !trimmed.isEmpty else { return }
            do {
                let session = try await app.enroll(address: LocalHostConfig.defaultOrigin, code: trimmed, label: label)
                await PushRegistrar.shared.registerIfAuthorized()
                done(session)
            } catch {
                manualError = (error as? LocalizedError)?.errorDescription ?? APIError.wrap(error).message
                await manager.refresh()
            }
            return
        }
        if let session = await manager.connectThisMac(app: app, label: label, installHooks: installHooks) {
            done(session)
        }
    }
}

/// Mac-only Settings → Hosts and Security section for managing the local `ah` LaunchAgent,
/// connecting to it, viewing logs, and enabling Tailscale Serve for iPhone/iPad access.
struct LocalHostSettingsSection: View {
    let scene: SceneModel
    @State private var manager = LocalHostManager.shared
    @State private var showingLog = false
    @State private var logText = ""
    @Environment(\.theme) private var theme

    private var connectedLocally: Bool {
        scene.app.accounts.contains { $0.origin == LocalHostConfig.defaultOrigin }
    }

    var body: some View {
        Section {
            HStack(spacing: 10) {
                Circle()
                    .fill(statusColor)
                    .frame(width: 9, height: 9)
                VStack(alignment: .leading, spacing: 2) {
                    Text(statusTitle)
                    if let path = manager.checkoutPath {
                        Text(path).font(.ahMono(.caption)).foregroundStyle(theme.muted)
                    }
                }
                Spacer()
                if manager.busy {
                    ProgressView().controlSize(.small)
                }
            }

            if let phase = manager.phase {
                Text(phase).font(.ah(.caption)).foregroundStyle(theme.muted)
            }
            if let error = manager.error {
                Label(error, systemImage: "exclamationmark.triangle.fill")
                    .font(.ah(.caption))
                    .foregroundStyle(theme.danger)
            }
            if let actionURL = manager.tailscaleActionURL {
                Link(destination: actionURL) {
                    Label("Enable Tailscale Serve in Browser", systemImage: "arrow.up.right.square")
                }
            }

            switch manager.state {
            case .checking:
                EmptyView()
            case .running:
                if !connectedLocally {
                    Button("Connect to This Mac", systemImage: "link") {
                        Task {
                            let label = DeviceDescriptor.thisMacName
                            if let account = await manager.connectThisMac(app: scene.app, label: label, installHooks: false) {
                                scene.useAccount(account.origin)
                                scene.toast("Connected to this Mac")
                            }
                        }
                    }
                    .disabled(manager.busy)
                }
                // Only a server launchd runs for this app: one started in a terminal is that terminal's.
                if manager.launchAgentInstalled {
                    Button("Restart Local Server", systemImage: "arrow.clockwise") {
                        Task { await manager.restart() }
                    }
                    .disabled(manager.busy)
                    Button("Stop Local Server", systemImage: "stop.circle", role: .destructive) {
                        Task { await manager.stop() }
                    }
                    .disabled(manager.busy)
                }
            case .installedStopped:
                Button("Start Local Server", systemImage: "play.circle") {
                    Task { await manager.start() }
                }
                .disabled(manager.busy)
            case .notInstalled:
                Button("Set Up This Mac as Host…", systemImage: "desktopcomputer") {
                    scene.sheet = .setup
                }
                .disabled(manager.busy)
            }

            if manager.checkoutPath != nil {
                if let tsURL = manager.tailscaleURL {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Tailscale address").font(.ah(.caption)).foregroundStyle(theme.muted)
                            Text(tsURL.absoluteString).font(.ahMono(.caption)).textSelection(.enabled)
                        }
                        Spacer()
                        Button("Copy") {
                            UIPasteboard.general.string = tsURL.absoluteString
                            scene.toast("Copied Tailscale address")
                        }
                    }
                } else if manager.tailscalePath != nil {
                    Button("Set Up Tailscale for iPhone & iPad", systemImage: "network") {
                        Task { await manager.setupTailscale() }
                    }
                    .disabled(manager.busy)
                }

                Button("View Server Log…", systemImage: "doc.text") {
                    logText = manager.readRecentServerLog()
                    showingLog = true
                }
            }
        } header: {
            Text("Local host (this Mac)")
        } footer: {
            Text("Runs `ah` in the background via launchd on 127.0.0.1:\(String(LocalHostConfig.defaultPort)). Stopping or restarting it leaves running tmux sessions intact.")
        }
        .task { await manager.refresh() }
        .sheet(isPresented: $showingLog) {
            NavigationStack {
                ScrollView {
                    Text(logText)
                        .font(.ahMono(.caption))
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding()
                        .textSelection(.enabled)
                }
                .navigationTitle("Local Server Log")
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Done") { showingLog = false }
                    }
                    ToolbarItemGroup(placement: .primaryAction) {
                        Button("Refresh") { logText = manager.readRecentServerLog() }
                        Button("Copy") {
                            UIPasteboard.general.string = logText
                            scene.toast("Copied log")
                        }
                    }
                }
            }
            .frame(minWidth: 560, minHeight: 400)
        }
    }

    private var statusColor: Color {
        switch manager.state {
        case .running: theme.done
        case .installedStopped: theme.limited
        case .checking, .notInstalled: theme.muted
        }
    }

    private var statusTitle: String {
        switch manager.state {
        case .checking: "Checking…"
        case .running: "Running on 127.0.0.1:\(String(LocalHostConfig.defaultPort))"
        case .installedStopped: "Installed (stopped)"
        case .notInstalled: "Not installed"
        }
    }
}
#endif
