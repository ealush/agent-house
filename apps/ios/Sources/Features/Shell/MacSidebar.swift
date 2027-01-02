#if targetEnvironment(macCatalyst)
import SwiftUI

/// The Mac window's sidebar: the search field, the two pages, and every session on two lines each,
/// the same list on every page. What's new is in the window's bar (`MacWindowToolbar`); what has no
/// button of its own, and which host this is, at the foot.
struct MacSidebar: View {
    @Bindable var scene: SceneModel
    @Environment(\.theme) private var theme
    @FocusState private var typing: Bool

    /// One line's height, for pages, notes and headings alike.
    static let row: CGFloat = 34
    /// A session's: its name, and what it asks or last said.
    static let session: CGFloat = 46

    var body: some View {
        if let hub = scene.hub {
            VStack(spacing: 0) {
                search
                SessionListView(scene: scene, hub: hub, selection: scene.workspace.focusedKey)
                    .scrollContentBackground(.hidden)
                    .environment(\.defaultMinListRowHeight, Self.row)
                    .environment(\.defaultMinListHeaderHeight, Self.row)
                foot(hub)
            }
            .background(theme.background.ignoresSafeArea())
        }
    }

    private var search: some View {
        MacSearchField(scene: scene, focused: $typing)
            .help(tip("Search", "go-search"))
            .onChange(of: scene.focusRequest) { _, request in if request?.target == .search { typing = true } }
        .padding(.horizontal, MacSpace.m)
        .padding(.top, MacSpace.xs)
        .padding(.bottom, MacSpace.s)
    }

    /// Which host this is, said in color only when it can't be reached live; beside it, the rest.
    private func foot(_ hub: HubStore) -> some View {
        HStack(spacing: 6) {
            if hub.phase != .live { Circle().fill(theme.limited).frame(width: 7, height: 7).accessibilityHidden(true) }
            Text(hub.hostname ?? "ah").font(.ah(.caption)).foregroundStyle(theme.muted).lineLimit(1).truncationMode(.middle)
                .accessibilityLabel("Host \(hub.hostname ?? "ah")\(hub.phase == .live ? "" : ", reconnecting")")
            Spacer(minLength: MacSpace.xs)
            MoreMenu(scene: scene, settings: true, square: 28)
                .labelStyle(.iconOnly)
                .foregroundStyle(theme.text2)
                .ahHover(mac: RoundedRectangle(cornerRadius: 7, style: .continuous))
                .help("Jobs, Usage, Worktrees, Settings and More")
        }
        .padding(.leading, MacSpace.l)
        .padding(.trailing, MacSpace.s)
        .padding(.vertical, 6)
    }

    private func tip(_ title: String, _ command: CommandID) -> String {
        scene.app.keyBindings.hint(command).map { "\(title) (\($0.formatted(mac: true)))" } ?? title
    }
}

/// The window's one search field: the sidebar's, and the page's own only while the sidebar is hidden.
/// Typing shows what it finds; ↑ and ↓ move over that, Return opens it. Esc clears the words, then
/// goes back to where you were.
struct MacSearchField: View {
    @Bindable var scene: SceneModel
    var focused: FocusState<Bool>.Binding
    @Environment(\.theme) private var theme

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 7, style: .continuous)
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass").foregroundStyle(theme.muted).accessibilityHidden(true)
            TextField("Search", text: $scene.searchWords, prompt: Text("Search").foregroundStyle(theme.searchPlaceholder))
                .textFieldStyle(.plain)
                .focused(focused)
                .autocorrectionDisabled()
                .foregroundStyle(theme.text)
                .accessibilityIdentifier("inbox-search")
                .onKeyPress(keys: [.upArrow, .downArrow], phases: [.down, .repeat]) { press in
                    guard scene.searchShown, let model = scene.searchModel else { return .ignored }
                    model.move(by: press.key == .upArrow ? -1 : 1)
                    return .handled
                }
                .onKeyPress(.escape) {
                    if scene.searchShown { scene.leaveSearch() }
                    if !scene.searchShown { focused.wrappedValue = false }
                    return .handled
                }
                .onSubmit { if scene.searchShown, let key = scene.searchModel?.pick { scene.openPicked(key) } }
            if !scene.searchWords.isEmpty {
                Button { scene.searchWords = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(theme.muted) }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Clear")
                    .help("Clear")
            }
        }
        .font(.ah(.callout))
        .padding(.horizontal, MacSpace.s)
        .frame(height: 28)
        .background(theme.text.opacity(focused.wrappedValue ? ReadingTones.searchGround : 0.06), in: shape)
        .contentShape(shape)
        .onTapGesture { focused.wrappedValue = true }
    }
}

/// A page in the Mac's sidebar, its icon and name on the same lines as the sessions' under it.
struct MacPageRow: View {
    let title: String
    let symbol: String
    /// How many things there wait on you. A quiet number: the rows below say which, in pink.
    let waiting: Int
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(spacing: MacSpace.s) {
            Image(systemName: symbol).font(.system(size: 13, weight: .medium)).foregroundStyle(theme.text2).frame(width: 18)
            Text(title).font(.ah(.callout)).foregroundStyle(theme.text)
            Spacer(minLength: MacSpace.xs)
            if waiting > 0 {
                Text("\(waiting)").font(.ah(.caption).weight(.rests)).monospacedDigit().foregroundStyle(theme.muted)
                    .accessibilityLabel("\(waiting) need\(waiting == 1 ? "s" : "") you")
            }
        }
        .frame(height: MacSidebar.row)
        .contentShape(Rectangle())
    }
}

/// A session in the Mac's sidebar: its agent, its name and its one mark at the end, and under them what it asks or last
/// said (where a pane is filled, one line: its name alone). Everything else about it (its project, its branch's files and
/// pull request, a terminal, a fork) is in the tooltip and on its own page.
struct MacSessionRow: View {
    let row: SessionRow
    let multiHost: Bool
    let isOpen: Bool
    /// Under its Chief: moved in a little.
    var led = false
    /// The device that's at it now: opening it here carries on from there.
    var from: String? = nil
    /// Where a pane is filled: its name alone.
    var oneLine = false
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(alignment: oneLine ? .center : .top, spacing: MacSpace.s) {
            AgentMark(agent: row.dto.agent, size: 16, bare: true).frame(width: 18).padding(.top, oneLine ? 0 : 1)
            VStack(alignment: .leading, spacing: 1) {
                // The title comes first: it isn't cut to make room for "Needs you".
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: MacSpace.s) { title.fixedSize(); Spacer(minLength: MacSpace.xs); end() }
                    HStack(spacing: MacSpace.s) { title; Spacer(minLength: MacSpace.xs); end(tight: true) }
                }
                if !oneLine {
                    Text(AskParts.keepingPaths(SessionSnippet.doing(row.dto, open: isOpen))).font(.ah(.caption)).foregroundStyle(quiet)
                }
            }
        }
        .padding(.leading, led ? 16 : 0)
        .lineLimit(1)
        .frame(height: oneLine ? MacSidebar.row : MacSidebar.session)
        .opacity(row.unavailable ? 0.55 : 1)
        .contentShape(Rectangle())
        .help(details)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(full.spoken)
        .accessibilityIdentifier("session:\(row.title)")
        .accessibilityAddTraits(.isButton)
    }

    /// On the open session's ground the muted color alone is too faint in the light theme (4.4:1).
    private var quiet: Color { isOpen ? theme.text2 : theme.muted }

    private var title: some View {
        Text(row.title).font(.ah(.body).weight(row.dto.status.unseen ? .semibold : .regular)).foregroundStyle(theme.text)
    }

    @ViewBuilder private func end(tight: Bool = false) -> some View {
        if let from { DeviceMark(name: from) }
        marks(tight: tight)
    }

    @ViewBuilder private func marks(tight: Bool) -> some View {
        if row.dto.supervision?.role == .chief { glyph("crown.fill") }
        if row.dto.pinned { glyph("pin.fill") }
        if oneLine, SessionSnippet.showsDraft(row.dto, open: isOpen) { glyph("pencil") }
        if row.dto.queued > 0 {
            if tight {
                HStack(spacing: 3) { glyph("text.line.last.and.arrowtriangle.forward"); Text("\(row.dto.queued)").font(.ah(.caption)).foregroundStyle(theme.muted) }.fixedSize()
            } else {
                Text("\(row.dto.queued) queued").font(.ah(.caption)).foregroundStyle(theme.muted).fixedSize()
            }
        }
        if row.unavailable { Text("Offline").font(.ah(.caption)).foregroundStyle(theme.muted).fixedSize() } else {
            MacStatusMark(row: row, tight: tight, list: true)
            if !oneLine, row.word.hasTime { Elapsed(seconds: row.lastActive, short: true).font(.ah(.caption).monospacedDigit()).foregroundStyle(quiet).fixedSize() }
        }
    }

    private func glyph(_ symbol: String) -> some View {
        Image(systemName: symbol).font(.system(size: 10, weight: .medium)).foregroundStyle(theme.faint)
    }

    /// The page's row, for the words it says about a session.
    private var full: SessionRowView { SessionRowView(row: row, multiHost: multiHost, isOpen: isOpen) {} }
    /// A line for each thing, as `spoken` has them in order.
    private var details: String {
        (from.map { "Open on \($0): continue here\n" } ?? "") + full.spoken.replacingOccurrences(of: ". ", with: "\n")
    }
}

/// Another device has this session open: its kind as a small symbol, in words where there's room.
struct DeviceMark: View {
    let name: String
    @Environment(\.theme) private var theme

    var body: some View {
        ViewThatFits(in: .horizontal) {
            Label("From \(kind.word)", systemImage: kind.symbol).labelStyle(.titleAndIcon).fixedSize()
            Image(systemName: kind.symbol)
        }
        .font(.ah(.caption)).foregroundStyle(theme.muted)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Open on \(name)")
    }

    /// The kind, not the name: a device is often called after its owner.
    private var kind: (word: String, symbol: String) {
        let name = name.lowercased()
        if name.contains("ipad") { return ("iPad", "ipad") }
        if name.contains("iphone") { return ("iPhone", "iphone") }
        if name.contains("mac") { return ("Mac", "laptopcomputer") }
        return ("another device", "desktopcomputer")
    }
}

/// A note on one line of the Mac's sidebar.
struct MacNoteRow: View {
    let note: NotesModel.Summary
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(spacing: MacSpace.s) {
            Image(systemName: "note.text").font(.system(size: 13)).foregroundStyle(theme.muted).frame(width: 18)
            Text(note.title).font(.ah(.body)).foregroundStyle(theme.text)
            Spacer(minLength: MacSpace.xs)
            if note.sync == .conflict {
                Image(systemName: "exclamationmark.triangle.fill").font(.system(size: 11)).foregroundStyle(theme.danger)
            }
        }
        .lineLimit(1)
        .frame(height: MacSidebar.row)
        .contentShape(Rectangle())
        .help([note.title, note.project?.name, note.wentTo.map { "In \($0.title)" }, note.sync == .conflict ? "Two versions: open it to choose" : nil].compactMap { $0 }.joined(separator: "\n"))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(note.wentTo.map { "Note, \(note.title), went to \($0.title)" } ?? "Note, \(note.title)")
        .accessibilityIdentifier("note:\(note.title)")
        .accessibilityAddTraits(.isButton)
    }
}

extension View {
    /// A one-line row's place in the Mac's sidebar: its height is its own, not the list's margins'.
    func macSidebarRow() -> some View {
        listRowInsets(EdgeInsets(top: 0, leading: MacSpace.s, bottom: 0, trailing: MacSpace.s)).listRowSeparator(.hidden)
    }
}
#endif
