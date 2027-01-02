import Foundation
import Observation

/// Outside agents waiting to join this host, for the Inbox's Needs you (`web/OutsideAgents.tsx`):
/// asked for once when the Inbox opens, only where the host announces `externalAgents`, so no
/// host is asked what it would 404. Until the owner approves, an outside agent cannot send.
@MainActor
@Observable
final class OutsideAgentsModel {
    let api: APIClient
    private(set) var data: OutsideAgents?
    /// What's on its way, by request id.
    private(set) var busy: Set<String> = []
    /// Why the last decision didn't go through, by request id.
    private(set) var errors: [String: String] = [:]
    private var asked = false
    /// All spaces (including future) only where the host announces externalAgents 2:
    /// an older host would ignore the word and grant less than the card promised.
    var allSpacesOffered = false

    init(api: APIClient) { self.api = api }

    var pending: [OutsideRequest] { data?.pending ?? [] }
    var agents: [OutsideAgent] { data?.agents ?? [] }
    private(set) var code: OutsideCode?
    var spaces: [OutsideSpace] { data?.spaces ?? [] }
    var claimed: ClaimedState? { data?.claimed }

    /// Once, when the Inbox first shows it; `again` after a decision or a pull to refresh.
    func load(again: Bool = false) async {
        guard again || !asked else { return }
        asked = true
        do { data = try await api.outsideAgents() }
        catch { if data == nil { data = OutsideAgents() } }
    }

    func approve(_ ask: OutsideRequest, spaceIds: [String], allSpaces: Bool = false) async {
        await decide(ask) { try await self.api.approveOutside(ask.id, spaceIds: spaceIds, allSpaces: allSpaces) }
    }

    /// Settings edits: save Spaces, pause/resume, revoke. The host's list, asked again,
    /// is the truth after each one.
    func saveGrants(_ agent: OutsideAgent, spaceIds: [String], allSpaces: Bool) async {
        await change(agent) { try await self.api.setOutsideGrants(agent.id, spaceIds: spaceIds, allSpaces: allSpaces) }
    }

    func change(_ agent: OutsideAgent, action: String) async {
        await change(agent) { try await self.api.changeOutside(agent.id, action: action) }
    }

    func makeCode() async {
        do { code = try await api.outsideCode() }
        catch { errors["code"] = APIError.shown(error) }
    }

    private func change(_ agent: OutsideAgent, _ body: () async throws -> Void) async {
        guard !busy.contains(agent.id) else { return }
        busy.insert(agent.id)
        defer { busy.remove(agent.id) }
        do {
            try await body()
            errors[agent.id] = nil
            await load(again: true)
        } catch {
            errors[agent.id] = APIError.shown(error)
        }
    }

    func deny(_ ask: OutsideRequest) async {
        await decide(ask) { try await self.api.denyOutside(ask.id) }
    }

    private func decide(_ ask: OutsideRequest, _ body: () async throws -> Void) async {
        guard !busy.contains(ask.id) else { return }
        busy.insert(ask.id)
        defer { busy.remove(ask.id) }
        do {
            try await body()
            errors[ask.id] = nil
            // Gone from Needs you at once; the host's list, asked again, is the truth after.
            data?.pending.removeAll { $0.id == ask.id }
            await load(again: true)
        } catch {
            errors[ask.id] = APIError.shown(error)
        }
    }
}
