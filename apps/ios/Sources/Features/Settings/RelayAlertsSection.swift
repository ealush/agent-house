import SwiftUI

/// Settings > Notifications: alerts while the app is closed, from a host that has a relay for them.
struct RelayAlertsSection: View {
    let host: String
    let offer: RelayOffer
    /// "Notify this device" is on, and this host isn't muted.
    let notified: Bool
    @Binding var on: Bool
    let state: RelayAlerts.State?
    let testing: Bool
    /// How the last test went.
    let tested: String?
    let test: () -> Void
    @Environment(\.theme.inRow) private var theme

    var body: some View {
        switch offer {
        case .none: EmptyView()
        case .developmentBuild:
            AhSection { Text(RelayWords.developmentBuild).foregroundStyle(theme.text2) }
        case .offered:
            AhSection {
                Toggle("Alerts while the app is closed", isOn: $on).disabled(!notified)
                if on, notified {
                    if let trouble = RelayWords.trouble(state) {
                        Label(trouble, systemImage: "exclamationmark.triangle").foregroundStyle(theme.limited)
                    } else {
                        Button(testing ? "Sending…" : "Send a Test Alert", systemImage: "bell.badge", action: test).disabled(testing || state != .on)
                    }
                    if let tested { Text(tested).font(.ah(.footnote)).foregroundStyle(theme.text2) }
                }
            } footer: {
                Text(RelayWords.sees(host))
            }
        }
    }
}
