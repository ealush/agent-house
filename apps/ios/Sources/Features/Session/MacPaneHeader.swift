#if targetEnvironment(macCatalyst)
import SwiftUI

/// Where a session is, on one quiet line: its project, its branch. Without room for all of it each part is cut in its
/// own middle, so the project keeps its end and the dot between them stays.
struct MacPlace: View {
    let parts: [String]
    @Environment(\.theme) private var theme

    var body: some View {
        if !parts.isEmpty {
            HStack(spacing: 0) {
                ForEach(Array(parts.enumerated()), id: \.offset) { index, part in
                    if index > 0 { Text(verbatim: " · ").fixedSize() }
                    Text(part)
                }
            }
            .lineLimit(1)
            .truncationMode(.middle)
            .font(.ah(.caption)).foregroundStyle(theme.muted)
            .accessibilityElement(children: .combine)
        }
    }
}

/// A split pane's header on the Mac (and a subagent's, whose way back is here): one 40 pt line with
/// what the window's bar says for a session on its own. The rest is in its ··· menu.
struct MacPaneHeader: View {
    @Bindable var session: SessionModel
    let scene: SceneModel
    var pane: LayoutNode.Path?
    var focused = true
    @Environment(\.theme) private var theme
    @Environment(\.displayScale) private var displayScale
    @State private var width: CGFloat = 1000

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: MacSpace.s) {
                AgentMark(agent: session.row.map { $0.dto.agent } ?? (session.isShell ? nil : session.history?.dto.harness), size: 18, bare: true)
                    .modifier(PaneDragHandle(pane: pane))
                Text(session.shownTitle)
                    .font(.ah(.body).weight(.semibold))
                    .foregroundStyle(focused ? theme.text : theme.text2)
                    .lineLimit(1)
                    .layoutPriority(1)
                    .accessibilityAddTraits(.isHeader)
                if let note = scene.connectionNote(session.key) {
                    // Its state is as of the host's last word: say that instead.
                    Label(note, systemImage: "wifi.slash").font(.ah(.caption).weight(.rests)).foregroundStyle(theme.danger).fixedSize()
                } else if let row = session.row, !(row.word == .needsYou && session.requestShown) {
                    MacStatusMark(row: row)
                }
                // Some words of it or nothing: beside a long title it was one cut letter.
                ViewThatFits(in: .horizontal) {
                    MacPlace(parts: context).frame(idealWidth: 64, alignment: .leading)
                    Color.clear.frame(width: 0, height: 0)
                }
                Spacer(minLength: MacSpace.xs)
                controls
            }
            .frame(height: 28)
            if session.isSubagent { SubagentCaption(session: session, scene: scene) }
        }
        .padding(.leading, MacSpace.m)
        .padding(.trailing, MacSpace.s)
        .padding(.vertical, 6)
        .background(theme.surface)
        .overlay(alignment: .bottom) { Rectangle().fill(theme.line).frame(height: 1 / displayScale) }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .contextMenu { PaneMenuItems(scene: scene, path: pane) }
    }

    /// Its project and branch, on the one line, while there's room for them.
    private var context: [String] {
        guard width >= 440, let dto = session.row?.dto else { return [] }
        return [dto.host?.name, dto.project, width >= 560 ? dto.branch : nil].compactMap { $0 }.filter { !$0.isEmpty }
    }

    @ViewBuilder private var controls: some View {
        HStack(spacing: 2) {
            if let pane, scene.workspace.zoom, let leaves = scene.workspace.layout?.leaves(), let index = leaves.firstIndex(where: { $0.path == pane }) {
                Button { scene.perform("maximize-pane") } label: {
                    Label("\(index + 1) of \(leaves.count)", systemImage: "arrow.down.right.and.arrow.up.left")
                        .font(.ah(.caption).weight(.rests)).foregroundStyle(theme.text2)
                        .padding(.horizontal, MacSpace.s).frame(height: 28)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .fixedSize()
                .ahHover(mac: RoundedRectangle(cornerRadius: 6, style: .continuous))
                .help(tip("Restore Layout", "maximize-pane"))
                .accessibilityLabel("Maximized, pane \(index + 1) of \(leaves.count). Restore the layout")
            }
            if switches, !narrow {
                Button { scene.setSurface(other, for: session.key) } label: {
                    Image(systemName: other == .terminal ? "terminal" : "text.bubble").modifier(MacPaneGlyph())
                }
                .buttonStyle(.plain)
                .help(tip(switchLabel, "toggle-view"))
                .accessibilityLabel(switchLabel)
            }
            PermissionShield(session: session, scene: scene)
            if !narrow {
                Menu { panels } label: {
                    Image(systemName: "sidebar.right").modifier(MacPaneGlyph()).modifier(PanelsGlyphDot(session: session))
                }
                .menuStyle(.button)
                .buttonStyle(.plain)
                .help("Side Panel")
                .accessibilityLabel("Side Panel")
            }
            Menu {
                if narrow {
                    Section {
                        if switches { Button(switchLabel, systemImage: other == .terminal ? "terminal" : "text.bubble") { scene.setSurface(other, for: session.key) } }
                        Menu("Side Panel", systemImage: "sidebar.right") { panels }
                    }
                }
                SessionMenuItems(session: session, scene: scene)
                if let row = session.row {
                    Section {
                        if let space = row.spaceName {
                            Button("Show \(space)", systemImage: "square.stack.3d.up") { scene.openSpace(InboxProject(host: row.host, name: space)) }
                        }
                        if let manager = row.dto.supervision?.managedBy.flatMap({ uid in scene.hub?.rows.first { $0.host == row.host && $0.uid == uid } }) {
                            Button("Open “\(manager.title)”", systemImage: "crown") { scene.open(manager.key) }
                        }
                    }
                }
                Menu("Pane", systemImage: "rectangle.split.2x2") { PaneMenuItems(scene: scene, path: pane) }
            } label: {
                Image(systemName: "ellipsis").modifier(MacPaneGlyph())
            }
            .menuStyle(.button)
            .buttonStyle(.plain)
            .help("More for This Session")
            .accessibilityLabel("Session menu")
            if pane != nil {
                Button {
                    if let pane { scene.workspace.focus(pane) }
                    scene.perform("close-pane")
                } label: { Image(systemName: "xmark").modifier(MacPaneGlyph()) }
                    .buttonStyle(.plain)
                    .help(tip("Close Pane", "close-pane"))
                    .accessibilityLabel("Close Pane")
            }
        }
        .foregroundStyle(theme.text2)
        .fixedSize()
    }

    /// Too narrow for every button and the name: the view switch and the panels go in ···.
    private var narrow: Bool { width < 360 }
    private var switches: Bool { session.isLive && session.hasGUI && !session.isShell }
    private var other: SceneSnapshot.Surface { session.surface == .gui ? .terminal : .gui }
    private var switchLabel: String { other == .terminal ? "Show the Terminal" : "Show Messages" }

    private var panels: some View {
        ForEach(SceneSnapshot.Panel.allCases.filter { $0.applies(to: session) }) { panel in
            Toggle(isOn: Binding(get: { session.panel == panel }, set: { session.panel = $0 ? panel : nil })) {
                PanelLabel(panel: panel, session: session)
            }
        }
    }

    private func tip(_ label: String, _ id: CommandID) -> String {
        [label, scene.app.keyBindings.hint(id)?.formatted()].compactMap { $0 }.joined(separator: "  ")
    }
}

/// A 28 pt square under a pane header's glyph, filled under the pointer.
struct MacPaneGlyph: ViewModifier {
    func body(content: Content) -> some View {
        content
            .font(.system(size: 13, weight: .medium))
            .frame(width: 28, height: 28)
            .contentShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
            .ahHover(mac: RoundedRectangle(cornerRadius: 6, style: .continuous))
    }
}
#endif
