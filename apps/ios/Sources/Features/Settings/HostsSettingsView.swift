import SwiftUI
import UIKit

/// Settings → Hosts: this ah and the machines that joined it, to run sessions on.
struct HostsSection: View {
    let scene: SceneModel
    let account: AccountSession
    @State private var model: HostsModel
    @State private var adding = false
    @Environment(\.theme) private var theme

    init(scene: SceneModel, account: AccountSession) {
        self.scene = scene
        self.account = account
        _model = State(initialValue: HostsModel(api: account.api))
    }

    private var state: HubStateDTO? { account.hub.state(host: nil) }

    var body: some View {
        if state == nil || Machines.managed(state) {
            list
        } else {
            EmptyState(symbol: SettingsSection.hosts.symbol, title: "Update This Host First", message: "\(account.hostname) runs an older ah, which runs sessions only on itself.")
        }
    }

    private var list: some View {
        AhForm {
            if let error = model.error { Banner(text: error, tone: .error, action: model.loaded ? nil : ("Retry", { reload() })).formBanner() }
            AhSection {
                if !model.loaded, model.error == nil { ProgressView().frame(maxWidth: .infinity) }
                ForEach(model.machines) { machine in
                    NavigationLink {
                        MachineSettings(scene: scene, account: account, model: model, id: machine.id)
                    } label: {
                        MachineRow(machine: machine, sessions: HouseRules.sessions(on: machine, rows: account.hub.rows))
                    }
                    .accessibilityIdentifier("machine:\(machine.name)")
                }
            } header: {
                Text("Machines")
            } footer: {
                // One view: a footer of several shows only the first.
                VStack(alignment: .leading, spacing: 6) {
                    if let summary = model.summary {
                        Text(summary.text).foregroundStyle(summary.attention > 0 ? theme.accent : theme.text2).accessibilityIdentifier("house-summary")
                    }
                    Text("Sessions on any of these are in your lists like the rest. Choose the machine when you start one.")
                }
            }
            AhSection {
                Button("Add a Machine…", systemImage: "plus") { adding = true }
                    .disabled(!model.loaded)
                    .accessibilityIdentifier("add-machine")
            }
        }
        // Again whenever the host's own list changes: a machine that joins appears by itself.
        .task(id: HouseRules.changes(state)) { await model.load(endpoint: account.endpoint) }
        .refreshable { await model.load(endpoint: account.endpoint) }
        .sheet(isPresented: $adding) { AddMachineSheet(scene: scene, hosts: model) }
    }

    private func reload() {
        Task { await model.load(endpoint: account.endpoint) }
    }
}

/// A machine in the list: its name, what it is and what runs there, and how it is.
private struct MachineRow: View {
    let machine: HouseHostDTO
    let sessions: Int
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "desktopcomputer").foregroundStyle(machine.online ? (MacCheck.on ? theme.text2 : theme.accent) : theme.faint).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(machine.name).foregroundStyle(theme.text).lineLimit(1)
                Text([machine.isHub ? "This host" : nil, HouseRules.system(machine.os), HouseRules.sessionWords(sessions)].compactMap(\.self).joined(separator: " · "))
                    .font(.ah(.caption)).foregroundStyle(theme.muted).lineLimit(1)
            }
            Spacer(minLength: 8)
            if machine.attention?.isEmpty == false {
                Image(systemName: "exclamationmark.circle").foregroundStyle(theme.accent).accessibilityLabel("Needs attention")
            }
            Text(HouseRules.status(machine)).font(.ah(.callout)).foregroundStyle(theme.muted)
        }
        // A Mac's rows have no height of their own beyond their words.
        .padding(.vertical, ProcessInfo.processInfo.isMacCatalystApp ? 5 : 0)
        .accessibilityElement(children: .combine)
    }
}

/// One machine: what it says of itself, and what can be done with it.
private struct MachineSettings: View {
    let scene: SceneModel
    let account: AccountSession
    let model: HostsModel
    let id: String
    @State private var renaming = false
    @State private var name = ""
    @State private var removing: HouseHostDTO?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.theme.inRow) private var theme

    private func sessions(_ machine: HouseHostDTO) -> Int { HouseRules.sessions(on: machine, rows: account.hub.rows) }

    var body: some View {
        Group {
            if let machine = model.machine(id) {
                form(machine)
            } else {
                EmptyState(symbol: "desktopcomputer", title: "It’s Not in This House", message: "The machine was removed.")
            }
        }
        .navigationTitle(model.machine(id)?.name ?? "Host")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func form(_ machine: HouseHostDTO) -> some View {
        AhForm {
            if let error = model.error { Banner(text: error, tone: .error, action: ("OK", { model.clearError() })).formBanner() }
            if !machine.online, let problem = machine.problem { Banner(text: problem, tone: .warning).formBanner() }
            AhSection {
                LabeledContent("Status", value: HouseRules.status(machine))
                if !machine.online {
                    LabeledContent("Last seen") {
                        if let seen = HouseRules.lastSeen(machine) { Elapsed(seconds: seen.timeIntervalSince1970) } else { Text("Never") }
                    }
                }
                LabeledContent("Sessions", value: sessions(machine) == 0 ? "None" : "\(sessions(machine))")
                if let system = HouseRules.system(machine.os) { LabeledContent("System", value: system) }
                if let version = machine.version { LabeledContent("ah version") { Text(version).font(.ahMono(.callout)).textSelection(.enabled) } }
            } footer: {
                if machine.isHub { Text("The host this app talks to. It keeps the list of sessions on every machine here.") }
            }
            if let attention = machine.attention, machine.online || !attention.isEmpty {
                AhSection(attention.isEmpty ? "In Step" : "Needs Attention") {
                    if attention.isEmpty { Text("All in step with this host.").foregroundStyle(theme.muted) }
                    ForEach(attention, id: \.self) { Label($0.text, systemImage: "exclamationmark.circle").foregroundStyle(theme.text) }
                }
                .accessibilityIdentifier("machine-attention")
            }
            agents(machine)
            if !machine.isHub {
                AhSection("Folders") {
                    let roots = machine.roots ?? []
                    if roots.isEmpty { Text("It hasn’t said which.").foregroundStyle(theme.muted) }
                    ForEach(roots, id: \.self) { Text($0).font(.ahMono(.callout)).lineLimit(2).truncationMode(.middle).textSelection(.enabled) }
                }
            }
            AhSection {
                test(machine)
                if !machine.isHub {
                    Button("Rename…", systemImage: "pencil") {
                        name = machine.name
                        renaming = true
                    }
                    Button(machine.draining == true ? "Take Sessions Again" : "Pause New Sessions", systemImage: machine.draining == true ? "play.circle" : "pause.circle") {
                        Task { await model.setDraining(machine, machine.draining != true) }
                    }
                    .accessibilityIdentifier("machine-drain")
                }
            } footer: {
                if !machine.isHub {
                    Text(machine.draining == true ? "It’s draining: no new session starts on it. The ones there go on." : "Paused, no new session starts on it. The ones there go on.")
                }
            }
            .disabled(model.changing != nil)
            if !machine.isHub {
                AhSection {
                    Button("Remove \(machine.name)…", systemImage: "trash", role: .destructive) { removing = machine }
                        .disabled(model.changing != nil)
                        .accessibilityIdentifier("machine-remove")
                }
            }
        }
        .alert("Rename \(machine.name)", isPresented: $renaming) {
            TextField("Name", text: $name)
            Button("Cancel", role: .cancel) {}
            Button("Rename") {
                let typed = name
                Task { await model.rename(machine, to: typed) }
            }
        } message: {
            Text("What it’s called here and in New session. The machine itself keeps its name.")
        }
        .confirmingRemoval($removing, title: { "Remove \($0.name)?" }, message: HouseRules.removal(machine, sessions: sessions(machine))) { asked in
            Task {
                guard await model.remove(asked) else { return }
                scene.toast("Removed \(asked.name)")
                dismiss()
            }
        }
    }

    @ViewBuilder
    private func agents(_ machine: HouseHostDTO) -> some View {
        // The hub's own are its presets, which Settings → Agents shows too.
        let listed: [(id: String, name: String)] = machine.isHub
            ? account.hub.presets(host: nil).filter { $0.offered && !$0.isShell }.map { ($0.id, $0.name) }
            : HouseRules.agents(machine).map { ($0.id, $0.name) }
        AhSection("Agents") {
            if listed.isEmpty { Text("None found.").foregroundStyle(theme.muted) }
            ForEach(listed, id: \.id) { agent in
                HStack(spacing: 10) {
                    AgentMark(agent: agent.id, size: 22)
                    Text(agent.name)
                }
            }
            if HouseRules.checksAgents(machine, state: account.hub.state(host: nil)) {
                Button { Task { await model.checkAgents(machine) } } label: {
                    HStack {
                        Label("Check Agents Again", systemImage: "arrow.clockwise")
                        Spacer(minLength: 8)
                        if model.checking == machine.id { ProgressView().controlSize(.small) }
                    }
                }
                .disabled(model.checking != nil)
                .accessibilityIdentifier("machine-check-agents")
            }
        }
    }

    private func test(_ machine: HouseHostDTO) -> some View {
        Button { Task { await model.test(machine) } } label: {
            HStack {
                Label("Test Connection", systemImage: "wave.3.right")
                Spacer(minLength: 8)
                switch model.answers[machine.id] {
                case nil: EmptyView()
                case .asking: ProgressView().controlSize(.small)
                case .answered(let ms): Text("Answered in \(ms) ms").font(.ah(.callout)).foregroundStyle(theme.done)
                case .failed(let why): Text(why).font(.ah(.callout)).foregroundStyle(theme.danger).multilineTextAlignment(.trailing)
                }
            }
        }
        .accessibilityIdentifier("machine-test")
    }
}

/// Add a Machine: the command that joins it. The code in it goes when this closes.
private struct AddMachineSheet: View {
    let scene: SceneModel
    let hosts: HostsModel
    @State private var model: AddMachineModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.theme.inRow) private var theme

    init(scene: SceneModel, hosts: HostsModel) {
        self.scene = scene
        self.hosts = hosts
        _model = State(initialValue: AddMachineModel(api: hosts.api, machines: hosts.machines))
    }

    var body: some View {
        NavigationStack {
            AhForm {
                if let joined = model.joined {
                    AhSection {
                        Label("\(joined.name) joined", systemImage: "checkmark.circle.fill").foregroundStyle(theme.done)
                            .accessibilityIdentifier("machine-joined")
                    } footer: {
                        Text("Choose it when you start a session, or move one there from its menu.")
                    }
                } else if hosts.address == nil {
                    Banner(text: "Another machine can’t reach this host yet. Turn on Tailscale Serve for it, then come back.", tone: .warning).formBanner()
                } else {
                    if let error = model.error { Banner(text: error, tone: .error, action: ("Retry", { ask() })).formBanner() }
                    command
                }
            }
            .sheetTitle("Add a Machine")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .ahClose) { Button(role: .close) { dismiss() }.keyboardShortcut(.cancelAction).tint(.primary) }.macFlat()
            }
        }
        .task(id: hosts.address) {
            guard let address = hosts.address, model.command == nil, !model.ranOut else { return }
            await model.ask(address: address)
        }
        .task(id: model.until) {
            guard let until = model.until else { return }
            try? await Task.sleep(for: .seconds(max(0, until.timeIntervalSinceNow)))
            if !Task.isCancelled { model.runOut(at: until) }
        }
        .onChange(of: hosts.machines) { _, machines in model.seen(machines) }
        .onDisappear { model.close() }
    }

    @ViewBuilder
    private var command: some View {
        AhSection {
            if let command = model.command {
                Text(command)
                    .font(.ahMono(.callout))
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("join-command")
                Button("Copy", systemImage: "doc.on.doc") {
                    // Not this device only: the machine it's for may be a Mac that shares its
                    // clipboard. It leaves the clipboard when the code runs out.
                    UIPasteboard.general.setItems([[UIPasteboard.typeAutomatic: command]], options: [.expirationDate: model.until ?? .now])
                    Haptics.success()
                    scene.toast("Copied the command")
                }
            } else if model.ranOut {
                Text("That code has run out.").foregroundStyle(theme.muted)
                Button("New Code", systemImage: "arrow.clockwise") { ask() }.disabled(model.asking)
            } else if model.asking {
                ProgressView().frame(maxWidth: .infinity)
            }
        } header: {
            Text("On the other machine, with ah installed")
        } footer: {
            if model.command != nil { Text("Good for \(model.minutes) minutes, for one machine. Don’t share it: it lets a machine join this House.") }
        }
        AhSection {
            Text("Then start ah there, or restart it if it’s running. The machine appears here by itself.")
        } footer: {
            Text("Sessions start in that machine’s project folders; add `--root <folder>` to choose others. An ah that already has sessions of its own can’t join.")
        }
    }

    private func ask() {
        guard let address = hosts.address else { return }
        Task { await model.ask(address: address) }
    }
}
