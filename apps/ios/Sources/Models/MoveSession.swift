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
    @ObservationIgnored private let api: APIClient

    /// Where it goes, by id. Changing it asks again, for the folder that machine finds itself.
    var destination: String? {
        didSet {
            guard destination != oldValue else { return }
            folder = nil
            reset()
        }
    }
    /// The folder chosen there, in place of the one the machine found.
    var folder: String? { didSet { if folder != oldValue { reset() } } }

    private(set) var plan: MovePlanDTO?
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

    /// `from`: the machine it's on (nil: the hub).
    init(uid: String, agent: String?, from: String?, machines: Machines, api: APIClient, settle: Duration = .seconds(1)) {
        self.uid = uid
        self.settle = settle
        self.api = api
        destinations = machines.all.filter { $0.id != (from ?? machines.hub.id) }
        let ready = destinations.filter(\.takesSessions)
        destination = (ready.first { m in m.isHub || agent.map { m.agents?.contains($0) == true } == true } ?? ready.first)?.id
    }

    var chosen: ExecutionHostDTO? { destinations.first { $0.id == destination } }

    private struct Asked: Equatable { let machine: String; let folder: String? }
    private var choice: Asked? { destination.map { Asked(machine: $0, folder: folder) } }
    /// What the plan is asked for again on: the machine, and the folder chosen there.
    var planKey: String { "\(destination ?? "")|\(folder ?? "")" }

    private func reset() {
        plan = nil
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
            let answer = try await api.movePlan(uid, to: asked.machine, cwd: asked.folder)
            guard choice == asked else { return }
            plan = answer
            planError = nil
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
        guard let plan, plan.hostId == destination, plan.ok, plan.cwd != nil, !plan.requirements.contains(where: \.blocking) else { return false }
        return !planning && !moving && !settling
    }

    /// Moves it, having shown what the plan said. Nil when it didn't go: `moveError` says why,
    /// and the plan is asked for again when the host refused, as what it said may have changed.
    func move() async -> MovedSessionDTO? {
        guard canMove, let plan, let asked = choice else { return nil }
        moving = true
        moveError = nil
        asksAgain = false
        do {
            let moved = try await api.move(uid, to: asked.machine, cwd: asked.folder, accepting: plan.requirements)
            moving = false
            return moved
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
        settling = true
        Task { [settle] in
            try? await Task.sleep(for: settle)
            settling = false
        }
    }
}
