import OSLog
import SwiftUI

/// One session, in a phone push or an iPad pane: its header, the GUI or the terminal (both
/// views of the same live session; switching never restarts it), the ask, the composer, and
/// its side panel.
struct SessionScreen: View {
    @Bindable var session: SessionModel
    @Bindable var scene: SceneModel
    /// In an iPad pane: the pane is focused (its border, and where keys go).
    var paneFocused = true
    var compactHeader = false
    /// Where this session sits in a split (nil: the single view or a phone).
    var pane: LayoutNode.Path? = nil
    /// Pushed on a phone: the navigation bar carries the title, status and actions, so the
    /// header only shows while renaming.
    var inNavigationBar = false
    @Environment(\.theme) private var theme
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var previewURL: URL?
    /// What Quick Look swipes through: the message's pictures and videos, or the one file opened.
    @State private var previewItems: [URL] = []
    /// A video or sound on the host to stream into the player (`mediaPlayer`).
    @State private var playing: URLRequest?
    /// A Markdown file on the host, read as a page (`markdownDocument`).
    @State private var document: MarkdownDocument?
    @State private var screenWidth: CGFloat = 1000
    @State private var screenHeight: CGFloat = 1000
    /// This screen put the sidebar away to make room for a panel, and brings it back after.
    @State private var hidSidebarForPanel = false
    /// The conversation's least width beside a panel; past it, the sidebar makes way.
    static let roomBesidePanel: CGFloat = 460

    /// The sidebar makes way while a panel leaves the conversation less than `roomBesidePanel`,
    /// and comes back when the panel closes.
    private func makeRoomForPanel(open: Bool) {
        guard !narrow, pane == nil else { return }
        if open, scene.workspace.sidebarVisible, screenWidth - scene.workspace.panelWidth < Self.roomBesidePanel {
            scene.workspace.sidebarVisible = false
            hidSidebarForPanel = true
        } else if !open, hidSidebarForPanel {
            hidSidebarForPanel = false
            scene.workspace.sidebarVisible = true
        }
    }

    private var narrow: Bool { sizeClass == .compact || scene.narrow }
    /// What the conversation runs on under: every bar, but not a Mac window's, which has the
    /// session's name in it (the words scrolling by showed through it).
    #if targetEnvironment(macCatalyst)
    private static let underBars: Edge.Set = [.horizontal, .bottom]
    #else
    private static let underBars: Edge.Set = .all
    #endif

    /// A Mac's headers are one line, with no field in them.
    #if targetEnvironment(macCatalyst)
    private static let renamesByAlert = true
    #else
    private static let renamesByAlert = false
    #endif

    /// The Mac's window bar is the one session's header (`MacWindowToolbar`); a split's panes keep
    /// their own, and a subagent its way back to the session it's in.
    private var inWindowBar: Bool {
        #if targetEnvironment(macCatalyst)
        return pane == nil && !session.isSubagent
        #else
        return false
        #endif
    }

    /// How wide the conversation and its composer grow on a big screen: past this, lines get
    /// too long to read.
    static let readableWidth: CGFloat = 784
    /// Beside the conversation and its composer, whose edges are the same: 752 between them.
    #if targetEnvironment(macCatalyst)
    static let gutter: CGFloat = 16
    #else
    static let gutter: CGFloat = 12
    #endif

    var body: some View {
        HStack(spacing: 0) {
            VStack(spacing: 0) {
                if !inNavigationBar && !inWindowBar {
                    #if targetEnvironment(macCatalyst)
                    MacPaneHeader(session: session, scene: scene, pane: pane, focused: paneFocused)
                    #else
                    SessionHeader(session: session, scene: scene, compact: compactHeader, pane: pane, paneFocused: paneFocused)
                    #endif
                }
                ChiefSubSessionsBar(session: session, scene: scene)
                if session.find != nil, session.surface == .gui {
                    FindBar(session: session, scene: scene)
                }
                // Live first: History is read off the whole hub, and asking it of a live session
                // drew the screen again on every tick of every host.
                if !session.isLive, let history = session.history {
                    if let onItsWay = session.onItsWay {
                        OnItsWayBanner(words: onItsWay)
                    } else {
                        EndedBanner(session: session, scene: scene, item: history)
                    }
                }
                if session.isLive, let setup = session.row?.dto.setup, let says = SetupWords.says(setup, who: session.isShell ? "shell" : "agent"),
                   session.showsSetup || says.speaksUp(again: setup.again != nil, hidden: scene.app.preferences.setupsHidden.contains(setup.name(session.ref))) {
                    SetupBanner(session: session, says: says, pane: screenHeight) {
                        session.showsSetup = false
                        scene.app.preferences.hideSetup(setup.name(session.ref))
                    }
                }
                // The conversation and the terminal change places through a short fade: the
                // switch cut from one to the other. Soft at both edges, said outright: left to the
                // system, a phone drew the hard edge, an opaque band with a hairline in a tint the
                // transcript doesn't have.
                ZStack { surface }
                    .animation(.smooth(duration: 0.18), value: session.surface)
                    .scrollEdgeEffectStyle(.soft, for: .vertical)
                    .overlay(alignment: .top) { if inNavigationBar, !terminalUnderBar { UnderTitle(ground: theme.readingPage) } }
            }
            .environment(\.theme, theme.forReading)
            if !narrow, let panel = session.panel {
                PanelEdge(scene: scene)
                // Its comment box and fields stay above the keyboard, as the conversation's does.
                AboveKeyboard {
                    NavigationStack {
                        PanelView(panel: panel, session: session, scene: scene)
                            .modifier(PanelChrome(panel: panel, session: session, scene: scene))
                    }
                }
                .ignoresSafeArea(.container, edges: .bottom)
                #if targetEnvironment(macCatalyst)
                // Never wider than the window leaves room for: at the window's smallest, a panel
                // opened from a link or a restored window ran off its right edge.
                .frame(width: screenWidth > 0 ? min(scene.workspace.panelWidth, max(SidePanel.narrowest, screenWidth - Self.roomBesidePanel)) : scene.workspace.panelWidth)
                #else
                .frame(width: scene.workspace.panelWidth)
                #endif
                .transition(.moves(.move(edge: .trailing)))
            }
        }
        // A panel slides in as it slides out (opened from the menu, it cut in), the
        // conversation making room beside it; Reduce Motion keeps it short.
        .animation(narrow ? nil : (reduceMotion ? Animation.smooth(duration: 0.12) : Animation.snappy(duration: 0.25)), value: session.panel != nil)
        // SwiftUI doesn't move this screen for the keyboard: the conversation stands on it by
        // itself (`ConversationController`, UIKit's keyboard layout guide), and the terminal and a
        // side panel through `AboveKeyboard`, each by as much as the keyboard covers it (in a
        // split, this pane's share). The hosting controllers leave the keyboard out of SwiftUI's
        // safe area (a phone's `SessionHostController`, an iPad's detail column here at its root).
        .ignoresSafeArea(.keyboard)
        // Under the keyboard and the bars too: the keyboard's rounded corners showed the
        // window's black over a terminal that stops at the keyboard. On a phone, under a live
        // terminal, it's the terminal's own color: the navigation bar over it is styled for the
        // terminal (light title and buttons over a dark one, `SessionHostController.updateBar`),
        // and over the page's light surface that read as white on white.
        .background { (terminalUnderBar ? Color(uiColor: UIColor(hex: theme.palette.terminal.background)) : theme.readingPage).ignoresSafeArea() }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { screenWidth = $0 }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { screenHeight = $0 }
        // A panel beside the conversation in an iPad's portrait left it a column a few words
        // wide, with the sidebar beside it: the sidebar makes way while the panel is out.
        .onChange(of: session.panel != nil) { _, open in makeRoomForPanel(open: open) }
        // A window narrowed (or opened narrow, or restored with a panel out) gets the same rule.
        .onChange(of: screenWidth) { _, _ in makeRoomForPanel(open: session.panel != nil) }
        .onAppear { makeRoomForPanel(open: session.panel != nil) }
        // A Markdown file you tap reads as a page; here, under the host's files, so its
        // pictures load and its other files open as they do from the conversation.
        .markdownDocument($document) { [session] path in try await session.filesAPI.file(path) }
        // Images in the conversation (what you attached, what the agent drew) load from the
        // host, and a host path you tap opens in Quick Look, or plays when it's a video or sound.
        .environment(\.hostFiles, HostFiles(of: session, scene: scene, open: { path in await preview(path) }, browse: { sources, index in await browse(sources, at: index) }))
        .quickLook($previewURL, in: previewItems)
        .mediaPlayer($playing)
        // A phone renames as iOS does, in an alert with the name selected: a header of its own
        // under the bar repeated the bar's buttons around a bare field.
        .alert("Rename Session", isPresented: Binding(get: { (inNavigationBar || Self.renamesByAlert) && session.renaming != nil }, set: { if !$0 { session.renaming = nil } })) {
            RenameAlertFields(session: session)
        }
        .overlay(alignment: .top) { NoticeStack(session: session) }
        // The agent asks while you're in an empty composer: the keys go to its question
        // (digits pick), and an on-screen keyboard steps aside for the choices.
        .onChange(of: session.surface == .gui && scene.answerFocus(session) != nil) { _, asking in
            Logger(subsystem: "dev.ealush.ah.native", category: "keyboard").debug("asking \(asking, privacy: .public) with the keyboard at \(String(describing: scene.currentFocus), privacy: .public), composer empty \(session.composer.isEmpty, privacy: .public)")
            guard asking, scene.currentFocus == .composer(session.key), session.composer.isEmpty else { return }
            // Not a text input: taking the keyboard puts the on-screen one away too.
            scene.requestFocus(.ask(session.key))
        }
        .sheet(item: Binding(get: { narrow ? scene.shownPanel(of: session) : nil }, set: { session.panel = $0 })) { panel in
            NavigationStack {
                PanelView(panel: panel, session: session, scene: scene)
                    .modifier(PanelChrome(panel: panel, session: session, scene: scene, sheet: true))
            }
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
            .onAppear { scene.panelSheet(of: session.key, up: true) }
            .onDisappear { scene.panelSheet(of: session.key, up: false) }
        }
        .onChange(of: session.isShell, initial: true) { _, shell in session.composer.isShell = shell }
        .onChange(of: session.hasGUI) { _, _ in session.stateChanged() }
        .onChange(of: session.row?.dto.queued) { _, _ in session.stateChanged() }
        // One tap for what changed: it asks (a question that ends a turn isn't also "done"),
        // or it finished. Not when you stopped it, and not when the session went away.
        .onChange(of: session.row?.dto.status) { old, new in
            // Said aloud too: with VoiceOver on, the pill changing colour said nothing.
            if new == .waiting {
                Haptics.warning()
                AccessibilityNotification.Announcement("\(session.title) needs you").post()
            } else if old == .busy, let new, new != .busy, !session.composer.stoppedLately {
                Haptics.success()
                AccessibilityNotification.Announcement("\(session.title) finished").post()
            }
        }
        .accessibilityElement(children: .contain)
    }

    /// A Markdown file as a page; any other host path or an inline picture in Quick Look: the session's copy when it has one (an
    /// attachment's tile fetched it for its thumbnail), else fetched now.
    private func preview(_ source: String) async {
        if Markdown.isDocument(source), !source.hasPrefix("data:") {
            QuickLookOrigin.set(nil)
            document = MarkdownDocument(path: source)
            return
        }
        if MediaKind(path: source)?.plays == true, !session.files.has(source), session.hostStreamsMedia {
            return await play(source)
        }
        guard let url = await session.files.local(source) else {
            QuickLookOrigin.set(nil)
            let name = source.hasPrefix("data:") ? "the picture" : Uploads.stripTimestamp((source as NSString).lastPathComponent)
            session.notify("Couldn’t open \(name)", tone: .error)
            return
        }
        previewItems = [url]
        previewURL = url
    }

    /// A video or sound on the host (an agent's link to a recording), streamed into the player as
    /// it plays: Quick Look would fetch all of it first. Its first byte is asked for before, so a
    /// file the host won't serve (outside the folders it serves) says why, not a player that won't start.
    private func play(_ path: String) async {
        let api = session.filesAPI
        var first = await api.media(path)
        first.setValue("bytes=0-0", forHTTPHeaderField: "Range")
        do {
            _ = try await api.send(first)
        } catch {
            QuickLookOrigin.set(nil)
            session.notify("Couldn’t play \((path as NSString).lastPathComponent): \(APIError.wrap(error).message)", tone: .error)
            return
        }
        playing = await api.media(path)
    }

    /// A message's pictures and videos in Quick Look together, at the one tapped: each fetched
    /// (most are here already, for their tiles), so a swipe lands on it rather than on its
    /// loading. One that can't be fetched is left out; the tapped one has to come.
    private func browse(_ sources: [String], at index: Int) async {
        guard sources.indices.contains(index) else { return }
        let files = session.files
        let found = await withTaskGroup(of: (Int, URL?).self) { group in
            for (i, source) in sources.enumerated() { group.addTask { (i, await files.local(source)) } }
            var found: [Int: URL] = [:]
            for await (i, url) in group { found[i] = url }
            return found
        }
        guard let tapped = found[index] else { return await preview(sources[index]) }
        previewItems = sources.indices.compactMap { found[$0] }
        previewURL = tapped
    }

    /// The live terminal is what this screen shows, under the phone's navigation bar.
    private var terminalUnderBar: Bool { inNavigationBar && session.isLive && !(session.surface == .gui && session.hasGUI) }

    @ViewBuilder
    private var surface: some View {
        if session.surface == .gui && session.hasGUI {
            // One per session, as the terminal is: a pane switched to another kept the last one's
            // place in its conversation (scrolled back there, this one opened scrolled back too).
            // Under the bars and the home indicator: the transcript runs on beneath them, and the
            // controller keeps its rows and the dock clear of them.
            ConversationSurface(session: session, scene: scene, paneFocused: paneFocused, narrow: narrow, browse: { sources, index in await browse(sources, at: index) }) { path in
                await preview(path)
            }
            .ignoresSafeArea(.container, edges: Self.underBars)
            .id(session.key)
            .transition(.opacity)
        } else if session.isLive {
            // One per session: a pane switched to another kept the last one's terminal.
            AboveKeyboard { TerminalScreen(session: session, scene: scene) }
                .ignoresSafeArea(.container, edges: .bottom)
                .id(session.key)
                .transition(.opacity)
        } else {
            // An ended session without a transcript: its last screen, read-only.
            EndedScreen(session: session).transition(.opacity)
        }
    }
}

/// The page's ground under a phone's title: words scrolling by showed through it, and the line under the title, where the
/// system's soft edge has nearly ended, lay on them. Whole behind both lines, gone where the bar ends, so no row at rest is dimmed.
/// It stands still over what scrolls, and is only a fill.
struct UnderTitle: View {
    let ground: Color
    /// From the end of the line under the title to the end of the bar.
    static let fade: CGFloat = 14

    var body: some View {
        GeometryReader { page in
            let bar = page.safeAreaInsets.top
            VStack(spacing: 0) {
                ground.frame(height: max(0, bar - Self.fade))
                LinearGradient(colors: [ground, ground.opacity(0)], startPoint: .top, endPoint: .bottom).frame(height: min(bar, Self.fade))
            }
            .offset(y: -bar)
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

extension HostFiles {
    /// A session's files, where they are now: none opens where the host can't read them.
    @MainActor
    init(of session: SessionModel, scene: SceneModel, open: @escaping @MainActor @Sendable (String) async -> Void, browse: @escaping @MainActor @Sendable ([String], Int) async -> Void) {
        let hub = session.hub
        self.init(
            place: session.filesAPI.place,
            away: !session.reach.files,
            load: { [session] path in await session.readFile(path) },
            avatar: { [api = session.api] path in try? await api.send(api.request("GET", path)) },
            open: session.reach.files ? open : nil,
            browse: session.reach.files ? browse : nil,
            kept: session.files,
            mentions: session.mentionLookup)
        sessions = { [session] in session.sessionChipLabels() }
        sessionAgents = { [session] in session.sessionChipAgents() }
        openSession = { [scene, session] uid in scene.open(session.sessionKey(for: uid)) }
        pulls = { [hub] in hub.reviewableRepos() }
        pullHome = { [hub, session] in hub.homeRepo(project: session.row?.dto.project ?? session.history?.dto.project) }
        pullKnown = { [hub] repo, numbers in hub.knownPulls(repo: repo, numbers: numbers) }
        openPull = { [scene, session] pull in Task { await scene.openPull(pull, from: session.host == nil ? session.ref : nil) } }
        stands = hub.pullStands
        reviews = { [hub] in hub.reviewBranches.map { (origin: hub.api.origin.absoluteString, branches: $0) } }
        openReview = { [scene] route in scene.openReview(fromSession: route) }
    }
}

/// A panel's bar. In a phone's sheet: its name, a title menu that switches to any other panel this session offers,
/// and a way out. Beside the session, a row on the line of its header: the panels you go between by name.
private struct PanelChrome: ViewModifier {
    let panel: SceneSnapshot.Panel
    let session: SessionModel
    let scene: SceneModel
    var sheet = false
    @Environment(\.theme) private var theme

    func body(content: Content) -> some View {
        let ground = content
            // The theme's surface, like the session beside it: unset, the panel's stack and
            // its lists drew the system's black.
            .scrollContentBackground(.hidden)
            .background(theme.surface)
            .containerBackground(theme.surface, for: .navigation)
            .navigationTitle(panel.title)
            .navigationBarTitleDisplayMode(.inline)
        if sheet {
            ground
                .toolbarTitleMenu {
                    ForEach(SceneSnapshot.Panel.offered(session, narrow: true)) { other in
                        Button { session.panel = other } label: { PanelLabel(panel: other, session: session) }.disabled(other == panel)
                    }
                }
                .toolbar {
                    // Leading, as every sheet's close in the app: the confirmation slot drew it
                    // prominent (a filled disc), and trailing it sat inside the panel's own menu.
                    ToolbarItem(placement: .cancellationAction) {
                        // A bar glyph in the label color, as every other bar's is; the accent is
                        // for the one primary action.
                        Button(role: .close) { session.panel = nil }.keyboardShortcut(.cancelAction).tint(.primary)
                    }
                }
        } else {
            ground
                // The system's bar stood taller than the session's header, its title centred.
                .toolbar(.hidden, for: .navigationBar)
                #if targetEnvironment(macCatalyst)
                .contentMargins(.top, MacSpace.s, for: .scrollContent)
                #endif
                .environment(\.panelRow, true)
                .safeAreaPadding(.top, PanelRow.height)
                .overlayPreferenceValue(PanelActionsKey.self, alignment: .top) { actions in
                    PanelRow(panel: panel, session: session, scene: scene, actions: actions)
                }
        }
    }
}

/// The row over a panel beside a session, one order everywhere: the Inbox by its mark with how many others need you,
/// a hairline, then this session's panels you go between by name; the rest in ···, each with the names while open.
private struct PanelRow: View {
    let panel: SceneSnapshot.Panel
    let session: SessionModel
    let scene: SceneModel
    let actions: [AnyView]
    @Environment(\.theme) private var theme
    @Environment(\.displayScale) private var displayScale

    static var height: CGFloat { MacCheck.on ? 36 : 52 }
    private static var control: CGFloat { MacCheck.on ? 28 : 36 }

    var body: some View {
        let offered = SceneSnapshot.Panel.offered(session, narrow: false)
        let named = SceneSnapshot.Panel.named.filter(offered.contains)
        // Out of the menu while open, or while something's queued.
        let out = offered.filter { $0 != .inbox && !named.contains($0) && ($0 == panel || ($0 == .queue && (session.row?.dto.queued ?? 0) > 0)) }
        // As many names as there's room for, whole; the others are in the menu. The open one is always here.
        ViewThatFits(in: .horizontal) {
            ForEach((0...(named + out).count).reversed(), id: \.self) { count in
                row((named + out).enumerated().filter { $0.offset < count || $0.element == panel }.map(\.element), of: offered)
            }
        }
        .foregroundStyle(theme.text2)
        .padding(.horizontal, 8)
        .frame(height: Self.height)
        .background(theme.surface)
        .overlay(alignment: .bottom) { Rectangle().fill(theme.line).frame(height: 1 / displayScale) }
    }

    private func row(_ tabs: [SceneSnapshot.Panel], of offered: [SceneSnapshot.Panel]) -> some View {
        let more = offered.filter { $0 != .inbox && !tabs.contains($0) }
        return HStack(spacing: 2) {
            HStack(spacing: MacCheck.on ? 2 : 4) {
                tab(.inbox)
                Rectangle().fill(theme.line).frame(width: 1, height: 16).padding(.horizontal, 4).accessibilityHidden(true)
                ForEach(tabs) { tab($0) }
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Side panels")
            Spacer(minLength: 0)
            ForEach(actions.indices, id: \.self) { actions[$0] }
            if !more.isEmpty {
                Menu {
                    ForEach(more) { other in
                        Button { go(other) } label: { PanelLabel(panel: other, session: session) }
                    }
                } label: { glyph("ellipsis") }
                    .menuStyle(.button)
                    .buttonStyle(.plain)
                    .accessibilityLabel("More panels")
                    .help("More Panels")
            }
            Button { withAnimation(.moves(.snappy(duration: 0.18))) { scene.togglePanel(of: session) } } label: { glyph("xmark") }
                .buttonStyle(.plain)
                .accessibilityLabel("Close \(panel.title)")
                .help("Close \(panel.title)")
        }
    }

    private func go(_ other: SceneSnapshot.Panel) {
        guard other != panel else { return }
        Haptics.selection()
        session.panel = other
    }

    private func tab(_ other: SceneSnapshot.Panel) -> some View {
        let on = other == panel, waits = other == .inbox ? scene.needsBeside(session) : 0
        let queued = other == .queue ? session.row?.dto.queued ?? 0 : 0
        return Button { go(other) } label: {
            HStack(spacing: 5) {
                if other == .inbox {
                    Image(systemName: "tray").font(.ah(.subheadline).weight(.medium))
                    if waits > 0 { NeedsCount(count: waits) }
                } else {
                    Text(other.title).font(.ah(MacCheck.on ? .callout : .subheadline).weight(.medium)).lineLimit(1).fixedSize()
                    if queued > 0 { Text("\(queued)").font(.ah(.caption)).monospacedDigit().foregroundStyle(theme.muted) }
                }
            }
            .foregroundStyle(on ? theme.text : theme.text2)
            .padding(.horizontal, MacCheck.on ? 8 : 9)
            .frame(height: Self.control)
            .background(on ? theme.tile : .clear, in: RoundedRectangle(cornerRadius: MacCheck.on ? 6 : 10, style: .continuous))
            .contentShape(Rectangle().inset(by: MacCheck.on ? 0 : -6))
        }
        .buttonStyle(.plain)
        .ahHover(mac: RoundedRectangle(cornerRadius: 6, style: .continuous))
        .accessibilityLabel(waits > 0 ? "\(other.title), \(waits) \(waits == 1 ? "needs" : "need") you elsewhere" : queued > 0 ? "\(other.title), \(queued) queued" : other.title)
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier("panel-tab-\(other.rawValue)")
        .help([other.title, scene.app.keyBindings.hint(other.command)?.formatted()].compactMap { $0 }.joined(separator: "  "))
    }

    @ViewBuilder private func glyph(_ name: String) -> some View {
        #if targetEnvironment(macCatalyst)
        Image(systemName: name).modifier(MacPaneGlyph())
        #else
        Image(systemName: name).font(.ah(.subheadline).weight(.medium)).headerGlyph()
        #endif
    }
}

/// How many other sessions need you: on the Inbox's tab, and on the panel's button while it's closed.
struct NeedsCount: View {
    let count: Int
    @Environment(\.theme) private var theme

    var body: some View {
        Text("\(count)").font(.ah(.footnote).weight(.semibold)).monospacedDigit().foregroundStyle(theme.accent).fixedSize()
    }
}

/// The panel's button in a session's header: a press opens the panel where it was, or puts it away; held, or with
/// the other button, every panel by name.
struct PanelsButton<Glyph: View>: View {
    let session: SessionModel
    let scene: SceneModel
    @ViewBuilder let glyph: () -> Glyph
    @Environment(\.theme) private var theme

    var body: some View {
        let open = scene.shownPanel(of: session) != nil, waits = open ? 0 : scene.needsBeside(session)
        Menu {
            ForEach(SceneSnapshot.Panel.offered(session, narrow: scene.narrow)) { panel in
                // The open one checked, as a menu marks what's on, its glyph kept (a checkmark
                // stood in for it).
                Toggle(isOn: Binding(get: { session.panel == panel }, set: { session.panel = $0 ? panel : nil })) {
                    PanelLabel(panel: panel, session: session)
                }
            }
        } label: {
            HStack(spacing: 2) {
                glyph().modifier(PanelsGlyphDot(session: session))
                if waits > 0 { NeedsCount(count: waits).padding(.trailing, 4) }
            }
            .background(open ? theme.tile : .clear, in: RoundedRectangle(cornerRadius: MacCheck.on ? 6 : 10, style: .continuous))
            .contentShape(Rectangle())
        } primaryAction: {
            withAnimation(.moves(.snappy(duration: 0.2))) { scene.togglePanel(of: session) }
        }
        .accessibilityLabel(waits > 0 ? "Side Panel, \(waits) \(waits == 1 ? "needs" : "need") you elsewhere" : "Side Panel")
        .accessibilityAddTraits(open ? .isSelected : [])
    }
}

/// What a panel puts in its row beside the session.
struct PanelActionsKey: PreferenceKey {
    static var defaultValue: [AnyView] { [] }
    static func reduce(value: inout [AnyView], nextValue: () -> [AnyView]) { value += nextValue() }
}

extension EnvironmentValues {
    /// Beside a session, under a `PanelRow`; else in a sheet with a bar of its own.
    @Entry var panelRow = false
}

extension View {
    /// A panel's own actions: in its row beside the session, or in a sheet's bar.
    func panelActions<A: View>(@ViewBuilder _ actions: @escaping () -> A) -> some View {
        modifier(PanelActions(actions: actions))
    }
}

private struct PanelActions<A: View>: ViewModifier {
    @ViewBuilder let actions: () -> A
    @Environment(\.panelRow) private var inRow

    func body(content: Content) -> some View {
        if inRow {
            content.preference(key: PanelActionsKey.self, value: [AnyView(actions().modifier(PanelRowAction()))])
        } else {
            content.toolbar { ToolbarItemGroup(placement: .primaryAction, content: actions) }
        }
    }
}

private struct PanelRowAction: ViewModifier {
    @Environment(\.theme) private var theme
    func body(content: Content) -> some View {
        content
            .labelStyle(.iconOnly).menuStyle(.button).buttonStyle(.plain)
            .font(.system(size: MacCheck.on ? 13 : 15, weight: .medium)).foregroundStyle(theme.text2)
            .frame(width: MacCheck.on ? 28 : 34, height: MacCheck.on ? 28 : 36)
            .contentShape(Rectangle())
    }
}

extension SceneSnapshot.Panel: Identifiable {
    var id: String { rawValue }
}

#if !targetEnvironment(macCatalyst)
private struct SessionHeader: View {
    @Bindable var session: SessionModel
    let scene: SceneModel
    var compact: Bool
    var pane: LayoutNode.Path?
    var paneFocused = true
    @Environment(\.theme) private var theme
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.displayScale) private var displayScale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @FocusState private var renameFocused: Bool
    @State private var renameShake = 0
    /// The header's own width: a pane beside a panel, or a quarter of a split, is narrow.
    @State private var width: CGFloat = 1000

    /// Narrow: the status is a dot, the view switch one button, splitting via the menus.
    private var tight: Bool { width < 560 }

    /// The detail column has no navigation bar while it shows sessions, so the leading
    /// header (the single session, or the top-left pane) offers the sidebar back on iPad.
    private var showsSidebarButton: Bool {
        guard !scene.narrow, !scene.workspace.sidebarVisible else { return false }
        guard let pane else { return true }
        return pane.allSatisfy { $0 == .first }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .center, spacing: 10) {
                if showsSidebarButton {
                    Button {
                        scene.perform("toggle-sidebar")
                    } label: {
                        Image(systemName: "sidebar.left").headerGlyph()
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel("Show Sidebar")
                    .help("Show Sidebar")
                }
                AgentMark(agent: session.row.map { $0.dto.agent } ?? (session.isShell ? nil : session.history?.dto.harness), size: 28)
                    .modifier(PaneDragHandle(pane: pane))
                // One bar: its name and how it stands, and where it is, quietly, under them.
                VStack(alignment: .leading, spacing: 2) {
                    HStack(alignment: .center, spacing: 8) {
                        name
                        zoomed
                    }
                    if !compact, let row = session.row {
                        metadataStrip(row).font(.ah(.caption))
                    }
                }
                Spacer(minLength: 4)
                if !tight, let row = session.row { reviewControl(row) }
                if session.isLive && session.hasGUI && !session.isShell {
                    if tight {
                        let other: SceneSnapshot.Surface = session.surface == .gui ? .terminal : .gui
                        Button {
                            scene.setSurface(other, for: session.key)
                        } label: {
                            Image(systemName: other == .terminal ? "terminal" : "text.bubble")
                                .contentTransition(.symbolEffect(.replace))
                                .headerGlyph()
                        }
                        .buttonStyle(.borderless)
                        .accessibilityLabel(other == .terminal ? "Agent Terminal" : "Messages")
                    } else {
                        Picker("View", selection: Binding(get: { session.surface }, set: { scene.setSurface($0, for: session.key) })) {
                            Image(systemName: "text.bubble").accessibilityLabel("Messages").tag(SceneSnapshot.Surface.gui)
                            Image(systemName: "terminal").accessibilityLabel("Agent Terminal").tag(SceneSnapshot.Surface.terminal)
                        }
                        .pickerStyle(.segmented)
                        .frame(width: 96)
                    }
                }
                PermissionShield(session: session, scene: scene)
                    .transition(.moves(.scale.combined(with: .opacity)))
                PanelsButton(session: session, scene: scene) { Image(systemName: "sidebar.right").headerGlyph() }
                if !scene.narrow && !tight {
                    Menu {
                        PaneMenuItems(scene: scene, path: pane)
                    } label: {
                        Image(systemName: pane == nil ? "rectangle.split.2x1" : "rectangle.split.2x2").headerGlyph()
                    }
                    .accessibilityLabel(pane == nil ? "Split" : "Pane")
                }
                SessionMenu(session: session, scene: scene)
            }
            if !compact, session.isSubagent {
                SubagentCaption(session: session, scene: scene)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        // The shield arrives and leaves, and the view switch turns its glyph over, in place.
        .animation(reduceMotion ? nil : .snappy(duration: 0.25), value: session.launch.warning != nil)
        .animation(reduceMotion ? nil : .snappy(duration: 0.18), value: session.surface)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        // Glyphs in the label color, as a bar's are; status and branch keep their own.
        .tint(.primary)
        // The page's own ground, a hairline under it: a bar of another grey read as a second window.
        .background(theme.readingPage)
        .overlay(alignment: .bottom) {
            Rectangle().fill(theme.line).frame(height: 1 / displayScale)
        }
        .opacity(pane == nil || paneFocused ? 1 : 0.72)
        .contextMenu {
            if !scene.narrow { PaneMenuItems(scene: scene, path: pane) }
        }
    }

    /// Its name (or the field to change it), and how it stands right after.
    @ViewBuilder private var name: some View {
        if session.renaming != nil {
            TextField("Name", text: Binding(get: { session.renaming ?? "" }, set: { session.renaming = $0 }))
                .font(.ah(.headline))
                // The theme's field, not the system's black rounded box.
                .textFieldStyle(.plain)
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(theme.tile, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(theme.accent.opacity(0.6), lineWidth: 1))
                .focused($renameFocused)
                .ahShake(trigger: renameShake, cornerRadius: 8)
                .onSubmit {
                    let trimmed = (session.renaming ?? "").trimmingCharacters(in: .whitespaces)
                    if trimmed.isEmpty {
                        renameShake += 1
                        Haptics.failure()
                        session.notify("Session name can’t be empty", tone: .error)
                        renameFocused = true
                    } else {
                        Task { await session.commitRename() }
                    }
                }
                .onKeyPress(.escape) {
                    session.renaming = nil
                    return .handled
                }
                .onAppear { renameFocused = true }
        } else {
            Text(session.shownTitle)
                .font(compact ? .ah(.subheadline).weight(.semibold) : .ah(.headline))
                .lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
                .layoutPriority(1)
                .accessibilityAddTraits(.isHeader)
        }
        if let note = scene.connectionNote(session.key) {
            // Its status is as of the last word from the host: say that instead.
            Label(note, systemImage: "wifi.slash")
                .font(.ah(.caption).weight(.semibold))
                .foregroundStyle(theme.danger)
                .labelStyle(.titleAndIcon)
                .fixedSize()
                .transition(.opacity)
        } else if let row = session.row, !(session.surface == .gui && session.hasGUI && AskRow.shows(session)) {
            // What it asks is on its card, and the button at the foot says so when that's out of sight.
            StatusMark(word: row.word, since: row.dto.workingSince)
        }
    }

    @ViewBuilder private var zoomed: some View {
        if let pane, scene.workspace.zoom, let leaves = scene.workspace.layout?.leaves(), let index = leaves.firstIndex(where: { $0.path == pane }) {
            // Maximized: which pane of how many, and the way back to the split.
            Button {
                scene.perform("maximize-pane")
            } label: {
                Label("\(index + 1) of \(leaves.count)", systemImage: "arrow.down.right.and.arrow.up.left")
                    .font(.ah(.caption).weight(.semibold))
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(theme.tile, in: Capsule())
            }
            .buttonStyle(.plain)
            .fixedSize()
            .ahHover(mac: Capsule())
            .accessibilityLabel("Maximized, pane \(index + 1) of \(leaves.count). Restore the layout")
        }
    }

    /// Its pull request in Review, or the way to start one: the bar's one control for either.
    @ViewBuilder private func reviewControl(_ row: SessionRow) -> some View {
        if row.isLocal, let match = scene.hub?.reviewLink(for: session.ref, branch: row.dto.branch, project: row.dto.project) {
            Button {
                Haptics.selection()
                scene.openReview(ReviewRoute(stack: match.stackId, pr: match.pr))
            } label: {
                Label(match.label, systemImage: "square.stack.3d.up")
                    .font(.ah(.caption).weight(.semibold))
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background((match.readyToMerge ? theme.done : match.needsYou > 0 || match.status == "rereview" ? theme.brand : theme.accentStrong).opacity(0.14), in: Capsule())
                    .foregroundStyle(match.readyToMerge ? theme.done : match.needsYou > 0 || match.status == "rereview" ? theme.brand : theme.accent)
                    .lineLimit(1)
            }
            .buttonStyle(.plain)
            .ahHover(mac: Capsule())
            .accessibilityLabel("Open \(match.stackTitle) in Review")
        } else if row.dto.branch != nil, scene.reviewable(session) {
            let opening = scene.openingReviewForSession == session.ref
            Button {
                Haptics.selection()
                Task {
                    let opened = await scene.openReview(forSession: session.ref, branch: row.dto.branch, project: row.dto.project)
                    if !opened { session.panel = .stack }
                }
            } label: {
                HStack(spacing: 4) {
                    if opening {
                        ProgressView().controlSize(.mini)
                    } else {
                        Image(systemName: "square.stack.3d.up")
                    }
                    Text(opening ? "Opening…" : "Review")
                }
                .font(.ah(.caption).weight(.medium))
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(theme.tile, in: Capsule())
                .foregroundStyle(theme.text2)
            }
            .buttonStyle(.plain)
            .ahHover(mac: Capsule())
            .disabled(opening)
            .accessibilityLabel("Open or start Review for this session")
        }
    }

    @ViewBuilder
    private func metadataStrip(_ row: SessionRow) -> some View {
        // The Space it's in (`spaces` 3: the host's word, never its project); in none,
        // "No Space", which shows the others in none.
        let effectiveSpace = row.spaceName
        let workers: [SessionRow] = row.dto.supervision?.role == .chief
            ? SpacePortalLogic.workersOf(scene.hub?.rows ?? [], chiefUid: row.uid, host: row.host)
            : []
        let manager: SessionRow? = row.dto.supervision?.managedBy.flatMap { uid in
            scene.hub?.rows.first(where: { $0.host == row.host && $0.uid == uid })
        }
        HStack(spacing: 8) {
            if let machine = row.dto.host {
                // The joined machine it runs on; one not there is said beside the title too.
                Label(machine.name, systemImage: "desktopcomputer")
                    .lineLimit(1)
                    .foregroundStyle(row.unavailable ? theme.danger : theme.muted)
                    .accessibilityLabel(row.unavailable ? "On \(machine.name), unavailable" : "On \(machine.name)")
            }
            if let effectiveSpace {
                Button {
                    scene.openSpace(InboxProject(host: row.host, name: effectiveSpace))
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "square.grid.2x2").imageScale(.small)
                        Text(effectiveSpace).lineLimit(1)
                    }
                }
                .buttonStyle(.borderless)
                .foregroundStyle(theme.muted)
                .accessibilityLabel("Open \(effectiveSpace) Space Portal")
            }
            if row.dto.supervision?.role == .chief {
                if workers.isEmpty {
                    Label("Chief", systemImage: "crown.fill")
                        .font(.ah(.caption).weight(.semibold))
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(theme.accentTint, in: Capsule())
                        .foregroundStyle(theme.accent)
                } else {
                    Menu {
                        MenuSection("Supervised Workers") {
                            ForEach(workers) { worker in
                                Button {
                                    scene.open(worker.key)
                                } label: {
                                    Label([worker.title, worker.word.said].compactMap { $0 }.joined(separator: " · "), systemImage: "person")
                                }
                            }
                        }
                        if let effectiveSpace {
                            Divider()
                            Button("Open \(effectiveSpace) Portal", systemImage: "square.grid.2x2") {
                                scene.openSpace(InboxProject(host: row.host, name: effectiveSpace))
                            }
                        }
                    } label: {
                        Label("Chief · \(workers.count)", systemImage: "crown.fill")
                            .font(.ah(.caption).weight(.semibold))
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2)
                            .background(theme.accentTint, in: Capsule())
                            .foregroundStyle(theme.accent)
                    }
                    .buttonStyle(.plain)
                }
            } else if let manager {
                Button {
                    scene.open(manager.key)
                } label: {
                    Label(manager.title, systemImage: "crown")
                        .font(.ah(.caption).weight(.rests))
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(theme.tile, in: Capsule())
                        .foregroundStyle(theme.text2)
                        .lineLimit(1)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Supervised by \(manager.title)")
            }
            // Its project and branch, as the phone and the Mac say them; short of room, the longer one is cut.
            let project = row.projectBesideSpace
            if project != nil || row.dto.branch != nil {
                HStack(spacing: 4) {
                    if let project { Text(project).lineLimit(1).foregroundStyle(theme.muted) }
                    if project != nil, row.dto.branch != nil { Text("·").foregroundStyle(theme.muted).accessibilityHidden(true) }
                    if let branch = row.dto.branch {
                        Button {
                            scene.sheet = .branch(session.key)
                        } label: {
                            if project == nil { Label(branch, systemImage: "arrow.triangle.branch").lineLimit(1) } else { Text(branch).lineLimit(1) }
                        }
                        .buttonStyle(.borderless)
                        .foregroundStyle(theme.muted)
                        .disabled(!session.isLive || !session.reach.actions)
                        .accessibilityLabel("Branch \(branch)")
                        .accessibilityHint(session.reach.actions ? "Switch branch" : "")
                    }
                }
            }
            if let limit = row.dto.limit { Label(limit, systemImage: "hourglass").foregroundStyle(theme.limited) }
            if let setup = SetupWords.says(row.dto.setup), setup.bad {
                Button { session.showsSetup.toggle() } label: { Label(setup.says, systemImage: "shippingbox").lineLimit(1) }
                    .buttonStyle(.borderless)
                    .foregroundStyle(setup.failed ? theme.danger : theme.muted)
            }
            if let fork = row.dto.fork {
                Button {
                    scene.sheet = .forks(session.key)
                } label: {
                    Label(fork.parentTitle.isEmpty ? "\(fork.forks) fork\(fork.forks == 1 ? "" : "s")" : "Fork of \(fork.parentTitle)", systemImage: "arrow.branch").lineLimit(1)
                }
                .buttonStyle(.borderless)
                .foregroundStyle(theme.faint)
                .accessibilityHint("Show the fork family")
            }
            if let continued = row.dto.continued {
                // Where its conversation came from (another agent, or a fork): its
                // whole family, and the way back to the original.
                Button {
                    scene.sheet = .lineage(session.key)
                } label: {
                    Label(ContinueWords.origin(continued) { id in scene.hub?.presets(host: row.isLocal ? nil : row.host).first { $0.id == id }?.name ?? id }, systemImage: "arrow.turn.down.right").lineLimit(1)
                }
                .buttonStyle(.borderless)
                .foregroundStyle(theme.faint)
                .disabled(!session.reach.actions)
                .accessibilityHint("Show where this conversation came from")
            }
        }
    }
}

#endif

/// In a split, a session's mark drags its pane onto another (an edge splits beside it,
/// the center swaps them).
struct PaneDragHandle: ViewModifier {
    let pane: LayoutNode.Path?

    func body(content: Content) -> some View {
        if let pane {
            content.draggable(SessionDrag(key: LayoutNode.encode(pane))).accessibilityHint("Drag onto another pane to move it")
        } else {
            content
        }
    }
}

/// A dangerous permission mode in force: a red shield whose menu says what it means, and the
/// modes to switch to, each with what it lets the agent do. The phone's navigation bar has
/// the same as a UIMenu (`SessionHostController`).
struct PermissionShield: View {
    let session: SessionModel
    let scene: SceneModel
    @Environment(\.theme) private var theme

    var body: some View {
        let launch = session.launch
        if session.isLive, !session.isShell, let warning = launch.warning, let modes = launch.preset?.modes {
            Menu {
                MenuSection(warning) {
                    ForEach(modes, id: \.id) { mode in
                        // A toggle, since a picker's option shows only its first line.
                        Toggle(isOn: Binding(get: { mode.id == launch.mode?.id }, set: { _ in
                            if mode.id != launch.mode?.id { scene.applyPlan(session.planMode(mode.id), to: session) }
                        })) {
                            Text(mode.name)
                            if let detail = mode.description { Text(detail) }
                        }
                    }
                }
                Section { Text(launch.footer(.mode)) }
            } label: {
                Image(systemName: "exclamationmark.shield.fill").foregroundStyle(theme.danger).headerGlyph()
            }
            .menuOrder(.fixed)
            #if targetEnvironment(macCatalyst)
            .menuStyle(.button)
            .buttonStyle(.plain)
            #endif
            .accessibilityLabel("Permissions, \(launch.mode?.name ?? "")")
            .accessibilityHint(warning)
        }
    }
}

#if !targetEnvironment(macCatalyst)
/// The session menu (⌃⌥.): the session's actions, destructive ones last and confirmed.
struct SessionMenu: View {
    let session: SessionModel
    let scene: SceneModel

    var body: some View {
        Menu { SessionMenuItems(session: session, scene: scene) } label: {
            // The bars' "more" glyph, as the phone's session bar and every page's has it.
            Image(systemName: "ellipsis").headerGlyph()
        }
        .accessibilityLabel("Session menu")
    }
}
#endif

struct SessionMenuItems: View {
    let session: SessionModel
    let scene: SceneModel

    var body: some View {
        ForEach(Array(SessionAction.sections(session, scene).enumerated()), id: \.offset) { _, section in
            Section {
                ForEach(section) { action in
                    if action.active, let image = TerminalGlyph.menuImage(action.symbol, active: true) {
                        Button(role: action.destructive ? .destructive : nil, action: action.run) {
                            Label {
                                Text(action.title)
                                if let subtitle = action.subtitle { Text(subtitle) }
                            } icon: {
                                Image(uiImage: image).renderingMode(.original)
                            }
                        }
                    } else {
                        Button(action.title, systemImage: action.symbol, role: action.destructive ? .destructive : nil, action: action.run)
                    }
                }
            }
        }
    }
}

/// One entry of the session menu. The iPad header draws them as a SwiftUI menu, the phone's
/// navigation bar as a UIMenu: one list, so the two never drift apart.
struct SessionAction: Identifiable {
    let title: String
    let symbol: String
    var destructive = false
    /// Under the title: what it's doing (the attached terminal's running command).
    var subtitle: String? = nil
    /// The green dot on its glyph: the attached terminal runs a command.
    var active = false
    /// Where it is in a menu of about ten entries (the Mac's); nil at the first level.
    var step: Step? = nil
    let run: @MainActor () -> Void

    var id: String { title }

    /// What's one step further in, by name, in the menu's order.
    enum Step: String, CaseIterable {
        case next = "Continue In", open = "Open", copy = "Copy", more = "More"
        var symbol: String {
            switch self {
            case .next: "arrow.turn.up.right"
            case .open: "arrow.up.forward.square"
            case .copy: "doc.on.doc"
            case .more: "ellipsis"
            }
        }
    }

    @MainActor
    static func sections(_ session: SessionModel, _ scene: SceneModel) -> [[SessionAction]] {
        if session.isSubagent {
            // Read only: up to its parent, down to its own, and on its own when its harness can.
            let node = session.subagentNode
            return [[
                scene.subagentParentKey(of: session) == nil ? nil : SessionAction(title: "Open Parent", symbol: "arrow.up.left") { scene.openSubagentParent(of: session) },
                session.subagents.summary.total > 0 ? SessionAction(title: "Subagents…", symbol: SubagentGlyph.symbol) { scene.showSubagents(session.key) } : nil,
                node?.capabilities.continue == true ? SessionAction(title: "Continue as Own Session", symbol: "play") { Task { if let key = await session.resume() { scene.open(key) } } } : nil,
            ].compactMap { $0 }]
        }
        guard session.isLive else {
            // A shell has no conversation to fork, so it isn't offered.
            let endedReview: SessionAction? = {
                guard let history = session.history, scene.reviewable(session), !session.isShell else { return nil }
                if let match = scene.hub?.reviewLink(for: session.ref, branch: nil, project: history.dto.project) {
                    return SessionAction(title: match.label, symbol: "square.stack.3d.up", subtitle: match.stackTitle) {
                        scene.openReview(ReviewRoute(stack: match.stackId, pr: match.pr))
                    }
                }
                return SessionAction(title: "Review", symbol: "square.stack.3d.up") {
                    Task { _ = await scene.openReview(forSession: session.ref, branch: nil, project: history.dto.project) }
                }
            }()
            return [[
                session.onItsWay != nil || !session.hasEnded ? nil : SessionAction(title: "Resume", symbol: "play") { Task { if let key = await session.resume() { scene.open(key) } } },
                endedReview,
                session.isShell || !session.reach.actions ? nil : SessionAction(title: "Fork…", symbol: CommandCatalog.icon("fork")) { scene.sheet = .fork(session.key) },
                session.isShell || !session.reach.actions ? nil : SessionAction(title: "Continue in Another Agent…", symbol: CommandCatalog.icon("continue-in")) { scene.sheet = .continueIn(key: session.key, preset: nil) },
                scene.canMove(session) ? SessionAction(title: "Move to Another Machine…", symbol: "desktopcomputer") { scene.sheet = .move(session.key) } : nil,
                session.isShell || !scene.portable(session) ? nil : SessionAction(title: "Conversation Lineage", symbol: CommandCatalog.icon("conversation-lineage")) { scene.sheet = .lineage(session.key) },
                SessionAction(title: session.history?.dto.pinned == true ? "Unpin" : "Pin", symbol: session.history?.dto.pinned == true ? "pin.slash" : "pin") { Task { await session.togglePin() } },
                session.hasSubagentsEntry ? SessionAction(title: "Subagents…", symbol: SubagentGlyph.symbol) { scene.showSubagents(session.key) } : nil,
                SessionAction(title: "Copy Link", symbol: "link") { scene.copyLink(to: Place(.session(session.key))) },
            ].compactMap { $0 }]
        }
        let pinned = session.row?.dto.pinned == true
        var work: [SessionAction] = []
        if let row = session.row, row.isLocal {
            if let match = scene.hub?.reviewLink(for: session.ref, branch: row.dto.branch, project: row.dto.project) {
                work.append(SessionAction(title: match.label, symbol: "square.stack.3d.up", subtitle: match.stackTitle) {
                    scene.openReview(ReviewRoute(stack: match.stackId, pr: match.pr))
                })
            } else if row.dto.branch != nil, session.reach.reviews {
                work.append(SessionAction(title: "Review", symbol: "square.stack.3d.up") {
                    Task {
                        let opened = await scene.openReview(forSession: session.ref, branch: row.dto.branch, project: row.dto.project)
                        if !opened { session.panel = .stack }
                    }
                })
            }
        }
        if scene.attachedTerminal(session) {
            work.append(SessionAction(title: "Terminal", symbol: "terminal", subtitle: TerminalGlyph.subtitle(.terminal, session), active: session.row?.dto.terminal?.busy == true, step: .open) { session.panel = .terminal })
        }
        if let setup = SetupWords.says(session.row?.dto.setup), setup.bad {
            work.append(SessionAction(title: setup.says, symbol: "shippingbox") { session.showsSetup = true })
        }
        if session.row?.dto.branch != nil, session.reach.actions { work.append(SessionAction(title: "Switch Branch…", symbol: CommandCatalog.icon("switch-branch"), step: .more) { scene.sheet = .branch(session.key) }) }
        if !session.isShell, session.reach.actions { work.append(SessionAction(title: "Fork…", symbol: CommandCatalog.icon("fork")) { scene.sheet = .fork(session.key) }) }
        if session.row?.dto.fork != nil { work.append(SessionAction(title: "Forks…", symbol: "square.on.square", step: .next) { scene.sheet = .forks(session.key) }) }
        if session.hasSubagentsEntry { work.append(SessionAction(title: "Subagents…", symbol: SubagentGlyph.symbol, step: .open) { scene.showSubagents(session.key) }) }
        if !session.isShell && session.hasGUI && session.reach.actions { work.append(SessionAction(title: "Continue in Another Agent…", symbol: CommandCatalog.icon("continue-in"), step: .next) { scene.sheet = .continueIn(key: session.key, preset: nil) }) }
        if scene.canMove(session) { work.append(SessionAction(title: "Move to Another Machine…", symbol: "desktopcomputer", step: .next) { scene.sheet = .move(session.key) }) }
        if !session.isShell && scene.portable(session) { work.append(SessionAction(title: "Conversation Lineage", symbol: CommandCatalog.icon("conversation-lineage"), step: .next) { scene.sheet = .lineage(session.key) }) }
        if scene.usage(session) { work.append(SessionAction(title: "Usage", symbol: CommandCatalog.icon("session-usage"), step: .open) { scene.sheet = .sessionUsage(session.key) }) }
        if scene.canSendLater(session) { work.append(SessionAction(title: "Send Later…", symbol: "clock.badge", step: .more) { scene.sheet = .sendLater(session.key) }) }
        if session.isLive && session.hasGUI { work.append(SessionAction(title: "Send To…", symbol: CommandCatalog.icon("send-to"), step: .more) { scene.sheet = .sendTo(session.key) }) }
        if let queued = session.row?.dto.queued, queued > 0 {
            work.append(SessionAction(title: "Send Queued Now (\(queued))", symbol: CommandCatalog.icon("send-now")) { scene.perform("send-now") })
        }
        var view: [SessionAction] = []
        if session.surface == .gui {
            let hidden = scene.app.preferences.focusMode ? !session.stepsShown : scene.app.preferences.stepsHidden
            view.append(SessionAction(title: hidden ? "Show Steps" : "Hide Steps", symbol: hidden ? "list.bullet.indent" : "list.bullet", step: .more) { scene.perform("toggle-steps") })
            view.append(SessionAction(title: "Copy Last Reply", symbol: CommandCatalog.icon("copy-last"), step: .copy) { scene.perform("copy-last") })
        }
        view.append(SessionAction(title: "Scrollback as Text", symbol: CommandCatalog.icon("scrollback"), step: .copy) { scene.perform("scrollback") })
        if session.reach.isHere { view.append(SessionAction(title: "Copy Attach Command", symbol: CommandCatalog.icon("copy-attach"), step: .copy) { scene.perform("copy-attach") }) }
        let here = Place(.session(session.key), surface: session.surface == .terminal ? .terminal : nil, panel: session.panel)
        view.append(SessionAction(title: "Copy Link", symbol: "link", step: .copy) { scene.copyLink(to: here) })
        view.append(SessionAction(title: "Share Link…", symbol: "square.and.arrow.up", step: .copy) { scene.shareLink(to: here) })
        view.append(SessionAction(title: "All Commands…", symbol: CommandCatalog.icon("command-palette"), step: .more) { scene.perform("command-palette") })
        return [
            [
                SessionAction(title: "Rename…", symbol: CommandCatalog.icon("rename")) { scene.perform("rename") },
                SessionAction(title: pinned ? "Unpin" : "Pin", symbol: pinned ? "pin.slash" : "pin") { Task { await session.togglePin() } },
            ],
            work,
            view,
            [SessionAction(title: "Terminate…", symbol: CommandCatalog.icon("terminate"), destructive: true) { scene.sheet = .confirmTerminate(session.key) }],
        ].filter { !$0.isEmpty }
    }
}

/// In an ended session's place while it's on its way to another machine: nothing to resume until
/// it's there, or the move failed.
private struct OnItsWayBanner: View {
    let words: String
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(spacing: 10) {
            ProgressView().controlSize(.small).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(words).font(.ah(.subheadline).weight(.semibold))
                Text("This can take a minute.").font(.ah(.caption)).foregroundStyle(theme.muted)
            }
            Spacer()
        }
        .padding(12)
        .background(MacCheck.on ? theme.surface : theme.raised)
        .accessibilityElement(children: .combine)
    }
}

/// An ended session stays put with Resume; typing in its composer resumes it and sends.
private struct EndedBanner: View {
    let session: SessionModel
    let scene: SceneModel
    let item: HistoryRow
    @Environment(\.theme) private var theme

    /// The joined machine it ran on, when that isn't there now.
    private var away: String? { item.dto.host.flatMap { $0.online ? nil : $0.name } }

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "moon.zzz").foregroundStyle(theme.muted).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text("This session has ended").font(.ah(.subheadline).weight(.semibold))
                // A message resumes it only where there's a composer to send one from.
                Text(away.map { "\($0) is unavailable. It can be resumed there once it’s back." } ?? (session.surface == .gui && session.hasGUI ? "Resume it to continue, or just send a message: that resumes it first." : "Resume starts it again in the same folder."))
                    .font(.ah(.caption)).foregroundStyle(theme.muted)
            }
            Spacer()
            // Says it's on its way while the host starts it again (a few seconds for an
            // agent), and takes no second tap: one did, and two sessions resumed.
            let resuming = session.busy.contains("resume")
            Button {
                Task { if let key = await session.resume() { scene.open(key) } }
            } label: {
                ZStack {
                    Text("Resume").opacity(resuming ? 0 : 1)
                    if resuming { ProgressView().controlSize(.small).tint(theme.muted) }
                }
            }
            .ahFilled()
            .disabled(resuming || away != nil)
            .accessibilityLabel(resuming ? "Resuming" : "Resume")
        }
        .padding(12)
        // A Mac's page has one ground, up through the bar: the button is what stands out.
        .background(MacCheck.on ? theme.surface : theme.raised)
    }
}

/// What a shell or adapter-less session showed last, when it's no longer running.
private struct EndedScreen: View {
    let session: SessionModel
    @State private var text: String?
    @State private var loaded = false
    @Environment(\.theme) private var theme

    var body: some View {
        Group {
            if let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                ScrollView {
                    Text(text)
                        .font(theme.mono)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding()
                }
            } else if loaded {
                // The banner above says it ended and how to resume: this only says what's missing.
                ContentUnavailableView {
                    Label("No last screen", systemImage: "rectangle.dashed")
                } description: {
                    Text("What this shell showed wasn’t kept when it ended.")
                }
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .task {
            text = await session.scrollback(quietly: true)
            loaded = true
        }
    }
}

/// The session's own notices (answered, switched, failures), briefly.
private struct NoticeStack: View {
    let session: SessionModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(spacing: 6) {
            ForEach(session.notices) { notice in
                NoticeBanner(notice: notice) { session.dismiss(notice.id) }
                    .transition(.moves(.move(edge: .top).combined(with: .opacity)))
            }
        }
        .padding(.top, 60)
        .animation(reduceMotion ? .smooth(duration: 0.2) : .spring(duration: 0.35, bounce: 0.2), value: session.notices.map(\.id))
    }
}

private struct NoticeBanner: View {
    let notice: SessionModel.Notice
    let dismiss: () -> Void
    @Environment(\.theme) private var theme
    @State private var shakeTrigger = 0

    var body: some View {
        // As the window's toasts are: an error leads with its glyph, its words in ink.
        HStack(spacing: 8) {
            if notice.tone == .error {
                Image(systemName: "exclamationmark.circle.fill").foregroundStyle(theme.danger).accessibilityHidden(true)
            }
            Text(notice.text).foregroundStyle(theme.text)
        }
        .font(.ah(.footnote).weight(.medium))
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .floats(in: RoundedRectangle(cornerRadius: 20, style: .continuous), macLine: notice.tone == .error ? theme.danger.opacity(0.35) : nil)
        .ahShake(trigger: shakeTrigger, cornerRadius: 20)
        .padding(.horizontal, 16)
        .task(id: notice.again) {
            if notice.tone == .error { shakeTrigger += 1 }
            guard (try? await Task.sleep(for: .seconds(notice.tone == .error ? 6 : 3))) != nil else { return }
            dismiss()
        }
        .onTapGesture { dismiss() }
        .accessibilityAddTraits(.isStaticText)
        // Spoken as it comes, as the window's toasts are; it's gone in seconds.
        .onAppear { AccessibilityNotification.Announcement(notice.text).post() }
    }
}

/// The rename alert's field and buttons. The field keeps its own text: the alert clears the
/// session's draft as it closes, before Rename's action has run.
private struct RenameAlertFields: View {
    let session: SessionModel
    @State private var name: String

    init(session: SessionModel) {
        self.session = session
        _name = State(initialValue: session.renaming ?? session.title)
    }

    var body: some View {
        TextField("Name", text: $name)
            .textInputAutocapitalization(.sentences)
            .submitLabel(.done)
        Button("Cancel", role: .cancel) {}
        Button("Rename") {
            let typed = name
            if typed.trimmingCharacters(in: .whitespaces).isEmpty {
                session.renaming = nil
                Haptics.failure()
                session.notify("Session name can’t be empty", tone: .error)
            } else {
                Task { await session.commitRename(typed) }
            }
        }
        .keyboardShortcut(.defaultAction)
    }
}

extension View {
    /// A pane header's glyph button, big enough for a finger on an iPad: the bare glyph was
    /// a 22 by 17 point target.
    func headerGlyph() -> some View {
        // Drawn in 30 points, hit in the 44 a finger needs.
        frame(minWidth: 30, minHeight: 30).contentShape(Rectangle()).touchTarget()
    }
}

/// Compact bar shown under a Chief of Staff's header listing its managed sub-sessions as clickable
/// live status chips (with one-tap `#<uid>` composer mention). A worker has none: who manages it
/// is the chief's to show, not every session's.
private struct ChiefSubSessionsBar: View {
    let session: SessionModel
    let scene: SceneModel
    @Environment(\.theme) private var theme

    private var subSessions: [SessionRow] {
        guard session.row?.dto.supervision?.role == .chief else { return [] }
        return session.sameHostSessions.filter { $0.dto.supervision?.managedBy == session.ref }
    }

    var body: some View {
        if !subSessions.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    if !subSessions.isEmpty {
                        Text("Sub-sessions (\(subSessions.count))")
                            .font(.ah(.caption2).weight(.semibold))
                            .foregroundStyle(theme.muted)
                        ForEach(subSessions) { sub in
                            HStack(spacing: 3) {
                                Button {
                                    scene.open(sub.key)
                                } label: {
                                    HStack(spacing: 5) {
                                        Circle()
                                            .fill(dotColor(sub.word))
                                            .frame(width: 6, height: 6)
                                        Text(sub.title)
                                            .font(.ah(.caption).weight(.rests))
                                            .foregroundStyle(theme.text)
                                            .lineLimit(1)
                                    }
                                    .padding(.horizontal, 9)
                                    .padding(.vertical, 4)
                                    .background(theme.chip, in: Capsule())
                                }
                                .buttonStyle(.plain)
                                if session.surface == .gui {
                                    Button {
                                        session.composer.insert("#\(sub.uid) ")
                                        scene.requestFocus(.composer(session.key))
                                    } label: {
                                        Text("#")
                                            .font(.ahMono(.caption2).weight(.semibold))
                                            .foregroundStyle(theme.muted)
                                            .frame(width: 22, height: 22)
                                            .background(theme.chip, in: Circle())
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityLabel("Reference \(sub.title) in chat")
                                }
                            }
                        }
                    }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 6)
            }
            // It scrolls sideways, right under the bar: the system drew a page's edge over it, an
            // opaque band in a tint of its own.
            .scrollEdgeEffectHidden(true, for: .all)
            .background(theme.readingPage)
            .overlay(alignment: .bottom) { Divider() }
        }
    }

    private func dotColor(_ word: StatusWord) -> Color {
        switch word {
        case .needsYou: theme.brand
        case .working: theme.accent
        case .done: theme.done
        default: theme.faint
        }
    }
}

/// The side panel's edge: a hairline, which on the Mac drags to make the panel wider or
/// narrower (kept with the window) and shows the resize pointer, as a Mac split view's does.
/// Double-clicking it puts the panel back to its standard width.
private struct PanelEdge: View {
    let scene: SceneModel
    @State private var from: Double?

    var body: some View {
        #if targetEnvironment(macCatalyst)
        Divider()
            .overlay {
                Color.clear
                    .frame(width: 9)
                    .contentShape(Rectangle())
                    .macResizeCursor(horizontal: true)
                    .gesture(DragGesture(minimumDistance: 1, coordinateSpace: .global)
                        .onChanged { value in
                            let start = from ?? scene.workspace.panelWidth
                            from = start
                            // The edge is the panel's left: dragging it left widens the panel.
                            scene.workspace.panelWidth = SidePanel.clamped(start - value.translation.width)
                        }
                        .onEnded { _ in from = nil })
                    .onTapGesture(count: 2) { scene.workspace.panelWidth = SidePanel.standard }
                    .accessibilityHidden(true)
            }
            .zIndex(1)
        #else
        Divider()
        #endif
    }
}
