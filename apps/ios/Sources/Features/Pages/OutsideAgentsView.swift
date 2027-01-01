import SwiftUI

/// Its picture, or its emoji, or a terminal: the name stands either way.
struct OutsideMark: View {
    let avatarPath: String?
    let icon: String?
    var size: CGFloat = 28
    @Environment(\.theme) private var theme

    var body: some View {
        Group {
            if let avatarPath {
                ClaimedAvatar(path: avatarPath, size: size)
            } else if let icon {
                Text(icon).font(.system(size: size * 0.85)).frame(width: size, height: size)
            } else {
                Image(systemName: "terminal").font(.system(size: size * 0.75)).foregroundStyle(theme.muted)
                    .frame(width: size, height: size)
            }
        }
        .accessibilityHidden(true)
    }
}

/// One registration asking to be let in, in Needs you (`web/OutsideAgents.tsx`): the Spaces
/// it asked for are marked, none pre-ticked. Approving with none ticked lets it message
/// sessions outside any Space, and each tick adds that Space. Sessions it messages may act
/// on its words, which the card says before the yes.
struct OutsideApprovalCard: View {
    let ask: OutsideRequest
    let spaces: [OutsideSpace]
    let model: OutsideAgentsModel
    @State private var ticked: Set<String> = []
    @State private var door = AnswerDoor()
    @Environment(\.theme) private var page
    /// On a request's card.
    private var theme: Theme { page.inRequest }

    private var busy: Bool { model.busy.contains(ask.id) }
    private var rows: [OutsideSpace] {
        spaces.isEmpty ? ask.askedSpaceIds.map { OutsideSpace(id: $0, name: $0) } : spaces
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center, spacing: InboxView.markGap) {
                OutsideMark(avatarPath: ask.avatarPath, icon: ask.icon)
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(ask.name) wants to join Agent House")
                        .font(.ah(.headline)).foregroundStyle(theme.text)
                    Text("outside agent").font(.ah(.caption)).foregroundStyle(theme.muted)
                }
            }
            VStack(alignment: .leading, spacing: 10) {
                Text(words).font(.ah(.callout)).foregroundStyle(theme.text2)
                    .frame(maxWidth: 740, alignment: .leading)
                if ask.wasRevoked {
                    Text("An agent with this name was revoked here before. Approving starts a new agent under the name: it inherits none of the old agent’s threads, inbox or history, and the old key stays retired.")
                        .font(.ah(.callout)).foregroundStyle(theme.text2)
                        .frame(maxWidth: 740, alignment: .leading)
                }
                if let claimed = model.claimed {
                    Text(claimed.words).font(.ah(.caption)).foregroundStyle(theme.muted)
                        .frame(maxWidth: 740, alignment: .leading)
                }
                if let about = ask.about {
                    Text(about).font(.ah(.callout)).foregroundStyle(theme.text2)
                        .frame(maxWidth: 740, alignment: .leading)
                }
                Text("Requested: \(ask.permissions.isEmpty ? "message sessions in the Spaces you choose, and receive replies" : ask.permissions.joined(separator: ", ")).")
                    .font(.ah(.callout)).foregroundStyle(theme.text2)
                if let expires = ask.expires {
                    Text("This request expires \(expires.formatted(date: .abbreviated, time: .shortened)).")
                        .font(.ah(.caption)).foregroundStyle(theme.muted)
                }
                if let fingerprint = ask.fingerprint {
                    Text("Key \(fingerprint)").font(.ah(.caption).monospaced()).foregroundStyle(theme.muted)
                        .textSelection(.enabled)
                }
                if !rows.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Spaces it may message in").font(.ah(.subheadline).weight(.semibold)).foregroundStyle(theme.text)
                        Text(ticked.isEmpty ? "None ticked yet." : "Ticked: \(rows.filter { ticked.contains($0.id) }.map(\.name).joined(separator: ", ")).")
                            .font(.ah(.caption)).foregroundStyle(theme.muted)
                        // Checkboxes, not switches: a switch here rendered every Space as on,
                        // overlapping its neighbours, while none was ticked. A ticked box is
                        // the only state that grants a Space, and it reads at a glance.
                        ForEach(rows) { space in
                            let on = ticked.contains(space.id)
                            Button {
                                if on { ticked.remove(space.id) } else { ticked.insert(space.id) }
                            } label: {
                                HStack(spacing: 10) {
                                    Image(systemName: on ? "checkmark.square.fill" : "square")
                                        .font(.ah(.title3))
                                        .foregroundStyle(on ? theme.accent : theme.muted)
                                        .accessibilityHidden(true)
                                    Text(space.name).font(.ah(.callout)).foregroundStyle(theme.text)
                                    if ask.askedSpaceIds.contains(space.id) {
                                        Text("· asked for").font(.ah(.caption)).foregroundStyle(theme.muted)
                                    }
                                    Spacer(minLength: 0)
                                }
                                .padding(.horizontal, 10)
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                .background(on ? theme.accentTint : Color.clear, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                .overlay {
                                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                                        .strokeBorder(on ? theme.accentLine : theme.line, lineWidth: 1)
                                }
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .disabled(busy)
                            .accessibilityLabel(space.name)
                            .accessibilityValue(on ? "Ticked" : "Not ticked")
                            .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
                            .accessibilityIdentifier("outside-space-\(space.id)")
                        }
                    }
                }
                if let error = model.errors[ask.id] {
                    Text(error).font(.ah(.caption)).foregroundStyle(theme.danger)
                }
                HStack(spacing: 10) {
                    Button(busy ? "Approving…" : "Approve") {
                        if door.takes(ask.id) { Task { await model.approve(ask, spaceIds: rows.map(\.id).filter { ticked.contains($0) }) } }
                    }
                    .ahFilled().lineLimit(1).fixedSize().takesSteadyTaps()
                    .accessibilityIdentifier("outside-approve")
                    Button("Deny") {
                        if door.takes(ask.id) { Task { await model.deny(ask) } }
                    }
                    .ahQuiet().lineLimit(1).fixedSize().takesSteadyTaps()
                    .accessibilityIdentifier("outside-deny")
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
        .settles(as: ask.id, by: door)
        // A new request starts with nothing ticked, never the last card's ticks.
        .id(ask.id)
        .decisionCard()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("outside-ask-\(ask.id)")
    }

    private var words: String {
        let type = ask.avatarType.map { " (\($0))" } ?? ""
        let source = ask.source.map { " from \($0)" } ?? ""
        return "\(ask.name)\(type) asks to communicate with Agent House\(source). Until you approve, it cannot send anything. Approving registers its key under this name: messages signed with that key stand as \(ask.name), and unsigned words claiming the name are refused. Sessions it messages may act on what it says."
    }
}

/// The agent's page, as far as this slice takes it: who it is on this host, where it's let
/// in, and when it was last seen. Its timeline stands here once the native thread layer
/// serves it; until then the page says that instead of inventing rows.
struct OutsideAgentPage: View {
    let from: MessageFrom
    let api: APIClient
    @Environment(\.dismiss) private var dismiss
    @Environment(\.theme) private var theme
    @State private var agent: OutsideAgent?
    @State private var claimed: ClaimedState?
    @State private var asked = false

    private var name: String { agent?.name ?? from.claimedName ?? "Outside agent" }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    HStack(spacing: 12) {
                        if let avatar = from.claimedAvatar {
                            ClaimedAvatar(path: avatar, size: 36)
                        } else {
                            OutsideMark(avatarPath: agent?.avatarPath, icon: agent?.icon ?? from.claimedIcon, size: 36)
                        }
                        VStack(alignment: .leading, spacing: 2) {
                            Text(name).font(.ah(.title3).weight(.semibold)).foregroundStyle(theme.text)
                            Text("outside agent").font(.ah(.caption)).foregroundStyle(theme.muted)
                        }
                    }
                    if !asked {
                        Text("Asking this host…").font(.ah(.callout)).foregroundStyle(theme.text2)
                    } else if let agent {
                        if let about = agent.about {
                            Text(about).font(.ah(.callout)).foregroundStyle(theme.text2)
                        }
                        fact("State", agent.state)
                        fact("Let into", agent.spaceIds.filter { !$0.isEmpty }.joined(separator: ", ").nilIfEmpty ?? "no Space")
                        if let seen = agent.lastSeen {
                            fact("Last seen", seen.formatted(date: .abbreviated, time: .shortened))
                        }
                        if let fingerprint = agent.fingerprint {
                            fact("Key", fingerprint)
                        }
                        if let claimed {
                            Text(claimed.words).font(.ah(.caption)).foregroundStyle(theme.muted)
                        }
                        Text("What it sent, and replies to it, stand here once the native thread layer serves its timeline.")
                            .font(.ah(.callout)).foregroundStyle(theme.text2)
                    } else {
                        Text("This host doesn’t list \(name) yet, so there’s no page to show beyond the message itself. Its words stand as registered here; the timeline of what it sent, and replies to it, arrive with the native thread layer.")
                            .font(.ah(.callout)).foregroundStyle(theme.text2)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(20)
            }
            .navigationTitle(name)
            #if !targetEnvironment(macCatalyst)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Close") { dismiss() }
                }
            }
        }
        .task {
            let list = try? await api.outsideAgents()
            agent = list?.agents.first { $0.id == from.external }
            claimed = list?.claimed
            asked = true
        }
    }

    private func fact(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.ah(.caption).weight(.semibold)).foregroundStyle(theme.muted)
            Text(value).font(.ah(.callout)).foregroundStyle(theme.text).textSelection(.enabled)
        }
    }
}

private extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}
