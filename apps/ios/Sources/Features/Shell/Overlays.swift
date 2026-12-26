import SwiftUI

/// The command palette (⇧⌘P): everything you can do right now, by category, with each
/// binding as keycaps on its row and sessions in the same search. Typing searches the whole
/// tree; ↑↓ move, ↵ runs, → opens a category or a session's choices, ← / ⌫ go back, ⌘↵
/// opens a session as a new pane, Esc steps out. An empty palette starts with Recent.
struct PaletteView: View {
    @Bindable var scene: SceneModel
    @State private var selection = 0
    @State private var forward = true
    @FocusState private var focused: Bool
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private struct Item: Identifiable {
        let id: String
        let node: PaletteNode
        let trail: [PaletteNode]
        /// Shown above the first row of a section.
        let section: String?
    }

    private var tree: PaletteNode { scene.paletteTree() }
    static let listHeight: CGFloat = MacCheck.on ? 396 : 440

    private func session(_ node: PaletteNode) -> SessionRow? {
        guard case .openSession(let key) = node.action, !NoteKey.isNote(key) else { return nil }
        return scene.hub?.row(key)
    }

    private var query: String { scene.palette?.query ?? "" }
    private var path: [String] { scene.palette?.path ?? [] }

    /// The category (or session) walked into, by the path of keys.
    private func scope(_ tree: PaletteNode) -> (node: PaletteNode, trail: [PaletteNode]) {
        var node = tree
        var trail: [PaletteNode] = []
        for key in path {
            guard let next = node.children?.first(where: { $0.key == key }) else { break }
            trail.append(next)
            node = next
        }
        return (node, trail)
    }

    private func items(_ tree: PaletteNode) -> [Item] {
        let (node, _) = scope(tree)
        if !query.trimmingCharacters(in: .whitespaces).isEmpty {
            let found = PaletteTree.search(node, query, recent: scene.app.preferences.recentPalette).prefix(80).map { hit in
                Item(id: (hit.trail.map(\.key) + [hit.node.key]).joined(separator: "/"), node: hit.node, trail: hit.trail, section: nil)
            }
            // A pasted link: go where it points, first.
            guard let pasted = scene.pastedLink(query) else { return found }
            let open = PaletteNode(key: "open-link", label: "Open Link", icon: "arrow.up.forward.square", detail: pasted.summary, action: .openLink(query))
            return [Item(id: "open-link", node: open, trail: [], section: nil)] + found
        }
        let children = (node.children ?? []).enumerated().map { index, child in
            Item(id: child.key, node: child, trail: [], section: path.isEmpty && index == 0 ? "All commands" : nil)
        }
        guard path.isEmpty else { return children }
        let recent = scene.recentPaletteRows().enumerated().map { index, row in
            Item(id: "recent/" + row.key, node: row, trail: [], section: index == 0 ? "Recent" : nil)
        }
        return recent.isEmpty ? children.map { Item(id: $0.id, node: $0.node, trail: [], section: nil) } : recent + children
    }

    var body: some View {
        let tree = tree
        let scope = scope(tree)
        let items = items(tree)
        VStack(spacing: 0) {
            header(scope.trail, items)
            Divider().overlay(theme.faint.opacity(0.25))
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 1) {
                        ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                            if let section = item.section {
                                Text(section)
                                    .font(.ah(.caption).weight(.semibold))
                                    .foregroundStyle(theme.muted)
                                    .padding(.horizontal, 18)
                                    .padding(.top, index == 0 ? 6 : 12)
                                    .padding(.bottom, 4)
                                    .accessibilityAddTraits(.isHeader)
                            }
                            PaletteRow(node: item.node, trail: item.trail, selected: index == selection, bindings: scene.app.keyBindings, session: session(item.node))
                                .id(item.id)
                                .contentShape(Rectangle())
                                .onTapGesture {
                                    selection = index
                                    activate(items)
                                }
                                .modifier(PointerPicks { selection = index })
                        }
                        if items.isEmpty {
                            Text(query.isEmpty ? "Nothing here can run right now" : "Nothing matches “\(query)”")
                                .foregroundStyle(theme.muted)
                                .frame(maxWidth: .infinity)
                                .padding(28)
                        }
                    }
                    .padding(.vertical, 6)
                }
                .id(path.joined(separator: "/"))
                .transition(reduceMotion || MacCheck.on ? .identity : .push(from: forward ? .trailing : .leading))
                .onChange(of: selection) { _, new in
                    if items.indices.contains(new) { proxy.scrollTo(items[new].id, anchor: nil) }
                }
            }
            .frame(maxHeight: Self.listHeight)
            .clipped()
            // Its key legend only with keys to press (the palette opens from the More menu too).
            if scene.hardwareKeyboard {
                Divider().overlay(theme.faint.opacity(0.25))
                footer(items)
            }
        }
        .modifier(FloatingGround())
        .frame(maxWidth: 640)
        .padding(.horizontal, 16)
        .onAppear { focused = true }
        .task { await scene.openPalette() }
        .onChange(of: items.count) { _, count in if selection >= count { selection = max(0, count - 1) } }
    }

    private func header(_ trail: [PaletteNode], _ items: [Item]) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(theme.faint)
            ForEach(trail) { crumb in
                Text(crumb.label)
                    .font(.ah(.caption).weight(.semibold))
                    .lineLimit(1)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(theme.raised, in: Capsule())
                    .onTapGesture { goBack(to: trail.firstIndex(of: crumb) ?? 0) }
            }
            TextField(trail.isEmpty ? "Search commands and sessions" : "Search \(trail.last!.label)", text: Binding(get: { query }, set: { scene.palette?.query = $0; selection = 0 }))
                .textFieldStyle(.plain)
                // The title's size on a big screen; on a phone it cut its own prompt short.
                .font(MacCheck.on ? .ah(.headline).weight(.regular) : scene.narrow ? .custom(AhType.ui, size: 17, relativeTo: .body) : .ah(.title3))
                .focused($focused)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.go)
                .onSubmit { activate(items) }
                .onKeyPress(.upArrow) { move(-1, items.count); return .handled }
                .onKeyPress(.downArrow) { move(1, items.count); return .handled }
                .onKeyPress(.rightArrow) { enter(items) ? .handled : .ignored }
                .onKeyPress(.leftArrow) {
                    guard query.isEmpty, !path.isEmpty else { return .ignored }
                    back()
                    return .handled
                }
                .onKeyPress(.escape) { back(); return .handled }
                .onKeyPress(.delete) {
                    guard query.isEmpty, !path.isEmpty else { return .ignored }
                    back()
                    return .handled
                }
                // A hardware Return is handled here, not left to onSubmit: once a field has a
                // Return handler, a press it ignores doesn't reach submit.
                .onKeyPress(.return, phases: .down) { press in
                    if press.modifiers.contains(.command), items.indices.contains(selection), case .openSession(let key) = items[selection].node.action {
                        scene.run(.openAsPane(key))
                    } else {
                        activate(items)
                    }
                    return .handled
                }
                .accessibilityLabel("Command palette")
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 13)
    }

    private func footer(_ items: [Item]) -> some View {
        let selected = items.indices.contains(selection) ? items[selection].node : nil
        return HStack(spacing: 14) {
            hint(["↑", "↓"], "move")
            hint(["↵"], selected?.isCategory == true ? "open" : "run")
            // → opens a category too, but saying so twice is noise; it's named only for choices.
            if selected?.hasChoices == true { hint(["→"], "more") }
            if case .openSession? = selected?.action, !scene.narrow { hint(["⌘", "↵"], "as a pane") }
            if !path.isEmpty { hint(["←"], "back") }
            Spacer()
            hint(["esc"], path.isEmpty && query.isEmpty ? "close" : "back")
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .font(.ah(.caption))
        .foregroundStyle(theme.muted)
        .accessibilityHidden(true)
    }

    private func hint(_ keys: [String], _ label: String) -> some View {
        HStack(spacing: 4) {
            Keycaps(parts: keys)
            Text(label)
        }
    }

    private func move(_ by: Int, _ count: Int) {
        guard count > 0 else { return }
        selection = (selection + by + count) % count
    }

    private func walk(_ change: () -> Void, forward isForward: Bool) {
        forward = isForward
        // Keys walk a Mac's palette: each press shows its answer at once.
        if reduceMotion || MacCheck.on { change() } else { withAnimation(.snappy(duration: 0.18)) { change() } }
        selection = 0
    }

    private func back() {
        if !query.isEmpty {
            scene.palette?.query = ""
            selection = 0
        } else if !path.isEmpty {
            walk({ scene.palette?.path.removeLast() }, forward: false)
        } else {
            scene.palette = nil
        }
    }

    private func goBack(to index: Int) {
        walk({ scene.palette?.path = Array(path.prefix(index + 1)) }, forward: false)
    }

    /// → on a category or a session: walk into it. False when the row has nothing inside.
    private func enter(_ items: [Item]) -> Bool {
        guard items.indices.contains(selection) else { return false }
        let item = items[selection]
        guard item.node.isCategory || item.node.hasChoices else { return false }
        let keys = item.trail.map(\.key) + [item.node.key]
        walk({
            scene.palette?.path += keys
            scene.palette?.query = ""
        }, forward: true)
        return true
    }

    private func activate(_ items: [Item]) {
        guard items.indices.contains(selection) else { return }
        let item = items[selection]
        if item.node.isCategory {
            _ = enter(items)
        } else if let action = item.node.action {
            scene.run(action)
        }
    }
}

private struct PaletteRow: View {
    let node: PaletteNode
    let trail: [PaletteNode]
    let selected: Bool
    let bindings: KeyBindings
    /// The session it opens, for its mark.
    var session: SessionRow?
    @Environment(\.theme) private var theme

    /// A session's row draws its agent's mark; a note's keeps its own glyph.
    private var sessionKey: String? {
        if case .openSession(let key) = node.action, !NoteKey.isNote(key) { return key }
        return nil
    }

    var body: some View {
        #if targetEnvironment(macCatalyst)
        // One line: what it is, then in quiet ink where a session is, or what the picked command does.
        MacOverlayRow(selected: selected) {
            if sessionKey != nil || node.agent != nil {
                AgentMark(agent: node.agent, size: 16, bare: true)
            } else {
                Image(systemName: node.icon ?? (node.isCategory ? "folder" : "command")).font(.system(size: 14)).foregroundStyle(theme.muted)
            }
        } title: {
            HStack(spacing: 4) {
                ForEach(trail) { crumb in
                    Text(crumb.label).foregroundStyle(theme.muted)
                    Image(systemName: "chevron.compact.right").font(.ah(.caption2)).foregroundStyle(theme.faint)
                }
                Text(node.label).foregroundStyle(theme.text)
            }
        } detail: {
            if selected || sessionKey != nil, let detail = node.detail, !detail.isEmpty { Text(detail) }
        } trailing: {
            if let session { MacStatusMark(row: session) }
            if node.isCategory || node.hasChoices {
                Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold)).foregroundStyle(theme.faint)
            } else if case .command(let id) = node.action, let chord = bindings.hint(id) {
                Keycaps(chord)
            }
        }
        .accessibilityHint(node.isCategory ? "Opens \(node.label)" : sessionKey != nil ? "Session" : node.detail ?? "")
        #else
        touchBody
        #endif
    }

    private var touchBody: some View {
        HStack(spacing: 12) {
            if sessionKey != nil || node.agent != nil {
                AgentMark(agent: node.agent, size: 22)
            } else {
                Image(systemName: node.icon ?? (node.isCategory ? "folder" : "command"))
                    .symbolRenderingMode(.hierarchical)
                    .font(.ah(.body))
                    .frame(width: 22)
                    .foregroundStyle(selected ? theme.text : theme.muted)
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    ForEach(trail) { crumb in
                        Text(crumb.label).foregroundStyle(theme.faint)
                        Image(systemName: "chevron.compact.right").font(.ah(.caption2)).foregroundStyle(theme.faint)
                    }
                    Text(node.label).foregroundStyle(theme.text)
                }
                .font(.ah(.body))
                .lineLimit(1)
                if let detail = node.detail, !detail.isEmpty {
                    Text(detail).font(.ah(.caption)).foregroundStyle(theme.muted).lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            trailing
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .background {
            if selected {
                // Picked, not needing you: neutral, as every selection is.
                RoundedRectangle(cornerRadius: 9, style: .continuous).fill(theme.text.opacity(0.09))
            }
        }
        .padding(.horizontal, 6)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(selected ? [.isSelected, .isButton] : .isButton)
        // On screen only a session that's doing something says so; VoiceOver hears every one's state.
        .accessibilityValue(node.atRest ? "Idle" : "")
        .accessibilityHint(node.isCategory ? "Opens \(node.label)" : sessionKey != nil ? "Session" : "")
    }

    @ViewBuilder private var trailing: some View {
        if node.isCategory {
            HStack(spacing: 6) {
                Text("\(node.leafCount)").font(.ah(.caption).monospacedDigit()).foregroundStyle(theme.faint)
                Image(systemName: "chevron.right").font(.ah(.caption).weight(.semibold)).foregroundStyle(theme.faint)
            }
        } else if sessionKey != nil {
            HStack(spacing: 6) {
                Text("Session")
                    .font(.ah(.caption2).weight(.semibold))
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(theme.raised, in: Capsule())
                    .foregroundStyle(theme.muted)
                if node.hasChoices { Image(systemName: "chevron.right").font(.ah(.caption).weight(.semibold)).foregroundStyle(theme.faint) }
            }
        } else if case .command(let id) = node.action, let chord = bindings.hint(id) {
            Keycaps(chord)
        }
    }
}

/// The session switcher (⌘K, `web/Switcher.tsx`): live sessions first; once you type,
/// History and matches inside conversations too. Tokens scope it: `h:claude s:waiting
/// p:vest m:opus in:chats role:user`. ↵ opens or resumes, ⌘↵ / ⌃↵ opens a live session as
/// a new pane, Esc closes.
struct SwitcherView: View {
    @Bindable var scene: SceneModel
    @State private var selection = 0
    @State private var content: SwitcherContent?
    @FocusState private var focused: Bool
    @Environment(\.theme) private var theme

    private static let listHeight = PaletteView.listHeight

    private enum Row: Identifiable {
        case link(AppLink, String)
        case live(SessionRow)
        case note(NotesModel.Summary)
        case past(HistoryRow)
        case hit(SearchHit)

        var id: String {
            switch self {
            case .link: return "link"
            case .live(let row): return "live:" + row.key
            case .note(let note): return "note:" + note.id
            case .past(let row): return "past:" + row.id
            case .hit(let hit): return "hit:\(hit.host):\(hit.kind):\(hit.ref ?? hit.uid ?? hit.title)"
            }
        }
    }

    private var query: String { scene.switcher?.query ?? "" }
    private var tile: Bool { scene.switcher?.asTile == true || scene.switcher?.intoPane != nil }

    private func rows() -> (live: [SessionRow], notes: [NotesModel.Summary], past: [HistoryRow], hits: [SearchHit]) {
        guard let hub = scene.hub else { return ([], [], [], []) }
        let parsed = SwitcherSearch.parse(query)
        let order = scene.sidebarOrder.map(\.key)
        let found = SwitcherSearch.results(live: hub.rows, order: order, history: tile ? [] : hub.history, parsed)
        // Notes by their title, text or project; a host or model filter is about sessions.
        let filtered = query.contains(":")
        let visible = tile ? Set(scene.workspace.visibleKeys) : []
        let notes = filtered && parsed.text.isEmpty ? [] : scene.notes.search(parsed.text, limit: 12).filter { !visible.contains($0.key) }.prefix(parsed.text.isEmpty ? 3 : 6).map { $0 }
        return (found.live, notes, found.past, tile ? [] : (content?.hits ?? []))
    }

    var body: some View {
        let found = rows()
        // A pasted link: go where it points, first.
        let lead: [Row] = tile ? [] : scene.pastedLink(query).map { [Row.link($0.link, $0.summary)] } ?? []
        let all: [Row] = lead + found.live.map(Row.live) + found.notes.map(Row.note) + found.past.map(Row.past) + found.hits.map(Row.hit)
        let text = SwitcherSearch.parse(query).text.trimmingCharacters(in: .whitespaces)
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(theme.faint)
                TextField(tile ? "Open as a new pane…" : "Jump, resume or search…",
                          text: Binding(get: { query }, set: { scene.switcher?.query = $0; selection = 0; content?.update($0) }))
                    .textFieldStyle(.plain)
                    .font(MacCheck.on ? .ah(.headline).weight(.regular) : .ah(.title3))
                    .focused($focused)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .onSubmit { choose(all, split: false) }
                    .onKeyPress(.upArrow) { if !all.isEmpty { selection = (selection - 1 + all.count) % all.count }; return .handled }
                    .onKeyPress(.downArrow) { if !all.isEmpty { selection = (selection + 1) % all.count }; return .handled }
                    .onKeyPress(.escape) { scene.switcher = nil; return .handled }
                    .onKeyPress(.return, phases: .down) { press in
                        // Handled here for a hardware Return; onSubmit stays for the on-screen key.
                        choose(all, split: press.modifiers.contains(.command) || press.modifiers.contains(.control))
                        return .handled
                    }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 13)
            Divider().overlay(theme.faint.opacity(0.25))
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 1) {
                        ForEach(Array(all.enumerated()), id: \.element.id) { index, row in
                            if let head = heading(row, index: index - lead.count, found: found) {
                                Text(head).font(.ah(.caption).weight(.semibold)).foregroundStyle(theme.muted)
                                    .padding(.horizontal, 18).padding(.top, index == 0 ? 6 : 12).padding(.bottom, 4)
                                    .accessibilityAddTraits(.isHeader)
                            }
                            if case .hit = row, index - lead.count == found.live.count + found.notes.count + found.past.count, let note = content?.note {
                                Text(note).font(.ah(.caption)).foregroundStyle(theme.muted).padding(.horizontal, 18)
                            }
                            SwitcherRow(row: display(row), selected: index == selection, multiHost: scene.hub?.multiHost == true)
                                .id(row.id)
                                .contentShape(Rectangle())
                                .onTapGesture { selection = index; choose(all, split: false) }
                                .modifier(PointerPicks { selection = index })
                        }
                        if found.hits.isEmpty, let note = content?.note, !tile {
                            Text(note).font(.ah(.caption)).foregroundStyle(theme.muted).padding(.horizontal, 18).padding(.vertical, 8)
                        }
                        if all.isEmpty {
                            Text("Nothing matches. Try h:claude, p:\(scene.hub?.rows.first?.dto.project ?? "api") or in:chats.").foregroundStyle(theme.muted).frame(maxWidth: .infinity).padding(24)
                        }
                        if text.count >= 2, !tile {
                            Button {
                                scene.showAllResults(text)
                            } label: {
                                Label("See all results for “\(text)”", systemImage: "arrow.right").font(.ah(.callout))
                            }
                            .buttonStyle(.plain)
                            .ahHover()
                            .foregroundStyle(theme.accent)
                            .padding(.horizontal, 18)
                            .padding(.vertical, 10)
                        }
                    }
                    .padding(.vertical, 6)
                }
                .onChange(of: selection) { _, new in if all.indices.contains(new) { proxy.scrollTo(all[new].id) } }
            }
            .frame(maxHeight: Self.listHeight)
            // Keys to press only where there are keys: under a finger they were a legend for
            // a keyboard that isn't there.
            if scene.hardwareKeyboard {
                Divider().overlay(theme.faint.opacity(0.25))
                HStack(spacing: 14) {
                    HStack(spacing: 4) { Keycaps(parts: ["↑", "↓"]); Text("move") }
                    HStack(spacing: 4) { Keycaps(parts: ["↵"]); Text(tile ? "open as a new pane" : "open or resume") }
                    if !tile && !scene.narrow { HStack(spacing: 4) { Keycaps(parts: ["⌘", "↵"]); Text("as a new pane") } }
                    Spacer()
                    HStack(spacing: 4) { Keycaps(parts: ["esc"]); Text("close") }
                }
                .font(.ah(.caption))
                .foregroundStyle(theme.muted)
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
                .accessibilityHidden(true)
            }
        }
        .modifier(FloatingGround())
        .frame(maxWidth: MacCheck.on ? 640 : 600)
        .padding(.horizontal, 16)
        .task(id: content?.building == true && !tile && !scene.inBackground) {
            if content?.building == true, !tile, !scene.inBackground { await content?.askAgain() }
        }
        .onAppear {
            focused = true
            if content == nil, let api = scene.hub?.api {
                content = SwitcherContent { query in try await api.search(query, allHosts: true) }
                content?.update(query)
            }
        }
    }

    private func display(_ row: Row) -> SwitcherViewRow {
        switch row {
        case .link(_, let summary):
            return SwitcherViewRow(title: "Open Link", detail: [summary])
        case .live(let r):
            return SwitcherViewRow(agent: r.dto.agent, title: r.title, fork: r.dto.fork != nil, host: r.host, detail: [r.dto.host?.name ?? "", r.dto.project, r.dto.branch ?? ""], status: r.word, live: r)
        case .note(let note):
            return SwitcherViewRow(symbol: "note.text", title: note.title, host: note.project?.host ?? "", detail: [note.project?.name ?? "", NoteScreen.syncWords(note, scene: scene)], tag: "Note")
        case .past(let h):
            return SwitcherViewRow(agent: h.dto.harness == "shell" ? nil : h.dto.harness, title: h.dto.title, fork: h.dto.fork != nil, host: h.host,
                                   detail: [h.dto.host?.name ?? "", h.dto.project, Elapsed.format(Date(timeIntervalSince1970: h.dto.at), now: .now)], tag: h.dto.moving?.words ?? "Resume")
        case .hit(let hit):
            let date = hit.at > 0 ? Date(timeIntervalSince1970: hit.at / 1000).formatted(.dateTime.month(.abbreviated).day()) : ""
            // The session's name while it runs, as Search shows it: the transcript's own title is
            // its first prompt, which isn't what the sidebar or the tabs call it.
            let live = hit.uid.flatMap { uid in scene.hub?.rows.first { $0.uid == uid } }
            return SwitcherViewRow(agent: hit.harness, title: live?.title ?? hit.title, host: hit.hostId == nil ? hit.host : "",
                                   detail: [hit.hostId == nil ? "" : hit.host, hit.kind == "chat" ? "side chat" : agentName(hit), date, "\(hit.matches) match\(hit.matches == 1 ? "" : "es")"],
                                   snippet: hit.excerpts.first?.snippet)
        }
    }

    /// The agent by its name ("Claude Code"), from the host's presets, not its id ("claude").
    private func agentName(_ hit: SearchHit) -> String {
        guard let id = hit.harness else { return "" }
        return scene.hub?.presets(host: hit.hostId == nil ? hit.host : nil).first { $0.id == id }?.name ?? id
    }

    private func heading(_ row: Row, index: Int, found: (live: [SessionRow], notes: [NotesModel.Summary], past: [HistoryRow], hits: [SearchHit])) -> String? {
        switch row {
        case .link: return nil
        case .live: return index == 0 && !(found.past.isEmpty && found.notes.isEmpty) ? "Sessions" : nil
        case .note: return index == found.live.count ? "Notes" : nil
        case .past: return index == found.live.count + found.notes.count ? "History" : nil
        case .hit: return index == found.live.count + found.notes.count + found.past.count ? "In conversations" : nil
        }
    }

    private func choose(_ all: [Row], split: Bool) {
        guard all.indices.contains(selection) else { return }
        switch all[selection] {
        case .link(let link, _):
            scene.switcher = nil
            scene.follow(link)
        case .live(let row):
            if split && !scene.narrow && scene.switcher?.intoPane == nil {
                scene.switcher?.asTile = true
            }
            scene.pick(row.key)
        case .note(let note):
            if split && !scene.narrow && scene.switcher?.intoPane == nil {
                scene.switcher?.asTile = true
            }
            scene.pick(note.key)
        case .past(let item):
            scene.switcher = nil
            Task { await scene.resume(item) }
        case .hit(let hit):
            scene.openHit(hit)
        }
    }
}

private struct SwitcherRow: View {
    let row: SwitcherViewRow
    let selected: Bool
    let multiHost: Bool
    @Environment(\.theme) private var theme

    var body: some View {
        #if targetEnvironment(macCatalyst)
        VStack(alignment: .leading, spacing: 0) {
            MacOverlayRow(selected: false) {
                if let symbol = row.symbol {
                    Image(systemName: symbol).font(.system(size: 14)).foregroundStyle(theme.muted)
                } else {
                    AgentMark(agent: row.agent, size: 16, bare: true)
                }
            } title: {
                Text(row.title + (row.fork ? " ⑂" : "")).foregroundStyle(theme.text)
            } detail: {
                Text(row.subtitle(multiHost))
            } trailing: {
                if let live = row.live { MacStatusMark(row: live) }
            }
            if let snippet = row.snippet {
                HighlightedSnippet(snippet: snippet).padding(.leading, 42).padding(.trailing, 18).padding(.bottom, MacSpace.s)
            }
        }
        .background { if selected { MacInboxRow.lit(theme).padding(.horizontal, 6) } }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(selected ? [.isSelected, .isButton] : .isButton)
        #else
        touchBody
        #endif
    }

    private var touchBody: some View {
        HStack(alignment: .top, spacing: 10) {
            if let symbol = row.symbol {
                Image(systemName: symbol).font(.system(size: 15, weight: .semibold)).foregroundStyle(theme.accent).frame(width: 22, height: 22)
            } else {
                AgentMark(agent: row.agent, size: 22)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(row.title + (row.fork ? " ⑂" : "")).font(.ah(.callout).weight(row.status?.unseen == true ? .semibold : .regular)).lineLimit(1).foregroundStyle(theme.text)
                Text(row.subtitle(multiHost)).font(.ah(.caption)).foregroundStyle(theme.muted).lineLimit(1)
                if let snippet = row.snippet { HighlightedSnippet(snippet: snippet) }
            }
            Spacer(minLength: 8)
            if let word = row.status {
                StatusMark(word: word)
            } else if let tag = row.tag {
                Text(tag).font(.ah(.caption2).weight(.semibold)).padding(.horizontal, 6).padding(.vertical, 2).background(theme.raised, in: Capsule()).foregroundStyle(theme.muted)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .background {
            if selected { RoundedRectangle(cornerRadius: 9, style: .continuous).fill(theme.text.opacity(0.09)) }
        }
        .padding(.horizontal, 6)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(selected ? [.isSelected, .isButton] : .isButton)
    }
}

/// The pointer picks a row by moving onto it, never by the list scrolling under it as it rests: the
/// arrow keys lost their place to whatever row came by.
private struct PointerPicks: ViewModifier {
    let pick: () -> Void
    @MainActor private static var last = CGPoint.zero

    func body(content: Content) -> some View {
        content.onContinuousHover(coordinateSpace: .global) { phase in
            guard case .active(let point) = phase, point != Self.last else { return }
            Self.last = point
            pick()
        }
    }
}

/// What the palette and the switcher stand on.
private struct FloatingGround: ViewModifier {
    @Environment(\.theme) private var theme
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: MacCheck.on ? 12 : 16, style: .continuous)
        content
            .background(theme.surface, in: shape)
            .overlay(shape.strokeBorder(theme.faint.opacity(0.35), lineWidth: 0.5))
            .clipShape(shape)
            .shadow(color: theme.shadow, radius: 30, y: 16)
    }
}

#if targetEnvironment(macCatalyst)
/// A row of the palette or the switcher on a Mac: one 32 pt line, its mark, its name, what tells it
/// from the others in quiet ink, and one thing at its end.
private struct MacOverlayRow<Mark: View, Title: View, Detail: View, Trailing: View>: View {
    let selected: Bool
    @ViewBuilder let mark: Mark
    @ViewBuilder let title: Title
    @ViewBuilder let detail: Detail
    @ViewBuilder let trailing: Trailing
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(spacing: MacSpace.s) {
            mark.frame(width: 18)
            MacNamed(spacing: MacSpace.s) { title.font(.ah(.body)).lineLimit(1) } detail: { detail.font(.ah(.caption)).foregroundStyle(theme.muted).lineLimit(1) }
            Spacer(minLength: MacSpace.s)
            trailing.fixedSize()
        }
        .padding(.horizontal, 10)
        .frame(height: 32)
        .background { if selected { MacInboxRow.lit(theme) } }
        .padding(.horizontal, 6)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(selected ? [.isSelected, .isButton] : .isButton)
    }
}
#endif

/// What a switcher row shows, whatever it came from.
struct SwitcherViewRow {
    var agent: String?
    /// A glyph in the agent's place (a note has no agent).
    var symbol: String?
    var title: String
    var fork = false
    var host: String?
    var detail: [String]
    var status: StatusWord?
    /// The session it is, for the Mac's mark.
    var live: SessionRow?
    var tag: String?
    var snippet: String?

    func subtitle(_ multiHost: Bool) -> String {
        ((multiHost ? [host].compactMap { $0 } : []) + detail).filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

/// Every command and its shortcuts (⌘/), searchable by name or keys; edits live in
/// Settings → Shortcuts. Dimmed rows can't run in this window right now.
struct ShortcutsView: View {
    let scene: SceneModel
    @State private var query = ""
    @FocusState private var searching: Bool
    @Environment(\.theme.inRow) private var theme

    var body: some View {
        let bindings = scene.app.keyBindings
        let found = KeymapSearch.commands(query, bindings: bindings).filter { !bindings.chords($0.id).isEmpty }
        NavigationStack {
            List {
                #if targetEnvironment(macCatalyst)
                Section { AhSearchField(text: $query, prompt: "Name or keys, like “ctrl shift p”", focused: $searching).ahRow().listRowSeparator(.hidden) }.sheetTop()
                #endif
                ForEach([CommandGroup.navigate, .session, .workspace], id: \.self) { group in
                    let commands = found.filter { $0.group == group }
                    if !commands.isEmpty {
                        AhSection {
                            ForEach(commands) { c in
                                HStack(spacing: 10) {
                                    if !MacCheck.on { Image(systemName: CommandCatalog.icon(c.id)).frame(width: 22).foregroundStyle(theme.muted) }
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text(c.title).foregroundStyle(scene.isAvailable(c.id) ? theme.text : theme.faint)
                                        if !MacCheck.on { Text(CommandCatalog.whenLabel(c.id)).font(.ah(.caption2)).foregroundStyle(theme.faint) }
                                    }
                                    Spacer()
                                    HStack(spacing: 6) {
                                        // Alternatives, not one long chord: "or" between them.
                                        ForEach(Array(bindings.chords(c.id).enumerated()), id: \.offset) { i, chord in
                                            if i > 0 { Text("or").font(.ah(.caption2)).foregroundStyle(theme.faint) }
                                            Keycaps(chord)
                                        }
                                    }
                                    // The keys keep their width (a tight row broke "or" over two
                                    // lines); the name beside them gives way instead.
                                    .fixedSize()
                                }
                                .accessibilityElement(children: .combine)
                                .help(CommandCatalog.whenLabel(c.id))
                                .ahRow()
                            }
                        } header: {
                            if MacCheck.on { AhSectionHeader(title: group.rawValue).ahRow() } else { Text(group.rawValue) }
                        }
                    }
                }
            }
            .modifier(SheetList())
            .modifier(BarSearch(on: !MacCheck.on, query: $query, prompt: "Name or keys, like “ctrl shift p”"))
            .sheetTitle("Keyboard Shortcuts")
            #if targetEnvironment(macCatalyst)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .ahClose) { Button(role: .close) { scene.showingShortcuts = false }.keyboardShortcut(.cancelAction).tint(.primary) }.macFlat()
                ToolbarItem(placement: .ahActions) { Button { scene.showingShortcuts = false; scene.sheet = .settings(SettingsSection.shortcuts.rawValue) } label: { Text("Edit…").foregroundStyle(theme.text) } }.macFlat()
            }
        }
    }
}

/// Held modifiers show what one more key does (which-key), after a short pause; while a
/// two-key chord waits, what the second key can be.
struct WhichKeyHUD: View {
    let rows: [CommandMatcher.WhichKeyRow]
    /// The first key of a chord in progress, as "⌃K".
    var pending: String?
    @Environment(\.theme) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let pending {
                HStack(spacing: 6) {
                    Text(pending).font(.ahMono(.callout).weight(.bold)).foregroundStyle(theme.accent)
                    Text("then…").font(.ah(.callout)).foregroundStyle(theme.muted)
                    Spacer()
                    Text("esc cancels").font(.ah(.caption)).foregroundStyle(theme.faint)
                }
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 200), spacing: 12)], alignment: .leading, spacing: 6) {
                ForEach(rows, id: \.id.rawValue) { row in
                    HStack(spacing: 8) {
                        Text(row.key).font(.ahMono(.callout).weight(.semibold)).frame(minWidth: 24).padding(.horizontal, 6).padding(.vertical, 2).background(theme.raised, in: RoundedRectangle(cornerRadius: 5))
                        Text(row.label).font(.ah(.callout)).lineLimit(1)
                    }
                }
            }
        }
        .padding(16)
        .background(theme.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(theme.faint.opacity(0.35), lineWidth: 0.5))
        .shadow(color: theme.shadow, radius: 20, y: 8)
        .frame(maxWidth: 760)
        .padding(16)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(pending.map { "\($0) pressed, waiting for the second key" } ?? "Available shortcuts")
    }
}

/// Pane and resize modes: which keys do what until Escape (the model's own legend).
struct SubmapHUD: View {
    let mode: WorkspaceModel.Submap
    @Environment(\.theme) private var theme

    var body: some View {
        let keys = WorkspaceModel.submapKeys[mode] ?? []
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 14) {
                Text(mode == .pane ? "PANE" : "RESIZE").font(.ah(.caption).weight(.heavy)).foregroundStyle(theme.brand)
                ForEach(Array(keys.enumerated()), id: \.offset) { _, entry in
                    HStack(spacing: 4) {
                        Keycaps(parts: entry.keys)
                        Text(entry.label).font(.ah(.caption)).foregroundStyle(theme.muted)
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
        }
        .background(theme.surface, in: Capsule())
        .overlay(Capsule().strokeBorder(theme.faint.opacity(0.35), lineWidth: 0.5))
        .shadow(color: theme.shadow, radius: 16, y: 6)
        .frame(maxWidth: 900)
        .fixedSize(horizontal: false, vertical: true)
        .padding(12)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(mode == .pane ? "Pane mode" : "Resize mode")
    }
}

/// Where the overlay draws something to touch, in the hosting view's coordinates (the
/// overlay fills it, so that's SwiftUI's global space). The window lets every other touch
/// through to what's beneath.
@MainActor
final class OverlayTargets {
    private var frames: [String: CGRect] = [:]

    var isEmpty: Bool { frames.isEmpty }
    func contains(_ point: CGPoint) -> Bool { frames.values.contains { $0.contains(point) } }
    func set(_ id: String, _ frame: CGRect?) { frames[id] = frame }
}

extension View {
    /// Takes the touches that land on this, in an overlay that otherwise lets them through.
    func overlayTarget(_ id: String, in targets: OverlayTargets) -> some View {
        onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { targets.set(id, $0) }
            .onDisappear { targets.set(id, nil) }
            .liesOverAnswers()
    }
}

/// Sessions you're not looking at that need you or just finished: a card each, with the
/// way there. "Finished" leaves on its own; "needs you" stays until you go or it's answered,
/// or you've come to it in the Inbox.
struct NudgeStack: View {
    let scene: SceneModel
    let targets: OverlayTargets
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .trailing, spacing: 8) {
            ForEach(scene.nudges) { nudge in
                card(nudge)
                    .modifier(FollowsFinger(edge: .top, time: nudge.kind == .finished ? 6 : nil, leave: { scene.dismissNudge(nudge.id) }) { dismissWithUndo(nudge) })
                    .transition(.moves(.move(edge: .top).combined(with: .opacity)))
            }
        }
        // Below a session's header or a page's bar, never over their buttons.
        .padding(.top, scene.narrow ? 54 : 72)
        .padding(.horizontal, 16)
        .animation(reduceMotion ? nil : .spring(duration: 0.4, bounce: 0.25), value: scene.nudges.map(\.id))
        .onChange(of: scene.nudgesRead) { scene.dismissNudgesRead() }
        .onChange(of: scene.nudges.last?.id) { _, id in
            guard let nudge = scene.nudges.last, nudge.id == id else { return }
            if nudge.kind == .needsYou { Haptics.warning() } else { Haptics.success() }
            UIAccessibility.post(notification: .announcement, argument: "\(nudge.title) \(nudge.kind == .needsYou ? "needs you" : "finished")")
        }
    }

    private func card(_ nudge: SceneModel.Nudge) -> some View {
        HStack(spacing: 10) {
            AgentMark(agent: nudge.agent, size: 28)
            VStack(alignment: .leading, spacing: 1) {
                Text(nudge.title).font(.ah(.subheadline).weight(.semibold)).lineLimit(1)
                Label(nudge.kind == .needsYou ? "Needs you" : "Finished", systemImage: nudge.kind == .needsYou ? "hand.raised.fill" : "checkmark.circle.fill")
                    .font(.ah(.caption).weight(.medium))
                    .foregroundStyle(nudge.kind == .needsYou ? theme.accent : theme.done)
            }
            Spacer(minLength: 12)
            Button("Open") { scene.openNudge(nudge) }
                .ahFilled()
                .buttonBorderShape(.capsule)
                .controlSize(.small)
            Button { dismissWithUndo(nudge) } label: { Image(systemName: "xmark").font(.ah(.caption).weight(.semibold)) }
                .buttonStyle(.borderless)
                .foregroundStyle(theme.faint)
                .accessibilityLabel("Dismiss")
                .help("Dismiss")
        }
        .padding(.leading, 10)
        .padding(.trailing, 12)
        .padding(.vertical, 8)
        .frame(maxWidth: 380)
        .floats(in: RoundedRectangle(cornerRadius: 18, style: .continuous), macLine: (nudge.kind == .needsYou ? theme.accent : theme.done).opacity(0.35), macShadow: 16)
        .overlayTarget("nudge-\(nudge.id)", in: targets)
        .accessibilityElement(children: .contain)
    }

    private func dismissWithUndo(_ nudge: SceneModel.Nudge) {
        scene.dismissNudge(nudge.id)
        scene.toast("Dismissed \(nudge.title)", undo: { scene.restoreNudge(nudge) })
    }
}

/// A card that goes with the finger as a system banner does: freely toward its edge and sideways,
/// with resistance the opposite way, firing a crisp detent when crossing the dismiss threshold.
/// Let go past the threshold (or flick quickly) and it's dismissed; else it springs back.
private struct FollowsFinger: ViewModifier {
    var edge: Edge = .top
    /// It leaves on its own after this long, unless the finger is on it then; `said` anew, its time starts again.
    var time: TimeInterval? = nil
    var said: [Int] = []
    var leave: () -> Void = {}
    let dismiss: () -> Void
    @State private var stay = Stay()
    @GestureState private var drag: CGSize = .zero
    @GestureState private var dragging = false
    @State private var armed = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private func crosses(_ translation: CGSize) -> Bool {
        let towardEdge = edge == .top ? translation.height < -20 : translation.height > 18
        return towardEdge || abs(translation.width) > 58
    }

    func body(content: Content) -> some View {
        let yOffset: CGFloat = edge == .top
            ? (drag.height < 0 ? drag.height : drag.height / 4)
            : (drag.height > 0 ? drag.height : drag.height / 4)
        let edgeProgress = edge == .top ? -drag.height / 120 : drag.height / 120
        content
            .offset(x: drag.width, y: yOffset)
            .opacity(1 - min(0.6, max(abs(drag.width) / 240, edgeProgress)))
            .animation(reduceMotion ? nil : .spring(duration: 0.3, bounce: 0.2), value: dragging)
            .task(id: said) {
                guard let time else { return }
                stay.leave = leave
                await stay.run(for: .seconds(time))
            }
            .onChange(of: dragging) { _, active in
                if !active { armed = false }
                stay.isHeld = active
            }
            .gesture(
                DragGesture(minimumDistance: 10)
                    .updating($drag) { value, state, _ in state = value.translation }
                    .updating($dragging) { _, state, _ in state = true }
                    .onChanged { value in
                        if !dragging { Haptics.prepare(.medium) }
                        let nowArmed = crosses(value.translation)
                        if nowArmed != armed {
                            armed = nowArmed
                            if nowArmed { Haptics.threshold() } else { Haptics.tick() }
                        }
                    }
                    .onEnded { value in
                        let predicted = value.predictedEndTranslation
                        let shouldDismiss = crosses(value.translation)
                            || (edge == .bottom ? predicted.height > 90 : predicted.height < -90)
                            || abs(predicted.width) > 160
                        armed = false
                        if shouldDismiss { dismiss() }
                    }
            )
    }
}

/// Brief window-level messages, newest last, with semantic leading glyphs and interactive swipe-to-dismiss.
struct ToastStack: View {
    let scene: SceneModel
    let targets: OverlayTargets
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(spacing: 6) {
            if MessageReader.shared.reading != nil {
                ReadingPill(targets: targets)
                    .transition(.moves(.move(edge: .bottom).combined(with: .opacity)))
            }
            ForEach(scene.toasts) { toast in
                ToastCard(toast: toast, scene: scene, targets: targets)
                    .transition(.moves(.move(edge: .bottom).combined(with: .opacity)))
            }
        }
        .padding(.bottom, 24)
        // As the nudges arrive (they bounced in while these slid in half a second's spring).
        .animation(reduceMotion ? .smooth(duration: 0.2) : .spring(duration: 0.35, bounce: 0.2), value: scene.toasts.map(\.id))
        .animation(reduceMotion ? .smooth(duration: 0.2) : .spring(duration: 0.35, bounce: 0.2), value: MessageReader.shared.reading)
        .onChange(of: scene.toasts.last.map { [$0.id, $0.again] }) { _, _ in
            if let last = scene.toasts.last { UIAccessibility.post(notification: .announcement, argument: last.text) }
        }
    }
}

/// A message being read aloud (`MessageReader`), wherever you've gone since: a spinner while
/// its audio is on its way, Stop to end it.
private struct ReadingPill: View {
    let targets: OverlayTargets
    @Environment(\.theme) private var theme

    private var phase: MessageReader.Phase { MessageReader.shared.phase }

    var body: some View {
        HStack(spacing: 10) {
            Group {
                if phase == .playing {
                    Image(systemName: "speaker.wave.2.fill")
                        .foregroundStyle(theme.accent)
                } else {
                    ProgressView()
                        .controlSize(.small)
                        .tint(theme.accent)
                }
            }
            .frame(width: 20)
            .accessibilityHidden(true)
            Text(title)
                .foregroundStyle(theme.text)
                .contentTransition(.opacity)
                .accessibilityIdentifier("reading-phase")
            Button {
                Haptics.tap()
                MessageReader.shared.stop()
            } label: {
                Text("Stop")
                    .font(.ah(.footnote).weight(.semibold))
                    .foregroundStyle(theme.text)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 4)
                    .background(theme.text.opacity(0.1), in: Capsule())
                    .contentShape(Capsule())
            }
            .buttonStyle(.ahPress)
            .accessibilityIdentifier("reading-stop")
        }
        .font(.ah(.footnote).weight(.medium))
        .padding(.leading, 14)
        .padding(.trailing, 8)
        .padding(.vertical, 8)
        .floats(in: Capsule())
        .overlayTarget("reading-aloud", in: targets)
        .accessibilityElement(children: .contain)
        .animation(.smooth(duration: 0.2), value: phase)
    }

    private var title: String {
        switch phase {
        case .loading: "Getting Audio…"
        case .playing: "Reading Aloud"
        case .waiting(let name): "Waiting for \(name)…"
        }
    }
}

private struct ToastCard: View {
    let toast: SceneModel.Toast
    let scene: SceneModel
    let targets: OverlayTargets
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(spacing: 10) {
            // An undo's time running out; a toast with its own symbol ("ready", with Open) shows that.
            if toast.undoTitle != nil, toast.symbol == nil {
                CountdownRing(duration: toast.duration, color: theme.accent)
            } else if toast.isError {
                Image(systemName: "exclamationmark.circle.fill")
                    .foregroundStyle(theme.danger)
                    .accessibilityHidden(true)
            } else if let symbol = toast.symbol {
                Image(systemName: symbol)
                    .foregroundStyle(symbol.contains("checkmark") ? theme.done : theme.accent)
                    .accessibilityHidden(true)
            }
            Text(toast.text)
                .foregroundStyle(theme.text)
                .multilineTextAlignment(.leading)
            if let undoTitle = toast.undoTitle {
                Button {
                    Haptics.selection()
                    scene.runToastUndo(toast.id)
                } label: {
                    Text(undoTitle)
                        .font(.ah(.footnote).weight(.semibold))
                        .foregroundStyle(theme.text)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(theme.text.opacity(0.1), in: Capsule())
                        .contentShape(Capsule())
                }
                .buttonStyle(.ahPress)
                .accessibilityIdentifier("toast-undo")
            }
        }
        .font(.ah(.footnote).weight(.medium))
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .floats(in: RoundedRectangle(cornerRadius: 20, style: .continuous), macLine: toast.isError ? theme.danger.opacity(0.35) : nil)
        .onTapGesture {
            if toast.undoTitle == nil { scene.dismissToast(toast.id) }
        }
        // Said again: that one's time counts.
        .modifier(FollowsFinger(edge: .bottom, time: toast.duration, said: [toast.id, toast.again], leave: { scene.dismissToast(toast.id) }) { scene.dismissToast(toast.id) })
        .overlayTarget("toast-\(toast.id)", in: targets)
        // Clear of the screen's edges when its words fill the width (outside what takes its touches).
        .padding(.horizontal, 16)
        .accessibilityElement(children: toast.undoTitle == nil ? .combine : .contain)
        .accessibilityAction(named: "Dismiss") { scene.dismissToast(toast.id) }
        .accessibilityAddTraits(.updatesFrequently)
    }
}

/// Circular progress ring with rolling integer seconds remaining for undoable toasts.
private struct CountdownRing: View {
    let duration: TimeInterval
    let color: Color
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var started = Date()

    var body: some View {
        TimelineView(.animation(minimumInterval: reduceMotion ? 0.5 : 1 / 30)) { context in
            let elapsed = max(0, context.date.timeIntervalSince(started))
            let remaining = max(0, duration - elapsed)
            let fraction = duration > 0 ? remaining / duration : 0
            let seconds = max(1, Int(ceil(remaining)))
            ZStack {
                Circle()
                    .stroke(theme.faint.opacity(0.25), lineWidth: 2)
                Circle()
                    .trim(from: 0, to: CGFloat(fraction))
                    .stroke(color, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                    .rotationEffect(.degrees(-90))
                Text("\(seconds)")
                    .font(.system(size: 10, weight: .bold, design: .rounded).monospacedDigit())
                    .foregroundStyle(theme.text)
                    .contentTransition(.numericText(countsDown: true))
                    .animation(reduceMotion ? nil : .snappy(duration: 0.2), value: seconds)
            }
        }
        .frame(width: 22, height: 22)
        .accessibilityHidden(true)
    }
}
