import LocalAuthentication
import SwiftUI
import UIKit

/// Pairing this device with a host: its tailnet address, a one-time setup code from a device
/// that's already signed in, and a name. The device's key is made here (Secure Enclave) and
/// only its public half leaves; nothing is trusted from the network until the host verifies
/// the code and the signature.
struct SetupView: View {
    let app: AppModel
    let done: (AccountSession) -> Void
    @State private var address = ""
    @State private var code = ""
    @State private var label = Self.defaultDeviceName
    @State private var busy = false

    private static var defaultDeviceName: String {
        #if targetEnvironment(macCatalyst)
        return DeviceDescriptor.thisMacName
        #else
        return UIDevice.current.name
        #endif
    }
    @State private var error: String?
    #if targetEnvironment(macCatalyst)
    private enum Mode: Hashable { case thisMac, remote }
    @State private var mode: Mode = .thisMac
    #endif
    @FocusState private var field: Field?
    @Environment(\.theme) private var theme
    @Environment(\.dismiss) private var dismiss

    enum Field { case address, code, label }

    /// The README's Install section: what a host is, how to run one, and how to pair this app with it.
    static let installGuide = URL(string: "https://github.com/ealush/agent-house#install")!

    /// Pairing again with a host that removed this device: its address is already known.
    private func prefill() {
        guard address.isEmpty, let known = app.pairAgainAddress else { return }
        address = known
        app.pairAgainAddress = nil
        #if targetEnvironment(macCatalyst)
        mode = .remote
        #endif
        field = .code
    }

    var body: some View {
        #if targetEnvironment(macCatalyst)
        macBody
        #else
        phoneBody
        #endif
    }

    /// iPhone and iPad: one form, the host's address and code.
    private var phoneBody: some View {
        NavigationStack {
            Form {
                AhSection {
                    VStack(spacing: 14) {
                        Image("AppMark")
                            .resizable()
                            .frame(width: 88, height: 88)
                            .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                            .shadow(color: theme.brand.opacity(0.35), radius: 18, y: 8)
                            .accessibilityHidden(true)
                        // One line where it fits; on a narrow phone or with large text, two, never "Agent Hou…".
                        ViewThatFits(in: .horizontal) {
                            Text("Connect to Agent House").lineLimit(1).fixedSize(horizontal: true, vertical: false)
                            Text("Connect to Agent House").multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                        }
                        .font(.ah(.title).weight(.bold))
                        Text("Agent House runs on a computer of yours, private on your tailnet. This device gets its own key, which you can remove from any other device.")
                            .font(.ah(.callout))
                            .foregroundStyle(theme.muted)
                            .multilineTextAlignment(.center)
                        // Someone who just installed the app has no host yet: the guide is how to make one.
                        Link(destination: Self.installGuide) {
                            HStack(spacing: 4) {
                                Text("No host yet? Set one up")
                                Image(systemName: "arrow.up.right").imageScale(.small)
                            }
                            .font(.ah(.callout).weight(.semibold))
                        }
                        .buttonStyle(.borderless)
                        .tint(theme.brand)
                        .accessibilityIdentifier("installGuide")
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 12)
                    .listRowBackground(Color.clear)
                }
                remoteSections
            }
            // A comfortable column on a big screen, not a form across the whole iPad.
            .frame(maxWidth: 600)
            .frame(maxWidth: .infinity)
            // ah's ground and cards from the first screen on, not the system's black and grey.
            .scrollContentBackground(.hidden)
            .background(theme.background.ignoresSafeArea())
            .navigationTitle(app.accounts.isEmpty ? "" : "Add a Host")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if !app.accounts.isEmpty {
                    ToolbarItem(placement: .cancellationAction) { Button(role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction).tint(.primary) }
                }
            }
            .onAppear {
                field = .address
                prefill()
            }
        }
        .interactiveDismissDisabled(app.accounts.isEmpty || busy)
    }

    #if targetEnvironment(macCatalyst)
    /// The Mac: This Mac or Another Host under one header, each a Mac form in a column with
    /// its button bottom right.
    private var macBody: some View {
        NavigationStack {
            Group {
                if mode == .thisMac {
                    LocalHostSetup(app: app, label: $label, done: done) { macHeader }
                } else {
                    MacSetupPage { macHeader } content: { macRemoteGroups } actions: { macConnectBar }
                }
            }
            .navigationTitle(app.accounts.isEmpty ? "" : "Add a Host")
            .navigationBarTitleDisplayMode(.inline)
            // The first window has nothing to put in a bar: the page starts at the top.
            .toolbar(app.accounts.isEmpty ? .hidden : .automatic, for: .navigationBar)
            .toolbar {
                if !app.accounts.isEmpty {
                    ToolbarItem(placement: .cancellationAction) { Button(role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction).tint(.primary) }
                }
            }
            .onAppear {
                // This Mac is already one of the hosts: what's left to add is another.
                if app.accounts.contains(where: { $0.origin == LocalHostConfig.defaultOrigin }) {
                    mode = .remote
                }
                #if DEBUG
                if ProcessInfo.processInfo.environment["AH_DEBUG_SETUP"] == "remote" { mode = .remote }
                #endif
                field = .address
                prefill()
            }
        }
        .interactiveDismissDisabled(app.accounts.isEmpty || busy)
    }

    private var macHeader: some View {
        VStack(spacing: 0) {
            Image("AppMark")
                .resizable()
                .frame(width: 64, height: 64)
                .clipShape(RoundedRectangle(cornerRadius: 14.5, style: .continuous))
                .shadow(color: theme.brand.opacity(0.3), radius: 12, y: 5)
                .accessibilityHidden(true)
            Text("Connect to Agent House")
                .font(.ah(.title).weight(.bold))
                .foregroundStyle(theme.text)
                .padding(.top, MacSpace.l)
            Text("Agent House runs on a computer of yours, private on your tailnet. This device gets its own key, which you can remove from any other device.")
                .font(.ah(.body))
                .foregroundStyle(theme.muted)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: 430)
                .padding(.top, MacSpace.s)
            Picker("Host location", selection: $mode) {
                Text("This Mac").tag(Mode.thisMac)
                Text("Another Host").tag(Mode.remote)
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .controlSize(.small)
            .frame(width: 240)
            .padding(.top, MacSpace.xl)
        }
        .frame(maxWidth: .infinity)
    }

    /// A host somewhere else, on the Mac: its address, a setup code and this Mac's name.
    @ViewBuilder
    private var macRemoteGroups: some View {
        MacFormGroup("Host", footer: Text("Run \(Text.code("tailscale serve status")) on the host to see its address. For a setup code, use Settings → Security → Issue a Setup Code on a device that’s signed in, or run \(Text.code("ah auth code")) on the host.")) {
            MacFieldRow("Address") {
                TextField("https://your-host.your-tailnet.ts.net", text: $address)
                    .textContentType(.URL)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .focused($field, equals: .address)
                    .onSubmit { field = .code }
                    .accessibilityIdentifier("hostAddress")
            }
            MacFieldRow("Setup code") {
                TextField("XXXXX-XXXXX", text: $code)
                    .font(.ahMono(.body))
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .textContentType(.oneTimeCode)
                    .focused($field, equals: .code)
                    .onSubmit { field = .label }
                    .accessibilityIdentifier("setupCode")
            }
            MacFieldRow("Device name") {
                TextField("Name", text: $label)
                    .focused($field, equals: .label)
                    .onSubmit { Task { await enroll() } }
                    .accessibilityIdentifier("deviceLabel")
            }
        }
        if let error {
            Banner(text: error, tone: .error)
                .accessibilityIdentifier("setupError")
        }
    }

    @ViewBuilder
    private var macConnectBar: some View {
        // Where a Mac assistant keeps its help: bottom left, away from the button that goes on.
        // This Mac's own page makes a host, so the guide is for one somewhere else.
        Link(destination: Self.installGuide) {
            HStack(spacing: MacSpace.xs) {
                Text("No host yet? Set one up")
                Image(systemName: "arrow.up.right").imageScale(.small)
            }
            .font(.ah(.footnote).weight(.medium))
        }
        .buttonStyle(.borderless)
        .tint(theme.accent)
        .accessibilityIdentifier("installGuide")
        Spacer()
        Button {
            Task { await enroll() }
        } label: {
            ZStack {
                // The word holds the button's width while a spinner stands in for it.
                Text("Connect").fontWeight(.semibold).opacity(busy ? 0 : 1)
                if busy { ProgressView().controlSize(.small).tint(theme.accentInk) }
            }
            .frame(minWidth: MacSpace.button)
        }
        .buttonStyle(.borderedProminent)
        .tint(theme.accentStrong)
        .keyboardShortcut(.defaultAction)
        .disabled(busy || address.trimmingCharacters(in: .whitespaces).isEmpty || code.trimmingCharacters(in: .whitespaces).isEmpty)
        .accessibilityIdentifier("connectHost")
    }
    #endif

    /// A host somewhere else: its address and a setup code from it.
    @ViewBuilder
    private var remoteSections: some View {
        AhSection {
            TextField("https://your-host.your-tailnet.ts.net", text: $address)
                .textContentType(.URL)
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .focused($field, equals: .address)
                .submitLabel(.next)
                .onSubmit { field = .code }
                .accessibilityIdentifier("hostAddress")
                .ahRow()
        } header: {
            Text("Host address")
        } footer: {
            Text("The HTTPS address Tailscale Serve gives Agent House on your host. `tailscale serve status` there shows it.")
        }
        AhSection {
            TextField("Setup code", text: $code)
                .font(.ahMono(.title3))
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
                .textContentType(.oneTimeCode)
                .focused($field, equals: .code)
                .submitLabel(.next)
                .onSubmit { field = .label }
                .accessibilityIdentifier("setupCode")
                .ahRow()
        } header: {
            Text("Setup code")
        } footer: {
            Text("On a device that’s already signed in: Settings → Security → Issue a Setup Code. On the host itself: `ah auth code`.")
        }
        AhSection("This device’s name") {
            TextField("Name", text: $label)
                .focused($field, equals: .label)
                .submitLabel(.go)
                .onSubmit { Task { await enroll() } }
                .accessibilityIdentifier("deviceLabel")
                .ahRow()
        }
        if let error {
            AhSection {
                Label(error, systemImage: "exclamationmark.triangle.fill")
                    .foregroundStyle(theme.danger)
                    .accessibilityIdentifier("setupError")
                    .ahRow()
            }
        }
        AhSection {
            Button {
                Task { await enroll() }
            } label: {
                Group {
                    if busy { ProgressView().tint(theme.accentInk) } else { Text("Connect").fontWeight(.semibold) }
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 4)
            }
            .buttonStyle(.borderedProminent).tint(theme.accentStrong)
            .buttonBorderShape(.capsule)
            .controlSize(.large)
            .disabled(busy || address.trimmingCharacters(in: .whitespaces).isEmpty || code.trimmingCharacters(in: .whitespaces).isEmpty)
            .accessibilityIdentifier("connectHost")
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets())
        }
    }

    private func enroll() async {
        guard !busy else { return }
        busy = true
        error = nil
        defer { busy = false }
        do {
            try await app.pair(address: address.trimmingCharacters(in: .whitespaces), code: code.trimmingCharacters(in: .whitespaces), label: label) { session in
                Haptics.success()
                done(session)
            } later: {
                await PushRegistrar.shared.registerIfAuthorized()
            }
        } catch {
            Haptics.failure()
            self.error = (error as? LocalizedError)?.errorDescription ?? APIError.wrap(error).message
        }
    }
}

/// An enrolled host whose sign-in ended (locked, expired, or ended from another device):
/// Face ID unlocks the device key, which signs a fresh challenge.
struct SignInView: View {
    let account: AccountSession
    let app: AppModel
    /// Forget this host here and open Setup on its address (a removed device).
    let pairAgain: () -> Void
    /// Open Setup to add another host or set up this Mac before signing in.
    var openSetup: (() -> Void)? = nil
    @Environment(\.theme) private var theme
    @State private var confirmForget = false
    #if targetEnvironment(macCatalyst)
    @State private var localHost = LocalHostManager.shared
    #endif

    var body: some View {
        VStack(spacing: 20) {
            Spacer()
            Image(systemName: "lock.shield").font(.system(size: 56)).foregroundStyle(theme.brand)
            Text(account.hostname).font(.ah(.title2).weight(.semibold))
            Text(account.origin).font(.ahMono(.footnote)).foregroundStyle(theme.muted)
            switch account.status {
            case .needsSignIn(let reason):
                if let reason { Text(reason).font(.ah(.callout)).foregroundStyle(theme.muted).multilineTextAlignment(.center) }
                Button {
                    Task { await account.signIn() }
                } label: {
                    Label("Sign in", systemImage: Self.authSymbol).frame(maxWidth: 280)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .tint(theme.accentStrong)
                .keyboardShortcut(.defaultAction)
                #if targetEnvironment(macCatalyst)
                if account.origin == LocalHostConfig.defaultOrigin, localHost.state == .installedStopped {
                    Button {
                        Task {
                            await localHost.start()
                            if localHost.state == .running { await account.signIn() }
                        }
                    } label: {
                        Label("Start Local Server & Sign In", systemImage: "play.circle").frame(maxWidth: 280)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.large)
                    .disabled(localHost.busy)
                }
                #endif
            case .signingIn:
                ProgressView("Signing in…")
            case .unenrolled(let reason):
                Text(reason).font(.ah(.callout)).foregroundStyle(theme.muted).multilineTextAlignment(.center)
                Button(action: pairAgain) {
                    Label("Pair Again", systemImage: "link").frame(maxWidth: 280)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .tint(theme.accentStrong)
                .keyboardShortcut(.defaultAction)
                Text("You’ll need a setup code from a device that’s still signed in, or `ah auth code` on the host.")
                    .font(.ah(.footnote))
                    .foregroundStyle(theme.faint)
                    .multilineTextAlignment(.center)
            case .signedIn:
                ProgressView()
            }
            Spacer()
            #if targetEnvironment(macCatalyst)
            if let openSetup, !app.accounts.contains(where: { $0.origin == LocalHostConfig.defaultOrigin }) {
                Button("Set up or connect to this Mac…", action: openSetup)
                    .font(.ah(.footnote))
            }
            #endif
            if case .needsSignIn = account.status {
                Button("Forget this host on this device…", role: .destructive) { confirmForget = true }.font(.ah(.footnote))
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(theme.background)
        .confirmationDialog("Forget \(account.hostname)?", isPresented: $confirmForget, titleVisibility: .visible) {
            Button("Forget", role: .destructive) { Task { await app.removeLocally(account) } }
        } message: {
            Text("This device’s key is deleted. The host still lists it until you remove it there.")
        }
        .task {
            #if targetEnvironment(macCatalyst)
            if account.origin == LocalHostConfig.defaultOrigin { await localHost.refresh() }
            #endif
            // Arriving locked from launch: ask for Face ID straight away, once.
            if case .needsSignIn(nil) = account.status { await account.signIn() }
        }
    }

    /// The way this device signs in: Face ID on a phone, Touch ID on a Mac (or an iPad with it).
    private static var authSymbol: String {
        let context = LAContext()
        _ = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        switch context.biometryType {
        case .faceID: return "faceid"
        case .touchID: return "touchid"
        case .opticID: return "opticid"
        default: return "lock.open"
        }
    }
}
