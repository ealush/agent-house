import SwiftUI

// In a session, how its own checkout's setup went (docs/spec/18-checkouts.md, CHK-7). Words: `SessionSetup.swift`.

/// Under a session's header, while its setup runs, and when it didn't go well: why, and what to do about it. The line you
/// agree to now stands over the button that runs it: the whole of it there or a press away. What it says scrolls, so that
/// with its buttons in sight it's never more than two fifths of its pane: the conversation is what that's for.
struct SetupBanner: View {
    let session: SessionModel
    let says: SetupWords.Says
    /// How tall the pane is that it stands in.
    let pane: CGFloat
    /// Put away until it goes wrong anew.
    let hide: () -> Void
    @Environment(\.theme) private var theme
    /// Its host's last answer: it stays while there's no newer one.
    @State private var said: SetupSaidDTO?
    /// Its host has answered, or can't.
    @State private var asked = false
    /// It couldn't be asked just now.
    @State private var lost = false
    @State private var asks = 0
    @State private var showing = false
    @State private var listing = false
    /// The line that's shown whole.
    @State private var opened: String?
    @State private var changing: CheckoutSetupModel?
    @State private var busy = false
    @State private var error: String?
    /// Run Again and Hide go through it: a press is for what stood here before it.
    @State private var door = AnswerDoor(moment: SetupWords.rest)
    @State private var resting = true

    /// What there is to press here, and where: the banner or what it opens, whatever came or went in it.
    private var standing: String { "\(session.ref) \(session.row?.dto.setup?.at ?? 0) \(again ?? 0) \(says.says) \(said.map { "\($0)" } ?? "") \(error ?? "") \(lost) \(showing) \(changing != nil)" }
    private var again: Double? { session.row?.dto.setup?.again }
    /// Its own machine alone has what it said, and runs it.
    private var there: String? { session.row?.dto.host?.name }
    /// It's over, and its machine is this one.
    private var over: Bool { says.since == nil && again == nil && there == nil }
    private var ran: Bool { over && says.bad && session.row?.dto.setup?.command != nil }
    private var reasoned: String { says.bad && again == nil ? said?.said.map(SetupWords.reason) ?? "" : "" }
    private var why: String { SetupWords.openly(reasoned) ?? "" }
    /// One that started without a setup has nothing to run again. What its project's is can be seen from here all the same.
    private var runnable: Bool { said?.command != nil && said?.now.command != nil }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 10) {
                AtMost(height: max(64, pane * 0.4 - (acts.isEmpty ? 24 : 76))) {
                    ViewThatFits(in: .vertical) {
                        words
                        ScrollView { words }
                    }
                }
                if says.since == nil, again == nil {
                    Button("Hide", systemImage: "xmark") { if door.takes(standing) { hide() } }
                        .labelStyle(.iconOnly).buttonStyle(.borderless).foregroundStyle(theme.muted).font(.ah(.footnote)).opacity(resting ? 0.45 : 1)
                        .frame(minWidth: MacCheck.on ? 24 : 44, minHeight: MacCheck.on ? 24 : 44, alignment: .topTrailing)
                }
            }
            if !acts.isEmpty { buttons }
        }
        .padding(12)
        .background(MacCheck.on ? theme.surface : theme.raised)
        .stands(standing, to: door, resting: $resting)
        .task(id: "\(says.says)\(again ?? 0)\(session.row?.dto.setup?.at ?? 0) \(asks)") { await look(until: true) }
        .sheet(isPresented: $showing) { SetupSaidSheet(session: session, code: says.failed ? says.exit : nil) }
        .sheet(item: $changing, onDismiss: { asks += 1 }) { CheckoutSetupSheet(model: $0) }
        .onChange(of: changing == nil) { _, gone in if gone { session.setupPageWent() } }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Setup")
    }

    private var words: some View {
        HStack(alignment: .top, spacing: 10) {
            if says.since != nil || again != nil {
                ProgressView().controlSize(.small).accessibilityHidden(true)
            } else {
                Image(systemName: says.failed ? "exclamationmark.circle.fill" : "exclamationmark.triangle")
                    .foregroundStyle(says.failed ? theme.danger : theme.limited).accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 6) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(says.title(again: again != nil)).font(.ah(.subheadline).weight(.semibold)).foregroundStyle(says.failed && again == nil ? theme.danger : theme.text)
                    // Of one that failed the reason leads; of another it's only the last that's known.
                    if says.failed, again == nil {
                        if !why.isEmpty { reason } else if let code = says.exit, asked || lost || !ran {
                            Text("Exit code \(code)").font(.ah(.caption)).foregroundStyle(theme.text)
                        }
                    }
                    Text(says.detail(again: again != nil, on: there) + more).font(.ah(.caption)).foregroundStyle(theme.muted).fixedSize(horizontal: false, vertical: true)
                    if !says.failed, !why.isEmpty { reason }
                }
                if let error { Text(error).font(.ah(.caption)).foregroundStyle(theme.danger).fixedSize(horizontal: false, vertical: true) }
                if lost, over {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(said == nil ? "What it said couldn’t be read." : "Its machine can’t be reached just now: this is what it said last.").foregroundStyle(theme.muted).fixedSize(horizontal: false, vertical: true)
                        Button("Try Again") { asks += 1 }.buttonStyle(.borderless).tint(theme.text).fontWeight(.medium).touchTarget()
                    }
                    .font(.ah(.caption))
                }
                if ran, let said { runs(said) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// What's known only once its host has answered.
    private var more: String {
        guard over, let said else { return "" }
        return (SetupWords.openly(reasoned) == nil ? " \(SetupWords.keyKept)" : "") + (ran && said.said == nil ? " What it said isn’t kept any more." : "") + (said.command == nil && said.now.command != nil ? " That’s answered by now: new sessions get it." : "")
    }

    private var reason: some View {
        Text(why).font(.ahMono(.caption)).foregroundStyle(theme.text).lineLimit(6).truncationMode(.tail).fixedSize(horizontal: false, vertical: true)
    }

    /// What Run Again runs, where, and with what.
    @ViewBuilder private func runs(_ said: SetupSaidDTO) -> some View {
        if let line = said.now.command {
            // The very line that ran is whole behind What It Said.
            if line == said.command, said.said != nil {
                Text(line).font(.ahMono(.caption)).foregroundStyle(theme.text).textSelection(.enabled).lineLimit(1).truncationMode(.tail).accessibilityLabel("Runs \(line)")
            } else {
                SetupRows(all: Binding { opened == line } set: { opened = $0 ? line : nil }) { Text(line).font(.ahMono(.caption)).foregroundStyle(theme.text).textSelection(.enabled) }.accessibilityLabel("Runs \(line)")
            }
            if let root = said.now.root { Text("in \(root)").font(.ah(.caption)).foregroundStyle(theme.muted).fixedSize(horizontal: false, vertical: true).accessibilityLabel("In the folder \(root)") }
            if let env = said.now.env, !env.rows.isEmpty {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text("with \(SetupWords.count(env.rows.count))").foregroundStyle(theme.muted)
                    Button(listing ? "Hide" : "Show") { listing.toggle() }.buttonStyle(.borderless).tint(theme.text).fontWeight(.medium).touchTarget()
                        .accessibilityLabel(listing ? "Hide the variables" : "Show the variables")
                }
                .font(.ah(.caption))
                if listing { SetupVariables(lines: env.rows, font: .ahMono(.caption)).foregroundStyle(theme.text2).accessibilityLabel("With these variables") }
            }
        } else if error == nil {
            Text(said.now.why ?? "There’s no command to run.").font(.ah(.caption)).foregroundStyle(theme.text2).fixedSize(horizontal: false, vertical: true)
        }
    }

    private struct Act: Identifiable {
        let id: String
        /// It runs something, not only opens it.
        var runs = false
        let does: @MainActor () -> Void
    }
    /// What can be done about it: the first of these is in sight whatever there's room for.
    private var acts: [Act] {
        if again != nil { return there == nil ? [Act(id: "Watch It") { session.panel = .terminal }] : [] }
        guard over, let said else { return [] }
        var acts: [Act] = []
        if runnable, let line = said.now.command { acts.append(Act(id: busy ? "Starting…" : line == said.command ? "Run Again" : "Run This One", runs: true) { if door.takes(standing) { Task { await run(line, said.now.env?.id) } } }) }
        if let project = said.now.project { acts.append(Act(id: runnable ? "Change It" : "Look at Its Setup") { Task { await change(project) } }) }
        if said.said != nil { acts.append(Act(id: "What It Said") { showing = true }) }
        return acts
    }

    /// All of them where there's a row for them; else the first, and the others behind a menu beside it.
    private var buttons: some View {
        ViewThatFits(in: .horizontal) {
            if pane >= 500 { HStack(spacing: 8) { ForEach(acts) { button($0) } }.fixedSize() }
            HStack(spacing: 8) {
                if let first = acts.first { button(first) }
                if acts.count > 1 {
                    Menu {
                        ForEach(acts.dropFirst()) { act in Button(act.id, action: act.does) }
                    } label: {
                        Image(systemName: "ellipsis").frame(minWidth: MacCheck.on ? nil : 22, minHeight: MacCheck.on ? nil : 30)
                    }
                    .accessibilityLabel("More About This Setup")
                }
            }
        }
        .buttonStyle(.bordered).controlSize(MacCheck.on ? .small : .regular).tint(theme.text).font(.ah(.footnote).weight(.medium))
        .disabled(busy)
    }

    private func button(_ act: Act) -> some View {
        Button(action: act.does) { Text(act.id).frame(minHeight: MacCheck.on ? nil : 30) }.opacity(act.runs && resting ? 0.45 : 1)
    }

    /// What its host says of it. `until`: asked again until it's back.
    private func look(until: Bool = false) async {
        guard over else { return (said, asked, lost) = (nil, false, false) }
        repeat {
            do {
                (said, asked, lost) = (try await session.api.setupSaid(session.ref), true, false)
            } catch {
                guard !Task.isCancelled else { return }
                guard APIError.wrap(error).isAway else { return (said, asked, lost) = (nil, true, false) }
                lost = true
                guard until else { return }
                try? await Task.sleep(for: .seconds(5))
            }
        } while lost && !Task.isCancelled
    }

    /// Once, however quick the next press comes: until its answer is here, and what stands here is what's agreed to now.
    private func run(_ line: String, _ env: String?) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        error = await session.setUpAgain(line, env: env)
        // Another line is agreed to by now, or none: that's what stands here then.
        if error != nil { await look() }
    }

    /// `project`: its own, by the host's word. The folder its window is in can be another's.
    private func change(_ project: String) async {
        do {
            changing = CheckoutSetupModel(api: session.api, cwd: project, view: try await session.api.checkoutSetup(project)) { _ in }
            error = nil
        } catch { self.error = APIError.wrap(error).message }
    }
}

/// Six rows of it; the rest of a longer one is a press away.
private struct SetupRows<Words: View>: View {
    @Binding var all: Bool
    @ViewBuilder let words: Words
    @Environment(\.theme) private var theme
    @State private var shown: CGFloat = 0
    @State private var whole: CGFloat = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            words
                .lineLimit(all ? nil : 6).truncationMode(.tail).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { shown = $0 }
                .background(alignment: .top) {
                    words.fixedSize(horizontal: false, vertical: true).hidden().accessibilityHidden(true)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { whole = $0 }
                }
            if all || whole > shown + 1 {
                Button(all ? "Show Less" : "Show All of It") { all.toggle() }
                    .font(.ah(.caption).weight(.medium)).buttonStyle(.borderless).tint(theme.text).touchTarget()
            }
        }
    }
}

/// As tall as what's in it, and never taller than `height`.
private struct AtMost: Layout {
    let height: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let whole = subviews.first?.sizeThatFits(ProposedViewSize(width: proposal.width, height: nil)) ?? .zero
        return CGSize(width: proposal.width ?? whole.width, height: min(whole.height, height))
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
    }
}

private extension APIError {
    /// Its host can't be reached just now, which says nothing of what it would answer.
    var isAway: Bool {
        switch self {
        case .transport, .cancelled: true
        case .server(let status, _): status >= 502
        default: false
        }
    }
}

/// The end of what a setup that failed printed, with its command.
private struct SetupSaidSheet: View {
    let session: SessionModel
    /// How it ended, when that was with an error.
    let code: Int?
    @State private var said: SetupSaidDTO?
    @State private var error: String?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.theme) private var theme

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if let said {
                        Text(said.command ?? "").font(.ahMono(.callout)).foregroundStyle(theme.text2)
                        Divider()
                        if said.cut { Text("Its end; there was more before it.").font(.ah(.caption)).foregroundStyle(theme.muted) }
                        if let words = said.said, !words.isEmpty {
                            Text(words).font(theme.mono).foregroundStyle(theme.text)
                        } else {
                            Text(said.said == nil ? "What it said isn’t kept any more. Run it again to see." : "It said nothing.").foregroundStyle(theme.muted)
                        }
                        if let code { Text("It ended with exit code \(code).").font(.ah(.caption)).foregroundStyle(theme.muted) }
                    } else if let error {
                        Banner(text: error, tone: .error)
                    } else {
                        ProgressView().frame(maxWidth: .infinity)
                    }
                }
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding()
            }
            .background(theme.surface)
            .sheetTitle("What the Setup Said")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .ahClose) { Button(role: .close) { dismiss() }.keyboardShortcut(.cancelAction).tint(.primary) }
            }
        }
        .presentationDetents([.medium, .large])
        .task {
            do { said = try await session.api.setupSaid(session.ref) } catch { self.error = APIError.wrap(error).message }
        }
    }
}
