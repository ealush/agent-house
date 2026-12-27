import SwiftUI

/// Sessions cut off together (`web/InterruptedCard.tsx`): what did it and when, ah bringing
/// them back or yours to restore, each one it gave up on and why, Restore and Dismiss.
struct InterruptedCard: View {
    let incident: InterruptedIncident
    let model: InterruptionsModel
    let open: (HistoryRow) -> Void
    @State private var door = AnswerDoor()
    @Environment(\.theme) private var page
    /// On a request's card.
    private var theme: Theme { page.inRequest }

    var body: some View {
        let busy = model.busy.contains(incident.id) || incident.sessions.contains { model.busy.contains($0.dto.ref) }
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: InboxView.markGap) {
                Image(systemName: "arrow.clockwise").font(.system(size: 17)).foregroundStyle(theme.accent).frame(width: InboxView.rowMark).accessibilityHidden(true)
                Text(incident.title).font(.ah(.headline)).foregroundStyle(theme.text)
            }
            VStack(alignment: .leading, spacing: 10) {
                Text("\(incident.line { $0.formatted(date: .omitted, time: .shortened) }) \(incident.next)")
                    .font(.ah(.callout)).foregroundStyle(theme.text2)
                    .frame(maxWidth: 740, alignment: .leading)
                InterruptedFailures(incident: incident)
                if incident.sessions.count > 1 { InterruptedSessions(incident: incident, model: model, door: door, open: open) }
                InterruptedFailures(incident: nil, error: model.errors[incident.id])
                HStack(spacing: 10) {
                    Button(model.busy.contains(incident.id) ? "Restoring…" : incident.incident.count == 1 ? "Restore" : "Restore All") { if door.takes(incident.id) { Task { await model.restoreAll(incident) } } }
                        .ahFilled()
                        .lineLimit(1).fixedSize()
                        .takesSteadyTaps()
                    Button("Dismiss") { if door.takes(incident.id) { Task { await model.dismiss(incident) } } }
                        .ahQuiet()
                        .lineLimit(1).fixedSize()
                        .takesSteadyTaps()
                }
                #if targetEnvironment(macCatalyst)
                .buttonBorderShape(.roundedRectangle(radius: Corner.button))
                #else
                .buttonBorderShape(.capsule).controlSize(.large)
                #endif
                .disabled(busy)
            }
            .modifier(InboxTextEdge())
        }
        .settles(as: incident.id, by: door)
        .decisionCard()
        .accessibilityElement(children: .contain)
    }
}

/// Each session of an incident, with its own Restore.
struct InterruptedSessions: View {
    let incident: InterruptedIncident
    let model: InterruptionsModel
    /// Its card's.
    let door: AnswerDoor
    let open: (HistoryRow) -> Void
    @Environment(\.theme) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(incident.sessions) { row in
                HStack(spacing: 8) {
                    Button { open(row) } label: {
                        HStack(spacing: 6) {
                            AgentMark(agent: row.dto.harness, size: 16)
                            Text(row.dto.title).font(.ah(.callout)).foregroundStyle(theme.text).lineLimit(1)
                        }
                    }
                    .buttonStyle(.borderless)
                    Spacer(minLength: 4)
                    Text([row.dto.host?.name, row.dto.interrupted?.midTurn == true ? (row.dto.interrupted?.lastStatus == "waiting" ? "was asking" : "was working") : "had finished"].compactMap { $0 }.joined(separator: " · "))
                        .font(.ah(.caption)).foregroundStyle(theme.muted)
                    Button(model.busy.contains(row.dto.ref) ? "Restoring…" : "Restore") { if door.takes(incident.id) { Task { await model.restore(row, of: incident.id) } } }
                        .font(.ah(.caption).weight(.semibold)).buttonStyle(.borderless)
                        .accessibilityLabel("Restore \(row.dto.title)")
                        .takesSteadyTaps()
                }
            }
        }
    }
}

/// What didn't come back, and why; and what went wrong asking.
struct InterruptedFailures: View {
    let incident: InterruptedIncident?
    var error: String? = nil
    @Environment(\.theme) private var theme

    var body: some View {
        if let incident {
            ForEach(Array(incident.failures.enumerated()), id: \.offset) { _, failure in
                Text(incident.sessions.count == 1 ? "It didn’t come back: \(failure.error)" : "\(failure.title) didn’t come back: \(failure.error)")
                    .font(.ah(.caption)).foregroundStyle(theme.danger)
            }
        }
        if let error { Text(error).font(.ah(.caption)).foregroundStyle(theme.danger) }
    }
}
