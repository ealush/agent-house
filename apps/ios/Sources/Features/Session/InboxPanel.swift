import SwiftUI

/// The Inbox beside a session (docs/spec/04-session.md, VIEW-21): what the others need, answered here, then the
/// Chiefs with their boxes, then the notices. What this session asks stands in its own conversation, and a Chief
/// that's open has no card. No list of sessions: the sidebar has that.
struct InboxPanel: View {
    let session: SessionModel
    let scene: SceneModel

    var body: some View {
        if let hub = scene.hub {
            #if targetEnvironment(macCatalyst)
            MacInbox(scene: scene, hub: hub, beside: session.key)
            #else
            PanelInbox(session: session, scene: scene, hub: hub)
            #endif
        }
    }
}

/// Nothing else waits: said in one line, with how many do in other Spaces.
struct NothingElse: View {
    let words: String?
    @Environment(\.theme) private var theme

    var body: some View {
        Text(words.map { "Nothing else needs you here. \($0)." } ?? "Nothing else needs you.")
            .font(.ah(.callout))
            .foregroundStyle(theme.muted)
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .accessibilityIdentifier("inbox-panel-quiet")
    }
}

#if !targetEnvironment(macCatalyst)
private struct PanelInbox: View {
    let session: SessionModel
    let scene: SceneModel
    let hub: HubStore
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var interruptions: InterruptionsModel?
    @State private var outside: OutsideAgentsModel?
    @State private var standing = InboxStanding()
    @State private var portal = SpacePortalModel()
    /// The Inbox's page keeps its own.
    @State private var page = SteadyPage()
    @State private var listEnd: CGFloat = 0

    var body: some View {
        let project = scene.shownInboxProject
        let waits = hub.needs(beside: session.key, in: project)
        let chiefs = page.drawn(hub.chiefs(beside: session.key, in: project, order: scene.app.preferences.sessionOrder), on: project, closed: hub.hidden)
        let agents = project == nil && hub.state(host: nil)?.supports("externalAgents") == true ? outside?.pending ?? [] : []
        let needs = NeedsYou.list(outside: agents, interrupted: interruptions == nil ? [] : waits.interrupted, asks: waits.asks, decisions: waits.decisions, reviews: waits.reviews).filter { page.still.lets($0.id) }
        let notices = waits.notices.flatMap { page.still.lets("notices") ? $0 : nil }
        ScrollViewReader { proxy in
            List {
                if needs.isEmpty {
                    Section {
                        NothingElse(words: project == nil ? nil : SpaceNeeds.elsewhere(hub.needs(beside: session.key, in: nil).count))
                            .listRowInsets(EdgeInsets()).listRowBackground(Color.clear).listRowSeparator(.hidden)
                    }
                } else {
                    NeedsYouSection(needs: needs, scene: scene, hub: hub, jobs: hub.decisions, interruptions: interruptions, outside: outside, standing: standing)
                        .environment(\.hostFiles, HostFiles(place: hub.api.place, load: { _ in nil }, avatar: { [api = hub.api] path in try? await api.send(api.request("GET", path)) }))
                }
                SpaceChiefCards(scene: scene, hub: hub, project: project, portal: portal, lists: chiefs, page: page, filtered: false)
                if let notices {
                    NoticesSection(notices: notices, model: hub.decisions) { uid in
                        hub.rows.first { $0.dto.uid == uid }.map { row in { scene.open(row.key) } }
                    }
                    .environment(\.overList, "notices")
                }
            }
            .modifier(FlatListStyle())
            .modifier(InboxLeaves(standing: standing))
            .standsStill(page.still, drawn: chiefs, over: needs.map(\.id) + (notices == nil ? [] : ["notices"]))
            .modifier(KeepsBoxInSight(page: page, end: listEnd, proxy: proxy))
            .listSectionSpacing(12)
            .contentMargins(.top, 4, for: .scrollContent)
            .onScrollGeometryChange(for: CGFloat.self) { $0.containerSize.height - $0.contentInsets.bottom } action: { _, end in listEnd = end }
        }
        .animation(reduceMotion ? nil : .snappy(duration: 0.35), value: needs.map(\.id))
        .scrollDismissesKeyboard(.immediately)
        .accessibilityIdentifier("inbox-panel")
        .onChange(of: project) { portal.reset() }
        .onAppear {
            if interruptions == nil { interruptions = InterruptionsModel(api: hub.api) { [weak hub] in hub?.refresh() } }
            if outside == nil { outside = OutsideAgentsModel(api: hub.api) }
            if hub.state(host: nil)?.supports("externalAgents") == true { Task { await outside?.load() } }
        }
    }
}
#endif
