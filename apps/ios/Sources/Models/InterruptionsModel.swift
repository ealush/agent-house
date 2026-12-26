import Foundation
import Observation

/// The Inbox's interrupted cards' actions (`web/InterruptedCard.tsx`): restore an incident's
/// sessions, one of them, or dismiss the incident. The host's state brings the change back.
@MainActor
@Observable
final class InterruptionsModel {
    let api: APIClient
    /// What's on its way: a card's id (an incident's, or its part in one Space), or a session's ref.
    private(set) var busy: Set<String> = []
    /// Why the last one didn't go through, by card.
    private(set) var errors: [String: String] = [:]
    private let refresh: () -> Void

    init(api: APIClient, refresh: @escaping () -> Void = {}) {
        self.api = api
        self.refresh = refresh
    }

    func restoreAll(_ card: InterruptedIncident) async {
        await run(card.id, card.id) {
            let out = try await self.api.restoreInterrupted(incident: card.incident.id, only: card.only)
            if let failed = out.failed, let first = failed.first { return "\(failed.count) couldn’t be restored: \(first.error)" }
            return nil
        }
    }

    func restore(_ row: HistoryRow, of card: String) async {
        await run(row.dto.ref, card) {
            try await self.api.restoreSession(row.dto.ref)
            return nil
        }
    }

    func dismiss(_ card: InterruptedIncident) async {
        await run(card.id, card.id) {
            _ = try await self.api.dismissInterrupted(incident: card.incident.id, only: card.only)
            return nil
        }
    }

    private func run(_ key: String, _ card: String, _ body: () async throws -> String?) async {
        busy.insert(key)
        defer { busy.remove(key) }
        do {
            errors[card] = try await body()
        } catch {
            errors[card] = APIError.shown(error)
        }
        refresh()
    }
}
