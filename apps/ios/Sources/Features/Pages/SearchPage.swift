import SwiftUI

/// A phone's Search tab: every session and History, then what was said (`SearchResults`), as
/// the Inbox's search shows them on an iPad. Its field stands on the keyboard at the screen's
/// foot (`SearchTabController`), which writes what's typed to the scene's query; this page keeps
/// its model to it, narrowed to the Inbox's chosen Space.
struct SearchPage: View {
    @Bindable var scene: SceneModel
    /// The list touched: the field gives the keyboard back (SwiftUI's own dismissal
    /// on scroll knows only its own fields).
    var onScroll: () -> Void = {}
    @State private var search: SearchModel?
    @Environment(\.theme) private var theme

    var body: some View {
        Group {
            if let hub = scene.hub {
                if let search { SearchList(scene: scene, hub: hub, search: search, onScroll: onScroll) } else { Color.clear.onAppear { search = SearchModel(api: hub.api) } }
            } else {
                ProgressView()
            }
        }
        .scrollContentBackground(.hidden)
        .background(theme.page(cards: scene.standsOnCards).ignoresSafeArea())
    }
}

private struct SearchList: View {
    @Bindable var scene: SceneModel
    let hub: HubStore
    @Bindable var search: SearchModel
    let onScroll: () -> Void
    /// How far the window's own buttons, on an iPad, reach into the page: no bar keeps them off it.
    @State private var buttons: CGFloat = 0

    var body: some View {
        let project = scene.shownInboxProject
        // Only a phone's: an iPad's search is the Inbox's.
        let phone = scene.narrow
        List {
            // Its title in the page, as the Inbox's and Review's are, with no bar over it.
            AhSection { } header: {
                AhLargeTitle(title: "Search", tagline: project.map { $0.isOutside ? "\($0.title)." : "In \($0.title)." } ?? "", tab: ("search", scene)).textCase(nil)
                    .padding(.top, buttons)
            }
            SearchResults(scene: scene, model: search, project: project)
        }
        .modifier(FlatListStyle())
        .modifier(AsksAgain(scene: scene, model: search))
        .onGeometryChange(for: CGFloat.self) { page in
            UIDevice.current.userInterfaceIdiom == .pad ? max(0, page.containerCornerInsets.topLeading.height - page.safeAreaInsets.top) : 0
        } action: { buttons = $0 }
        .listSectionSpacing(scene.standsOnCards ? 0 : 12)
        .modifier(InboxCards(on: scene.standsOnCards))
        .scrollEdgeEffectStyle(.soft, for: .top)
        .onScrollPhaseChange { _, phase in if phase == .interacting { onScroll() } }
        .refreshable { await hub.resyncAndWait() }
        .onChange(of: search.query) { _, query in
            guard phone else { return }
            let term = hub.searchTerm(project)
            if query.project != term { search.query.project = term; return }
            if scene.search != query { scene.search = query }
            scene.scheduleSave()
            search.search()
        }
        .onChange(of: project, initial: true) { _, project in
            let term = hub.searchTerm(project)
            if search.query.project != term { search.query.project = term }
        }
        // What's typed in the field, a filter set elsewhere, or "See all results for …"
        // from the switcher.
        .onChange(of: scene.search, initial: true) { _, asked in
            if let asked, asked != search.query { search.query = asked }
        }
        // A window narrowed into the phone's layout: the search here, as the Inbox left it.
        .onChange(of: phone) { _, phone in
            guard phone else { return }
            if let saved = scene.search, saved != search.query { search.query = saved } else { search.search() }
        }
    }
}
