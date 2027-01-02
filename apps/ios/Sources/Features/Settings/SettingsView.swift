import SwiftUI
import UIKit

/// Settings: the sections of the web's Settings and Voice, plus this device's accounts. A split on
/// iPad, a push list on iPhone.
struct SettingsView: View {
    let scene: SceneModel
    @State var section: SettingsSection?
    /// The Mac's Settings window is named after the section it shows.
    var named: (SettingsSection?) -> Void = { _ in }
    @Environment(\.dismiss) private var dismiss
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.settingsWindow) private var windowed

    var body: some View {
        NavigationSplitView {
            List(selection: $section) {
                AhSection("This device") {
                    NavigationLink(value: SettingsSection.security) { SettingsRowLabel(section: .security, title: SettingsSection.security.title) }
                        .macContextMenu { LinkButtons(place: Place(.settings(nil)), scene: scene) }
                }
                .ahRow(sizeClass == .compact)
                AhSection("Agent House") {
                    ForEach(SettingsSection.allCases.filter { $0 != .security && $0.offered(on: scene.hub) }, id: \.self) { s in
                        NavigationLink(value: s) { SettingsRowLabel(section: s, title: s.title) }
                            .contextMenu { LinkButtons(place: Place(.settings(s.rawValue)), scene: scene) }
                    }
                }
                .ahRow(sizeClass == .compact)
            }
            .settingsListGround(sizeClass == .compact)
            .macSettingsSidebar(windowed)
            .navigationTitle("Settings")
            .toolbar { if !windowed { ToolbarItem(placement: .ahClose) { Button(role: .close) { dismiss() }.keyboardShortcut(.cancelAction).tint(.primary) }.macFlat() } }
        } detail: {
            NavigationStack {
                if let section, let account = scene.account {
                    SettingsDetail(section: section, scene: scene, account: account)
                } else if scene.account == nil {
                    EmptyState(symbol: "server.rack", title: "No Host Yet", message: "Add a host to manage its settings.")
                } else {
                    EmptyState(symbol: "gearshape", title: "Pick a Section", message: "")
                }
            }
        }
        .onAppear { if section == nil && sizeClass == .regular { section = .security } }
        .onChange(of: section, initial: true) { _, section in named(section) }
    }
}

private extension View {
    /// A phone's Settings list is a page on the ground; an iPad's stays the sidebar's glass.
    @ViewBuilder func settingsListGround(_ on: Bool) -> some View {
        if on { ahFormGround() } else { self }
    }

    /// The sections on a Mac: a Mac's sidebar rows (28 pt, as System Settings' are), and in the
    /// Settings window no button to fold the sidebar away, which a settings window never does.
    @ViewBuilder func macSettingsSidebar(_ windowed: Bool) -> some View {
        #if targetEnvironment(macCatalyst)
        let dense = environment(\.defaultMinListRowHeight, 28)
        if windowed {
            // The window's own bar says where you are, and nothing under it says it again.
            dense.toolbar(removing: .sidebarToggle).toolbar(.hidden, for: .navigationBar)
                .navigationSplitViewColumnWidth(216)
                .scrollContentBackground(.hidden).modifier(SettingsSidebarGround())
        } else {
            dense
        }
        #else
        self
        #endif
    }
}

/// The sections stand on the ground the main window's sidebar does.
private struct SettingsSidebarGround: ViewModifier {
    @Environment(\.theme) private var theme
    func body(content: Content) -> some View { content.background(theme.background.ignoresSafeArea()) }
}

/// A section in Settings' list, as iOS Settings draws one: its symbol white on a colored
/// tile, and its name. What's in it is a hint for VoiceOver.
private struct SettingsRowLabel: View {
    let section: SettingsSection
    let title: String
    @Environment(\.theme) private var theme
    /// The tile grows with the text, as Settings' own do.
    @ScaledMetric(relativeTo: .body) private var tile: CGFloat = 30

    var body: some View {
        #if targetEnvironment(macCatalyst)
        // A Mac's Settings sidebar: a small tile and the name on one line, as System Settings
        // has them; what's in the section is its tooltip.
        HStack(spacing: 8) {
            Image(systemName: section.tileSymbol)
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: 20, height: 20)
                .background(section.tile.gradient, in: RoundedRectangle(cornerRadius: 5, style: .continuous))
                .accessibilityHidden(true)
            // The text's own color: unset, the selected row drew its name in the brand's coral.
            Text(title).lineLimit(1).foregroundStyle(theme.text)
        }
        .help(section.summary)
        #else
        HStack(spacing: 12) {
            Image(systemName: section.tileSymbol)
                .font(.system(size: tile / 2, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: tile, height: tile)
                .background(section.tile.gradient, in: RoundedRectangle(cornerRadius: tile * 0.23, style: .continuous))
                .accessibilityHidden(true)
            Text(title)
        }
        .accessibilityHint(section.summary)
        #endif
    }
}

private extension SettingsSection {
    /// Its symbol, filled where there's a filled one (white on a tile reads better solid).
    var tileSymbol: String {
        switch self {
        case .security: return "lock.shield.fill"
        case .notifications: return "bell.badge.fill"
        case .agents: return "person.2.fill"
        case .subscriptions: return "key.fill"
        case .voice: return "mic.fill"
        case .system: return "gearshape.2.fill"
        default: return symbol
        }
    }

    /// Each section's tile, in iOS Settings' palette.
    var tile: Color {
        switch self {
        case .security: return .blue
        case .appearance: return .indigo
        case .shortcuts: return .gray
        case .notifications: return .red
        case .hosts: return .brown
        case .agents: return .orange
        case .outsideAgents: return .purple
        case .subscriptions: return .green
        case .voice: return .pink
        case .environment: return .teal
        case .spaces: return .cyan
        case .search: return .purple
        case .system: return Color(white: 0.45)
        }
    }
}

private struct SettingsDetail: View {
    let section: SettingsSection
    let scene: SceneModel
    let account: AccountSession
    @Environment(\.settingsWindow) private var windowed

    var body: some View {
        Group {
            switch section {
            case .security: SecuritySection(scene: scene, account: account)
            case .appearance: AppearanceSection(app: scene.app)
            case .shortcuts: ShortcutsSection(app: scene.app)
            case .notifications: NotificationsSection(app: scene.app, account: account)
            case .hosts: HostsSection(scene: scene, account: account)
            case .agents: AgentsSection(model: AgentsSettings(api: account.api))
            case .outsideAgents: OutsideAgentsSettingsSection(api: account.api, allSpacesOffered: scene.hub?.state(host: nil)?.supports("externalAgents", version: 2) == true)
            case .subscriptions: SubscriptionsSection(model: SubscriptionsSettings(api: account.api))
            case .voice: VoiceSection(model: VoiceSettingsModel(api: account.api), scene: scene)
            case .environment: EnvironmentSection(model: EnvironmentSettings(api: account.api))
            case .spaces: SpacesSection(model: SpacesSettings(api: account.api))
            case .search: SearchSection(app: scene.app, model: SearchSettings(api: account.api))
            case .system: SystemSection(model: SystemSettings(api: account.api), developer: DeveloperSettings(
                api: account.api,
                hostSupports: scene.hub?.state(host: nil)?.supports("logging") ?? false,
                sender: ClientLog.Sender(
                    device: account.api.device.name,
                    version: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "",
                    build: Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "",
                    os: {
                        #if targetEnvironment(macCatalyst)
                        return "macOS \(ProcessInfo.processInfo.operatingSystemVersionString)"
                        #else
                        return "\(UIDevice.current.systemName) \(UIDevice.current.systemVersion)"
                        #endif
                    }()
                )
            ), scene: scene)
            }
        }
        .navigationTitle(section.title)
        #if targetEnvironment(macCatalyst)
        .toolbar(windowed ? .hidden : .automatic, for: .navigationBar)
        // A Mac window's title is its bar's, 13 pt: not a phone's large title over the form.
        .navigationBarTitleDisplayMode(.inline)
        #endif
        // A link straight to this section (the overflow menu), here or in the web app.
        .toolbar {
            #if targetEnvironment(macCatalyst)
            // A Mac toolbar's More: a plain glyph, not the phone's round glass overflow button.
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    LinkButtons(place: Place(.settings(section == .security ? nil : section.rawValue)), scene: scene)
                } label: {
                    Image(systemName: "ellipsis.circle")
                }
                .accessibilityLabel("More")
                .help("More")
            }
            .sharedBackgroundVisibility(.hidden)
            #else
            ToolbarItemGroup(placement: .secondaryAction) {
                LinkButtons(place: Place(.settings(section == .security ? nil : section.rawValue)), scene: scene)
            }
            #endif
        }
        .id("\(account.origin)|\(section.rawValue)")
    }
}

// MARK: Security

private struct SecuritySection: View {
    let scene: SceneModel
    let account: AccountSession
    @State private var model: SecuritySettings
    @State private var confirmRemove = false
    @State private var confirmOthers = false
    /// A sign-in, device, passkey or token about to go, or the prompt history: asked first.
    @State private var confirming: SecurityConfirm?
    @State private var naming = false
    @State private var tokenName = ""
    @Environment(\.theme.inRow) private var theme

    init(scene: SceneModel, account: AccountSession) {
        self.scene = scene
        self.account = account
        _model = State(initialValue: SecuritySettings(api: account.api))
    }

    var body: some View {
        AhForm {
            if let error = model.error { Banner(text: error, tone: .error).formBanner() }
            if let notice = model.notice { Banner(text: notice).formBanner() }
            AhSection("Hosts on this device") {
                ForEach(scene.app.accounts) { other in
                    Button {
                        scene.useAccount(other.origin)
                    } label: {
                        HStack {
                            VStack(alignment: .leading) {
                                Text(other.hostname).foregroundStyle(theme.text)
                                Text(other.origin).font(.ahMono(.caption)).foregroundStyle(theme.muted)
                            }
                            Spacer()
                            if other.origin == account.origin { Image(systemName: "checkmark").foregroundStyle(MacCheck.on ? theme.text2 : theme.brand) }
                            Text(statusWord(other.status)).font(.ah(.caption)).foregroundStyle(theme.muted)
                        }
                    }
                }
                Button("Add a Host…", systemImage: "plus") { scene.sheet = .setup }
            }
            #if targetEnvironment(macCatalyst)
            LocalHostSettingsSection(scene: scene)
            #endif
            AhSection {
                LabeledContent("Enrolled as", value: account.account.label)
                LabeledContent("Device ID", value: String(account.account.deviceId.prefix(12)))
                let unsent = scene.app.outbox.unsent.count(origin: account.origin)
                if unsent > 0 { Button("Unsent Messages (\(unsent))…", systemImage: "tray") { scene.sheet = .unsent } }
                Button("Lock Now", systemImage: "lock") { Task { await account.lock() } }
                Button("Remove this device from \(account.hostname)…", systemImage: "trash", role: .destructive) { confirmRemove = true }
            } header: {
                Text("This device on \(account.hostname)")
            } footer: {
                #if targetEnvironment(macCatalyst)
                Text("Locking ends this sign-in; Touch ID or your password signs back in. Removing ends every sign-in from this device and deletes its key.")
                #else
                Text("Locking ends this sign-in; Face ID signs back in. Removing ends every sign-in from this device and deletes its key.")
                #endif
            }
            AhSection {
                if let code = model.code {
                    HStack {
                        Text(code.code).font(.ahMono(.title).weight(.semibold)).textSelection(.enabled)
                        Spacer()
                        Button("Copy") {
                            UIPasteboard.general.string = code.code
                            Haptics.tap()
                            scene.toast("Copied the setup code")
                        }
                    }
                    Text("Valid for \(code.ttlMinutes) minutes, once.").font(.ah(.caption)).foregroundStyle(theme.muted)
                }
                if let address = account.endpoint.address(reported: model.overview?.address) {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Address").font(.ah(.caption)).foregroundStyle(theme.muted)
                            Text(address.host ?? address.absoluteString).textSelection(.enabled)
                        }
                        Spacer()
                        Button("Copy") {
                            UIPasteboard.general.string = address.absoluteString
                            Haptics.tap()
                            scene.toast("Copied the address")
                        }
                    }
                }
                Button(model.code == nil ? "Issue a Setup Code" : "Issue a New Code", systemImage: "number") { Task { await model.newCode() } }
            } header: {
                Text("Add another device")
            } footer: {
                Text("On the new device, open the app (or a browser) at this address and enter the code. Codes come only from a device that’s already signed in.")
            }
            if let overview = model.overview {
                AhSection("Signed in") {
                    ForEach(overview.sessions) { signIn in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(signIn.label + (signIn.current ? " (this one)" : ""))
                                Text("\(signIn.alertsOnly == true ? "alerts only, until \(Date(timeIntervalSince1970: signIn.expiresAt / 1000).formatted(.dateTime.day().month(.wide)))" : signIn.via) · last seen \(Elapsed.format(Date(timeIntervalSince1970: signIn.lastSeenAt / 1000), now: .now))").font(.ah(.caption)).foregroundStyle(theme.muted)
                            }
                            Spacer()
                            if !signIn.current { Button("Sign Out") { confirming = .signIn(signIn) }.buttonStyle(.borderless) }
                        }
                    }
                    Button("Sign Out Every Other Device", role: .destructive) { confirmOthers = true }
                }
                if let devices = overview.devices, !devices.isEmpty {
                    AhSection("Enrolled devices") {
                        ForEach(devices) { device in
                            HStack {
                                Text(device.label + (device.current ? " (this one)" : ""))
                                Spacer()
                                if !device.current { Button("Remove", role: .destructive) { confirming = .device(device) }.buttonStyle(.borderless) }
                            }
                        }
                    }
                }
                if !overview.passkeys.isEmpty {
                    AhSection("Passkeys (web)") {
                        ForEach(overview.passkeys) { passkey in
                            HStack {
                                Text(passkey.label)
                                Spacer()
                                Button("Remove", role: .destructive) { Task { await askToRemove(passkey) } }.buttonStyle(.borderless)
                            }
                        }
                    }
                }
                AhSection {
                    if let made = model.newToken {
                        NewTokenCard(name: made.name, secret: made.secret, scene: scene) { model.dismissToken() }
                    }
                    ForEach(overview.tokens) { token in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(token.name)
                                Text(tokenUse(token)).font(.ah(.caption)).foregroundStyle(theme.muted)
                            }
                            Spacer()
                            Button("Revoke", role: .destructive) { confirming = .token(token) }.buttonStyle(.borderless)
                        }
                    }
                    Button("New Token…", systemImage: "key") { naming = true }
                } header: {
                    Text("API tokens")
                } footer: {
                    Text("For scripts and other tools that call this host’s API. A token is shown once, when it’s made.")
                }
                AhSection {
                    LabeledContent("Master password", value: overview.password ? "Set" : "Not set")
                    LabeledContent("Sign-ins last", value: "\(Int(overview.maxDays)) days, or \(Int(overview.idleHours)) hours idle")
                } header: {
                    Text("Host policy")
                } footer: {
                    Text("The master password is set or removed on the host itself (`ah auth password`).")
                }
                // Above the log, which runs to sixty rows: it sat at the bottom of them.
                AhSection {
                    Button("Clear Prompt History", role: .destructive) { confirming = .prompts }
                }
                AhSection("Activity") {
                    ForEach(Array(model.activity.prefix(60).enumerated()), id: \.offset) { _, row in
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(alignment: .firstTextBaseline) {
                                Text(row.event).font(.ah(.callout))
                                Spacer()
                                // When, as the sign-ins above say it ("5 min ago"), not the log's timestamp.
                                Text(row.date.map { Elapsed.format($0, now: .now) } ?? row.at).font(.ah(.caption2)).foregroundStyle(theme.faint)
                            }
                            if !row.detail.isEmpty { Text(row.detail).font(.ah(.caption)).foregroundStyle(theme.muted).lineLimit(2) }
                        }
                    }
                }
            }
        }
        .task { await model.load() }
        .refreshable { await model.load() }
        .confirmationDialog("Remove this device?", isPresented: $confirmRemove, titleVisibility: .visible) {
            Button("Remove", role: .destructive) {
                Task {
                    do { try await account.removeDevice() } catch { scene.toast(APIError.wrap(error).message, error: true) }
                }
            }
        } message: {
            Text(["Every sign-in from this device ends and its key is deleted. You’ll need a new setup code to add it back.", scene.app.unsentWarning(account.origin)].compactMap { $0 }.joined(separator: " "))
        }
        .confirmationDialog("Sign out every other device?", isPresented: $confirmOthers, titleVisibility: .visible) {
            Button("Sign Out Others", role: .destructive) { Task { await model.signOutOthers() } }
        }
        // None of these can be taken back from here: each asks first, as signing out the
        // others does.
        .confirmationDialog(confirming?.title ?? "", isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }), titleVisibility: .visible, presenting: confirming) { asked in
            if case .passkey(let passkey, let removal) = asked, removal.unsure > 0 {
                Button(removal.unsureVerb, role: .destructive) { Task { await model.removePasskey(passkey, unsure: true) } }
            }
            Button(asked.verb, role: .destructive) {
                Task {
                    switch asked {
                    case .signIn(let signIn): await model.revoke(signIn)
                    case .device(let device): await model.removeDevice(device)
                    case .passkey(let passkey, _): await model.removePasskey(passkey, unsure: false)
                    case .token(let token): await model.removeToken(token)
                    case .prompts: await model.clearPrompts()
                    }
                }
            }
        } message: { asked in
            Text(asked.message)
        }
        .alert("New API Token", isPresented: $naming) {
            TextField("Name, like “backup script”", text: $tokenName)
            Button("Cancel", role: .cancel) { tokenName = "" }
            Button("Make Token") {
                let name = tokenName
                tokenName = ""
                Task { await model.createToken(name: name) }
            }
        } message: {
            Text("Name it for what will use it, so you know what to revoke later.")
        }
        // The secret never outlives this screen.
        .onDisappear { model.dismissToken() }
    }

    /// Asked with what the host says now: a browser may have signed in with it since this opened.
    private func askToRemove(_ passkey: AuthOverview.Passkey) async {
        await model.load()
        guard model.error == nil, let overview = model.overview else { return }
        let ends = scene.hub?.state(host: nil)?.supports("passkeySignIns") ?? false
        confirming = .passkey(passkey, PasskeyRemoval(of: passkey.id, signIns: overview.sessions, ends: ends))
    }

    private enum SecurityConfirm {
        case signIn(AuthOverview.SignIn), device(AuthOverview.Device), passkey(AuthOverview.Passkey, PasskeyRemoval), token(AuthOverview.Token), prompts

        var title: String {
            switch self {
            case .signIn(let signIn): "Sign out \(signIn.label)?"
            case .device(let device): "Remove \(device.label)?"
            case .passkey(let passkey, _): "Remove the passkey “\(passkey.label)”?"
            case .token(let token): "Revoke “\(token.name)”?"
            case .prompts: "Clear prompt history?"
            }
        }

        var verb: String {
            switch self {
            case .signIn: "Sign Out"
            case .device, .passkey: "Remove"
            case .token: "Revoke"
            case .prompts: "Clear History"
            }
        }

        var message: String {
            switch self {
            case .signIn(let signIn) where signIn.alertsOnly == true: "Its alerts stop now."
            case .signIn: "That sign-in ends now; it needs to sign in again to reach this host."
            case .device: "Every sign-in from that device ends and its key is deleted. It needs a new setup code to come back."
            case .passkey(_, let removal): removal.message
            case .token: "Anything still using it is refused from now on. A token can’t be shown again, so a new one has to be made."
            case .prompts: "Recent prompts are forgotten on every device signed in to this host."
            }
        }
    }

    private func tokenUse(_ token: AuthOverview.Token) -> String {
        let made = "Made \(Elapsed.format(Date(timeIntervalSince1970: token.createdAt / 1000), now: .now))"
        guard token.lastUsedAt > 0 else { return made + " · never used" }
        return made + " · used \(Elapsed.format(Date(timeIntervalSince1970: token.lastUsedAt / 1000), now: .now))"
    }

    private func statusWord(_ status: AccountSession.Status) -> String {
        switch status {
        case .signedIn: return "Signed in"
        case .signingIn: return "Signing in…"
        case .needsSignIn: return "Locked"
        case .unenrolled: return "Removed"
        }
    }
}

// MARK: Appearance

private struct AppearanceSection: View {
    @Bindable var app: AppModel
    @Environment(\.theme) private var theme
    @Environment(\.colorScheme) private var colorScheme

    static func symbol(_ appearance: DevicePreferences.Appearance) -> String {
        switch appearance {
        case .system: return "circle.lefthalf.filled"
        case .dark: return "moon"
        case .light: return "sun.max"
        case .omarchy: return "paintpalette"
        case .palette: return "swatchpalette"
        }
    }

    /// Every look, as a swatch: ah's three and the host's, then the palettes the app carries.
    private var choices: [(DevicePreferences.Appearance, String, ThemePalette)] {
        let own: ThemePalette = colorScheme == .dark ? .dark : .light
        return [
            (.system, "ah", own), (.dark, "ah Dark", .dark), (.light, "ah Light", .light),
            (.omarchy, "Omarchy", app.preferences.appearance == .omarchy ? theme.palette : own),
        ] + BuiltinPalette.all.map { (.palette($0.id), $0.name, $0.palette) }
    }

    var body: some View {
        AhForm {
            // A grid of swatches, each a box on its ground with a line of its text and a dot of
            // its accent: a palette is picked for its look, which a name in a list didn't give.
            AhSection {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 12, alignment: .top), count: MacCheck.on ? 5 : 4), spacing: MacCheck.on ? 12 : 16) {
                    ForEach(choices, id: \.0) { appearance, name, palette in
                        Button {
                            // SwiftUI eases its colors; the window crosses its bars over in step
                            // (`SceneRootController`).
                            withAnimation(.smooth(duration: 0.3)) { app.preferences.appearance = appearance }
                        } label: {
                            VStack(spacing: 6) {
                                PaletteSwatch(palette: palette, symbol: appearance == .omarchy ? "paintpalette" : nil, selected: app.preferences.appearance == appearance, ring: MacCheck.on ? theme.text : theme.accent)
                                Text(name).font(.ah(.caption)).foregroundStyle(theme.text).multilineTextAlignment(.center).lineLimit(2)
                            }
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(name)
                        .accessibilityAddTraits(app.preferences.appearance == appearance ? .isSelected : [])
                    }
                }
                .padding(.vertical, 6)
                .listRowInsets(EdgeInsets(top: 10, leading: 12, bottom: 10, trailing: 12))
            } header: {
                Text("Palette")
            } footer: {
                Text("ah follows the device’s look. Omarchy takes the host’s theme and font. Every other palette has its own light or dark look.")
            }
            AhSection {
                Toggle("Focus mode", isOn: $app.preferences.focusMode)
                if !app.preferences.focusMode {
                    Toggle("Fold tool steps in transcripts", isOn: $app.preferences.stepsHidden)
                }
            } header: {
                Text("Reading")
            } footer: {
                Text("Focus mode shows the conversation: your messages and the agent’s replies. Its steps and thinking stay out of the way until you tap the working line above the box, or Show Steps in the session’s menu. Anything it asks you always shows.")
            }
            AhSection {
                Picker("Pictures in messages", selection: $app.preferences.pictureLook) {
                    Text("Stack").tag(DevicePreferences.PictureLook.stack)
                    Text("Grid").tag(DevicePreferences.PictureLook.grid)
                }
            } footer: {
                Text(app.preferences.pictureLook == .stack
                    ? "Several pictures in a message sit in a pile, the first on top. Tap it to see them all, and swipe through."
                    : "Several pictures in a message sit side by side as tiles. Tap one to open it there, and swipe through.")
            }
            AhSection {
                Picker("Group sessions", selection: $app.preferences.sessionSort) {
                    Text("By Space").tag(DevicePreferences.SessionSort.project)
                    Text("All sessions").tag(DevicePreferences.SessionSort.recent)
                }
                Picker("Order", selection: $app.preferences.sessionOrder) {
                    Text("Your latest message").tag(DevicePreferences.SessionOrder.yours)
                    Text("Latest message").tag(DevicePreferences.SessionOrder.message)
                    Text("As arranged").tag(DevicePreferences.SessionOrder.manual)
                }
                Picker("Group the Inbox by", selection: $app.preferences.inboxGrouping) {
                    Text("Nothing").tag(DevicePreferences.InboxGrouping.status)
                    Text("Space").tag(DevicePreferences.InboxGrouping.project)
                }
            } header: {
                Text("Sessions")
            } footer: {
                switch app.preferences.sessionOrder {
                case .message: Text("The session with the newest message, yours or the agent’s, is first, so rows move while agents work. Pinned sessions and Chiefs of Staff stay on top.")
                case .yours: Text("The session you wrote to last is first, whatever the others do. Pinned sessions and Chiefs of Staff stay on top, where you drag them. A host that hasn’t updated yet doesn’t say when that was: its sessions go by your last message the app has seen.")
                case .manual: Text("Rows stay where you drag them, and new sessions join in the order they were opened. Drag in a Space’s block; “All sessions” has none.")
                }
            }
            AhSection("Terminal") {
                Stepper("Font size \(Int(app.preferences.terminalFontSize))", value: $app.preferences.terminalFontSize, in: TerminalTextSize.range, step: 1)
                Picker("On-screen keys", selection: $app.preferences.keyBar) {
                    Text("Without a keyboard").tag(DevicePreferences.KeyBarMode.auto)
                    Text("Always").tag(DevicePreferences.KeyBarMode.on)
                    Text("Never").tag(DevicePreferences.KeyBarMode.off)
                }
            }
            AhSection {
                TextField("Device name", text: Binding(get: { app.preferences.deviceName ?? "" }, set: { app.preferences.deviceName = $0.isEmpty ? nil : $0 }), prompt: Text(app.systemName))
            } header: {
                Text("This device’s name")
            } footer: {
                Text("What other devices see when this one has a session open, from the next time Agent House opens.")
            }
            #if targetEnvironment(macCatalyst)
            AhSection {
                Toggle("Show in menu bar", isOn: $app.preferences.macMenuBarItem)
                Toggle("Global New Session shortcut (⌥Space)", isOn: $app.preferences.macGlobalHotkey)
            } header: {
                Text("This Mac")
            } footer: {
                Text("The menu bar icon shows how many sessions need you and opens one directly (approvals still open the session on this unlocked Mac). With ⌥Space enabled, pressing it from any app brings Agent House forward to start a new session — no Accessibility or Screen Recording permission required.")
            }
            #endif
        }
    }
}

/// A palette as a tile: its ground, a box of its surface, a line of its text and a dot of its
/// accent (the composer, in miniature). The one in force wears a ring of the accent in force.
private struct PaletteSwatch: View {
    let palette: ThemePalette
    var symbol: String?
    let selected: Bool
    let ring: Color

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color(uiColor: UIColor(hex: palette.background)))
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(Color(uiColor: UIColor(hex: palette.card)))
                .frame(height: MacCheck.on ? 24 : 30)
                .padding(.horizontal, 10)
                .overlay {
                    HStack(spacing: 6) {
                        Capsule().fill(Color(uiColor: UIColor(hex: palette.text))).frame(width: 22, height: 4)
                        Circle().fill(Color(uiColor: UIColor(hex: palette.accent))).frame(width: 10, height: 10)
                    }
                }
            if let symbol {
                Image(systemName: symbol).font(.ah(.caption2)).foregroundStyle(Color(uiColor: UIColor(hex: palette.muted)))
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing).padding(6)
            }
        }
        .aspectRatio(MacCheck.on ? 1.6 : 1.15, contentMode: .fit)
        .overlay {
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(selected ? ring : Color.primary.opacity(0.12), lineWidth: selected ? 2 : 1)
        }
        .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .hoverEffect(.lift)
    }
}

// MARK: Shortcuts

/// The keymap editor (VS Code's keybindings, made native): search by name, group or keys
/// (typed, or pressed), every shortcut a command has, where it applies, what changed. A
/// shortcut is recorded straight from the keyboard, one key or two; a clash says with what
/// and offers to take the shortcut over. The palette, menu bar and which-key read the same
/// bindings, so a change shows everywhere at once.
private struct ShortcutsSection: View {
    @Bindable var app: AppModel
    @State private var query = ""
    @State private var filter: KeymapSearch.Filter = .all
    @State private var pressed: Chord?
    @State private var recordingSearch = false
    @State private var recording: Recording?
    @State private var problem: Problem?
    @State private var confirmReset = false
    @Environment(\.theme.inRow) private var theme
    @Environment(\.settingsWindow) private var windowed

    struct Recording: Equatable {
        let id: CommandID
        /// The shortcut being changed; nil adds one.
        let replacing: Chord?
    }

    struct Problem: Equatable {
        let id: CommandID
        let chord: Chord
        let replacing: Chord?
        let message: String
        /// The command that has it, when taking it over is possible.
        let holder: CommandID?
    }

    var body: some View {
        let commands = pressed.map { KeymapSearch.commands(pressing: $0, bindings: app.keyBindings) } ?? KeymapSearch.commands(query, bindings: app.keyBindings, filter: filter)
        List {
            Group {
            if windowed {
                // No bar to hold a search field: it's the first row, over what it finds.
                AhSection {
                    HStack(spacing: 6) {
                        Image(systemName: "magnifyingglass").foregroundStyle(theme.muted)
                        TextField("Search by name or keys", text: $query).textFieldStyle(.plain).autocorrectionDisabled()
                        if !query.isEmpty {
                            Button { query = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(theme.muted) }
                                .buttonStyle(.plain).help("Clear").accessibilityLabel("Clear")
                        }
                    }
                }
            }
            AhSection {
                // Panes and a pointer are an iPad's and a Mac's: a phone has neither.
                if UIDevice.current.userInterfaceIdiom != .phone {
                    Toggle("Focus follows the pointer", isOn: $app.preferences.focusFollowsPointer)
                    Picker("Send messages with", selection: $app.preferences.sendKey) {
                        Text("Return").tag(DevicePreferences.SendKey.return)
                        Text("⌘ Return").tag(DevicePreferences.SendKey.commandReturn)
                    }
                }
                Picker("Show", selection: $filter) {
                    Text("All").tag(KeymapSearch.Filter.all)
                    Text("Changed").tag(KeymapSearch.Filter.modified)
                    Text("No shortcut").tag(KeymapSearch.Filter.unbound)
                }
                .pickerStyle(.segmented)
                HStack {
                    if recordingSearch {
                        Text("Press the keys to look up").foregroundStyle(theme.muted)
                        Spacer()
                        ChordRecorder { chord in
                            recordingSearch = false
                            pressed = chord
                        }
                        .frame(width: 170, height: 30)
                    } else if let pressed {
                        Text("Bound to").foregroundStyle(theme.muted)
                        Keycaps(pressed)
                        Spacer()
                        Button("Clear") { self.pressed = nil }
                    } else {
                        Button("Find by pressing keys", systemImage: "keyboard") { recordingSearch = true }
                    }
                }
            } footer: {
                Text(UIDevice.current.userInterfaceIdiom == .phone ? "A shortcut needs ⌃, ⌥ or ⌘; a two-key shortcut’s second key may be bare." : "With a trackpad or mouse, the pane under the pointer takes the keyboard. A shortcut needs ⌃, ⌥ or ⌘; a two-key shortcut’s second key may be bare.")
            }
            if let problem {
                AhSection {
                    VStack(alignment: .leading, spacing: 10) {
                        Label(problem.message, systemImage: "exclamationmark.triangle.fill")
                            .foregroundStyle(theme.danger)
                        HStack {
                            if let holder = problem.holder {
                                Button("Use it for \(CommandCatalog.label(problem.id)) instead of \(CommandCatalog.label(holder))") { takeOver(problem) }
                                    .ahFilled()
                            }
                            Button("Cancel") { self.problem = nil }.ahQuiet()
                        }
                        .controlSize(.small)
                    }
                }
            }
            ForEach([CommandGroup.navigate, .session, .workspace], id: \.self) { group in
                let rows = commands.filter { $0.group == group }
                if !rows.isEmpty {
                    AhSection(group.rawValue) {
                        ForEach(rows) { command in
                            ShortcutRow(command: command, app: app, recording: $recording) { chord in record(command.id, chord) }
                        }
                    }
                }
            }
            if commands.isEmpty {
                Text(pressed != nil ? "Nothing is bound to those keys." : "No command matches.").foregroundStyle(theme.muted)
            }
            AhSection {
                Button("Reset Every Shortcut", role: .destructive) { confirmReset = true }
                    .disabled(app.keyBindings.modified.isEmpty)
            }
            }
            .ahRow()
        }
        .ahFormGround()
        // Short enough for the bar's field on an iPad, where the longer prompt (with its
        // example) was cut to "Name, group or ke…"; Find by pressing keys is right below.
        .modifier(BarSearch(on: !windowed, query: $query))
        .onChange(of: app.keyBindings) { _, _ in UIMenuSystem.main.setNeedsRebuild() }
        .confirmationDialog("Reset every shortcut to its default?", isPresented: $confirmReset, titleVisibility: .visible) {
            Button("Reset All", role: .destructive) { app.keyBindings.resetAll() }
        }
    }

    /// A recorder finished: replace the shortcut being changed, or add one.
    private func record(_ id: CommandID, _ chord: Chord?) {
        let replacing = recording?.replacing
        recording = nil
        problem = nil
        guard let chord else { return }
        var bindings = app.keyBindings
        if let replacing { bindings.remove(id, replacing) }
        if let error = bindings.set(id, chord, adding: true) {
            problem = Problem(id: id, chord: chord, replacing: replacing, message: error, holder: bindings.conflict(id, chord))
        } else {
            app.keyBindings = bindings
        }
    }

    private func takeOver(_ problem: Problem) {
        var bindings = app.keyBindings
        if let replacing = problem.replacing { bindings.remove(problem.id, replacing) }
        if bindings.set(problem.id, problem.chord, adding: true, takingOver: true) == nil { app.keyBindings = bindings }
        self.problem = nil
    }
}

/// The bar's own search, where there's a bar for it.
struct BarSearch: ViewModifier {
    let on: Bool
    @Binding var query: String
    var prompt = "Name or keys"

    func body(content: Content) -> some View {
        if on { content.searchable(text: $query, prompt: prompt) } else { content }
    }
}

private struct ShortcutRow: View {
    let command: Command
    @Bindable var app: AppModel
    @Binding var recording: ShortcutsSection.Recording?
    let finished: (Chord?) -> Void
    @Environment(\.theme) private var theme
    @Environment(\.horizontalSizeClass) private var sizeClass

    var body: some View {
        let id = command.id
        // On a phone the keys go under the name: beside it, two chords and their buttons left
        // the name a word wide, and broke "or" over two lines.
        if sizeClass == .compact {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: CommandCatalog.icon(id)).frame(width: 22).foregroundStyle(theme.muted).padding(.top, 2)
                VStack(alignment: .leading, spacing: 8) {
                    labels(id)
                    keys(id)
                }
            }
            .accessibilityElement(children: .contain)
        } else {
            HStack(alignment: .center, spacing: 10) {
                Image(systemName: CommandCatalog.icon(id)).frame(width: 22).foregroundStyle(theme.muted)
                labels(id)
                Spacer(minLength: 8)
                keys(id)
            }
            .accessibilityElement(children: .contain)
        }
    }

    private func labels(_ id: CommandID) -> some View {
        let changed = app.keyBindings.isOverridden(id)
        return VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(command.label)
                    if changed {
                        Circle().fill(theme.accent).frame(width: 6, height: 6).accessibilityLabel("Changed")
                    }
                }
                Text(command.detail).font(.ah(.caption)).foregroundStyle(theme.muted).lineLimit(2)
                if !MacCheck.on { Text(CommandCatalog.whenLabel(id)).font(.ah(.caption2)).foregroundStyle(theme.faint) }
            }
            .help(MacCheck.on ? CommandCatalog.whenLabel(id) : "")
    }

    @ViewBuilder
    private func keys(_ id: CommandID) -> some View {
        let chords = app.keyBindings.chords(id)
        let changed = app.keyBindings.isOverridden(id)
            if recording?.id == id {
                ChordRecorder(done: finished).frame(width: 170, height: 30)
            } else {
                HStack(spacing: 6) {
                    ForEach(Array(chords.enumerated()), id: \.offset) { i, chord in
                        if i > 0 { Text("or").font(.ah(.caption2)).foregroundStyle(theme.faint) }
                        Menu {
                            Button("Change…", systemImage: "keyboard") { recording = ShortcutsSection.Recording(id: id, replacing: chord) }
                            Button("Remove", systemImage: "minus.circle", role: .destructive) { app.keyBindings.remove(id, chord) }
                        } label: {
                            Keycaps(chord)
                        }
                        #if targetEnvironment(macCatalyst)
                        // A Mac's borderless menu draws only the first view of its label: one key.
                        .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden)
                        .help("Change or remove")
                        #endif
                        .accessibilityLabel("\(chord.formatted()), change or remove")
                    }
                    Button {
                        recording = ShortcutsSection.Recording(id: id, replacing: nil)
                    } label: {
                        Image(systemName: chords.isEmpty ? "plus.circle" : "plus")
                    }
                    .accessibilityLabel(chords.isEmpty ? "Add a shortcut" : "Add another shortcut")
            .help(chords.isEmpty ? "Add a shortcut" : "Add another shortcut")
                    if changed {
                        Button {
                            app.keyBindings.reset(id)
                        } label: {
                            Image(systemName: "arrow.uturn.backward")
                        }
                        .accessibilityLabel("Reset to the default")
                        .help("Reset to the default")
                    }
                }
                .buttonStyle(.borderless)
                .fixedSize()
            }
    }
}

/// Captures a shortcut from a hardware keyboard: one chord, or a second key right after
/// for a two-key chord. Return keeps what's shown, Escape cancels, and a single chord is
/// kept after a short pause.
struct ChordRecorder: UIViewRepresentable {
    let done: (Chord?) -> Void

    func makeUIView(context: Context) -> RecorderView {
        let view = RecorderView()
        view.done = done
        DispatchQueue.main.async { view.becomeFirstResponder() }
        return view
    }

    func updateUIView(_ view: RecorderView, context: Context) { view.done = done }

    final class RecorderView: UILabel {
        var done: (Chord?) -> Void = { _ in }
        private var first: Chord?
        private var settle: Task<Void, Never>?

        override init(frame: CGRect) {
            super.init(frame: frame)
            text = "Press a shortcut…"
            font = AhType.uiFont(.caption)
            textAlignment = .center
            isUserInteractionEnabled = true
            layer.cornerRadius = 6
            layer.borderWidth = 1
            layer.borderColor = UIColor.tintColor.cgColor
            accessibilityLabel = "Press a shortcut, or Escape to cancel"
        }

        required init?(coder: NSCoder) { fatalError() }

        override var canBecomeFirstResponder: Bool { true }

        private func finish(_ chord: Chord?) {
            settle?.cancel()
            settle = nil
            first = nil
            done(chord)
        }

        override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
            guard let key = presses.first?.key else { return super.pressesBegan(presses, with: event) }
            let press = KeyPress(key)
            if KeyPress.modifierUsages.contains(press.hidUsage) { return }
            let bare = press.modifiers.isEmpty
            if press.key == "Escape" && bare {
                finish(nil)
                return
            }
            if press.key == "Enter" && bare, let first {
                finish(first)
                return
            }
            guard let chord = press.chord else { return }
            if let first {
                finish(first.followed(by: chord))
                return
            }
            first = chord
            text = chord.formatted() + " …"
            accessibilityValue = chord.formatted()
            settle = Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(1400))
                guard !Task.isCancelled, let self, let first = self.first else { return }
                self.finish(first)
            }
        }
    }
}

// MARK: Notifications

private struct NotificationsSection: View {
    @Bindable var app: AppModel
    let account: AccountSession
    @State private var model: NotificationSettings
    private let push = PushRegistrar.shared
    @Environment(\.theme) private var theme

    init(app: AppModel, account: AccountSession) {
        self.app = app
        self.account = account
        _model = State(initialValue: NotificationSettings(api: account.api))
    }

    private var muted: Bool { app.preferences.notifications.mutedHosts.contains(account.origin) }
    private var knowsRelay: Bool { !PushTicket.RelayKey.builtIn.isEmpty && account.hub.supportsPushRelay }
    private var relayOffer: RelayOffer { push.pushUnavailable ? .none : RelayOffer(model.relay, environment: PushRegistrar.environment) }

    var body: some View {
        AhForm {
            if push.pushUnavailable {
                Banner(text: PushRegistrar.unavailableNote, tone: .info).formBanner()
            } else if let error = model.error ?? push.lastError {
                Banner(text: error, tone: .error).formBanner()
            }
            if !push.pushUnavailable, let status = model.status, !status.configured, relayOffer == .none {
                Banner(text: RelayWords.onlyWhileOpen(account.hostname), tone: .info).formBanner()
            }
            if push.authorization == .denied {
                #if targetEnvironment(macCatalyst)
                let deniedText = "Notifications are off for Agent House in System Settings."
                #else
                let deniedText = "Notifications are off for Agent House in iOS Settings."
                #endif
                Banner(text: deniedText, tone: .warning, action: ("Open Settings", {
                    if let url = URL(string: UIApplication.openNotificationSettingsURLString) { UIApplication.shared.open(url) }
                })).formBanner()
            }
            AhSection {
                Toggle("Notify this device", isOn: Binding(get: { app.preferences.notifications.enabled }, set: { on in
                    app.preferences.notifications.enabled = on
                    Task {
                        if on { _ = await push.enable() }
                        await push.sync(app)
                        await model.load()
                    }
                }))
                Toggle("When a session needs you", isOn: binding(\.needsYou)).disabled(!app.preferences.notifications.enabled)
                Toggle("When a session finishes", isOn: binding(\.finished)).disabled(!app.preferences.notifications.enabled)
                Toggle("Hide what it says on the lock screen", isOn: binding(\.privatePreview)).disabled(!app.preferences.notifications.enabled)
            } footer: {
                Text("Approve and Deny appear on a notification only for a plain permission prompt, and only answer the prompt it shows: if the session asks something else by then, nothing is sent and a note says so. Reply appears on a session that finished. Both need the device unlocked. The icon badge counts sessions waiting on you, on every host.")
            }
            AhSection {
                Toggle("Notifications from \(account.hostname)", isOn: Binding(get: { !muted }, set: { on in
                    var prefs = app.preferences.notifications
                    prefs.mutedHosts.removeAll { $0 == account.origin }
                    if !on { prefs.mutedHosts.append(account.origin) }
                    app.preferences.notifications = prefs
                    Task { await push.sync(app); await model.load() }
                }))
                .disabled(!app.preferences.notifications.enabled)
            } footer: {
                Text(muted ? "\(account.hostname) won’t notify this device. Your other hosts still do." : "The choices above apply to every host this device is signed in to. Turn this off to hear nothing from \(account.hostname) on this device.")
            }
            RelayAlertsSection(host: account.hostname, offer: relayOffer, notified: app.preferences.notifications.enabled && !muted, on: binding(\.whileClosed),
                               state: push.relays[account.origin], testing: model.testing, tested: model.tested) {
                Task { await model.test(host: account.hostname) { await push.sync(app) } }
            }
            AhSection {
                Toggle("Live Activities", isOn: Binding(get: { app.preferences.notifications.liveActivities }, set: { app.preferences.notifications.liveActivities = $0 }))
            } footer: {
                Text("A session you send a message to from here shows on the Lock Screen and in the Dynamic Island while it works, and for a while after it finishes. With the app put away, the host keeps it current once it has an APNs key.")
            }
            if let registration = model.status?.registration {
                AhSection("Registered with this host") {
                    LabeledContent("Environment", value: registration.environment)
                    LabeledContent("Preview", value: registration.preview)
                    LabeledContent("Since", value: Elapsed.format(Date(timeIntervalSince1970: registration.at / 1000), now: .now))
                }
            }
        }
        .task {
            await push.refreshAuthorization()
            await model.load()
        }
        .task(id: knowsRelay) { await model.loadRelay(known: knowsRelay) }
    }

    private func binding(_ key: WritableKeyPath<DevicePreferences.Notifications, Bool>) -> Binding<Bool> {
        Binding(get: { app.preferences.notifications[keyPath: key] }, set: { value in
            app.preferences.notifications[keyPath: key] = value
            Task { await push.sync(app); await model.load() }
        })
    }
}

// MARK: Agents

private struct AgentsSection: View {
    @State var model: AgentsSettings
    @State private var adding = false
    @State private var name = ""
    @State private var command = ""
    @State private var resume = ""
    @State private var saving = false
    @Environment(\.theme.inRow) private var theme

    var body: some View {
        AhForm {
            if let error = model.error { Banner(text: error, tone: .error).formBanner() }
            if let harnesses = model.harnesses {
                AhSection {
                    ForEach(harnesses.agents) { agent in
                        VStack(alignment: .leading, spacing: 4) {
                            HStack {
                                AgentMark(agent: agent.id, size: 20)
                                Text(agent.name)
                                if let version = agent.version { Text(version).font(.ahMono(.caption)).foregroundStyle(theme.muted) }
                                Spacer()
                                if MacCheck.on, !agent.installed { Text("Not installed").font(.ah(.caption)).foregroundStyle(theme.muted) }
                                Toggle("Offer", isOn: Binding(get: { !agent.hidden }, set: { on in Task { await model.setHidden(agent, !on) } })).labelsHidden()
                            }
                            if !MacCheck.on, !agent.installed { Text("Not installed on the host").font(.ah(.caption)).foregroundStyle(theme.limited) }
                            ForEach(agent.changes, id: \.self) { change in Text("• \(change)").font(.ah(.caption)).foregroundStyle(theme.muted) }
                        }
                        // Red by tint, not role: the row is there until the host has removed it.
                        .swipeActions { if agent.custom { Button { Task { await model.remove(agent) } } label: { Image(systemName: "trash") }.accessibilityLabel("Remove").tint(theme.swipe(\.danger)) } }
                        .macContextMenu { if agent.custom { Button("Remove", systemImage: "trash", role: .destructive) { Task { await model.remove(agent) } } } }
                    }
                } header: {
                    Text("Offered in New Session")
                }
                AhSection {
                    Button(model.checking ? "Checking…" : "Check Versions", systemImage: "arrow.clockwise") { Task { await model.check() } }.disabled(model.checking)
                    Button("Add an Agent…", systemImage: "plus") { adding = true }
                }
                if !harnesses.suggestions.isEmpty {
                    AhSection("Found on the host") {
                        ForEach(harnesses.suggestions, id: \.command) { s in
                            Button("Add \(s.name) (\(s.command))") { Task { await model.add(name: s.name, command: s.command, resume: nil) } }
                        }
                    }
                }
            } else if model.error != nil {
                // The banner above says why; a way to ask again, not a spinner that never stops.
                Button("Try Again", systemImage: "arrow.clockwise") { Task { await model.load() } }
            } else {
                ProgressView()
            }
        }
        .task { await model.load() }
        .sheet(isPresented: $adding) {
            NavigationStack {
                AhForm {
                    // Said here: the page's banner is behind this sheet.
                    if let error = model.error { Banner(text: error, tone: .error) }
                    TextField("Name", text: $name)
                    TextField("Command", text: $command).font(.ahMono(.body)).textInputAutocapitalization(.never).autocorrectionDisabled()
                    TextField("Resume command (optional)", text: $resume).font(.ahMono(.body)).textInputAutocapitalization(.never).autocorrectionDisabled()
                }
                .navigationTitle("Add an Agent")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button(role: .cancel) { adding = false }.keyboardShortcut(.cancelAction).tint(.primary) }
                    ToolbarItem(placement: .confirmationAction) {
                        Button(saving ? "Adding…" : "Add") {
                            saving = true
                            Task {
                                // Closed only once it's added, and emptied for the next one.
                                if await model.add(name: name, command: command, resume: resume.isEmpty ? nil : resume) {
                                    adding = false
                                    name = ""; command = ""; resume = ""
                                }
                                saving = false
                            }
                        }.keyboardShortcut(.return, modifiers: .command)
                        .disabled(saving || name.isEmpty || command.isEmpty)
                            .buttonStyle(.glassProminent)
                    }
                }
            }
            .presentationDetents([.medium])
        }
    }
}

// MARK: Subscriptions

private struct SubscriptionsSection: View {
    @State var model: SubscriptionsSettings
    @State private var editing: SubscriptionDraft?
    @State private var removing: Subscription?
    @State private var briefing: String?
    @State private var briefingLoaded = false
    @Environment(\.theme.inRow) private var theme

    var body: some View {
        AhForm {
            if let error = model.error { Banner(text: error, tone: .error).formBanner() }
            AhSection {
                ForEach(model.list) { s in
                    Button {
                        editing = SubscriptionDraft(id: s.id, name: s.name, baseUrl: s.baseUrl, model: s.model, envName: s.envName)
                    } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(s.name).foregroundStyle(theme.text)
                                Text("\(s.model) · \(s.hasKey ? "key \(s.keyHint)" : "no key")").font(.ah(.caption)).foregroundStyle(theme.muted)
                            }
                            Spacer()
                            if s.isDefault { Text("Default").font(.ah(.caption)).foregroundStyle(theme.mark) }
                        }
                    }
                    .swipeActions {
                        Button { removing = s } label: { Image(systemName: "trash") }.accessibilityLabel("Remove").tint(theme.swipe(\.danger))
                        if !s.isDefault { Button { Task { await model.makeDefault(s) } } label: { Image(systemName: "star") }.accessibilityLabel("Make Default") }
                    }
                    .macContextMenu {
                        if !s.isDefault { Button("Make Default", systemImage: "star") { Task { await model.makeDefault(s) } } }
                        Button("Remove…", systemImage: "trash", role: .destructive) { removing = s }
                    }
                }
                Menu {
                    ForEach(SubscriptionsSettings.presets) { p in
                        Button(p.name) { editing = SubscriptionDraft(name: p.name, baseUrl: p.baseUrl, model: p.model, envName: nil) }
                    }
                    Button("Other (OpenAI-compatible)") { editing = SubscriptionDraft(name: "", baseUrl: "", model: "") }
                } label: {
                    Label("Add a provider", systemImage: "plus")
                }
            } footer: {
                Text("Side chat, the reviewer and summaries use these. Keys are stored on the host and only ever shown masked.")
            }
            if briefingLoaded && !model.list.isEmpty {
                AhSection {
                    Picker("Review briefings", selection: Binding(get: { briefing }, set: { id in
                        briefing = id
                        Task { _ = try? await ReviewAPI(api: model.api).setSummaryModel(id) }
                    })) {
                        // "Default", not "The default subscription": the long one pushed the value onto a line of its own.
                        Text("Default").tag(String?.none)
                        ForEach(model.list) { s in Text(s.name).tag(Optional(s.id)) }
                    }
                } footer: {
                    Text("Which model writes a layer’s briefing in Review. The reviewer conversation picks its own.")
                }
            }
        }
        .task {
            await model.load()
            briefing = (try? await ReviewAPI(api: model.api).settings())?.summaryId
            briefingLoaded = true
        }
        .sheet(item: Binding(get: { editing.map { IdentifiedDraft(draft: $0) } }, set: { editing = $0?.draft })) { item in
            SubscriptionEditor(model: model, draft: item.draft) { editing = nil }
        }
        .confirmingRemoval($removing, title: { "Remove \($0.name)?" }, message: "Its API key is deleted from the host.") { s in Task { await model.remove(s) } }
    }

    struct IdentifiedDraft: Identifiable {
        var draft: SubscriptionDraft
        var id: String { draft.id ?? "new:\(draft.baseUrl)" }
    }
}

private struct SubscriptionEditor: View {
    let model: SubscriptionsSettings
    @State var draft: SubscriptionDraft
    let close: () -> Void
    @State private var key = ""
    @State private var saving = false

    var body: some View {
        NavigationStack {
            AhForm {
                // Said here: the section's banner is behind this sheet, so a refused URL or key
                // looked like a Save that did nothing.
                if let error = model.error { Banner(text: error, tone: .error) }
                TextField("Name", text: $draft.name)
                TextField("Base URL", text: $draft.baseUrl).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                AhSection {
                    SecureField(draft.id == nil ? "API key" : "New API key (leave empty to keep)", text: $key)
                    if let provider = SubscriptionsSettings.provider(for: draft.baseUrl), let url = URL(string: provider.keyURL) {
                        Link("Create a key at \(provider.name)", destination: url)
                    }
                }
                AhSection("Model") {
                    TextField("Model", text: $draft.model).textInputAutocapitalization(.never).autocorrectionDisabled()
                    if !model.models.isEmpty {
                        Picker("Available", selection: $draft.model) { ForEach(model.models, id: \.self) { Text($0).tag($0) } }
                    }
                    Button("Load the Model List") { Task { await model.discoverModels(baseUrl: draft.baseUrl, apiKey: key.isEmpty ? nil : key, id: draft.id) } }
                }
                AhSection {
                    Toggle("Export the key to new sessions", isOn: Binding(get: { draft.envName != nil }, set: { on in
                        draft.envName = on ? (SubscriptionsSettings.provider(for: draft.baseUrl)?.envName ?? "MODEL_API_KEY") : nil
                    }))
                    if draft.envName != nil {
                        TextField("Variable", text: Binding(get: { draft.envName ?? "" }, set: { draft.envName = $0 })).font(.ahMono(.body)).textInputAutocapitalization(.characters)
                    }
                }
            }
            .navigationTitle(draft.id == nil ? "Add a Provider" : draft.name)
            .navigationBarTitleDisplayMode(.inline)
            .onAppear { model.beginEditing() }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(role: .cancel, action: close).keyboardShortcut(.cancelAction).tint(.primary) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "Saving…" : "Save") {
                        var out = draft
                        out.apiKey = key.isEmpty ? nil : key
                        // Once: a second tap on a new provider made a second one.
                        saving = true
                        Task {
                            if await model.save(out) { close() }
                            saving = false
                        }
                    }.keyboardShortcut(.return, modifiers: .command)
                    .disabled(saving || draft.name.isEmpty || draft.baseUrl.isEmpty || draft.model.isEmpty)
                        .buttonStyle(.glassProminent)
                }
            }
        }
    }
}

// MARK: Voice

/// Settings → Voice (`docs/spec/14-voice.md`): who hears a dictation, who tidies it
/// and how, the language, the words to spell right, and this device's side (the microphone,
/// its own speech for the language).
private struct VoiceSection: View {
    @State var model: VoiceSettingsModel
    let scene: SceneModel
    @State private var providers: SubscriptionsSettings
    @State private var adding: SubscriptionDraft?
    @State private var word = ""
    @State private var microphone = DeviceSpeech.microphone
    @State private var readiness: DeviceSpeech.Readiness?
    @State private var downloaded: Double?
    @Environment(\.theme.inRow) private var theme
    @Environment(\.openURL) private var openURL

    init(model: VoiceSettingsModel, scene: SceneModel) {
        _model = State(initialValue: model)
        self.scene = scene
        _providers = State(initialValue: SubscriptionsSettings(api: model.api))
    }

    /// Whether the host does voice, by its state's `features`; nil until that's in.
    private var hostDoesVoice: Bool? { scene.hub?.state(host: nil).map { $0.supports("voice") } }
    private var hostReadsAloud: Bool { scene.hub?.state(host: nil)?.supports("voice", version: 2) ?? false }
    private var device: String { DeviceSpeech.thisDevice }
    private var Device: String { device.prefix(1).uppercased() + device.dropFirst() }
    private var locale: Locale { (model.settings ?? VoiceSettings()).locale }
    private var language: String { DeviceSpeech.name(of: locale) }
    /// A Groq or OpenAI key is there to hear you.
    private var hasSpeechProvider: Bool {
        model.subscriptions.contains { ["groq", "openai"].contains(SubscriptionsSettings.provider(for: $0.baseUrl)?.id) }
    }

    var body: some View {
        AhForm {
            if let error = model.error { Banner(text: error, tone: .error).formBanner() }
            if model.hostDoesVoice == false {
                AhSection {
                    Text("This host’s Agent House can’t hear dictation yet. Until it’s updated, \(device) writes down what you say.").foregroundStyle(theme.muted)
                }
            } else if let settings = model.settings {
                speech(settings)
                tidy(settings)
                languageSection(settings)
                words(settings)
                whileYouSpeak
            } else if model.loaded {
                Button("Try Again", systemImage: "arrow.clockwise") { Task { await model.load(hostDoesVoice: hostDoesVoice, hostReadsAloud: hostReadsAloud) } }
            } else {
                ProgressView()
            }
            onDevice
            if hostReadsAloud { ReadAloudSection(scene: scene, voice: model) }
        }
        .task { await checkDevice() }
        // Again once the host's state is in (a link can open the page before it is).
        // Again when the host updates under an open page (voice 1 to 2 shows Read By).
        .task(id: [hostDoesVoice, hostReadsAloud]) { await model.load(hostDoesVoice: hostDoesVoice, hostReadsAloud: hostReadsAloud) }
        .sheet(item: Binding(get: { adding.map { SubscriptionsSection.IdentifiedDraft(draft: $0) } }, set: { adding = $0?.draft })) { item in
            SubscriptionEditor(model: providers, draft: item.draft) {
                adding = nil
                Task { await model.added() }
            }
        }
    }

    @ViewBuilder private func speech(_ settings: VoiceSettings) -> some View {
        AhSection {
            Picker("Hears You", selection: Binding(get: { settings.speech?.subscriptionId }, set: { id in Task { await model.hearWith(id) } })) {
                Text(Device).tag(String?.none)
                ForEach(model.subscriptions) { s in Text(s.name).tag(Optional(s.id)) }
            }
            if let speech = settings.speech {
                Picker("Model", selection: Binding(get: { speech.model }, set: { m in Task { await model.setSpeechModel(m) } })) {
                    ForEach(Self.including(model.speechModels, speech.model), id: \.self) { Text($0).tag($0) }
                }
            }
            if !hasSpeechProvider, let groq = SubscriptionsSettings.presets.first(where: { $0.id == "groq" }) {
                Button("Add a Groq Key…", systemImage: "plus") {
                    adding = SubscriptionDraft(name: groq.name, baseUrl: groq.baseUrl, model: groq.model)
                }
            }
        } header: {
            Text("Speech to Text")
        } footer: {
            if let speech = settings.speech {
                Text("Recordings go through your host to \(speech.name). Its key stays on the host.")
            } else {
                Text("\(Device) writes down what you say: free, private, and the words show as you speak. A Groq or OpenAI key on the host hears more languages and code words better.")
            }
        }
    }

    @ViewBuilder private func tidy(_ settings: VoiceSettings) -> some View {
        AhSection {
            Picker("Tidied By", selection: Binding(get: { settings.cleanup?.subscriptionId }, set: { id in Task { await model.tidyWith(id) } })) {
                Text("Nobody").tag(String?.none)
                ForEach(model.subscriptions) { s in Text(s.name).tag(Optional(s.id)) }
            }
            if let cleanup = settings.cleanup {
                Picker("Model", selection: Binding(get: { cleanup.model }, set: { m in Task { await model.setCleanupModel(m) } })) {
                    ForEach(Self.including(model.chatModels, cleanup.model), id: \.self) { Text($0).tag($0) }
                }
                Picker("Style", selection: Binding(get: { settings.style }, set: { s in Task { await model.setStyle(s) } })) {
                    ForEach(VoiceStyle.allCases) { Text($0.title).tag($0) }
                }
            }
        } header: {
            Text("Tidy Up")
        } footer: {
            if settings.cleanup == nil {
                Text("Your words go in as said.")
            } else {
                Text("\(settings.style.summary) It never adds or answers anything. If it can’t tidy them, your words go in as said.")
            }
        }
    }

    @ViewBuilder private func languageSection(_ settings: VoiceSettings) -> some View {
        AhSection {
            Picker("Language", selection: Binding(get: { settings.language }, set: { code in
                Task {
                    await model.setLanguage(code)
                    await checkDevice()
                }
            })) {
                Text("Automatic").tag("auto")
                ForEach(VoiceSettingsModel.languages(including: settings.language), id: \.self) { code in
                    Text(Locale.current.localizedString(forLanguageCode: code) ?? code).tag(code)
                }
            }
        } footer: {
            Text("What the speech model listens for. Automatic hears any language; \(device) then listens for \(DeviceSpeech.name(of: .current)).")
        }
    }

    @ViewBuilder private func words(_ settings: VoiceSettings) -> some View {
        AhSection {
            ForEach(settings.vocabulary, id: \.self) { w in
                Text(w)
                    .swipeActions { Button { Task { await model.removeWord(w) } } label: { Image(systemName: "trash") }.accessibilityLabel("Remove").tint(theme.swipe(\.danger)) }
                    .macContextMenu { Button("Remove", systemImage: "trash", role: .destructive) { Task { await model.removeWord(w) } } }
            }
            TextField("Add a Word", text: $word)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.done)
                .onSubmit {
                    let w = word
                    word = ""
                    Task { await model.addWord(w) }
                }
        } header: {
            Text("Words to Spell Right")
        } footer: {
            Text("Names and terms dictation should write the way you do, like SwiftUI, GRDB or tmux.")
        }
    }

    /// This device's own choice, not the host's.
    private var whileYouSpeak: some View {
        AhSection {
            Toggle("Words as You Speak", isOn: Binding(get: { scene.app.preferences.wordsAsYouSpeak }, set: { scene.app.preferences.wordsAsYouSpeak = $0 }))
        } footer: {
            Text("A long dictation is heard in parts of about ten seconds while you speak. On, each goes into the box as soon as it’s heard, and everything is tidied once you’re done; off, the words go in when you’re done. Hold the microphone a moment to start, and you’ll also see what you’re saying now above the box.")
        }
    }

    private var onDevice: some View {
        AhSection {
            LabeledContent("Microphone") {
                switch microphone {
                case .allowed: Text("Allowed")
                case .notAsked:
                    Button("Allow") {
                        Task {
                            _ = await DeviceSpeech.askForMicrophone()
                            microphone = DeviceSpeech.microphone
                        }
                    }
                case .off:
                    Button("Turn On in Settings") { if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) } }
                }
            }
            LabeledContent(language) {
                if let downloaded {
                    ProgressView(value: downloaded).frame(maxWidth: 120)
                } else {
                    switch readiness {
                    case .ready: Text("Ready")
                    case .download: Button("Download") { download() }
                    case .downloading: Text("Downloading…")
                    case .unavailable: Text("Not Available")
                    case nil: ProgressView()
                    }
                }
            }
        } header: {
            Text("On \(Device)")
        } footer: {
            if readiness == .unavailable {
                Text("\(Device) can’t write down \(language). A speech subscription can.")
            } else if let speech = model.settings?.speech {
                Text("Used when \(speech.name) can’t be reached.")
            } else {
                Text("Dictation is written down here; nothing leaves \(device) unless a subscription tidies it.")
            }
        }
    }

    private func checkDevice() async {
        microphone = DeviceSpeech.microphone
        readiness = await DeviceSpeech.readiness(for: locale)
    }

    private func download() {
        downloaded = 0
        Task {
            do {
                try await DeviceSpeech.download(for: locale) { downloaded = $0 }
            } catch {
                scene.toast("Couldn’t download \(language): \(error.localizedDescription)", error: true)
            }
            downloaded = nil
            await checkDevice()
        }
    }

    /// A list that also has the value set now, in its order, then that value.
    static func including(_ listed: [String], _ current: String) -> [String] {
        listed.contains(current) || current.isEmpty ? listed : listed + [current]
    }
}

/// How an agent's message is read aloud (`MessageReader`): by the host's reading subscription
/// (the host's choice, for every device), its model and voice, and this device's speed. Never
/// by this device's own voices.
private struct ReadAloudSection: View {
    let scene: SceneModel
    let voice: VoiceSettingsModel
    private var app: AppModel { scene.app }
    @State private var typedVoice = ""

    private var preferences: DevicePreferences.ReadAloud { app.preferences.readAloud }

    var body: some View {
        if let settings = voice.settings {
            AhSection {
                Picker("Read By", selection: Binding(get: { settings.reading?.subscriptionId }, set: { id in Task { await voice.readWith(id) } })) {
                    Text("Off").tag(String?.none)
                    ForEach(voice.subscriptions) { s in Text(s.name).tag(Optional(s.id)) }
                }
                // One change at a time, so the last one picked is the one the host keeps.
                .disabled(voice.changingReader)
                if let reading = settings.reading {
                    Picker("Model", selection: Binding(get: { reading.model }, set: { m in Task { await voice.setReadingModel(m) } })) {
                        ForEach(VoiceSection.including(voice.readingModels.models, reading.model), id: \.self) { Text($0).tag($0) }
                    }
                    let voices = voice.readingModels.voices[reading.model] ?? []
                    if voices.isEmpty {
                        TextField("Voice", text: $typedVoice)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .submitLabel(.done)
                            .onSubmit { Task { await voice.setReadingVoice(typedVoice) } }
                            // What's saved, as it changes (another subscription starts on its own).
                            .task(id: reading.voice) { typedVoice = reading.voice }
                    } else {
                        // A voice picked is heard at once, from the samples the app ships.
                        Picker("Voice", selection: Binding(get: { reading.voice }, set: { v in Task { await voice.setReadingVoice(v); hearShipped() } })) {
                            ForEach(VoiceSection.including(voices, reading.voice), id: \.self) { Text($0.capitalized).tag($0) }
                        }
                    }
                    if !reading.narrations.isEmpty {
                        Picker("Narration", selection: Binding(get: { reading.narration }, set: { n in Task { await voice.setNarration(n); hearShipped() } })) {
                            // None only when the host was told so elsewhere: it reads flat.
                            if reading.narration == nil { Text("None").tag(String?.none) }
                            ForEach(VoiceSection.including(reading.narrations, reading.narration ?? reading.narrations[0]), id: \.self) { Text(ReadAloudSamples.label($0)).tag(Optional($0)) }
                        }
                    }
                    Picker("Speed", selection: Binding(get: { preferences.speed }, set: { app.preferences.readAloud.speed = $0 })) {
                        ForEach(DevicePreferences.ReadAloud.Speed.allCases, id: \.self) { Text($0.rawValue.capitalized).tag($0) }
                    }
                    Button("Hear a Sample", systemImage: "speaker.wave.2") { hear(reading) }
                }
            } header: {
                Text("Read Aloud")
            } footer: {
                if let reading = settings.reading {
                    let only = reading.languages.isEmpty ? "" : " It reads \(MessageReader.languageNames(reading.languages)) only; the rest is left out."
                    Text("Tap or long-press an agent’s message, then Read Aloud. The words go through your host to \(reading.name), a few sentences at a time, each asked for as the one before it plays; its key stays on the host.\(only)\(reading.narrations.isEmpty ? "" : " Narration is how the voice reads: warm, friendly, calm or professional.")")
                } else {
                    Text("Pick a Groq or OpenAI subscription to read agents’ messages aloud. Add one under Hears You.")
                }
            }
        }
    }

    /// The sample for this voice and narration: the one the app ships, else read by the host.
    private func hear(_ reading: VoiceSettings.Reading) {
        let told: @MainActor (MessageReader.Notice) -> Void = { [weak scene] notice in scene?.toast(notice.text, error: notice.error) }
        if let name = ReadAloudSamples.name(for: reading), let url = Bundle.main.url(forResource: name, withExtension: "m4a") {
            MessageReader.shared.play(sample: url, id: "settings.sample", preferences: preferences, told: told)
        } else {
            MessageReader.shared.read([ReadAloudSamples.sentence], id: "settings.sample", preferences: preferences, host: MessageReader.Host(api: voice.api), told: told)
        }
    }

    /// The sample for the voice and narration just picked, when the app ships it; nothing is
    /// asked of the host for a pick.
    private func hearShipped() {
        guard let reading = voice.settings?.reading, let name = ReadAloudSamples.name(for: reading), let url = Bundle.main.url(forResource: name, withExtension: "m4a") else { return }
        MessageReader.shared.play(sample: url, id: "settings.sample", preferences: preferences)
    }
}

// MARK: Environment

private struct EnvironmentSection: View {
    @State var model: EnvironmentSettings
    @State private var editing: EnvVarDraft?
    @State private var removing: EnvVar?
    @Environment(\.theme.inRow) private var theme

    struct EnvVarDraft: Identifiable {
        var id: String { original ?? "new" }
        var original: String?
        var name: String
        var value: String
        var secret: Bool
    }

    var body: some View {
        AhForm {
            if let error = model.error { Banner(text: error, tone: .error).formBanner() }
            if let state = model.state {
                AhSection {
                    ForEach(state.vars) { v in
                        Button {
                            editing = EnvVarDraft(original: v.name, name: v.name, value: v.value ?? "", secret: v.secret)
                        } label: {
                            HStack {
                                Text(v.name).font(.ahMono(.callout)).foregroundStyle(theme.text)
                                Spacer()
                                Text(v.secret ? (v.hint ?? "••••") : (v.value ?? "")).font(.ahMono(.caption)).foregroundStyle(theme.muted).lineLimit(1)
                            }
                        }
                        .swipeActions { Button { removing = v } label: { Image(systemName: "trash") }.accessibilityLabel("Remove").tint(theme.swipe(\.danger)) }
                        .macContextMenu { Button("Remove…", systemImage: "trash", role: .destructive) { removing = v } }
                    }
                    Button("Add a Variable", systemImage: "plus") { editing = EnvVarDraft(name: "", value: "", secret: false) }
                } footer: {
                    Text("Every new session window starts with these. Secret values never come back to this device.")
                }
                if !state.exports.isEmpty {
                    AhSection("From subscriptions") {
                        ForEach(state.exports, id: \.name) { e in LabeledContent(e.name, value: e.subscription).font(.ahMono(.callout)) }
                    }
                }
                if !state.stale.isEmpty {
                    AhSection("Started before a change") {
                        ForEach(state.stale, id: \.uid) { s in
                            HStack {
                                VStack(alignment: .leading) {
                                    Text(s.title)
                                    if let why = s.restart { Text(why).font(.ah(.caption)).foregroundStyle(theme.muted) }
                                }
                                Spacer()
                                if s.restart == nil {
                                    Button(model.restarting.contains(s.uid) ? "Restarting…" : "Restart") { Task { await model.restart(s.uid) } }
                                        .buttonStyle(.borderless).disabled(model.restarting.contains(s.uid))
                                }
                            }
                        }
                        if model.ready.count > 1 { Button("Restart All \(model.ready.count)") { Task { await model.restartAll() } } }
                    }
                }
            } else if model.error != nil {
                // The banner above says why; a way to ask again, not a spinner that never stops.
                Button("Try Again", systemImage: "arrow.clockwise") { Task { await model.load() } }
            } else {
                ProgressView()
            }
        }
        .task { await model.load() }
        .sheet(item: $editing) { draft in
            EnvEditor(model: model, draft: draft) { editing = nil }
        }
        .confirmingRemoval($removing, title: { "Remove \($0.name)?" }, message: "New sessions start without it. A secret value can’t be shown again.") { v in Task { await model.remove(v) } }
    }
}

private struct EnvEditor: View {
    let model: EnvironmentSettings
    @State var draft: EnvironmentSection.EnvVarDraft
    let close: () -> Void

    var body: some View {
        NavigationStack {
            AhForm {
                TextField("NAME", text: $draft.name).font(.ahMono(.body)).textInputAutocapitalization(.characters).autocorrectionDisabled().disabled(draft.original != nil)
                if draft.secret {
                    SecureField(draft.original == nil ? "Value" : "New value (leave empty to keep)", text: $draft.value)
                } else {
                    TextField("Value", text: $draft.value, axis: .vertical).font(.ahMono(.body)).textInputAutocapitalization(.never).autocorrectionDisabled()
                }
                Toggle("Secret", isOn: $draft.secret)
            }
            .navigationTitle(draft.original ?? "New Variable")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(role: .cancel, action: close).keyboardShortcut(.cancelAction).tint(.primary) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        let value: String? = draft.secret && draft.original != nil && draft.value.isEmpty ? nil : draft.value
                        Task { if await model.save(name: draft.name, value: value, secret: draft.secret) { close() } }
                    }.keyboardShortcut(.return, modifiers: .command)
                    .disabled(draft.name.isEmpty)
                        .buttonStyle(.glassProminent)
                }
            }
        }
        .presentationDetents([.medium])
    }
}

// MARK: Search

private struct SearchSection: View {
    @Bindable var app: AppModel
    @State var model: SearchSettings
    @State private var confirmOff = false

    var body: some View {
        AhForm {
            #if targetEnvironment(macCatalyst)
            AhSection {
                Toggle("Index session titles in Spotlight", isOn: $app.preferences.macSpotlightIndexing)
            } header: {
                Text("Spotlight on this Mac")
            } footer: {
                Text("Only session titles and folder names are shared with Spotlight so you can jump to a session with ⌘Space. Message contents are never indexed. Turning this off removes all items immediately.")
            }
            #endif
            if let error = model.error { Banner(text: error, tone: .error).formBanner() }
            if let status = model.status {
                // Off deletes the index, so it asks first (as the web does); on is at once.
                Toggle("Full-text search", isOn: Binding(get: { status.enabled }, set: { on in
                    if on { Task { await model.setEnabled(true) } } else { confirmOff = true }
                }))
                AhSection("Index") {
                    LabeledContent("Transcripts", value: "\(status.sourcesIndexed) of \(status.sourcesKnown)")
                    LabeledContent("Entries", value: "\(status.entries)")
                    LabeledContent("Side chats", value: "\(status.chatEntries)")
                    if status.lastBuiltAt > 0 { LabeledContent("Built", value: Elapsed.format(Date(timeIntervalSince1970: status.lastBuiltAt / 1000), now: .now)) }
                    Button(status.building ? "Building…" : "Rebuild the Index") { Task { await model.rebuild() } }.disabled(status.building || !status.enabled)
                }
            } else if model.error != nil {
                // The banner above says why; a way to ask again, not a spinner that never stops.
                Button("Try Again", systemImage: "arrow.clockwise") { Task { await model.load() } }
            } else {
                ProgressView()
            }
        }
        .confirmationDialog("Turn Off Search?", isPresented: $confirmOff, titleVisibility: .visible) {
            Button("Turn Off and Delete the Index", role: .destructive) { Task { await model.setEnabled(false) } }
        } message: {
            Text("Searching stops on every device, and turning it on again rebuilds the index from the start.")
        }
        // Kept current while it's open, as the web's page is: a rebuild's counts and its
        // "Building…" moved on without it.
        .task {
            while !Task.isCancelled {
                await model.load()
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }
}

/// A token's secret, the one time it's shown: copy it, then it's gone.
private struct NewTokenCard: View {
    let name: String
    let secret: String
    let scene: SceneModel
    let done: () -> Void
    @Environment(\.theme) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label("“\(name)” is ready", systemImage: "checkmark.seal.fill")
                .font(.ah(.subheadline).weight(.semibold))
                .foregroundStyle(theme.done)
            Text(secret)
                .font(.ahMono(.callout))
                .textSelection(.enabled)
                .lineLimit(2)
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(theme.sunken, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            Text("Copy it now: it isn’t shown again, and this app doesn’t keep it.").font(.ah(.caption)).foregroundStyle(theme.muted)
            HStack {
                Button("Copy", systemImage: "doc.on.doc") {
                    UIPasteboard.general.setItems([[UIPasteboard.typeAutomatic: secret]], options: [.localOnly: true, .expirationDate: Date.now.addingTimeInterval(120)])
                    Haptics.success()
                    scene.toast("Copied. It clears from the clipboard in 2 minutes.")
                }
                .ahFilled()
                Spacer()
                Button("Done", action: done).ahQuiet()
            }
        }
        .padding(.vertical, 4)
    }
}

// MARK: System

private struct SystemSection: View {
    @State var model: SystemSettings
    @State var developer: DeveloperSettings
    let scene: SceneModel
    @State private var confirmRestart = false
    @State private var confirmUploads = false
    @State private var confirmRebuild = false
    @Environment(\.theme.inRow) private var theme

    var body: some View {
        AhForm {
            if let error = model.error { Banner(text: error, tone: .error).formBanner() }
            if let notice = model.notice { Banner(text: notice).formBanner() }
            if let hooks = model.hooks {
                AhSection {
                    LabeledContent("Claude", value: "\(hooks.claude.wired) of \(hooks.claude.of) hooks")
                    LabeledContent("Codex", value: hooks.codex.wired ? "Wired" : hooks.codex.otherNotify ? "Another notify program is set" : "Not wired")
                    let wired = hooks.claude.wired == hooks.claude.of && hooks.codex.wired
                    Button(wired ? "Remove the hooks" : "Install the hooks") { Task { await model.setHooks(install: !wired) } }
                    ForEach(model.messages, id: \.self) { Text($0).font(.ah(.caption)).foregroundStyle(theme.muted) }
                } header: {
                    Text("Agent hooks")
                } footer: {
                    Text("Hooks tell Agent House the moment an agent needs you or finishes, instead of reading its screen.")
                }
                if let audit = hooks.audit, !audit.isEmpty {
                    AhSection("Screen rules") {
                        ForEach(audit.keys.sorted(), id: \.self) { agent in
                            let a = audit[agent]!
                            VStack(alignment: .leading, spacing: 2) {
                                Text("\(agent): \(a.missed) missed of \(a.checked)")
                                if let last = a.last { Text("Last miss: \(last.ask)").font(.ah(.caption)).foregroundStyle(theme.muted).lineLimit(2) }
                            }
                        }
                        Button("Reset the Audit") { Task { await model.resetAudit() } }
                    }
                }
            }
            if let desktop = model.desktop {
                AhSection {
                    LabeledContent("In the app launcher", value: desktop.installed ? "Yes" : "No")
                    Button(desktop.installed ? "Remove from the launcher" : "Add to the launcher", systemImage: desktop.installed ? "minus.circle" : "plus.app") {
                        Task { await model.setDesktop(install: !desktop.installed) }
                    }
                    ForEach(model.desktopMessages, id: \.self) { Text($0).font(.ah(.caption)).foregroundStyle(theme.muted) }
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text("Hyprland shortcut").font(.ah(.subheadline))
                            Spacer()
                            Button("Copy") {
                                UIPasteboard.general.string = desktop.bind
                                Haptics.tap()
                                scene.toast("Copied the binding")
                            }
                            .buttonStyle(.borderless)
                        }
                        Text(desktop.bind)
                            .font(.ahMono(.caption))
                            .foregroundStyle(theme.text2)
                            .textSelection(.enabled)
                            .padding(8)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(theme.sunken, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    }
                } header: {
                    Text("Desktop")
                } footer: {
                    Text(desktop.omarchy
                        ? "On the host’s Omarchy desktop, Agent House opens \(desktop.url) in its own window from SUPER+SPACE. Paste the shortcut into ~/.config/hypr/bindings.conf to open it with SUPER+ALT+A."
                        : "On the host’s desktop, Agent House opens \(desktop.url) from the app launcher. The shortcut is for Hyprland’s bindings.conf.")
                }
            }
            if let hub = scene.hub { HostVersionSection(hub: hub, updater: hub.hostUpdate) }
            AhSection {
                Button("Clear uploaded files…", role: .destructive) { confirmUploads = true }
                Button("Restart Agent House…", role: .destructive) { confirmRestart = true }
                Button(role: .destructive) {
                    confirmRebuild = true
                } label: {
                    HStack {
                        Text(model.rebuilding ? "Building…" : "Rebuild and restart…")
                        if model.rebuilding { Spacer(); ProgressView() }
                    }
                }
                .disabled(model.rebuilding)
                if let log = model.buildLog {
                    VStack(alignment: .leading, spacing: 6) {
                        Label("The build failed; nothing was restarted.", systemImage: "exclamationmark.triangle.fill")
                            .font(.ah(.subheadline))
                            .foregroundStyle(theme.danger)
                        ScrollView(.horizontal) {
                            Text(log).font(.ahMono(.caption2)).foregroundStyle(theme.text2).textSelection(.enabled)
                        }
                        .frame(maxHeight: 180)
                    }
                }
            } header: {
                Text("Host")
            } footer: {
                Text("Rebuild clears the host’s web build, builds it again from its checkout, then restarts. Sessions keep running through both.")
            }
            DeveloperSections(model: developer, scene: scene)
            AhSection("This app") {
                LabeledContent("Version", value: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "—")
                LabeledContent("Build", value: Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "—")
            }
        }
        .task { await model.load() }
        .task { await developer.load() }
        .alert("Restart Agent House?", isPresented: $confirmRestart) {
            Button("Cancel", role: .cancel) {}
            Button("Restart", role: .destructive) { Task { await model.restartServer() } }
        } message: {
            Text("Sessions keep running in tmux; every device reconnects in a moment.")
        }
        .alert("Rebuild and restart Agent House?", isPresented: $confirmRebuild) {
            Button("Cancel", role: .cancel) {}
            Button("Rebuild and Restart", role: .destructive) { Task { await model.rebuild() } }
        } message: {
            Text("The web build is cleared and built again from the host’s checkout, which can take a few minutes. If it fails, nothing restarts and the build’s output shows here.")
        }
        .alert("Clear uploaded files?", isPresented: $confirmUploads) {
            Button("Cancel", role: .cancel) {}
            Button("Clear", role: .destructive) { Task { await model.clearUploads() } }
        } message: {
            Text("Files sent to agents are deleted from the host. Sessions that still reference them won’t find them.")
        }
    }
}

/// Settings → System → Version: what the host runs, whether it serves this app
/// (`AppProtocol.requires`), and an update from GitHub (`serverUpdate`), the same as the
/// Inbox banner's Fix. A host from before it gets the steps to run on it.
private struct HostVersionSection: View {
    let hub: HubStore
    let updater: HostUpdater
    @State private var confirmUpdate = false
    @Environment(\.theme) private var theme

    var body: some View {
        let canUpdate = hub.state(host: nil)?.supports("serverUpdate") ?? false
        // On a hub (`houseUpdate`): its other machines, each updated to the commit it moves to.
        let others = (hub.state(host: nil)?.supports("houseUpdate") ?? false) ? updater.others : []
        let missing = hub.hostBehind
        Group {
            AhSection {
                if let v = updater.version {
                    // What the server loaded; its checkout too, when that moved on without a restart.
                    if let running = v.running, running.commit != v.commit {
                        LabeledContent("Running", value: "\(running.short) · since \(Self.day(running.startedAt))")
                        LabeledContent("Checkout", value: "\(v.short) · \(Self.day(v.committedAt))")
                    } else {
                        LabeledContent("Running", value: "\(v.short) · \(Self.day(v.committedAt))")
                    }
                    Text(v.subject).font(.ah(.caption)).foregroundStyle(theme.muted).lineLimit(2)
                    if v.branch != "main" || !v.clean {
                        Label(v.branch == "main" ? "Has local changes" : "On \(v.branch.map { "branch \($0)" } ?? "a detached commit"), not main", systemImage: "exclamationmark.circle")
                            .font(.ah(.caption)).foregroundStyle(theme.limited)
                    }
                    if !v.appReleases.isEmpty { LabeledContent("App releases", value: v.appReleases.joined(separator: ", ")) }
                }
                LabeledContent("This app", value: missing.isEmpty ? "Fully served" : "Host is behind")
                if !missing.isEmpty {
                    Text("It doesn’t have \(AppProtocol.inWords(missing)) yet.").font(.ah(.caption)).foregroundStyle(theme.muted)
                }
                if canUpdate {
                    if let check = updater.check {
                        Text(check.summary).font(.ah(.caption)).foregroundStyle(check.blocked != nil || !check.missing.isEmpty || (check.behind == 0 && check.rebuild != nil) ? theme.limited : theme.muted)
                            .accessibilityIdentifier("hostVersion.check")
                    }
                    if let check = updater.check, check.behind == 0, !others.isEmpty {
                        let behind = updater.behindHere
                        Text(behind == 0 ? "Every machine is up to date with GitHub." : behind == 1 ? "One other machine is behind this one." : "\(behind) other machines are behind this one.")
                            .font(.ah(.caption)).foregroundStyle(behind == 0 ? theme.muted : theme.limited)
                            .accessibilityIdentifier("hostVersion.behindHere")
                    }
                    if updater.alreadyCurrent { Text("Already up to date; nothing restarted.").font(.ah(.caption)).foregroundStyle(theme.muted) }
                    if let error = updater.error { Text(error).font(.ah(.caption)).foregroundStyle(theme.danger) }
                    Button {
                        Task { await updater.lookForUpdate() }
                    } label: {
                        HStack {
                            Text(updater.phase == .checking ? "Checking…" : "Check for Updates")
                            if updater.phase == .checking { Spacer(); ProgressView() }
                        }
                    }
                    .disabled(updater.phase != .idle)
                    Button {
                        confirmUpdate = true
                    } label: {
                        HStack {
                            Text(updater.phase == .updating ? "Updating…" : updater.phase == .restarting ? "Restarting…" : updater.phase == .followingHouse ? "Updating Other Machines…" : others.isEmpty ? "Update Host…" : "Update Every Machine…")
                            if updater.phase == .updating || updater.phase == .restarting || updater.phase == .followingHouse { Spacer(); ProgressView() }
                        }
                    }
                    .disabled(updater.phase != .idle || HostUpdater.houseBusy(updater.version))
                    if let log = updater.buildLog {
                        VStack(alignment: .leading, spacing: 6) {
                            Label("The update didn’t build; the host went back to what it ran, and nothing restarted.", systemImage: "exclamationmark.triangle.fill")
                                .font(.ah(.subheadline))
                                .foregroundStyle(theme.danger)
                            ScrollView(.horizontal) {
                                Text(log).font(.ahMono(.caption2)).foregroundStyle(theme.text2).textSelection(.enabled)
                            }
                            .frame(maxHeight: 180)
                        }
                    }
                }
            } header: {
                Text("Version")
            } footer: {
                Text(canUpdate
                    ? "Update moves the host’s checkout to GitHub’s newest main, only if that has everything this app uses, then installs, builds and restarts. Only a clean main moves. Sessions keep running."
                    : "This host can’t update itself from the app yet. On the host, in Agent House’s checkout, run git pull --ff-only, pnpm build and systemctl --user restart ah.")
            }
            if !others.isEmpty, let v = updater.version {
                AhSection {
                    if v.house?.hub == "failed", let house = v.house {
                        Text("This machine’s update to \(String(house.to.prefix(8))) didn’t start, so no other machine was asked.")
                            .font(.ah(.caption)).foregroundStyle(theme.danger)
                    }
                    ForEach(others) { machine in
                        HouseMachineRow(machine: machine, house: v.house, goal: v.house.flatMap { $0.hub == "failed" ? nil : $0.to } ?? ((updater.check?.behind ?? 0) > 0 ? updater.check!.target.commit : v.runs))
                    }
                } header: {
                    Text("Other Machines")
                } footer: {
                    Text("Each machine updates to the commit this one moves to, from its own GitHub, and goes back by itself if its new server doesn’t start. One that’s away updates when it’s back.")
                }
            }
        }
        .task { if canUpdate { await updater.loadVersion() } }
        .alert(others.isEmpty ? "Update your host?" : "Update every machine?", isPresented: $confirmUpdate) {
            Button("Cancel", role: .cancel) {}
            Button(others.isEmpty ? "Update and Restart" : "Update Every Machine") { Task { await updater.update(house: !others.isEmpty) } }
        } message: {
            if !others.isEmpty {
                Text("This host updates first, then \(others.count == 1 ? "the other machine updates" : "the \(others.count) other machines update") to the same commit, each from its own GitHub. A machine whose new server doesn’t start goes back to what it ran and says why. That can take a few minutes; sessions keep running everywhere.")
            } else if let check = updater.check, check.behind == 0, check.rebuild != nil {
                Text("Your host builds its checkout as it is and Agent House restarts into it. That can take a few minutes; sessions keep running. If the build fails, it goes back to what it runs now.")
            } else {
                Text("Your host moves to GitHub’s newest main that has everything this app uses, installs and builds it, then Agent House restarts. That can take a few minutes; sessions keep running. If the build fails, it goes back to what it runs now.")
            }
        }
    }

    private static func day(_ iso: String) -> String {
        // A commit's time has no fraction of a second; a server's start (`running.startedAt`) does.
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions.insert(.withFractionalSeconds)
        guard let date = ISO8601DateFormatter().date(from: iso) ?? fractional.date(from: iso) else { return iso }
        return date.formatted(date: .abbreviated, time: .omitted)
    }

}

/// One other machine of the House on the hub's Version: the commit it runs, and its part in the
/// last House update (`apps/server/server/houseUpdate.ts`), as the web client says it.
private struct HouseMachineRow: View {
    let machine: HouseMachine
    let house: HouseUpdateState?
    /// The commit every machine goes to.
    let goal: String
    @Environment(\.theme) private var theme

    var body: some View {
        let failed = house != nil && house?.hub != "failed" && machine.update?.failed == true
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 6) {
                Text(machine.name).font(.ah(.subheadline)).fontWeight(.semibold)
                Text(machine.short).font(.ahMono(.caption)).foregroundStyle(theme.text2)
                if !machine.online { Text("· away").font(.ah(.caption)).foregroundStyle(theme.muted) }
                if machine.updates == false { Text("· by hand only").font(.ah(.caption)).foregroundStyle(theme.muted) }
            }
            Text(said).font(.ah(.caption)).foregroundStyle(failed ? theme.danger : theme.muted).fixedSize(horizontal: false, vertical: true)
        }
        // Two lines, clear of the cell's edges, as this page's other two-line rows.
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("hostVersion.machine")
    }

    private var said: String {
        let current = machine.commit == goal
        guard let house, house.hub != "failed", let u = machine.update else {
            return current ? "Up to date." : machine.online ? "Behind." : "Behind. Away: it updates when it’s back."
        }
        let why = (u.reason ?? "").split(separator: "\n").first.map { " Why: \($0)" } ?? ""
        switch u.phase {
        case "waiting": return machine.online ? "Waiting for this machine to finish updating." : "Away: it updates when it’s back."
        case "asked": return "Asked to update: installing and building…"
        case "updating": return "Restarting into the update…"
        case "updated": return "Updated to \(String(house.to.prefix(8)))."
        case "refused": return "Refused: \(u.reason ?? "it said no.")"
        case "failed": return "Its update failed.\(why)"
        case "rolled_back": return "Its new server didn’t start, so it went back to \(machine.short).\(why)"
        case "by_hand": return u.reason ?? "Update it by hand there once."
        default: return u.phase
        }
    }
}

// MARK: Developer

/// Settings → System → Developer: the host's log and this device's, each off until turned on;
/// a stretch of this device's sent to the host for an agent to read, or shared as a file.
private struct DeveloperSections: View {
    @Bindable var model: DeveloperSettings
    let scene: SceneModel
    @State private var confirmClear = false
    @State private var shared: SharedFile?
    @Environment(\.theme) private var theme

    var body: some View {
        if model.hostSupports {
            AhSection {
                Toggle("Keep a Log on the Host", isOn: Binding(get: { model.host?.server ?? false }, set: { on in Task { await model.setHost(on) } }))
                    .disabled(model.host == nil)
                if let host = model.host {
                    copyable(host.dir, toast: "Copied the folder")
                    ForEach(host.days, id: \.day) { day in
                        LabeledContent(day.day, value: "\(day.files.count == 1 ? "1 file" : "\(day.files.count) files"), \(ByteCountFormatter.string(fromByteCount: Int64(day.files.reduce(0) { $0 + $1.bytes }), countStyle: .file))")
                    }
                }
            } header: {
                Text("Developer · Host")
            } footer: {
                Text("A folder a day; folders older than the last \(model.host?.keepDays ?? 3) days are deleted. It holds the messages sent (their words, and their attachments’ sizes but never the files), every request, the queue, restarts and errors. Never passwords, tokens or cookies.")
            }
        }
        AhSection {
            Toggle("Keep a Log on This Device", isOn: Binding(get: { model.deviceOn }, set: { model.setDevice($0) }))
            if model.deviceOn || model.kept > 0 {
                Picker("Time", selection: $model.span) {
                    ForEach(DeveloperSettings.Span.allCases) { span in
                        Text(span.label).accessibilityLabel(span.name).tag(span)
                    }
                }
                .pickerStyle(.segmented)
                .accessibilityIdentifier("developer.span")
                if model.span == .range {
                    DatePicker("From", selection: $model.from, in: ...Date())
                    DatePicker("To", selection: $model.to, in: ...Date())
                }
                Text(model.badRange ? "The range ends before it starts." : "\(model.picked.count) of \(model.kept) entries in this time.")
                    .font(.ah(.caption))
                    .foregroundStyle(model.badRange ? theme.danger : theme.muted)
                TextField("What went wrong? (optional)", text: $model.note, axis: .vertical)
                    .lineLimit(1...4)
                if let saved = model.saved {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Sent. An agent on the host can read it at:").font(.ah(.caption)).foregroundStyle(theme.muted)
                        copyable(saved.file, toast: "Copied the path")
                    }
                }
                if model.hostSupports {
                    Button {
                        Task { await model.send() }
                    } label: {
                        HStack {
                            Label(model.sending ? "Sending…" : "Send to Host", systemImage: "arrow.up.doc")
                            if model.sending { Spacer(); ProgressView() }
                        }
                    }
                    .disabled(model.sending || model.badRange || model.picked.isEmpty)
                }
                Button("Share…", systemImage: "square.and.arrow.up") {
                    do { shared = SharedFile(url: try model.file()) } catch { scene.toast("Couldn’t write the log: \(error.localizedDescription)") }
                }
                .disabled(model.badRange || model.picked.isEmpty)
                Button("Clear This Device’s Log…", role: .destructive) { confirmClear = true }
                    .disabled(model.kept == 0)
            }
        } header: {
            Text("Developer · This Device")
        } footer: {
            Text("Kept on this device for 3 days: messages sent and their attachments’ sizes, each request and why one failed, the live connection and terminals dropping, the app going to the background.")
        }
        .onAppear { model.refresh() }
        .alert("Clear this device’s log?", isPresented: $confirmClear) {
            Button("Cancel", role: .cancel) {}
            Button("Clear", role: .destructive) { model.clear() }
        } message: {
            Text("Everything it kept is deleted from this device. Bundles already sent stay on the host.")
        }
        .sheet(item: $shared) { file in
            ActivitySheet(items: [file.url])
        }
        if let error = model.error { Banner(text: error, tone: .error).formBanner() }
    }

    private func copyable(_ text: String, toast: String) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(text)
                .font(.ahMono(.caption))
                .foregroundStyle(theme.text2)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button("Copy") {
                UIPasteboard.general.string = text
                Haptics.tap()
                scene.toast(toast)
            }
            .buttonStyle(.borderless)
        }
    }
}
