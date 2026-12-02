#if targetEnvironment(macCatalyst)
import SwiftUI
import UIKit

/// Mac-only setup sections for installing, starting, and enrolling a local `ah` server on
/// this Mac alongside connecting to a remote host.
struct LocalHostSetupSections: View {
    let app: AppModel
    @Binding var label: String
    let done: (AccountSession) -> Void
    @State private var manager = LocalHostManager.shared
    @State private var installHooks = true
    @State private var manualCode = ""
    @State private var manualError: String?
    @State private var showLog = false
    @Environment(\.theme) private var theme

    private static let brewInstallCommand = "/bin/bash -c \"$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)\""

    private var alreadyConnected: Bool {
        app.accounts.contains { $0.origin == LocalHostConfig.defaultOrigin }
    }

    var body: some View {
        Section {
            switch manager.state {
            case .checking:
                HStack(spacing: 10) {
                    ProgressView().controlSize(.small)
                    Text("Checking this Mac…").foregroundStyle(theme.muted)
                }
                .ahRow()
            case .running:
                Label {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Agent House is running on this Mac")
                            .font(.ah(.callout).weight(.semibold))
                        Text(manager.checkoutPath.map { "Listening on 127.0.0.1:\(String(LocalHostConfig.defaultPort)) · \($0)" } ?? "Listening on 127.0.0.1:\(String(LocalHostConfig.defaultPort))")
                            .font(.ah(.caption))
                            .foregroundStyle(theme.muted)
                    }
                } icon: {
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(theme.done)
                }
                .ahRow()
            case .installedStopped:
                Label {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Found Agent House on this Mac")
                            .font(.ah(.callout).weight(.semibold))
                        Text("\(manager.checkoutPath ?? manager.defaultInstallPath)\(manager.isBuilt ? " · ready to start" : " · needs build")")
                            .font(.ah(.caption))
                            .foregroundStyle(theme.muted)
                    }
                } icon: {
                    Image(systemName: "desktopcomputer").foregroundStyle(theme.accent)
                }
                .ahRow()
            case .notInstalled:
                Label {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Host Agent House on this Mac")
                            .font(.ah(.callout).weight(.semibold))
                        Text("Installs to ~/.local/share/ah/server and runs via launchd + tmux so your sessions keep running even when you quit this app.")
                            .font(.ah(.caption))
                            .foregroundStyle(theme.muted)
                    }
                } icon: {
                    Image(systemName: "desktopcomputer").foregroundStyle(theme.accent)
                }
                .ahRow()
            }
        } header: {
            Text("Local server")
        } footer: {
            Text("Listens only on 127.0.0.1:\(String(LocalHostConfig.defaultPort)). You can enable Tailscale Serve later in Settings → Hosts and Security to reach this Mac from your iPhone or iPad.")
        }

        if manager.state != .running {
            Section {
                ForEach(manager.prereqs) { req in
                    HStack(spacing: 10) {
                        Image(systemName: req.satisfied ? "checkmark.circle.fill" : "exclamationmark.circle.fill")
                            .foregroundStyle(req.satisfied ? theme.done : theme.limited)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(req.name).font(.ah(.callout))
                            Text(req.detail).font(.ah(.caption)).foregroundStyle(theme.muted)
                        }
                        Spacer()
                    }
                    .ahRow()
                }
                if !manager.missingPrereqs.isEmpty {
                    if manager.brewPath != nil {
                        Button {
                            Task { await manager.installMissingPrereqs() }
                        } label: {
                            Label("Install Missing Tools with Homebrew", systemImage: "shippingbox")
                        }
                        .disabled(manager.busy)
                        .ahRow()
                    } else {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("Homebrew isn’t installed yet. Install it in Terminal, then click Re-check:")
                                .font(.ah(.caption))
                                .foregroundStyle(theme.muted)
                            HStack {
                                Text(Self.brewInstallCommand)
                                    .font(.ahMono(.caption2))
                                    .lineLimit(2)
                                    .textSelection(.enabled)
                                Spacer()
                                Button("Copy") { UIPasteboard.general.string = Self.brewInstallCommand }
                                    .buttonStyle(.bordered)
                                    .controlSize(.small)
                            }
                        }
                        .ahRow()
                    }
                }
                Button {
                    Task { await manager.refresh() }
                } label: {
                    Label("Re-check Prerequisites", systemImage: "arrow.clockwise")
                }
                .disabled(manager.busy)
                .ahRow()
            } header: {
                Text("Requirements")
            }

            Section {
                Toggle("Install Claude Code & Codex hooks", isOn: $installHooks)
                    .disabled(manager.busy)
                    .ahRow()
            } footer: {
                Text("Hooks let Agent House know right away when an agent is working, waiting for approval, or finished.")
            }
        }

        if manager.state == .running && manager.checkoutPath == nil {
            Section {
                TextField("Setup code", text: $manualCode)
                    .font(.ahMono(.title3))
                    .autocorrectionDisabled()
                    .ahRow()
            } header: {
                Text("Setup code")
            } footer: {
                Text("Agent House is running from a custom folder. Run `ah auth code` there and paste the code here.")
            }
        }

        Section("This device’s name") {
            TextField("Name", text: $label)
                .ahRow()
        }

        if let phase = manager.phase {
            Section {
                HStack(spacing: 10) {
                    ProgressView().controlSize(.small)
                    Text(phase).font(.ah(.callout))
                    Spacer()
                    Button("Cancel", role: .destructive) { manager.cancelActiveCommand() }
                        .buttonStyle(.borderless)
                }
                .ahRow()
            }
        }

        if !manager.logLines.isEmpty {
            Section {
                DisclosureGroup("Setup output (\(manager.logLines.count) lines)", isExpanded: $showLog) {
                    ScrollView {
                        Text(manager.logLines.joined(separator: "\n"))
                            .font(.ahMono(.caption2))
                            .foregroundStyle(theme.muted)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .textSelection(.enabled)
                    }
                    .frame(maxHeight: 160)
                }
                .ahRow()
            }
        }

        if let error = manualError ?? manager.error {
            Section {
                Label(error, systemImage: "exclamationmark.triangle.fill")
                    .foregroundStyle(theme.danger)
                    .ahRow()
            }
        }

        Section {
            if alreadyConnected {
                Label("This Mac is already connected.", systemImage: "checkmark.circle.fill")
                    .foregroundStyle(theme.done)
                    .ahRow()
            } else {
                Button {
                    Task { await runPrimaryAction() }
                } label: {
                    Group {
                        if manager.busy {
                            ProgressView().tint(theme.accentInk)
                        } else {
                            Text(primaryButtonTitle).fontWeight(.semibold)
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 4)
                }
                .buttonStyle(.borderedProminent).tint(theme.accentStrong)
                .buttonBorderShape(.capsule)
                .controlSize(.large)
                .disabled(!canRunPrimaryAction)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
            }
        }
        .task { await manager.refresh() }
    }

    private var primaryButtonTitle: String {
        switch manager.state {
        case .checking: return "Checking…"
        case .running: return "Connect to This Mac"
        case .installedStopped: return manager.isBuilt ? "Start & Connect This Mac" : "Build, Start & Connect This Mac"
        case .notInstalled: return "Install & Start on This Mac"
        }
    }

    private var canRunPrimaryAction: Bool {
        guard !manager.busy else { return false }
        switch manager.state {
        case .checking: return false
        case .running:
            if manager.checkoutPath == nil {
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
        if manager.state == .running && manager.checkoutPath == nil {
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
                            let label = DeviceDescriptor.macName(hostName: ProcessInfo.processInfo.hostName)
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
