import SwiftUI

/// Move to Another Machine (docs/spec/20-one-house.md): the machine this session goes to, its
/// folder there and what to know first, then the move itself, which can take a minute. It comes
/// out the same session, in the same place in every list.
struct MoveSheet: View {
    let scene: SceneModel
    let session: SessionModel

    var body: some View {
        if let machines = scene.hub?.machines {
            MoveForm(scene: scene, session: session, machines: machines, model: MoveModel(
                uid: session.ref,
                agent: session.row?.dto.agent ?? session.history?.dto.harness,
                from: session.row != nil ? session.row?.dto.host?.id : session.history?.dto.host?.id,
                machines: machines,
                api: session.api))
        } else {
            NavigationStack {
                EmptyState(symbol: "desktopcomputer", title: "No Other Machine", message: "No machine is joined to this host now.")
                    .toolbar { ToolbarItem(placement: .ahClose) { Button(role: .close) { scene.sheet = nil }.keyboardShortcut(.cancelAction).tint(.primary) } }
            }
        }
    }
}

private struct MoveForm: View {
    let scene: SceneModel
    let session: SessionModel
    let machines: Machines
    @State var model: MoveModel
    @State private var choosingFolder = false
    private struct Asking: Hashable { let choice: MoveModel.Asked?; let free: Bool }
    /// How it ended was said.
    @State private var told = false
    @Environment(\.theme.inRow) private var theme

    /// Why it can't go right now: it's working, or waiting for an answer.
    private var wait: String? { MoveRules.wait(session.row?.dto.status) }
    /// The machine it's on now, by id; nil while no list has it.
    private var here: String? {
        if let row = session.row { return row.dto.host?.id ?? machines.hub.id }
        return session.history.map { $0.dto.host?.id ?? machines.hub.id }
    }
    /// It's stopped for the move and started again there.
    private var running: Bool { session.row != nil }

    var body: some View {
        NavigationStack {
            AhForm {
                if model.moving {
                    AhSection {
                        HStack(spacing: 10) {
                            ProgressView()
                            Text("Moving to \(model.chosen?.name ?? "the other machine")…").font(.ah(.callout)).foregroundStyle(theme.text)
                        }
                    } footer: {
                        Text("This can take a minute. It goes on if you close this.")
                    }
                } else if let wait {
                    Section { Banner(text: wait, tone: .warning).formBanner() }
                } else if let error = model.moveError {
                    AhSection { Banner(text: error, tone: .error).formBanner() } header: { Text("It didn’t move") }
                }
                AhSection("Move to") { destinations }
                    .disabled(model.moving)
                if !model.moving { plan }
            }
            .navigationTitle("Move to Another Machine")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(role: model.moving ? .close : .cancel) { scene.sheet = nil }.keyboardShortcut(.cancelAction).tint(.primary)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(model.moveError == nil || model.asksAgain ? "Move" : "Try Again") { go() }
                        .keyboardShortcut(.return, modifiers: .command)
                        .disabled(!model.canMove || wait != nil)
                        .buttonStyle(.glassProminent)
                        .accessibilityIdentifier("move-session")
                }
            }
            // Asked again for each machine and folder, and once it's free to go: what's
            // uncommitted may have changed while it worked.
            .task(id: Asking(choice: model.choice, free: wait == nil)) {
                guard wait == nil else { return }
                await model.refresh()
            }
            .shows("\(model.list)", to: model.door, moment: model.moment)
            // It got there though the answer was lost: done.
            .onChange(of: model.arrived(on: here)) { _, arrived in if arrived, scene.sheet?.id == SceneModel.Sheet.move(session.key).id { done(to: model.chosen?.name) } }
            .sheet(isPresented: $choosingFolder) {
                if let chosen = model.chosen {
                    FolderPicker(api: session.api, machine: chosen.isHub ? nil : chosen.id, start: model.folder ?? model.plan?.cwd) { model.folder = $0 }
                }
            }
        }
    }

    private var destinations: some View {
        ForEach(model.destinations) { machine in
            let selected = machine.id == model.destination
            Button { model.destination = machine.id } label: {
                HStack(spacing: 10) {
                    Image(systemName: "desktopcomputer").foregroundStyle(machine.takesSessions ? theme.accent : theme.faint)
                    Text(machine.name).foregroundStyle(machine.takesSessions ? theme.text : theme.muted).lineLimit(1)
                    Spacer(minLength: 8)
                    if let word = machine.stateWord {
                        Text(word).font(.ah(.callout)).foregroundStyle(theme.muted)
                    } else if selected {
                        Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(theme.mark)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!machine.takesSessions)
            .accessibilityAddTraits(selected ? .isSelected : [])
            .accessibilityIdentifier("move-to:\(machine.name)")
        }
    }

    /// Its folder there and what the host says to know before it goes.
    @ViewBuilder
    private var plan: some View {
        if let chosen = model.chosen {
            if let error = model.planError {
                Section { Banner(text: error, tone: .error).formBanner() }
            }
            if model.plan == nil, model.planning {
                Section { HStack(spacing: 10) { ProgressView(); Text("Asking \(chosen.name)…").font(.ah(.callout)).foregroundStyle(theme.muted) } }
            }
            if let plan = model.plan {
                AhSection {
                    HStack(spacing: 10) {
                        Image(systemName: "folder").foregroundStyle(theme.mark)
                        Text(plan.cwd ?? "No folder yet").font(plan.cwd == nil ? .ah(.body) : .ahMono(.body)).foregroundStyle(plan.cwd == nil ? theme.muted : theme.text).lineLimit(2).truncationMode(.head)
                        Spacer(minLength: 8)
                        Button(plan.cwd == nil ? "Choose…" : "Change…") { choosingFolder = true }.buttonStyle(.borderless)
                    }
                } header: {
                    Text("Folder on \(chosen.name)")
                } footer: {
                    if plan.prepare != nil, plan.short == nil {
                        Text("\(chosen.name) makes it when you move it, and takes it back if the move doesn’t go through. Choose a folder to use one that’s there.")
                    } else {
                        Text(running ? "It stops here and starts again there with its conversation." : "It moves with its conversation and stays ended: resume it there.")
                    }
                }
                work(plan, to: chosen.name)
                if !plan.untold.isEmpty {
                    AhSection("Know First") {
                        ForEach(plan.untold, id: \.self) { need in
                            Label { Text(need.message).font(.ah(.callout)) } icon: {
                                Image(systemName: need.blocking ? "xmark.octagon.fill" : "exclamationmark.triangle").foregroundStyle(need.blocking ? theme.danger : theme.muted)
                            }
                        }
                        if plan.asks, plan.ok {
                            Toggle("Move It Anyway", isOn: $model.agreed).accessibilityIdentifier("move-anyway")
                        }
                    }
                }
            } else if model.planError != nil {
                // The folder may be what it won't take: another can still be chosen.
                Section { Button("Choose a Folder on \(chosen.name)…", systemImage: "folder") { choosingFolder = true } }
            }
        }
    }

    /// Whether its unfinished work goes too, what goes and what stays in two sentences, and what
    /// looks like a secret, one by one.
    @ViewBuilder
    private func work(_ plan: MovePlanDTO, to name: String) -> some View {
        if model.offersWork || plan.short != nil {
            AhSection {
                if model.offersWork {
                    Toggle("Bring Its Unfinished Work", isOn: $model.bring).accessibilityIdentifier("move-bring")
                }
                if let short = plan.short {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(short.goes)
                        Text(short.stays)
                    }
                    .font(.ah(.callout))
                    .foregroundStyle(theme.text)
                    .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        if model.bring, plan.short != nil, let work = plan.work, let secrets = work.secrets, !secrets.isEmpty {
            let one = secrets.count == 1
            AhSection {
                ForEach(secrets, id: \.self) { secret in
                    if work.tick == true {
                        Toggle(isOn: Binding(get: { model.ticked.contains(secret.path) }, set: { model.tick(secret, $0) })) {
                            Text(secret.shown).font(.ahMono(.callout)).foregroundStyle(theme.text)
                        }
                        .accessibilityIdentifier("move-secret:\(secret.path)")
                    } else {
                        Text(secret.shown).font(.ahMono(.callout)).foregroundStyle(theme.text)
                    }
                }
            } header: {
                Text(one ? "Looks Like a Secret" : "Look Like Secrets")
            } footer: {
                Text(work.tick == true
                    ? "\(one ? "It stays" : "They stay") on \(model.source) unless you turn \(one ? "it" : "one") on."
                    : "\(one ? "It stays" : "They stay") on \(model.source): only you, signed in, can send one.")
            }
        }
    }

    private func go() {
        guard model.takesPress else { return }
        let name = model.chosen?.name ?? "the other machine", key = session.key
        let sheet = SceneModel.Sheet.move(key)
        Task {
            guard let moved = await model.move() else {
                // Said in the sheet, or here when it was closed meanwhile.
                if scene.sheet?.id != sheet.id, let error = model.moveError { scene.toast("“\(session.title)” didn’t move: \(error)", error: true) }
                return
            }
            scene.hub?.refresh()
            // Its row may have said so first, and closed this.
            if scene.sheet?.id == sheet.id { done(to: name, problem: moved.problem) } else if !told { tell(name, moved.problem) }
        }
    }

    private func done(to name: String?, problem: String? = nil) {
        scene.sheet = nil
        tell(name ?? "the other machine", problem)
    }

    private func tell(_ name: String, _ problem: String?) {
        told = true
        if let problem { scene.toast(problem, error: true) } else { scene.toast("Moved “\(session.title)” to \(name)") }
    }
}
