#if !targetEnvironment(macCatalyst)
import SwiftUI

/// The iPad's sidebar, in the system's own parts: the split column's navigation bar with its toggle,
/// New Note, New Session and More, and a sidebar list on ah's ground. The Mac's is `SidebarView`.
struct PadSidebar: View {
    @Bindable var scene: SceneModel
    @Environment(\.theme) private var theme
    @Environment(\.displayScale) private var displayScale

    var body: some View {
        if let hub = scene.hub {
            SessionListView(scene: scene, hub: hub, selection: scene.workspace.focusedKey)
                .scrollContentBackground(.hidden)
                .safeAreaBar(edge: .top, spacing: 0) { search }
                .background(theme.background.ignoresSafeArea())
                // One line from the page.
                .overlay(alignment: .trailing) {
                    Rectangle().fill(theme.line).frame(width: 1 / displayScale).ignoresSafeArea().allowsHitTesting(false)
                }
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { bar(hub) }
                // The keyboard is for the panes; the sidebar keeps its height under it.
                .ignoresSafeArea(.keyboard)
        }
    }

    @ToolbarContentBuilder private func bar(_ hub: HubStore) -> some ToolbarContent {
        // The button that hides the sidebar is the split view's own, before this.
        ToolbarItem(placement: .topBarLeading) { AhWordmark() }.sharedBackgroundVisibility(.hidden)
        ToolbarItemGroup(placement: .topBarTrailing) {
            Button("New Note", systemImage: "note.text.badge.plus") { scene.perform("new-note") }
                .help(hint("New Note", "new-note"))
                .tint(.primary)
            Button("New Session", systemImage: "plus") { scene.perform("new-session") }
                .help(hint("New Session", "new-session"))
                .tint(.primary)
            MoreMenu(scene: scene, settings: true, host: hub.hostname)
                .labelStyle(.iconOnly)
                .tint(.primary)
        }
    }

    /// Opens the switcher: sessions, pages and commands by name.
    private var search: some View {
        Button { scene.perform("switcher") } label: {
            HStack(spacing: 8) {
                // Part of the button's name, not a control of its own: read out alone, it said
                // "Search" as if it opened the Search page.
                Image(systemName: "magnifyingglass").accessibilityHidden(true)
                Text("Search or jump to")
                Spacer(minLength: 4)
            }
            .font(.ah(.callout))
            .foregroundStyle(theme.muted)
            .padding(.horizontal, 12)
            .frame(minHeight: 44)
            .background(.fill.tertiary, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .ahHover()
        .help(hint("Search or Jump To", "switcher"))
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
    }

    private func hint(_ title: String, _ command: String) -> String {
        scene.app.keyBindings.hint(CommandID(rawValue: command)).map { "\(title) (\($0.formatted(mac: true)))" } ?? title
    }
}
#endif
