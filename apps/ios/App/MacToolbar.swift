#if targetEnvironment(macCatalyst)
import AppKit
import SwiftUI
import UIKit

/// A Mac window's one bar. The sidebar's button stands over the sidebar; past the divider, what the
/// window shows (`MacBarTitle`), then that page's own actions, and New last, the same on every page. The pages draw no header under it (a split's panes keep theirs: the bar can't
/// speak for four sessions at once). Gone while signed out, so Setup and Sign In stay uncluttered.
@MainActor
final class MacWindowToolbar: NSObject, NSToolbarDelegate {
    private enum ID {
        static let title = NSToolbarItem.Identifier("dev.ealush.ah.native.toolbar.title")
        static let sidebar = NSToolbarItem.Identifier("dev.ealush.ah.native.toolbar.sidebar")
        static let search = NSToolbarItem.Identifier("dev.ealush.ah.native.toolbar.search")
        static let create = NSToolbarItem.Identifier("dev.ealush.ah.native.toolbar.new")
        static let show = NSToolbarItem.Identifier("dev.ealush.ah.native.toolbar.show")
        static let space = NSToolbarItem.Identifier("dev.ealush.ah.native.toolbar.space")
        static let startReview = NSToolbarItem.Identifier("dev.ealush.ah.native.toolbar.startReview")
        static let view = NSToolbarItem.Identifier("dev.ealush.ah.native.toolbar.view")
        static let shield = NSToolbarItem.Identifier("dev.ealush.ah.native.toolbar.permissions")
        static let review = NSToolbarItem.Identifier("dev.ealush.ah.native.toolbar.review")
        static let panel = NSToolbarItem.Identifier("dev.ealush.ah.native.toolbar.panel")
        static let session = NSToolbarItem.Identifier("dev.ealush.ah.native.toolbar.session")
        static let preview = NSToolbarItem.Identifier("dev.ealush.ah.native.toolbar.notePreview")
        static let note = NSToolbarItem.Identifier("dev.ealush.ah.native.toolbar.note")
        static let send = NSToolbarItem.Identifier("dev.ealush.ah.native.toolbar.noteSend")
        static let cancel = NSToolbarItem.Identifier("dev.ealush.ah.native.toolbar.cancel")
        static let back = NSToolbarItem.Identifier("dev.ealush.ah.native.toolbar.back")
        static let sync = NSToolbarItem.Identifier("dev.ealush.ah.native.toolbar.reviewSync")
        static let reviewer = NSToolbarItem.Identifier("dev.ealush.ah.native.toolbar.reviewer")
        static let merge = NSToolbarItem.Identifier("dev.ealush.ah.native.toolbar.reviewMerge")
        static let manage = NSToolbarItem.Identifier("dev.ealush.ah.native.toolbar.reviewManage")
        static let all = [back, sync, reviewer, merge, manage, preview, note, cancel, title, sidebar, search, create, show, space, startReview, view, shield, review, panel, session]
    }

    private weak var scene: SceneModel?
    private weak var windowScene: UIWindowScene?
    let toolbar: NSToolbar
    private let title: UIViewController
    private let room: BarTitleRoom
    /// The items made so far, by what they are: kept, so a page left and come back to has its own.
    private var made: [NSToolbarItem.Identifier: NSToolbarItem] = [:]
    /// What each menu last said: set again only when that changes, so an open menu stays put while
    /// the host's state ticks.
    private var said: [NSToolbarItem.Identifier: [String]] = [:]

    private var symbols: [NSToolbarItem.Identifier: String] = [:]

    init(windowScene: UIWindowScene, root: SceneRootController) {
        let scene = root.scene
        self.windowScene = windowScene
        self.scene = scene
        self.toolbar = NSToolbar(identifier: "dev.ealush.ah.native.window.toolbar")
        room = BarTitleRoom()
        let title = root.host(MacBarTitle(scene: scene, room: room))
        title.view.backgroundColor = .clear
        title.sizingOptions = .intrinsicContentSize
        // Nothing here clears a title bar: it is in one.
        title.safeAreaRegions = []
        self.title = title
        super.init()
        toolbar.delegate = self
        toolbar.displayMode = .iconOnly
        toolbar.allowsUserCustomization = false
        toolbar.autosavesConfiguration = false
        if let titlebar = windowScene.titlebar {
            titlebar.toolbarStyle = .unified
            titlebar.separatorStyle = .none
            // The bar draws its own; the window's name is for the Window menu and Mission Control.
            titlebar.titleVisibility = .hidden
        }
        follow()
    }

    /// Keeps the bar on what the window shows.
    private func follow() {
        withObservationTracking {
            sync()
        } onChange: { [weak self] in
            Task { @MainActor in self?.follow() }
        }
    }

    // MARK: What it holds

    /// The one session the window shows, whose header this bar is (none in a split).
    private func shownSession(_ scene: SceneModel) -> SessionModel? {
        guard scene.workspace.layout == nil, case .session(let key) = scene.route, key != SceneModel.newSessionKey, !NoteKey.isNote(key) else { return nil }
        return scene.session(key)
    }

    /// The one note the window shows.
    private func shownNote(_ scene: SceneModel) -> String? {
        guard scene.workspace.layout == nil, case .session(let key) = scene.route, NoteKey.isNote(key), let id = NoteKey.id(scene.notes.current(key)) else { return nil }
        return scene.notes.summary(id) == nil ? nil : id
    }

    private func sync() {
        guard let scene, let titlebar = windowScene?.titlebar else { return }
        let signedIn = scene.account?.status == .signedIn
        let wanted: NSToolbar? = signedIn ? toolbar : nil
        if titlebar.toolbar !== wanted { titlebar.toolbar = wanted }
        guard signedIn else { return }

        var ids: [NSToolbarItem.Identifier] = [.flexibleSpace, ID.sidebar, .primarySidebarTrackingSeparatorItemIdentifier]
        // A split's panes each say their own.
        if scene.workspace.layout == nil {
            if case .review(let target) = scene.route, target.stack != nil { ids.append(ID.back) }
            ids.append(ID.title)
        }
        ids.append(.flexibleSpace)
        // The sidebar has the search field; without it, the way there is here.
        let search = scene.workspace.sidebarVisible || scene.searchShown ? [] : [ID.search, .space]
        if let session = shownSession(scene) {
            if session.isLive && session.hasGUI && !session.isShell { ids += [ID.view, .space] }
            if session.isLive, !session.isShell, session.launch.warning != nil { ids.append(ID.shield) }
            if reviewLabel(session, scene) != nil { ids.append(ID.review) }
            if !panels(session).isEmpty { ids.append(ID.panel) }
            ids += [ID.session, .space]
        } else if shownNote(scene) != nil {
            ids += [ID.send, .space, ID.preview, ID.note, .space]
        } else if scene.workspace.layout == nil {
            switch scene.route {
            case .inbox:
                if scene.shownInboxProject.map({ !$0.isOutside }) == true { ids.append(ID.space) }
                ids += [ID.show, .space]
            case .review(let target) where target.stack == nil:
                ids += [ID.startReview, .space]
            case .review:
                if scene.shownStack != nil { ids += [ID.sync, ID.reviewer, ID.merge, ID.manage, .space] }
            case .session(SceneModel.newSessionKey):
                ids += [ID.cancel, .space]
            default: break
            }
        }
        ids += search + [ID.create]
        let wide = MacBarRoom.title(page: scene.pageWidth, sidebar: scene.workspace.sidebarVisible, beside: ids.compactMap(beside))
        if room.width != wide { room.width = wide }
        if toolbar.itemIdentifiers != ids { toolbar.itemIdentifiers = ids }
        for id in ids { refresh(id, scene) }
    }

    /// What an item takes from the title's room; nil for what's over the sidebar, and the title itself.
    private func beside(_ id: NSToolbarItem.Identifier) -> MacBarRoom.Item? {
        switch id {
        case ID.title, ID.sidebar, .flexibleSpace, .primarySidebarTrackingSeparatorItemIdentifier: nil
        case .space: .space
        case ID.view: .choice
        case ID.startReview: .word(112)
        case ID.cancel, ID.send: .word(66)
        default: .button
        }
    }

    /// An item's words, state and menu, as they are now.
    private func refresh(_ id: NSToolbarItem.Identifier, _ scene: SceneModel) {
        guard let item = made[id] else { return }
        let session = shownSession(scene)
        switch id {
        case ID.sidebar:
            item.toolTip = tip(scene.workspace.sidebarVisible ? "Hide Sidebar" : "Show Sidebar", "toggle-sidebar")
        case ID.show where scene.searchShown:
            let narrowed = scene.searchModel?.filtered == true || scene.shownInboxProject != nil
            set(item, symbol: narrowed ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease")
            item.toolTip = "Filter the Search"
            menu(id, searchMenu(scene))
        case ID.show:
            item.toolTip = "Choose What the Inbox Shows"
            // Filled while it narrows the Inbox: what's missing is on purpose.
            set(item, symbol: scene.shownInboxProject == nil && (scene.inboxShowsNotes || scene.inboxPage.pick == nil) ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill")
            menu(id, showMenu(scene))
        case ID.space:
            if let hub = scene.hub, let project = scene.shownInboxProject { menu(id, spaceMenu(scene, hub, project)) }
        case ID.view:
            guard let group = item as? NSToolbarItemGroup, let session else { return }
            let index = session.surface == .gui ? 0 : 1
            if group.selectedIndex != index { group.selectedIndex = index }
        case ID.shield:
            guard let session else { return }
            item.toolTip = session.launch.warning
            menu(id, permissionMenu(session, scene))
        case ID.review:
            guard let session, let label = reviewLabel(session, scene) else { return }
            item.toolTip = tip(label, "open-in-review")
            item.isEnabled = scene.openingReviewForSession != session.ref
        case ID.panel:
            guard let session else { return }
            item.toolTip = tip(session.panel == nil ? "Show Side Panel" : "Hide Side Panel", "toggle-panel")
        case ID.preview:
            let on = shownNote(scene).flatMap { scene.notes.document($0)?.preview } == true
            set(item, symbol: on ? "pencil" : "eye")
            item.toolTip = tip(on ? "Edit" : "Preview", "note-preview")
        case ID.note:
            guard let note = shownNote(scene) else { return }
            menu(id, UIMenu(children: NoteActions.menu(scene: scene, id: note, open: true)))
        case ID.send:
            guard let note = shownNote(scene) else { return }
            item.isEnabled = NoteActions.ready(scene: scene, id: note)
            item.toolTip = item.isEnabled ? "Send to an Agent" : "Waiting for What’s Still Coming In"
        case ID.sync:
            guard let hub = scene.hub else { return }
            let syncing = scene.review(for: hub).loading.contains("sync")
            item.isEnabled = !syncing
            item.toolTip = syncing ? "Syncing with GitHub" : "Sync with GitHub"
        case ID.session:
            guard let session else { return }
            menu(id, sessionMenu(session, scene))
        default: break
        }
    }

    private func set(_ item: NSToolbarItem, symbol: String) {
        guard symbols[item.itemIdentifier] != symbol else { return }
        symbols[item.itemIdentifier] = symbol
        item.image = Self.glyph(symbol)
    }

    /// "Side Panel (⌥⌘I)": an action's keys are in its tooltip, not on the button.
    private func tip(_ title: String, _ command: CommandID) -> String {
        scene?.app.keyBindings.hint(command).map { "\(title) (\($0.formatted(mac: true)))" } ?? title
    }

    private func menu(_ id: NSToolbarItem.Identifier, _ menu: UIMenu) {
        guard let item = made[id] as? NSMenuToolbarItem else { return }
        let words = Self.words(menu)
        guard said[id] != words else { return }
        said[id] = words
        item.itemMenu = menu
    }

    /// Everything a menu shows, to tell a changed one.
    private static func words(_ element: UIMenuElement) -> [String] {
        var out = [element.title, element.subtitle ?? ""]
        if let action = element as? UIAction { out.append("\(action.state.rawValue) \(action.attributes.rawValue)") }
        if let menu = element as? UIMenu { out += menu.children.flatMap(words) }
        return out
    }

    // MARK: Menus

    private func section(_ title: String = "", _ children: [UIMenuElement], single: Bool = false) -> UIMenu {
        UIMenu(title: title, options: single ? [.displayInline, .singleSelection] : .displayInline, children: children)
    }

    private func command(_ id: CommandID, _ title: String? = nil) -> UIAction? {
        guard let scene, scene.isAvailable(id) else { return nil }
        return UIAction(title: title ?? CommandCatalog.label(id), image: UIImage(systemName: CommandCatalog.icon(id))) { [weak scene] _ in scene?.perform(id) }
    }

    /// New's arrow: whatever else starts here. The button itself is New Session.
    private func section(children: [UIAction?]) -> UIMenu { section("", children.compactMap { $0 }) }

    /// What the Inbox shows, and how it's grouped.
    private func showMenu(_ scene: SceneModel) -> UIMenu {
        guard let hub = scene.hub else { return UIMenu() }
        let menu = hub.inboxMenu
        let shown = scene.shownInboxProject
        // How many need you there: with the sidebar hidden, nothing else says so.
        let needs = hub.needs, needing = needs.counts
        func choice(_ title: String, _ symbol: String, _ project: InboxProject?) -> UIAction {
            UIAction(title: title, subtitle: SpaceNeeds.words(project.map { needing[$0] ?? 0 } ?? needs.count), image: UIImage(systemName: symbol), state: shown == project ? .on : .off) { [weak scene] _ in scene?.inboxProject = project }
        }
        let name = { (project: InboxProject) in hub.multiHost ? "\(project.name) — \(project.host)" : project.name }
        func list(_ title: String, _ symbol: String, notes: Bool) -> UIAction {
            UIAction(title: title, image: UIImage(systemName: symbol), state: scene.inboxShowsNotes == notes ? .on : .off) { [weak scene] _ in scene?.inboxShowsNotes = notes }
        }
        var parts: [UIMenu] = [section("", [list("Sessions", "rectangle.stack", notes: false), list("Notes", "note.text", notes: true)], single: true)]
        if !scene.inboxShowsNotes, let filter = filterMenu(scene, hub) { parts.append(filter) }
        parts += [
            section("", [choice("Everywhere", "tray.full", nil)]),
        ]
        if !menu.spaces.isEmpty { parts.append(section("Spaces", menu.spaces.map { choice(name($0), "square.stack.3d.up", $0) })) }
        if !menu.projects.isEmpty { parts.append(section("Projects", menu.projects.map { choice(name($0), "folder", $0) })) }
        if menu.outside { parts.append(section("", [choice(InboxProject.outsideTitle, "tray", .outside)])) }
        let grouping = scene.app.preferences.inboxGrouping
        func group(_ title: String, _ value: DevicePreferences.InboxGrouping) -> UIAction {
            UIAction(title: title, state: grouping == value ? .on : .off) { [weak scene] _ in scene?.app.preferences.inboxGrouping = value }
        }
        parts.append(section("Group By", [group("Status", .status), group(hub.multiHost ? "Host" : "Space", .project)], single: true))
        return UIMenu(children: parts)
    }

    /// The page's filter (`FilterButton` on the other devices): by how the sessions stand.
    private func filterMenu(_ scene: SceneModel, _ hub: HubStore) -> UIMenu? {
        let page = scene.inboxPage
        let now = { [weak scene] in scene.map { hub.inbox(narrow: false, project: $0.shownInboxProject, order: $0.app.preferences.sessionOrder, older: page.older) } }
        guard let sections = now(), !sections.everyone.isEmpty else { return nil }
        let picked = page.pick?.standing
        func show(_ title: String, _ standing: Standing?, none: Bool = false) -> UIAction {
            UIAction(title: title, attributes: none && picked != standing ? .disabled : [], state: picked == standing ? .on : .off) { _ in
                if let sections = now() { page.choose(standing, of: sections) }
            }
        }
        return section("Filter Sessions", [show("All", nil)] + sections.counts.map { show("\($0.standing.title) \($0.count)", $0.standing, none: $0.count == 0) }, single: true)
    }

    /// What narrows the search: each filter a step further, what it's set to under its name. What's
    /// changed stands over the results too.
    private func searchMenu(_ scene: SceneModel) -> UIMenu {
        guard let hub = scene.hub, let model = scene.searchModel else { return UIMenu() }
        func pick(_ title: String, _ on: Bool, stays: Bool = false, _ run: @escaping () -> Void) -> UIAction {
            UIAction(title: title, attributes: stays ? .keepsMenuPresented : [], state: on ? .on : .off) { _ in run() }
        }
        func filter(_ title: String, _ symbol: String, _ now: String?, _ choices: [UIMenuElement]) -> UIMenu {
            let menu = UIMenu(title: title, image: UIImage(systemName: symbol), children: choices)
            menu.subtitle = now
            return menu
        }
        let since = SearchSince(from: model.query.from)
        var filters = [
            filter("Status", "circle.lefthalf.filled", model.statuses.isEmpty ? nil : SessionStatusFilter.label(model.statuses),
                   [section("", [pick("Any Status", model.statuses.isEmpty) { model.statuses = [] }]),
                    section("", SessionStatusFilter.allCases.map { status in
                        pick(status.label, model.statuses.contains(status), stays: true) { if model.statuses.remove(status) == nil { model.statuses.insert(status) } }
                    })]),
            filter("Look In", "text.magnifyingglass", model.query.scope == nil ? nil : model.query.scope == "chats" ? "Side chats" : "Transcripts",
                   [("Everything", "all"), ("Transcripts", "transcripts"), ("Side Chats", "chats")].map { title, scope in pick(title, model.query.scopeOrAll == scope) { model.query.scopeOrAll = scope } }),
            filter("Said By", "person.2", model.query.role == nil ? nil : model.query.role == "user" ? "You" : "The agent",
                   [("Anyone", String?.none), ("You", "user"), ("The Agent", "assistant")].map { title, role in pick(title, model.query.role == role) { model.query.role = role } }),
            filter("When", "calendar", since == .any ? nil : since.label, SearchSince.allCases.map { when in pick(when.label, since == when) { model.query.from = when.from } }),
        ]
        if hub.multiHost {
            filters.append(filter("Host", "server.rack", model.query.host, [pick("Every Host", model.query.host == nil) { model.query.host = nil }] + hub.hosts.map { host in
                pick(host.name, model.query.host == host.name) { model.query.host = host.name }
            }))
        }
        let places = hub.inboxMenu, shown = scene.shownInboxProject
        func place(_ project: InboxProject) -> UIAction {
            pick(hub.multiHost && !project.isOutside ? "\(project.name) — \(project.host)" : project.title, shown == project) { [weak scene] in scene?.inboxProject = project }
        }
        filters.append(filter("Space or Project", "square.stack.3d.up", shown?.title, [
            section("", [pick("Everywhere", shown == nil) { [weak scene] in scene?.inboxProject = nil }]),
            section("", (places.spaces + places.projects + (places.outside ? [.outside] : [])).map(place)),
        ]))
        guard model.filtered || shown != nil else { return UIMenu(children: filters) }
        return UIMenu(children: [section("", filters), section("", [UIAction(title: "Clear Filters", image: UIImage(systemName: "xmark")) { [weak scene] _ in
            model.clearFilters()
            scene?.inboxProject = nil
        }])])
    }

    /// The shown Space's tools, as the phone's bar has them (`SpaceMenu`).
    private func spaceMenu(_ scene: SceneModel, _ hub: HubStore, _ project: InboxProject) -> UIMenu {
        let entries = SpaceMenu(scene: scene, hub: hub, project: project).entries
        return UIMenu(title: project.name, children: entries.map { group in
            section("", group.map { entry in UIAction(title: entry.title, image: UIImage(systemName: entry.symbol)) { _ in entry.run() } })
        })
    }

    private func permissionMenu(_ session: SessionModel, _ scene: SceneModel) -> UIMenu {
        let launch = session.launch
        let modes = (launch.preset?.modes ?? []).map { mode in
            UIAction(title: mode.name, subtitle: mode.description, state: mode.id == launch.mode?.id ? .on : .off) { [weak session, weak scene] _ in
                guard let session, let scene, mode.id != session.launch.mode?.id else { return }
                scene.applyPlan(session.planMode(mode.id), to: session)
            }
        }
        return UIMenu(children: [
            section(launch.warning ?? "", modes, single: true),
            section("", [UIAction(title: launch.footer(.mode), attributes: .disabled) { _ in }]),
        ])
    }

    private func panels(_ session: SessionModel) -> [SceneSnapshot.Panel] {
        SceneSnapshot.Panel.allCases.filter { $0.applies(to: session) }
    }

    /// The session's actions; where it is and who manages it, which its header's chips said; and
    /// the window's panes.
    private func sessionMenu(_ session: SessionModel, _ scene: SceneModel) -> UIMenu {
        let sections = SessionAction.sections(session, scene)
        func entry(_ action: SessionAction) -> UIAction {
            UIAction(title: action.title, subtitle: action.subtitle, image: TerminalGlyph.menuImage(action.symbol, active: action.active), attributes: action.destructive ? .destructive : []) { _ in action.run() }
        }
        var place: [UIMenuElement] = []
        if let row = session.row {
            if let space = row.spaceName {
                place.append(UIAction(title: "Show \(space)", image: UIImage(systemName: "square.stack.3d.up")) { [weak scene] _ in scene?.openSpace(InboxProject(host: row.host, name: space)) })
            }
            if let manager = row.dto.supervision?.managedBy.flatMap({ uid in scene.hub?.rows.first { $0.host == row.host && $0.uid == uid } }) {
                place.append(UIAction(title: "Open “\(manager.title)”", subtitle: "Its Chief of Staff", image: UIImage(systemName: "crown")) { [weak scene] _ in scene?.open(manager.key) })
            }
        }
        if let window = command("open-in-new-window") { place.append(window) }
        if !session.otherDevices.isEmpty {
            place.append(UIAction(title: "Also Open on \(session.otherDevices.joined(separator: ", "))", attributes: .disabled) { _ in })
        }
        // About ten at the first level: what's used most, and the rest one step further by name.
        var parts = sections.map { actions in section("", actions.filter { $0.step == nil }.map(entry)) }
        var further: [UIMenuElement] = SessionAction.Step.allCases.compactMap { step in
            let inside = sections.joined().filter { $0.step == step }.map(entry) + (step == .open ? place : [])
            return inside.isEmpty ? nil : UIMenu(title: step.rawValue, image: UIImage(systemName: step.symbol), children: inside)
        }
        let splits = ["split-right", "split-below", "split-left", "split-above", "open-in-pane"].compactMap { command(CommandID(rawValue: $0)) }
        if !splits.isEmpty { further.insert(UIMenu(title: "Split", image: UIImage(systemName: "rectangle.split.2x1"), children: splits), at: max(0, further.count - 1)) }
        // Terminate stays last, on its own; an ended session has none.
        let ends = sections.last?.contains(where: \.destructive) == true
        parts.insert(section("", further), at: ends ? parts.count - 1 : parts.count)
        parts.removeAll { $0.children.isEmpty }
        return UIMenu(children: parts)
    }

    /// What the review button would do for this session; nil without a branch to review.
    private func reviewLabel(_ session: SessionModel, _ scene: SceneModel) -> String? {
        guard let row = session.row else { return nil }
        if row.isLocal, let match = scene.hub?.reviewLink(for: session.ref, branch: row.dto.branch, project: row.dto.project) {
            return "\(match.label): \(match.stackTitle)"
        }
        return row.dto.branch != nil && scene.reviewable(session) ? "Review This Branch" : nil
    }

    // MARK: NSToolbarDelegate

    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        [.flexibleSpace, ID.sidebar, .primarySidebarTrackingSeparatorItemIdentifier, .flexibleSpace, ID.create]
    }

    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        ID.all + [.flexibleSpace, .space, .primarySidebarTrackingSeparatorItemIdentifier]
    }

    func toolbar(_ toolbar: NSToolbar, itemForItemIdentifier id: NSToolbarItem.Identifier, willBeInsertedIntoToolbar flag: Bool) -> NSToolbarItem? {
        if let item = made[id] { return item }
        let item: NSToolbarItem
        switch id {
        case ID.title:
            item = NSUIViewToolbarItem(itemIdentifier: id, uiView: title.view)
            item.label = "Title"
            item.isBordered = false
            item.visibilityPriority = .high
        case ID.sidebar:
            item = button(id, "Sidebar", "sidebar.left", #selector(toggleSidebar))
        case ID.search:
            item = button(id, "Search", "magnifyingglass", #selector(openSwitcher))
            item.toolTip = tip("Search or Jump", "switcher")
        case ID.create:
            item = button(id, "New Session", "plus", #selector(newSession))
            item.toolTip = tip("New Session", "new-session")
            // The last to go when the window is narrow.
            item.visibilityPriority = .high
        case ID.show:
            item = menuButton(id, "Show", "line.3.horizontal.decrease")
            item.toolTip = "Choose What the Inbox Shows"
        case ID.space:
            item = menuButton(id, "Space", "square.stack.3d.up")
            item.toolTip = "This Space’s Files, Context and Settings"
        case ID.startReview:
            item = button(id, "Start a Review", nil, #selector(startReview))
            item.title = "Start a Review"
            item.toolTip = "Start a Review"
        case ID.back:
            item = button(id, "All Reviews", "chevron.left", #selector(allReviews))
            item.toolTip = "All Reviews"
        case ID.sync:
            item = button(id, "Sync", "arrow.clockwise", #selector(syncReview))
        case ID.reviewer:
            item = button(id, "Reviewer", "sparkles", #selector(askReviewer))
            item.toolTip = "Ask the Reviewer About the Stack"
        case ID.merge:
            item = button(id, "Merge", "arrow.triangle.merge", #selector(mergeStack))
            item.toolTip = "Merge the Stack"
        case ID.manage:
            item = button(id, "Manage", "slider.horizontal.3", #selector(manageStack))
            item.toolTip = "Manage the Stack"
        case ID.view:
            let images = ["text.bubble", "terminal"].compactMap { UIImage(systemName: $0) }
            let group = NSToolbarItemGroup(itemIdentifier: id, images: images, selectionMode: .selectOne, labels: ["Messages", "Terminal"], target: self, action: #selector(pickView(_:)))
            group.label = "View"
            group.toolTip = tip("Messages or Terminal", "toggle-view")
            item = group
        case ID.shield:
            item = menuButton(id, "Permissions", nil)
            item.image = UIImage(systemName: "exclamationmark.shield.fill")?.withTintColor(.systemRed, renderingMode: .alwaysOriginal)
        case ID.review:
            item = button(id, "Review", "square.stack.3d.up", #selector(openReview))
        case ID.panel:
            item = button(id, "Side Panel", "sidebar.right", #selector(togglePanel))
        case ID.preview:
            item = button(id, "Preview", nil, #selector(togglePreview))
        case ID.send:
            item = button(id, "Send", nil, #selector(sendNote))
            item.title = "Send"
            item.visibilityPriority = .high
        case ID.note:
            item = menuButton(id, "Note", "ellipsis")
            item.toolTip = "Note Menu"
            item.visibilityPriority = .high
        case ID.cancel:
            item = button(id, "Cancel", nil, #selector(leaveNewSession))
            item.title = "Cancel"
            item.toolTip = "Leave Without Starting a Session"
        case ID.session:
            item = menuButton(id, "Session", "ellipsis")
            item.toolTip = tip("Session Menu", "session-menu")
            item.visibilityPriority = .high
        default:
            return nil
        }
        // Whether it's enabled is ours to say: left to itself, the bar enabled Side Panel on the Inbox.
        item.autovalidates = false
        made[id] = item
        if let scene { refresh(id, scene) }
        return item
    }

    private func button(_ id: NSToolbarItem.Identifier, _ label: String, _ symbol: String?, _ action: Selector) -> NSToolbarItem {
        let item = NSToolbarItem(itemIdentifier: id)
        item.label = label
        item.image = symbol.flatMap(Self.glyph)
        // Symbols on the bar itself, as Finder's and Mail's were: no capsule round each.
        item.isBordered = symbol == nil
        item.target = self
        item.action = action
        return item
    }

    /// A button that is its menu.
    private func menuButton(_ id: NSToolbarItem.Identifier, _ label: String, _ symbol: String?) -> NSMenuToolbarItem {
        let item = NSMenuToolbarItem(itemIdentifier: id)
        item.label = label
        item.image = symbol.flatMap(Self.glyph)
        item.isBordered = false
        item.showsIndicator = false
        item.itemMenu = UIMenu()
        return item
    }

    /// A symbol centered on one canvas, so a wide one, a tall one and three dots all stand on one
    /// line at one weight.
    private static func glyph(_ name: String) -> UIImage? {
        guard let symbol = UIImage(systemName: name, withConfiguration: UIImage.SymbolConfiguration(pointSize: 13, weight: .regular)) else { return nil }
        let canvas = CGSize(width: 22, height: 20)
        return UIGraphicsImageRenderer(size: canvas).image { _ in
            symbol.draw(at: CGPoint(x: (canvas.width - symbol.size.width) / 2, y: (canvas.height - symbol.size.height) / 2))
        }.withRenderingMode(.alwaysTemplate)
    }

    // MARK: Actions

    @objc private func toggleSidebar() { scene?.perform("toggle-sidebar") }
    @objc private func openSwitcher() { scene?.perform("switcher") }
    @objc private func newSession() { scene?.perform("new-session") }
    @objc private func togglePanel() { scene?.perform("toggle-panel") }
    @objc private func togglePreview() { scene?.perform("note-preview") }
    @objc private func sendNote() { scene?.perform("note-send") }
    @objc private func leaveNewSession() { scene?.closeSession() }
    @objc private func startReview() { scene?.startReview() }
    @objc private func allReviews() { scene?.openReview(ReviewRoute()) }
    @objc private func askReviewer() { scene?.reviewAsked = .reviewer }
    @objc private func mergeStack() { scene?.reviewAsked = .merge }
    @objc private func manageStack() { scene?.reviewAsked = .manage }
    @objc private func syncReview() {
        guard let scene, let hub = scene.hub else { return }
        Task { await scene.review(for: hub).refresh() }
    }

    @objc private func pickView(_ sender: NSToolbarItemGroup) {
        guard let scene, let session = shownSession(scene) else { return }
        scene.setSurface(sender.selectedIndex == 0 ? .gui : .terminal, for: session.key)
    }

    @objc private func openReview() {
        guard let scene, let session = shownSession(scene) else { return }
        let branch = session.row?.dto.branch, project = session.row?.dto.project ?? session.history?.dto.project
        Task {
            let opened = await scene.openReview(forSession: session.ref, branch: branch, project: project)
            if !opened { session.panel = .stack }
        }
    }
}

/// The room the bar's buttons leave its title (`MacBarRoom`).
@MainActor @Observable
private final class BarTitleRoom {
    var width: CGFloat = 460
}

/// What the window shows, in its bar. A page: its name with the brand's full stop. A session: its
/// agent, its name with its state right after it, and one quiet line saying where it is.
private struct MacBarTitle: View {
    let scene: SceneModel
    let room: BarTitleRoom
    @Environment(\.theme) private var theme

    var body: some View {
        Group {
            if case .session(let key) = scene.route, key != SceneModel.newSessionKey, !NoteKey.isNote(key), let session = scene.session(key) {
                HStack(spacing: MacSpace.s) {
                    AgentMark(agent: session.row.map { $0.dto.agent } ?? (session.isShell ? nil : session.history?.dto.harness), size: 18, bare: true)
                    VStack(alignment: .leading, spacing: 0) {
                        HStack(spacing: 6) {
                            Text(session.title).font(.ah(.body).weight(.semibold)).foregroundStyle(theme.text)
                            state(session)
                        }
                        MacPlace(parts: scene.windowPlace)
                    }
                    .truncationMode(.middle)
                }
            } else if case .session(let key) = scene.route, let id = NoteKey.id(scene.notes.current(key)), let note = scene.notes.summary(id) {
                VStack(alignment: .leading, spacing: 0) {
                    Text(note.title).font(.ah(.body).weight(.semibold)).foregroundStyle(theme.text)
                    Text(context(note)).font(.ah(.caption)).foregroundStyle(note.sync == .conflict ? theme.danger : theme.muted)
                }
            } else if let shown = scene.shownStack {
                VStack(alignment: .leading, spacing: 0) {
                    Text(scene.windowTitle).font(.ah(.body).weight(.semibold)).foregroundStyle(theme.text)
                    Text(shown.layer.map { "#\(String($0.pr)) · \($0.headRef) → \($0.baseRef) · \($0.author)" } ?? "\(shown.stack.repo) → \(shown.stack.trunk)")
                        .font(.ah(.caption)).foregroundStyle(theme.muted)
                }
                .truncationMode(.middle)
            } else if scene.route == .inbox, let filter = scene.inboxFilter {
                // The name gives way, never the filter's word.
                HStack(alignment: .firstTextBaseline, spacing: 0) {
                    Text(scene.shownInboxProject?.title ?? "Inbox").font(.ah(.title3).weight(.bold)).foregroundStyle(theme.text)
                    Text(" · \(filter.title)").font(.ah(.title3).weight(.medium)).foregroundStyle(theme.text2).fixedSize()
                }
            } else {
                (Text(scene.windowTitle).foregroundStyle(theme.text) + Text(".").foregroundStyle(theme.brand))
                    .font(.ah(.title3).weight(.bold))
            }
        }
        .lineLimit(1)
        .frame(maxWidth: room.width, alignment: .leading)
        // 20 pt from the divider, with the bar's own inset.
        .padding(.leading, MacSpace.m)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    /// Where a note is kept; how it syncs only when that's news.
    private func context(_ note: NotesModel.Summary) -> String {
        let went = scene.noteWentTo(note.wentTo).map { $0.key == nil ? "Went to \($0.title)" : "In \($0.title)" }
        return [NoteScreen.savedWords(note), note.sync == .synced ? nil : NoteScreen.syncWords(note, scene: scene), went].compactMap { $0 }.joined(separator: " · ")
    }

    /// Nothing while it's idle: the absence says it.
    @ViewBuilder private func state(_ session: SessionModel) -> some View {
        if let note = scene.connectionNote(session.key) {
            Text(note).font(.ah(.caption).weight(.medium)).foregroundStyle(theme.danger)
        } else if let row = session.row, !(row.word == .needsYou && session.requestShown) {
            MacStatusMark(row: row, words: true)
        }
    }
}
#endif
