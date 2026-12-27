import Foundation
import Observation

/// Move to Another Machine (`multiHostExecution` 4, docs/spec/20-one-house.md): pick the
/// machine, see the folder it goes to and what to know, confirm, and wait while the host moves
/// it. It keeps its uid, so it's the same session in every list.
@MainActor
@Observable
final class MoveModel {
    let uid: String
    /// The machines it can go to: every one but its own.
    let destinations: [ExecutionHostDTO]
    /// The name of the machine it's on.
    let source: String
    /// The host takes a session's unfinished work along (`moveWork`).
    @ObservationIgnored private let brings: Bool
    @ObservationIgnored private let api: APIClient

    /// Where it goes, by id. Changing it asks again, for the folder that machine finds itself.
    var destination: String? {
        didSet {
            guard destination != oldValue else { return }
            folder = nil
            hasWork = false
            reset()
        }
    }
    /// The folder chosen there, in place of the one the machine found.
    var folder: String? { didSet { if folder != oldValue { reset() } } }
    /// Its unfinished work goes too, unless you say not.
    var bring = true { didSet { if bring != oldValue { unsay() } } }
    /// Of what looks like a secret in it, what you ticked, by path. Nothing is from the start.
    private(set) var ticked: [String] = [] { didSet { if ticked != oldValue { unsay() } } }
    /// It has work that can go there: said by a plan that would bring it, and still so once you've
    /// said not to.
    private var hasWork = false

    private(set) var plan: MovePlanDTO?
    /// Agreed to what the plan `asks`. A new plan asks anew.
    var agreed = false
    /// What `plan` is the answer to. With only the work asked for differently it stays on screen
    /// until the next one, and nothing goes by it.
    private var answered: Asked?
    private(set) var planning = false
    private(set) var planError: String?
    private(set) var moving = false
    /// Why the last try didn't go.
    private(set) var moveError: String?
    /// Something to know turned up that wasn't on screen when Move was tapped: it's in the list
    /// now, and Move asks for it anew.
    private(set) var asksAgain = false
    /// That list has just come: a tap meant for the one before doesn't accept it.
    private(set) var settling = false
    @ObservationIgnored private let settle: Duration
    /// What Move does as it's on screen, for `door`: another one after each change.
    private(set) var list = 0
    /// One the host changed under the tap needs longer than one you asked for.
    private(set) var moment = AnswerDoor.usual
    /// What Move asks as it's pressed (`takesPress`).
    @ObservationIgnored let door: AnswerDoor

    /// `from`: the machine it's on (nil: the hub).
    init(uid: String, agent: String?, from: String?, machines: Machines, api: APIClient, settle: Duration = .seconds(1), door: AnswerDoor = AnswerDoor()) {
        self.door = door
        self.uid = uid
        self.settle = settle
        self.api = api
        brings = machines.brings
        source = machines.machine(from)?.name ?? machines.hub.name
        destinations = machines.all.filter { $0.id != (from ?? machines.hub.id) }
        let ready = destinations.filter(\.takesSessions)
        destination = (ready.first { m in m.isHub || agent.map { m.agents?.contains($0) == true } == true } ?? ready.first)?.id
    }

    var chosen: ExecutionHostDTO? { destinations.first { $0.id == destination } }

    struct Asked: Hashable { let machine: String; let folder: String?; let secrets: [String]? }
    /// What the plan is asked for again on: the machine, the folder chosen there, and what's brought.
    var choice: Asked? { destination.map { Asked(machine: $0, folder: folder, secrets: brings && bring ? ticked : nil) } }

    /// Whether to bring its work is asked: it has some, and only a folder made for it takes it.
    var offersWork: Bool { brings && hasWork && folder == nil }

    func tick(_ secret: MovePlanDTO.Work.Secret, _ on: Bool) {
        ticked = ticked.filter { $0 != secret.path } + (on ? [secret.path] : [])
    }

    private func reset() {
        plan = nil
        unsay()
    }

    private func unsay() {
        planError = nil
        moveError = nil
        asksAgain = false
    }

    /// Asks what moving it there would do. An answer for a choice since changed is dropped.
    func refresh() async {
        guard let asked = choice, !moving else { return }
        planning = true
        defer { if choice == asked { planning = false } }
        do {
            let answer = try await api.movePlan(uid, to: asked.machine, cwd: asked.folder, secrets: asked.secrets)
            guard choice == asked else { return }
            if plan != answer {
                list += 1
                moment = AnswerDoor.usual
            }
            plan = answer
            agreed = false
            answered = asked
            planError = nil
            if asked.secrets != nil { hasWork = answer.work?.goes != nil }
            // One that's gone, or went into a commit, isn't ticked any more.
            if let left = answer.work?.secrets { ticked = ticked.filter { path in left.contains { $0.path == path } } }
        } catch {
            guard choice == asked, let message = APIError.shown(error) else { return }
            plan = nil
            planError = message
        }
    }

    /// The session is on `machine` now (nil: not known): where it was to go, so
    /// it's done, though the answer never came.
    func arrived(on machine: String?) -> Bool { !moving && machine != nil && machine == destination }

    /// Move can go: a plan for what's chosen, with nothing in the way.
    var canMove: Bool {
        guard let plan, answered == choice, plan.hostId == destination, plan.ok, plan.cwd != nil, !plan.requirements.contains(where: \.blocking) else { return false }
        return !planning && !moving && !settling && (agreed || !plan.asks)
    }

    /// Whether the press behind what happens now may move it: it came down after what's shown had stood for its moment.
    var takesPress: Bool { canMove && door.takes("\(list)") }

    /// Moves it, having shown what the plan said. Nil when it didn't go: `moveError` says why,
    /// and the plan is asked for again when the host refused, as what it said may have changed.
    func move() async -> MovedSessionDTO? {
        guard takesPress, let plan, let asked = choice else { return nil }
        moving = true
        moveError = nil
        asksAgain = false
        do {
            // Still `moving`: the sheet closes on it, with nothing more to ask.
            return try await api.move(uid, to: asked.machine, cwd: asked.folder, secrets: asked.secrets, accepting: plan.requirements)
        } catch {
            let error = APIError.wrap(error)
            moving = false
            if case .transport = error {
                // What was shown stands: asked again, the host answers as done, or that it's on its
                // way. A preview would only say it's there already.
                moveError = "\(error.message) It may still be moving: trying again is safe."
            } else {
                await refresh()
                moveError = error.message
                if case .needsConfirmation = error { askAgain() }
            }
            return nil
        }
    }

    private func askAgain() {
        asksAgain = true
        list += 1
        moment = settle / Duration.seconds(1)
        settling = true
        Task { [settle] in
            try? await Task.sleep(for: settle)
            settling = false
        }
    }
}
