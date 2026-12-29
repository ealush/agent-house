import SwiftUI
import UIKit

/// What a new session starts with, and its start (`apps/server/web/NewSession.tsx`): held by the
/// screen New session is, which is a session's own place, so the session it starts takes over
/// where it is. Each agent comes back as it was last started, and the place as last time.
@MainActor
@Observable
final class NewSessionDraft {
    let scene: SceneModel
    let context: SceneModel.NewSessionContext

    /// The peer it starts on; nil: the host itself, or a machine that joined it (`machine`).
    var host: String?
    /// The joined machine it starts on, by id (docs/spec/20-one-house.md); nil: the host itself.
    private(set) var machine: String?
    /// Why it isn't the machine last used on this project.
    private(set) var machineNote: String?
    /// The machine or the folder was chosen here: neither changes by itself from then on.
    private var placeChosen = false
    /// The folder on the machine just chosen is being worked out.
    private var placing = false
    /// The folder before the last change of machine, to go straight back to.
    private var before: MachineChoice.Before?
    /// A start whose answer didn't come: the next Send asks about the same one.
    private var attempt = LaunchAttempt()
    var presetID = ""
    var cwd = ""
    private(set) var dirState: DirState?
    /// The folder and the machine it wasn't started in: git didn't answer there, so it couldn't get a checkout of its own.
    private var unansweredAt: String?
    /// The folder is a repository with a commit: a checkout of its own can be made of it.
    private var dirForks = false
    /// How this project's new checkouts are set up, as far as it's known.
    private let setup = SetupReading()
    /// Send was pressed before it was known what this project asks, and nothing began.
    private var stoppedAt: String?
    /// How often the setup's page has gone from over Send.
    private var setupPages = 0
    /// What's pressed right after either was pressed for what stood there before.
    let sendDoor = AnswerDoor(moment: SetupWords.rest)
    /// The machine won't look in that folder, in its words.
    private(set) var dirRefusal: String?
    /// Where new folders go on this host.
    private(set) var root: String?
    var gitInit = true
    /// The worktree switch as touched; nil until then (`worktree` reads the default).
    private var worktreeChosen: Bool?
    /// Untouched, a host with Checkouts isolates a coding agent in a repository by itself;
    /// an older host makes a worktree only when asked.
    var worktree: Bool {
        get { worktreeChosen ?? (hostIsolates && isolates != false) }
        set { worktreeChosen = newValue }
    }
    /// By what was kept of it until its state is here: opened right after the app, it's no older host.
    private var hostIsolates: Bool { (hub?.state(host: host) ?? (host == nil ? hub?.shownState : nil))?.supports("checkouts") == true }
    /// What the machine says of that itself: false where `checkouts.autoIsolate` is off, and a session starts in the folder.
    private var isolates: Bool?
    var resume = false
    var mode = "default"
    private(set) var model: String?
    private(set) var effort: String?
    /// The effort picked with each model while this is open, by "preset|model".
    private var picked: [String: String] = [:]
    /// "Trust the folder automatically", the picked agent's own: whatever machine it starts on.
    var trust: Bool {
        get { LaunchState.trusts(scene.app.preferences.launchMemory[presetID]) }
        set { scene.app.preferences.launchMemory[presetID] = LaunchState.trusting(scene.app.preferences.launchMemory[presetID], newValue) }
    }
    var label = ""
    /// Optional explicit virtual Space membership, decoupled from the repository/folder `cwd`.
    var spaceName: String?
    /// Optional supervision role/manager when starting on a host with `features.supervision`.
    enum SupervisionChoice: Equatable, Hashable {
        case independent
        case chief
        case worker(String)
    }
    var supervisionChoice: SupervisionChoice = .independent
    /// "Other model version", for agents that take any model id.
    var customModel = ""
    /// The tmux session it goes into; `newTmux` names a new one.
    var tmuxSession: String? {
        get { tmux.session(on: hub?.state(host: host)) }
        set { tmux.pick(newValue) }
    }
    var newTmux: String {
        get { tmux.name(on: hub?.state(host: host)) }
        set { tmux.write(newValue, on: hub?.state(host: host)) }
    }
    private var tmux = TmuxChoice()
    var extraArgs = ""
    private(set) var projects: [String] = []
    /// The first message, typed (or dictated) in the box.
    var text: String {
        get { box?.text ?? "" }
        set { box?.text = newValue }
    }
    /// The box: the first message and what's attached, made for the host the session starts
    /// on. Each file uploads to the host as soon as it's picked, with no session yet to send it
    /// to; the session's box takes the files over with the first message
    /// (`ComposerModel.adopt`).
    private(set) var box: ComposerModel?
    /// Dictation into the box, heard as the host the session starts on hears it.
    private(set) var dictation: DictationModel?

    enum Phase { case ready, starting }
    private(set) var phase: Phase = .ready
    /// It has taken a while, and what takes it is the copy it will work in.
    private(set) var copying = false
    /// What it says while it starts.
    var startingLine: String {
        copying ? "Making its copy of \(folderName)…" : "Starting \(preset?.name ?? "the agent")…"
    }
    /// The first message as it went, shown while the session starts.
    private(set) var sent: String?
    private(set) var error: String?
    private var loaded = false

    init(scene: SceneModel, context: SceneModel.NewSessionContext) {
        self.scene = scene
        self.context = context
    }

    private var hub: HubStore? { scene.hub }

    /// The machines to choose from: the host and those that joined it. Nil with only the host,
    /// and for a peer, which has its own.
    var machines: Machines? { host == nil ? Machines(hub?.shownState, chosen: machine) : nil }
    /// The joined machine chosen, as it is now; nil on the host itself.
    var joined: ExecutionHostDTO? { machines?.joinedMachine(machine) }
    /// The machine it starts on leaves a new project's trust question to you, once.
    var trustsOnce: Bool { hub?.trustsOnce(host: host, machine: machine) == true }
    /// The machine chosen can't take a session now.
    var machineProblem: String? {
        guard machine != nil else { return nil }
        guard let joined else { return "That machine is no longer part of this House" }
        return joined.stateLine
    }

    /// The agents to start, the ones started lately first, a shell last.
    var presets: [PresetDTO] {
        let all = MachineChoice.presets(hub?.presets(host: host) ?? [], on: joined)
        let recent = scene.app.preferences.recentAgents
        return all.sorted { a, b in (recent.firstIndex(of: a.id) ?? 99, a.isShell ? 1 : 0) < (recent.firstIndex(of: b.id) ?? 99, b.isShell ? 1 : 0) }
    }

    var supportsSupervision: Bool { hub?.state(host: host)?.supports("supervision") == true }
    var supportsVirtualSpaces: Bool { hub?.state(host: host)?.supports("spaces", version: 2) == true }
    /// The host works out each session's Space (`spaces` 3): the Space is chosen beside the
    /// folder, and the folder's project proposes its own (SPC-6).
    var placesSpaces: Bool { hub?.placesSpaces(host: host) == true }

    /// The Spaces made on the chosen host.
    private var hostSpaces: [SpaceDTO] {
        guard let hub else { return [] }
        return hub.spaces.list(host: host ?? hub.hostname ?? "")?.spaces.filter { $0.kind == .space } ?? []
    }

    /// User-created virtual Spaces (`kind == .space`) on the selected host.
    var availableSpaces: [String] {
        guard let hub else { return [] }
        if placesSpaces { return hostSpaces.map(\.name) }
        let hostName = host ?? hub.hostname ?? ""
        return hub.spaces.plain.filter { $0.host == hostName }.map(\.name)
    }

    /// The Space the folder's project is attached to (`spaces` 3), if any.
    var folderSpace: String? { folderSpace(cwd) }

    private func folderSpace(_ folder: String) -> String? {
        SpacePlacement.attachedSpace(folder: folder.trimmingCharacters(in: .whitespaces), spaces: hostSpaces, home: hub?.state(host: host)?.home)
    }

    /// Picking a Space proposes its first project as the folder (its own folder when it has
    /// none), unless the folder is in one of its projects already; "No Space" (nil) keeps the
    /// folder. An older host only takes the Space.
    func choose(space next: String?) {
        spaceName = next
        // A Space's projects are folders on the host: on a joined machine only the Space changes.
        guard placesSpaces, machine == nil, let next, let space = hostSpaces.first(where: { $0.name == next }),
              let folder = SpacePlacement.proposedFolder(for: space, current: cwd, home: hub?.state(host: host)?.home),
              folder != cwd else { return }
        choose(folder: folder)
        spaceName = next
    }

    /// Live Chiefs of Staff on the chosen host, with Chiefs for the current Space/folder first.
    var availableChiefs: [SessionRow] {
        guard let hub, supportsSupervision else { return [] }
        let hostName = host ?? hub.hostname ?? ""
        let home = hub.state(host: host)?.home
        let effectiveSpace = spaceName ?? (placesSpaces ? "" : folderName)
        let inSpace = SpacePortalLogic.chiefsInSpace(hub.rows, spaceName: effectiveSpace, spacePath: cwd, host: hostName, home: home)
        let inSpaceUids = Set(inSpace.map(\.uid))
        let others = hub.rows.filter { $0.host == hostName && $0.dto.supervision?.role == .chief && !inSpaceUids.contains($0.uid) }
        return inSpace + others
    }

    var supervisionLabel: String? {
        switch supervisionChoice {
        case .independent: return nil
        case .chief: return "Chief"
        case .worker(let uid):
            return availableChiefs.first(where: { $0.uid == uid })?.title ?? "Worker"
        }
    }

    var preset: PresetDTO? { presets.first { $0.id == presetID } }

    /// The folder's last name ("orbit-web"), for chips and titles.
    var folderName: String {
        let trimmed = cwd.trimmingCharacters(in: .whitespaces)
        let path = trimmed.hasSuffix("/") && trimmed.count > 1 ? String(trimmed.dropLast()) : trimmed
        return path.isEmpty ? "No folder" : (path as NSString).lastPathComponent
    }

    var dirProblem: String? {
        dirRefusal ?? MachineChoice.folderProblem(dirState, on: joined)
    }

    var canStart: Bool {
        phase == .ready && preset != nil && !cwd.trimmingCharacters(in: .whitespaces).isEmpty && dirProblem == nil
            && machineProblem == nil && !placing
            // A joined machine has tmux sessions of its own: it picks.
            && (machine != nil || tmuxSession != nil || !newTmux.trimmingCharacters(in: .whitespaces).isEmpty)
            // Not mid-dictation: its words aren't all in the box yet.
            && dictation?.isBusy != true
    }

    /// Once, when the screen first shows: what it was opened with, else as last time.
    func load() async {
        guard !loaded else { return }
        loaded = true
        let last = scene.app.preferences.lastPlace
        host = context.host ?? (context.cwd == nil ? last?.host : nil)
        if hub?.hosts.contains(where: { !$0.isSelf && $0.name == host && $0.online }) != true { host = nil }
        let initialRaw = context.cwd ?? (last.flatMap { $0.host == host ? $0.cwd : nil })
            ?? LaunchState.newestProject(hub?.rows.filter { $0.isLocal == (host == nil) } ?? []) ?? "~"
        cwd = LaunchState.canonicalProjectPath(initialRaw)
        // Opened from a Space (`""`: from "Not in a Space"), that one; else the folder's.
        if placesSpaces {
            if let asked = context.spaceName { spaceName = asked.isEmpty ? nil : asked } else { spaceName = folderSpace }
        } else {
            spaceName = context.spaceName.flatMap { $0.isEmpty ? nil : $0 }
        }
        makeBox()
        if let first = context.preset.flatMap({ id in presets.first { $0.id == id } }) ?? presets.first {
            presetID = first.id
            applyDefaults(first)
        }
        // A note's files (paths in its words) as tiles and chips, as if attached here (SCR-7).
        if let prompt = context.prompt {
            if let box = attached { box.compose(prompt, fromHost: true) } else { text = prompt }
        }
        if let name = context.label, label.isEmpty { label = name }
        if let sup = context.supervision {
            if sup.role == .chief {
                supervisionChoice = .chief
            } else if let manager = sup.managedBy, !manager.isEmpty {
                supervisionChoice = .worker(manager)
            }
        }
        await openOnLastMachine()
        // A box left on another machine's New session comes to this one's, once that's settled.
        placeFiles()
        // A note attached as a file: a tile in the box, uploaded to the host it starts on.
        if let file = context.attachment, let box = attached { await box.attach(name: file.name, data: file.data, image: false) }
        await loadProjects()
        await checkDir()
    }

    func choose(preset: PresetDTO) {
        presetID = preset.id
        applyDefaults(preset)
    }

    func choose(host next: String?) {
        guard next != host else { return }
        // Handed on from a session (Send To): only its own ah knows it by its link.
        let words = context.from.map { SendToWords.aimed(text, was: host == context.host ? $0.link : $0.name, now: next == context.host ? $0.link : $0.name) } ?? text
        host = next
        machine = nil
        machineNote = nil
        before = nil
        placing = false
        placeChosen = true
        // Each host has its own tmux sessions.
        tmux = TmuxChoice()
        makeBox()
        if words != text { text = words }
        projects = []
        if !presets.contains(where: { $0.id == presetID }), let first = presets.first { choose(preset: first) }
        // Another host's Spaces: the one chosen if it has it, else its folder's.
        if placesSpaces, spaceName.map({ !availableSpaces.contains($0) }) ?? true { spaceName = folderSpace }
        Task { await loadProjects() }
    }

    /// The machine you last started a session on, for this project, with its folder there
    /// (`MachineChoice.opening`). Not once a machine or a folder was chosen here, nor once it starts.
    private func openOnLastMachine() async {
        guard let hub, let machines, !placeChosen else { return }
        let asked = cwd
        let project = try? await hub.client(host: nil).projectMachines(cwd: asked)
        guard !placeChosen, phase == .ready, host == nil, cwd == asked else { return }
        let wanted = context.preset.flatMap { id in hub.presets(host: nil).first { $0.id == id } }
        let choice = MachineChoice.opening(
            asked, machines: hub.machines ?? machines, project: project, seenOn: MachineChoice.seen(asked, rows: hub.rows),
            holdsFiles: context.attachment != nil || box?.attachments.isEmpty == false,
            lacks: { there in wanted.flatMap { w in MachineChoice.presets([w], on: there).isEmpty ? w.name : nil } })
        let was = preset
        machine = choice.machine
        machineNote = choice.note
        cwd = choice.folder
        if choice.machine != nil { machineChanged(from: was, opening: true) }
    }

    /// Another machine: the project's folder there, its own projects, the agents it can run. The
    /// first message's files go there too, or are let go where they can't.
    func choose(machine next: String?) {
        guard next != machine, phase == .ready, let hub, let machines, let there = machines.machine(next) else { return }
        let from = machine ?? machines.hub.id, folder = cwd, settled = !placing, was = preset
        machine = next
        machineNote = nil
        placeChosen = true
        machineChanged(from: was)
        placing = true
        Task {
            let project = try? await hub.client(host: nil).projectMachines(cwd: folder)
            // Changed again meanwhile: that one works it out.
            guard machine == next, host == nil else { return }
            placing = false
            // A folder chosen there meanwhile stands.
            if cwd == folder {
                let led = MachineChoice.folder(on: there, from: folder, folders: project?.folders ?? [:], before: before)
                before = settled ? .init(machine: from, folder: folder, became: led) : nil
                cwd = led
                await checkDir()
            }
            await loadProjects()
        }
    }

    private func machineChanged(from was: PresetDTO?, opening: Bool = false) {
        projects = []
        root = nil
        isolates = nil
        dirState = nil
        dirRefusal = nil
        // The former machine's, none of it.
        dirForks = false
        setup.forget()
        if !presets.contains(where: { $0.id == presetID }), let first = presets.first { choose(preset: first) } else { refit(from: was, opening: opening) }
        guard let box, let hub else { return }
        wire(box, api: hub.client(host: host), hub: hub)
        placeFiles()
    }

    /// What's attached goes to the machine it starts on.
    private func placeFiles() {
        if let box, box.place(on: machine, takesFiles: machine == nil || machines?.files == true), let joined {
            scene.toast("\(MachineChoice.noFiles(on: joined.name)): the ones attached were let go")
        }
    }

    /// Why nothing can be attached to the first message, when it's the machine's doing.
    var noFiles: String? {
        guard machine != nil, machines?.files != true, preset?.isShell != true else { return nil }
        return joined.map { MachineChoice.noFiles(on: $0.name) }
    }

    /// A folder whose project is attached to a Space proposes that Space (`spaces` 3); one in
    /// none keeps the Space chosen.
    func choose(folder: String) {
        cwd = folder
        placeChosen = true
        dirForks = false
        setup.forget()
        if placesSpaces, let attached = folderSpace(folder) { spaceName = attached }
        dirState = nil
        dirRefusal = nil
        Task { await checkDir() }
    }

    /// Each model brings its own effort: the one picked with it here, else the one it last
    /// started with.
    func choose(model next: String?) {
        model = next
        customModel = ""
        guard let preset else { return }
        var chosen = scene.app.preferences.launchMemory[preset.id]?.effortsByModel ?? [:]
        if let here = picked["\(preset.id)|\(next ?? "default")"] { chosen[next ?? "default"] = here }
        effort = LaunchState.effort(for: next, preset: preset, chosen: chosen, current: effort)
    }

    func choose(effort next: String?) {
        effort = next
        picked["\(presetID)|\(model ?? "default")"] = next ?? "default"
    }

    /// The same agent on the machine just picked: what was chosen goes along where that one has it
    /// too, and what it doesn't have is said.
    private func refit(from before: PresetDTO?, opening: Bool = false) {
        guard let p = preset, let before, before.id == p.id, before != p else { return }
        let own = hub?.presets(host: nil).first { $0.id == p.id }
        // Opened there, nothing chosen yet: as it was last started, read with that machine's list.
        let last = LaunchState.remembered(scene.app.preferences.launchMemory[p.id], preset: before, hub: own)
        if opening, customModel.isEmpty, (mode, model, effort) == (last.mode, last.model, last.effort) { return applyDefaults(p) }
        let typed = customModel.trimmingCharacters(in: .whitespaces)
        let fit = LaunchState.fitting(mode: mode, model: typed.isEmpty ? model : typed, effort: effort, before: before, preset: p, hub: own)
        let listed = fit.model.map { id in (p.models ?? []).contains { $0.id == id } } ?? true
        mode = fit.mode
        model = listed ? fit.model : p.defaultModel
        customModel = listed ? "" : (fit.model ?? "")
        effort = fit.effort
        if p.resume == nil { resume = false }
        if !opening, let line = MachineChoice.lackingNote(p.name, on: joined?.name ?? hub?.hostname ?? "this host", lacks: fit.lacks) { machineNote = line }
    }

    /// Each agent comes back as it was last started from here (a dangerous mode never does).
    private func applyDefaults(_ p: PresetDTO) {
        let last = LaunchState.remembered(scene.app.preferences.launchMemory[p.id], preset: p, hub: joined == nil ? nil : hub?.presets(host: nil).first { $0.id == p.id })
        mode = last.mode
        let listed = last.model.map { id in (p.models ?? []).contains { $0.id == id } } ?? true
        model = listed ? last.model : p.defaultModel
        customModel = listed ? "" : (last.model ?? "")
        effort = last.effort
        resume = false
    }

    /// A box for the host it starts on, the words in it carried over. Files attached for
    /// another host go with that host's box: they were uploaded to that machine, where this
    /// session won't run. A dictation under way stops, what it put in the box so far kept.
    private func makeBox() {
        guard let hub else { return }
        // Back to New session: the box it was left with (`SceneModel.newSessionBox`), unless
        // what it was opened with (a note's words, a file) fills one of its own.
        let kept = box == nil && context.prompt == nil && context.attachment == nil ? scene.newSessionBox : nil
        let api = hub.client(host: host)
        if let kept, kept.host == host {
            box = kept.box
            wire(kept.box, api: api, hub: hub)
            makeDictation(api, hub: hub)
            return
        }
        let old = box ?? kept?.box
        let dropped = old?.attachments ?? []
        for file in dropped { old?.removeAttachment(file.id) }
        if let leaving = dictation, leaving.phase != .idle { Task { await leaving.cancel() } }
        // With nothing to carry over, what an app that ended left in this box, unless it's opened with words of its own.
        let fresh = ComposerModel(api: api, outbox: scene.app.outbox, key: SceneModel.newSessionKey, uid: "", isShell: false,
                                  takesUp: old == nil && context.prompt == nil && context.attachment == nil)
        if let old {
            fresh.take(old)
            old.movedOut()
        }
        wire(fresh, api: api, hub: hub)
        box = fresh
        scene.newSessionBox = (host, fresh)
        makeDictation(api, hub: hub)
        if !dropped.isEmpty { scene.toast("Attach the files again: they went to the other host") }
    }

    /// What the box looks up as you type, as a session's does: @ the files in the folder it
    /// starts in (a host that lists a folder's files), # the sessions on its host. No / commands:
    /// there's no agent yet to ask for them.
    private func wire(_ box: ComposerModel, api: APIClient, hub: HubStore) {
        let machine = machine
        let listing = MentionFiles { [api] dir in try await api.list(path: dir.path, hidden: true, on: machine).entries }
        box.mentionLookup = MentionLookup(files: listing, cwd: { [weak self] in self?.filesDir })
        box.filesFolder = { [weak self] in
            guard let self, let dir = self.filesDir, hub.state(host: self.host)?.supports("folderFiles") == true else { return nil }
            return (dir, false)
        }
        box.sessionsProvider = { [weak self, weak hub] in
            guard let self, let hub else { return [] }
            return hub.rows.filter { self.host == nil ? $0.isLocal : $0.host == self.host }
        }
        box.currentSpace = { [weak self] in self?.spaceName }
    }

    /// The folder it starts in, once it's there (one made on starting has no files yet).
    private var filesDir: String? {
        let path = cwd.trimmingCharacters(in: .whitespaces)
        guard !path.isEmpty, dirState == .dir else { return nil }
        return LaunchState.canonicalProjectPath(path)
    }

    private func makeDictation(_ api: APIClient, hub: HubStore) {
        let host = host
        dictation = DictationModel(api: api, thisDevice: DictationModel.thisDeviceName, hostDoesVoice: { [weak hub] in hub?.state(host: host)?.supports("voice") ?? false }, makeCapture: { DictationModel.makeCapture() })
    }

    /// What's attached, unless it starts a shell (a first command takes no files), or on a joined
    /// machine the host can't send files to.
    var attached: ComposerModel? { preset?.isShell == true || (machine != nil && machines?.files != true) ? nil : box }

    /// Dictation, unless it starts a shell (a first command isn't spoken).
    var dictates: DictationModel? { preset?.isShell == true ? nil : dictation }

    private func loadProjects() async {
        guard let hub else { return }
        let asked = host, there = machine
        let listed = (try? await hub.client(host: asked).projects(on: there)) ?? []
        var seen = Set<String>()
        let clean = listed.map(LaunchState.canonicalProjectPath).filter { seen.insert($0).inserted }
        if host == asked, machine == there { projects = clean }
    }

    func checkDir() async {
        guard let hub else { return }
        let path = cwd.trimmingCharacters(in: .whitespaces)
        guard !path.isEmpty else { return }
        let asked = host, there = machine
        await looked(await InTime.ask(SetupReading.patience, { try await hub.client(host: asked).dir(path, on: there) }, late: { [weak self] status in
            // Said already that it couldn't be looked at, and it's here after all.
            guard let self, setup.folderUnread else { return }
            Task { await self.looked(.success(status), path, on: asked, there) }
        }), path, on: asked, there)
    }

    private func looked(_ answer: Result<DirStatus, any Error>, _ path: String, on asked: String?, _ there: String?) async {
        guard let hub else { return }
        var status: DirStatus?
        var refusal: String?
        var unread = false
        switch answer {
        case .success(let now): status = now
        case .failure(let error):
            let said = APIError.wrap(error)
            // Outside the folders sessions may start in there, which it names.
            if there != nil, case .forbidden(let why) = said { refusal = why } else { unread = !SetupReading.answers(said) }
        }
        // An answer for a folder or a machine since changed is the old one's.
        guard cwd.trimmingCharacters(in: .whitespaces) == path, host == asked, machine == there else { return }
        dirRefusal = refusal
        dirState = status?.state
        dirForks = status?.git == true && status?.hasHead != false
        if let status { (root, isolates) = (status.root, status.isolates) }
        guard hub.setsUp(host: asked, machine: there) else { return setup.forget() }
        // Not "it has none": whether it's a project at all isn't known.
        if unread { return setup.folderFailed(place) { [weak self] in await self?.checkDir() } }
        guard dirForks else { return setup.forget() }
        await setup.read(place) { try await hub.client(host: asked).on(there).checkoutSetup(path) }
    }

    /// Its host keeps setups: known once it has said what it can, which can be after this opened.
    var setsUp: Bool { hub?.setsUp(host: host, machine: machine) == true }

    /// What its checkout gets, once it's known that it has one of its own.
    var setupHere: CheckoutSetupDTO? { getsCheckout ? setup.view : nil }
    /// It couldn't be read just now, or its folder couldn't be looked at: in words.
    var setupUnread: String? { setupFailed ? SetupWords.unread(folder: setup.folderUnread, before: setup.view != nil) : nil }
    private var setupFailed: Bool { getsCheckout && setup.failed }
    /// It takes a while to find out.
    var setupSlow: Bool { getsCheckout && setup.view == nil && setup.slow }
    /// Your start waits for a word of yours about it: what Send does now, in its own words.
    var sendSays: String? { !notStarted ? nil : setupFailed ? "Start Anyway" : setupHere.flatMap(SetupWords.asks) != nil ? "Start Without Setup" : nil }
    /// Said until the next press, also once what it waited for is known: gone by itself, it looked as if nobody had pressed.
    var notStarted: Bool { stoppedAt == place && getsCheckout }
    /// What Send does now, and what lay over it: a press made for something else that stood there isn't for it.
    var sendStands: String { "\(notStarted) \(sendSays ?? "") \(setupPages)" }
    /// Send does what it always did, and its setup's page hasn't been open.
    var sendIsPlain: Bool { !notStarted && setupPages == 0 }
    /// The setup's page went: Send stands where its Save was.
    func setupPageWent() { setupPages += 1 }
    func readSetupAgain() async { await setup.tryAgain() }
    /// An agent started now works in a checkout of its own, or may: its folder couldn't be looked at.
    private var getsCheckout: Bool { (dirForks || setup.folderUnread) && worktree && !resume && preset?.isShell == false }

    /// Its page: for the folder and the machine as they are now.
    func setupPage() -> CheckoutSetupModel? {
        guard let hub, let view = setup.view else { return nil }
        let place = place
        return CheckoutSetupModel(api: hub.client(host: host).on(machine), cwd: cwd.trimmingCharacters(in: .whitespaces), machine: joined?.name, view: view) { [weak self, setup] in
            self?.stoppedAt = nil
            setup.answered($0, at: place)
        }
    }

    private func request(_ preset: PresetDTO) -> NewSessionRequest {
        let create = dirState == .new
        let chosenModel = LaunchState.chosenModel(listed: model, typed: customModel, preset: preset)
        let chosenEffort = effort != nil && (effort != preset.defaultEffort || chosenModel != nil) ? effort : nil
        let extra = extraArgs.trimmingCharacters(in: .whitespaces)
        // Untouched, the host decides (a repository, a coding agent), and an older one makes none it isn't asked for. Said as
        // "no" where this didn't know yet that it has Checkouts, it started in the project's own folder.
        let worktreeChoice: Bool? = create || preset.isShell || resume ? false : worktreeChosen
        let explicitSpace = spaceName?.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanExplicitSpace = (explicitSpace?.isEmpty == false && explicitSpace?.contains("/") == false) ? explicitSpace : nil
        let resolvedSpace: String? = {
            if let cleanExplicitSpace { return cleanExplicitSpace }
            // A `spaces` 3 host never takes the folder's name for a Space.
            if placesSpaces { return nil }
            let name = folderName.trimmingCharacters(in: .whitespacesAndNewlines)
            return (name.isEmpty || name == "No folder" || name.contains("/")) ? nil : name
        }()
        let supervision: SupervisionDTO? = {
            guard supportsSupervision, !preset.isShell else { return nil }
            switch supervisionChoice {
            case .independent: return nil
            case .chief: return SupervisionDTO(role: .chief, space: resolvedSpace)
            case .worker(let managerUid): return SupervisionDTO(role: .worker, managedBy: managerUid, space: resolvedSpace)
            }
        }()
        return NewSessionRequest(
            preset: preset.id, cwd: LaunchState.canonicalProjectPath(cwd.trimmingCharacters(in: .whitespaces)),
            // A joined machine's own default: the host's tmux sessions aren't there.
            session: machine != nil ? "" : tmuxSession ?? newTmux.trimmingCharacters(in: .whitespaces), label: label,
            resume: resume && preset.resume != nil, worktree: worktreeChoice, create: create ? true : nil, git: create ? gitInit : nil,
            mode: mode == "default" ? nil : mode, model: chosenModel, effort: chosenEffort,
            extraArgs: extra.isEmpty ? nil : extra,
            trust: preset.trust != nil && trust ? true : nil,
            // `spaces` 3: only a Space other than the folder's project's ("" for none). A folder on
            // a joined machine puts it in none, so the one chosen is always said.
            space: placesSpaces && machine == nil ? SpacePlacement.requestSpace(chosen: cleanExplicitSpace, folderSpace: folderSpace) : cleanExplicitSpace,
            supervision: supervision,
            placement: machine.map { .init(hostId: $0) })
    }

    /// Which folder it is, on which machine.
    private var place: String { "\(host ?? "")|\(machine ?? "")|\(cwd.trimmingCharacters(in: .whitespaces))" }
    /// It wasn't started: git didn't answer for this folder.
    var gitUnanswered: Bool { phase == .ready && unansweredAt == place }
    /// Your own word for it: in the project's folder, beside whoever works there.
    func startInTheFolder(animated: Bool) async {
        worktree = false
        await start(animated: animated, bySend: false)
    }

    /// The first message (or none) starts it: the choices give way, the message stays as the
    /// session's first, and the session takes over this place once the host has it.
    /// `bySend`: what Send says now has to have stood there, for its press to count.
    func start(animated: Bool, bySend: Bool = true) async {
        guard canStart, !bySend || sendIsPlain || sendDoor.takes(sendStands), let preset else { return }
        // A joined machine picks its own.
        if machine == nil { tmux.hold(on: hub?.state(host: host)) }
        // What its project asks was in sight, or there was nothing to ask.
        let looked = dirState != nil && (!getsCheckout || setup.known || setup.failed || hub?.setsUp(host: host, machine: machine) != true) || sendSays != nil
        // The chips (a quoted message, a long paste) and the words: what the box would send.
        let typed = box?.words ?? text
        let whole = box?.message ?? typed
        let message = whole.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : whole
        placeFiles()
        let files = attached?.attachments.isEmpty == false ? attached : nil
        error = nil
        unansweredAt = nil
        if sendSays == nil { stoppedAt = nil }
        withAnimation(animated ? .smooth(duration: 0.4) : nil) {
            phase = .starting
            box?.hold(true)
            // One begun meanwhile has a box of its own.
            if scene.newSessionBox?.box === box { scene.newSessionBox = nil }
            // The files said in words ("1 image · …"): their tiles come with the conversation.
            let shown = Uploads.summary(images: files?.attachments.count { $0.image } ?? 0, files: files?.attachments.count { !$0.image } ?? 0, words: message ?? "")
            sent = shown.isEmpty ? nil : shown
            text = ""
        }
        // Not started: everything back as it was, the words in the box (its chips stayed).
        func back() {
            withAnimation(animated ? .smooth(duration: 0.3) : nil) {
                phase = .ready
                if let box { box.words = typed } else { text = typed }
                sent = nil
            }
            box?.hold(false)
            if scene.newSessionBox == nil, let box { scene.newSessionBox = (host, box) }
        }
        // Pressed before the folder or its setup was known: looked at first, and that it was pressed shows meanwhile.
        let said = setupUnread
        if !looked { await checkDir() }
        guard dirProblem == nil else { return back() }
        // That the folder couldn't be looked at was in sight, and it still can't be: nothing new to say.
        if !looked, said == nil || said != setupUnread, setupFailed || setupHere.flatMap(SetupWords.asks) != nil {
            stoppedAt = place
            return back()
        }
        let asked = attempt.name(request(preset))
        let slow = dirForks && asked.worktree ?? worktree ? Task { [weak self] in
            // Most are there by then.
            try? await Task.sleep(for: .seconds(3))
            if !Task.isCancelled { self?.copying = true }
        } : nil
        let key = await scene.create(asked, host: host, failed: { [weak self] in
            guard let self else { return }
            attempt.ended($0)
            if case .gitUnanswered = $0 { unansweredAt = place }
        })
        slow?.cancel()
        copying = false
        guard let key else { return back() }
        attempt.ended(nil)
        if !preset.isShell {
            scene.app.preferences.launchMemory[preset.id] = LaunchState.remembering(
                scene.app.preferences.launchMemory[preset.id], mode: mode, model: LaunchState.chosenModel(listed: model, typed: customModel, preset: preset) ?? model,
                effort: effort)
        }
        scene.app.preferences.lastPlace = DevicePreferences.Place(host: host, cwd: LaunchState.canonicalProjectPath(cwd.trimmingCharacters(in: .whitespaces)))
        // Once the host lists it: a session screen with no row yet reads as one that ended.
        for _ in 0..<60 where hub?.row(key) == nil { try? await Task.sleep(for: .milliseconds(100)) }
        // An agent's, once its conversation is being read too: before that its screen is the
        // terminal, which showed for a moment between this and the conversation.
        if !preset.isShell, let session = scene.session(key) {
            for _ in 0..<80 where !session.hasGUI { try? await Task.sleep(for: .milliseconds(100)) }
        }
        if message == nil, files == nil {
            box?.movedOut()
        } else if let session = scene.session(key) {
            // Through the session's own box: your message in its conversation, as any is, with
            // the files (those still uploading go once they're up).
            session.composer.text = message ?? ""
            if let files { session.composer.adopt(attachmentsOf: files) }
            session.composer.submit(working: false)
            box?.movedOut()
        }
        if let noteId = context.noteId { scene.noteStarted(noteId, key: key, host: host) }
        scene.newSessionStarted(key)
    }
}

/// New session, in a session's place: the empty conversation it will be, what it starts with
/// as chips above the box, and the box the first message starts it from. Sending is the
/// start: the chips go, the message stays, and the session takes over here.
struct NewSessionScreen: View {
    @Bindable var draft: NewSessionDraft
    let scene: SceneModel
    /// The title is in a bar of UIKit's own (a phone's push), not a header here.
    var inNavigationBar = false
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .body) private var control: CGFloat = ComposerSize.control
    /// The box at rest, as tall as a session's (`ComposerView`): a touch taller than its controls.
    @ScaledMetric(relativeTo: .body) private var least: CGFloat = ComposerSize.box
    #if targetEnvironment(macCatalyst)
    @ScaledMetric(relativeTo: .body) private var chipHeight: CGFloat = 28
    #else
    @ScaledMetric(relativeTo: .body) private var chipHeight: CGFloat = 36
    #endif
    /// An agent's capsule and the folder's: with the 8 between two lines a finger has 44.
    @ScaledMetric(relativeTo: .body) private var choice: CGFloat = 36
    /// How tall what's under the agents is: they have the rest of the room.
    @State private var under: CGFloat = 0
    /// Each ask for the keyboard (the box's text takes it on a change).
    @State private var keyboardAsk = 0
    @State private var choosingFolder = false
    @State private var typingFolder = false
    @State private var typedFolder = ""
    @State private var showingMore = false
    @State private var settingUp: CheckoutSetupModel?
    /// Send says or stands where something else did a moment ago.
    @State private var sendRests = false

    #if targetEnvironment(macCatalyst)
    private static let isMac = true
    #else
    private static let isMac = false
    /// Elsewhere the options are chips over the box.
    private var optionsMenu: AnyView? { nil }
    #endif

    /// The window's height, on a Mac: where the group stands.
    @State private var deskHeight: CGFloat = 0
    /// Choosing, the Mac's group is 720 wide; started, the box is as wide as the session's it becomes.
    private var groupWidth: CGFloat {
        Self.isMac && choosing ? 720 + SessionScreen.gutter * 2 : SessionScreen.readableWidth
    }

    private var agentName: String { draft.preset?.name ?? "the agent" }

    var body: some View {
        VStack(spacing: 0) {
            #if targetEnvironment(macCatalyst)
            desk
            #else
            if !inNavigationBar { header }
            conversation
                .frame(maxHeight: .infinity)
                // The / @ # suggestions or dictation's word just above the box, over the stage, as
                // a session's float over its conversation: nothing moves while they come and go.
                .overlay(alignment: .bottom) { float }
            // The box alone at the bottom, as a session's is: what it starts with stands on it.
            box
                .padding(.horizontal, 12)
                .padding(.bottom, 8)
            #endif
        }
        .environment(\.theme, theme.forReading)
        .frame(maxWidth: groupWidth)
        .frame(maxWidth: .infinity)
        #if targetEnvironment(macCatalyst)
        .frame(maxHeight: .infinity)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { deskHeight = $0 + Self.bar }
        #endif
        // The ground a session's screen has.
        .background(theme.readingPage)
        // A folder from Finder is where it starts (a host on this Mac, and the hub's own).
        .macFolderDrop { url in
            if draft.host == nil, let folder = scene.startingFolder(dropped: url) {
                draft.choose(machine: nil)
                draft.choose(folder: folder)
            } else { scene.toast("Drop a folder on this Mac to start there") }
        }
        .task { await draft.load() }
        .task(id: draft.machine) { await scene.hub?.readMachines() }
        // With a keyboard attached the box takes it as the screen comes in, and whenever the
        // scene sends it here (⌘N asks for this screen's composer). Asked only on appearing, it
        // didn't get it after ⌘N: the sidebar's list kept the keyboard, and Return opened its
        // first session. Without one it waits for a tap: the on-screen keyboard rising as the
        // screen pushed in slid in sideways with it, then up, under the agents and the box.
        .onAppear { if draft.phase == .ready, scene.hardwareKeyboard { takeKeyboard() } }
        .onChange(of: scene.focusRequest) { _, request in
            if request?.target == .composer(SceneModel.newSessionKey), draft.phase == .ready { takeKeyboard() }
        }
        // An upload that failed says so, as a session's box does, and dictation's notes.
        .onChange(of: draft.box?.events.count ?? 0) { _, count in
            guard count > 0, let box = draft.box else { return }
            for event in box.takeEvents() {
                switch event {
                case .failed(let message): scene.toast(message, error: true)
                case .notice(let text): scene.toast(text)
                default: break
                }
            }
        }
        .sheet(isPresented: $showingMore) { NewSessionMore(draft: draft) }
        .sheet(item: $settingUp) { CheckoutSetupSheet(model: $0) }
        .onChange(of: settingUp == nil) { _, gone in if gone { draft.setupPageWent() } }
        .onChange(of: draft.setsUp) { _, now in if now { Task { await draft.checkDir() } } }
        .sheet(isPresented: $choosingFolder) {
            if let hub = scene.hub {
                FolderPicker(api: hub.client(host: draft.host), machine: draft.machine, start: draft.cwd.isEmpty ? nil : draft.cwd) { draft.choose(folder: $0) }
            }
        }
        .alert("Folder", isPresented: $typingFolder) {
            TextField("~/code/project", text: $typedFolder)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Button("Use This Folder") { if !typedFolder.trimmingCharacters(in: .whitespaces).isEmpty { draft.choose(folder: typedFolder.trimmingCharacters(in: .whitespaces)) } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("A folder on \(draft.joined?.name ?? "the host"). One that doesn’t exist yet is made when the session starts.")
        }
    }

    #if targetEnvironment(macCatalyst)
    // MARK: The Mac's

    /// One group: which agent, where, what to say, and what was changed about how. The box stands at
    /// the window's middle (49% of its height, the bar's included) and stays there as the options
    /// under it come and go. Once it starts, the choices go and the box is where a session's is.
    @ViewBuilder private var desk: some View {
        if choosing {
            VStack(alignment: .leading, spacing: MacSpace.s) {
                Spacer(minLength: MacSpace.l)
                if let error = draft.error { Banner(text: error, tone: .error) }
                FlowLayout(alignment: .leading, spacing: MacSpace.s) {
                    ForEach(draft.presets, id: \.id) { macAgent($0) }
                }
                HStack(spacing: MacSpace.xs) {
                    folderLine
                    if let machines = draft.machines { machineLine(machines) }
                }
                hint
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .frame(height: max(0, deskHeight * 0.49 - Self.bar - ComposerSize.box / 2 - MacSpace.s), alignment: .bottom)
            .padding(.horizontal, SessionScreen.gutter)
            .padding(.bottom, MacSpace.s)
            .transition(.opacity)
        } else {
            conversation.frame(maxHeight: .infinity)
        }
        box
            .padding(.horizontal, SessionScreen.gutter)
            .padding(.bottom, choosing ? 0 : ComposerSize.foot)
            // The / @ # suggestions and dictation's word stand on the box, over the choices.
            .overlay(alignment: .top) {
                float.fixedSize(horizontal: false, vertical: true).alignmentGuide(.top) { $0[.bottom] }
            }
            .zIndex(1)
        if choosing {
            Group { if let preset = draft.preset, !preset.isShell { settings(preset) } }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, SessionScreen.gutter)
                .padding(.top, MacSpace.xs)
                .transition(.opacity)
            Spacer(minLength: MacSpace.l)
        }
    }

    /// The window bar's height, over the page.
    private static let bar: CGFloat = 52

    /// Every option with its value, behind one control in the box.
    private var optionsMenu: AnyView? {
        guard let preset = draft.preset else { return nil }
        return AnyView(Menu {
            if !preset.isShell { settingChips(preset, inMenu: true) }
            Divider()
            Button("More…", systemImage: "ellipsis") { showingMore = true }
        } label: { ComposerOptionsGlyph() }
            .menuOrder(.fixed)
            .menuStyle(.button)
            .buttonStyle(.plain)
            .fixedSize()
            .tint(.primary)
            .help("Model, Effort, Permissions and More")
            .accessibilityLabel("Options"))
    }

    private func macAgent(_ p: PresetDTO) -> some View {
        let on = p.id == draft.presetID
        let name = p.isShell ? "Shell" : p.name
        let shape = RoundedRectangle(cornerRadius: 8, style: .continuous)
        return Button { draft.choose(preset: p) } label: {
            HStack(spacing: MacSpace.s) {
                AgentMark(agent: p.isShell ? nil : p.id, size: 20)
                Text(name).font(.ah(.body).weight(on ? .semibold : .regular)).foregroundStyle(on ? theme.text : theme.text2).lineLimit(1)
            }
            .padding(.horizontal, MacSpace.s)
            .frame(height: 32)
            .background(on ? theme.text.opacity(0.1) : .clear, in: shape)
            .contentShape(shape)
            .ahHover(mac: shape)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(name)
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
    }
    #endif

    // MARK: Header (iPad)

    private var header: some View {
        HStack(spacing: 12) {
            Button {
                scene.closeSession()
            } label: {
                Image(systemName: "xmark").font(.ah(.body).weight(.semibold)).frame(width: 36, height: 36)
            }
            .buttonStyle(.plain)
            .ahGlass(interactive: true, in: Circle())
            .accessibilityLabel("Close New Session")
            VStack(alignment: .leading, spacing: 1) {
                Text("New Session").font(.ah(.headline))
                // While it's being chosen, the folder is on the page.
                if !choosing { Text(place).font(.ah(.caption)).foregroundStyle(theme.muted).lineLimit(1) }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
    }

    private var choosing: Bool { draft.sent == nil && draft.phase != .starting }

    /// Where it starts: the machine or host (with more than one), then the folder.
    var place: String { NewSessionScreen.place(draft) }

    static func place(_ draft: NewSessionDraft) -> String {
        let host = draft.machines.map { draft.joined?.name ?? $0.hub.name } ?? (draft.scene.hub?.multiHost == true ? (draft.host ?? draft.scene.hub?.hostname) : nil)
        return [host, draft.folderName].compactMap { $0 }.joined(separator: " · ")
    }

    // MARK: The conversation it will be

    @ViewBuilder
    private var conversation: some View {
        if let sent = draft.sent {
            // The first message, where it will be in the conversation, while the host starts it.
            VStack(alignment: .trailing, spacing: 10) {
                Spacer(minLength: 0)
                UserBubble(text: sent, pending: draft.startingLine)
            }
            .padding(.horizontal, 18)
            .padding(.bottom, 12)
            // In once the choices have gone: together, it showed through them.
            .transition(.asymmetric(insertion: .moves(.opacity.combined(with: .offset(y: 8))).animation(.smooth(duration: 0.3).delay(0.28)), removal: .opacity))
        } else if draft.phase == .starting {
            VStack(spacing: 10) {
                ProgressView()
                Text(draft.startingLine).font(.ah(.callout)).foregroundStyle(theme.muted)
            }
            .transition(.opacity)
        } else {
            stage
                .transition(.moves(.opacity.combined(with: .scale(scale: 0.97))))
        }
    }

    // MARK: What it starts with

    /// One group on the box, in reach of the thumb that writes in it: which agent, where, and every setting
    /// it starts with. It moves up with the box, all of it in sight over the keyboard, and scrolls where
    /// there's less room than it takes (a small phone, the largest text).
    private var stage: some View {
        GeometryReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if let error = draft.error { Banner(text: error, tone: .error).padding(.horizontal, 12) }
                    WithinHeight(height: max(0, proxy.size.height - under - 36)) { agents }
                    VStack(alignment: .leading, spacing: 12) {
                        VStack(alignment: .leading, spacing: 8) {
                            // Beside each other, or the machine under the folder where both don't fit on a line.
                            ViewThatFits(in: .horizontal) {
                                HStack(spacing: 12) { places }
                                VStack(alignment: .leading, spacing: 8) { places }
                            }
                            hint
                        }
                        .padding(.horizontal, 16)
                        if let preset = draft.preset { settings(preset) }
                    }
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { under = $0 }
                }
                .padding(.vertical, 12)
                .frame(maxWidth: .infinity, minHeight: proxy.size.height, alignment: .bottomLeading)
            }
            .defaultScrollAnchor(.bottom)
            .scrollBounceBehavior(.basedOnSize)
            .scrollDismissesKeyboard(.interactively)
        }
    }

    @ViewBuilder private var places: some View {
        folderLine
        if let machines = draft.machines { machineLine(machines) }
    }

    /// Every agent there is to start, in sight at once, as many to a line as fit. Where they'd push
    /// something off the page (an iPad's narrow window over the keyboard, a small phone, the largest text)
    /// they're one line that scrolls sideways, the picked one first: neither it nor a setting is ever hidden.
    private var agents: some View {
        ViewThatFits(in: .vertical) {
            FlowLayout(alignment: .leading, spacing: 8) { ForEach(draft.presets, id: \.id) { agentCapsule($0) } }
                .padding(.horizontal, 12)
            AgentLine(presets: draft.presets, picked: draft.preset?.id) { agentCapsule($0) }
        }
    }

    /// An agent to start: its mark and name with an edge of its own, the one picked filled with ink's tint.
    private func agentCapsule(_ p: PresetDTO) -> some View {
        let on = p.id == draft.presetID
        let name = p.isShell ? "Shell" : p.name
        return Button {
            Haptics.selection()
            withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) { draft.choose(preset: p) }
        } label: {
            HStack(spacing: 7) {
                AgentMark(agent: p.isShell ? nil : p.id, size: 18)
                Text(name).font(.ah(.callout).weight(on ? .semibold : .regular)).foregroundStyle(theme.text).lineLimit(1)
            }
            .modifier(StartChoice(on: on, height: choice))
        }
        .buttonStyle(AhPressStyle(hover: false))
        .ahHover(Capsule())
        .id(p.id)
        .accessibilityLabel(name)
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
    }

    /// Under the folder: why it isn't on the machine last used, then what the folder needs first.
    @ViewBuilder
    private var hint: some View {
        Group {
            if let note = draft.machineNote { Label(note, systemImage: "desktopcomputer").foregroundStyle(theme.text2) }
            if let problem = draft.machineProblem ?? draft.dirProblem {
                Label(problem, systemImage: "exclamationmark.triangle.fill").foregroundStyle(theme.danger)
            } else if draft.dirState == .new {
                Label("Starting makes \(draft.folderName) in \((draft.cwd as NSString).deletingLastPathComponent)", systemImage: "folder.badge.plus")
                    .foregroundStyle(theme.text2)
            }
            if draft.gitUnanswered {
                VStack(alignment: .leading, spacing: 0) {
                    Label("Not started: git didn’t answer for this folder just now, so no checkout of its own could be made.", systemImage: "exclamationmark.triangle.fill")
                        .foregroundStyle(theme.danger).fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("new-session-git-unanswered")
                    HStack(spacing: 20) {
                        Button { send() } label: { Text("Try Again").frame(minHeight: Self.isMac ? 24 : 44) }
                        Button { Task { await draft.startInTheFolder(animated: !reduceMotion) } } label: { Text("Start in the Folder Itself").frame(minHeight: Self.isMac ? 24 : 44) }
                    }
                    .font(.ah(.footnote).weight(.semibold)).tint(theme.text).buttonStyle(.borderless)
                }
            }
        }
        .font(.ah(.callout))
        .multilineTextAlignment(.leading)
    }

    /// Said once, until you've answered: what this project's checkouts lack, or what it proposes.
    @ViewBuilder private var setupAsk: some View {
        // A start that git didn't answer for says so above, with its own ways on: once is enough.
        let v = draft.setupHere, asks = v.flatMap(SetupWords.asks), unread = draft.gitUnanswered ? nil : draft.setupUnread
        let settled = draft.notStarted && draft.sendSays == nil
        if asks != nil || unread != nil || settled {
            VStack(alignment: .leading, spacing: 0) {
                Text("\(Text(draft.notStarted ? "Not started yet. " : "").fontWeight(.semibold))\([unread, asks, settled && v != nil ? "Its setup is known now." : nil].compactMap(\.self).joined(separator: " "))")
                    .font(.ah(.footnote)).foregroundStyle(theme.text2).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("new-session-setup-asks")
                HStack(spacing: 20) {
                    if unread != nil { Button { Task { await draft.readSetupAgain() } } label: { Text("Try Again").frame(minHeight: Self.isMac ? 24 : 44) }.tint(theme.text) }
                    if let v, asks != nil {
                        Button { settingUp = draft.setupPage() } label: { Text(v.proposal == nil && v.state != .changed ? "Set It Up" : "Look at It").frame(minHeight: Self.isMac ? 24 : 44) }
                            .tint(v.proposal == nil ? theme.text : theme.accent)
                    }
                }
                .font(.ah(.footnote).weight(.semibold))
                .buttonStyle(.borderless)
            }
            .frame(maxWidth: Self.isMac ? nil : 420, alignment: .leading)
            .padding(.horizontal, Self.isMac ? 8 : 16)
        }
    }

    /// Model, effort, permissions and More, each a tap from its menu: as many to a row as fit,
    /// each at its own width, never squeezed into a cut-off or wrapped label.
    private func settings(_ preset: PresetDTO) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            settingLine(preset)
            setupAsk
            if preset.trust != nil {
                TrustFolderToggle(agent: preset.name, once: draft.trustsOnce, on: $draft.trust)
                    // Its switch near its words on a wide page.
                    .frame(maxWidth: Self.isMac ? nil : 420, alignment: .leading)
                    .padding(.horizontal, Self.isMac ? 8 : 16)
            }
        }
    }

    private func settingLine(_ preset: PresetDTO) -> some View {
        FlowLayout(alignment: .leading, spacing: 8) {
            if !preset.isShell { settingChips(preset) }
            if !Self.isMac { moreChip }
        }
        // A Mac drew each menu's chip as its own pull-down, squat and boxed beside More's glass
        // capsule: the label as written, as the folder line's.
        #if targetEnvironment(macCatalyst)
        .menuStyle(.button)
        .buttonStyle(.plain)
        #else
        .padding(.horizontal, 12)
        #endif
    }

    /// "in orbit-web", the folder's name a menu of the host's projects and the ways to another.
    private var folderLine: some View { placed("in") { folderMenu } }

    /// "in", then the capsule that says where: only that is the button.
    private func placed(_ word: String, @ViewBuilder _ menu: () -> some View) -> some View {
        HStack(spacing: 8) {
            if !Self.isMac { Text(word).font(.ah(.callout)).foregroundStyle(theme.muted).accessibilityHidden(true) }
            menu()
        }
    }

    private var folderMenu: some View {
        Menu {
            if !draft.projects.isEmpty {
                MenuSection("Projects") {
                    ForEach(draft.projects.prefix(8), id: \.self) { path in
                        Toggle(isOn: Binding(get: { draft.cwd == path }, set: { _ in draft.choose(folder: path) })) {
                            Text((path as NSString).lastPathComponent)
                            Text((path as NSString).deletingLastPathComponent)
                        }
                    }
                }
            }
            Section {
                Button("Choose a Folder…", systemImage: "folder") { choosingFolder = true }
                Button("Type a Path…", systemImage: "character.cursor.ibeam") {
                    typedFolder = draft.cwd
                    typingFolder = true
                }
                if let root = draft.root {
                    Button("New Folder…", systemImage: "folder.badge.plus") {
                        typedFolder = root.hasSuffix("/") ? root : root + "/"
                        typingFolder = true
                    }
                }
            }
        } label: {
            HStack(spacing: 5) {
                Image(systemName: draft.dirState == .new ? "folder.badge.plus" : "folder")
                    .imageScale(.small)
                    .foregroundStyle(draft.dirProblem != nil ? theme.danger : theme.text)
                Text(draft.folderName).foregroundStyle(draft.dirProblem != nil ? theme.danger : theme.text).lineLimit(1)
                Image(systemName: "chevron.down").imageScale(.small).foregroundStyle(theme.muted)
            }
            .modifier(PlaceLine(height: choice))
        }
        .menuOrder(.fixed)
        // A Mac's pull-down drew only the label's first words and picture ("in" and the
        // folder): the label as written, as the header's menus have it.
        #if targetEnvironment(macCatalyst)
        .menuStyle(.button)
        .buttonStyle(.plain)
        #endif
        .tint(.primary)
        .accessibilityLabel("Folder, \(draft.folderName)")
    }

    /// "on mac", the machine's name a menu of the House's machines; one that can't take a
    /// session now says why and can't be picked.
    private func machineLine(_ machines: Machines) -> some View { placed("on") { machineMenu(machines) } }

    private func machineMenu(_ machines: Machines) -> some View {
        let name = draft.machine == nil ? machines.hub.name : draft.joined?.name ?? "—"
        return Menu {
            MenuSection("Start on") { MachineOptions(machines: machines.all, selected: draft.machine ?? machines.hub.id) { draft.choose(machine: $0 == machines.hub.id ? nil : $0) } }
        } label: {
            HStack(spacing: 5) {
                Image(systemName: "desktopcomputer")
                    .imageScale(.small)
                    .foregroundStyle(draft.machineProblem != nil ? theme.danger : theme.text)
                Text(name).foregroundStyle(draft.machineProblem != nil ? theme.danger : theme.text).lineLimit(1)
                Image(systemName: "chevron.down").imageScale(.small).foregroundStyle(theme.muted)
            }
            .modifier(PlaceLine(height: choice))
        }
        .menuOrder(.fixed)
        #if targetEnvironment(macCatalyst)
        .menuStyle(.button)
        .buttonStyle(.plain)
        #endif
        .tint(.primary)
        .accessibilityLabel("Machine, \(name)")
        .accessibilityIdentifier("new-session-machine")
    }

    /// Model, effort and permissions, as a running session's chips show them.
    @ViewBuilder
    /// The Mac shows only the changed ones under its box; `inMenu`, all of them, as its menu's lines.
    private func settingChips(_ preset: PresetDTO, inMenu: Bool = false) -> some View {
        let all = inMenu || !Self.isMac
        if let models = preset.models, !models.isEmpty, all || draft.model != preset.defaultModel || !draft.customModel.isEmpty {
            let current = models.first { $0.id == draft.model }
            Menu {
                Picker("Model", selection: Binding(get: { draft.model }, set: { draft.choose(model: $0) })) {
                    Text("Default\(preset.defaultModel.map { " · \($0)" } ?? "")").tag(String?.none)
                    ForEach(models, id: \.id) { m in Text(m.name).tag(Optional(m.id)) }
                }
            } label: {
                chip("Model", "cpu", current?.name ?? (draft.customModel.isEmpty ? nil : draft.customModel), inMenu: inMenu, usual: preset.defaultModel)
            }
            .menuOrder(.fixed)
            .tint(.primary)
        }
        let levels = LaunchState.levels(preset, model: draft.model)
        if !levels.isEmpty, all || draft.effort != preset.defaultEffort {
            Menu {
                Picker("Effort", selection: Binding(get: { draft.effort }, set: { draft.choose(effort: $0) })) {
                    Text("Default\(preset.defaultEffort.map { " · \(LaunchState.effortName($0))" } ?? "")").tag(String?.none)
                    ForEach(levels, id: \.self) { Text(LaunchState.effortName($0)).tag(Optional($0)) }
                }
            } label: {
                chip("Effort", "gauge.with.dots.needle.50percent", draft.effort.map { LaunchState.effortName($0) + (Self.isMac && !inMenu ? " effort" : "") }, inMenu: inMenu, usual: preset.defaultEffort.map(LaunchState.effortName))
            }
            .menuOrder(.fixed)
            .tint(.primary)
        }
        if let modes = preset.modes, modes.count > 1, all || draft.mode != "default" {
            let current = modes.first { $0.id == draft.mode }
            Menu {
                Picker("Permissions", selection: $draft.mode) {
                    Text("Default").tag("default")
                    ForEach(modes, id: \.id) { m in
                        Label(m.name, systemImage: m.dangerous == true ? "exclamationmark.shield" : "hand.raised").tag(m.id)
                    }
                }
            } label: {
                chip("Permissions", current?.dangerous == true ? "exclamationmark.shield.fill" : "lock.shield", current.map { Self.isMac && !inMenu && ["plan", "auto"].contains($0.id) ? "\($0.name) mode" : $0.name }, danger: current?.dangerous == true, inMenu: inMenu)
            }
            .menuOrder(.fixed)
            .tint(.primary)
        }
        if draft.placesSpaces && (!draft.availableSpaces.isEmpty || draft.spaceName != nil) && (all || draft.spaceName != draft.folderSpace) {
            // "No Space", then the host's Spaces; the folder's project's is marked.
            let folderSpace = draft.folderSpace
            let listed = draft.availableSpaces
            let names = listed + (draft.spaceName.map { listed.contains($0) ? [] : [$0] } ?? [])
            Menu {
                Picker("Space", selection: Binding(get: { draft.spaceName }, set: { draft.choose(space: $0) })) {
                    Label("No Space", systemImage: "tray").tag(String?.none)
                    ForEach(names, id: \.self) { name in
                        Label {
                            Text(name)
                            if name == folderSpace { Text("This folder’s project is in it") }
                        } icon: {
                            Image(systemName: "square.stack.3d.up")
                        }
                        .tag(Optional(name))
                    }
                }
            } label: {
                chip("Space", "square.stack.3d.up", draft.spaceName ?? "No Space", inMenu: inMenu)
            }
            .menuOrder(.fixed)
            .tint(.primary)
            .accessibilityLabel("Space, \(draft.spaceName ?? "none")")
            .accessibilityIdentifier("new-session-space")
        } else if !draft.placesSpaces, draft.supportsVirtualSpaces, !draft.availableSpaces.isEmpty || draft.spaceName != nil, all || draft.spaceName != nil {
            let spaceOptions: [String] = {
                var list = draft.availableSpaces
                if let current = draft.spaceName, !list.contains(current) { list.insert(current, at: 0) }
                return list
            }()
            Menu {
                Picker("Space", selection: $draft.spaceName) {
                    Text("None (use folder)").tag(String?.none)
                    ForEach(spaceOptions, id: \.self) { name in
                        Label(name, systemImage: "square.stack.3d.up").tag(Optional(name))
                    }
                }
            } label: {
                chip("Space", "square.stack.3d.up", draft.spaceName, inMenu: inMenu)
            }
            .menuOrder(.fixed)
            .tint(.primary)
        }
        if draft.supportsSupervision && (!draft.availableChiefs.isEmpty || draft.supervisionChoice != .independent || draft.spaceName != nil) && (all || draft.supervisionChoice != .independent) {
            Menu {
                Picker("Supervision", selection: $draft.supervisionChoice) {
                    Label("Independent", systemImage: "person").tag(NewSessionDraft.SupervisionChoice.independent)
                    ForEach(draft.availableChiefs) { chief in
                        Label("Under \(chief.title)", systemImage: "person.2").tag(NewSessionDraft.SupervisionChoice.worker(chief.uid))
                    }
                    Label("Chief of Staff", systemImage: "crown").tag(NewSessionDraft.SupervisionChoice.chief)
                }
            } label: {
                let symbol: String = switch draft.supervisionChoice {
                case .independent: "crown"
                case .chief: "crown.fill"
                case .worker: "person.2.fill"
                }
                chip("Supervision", symbol, draft.supervisionLabel, inMenu: inMenu)
            }
            .menuOrder(.fixed)
            .tint(.primary)
        }
        if let v = draft.setupHere, all || SetupWords.value(v).asks {
            Button { settingUp = draft.setupPage() } label: {
                chip("Setup", "shippingbox", inMenu ? SetupWords.value(v).says : SetupWords.chip(v), inMenu: inMenu)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Setup of new checkouts, \(SetupWords.value(v).says)")
            .accessibilityIdentifier("new-session-setup")
        } else if draft.setupSlow {
            chip("Setup", "shippingbox", inMenu ? "Checking…" : "Checking the setup…", inMenu: inMenu)
                .accessibilityIdentifier("new-session-setup-checking")
        }
    }

    private var moreChip: some View {
        Button { showingMore = true } label: { chip("More", "slider.horizontal.3", nil, quiet: true) }
            .buttonStyle(.plain)
            .accessibilityLabel("More settings")
    }

    /// A setting's chip: its glyph, a quiet label and the value in force ("Model Opus 5.5"),
    /// glass as a running session's are.
    @ViewBuilder
    private func chip(_ name: String, _ symbol: String, _ value: String?, danger: Bool = false, quiet: Bool = false, inMenu: Bool = false, usual: String? = nil) -> some View {
        if inMenu {
            // A menu's line: what it sets, its value under it.
            Text(name)
            Text(value ?? usual.map { "Default · \($0)" } ?? "Default")
            Image(systemName: symbol)
        } else {
            settingChip(name, symbol, value, danger: danger, quiet: quiet)
        }
    }

    private func settingChip(_ name: String, _ symbol: String, _ value: String?, danger: Bool, quiet: Bool) -> some View {
        HStack(spacing: 4) {
            if !Self.isMac || danger { Image(systemName: symbol).imageScale(.small).foregroundStyle(Self.isMac ? theme.danger : value == nil ? theme.muted : theme.text2) }
            // At its default it says what it sets ("Model"); chosen, the value ("Opus 5.5").
            if quiet || value == nil {
                Text(name).foregroundStyle(theme.muted).lineLimit(1)
            } else if let value {
                Text(value).foregroundStyle(danger ? theme.danger : Self.isMac ? theme.text2 : theme.text).lineLimit(1)
            }
        }
        .font(.ah(.footnote).weight(.medium))
        .padding(.horizontal, Self.isMac ? 8 : 11)
        .frame(minHeight: chipHeight)
        #if targetEnvironment(macCatalyst)
        .background(danger ? theme.danger.opacity(0.14) : .clear, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
        .contentShape(Rectangle())
        .ahHover(mac: RoundedRectangle(cornerRadius: 7, style: .continuous))
        #else
        .ahGlass(tint: danger ? theme.danger.opacity(0.22) : nil, interactive: true, quiet: true, in: Capsule())
        .contentShape(Capsule())
        .ahHover(mac: Capsule())
        #endif
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(name), \(value ?? "Default")")
        .accessibilityAddTraits(.isButton)
    }

    // MARK: The box

    private var writing: Bool { draft.dictates?.isWriting == true }

    /// What floats over the stage above the box: the suggestions for what's typed, else dictation
    /// that went wrong, as a session's box has them over its conversation.
    @ViewBuilder
    private var float: some View {
        let box = draft.phase == .ready ? draft.box : nil
        let suggests = box.map { !$0.suggestions.isEmpty } == true
        let card = !suggests && box != nil && draft.dictates.map { DictationCard.shows($0) } == true
        Group {
            if suggests, let box {
                SuggestionList(items: box.suggestions, index: box.suggestionIndex, pick: { box.accept($0) }, rows: 4)
                    .padding(.horizontal, 12)
                    .padding(.bottom, 8)
                    .transition(.moves(.move(edge: .bottom).combined(with: .opacity)))
            } else if card, let dictation = draft.dictates, let box {
                DictationCard(dictation: dictation, composer: box)
                    .padding(.horizontal, 12)
                    .padding(.bottom, 8)
                    .transition(.moves(.move(edge: .bottom).combined(with: .opacity)))
            }
        }
        .animation(ComposerFloat.motion(opening: suggests, reduceMotion: reduceMotion), value: suggests)
        .animation(ComposerFloat.motion(opening: card, reduceMotion: reduceMotion), value: card)
    }

    /// The box every composer has (`ComposerBox`): what's attached, the chips, the words and
    /// dictation, as in a session's. Send is there with the box empty too, unlike a session's:
    /// here it starts the session with nothing said, the agent waiting at its prompt, the shell
    /// at its own.
    @ViewBuilder
    private var box: some View {
        if let box = draft.box {
            ComposerBox(composer: box, role: .newSession(draft, start: send), scene: scene, maxTextHeight: nil, options: optionsMenu, keyboardAsk: keyboardAsk, sendSays: draft.sendSays != nil) {
                if draft.dictates?.isDictating != true { sendButton(empty: box.isEmpty) }
            }
        } else {
            // A moment before the box is made for the host it starts on: its room, held.
            Color.clear.frame(height: least)
        }
    }

    private func sendButton(empty: Bool) -> some View {
        Button {
            send()
        } label: {
            Group {
                if let says = draft.sendSays {
                    Text(says).font(.ah(.callout).weight(.semibold)).lineLimit(1).fixedSize().padding(.horizontal, 14).frame(height: control - 12)
                } else {
                    Image(systemName: "arrow.up").font(.system(size: control * 0.34, weight: .bold)).frame(width: control - 12, height: control - 12)
                }
            }
                .foregroundStyle(theme.accentInk)
                .background(theme.accentStrong, in: Capsule())
                .opacity(draft.canStart && (draft.sendIsPlain || !sendRests) ? 1 : 0.45)
                // What was said is being written down: the ring says so, and why it waits.
                .overlay { if writing { WritingRing() } }
                .touchTarget()
        }
        .buttonStyle(.ahPress)
        .disabled(!draft.canStart)
        .accessibilityValue(writing ? "Writing down what you said" : "")
        .transition(.comes(.scale(scale: 0.6).combined(with: .opacity)))
        // Another question than the one it was pressed at: that press isn't for this one either.
        .stands(draft.sendStands, to: draft.sendDoor, resting: $sendRests)
        .accessibilityLabel(draft.sendSays ?? "Send")
        .accessibilityHint(empty ? "Starts \(agentName) and waits for you there" : "Starts \(agentName) with this as its first message")
        .accessibilityIdentifier("new-session-send")
        .keyboardShortcut(.return, modifiers: .command)
    }

    /// The box takes the keyboard (now, and again once it's in its window).
    private func takeKeyboard() { keyboardAsk += 1 }

    private func send() {
        // The keyboard goes down with the choices (the box gives it up as it starts): what
        // comes next is the conversation.
        Task { await draft.start(animated: !reduceMotion) }
    }
}

/// The agents on one line, the one picked as it comes up leading it: it keeps its order from then on.
private struct AgentLine<Capsule: View>: View {
    let presets: [PresetDTO]
    let picked: String?
    @ViewBuilder let capsule: (PresetDTO) -> Capsule
    @State private var leads: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let first = leads ?? picked
        ScrollViewReader { reader in
            ScrollView(.horizontal) {
                HStack(spacing: 8) { ForEach(presets.filter { $0.id == first } + presets.filter { $0.id != first }, id: \.id) { capsule($0) } }
            }
            .contentMargins(.horizontal, 12, for: .scrollContent)
            .scrollIndicators(.hidden)
            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            .onChange(of: picked) { _, id in withAnimation(reduceMotion ? nil : .smooth) { reader.scrollTo(id) } }
        }
        .onAppear { leads = picked }
        .onDisappear { leads = nil }
    }
}

/// Asks its view how it would be in this height, where a scroll view asks how tall it would like to be.
private struct WithinHeight: Layout {
    let height: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        subviews.first?.sizeThatFits(ProposedViewSize(width: proposal.width, height: height)) ?? .zero
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(width: bounds.width, height: height))
    }
}

/// The folder's and the machine's menus: capsules as the agents' are, a control's size on a Mac.
private struct PlaceLine: ViewModifier {
    let height: CGFloat
    func body(content: Content) -> some View {
        #if targetEnvironment(macCatalyst)
        content
            .font(.ah(.body))
            .padding(.horizontal, MacSpace.s)
            .frame(height: 28)
            .contentShape(Rectangle())
            .ahHover(mac: RoundedRectangle(cornerRadius: 7, style: .continuous))
        #else
        content.font(.ah(.callout).weight(.medium)).modifier(StartChoice(height: height))
        #endif
    }
}

/// What you tap to choose how a session starts: an agent, its folder. A fine edge round each, so none is
/// a plain word; the one picked is filled too.
private struct StartChoice: ViewModifier {
    var on = false
    let height: CGFloat
    @Environment(\.theme) private var theme
    @Environment(\.colorSchemeContrast) private var contrast

    func body(content: Content) -> some View {
        content
            .padding(.horizontal, 13)
            .frame(minHeight: height)
            .background(on ? theme.text.opacity(0.12) : .clear, in: Capsule())
            .overlay { Capsule().strokeBorder(theme.answer(contrast == .increased ? \.strong : \.edge, on: .surface), lineWidth: 1) }
            .touchTarget()
    }
}

/// The machines of a House as a menu's entries, the chosen one checked; one that can't take a
/// session now (`starting`), or be asked anything, says why under its name and can't be picked.
struct MachineOptions: View {
    let machines: [ExecutionHostDTO]
    let selected: String?
    var starting = true
    let pick: (String) -> Void

    var body: some View {
        ForEach(machines) { machine in
            Toggle(isOn: Binding(get: { machine.id == selected }, set: { _ in pick(machine.id) })) {
                Text(machine.name)
                if let word = machine.stateWord { Text(word) }
            }
            .disabled(starting ? !machine.takesSessions : !machine.online)
        }
    }
}

/// Which machine of a House a form or a page is about, as its first row: nil is the host itself.
struct MachineField: View {
    let machines: Machines
    let selected: String?
    var starting = true
    let pick: (String?) -> Void

    var body: some View {
        LabeledContent("Machine") {
            Menu {
                MachineOptions(machines: machines.all, selected: selected ?? machines.hub.id, starting: starting) { pick($0 == machines.hub.id ? nil : $0) }
            } label: {
                HStack(spacing: 4) {
                    Text(machines.machine(selected)?.name ?? "—")
                    Image(systemName: "chevron.up.chevron.down").imageScale(.small)
                }
            }
            .menuOrder(.fixed)
        }
    }
}

/// Whether the host says yes when the agent asks to trust the folder it starts in: on until you turn it
/// off, for that agent. On, a project you haven't trusted there before still asks you, `once`.
struct TrustFolderToggle: View {
    let agent: String
    let once: Bool
    @Binding var on: Bool
    @Environment(\.theme) private var theme

    static let name = "Trust the folder automatically"
    static func detail(_ agent: String, once: Bool) -> String { once ? "A new project asks you once." : "Says yes when \(agent) asks." }

    var body: some View {
        Toggle(isOn: $on) {
            VStack(alignment: .leading, spacing: 1) {
                Text(Self.name).font(.ah(.callout)).foregroundStyle(theme.text)
                Text(Self.detail(agent, once: once)).font(.ah(.footnote)).foregroundStyle(theme.muted)
            }
            .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityIdentifier("new-session-trust")
    }
}

/// The rest of what a new session can start with, behind More: where it runs, its worktree,
/// its tmux session, a name and extra arguments. Changes apply as they're made.
struct NewSessionMore: View {
    @Bindable var draft: NewSessionDraft
    @Environment(\.dismiss) private var dismiss
    @Environment(\.theme) private var theme

    var body: some View {
        NavigationStack {
            AhForm {
                if let hub = draft.scene.hub, hub.multiHost {
                    Picker("Host", selection: Binding(get: { draft.host }, set: { draft.choose(host: $0) })) {
                        ForEach(hub.hosts, id: \.name) { h in
                            Text(h.name + (h.online ? "" : " (offline)")).tag(h.isSelf ? String?.none : Optional(h.name))
                        }
                    }
                }
                AhSection {
                    if draft.dirState == .new {
                        Toggle("Initialize a git repository", isOn: $draft.gitInit)
                    } else if draft.preset?.isShell == false {
                        Toggle(isOn: $draft.worktree) {
                            Text("Its own worktree")
                            Text("A new branch in a checkout of its own, so it never collides with other agents here.")
                        }
                    }
                    if draft.preset?.resume != nil { Toggle("Resume its last conversation here", isOn: $draft.resume) }
                } header: {
                    Text(draft.folderName)
                }
                if let preset = draft.preset, LaunchState.takesCustomModel(preset) {
                    AhSection("Model") {
                        TextField("Other model version (optional)", text: $draft.customModel)
                            .font(.ahMono(.body))
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    }
                }
                AhSection("More") {
                    TextField("Name (optional)", text: $draft.label)
                    // The host's own: a joined machine's aren't listed, and it picks.
                    if draft.machine == nil {
                        Picker("tmux session", selection: $draft.tmuxSession) {
                            ForEach(draft.scene.hub?.state(host: draft.host)?.sessions ?? [], id: \.self) { Text($0).tag(Optional($0)) }
                            Text("New…").tag(String?.none)
                        }
                        if draft.tmuxSession == nil {
                            TextField("New tmux session name", text: $draft.newTmux).textInputAutocapitalization(.never).autocorrectionDisabled()
                        }
                    }
                    TextField("Extra arguments", text: $draft.extraArgs).font(.ahMono(.body)).textInputAutocapitalization(.never).autocorrectionDisabled()
                }
            }
            .sheetTitle("New Session")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                // What's set here applies as it's set: a close, as Settings has, not a "Done"
                // that reads as if nothing counted until it was pressed.
                ToolbarItem(placement: .ahClose) { Button(role: .close) { dismiss() }.keyboardShortcut(.cancelAction).tint(.primary) }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

/// New session on an iPad or a Mac: in the detail, where the session it starts will be.
struct NewSessionPane: View {
    let scene: SceneModel
    @State private var draft: NewSessionDraft

    init(scene: SceneModel) {
        self.scene = scene
        _draft = State(initialValue: NewSessionDraft(scene: scene, context: scene.newSession ?? SceneModel.NewSessionContext()))
    }

    var body: some View {
        NewSessionScreen(draft: draft, scene: scene)
    }
}

/// New session pushed on a phone, as a session is: its bar UIKit's own, its title "New
/// session" over where it starts.
@MainActor
final class NewSessionHostController: UIHostingController<Themed<NewSessionScreen>> {
    let count: Int
    private let draft: NewSessionDraft

    init(root: SceneRootController, count: Int) {
        self.count = count
        let draft = NewSessionDraft(scene: root.scene, context: root.scene.newSession ?? SceneModel.NewSessionContext())
        self.draft = draft
        super.init(rootView: Themed(app: root.scene.app, theme: root.theme) { NewSessionScreen(draft: draft, scene: root.scene, inNavigationBar: true) })
        navigationItem.largeTitleDisplayMode = .never
        navigationItem.backButtonDisplayMode = .minimal
        navigationItem.title = "New Session"
        hidesBottomBarWhenPushed = true
    }

    @MainActor required dynamic init?(coder: NSCoder) { fatalError() }

    override func updateProperties() {
        super.updateProperties()
        // While it's being chosen, the folder is on the page.
        let choosing = draft.sent == nil && draft.phase != .starting
        let subtitle = choosing ? nil : NewSessionScreen.place(draft)
        if navigationItem.subtitle != subtitle { navigationItem.subtitle = subtitle }
    }
}
