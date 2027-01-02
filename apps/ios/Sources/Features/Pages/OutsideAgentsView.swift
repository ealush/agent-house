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

/// One Space tick: a checkbox row, 44 pt, ticked state reading at a glance.
struct OutsideSpaceRow: View {
    let name: String
    var note: String? = nil
    let on: Bool
    var bold = false
    let toggle: () -> Void
    @Environment(\.theme) private var page
    private var theme: Theme { page.inRequest }

    var body: some View {
        Button(action: toggle) {
            HStack(spacing: 10) {
                Image(systemName: on ? "checkmark.square.fill" : "square")
                    .font(.ah(.title3))
                    .foregroundStyle(on ? theme.accent : theme.muted)
                    .accessibilityHidden(true)
                // The note under the name where both don't fit on a line: beside it, it broke the name in two.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 10) { words }
                    VStack(alignment: .leading, spacing: 2) { words }
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 10).padding(.vertical, 6)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .background(on ? theme.accentTint : Color.clear, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(on ? theme.accentLine : theme.line, lineWidth: 1)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(name)
        .accessibilityValue(on ? "Ticked" : "Not ticked")
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
    }

    @ViewBuilder private var words: some View {
        Text(name).font(.ah(.callout).weight(bold ? .semibold : .regular)).foregroundStyle(theme.text)
            .fixedSize(horizontal: false, vertical: true)
        if let note {
            Text(note).font(.ah(.caption)).foregroundStyle(theme.muted)
        }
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
    @State private var allSpaces = false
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
                VStack(alignment: .leading, spacing: 6) {
                    Text("Spaces it may message in").font(.ah(.subheadline).weight(.semibold)).foregroundStyle(theme.text)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(allSpaces ? "All spaces (including future)." : ticked.isEmpty ? "None ticked yet." : "Ticked: \(rows.filter { ticked.contains($0.id) }.map(\.name).joined(separator: ", ")).")
                        .font(.ah(.caption)).foregroundStyle(theme.muted)
                    if model.allSpacesOffered {
                        OutsideSpaceRow(name: "All spaces (including future)", on: allSpaces, bold: true) { allSpaces.toggle() }
                            .disabled(busy)
                            .accessibilityIdentifier("outside-all-spaces")
                    }
                    if allSpaces {
                        Text("Every Space on this host, any Space made later, and sessions outside any Space, until you take it back in Settings.")
                            .font(.ah(.caption)).foregroundStyle(theme.muted)
                            // All of it, over as many lines as it takes: cut short, it hid what the tick allows.
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    // Checkboxes, not switches: a switch here rendered every Space as on,
                    // overlapping its neighbours, while none was ticked. A ticked box is
                    // the only state that grants a Space, and it reads at a glance.
                    ForEach(rows) { space in
                        OutsideSpaceRow(name: space.name, note: ask.askedSpaceIds.contains(space.id) ? "· asked for" : nil,
                                        on: ticked.contains(space.id)) {
                            if ticked.contains(space.id) { ticked.remove(space.id) } else { ticked.insert(space.id) }
                        }
                        .disabled(busy || allSpaces)
                        .opacity(allSpaces ? 0.55 : 1)
                        .accessibilityIdentifier("outside-space-\(space.id)")
                    }
                }
                if let error = model.errors[ask.id] {
                    Text(error).font(.ah(.caption)).foregroundStyle(theme.danger)
                }
                // Under each other where both don't fit on a line: side by side at the largest text they were
                // wider than the phone, and took the whole card out over both of its edges.
                FlowLayout(spacing: 10) {
                    Button(busy ? "Approving…" : "Approve") {
                        if door.takes(ask.id) { Task { await model.approve(ask, spaceIds: rows.map(\.id).filter { ticked.contains($0) }, allSpaces: allSpaces) } }
                    }
                    .ahFilled().lineLimit(1).minimumScaleFactor(0.6).takesSteadyTaps()
                    .accessibilityIdentifier("outside-approve")
                    Button("Deny") {
                        if door.takes(ask.id) { Task { await model.deny(ask) } }
                    }
                    .ahQuiet().lineLimit(1).minimumScaleFactor(0.6).takesSteadyTaps()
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
    @State private var spaces: [OutsideSpace] = []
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
                        fact("Let into", agent.letInto(spaces: spaces))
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
            spaces = list?.spaces ?? []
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


/// Settings → Outside agents: everyone registered here, where each is let in, and the
/// controls that change it (the web's `OutsideAgentsPanel`). Editing Spaces saves the
/// whole grant, All spaces (including future) standing alone; pause stops sends now,
/// revoke retires the key for good. A revoked name rejoins only as a new agent with a
/// new key: the code here starts that rekey, and the approval card says it was revoked.
struct OutsideAgentsSettingsSection: View {
    let api: APIClient
    @State private var model: OutsideAgentsModel
    @Environment(\.theme) private var theme

    init(api: APIClient, allSpacesOffered: Bool = false) {
        self.api = api
        let model = OutsideAgentsModel(api: api)
        model.allSpacesOffered = allSpacesOffered
        _model = State(initialValue: model)
    }

    var body: some View {
        AhForm {
            AhSection("Outside agents") {
                Text("Agents outside this host that registered a key here and were approved by you. Each may message sessions only in the Spaces it is let into, and replies come back to its inbox.")
                    .font(.ah(.callout)).foregroundStyle(theme.text2)
                if let claimed = model.claimed {
                    Text(claimed.words).font(.ah(.caption)).foregroundStyle(theme.muted)
                }
                if model.data == nil {
                    Text("Asking this host…").font(.ah(.callout)).foregroundStyle(theme.muted)
                } else if model.pending.isEmpty && model.agents.isEmpty {
                    Text("No outside agent has joined this host yet. One joins by registering from its own machine; its request waits here and in Needs you until you approve it.")
                        .font(.ah(.callout)).foregroundStyle(theme.text2)
                }
            }
            ForEach(model.pending) { ask in
                OutsideApprovalCard(ask: ask, spaces: model.spaces, model: model)
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
            }
            ForEach(model.agents) { agent in
                OutsideAgentSettings(agent: agent, spaces: model.spaces, model: model)
            }
            AhSection("Joining again") {
                Text("A lost or revoked key is never reapproved: revoke the agent, then it registers again with a new key and you approve the new request. The new agent inherits none of the old one’s threads or history.")
                    .font(.ah(.callout)).foregroundStyle(theme.text2)
                Button("New registration code") { Task { await model.makeCode() } }
                    .accessibilityIdentifier("outside-new-code")
                if let code = model.code {
                    Text("One-time code, expires \(code.expires.formatted(date: .omitted, time: .shortened)):")
                        .font(.ah(.caption)).foregroundStyle(theme.muted)
                    Text(code.code).font(.ah(.callout).monospaced()).textSelection(.enabled)
                }
                if let error = model.errors["code"] {
                    Text(error).font(.ah(.caption)).foregroundStyle(theme.danger)
                }
            }
        }
        .task { await model.load(again: true) }
    }
}

private struct OutsideAgentSettings: View {
    let agent: OutsideAgent
    let spaces: [OutsideSpace]
    let model: OutsideAgentsModel
    @State private var ticked: Set<String>
    @State private var allSpaces: Bool
    @State private var confirming = false
    @Environment(\.theme) private var theme

    init(agent: OutsideAgent, spaces: [OutsideSpace], model: OutsideAgentsModel) {
        self.agent = agent
        self.spaces = spaces
        self.model = model
        _ticked = State(initialValue: Set(agent.spaceIds.filter { !$0.isEmpty }))
        _allSpaces = State(initialValue: agent.allSpaces)
    }

    private var busy: Bool { model.busy.contains(agent.id) }
    private var dirty: Bool {
        allSpaces != agent.allSpaces || ticked != Set(agent.spaceIds.filter { !$0.isEmpty })
    }

    var body: some View {
        AhSection(agent.name) {
            HStack(spacing: 10) {
                OutsideMark(avatarPath: agent.avatarPath, icon: agent.icon)
                VStack(alignment: .leading, spacing: 2) {
                    Text(agent.name).font(.ah(.headline)).foregroundStyle(theme.text)
                    Text("outside agent · \(agent.state)").font(.ah(.caption)).foregroundStyle(theme.muted)
                }
            }
            if let about = agent.about {
                Text(about).font(.ah(.callout)).foregroundStyle(theme.text2)
            }
            LabeledContent("Let into", value: agent.letInto(spaces: spaces))
            if let seen = agent.lastSeen {
                LabeledContent("Last seen", value: seen.formatted(date: .abbreviated, time: .shortened))
            }
            if let fingerprint = agent.fingerprint {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Key").font(.ah(.caption).weight(.semibold)).foregroundStyle(theme.muted)
                    Text(fingerprint).font(.ah(.caption).monospaced()).textSelection(.enabled)
                }
            }
            if agent.state == "revoked" {
                Text("Revoked: its key is retired and it can send nothing. To let \(agent.name) back in, it registers again with a new key and you approve that request; the new agent starts with no threads or history from this one.")
                    .font(.ah(.callout)).foregroundStyle(theme.text2)
            } else {
                Text("Spaces it may message in").font(.ah(.subheadline).weight(.semibold)).foregroundStyle(theme.text)
                if model.allSpacesOffered || agent.allSpaces {
                    OutsideSpaceRow(name: "All spaces (including future)", on: allSpaces, bold: true) { allSpaces.toggle() }
                        .disabled(busy || !model.allSpacesOffered)
                        .accessibilityIdentifier("outside-settings-all-\(agent.id)")
                }
                ForEach(spaces) { space in
                    OutsideSpaceRow(name: space.name, on: ticked.contains(space.id)) {
                        if ticked.contains(space.id) { ticked.remove(space.id) } else { ticked.insert(space.id) }
                    }
                    .disabled(busy || allSpaces)
                    .opacity(allSpaces ? 0.55 : 1)
                    .accessibilityIdentifier("outside-settings-space-\(agent.id)-\(space.id)")
                }
                if let error = model.errors[agent.id] {
                    Text(error).font(.ah(.caption)).foregroundStyle(theme.danger)
                }
                Button("Save Spaces") {
                    Task { await model.saveGrants(agent, spaceIds: spaces.map(\.id).filter { ticked.contains($0) }, allSpaces: allSpaces) }
                }
                .disabled(busy || !dirty)
                .accessibilityIdentifier("outside-save-\(agent.id)")
                if agent.state == "paused" {
                    Button("Resume") { Task { await model.change(agent, action: "resume") } }.disabled(busy)
                } else {
                    Button("Pause") { Task { await model.change(agent, action: "pause") } }.disabled(busy)
                }
                if confirming {
                    Text("Revoking retires its key at once and refuses anything still queued. It can only come back by registering a new key and being approved again.")
                        .font(.ah(.callout)).foregroundStyle(theme.text2)
                    Button("Revoke \(agent.name) for good", role: .destructive) {
                        Task { await model.change(agent, action: "revoke") }
                    }
                    .disabled(busy)
                    Button("Keep it") { confirming = false }.disabled(busy)
                } else {
                    Button("Revoke access…", role: .destructive) { confirming = true }.disabled(busy)
                }
            }
        }
        .id(agent.id + agent.state + agent.letInto(spaces: spaces))
    }
}
