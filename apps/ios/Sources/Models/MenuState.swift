import Foundation

// What the menu bar says about this window right now (the Mac's menus): titles that follow
// state, the checkmarks on toggles, and the sessions ⌘1–⌘9 open.

extension SceneModel {
    /// The session the sidebar has lit: the one on screen beside it. Its row is there even under a Chief that's closed.
    var sidebarSession: String? {
        #if targetEnvironment(macCatalyst)
        // A Mac's search is a page of its own.
        if searchShown { return nil }
        #endif
        // New Session is no session yet: none is lit.
        if route == .session(Self.newSessionKey) { return nil }
        if case .session = route { return workspace.focusedKey }
        return workspace.layout == nil ? nil : workspace.focusedKey
    }

    /// The sessions ⌘1–⌘9 open: the first nine the sidebar shows, top to bottom (a folded
    /// block's rows aren't shown, nor a Chief's closed workers but for the open one, so they aren't counted).
    var numberedSessions: [SessionRow] {
        let sections = shownSidebarSections, unheaded = isUnheaded(sections)
        let shown = sections.filter { unheaded || $0.id == SessionOrdering.recentSection || !isGroupCollapsed($0.id) }
        return Array(InboxCardRow.sessions(shown, opened: Set(app.preferences.sidebarTeams), open: sidebarSession).prefix(9))
    }

    /// ⌘1–⌘9: open the sidebar's `number`th session (1-based), if it has that many.
    func openNumberedSession(_ number: Int) {
        let rows = numberedSessions
        guard rows.indices.contains(number - 1) else { return }
        open(rows[number - 1].key)
    }

    /// A toggle's menu title as it reads now ("Hide Steps" while they show), or nil to keep
    /// the command's own.
    func menuTitle(_ id: CommandID) -> String? {
        let s = focusedSession
        switch id.rawValue {
        case "toggle-panel": return s.flatMap(shownPanel) != nil ? "Hide Side Panel" : "Show Side Panel"
        case "toggle-view": return s?.surface == .terminal ? "Show Conversation" : "Show Terminal"
        case "toggle-steps": return stepsShown ? "Hide Steps" : "Show Steps"
        case "pin": return s?.row?.dto.pinned == true ? "Unpin" : "Pin"
        default: return nil
        }
    }

    /// Whether a command's menu item carries a checkmark: a setting that's on, the side
    /// panel that's open.
    func menuChecked(_ id: CommandID) -> Bool {
        switch id.rawValue {
        case "focus-follows-pointer": return app.preferences.focusFollowsPointer
        default:
            guard id.rawValue.hasPrefix("panel-"), let panel = focusedSession?.panel else { return false }
            return id.rawValue == "panel-\(panel.rawValue)"
        }
    }

    /// Steps as Hide / Show Steps finds them: this session's in focus mode, every transcript's otherwise.
    private var stepsShown: Bool {
        if app.preferences.focusMode, let session = focusedSession { return session.stepsShown }
        return !app.preferences.stepsHidden
    }
}

/// What the Mac's Review menu does, each also on Review's page. Only the ones that do something
/// right now can be picked.
enum ReviewMenuItem: String, CaseIterable, Sendable {
    case start, stacks, next, previous, details, reviewed, reviewer, merge, manage, sync, github

    /// The menu's groups, top to bottom.
    static let groups: [[ReviewMenuItem]] = [[.start, .stacks], [.next, .previous, .details], [.reviewed], [.reviewer, .merge, .manage], [.sync, .github]]

    var title: String {
        switch self {
        case .start: "Start a Review…"
        case .stacks: "All Stacks"
        case .next: "Next Layer"
        case .previous: "Previous Layer"
        case .details: "Stack Details"
        case .reviewed: "Mark Reviewed"
        case .reviewer: "Ask the Reviewer…"
        case .merge: "Merge the Stack…"
        case .manage: "Manage the Stack…"
        case .sync: "Sync with GitHub"
        case .github: "Open on GitHub"
        }
    }

    var symbol: String {
        switch self {
        case .start: "plus"
        case .stacks: "square.stack.3d.up"
        case .next: "arrow.up"
        case .previous: "arrow.down"
        case .details: "info.circle"
        case .reviewed: "checkmark.seal"
        case .reviewer: "sparkles"
        case .merge: "arrow.triangle.merge"
        case .manage: "slider.horizontal.3"
        case .sync: "arrow.clockwise"
        case .github: "safari"
        }
    }

    /// The stack's rail has `main` at the bottom, so the next layer to read is the one above.
    var chord: Chord? {
        switch self {
        case .next: Chord("ArrowUp", meta: true, alt: true)
        case .previous: Chord("ArrowDown", meta: true, alt: true)
        default: nil
        }
    }
}

extension ReviewModel {
    /// Review on this hub's host, told which commit you were shown where it reads that.
    convenience init(hub: HubStore) {
        self.init(api: hub.api, hostTakesShown: { [weak hub] in hub?.state(host: nil)?.supports("reviewShownCommit") == true })
    }
}

extension SceneModel {
    /// Whether a Review menu item does something now: with no stack in the window, only the
    /// ones that open one.
    func allows(_ item: ReviewMenuItem) -> Bool {
        guard !modalShown, hub != nil else { return false }
        if item == .start || item == .stacks { return true }
        guard let hub, let shown = shownStack else { return false }
        let model = review(for: hub)
        switch item {
        case .start, .stacks, .reviewer, .merge, .manage: return true
        case .next: return model.neighbor(1) != nil
        case .previous: return model.neighbor(-1) != nil
        case .details: return !reviewAbout
        case .reviewed: return shown.layer.map(Self.canMarkReviewed) == true && model.canDecide && !model.loading.contains("approve")
        case .sync: return !model.loading.contains("sync")
        case .github: return shown.layer.flatMap { URL(string: $0.url) } != nil
        }
    }

    /// The page's own rule for offering Mark Reviewed: open, nothing waiting on a verdict or
    /// ready to merge, and not read yet.
    static func canMarkReviewed(_ layer: Layer) -> Bool {
        let confidence = LayerConfidence(layer: layer)
        return layer.state != "merged" && layer.state != "closed" && confidence.verdict == nil && !confidence.readyToMerge
            && confidence.review != .current && confidence.review != .rebasedSamePatch
    }

    /// Runs a Review menu item. `github` is the window's to open (`SceneRootController`).
    func perform(_ item: ReviewMenuItem) {
        guard allows(item), let hub else { return }
        let model = review(for: hub)
        switch item {
        case .start: startReview()
        case .stacks: openReview(ReviewRoute())
        case .next, .previous:
            guard let layer = model.neighbor(item == .next ? 1 : -1) else { return }
            reviewAbout = false
            Task { await model.select(layer.pr) }
        case .details: reviewAbout = true
        case .reviewed:
            guard let pr = model.layer?.pr else { return }
            Task {
                await model.markReviewed(true)
                if model.layer?.pr == pr, model.layer?.approved == true { toast("Marked #\(String(pr)) reviewed") }
            }
        case .reviewer: reviewAsked = .reviewer
        case .merge: reviewAsked = .merge
        case .manage: reviewAsked = .manage
        case .sync: Task { await model.refresh() }
        case .github: break
        }
    }
}
