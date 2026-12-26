#if targetEnvironment(macCatalyst)
import SwiftUI

// Review on a Mac. The window's bar has the layer's title and the stack's actions; the stack's order
// and how far it's read are said once, by the rail; the layer's page is a row of tabs over its code.

// MARK: The list

/// One stack: its title and where it goes, what it holds, what's wrong with it, how far it's read.
struct MacStackRow: View {
    let stack: StackSummary
    var removing = false
    var fetching = false
    let open: () -> Void
    /// Set when the whole stack is read and the next layer can land.
    var merge: (() -> Void)? = nil
    /// What its right-click menu holds, on its ··· too.
    let actions: AnyView
    @State private var hovering = false
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(spacing: MacSpace.m) {
            Button(action: open) {
                HStack(spacing: MacSpace.m) {
                    VStack(alignment: .leading, spacing: MacSpace.line) {
                        MacNamed(spacing: 6) {
                            Text(stack.title).font(.ah(.body).weight(.rests)).foregroundStyle(theme.text)
                        } detail: {
                            Text("\(stack.repo) → \(stack.trunk)").font(.ah(.caption)).foregroundStyle(theme.muted)
                        }
                        HStack(spacing: MacSpace.s) {
                            ForEach(Array(facts.enumerated()), id: \.offset) { _, fact in Text(fact.words).foregroundStyle(fact.color) }
                        }
                        .font(.ah(.callout)).monospacedDigit()
                    }
                    .lineLimit(1)
                    Spacer(minLength: MacSpace.m)
                    if removing {
                        ProgressView().controlSize(.mini)
                    } else if merge == nil {
                        Text(stack.state == "open" ? "\(read) of \(stack.layers) reviewed" : "Done")
                            .font(.ah(.callout)).monospacedDigit().foregroundStyle(theme.muted).fixedSize()
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            if let merge {
                Button(action: merge) {
                    HStack(spacing: 6) {
                        if fetching { ProgressView().controlSize(.mini) }
                        Text("Merge into \(stack.trunk)…")
                    }
                }
                .ahQuiet()
                .disabled(fetching)
                .accessibilityIdentifier("stack-merge-ready:\(stack.id)")
            }
            Menu { actions } label: {
                Image(systemName: "ellipsis").font(.system(size: 14, weight: .regular)).foregroundStyle(theme.text2)
                    .frame(width: 28, height: 28).contentShape(Rectangle())
                    .ahHover(mac: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
            .menuStyle(.button).buttonStyle(.plain).fixedSize()
            .opacity(hovering ? 1 : 0)
            .accessibilityLabel("Actions for \(stack.title)")
        }
        .padding(.leading, MacSpace.l)
        .padding(.trailing, MacSpace.s)
        .frame(minHeight: 52)
        .opacity(removing ? 0.55 : 1)
        .ahHover(mac: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .onHover { hovering = $0 }
        .contextMenu { actions }
        .disabled(removing)
    }

    private var read: Int { stack.spine.filter { $0.status == .approved || $0.status == .merged }.count }

    private var facts: [(words: String, color: Color)] {
        var out: [(String, Color)] = []
        if let files = stack.files, files > 0 {
            out.append(("\(files) file\(files == 1 ? "" : "s")", theme.muted))
            out.append(("+\(stack.additions ?? 0)", theme.done))
            out.append(("−\(stack.deletions ?? 0)", theme.danger))
        }
        switch stack.checks?.outcome {
        case .failing: let n = stack.checks?.fail ?? 1; out.append(("\(n) check\(n == 1 ? "" : "s") failing", theme.danger))
        case .pending: out.append(("Checks running", theme.run))
        default: break
        }
        if let n = stack.blockingFindings, n > 0 { out.append(("\(n) blocking", theme.danger)) }
        else if let n = stack.openFindings, n > 0 { out.append(("\(n) finding\(n == 1 ? "" : "s") open", theme.text2)) }
        let back = stack.spine.filter { $0.status == .rereview }.count
        if back > 0 { out.append(("\(back) to read again", theme.accent)) }
        return out
    }
}

// MARK: The rail

/// The stack, once: its name and how far it's read, then its layers as they're built, `main` at the
/// bottom and the newest on top. Reading goes up it, and so do ⌥⌘↑, ↑ and k.
struct MacStackRail: View {
    let scene: SceneModel
    let model: ReviewModel
    let stack: ReviewStack
    @FocusState private var focused: Bool
    @Environment(\.theme) private var theme

    private var layers: [Layer] { stack.layers.reversed() }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Button { scene.reviewAbout = true } label: {
                    Text("Stack · \(StackWords.progress(stack))").font(.ah(.caption).weight(.semibold)).monospacedDigit()
                        .foregroundStyle(scene.reviewAbout ? theme.text : theme.text2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, MacSpace.s).frame(height: 28)
                    .background { if scene.reviewAbout { MacInboxRow.lit(theme) } }
                    .contentShape(Rectangle())
                    .ahHover(mac: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
                .buttonStyle(.plain)
                .help("\(stack.title)\nWhat it’s for, its sessions, decisions and plan")
                .accessibilityLabel("\(stack.title), \(StackWords.progress(stack))")
                .accessibilityHint("Shows the stack’s details")
                .padding(.bottom, MacSpace.xs)
                ForEach(Array(layers.enumerated()), id: \.element.pr) { index, layer in
                    MacRailRow(layer: layer, first: index == 0, selected: !scene.reviewAbout && model.selectedPR == layer.pr) { pick(layer) }
                        .contextMenu {
                            LinkButtons(place: Place(.review(ReviewRoute(stack: stack.id, pr: layer.pr))), scene: scene)
                            if let url = URL(string: layer.url) { Link(destination: url) { Label("Open on GitHub", systemImage: "safari") } }
                        }
                }
                // What it all lands on.
                HStack(spacing: MacSpace.s) {
                    MacRailNode(line: .top) { Circle().fill(theme.faint).frame(width: 6, height: 6) }
                    Text(stack.trunk).font(.ahMono(.caption)).foregroundStyle(theme.muted)
                }
                .frame(height: 32)
                .padding(.horizontal, MacSpace.s)
                .accessibilityElement(children: .combine)
                .accessibilityLabel("Onto \(stack.trunk)")
                if let error = stack.syncError {
                    Text(error).font(.ah(.caption)).foregroundStyle(theme.danger).padding(MacSpace.s)
                }
            }
            .padding(MacSpace.s)
        }
        .scrollBounceBehavior(.basedOnSize)
        .focusable()
        .focused($focused)
        .focusEffectDisabled()
        .onKeyPress(phases: .down) { press in
            switch press.key {
            case .upArrow, KeyEquivalent("k"): return walk(1) ? .handled : .ignored
            case .downArrow, KeyEquivalent("j"): return walk(-1) ? .handled : .ignored
            default: return .ignored
            }
        }
        .onAppear { focused = true }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Layers, newest first")
    }

    private func pick(_ layer: Layer) {
        scene.reviewAbout = false
        Task { await model.select(layer.pr) }
    }

    private func walk(_ up: Int) -> Bool {
        guard let next = model.neighbor(up) else { return false }
        pick(next)
        return true
    }
}

enum StackWords {
    /// "1 of 3 reviewed", or that it's all read.
    static func progress(_ stack: ReviewStack) -> String {
        let live = stack.layers.filter { $0.status != .closed && $0.status != .skipped }
        let read = live.filter { $0.status == .approved || $0.status == .merged }.count
        return live.isEmpty ? "No open layers" : read == live.count ? "All \(read) reviewed" : "\(read) of \(live.count) reviewed"
    }

    /// What's out of the ordinary about a layer, and only that: nothing said, it's yours to read.
    static func exceptions(_ layer: Layer) -> [(words: String, tone: Tone)] {
        var out: [(String, Tone)] = []
        switch layer.status {
        case .rereview: out.append(("Changed since your review", .needs))
        case .changes: out.append(("Changes to send", .needs))
        case .fixing: out.append(("Being fixed", .busy))
        case .merged: out.append(("Merged", .quiet))
        case .closed: out.append(("Closed", .quiet))
        case .skipped: out.append(("Skipped", .quiet))
        case .approved, .unreviewed: break
        }
        guard layer.state == "open" else { return out }
        switch layer.checks.outcome {
        case .failing: out.append(("\(layer.checks.fail) check\(layer.checks.fail == 1 ? "" : "s") failing", .bad))
        case .pending: out.append(("Checks running", .busy))
        default: break
        }
        if layer.needs == "conflict" { out.append(("Conflicts", .bad)) }
        if layer.blocking > 0 { out.append(("\(layer.blocking) blocking", .bad)) }
        else if layer.open > 0 { out.append(("\(layer.open) finding\(layer.open == 1 ? "" : "s") open", .plain)) }
        if layer.draft { out.append(("Draft", .quiet)) }
        return out
    }

    enum Tone { case bad, busy, needs, plain, quiet }

    static func color(_ tone: Tone, _ theme: Theme) -> Color {
        switch tone {
        case .bad: theme.danger
        case .busy: theme.run
        case .needs: theme.accent
        case .plain: theme.text2
        case .quiet: theme.muted
        }
    }
}

/// A node on the rail's one line.
private struct MacRailNode<Mark: View>: View {
    enum Line { case both, top, bottom }
    var line = Line.both
    @ViewBuilder var mark: Mark
    @Environment(\.theme) private var theme

    var body: some View {
        VStack(spacing: 3) {
            Rectangle().fill(line == .bottom ? .clear : theme.lineStrong).frame(width: 1)
            mark.frame(width: 14, height: 14)
            Rectangle().fill(line == .top ? .clear : theme.lineStrong).frame(width: 1)
        }
        .frame(width: 14)
        .accessibilityHidden(true)
    }
}

private struct MacRailRow: View {
    let layer: Layer
    let first: Bool
    let selected: Bool
    let pick: () -> Void
    @Environment(\.theme) private var theme

    var body: some View {
        Button(action: pick) {
            HStack(spacing: MacSpace.s) {
                MacRailNode(line: first ? .bottom : .both) { mark }
                VStack(alignment: .leading, spacing: MacSpace.line) {
                    Text(layer.title).font(.ah(.body).weight(selected ? .semibold : .regular)).foregroundStyle(theme.text)
                        .lineLimit(2).multilineTextAlignment(.leading)
                    Text(facts).font(.ah(.caption)).monospacedDigit().lineLimit(2).multilineTextAlignment(.leading)
                }
                .padding(.vertical, 7)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, MacSpace.s)
            .frame(minHeight: 48)
            .background { if selected { MacInboxRow.lit(theme) } }
            .contentShape(Rectangle())
            .ahHover(mac: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(layer.name), \(layer.title), \(layer.status.word)")
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }

    /// Hollow, to read; a check, read; the branches joined, merged.
    @ViewBuilder private var mark: some View {
        switch layer.status {
        case .approved: Image(systemName: "checkmark.circle.fill").font(.system(size: 13)).foregroundStyle(theme.done)
        case .merged: Image(systemName: "arrow.triangle.merge").font(.system(size: 11, weight: .semibold)).foregroundStyle(theme.muted)
        case .rereview, .changes: Circle().strokeBorder(theme.accent, lineWidth: 1.5).frame(width: 11, height: 11)
        case .fixing: Circle().strokeBorder(theme.run, lineWidth: 1.5).frame(width: 11, height: 11)
        case .closed, .skipped: Image(systemName: "minus.circle").font(.system(size: 12)).foregroundStyle(theme.faint)
        case .unreviewed: Circle().strokeBorder(theme.muted, lineWidth: 1.5).frame(width: 11, height: 11)
        }
    }

    private var facts: AttributedString {
        var out = AttributedString("#\(String(layer.pr))")
        out.foregroundColor = theme.muted
        for (words, tone) in StackWords.exceptions(layer) {
            var gap = AttributedString(" · "); gap.foregroundColor = theme.faint
            var part = AttributedString(words); part.foregroundColor = StackWords.color(tone, theme)
            out += gap + part
        }
        return out
    }
}

/// The rail as a menu, where the page is too narrow to stand it beside the code.
struct MacRailMenu: View {
    let scene: SceneModel
    let model: ReviewModel
    let stack: ReviewStack
    @Environment(\.theme) private var theme

    var body: some View {
        Menu {
            ForEach(Array(stack.layers.reversed())) { layer in
                Toggle(isOn: Binding(get: { !scene.reviewAbout && layer.pr == model.selectedPR }, set: { _ in
                    scene.reviewAbout = false
                    Task { await model.select(layer.pr) }
                })) {
                    Text(layer.title)
                    Text((["#\(String(layer.pr))"] + (layer.status == .approved ? ["Reviewed"] : []) + StackWords.exceptions(layer).map(\.words)).joined(separator: " · "))
                }
            }
            MenuSection("Onto \(stack.trunk)") {
                Button("Stack Details") { scene.reviewAbout = true }
            }
        } label: {
            HStack(spacing: MacSpace.xs) {
                Text(StackWords.progress(stack)).font(.ah(.callout).weight(.rests)).monospacedDigit()
                Image(systemName: "chevron.down").font(.system(size: 9, weight: .semibold))
            }
            .foregroundStyle(theme.text2)
            .padding(.horizontal, MacSpace.s).frame(height: 28)
            .contentShape(Rectangle())
            .ahHover(mac: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .menuOrder(.fixed).menuStyle(.button).buttonStyle(.plain).fixedSize()
        .help("The stack’s layers")
        .accessibilityLabel("Layers, \(StackWords.progress(stack))")
    }
}

extension EnvironmentValues {
    /// The page has no room for the rail: its tabs start with the rail's menu.
    @Entry var macRailFolded = false
}

// MARK: The stack's details

/// What a layer's page needn't say: what the stack is for, the sessions behind it, its decisions and plan.
struct MacStackDetails: View {
    let scene: SceneModel
    let model: ReviewModel
    let stack: ReviewStack
    var context = false
    var readies = false
    @State private var decision = ""
    @Environment(\.macRailFolded) private var folded
    @Environment(\.theme) private var theme

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: MacSpace.xl) {
                VStack(alignment: .leading, spacing: MacSpace.s) {
                    if folded { MacRailMenu(scene: scene, model: model, stack: stack).padding(.leading, -MacSpace.s) }
                    HStack(spacing: MacSpace.s) {
                        let files = stack.layers.reduce(0) { $0 + ($1.current?.files ?? 0) }
                        Text("\(stack.layers.count) layer\(stack.layers.count == 1 ? "" : "s"), \(files) file\(files == 1 ? "" : "s")").foregroundStyle(theme.muted)
                        Text("+\(stack.layers.reduce(0) { $0 + ($1.current?.additions ?? 0) })").foregroundStyle(theme.done)
                        Text("−\(stack.layers.reduce(0) { $0 + ($1.current?.deletions ?? 0) })").foregroundStyle(theme.danger)
                    }
                    .font(.ah(.callout)).monospacedDigit()
                    if let origin = stack.origin { session("Made in", origin) }
                    if let owner = stack.owner, owner.uid != stack.origin?.uid { session("Fixes go to", owner) }
                    HStack(spacing: MacSpace.s) {
                        if let next {
                            Button("Review #\(String(next.pr))") {
                                scene.reviewAbout = false
                                Task { await model.select(next.pr) }
                            }
                            .buttonStyle(MacRaisedStyle())
                            .keyboardShortcut(.return, modifiers: .command)
                            .help("\(next.title) (⌘↩)")
                        }
                        if readies, !model.drafts.isEmpty { StackReadyButton(scene: scene, model: model, stack: stack) }
                    }
                    .padding(.top, MacSpace.s)
                }
                if let purpose, !purpose.isEmpty {
                    part("What it’s for") { ReviewDescription(bodyText: purpose) }
                }
                part("Decisions") {
                    ForEach(stack.decisions) { decision in
                        HStack(alignment: .firstTextBaseline, spacing: MacSpace.s) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(decision.text).font(.ah(.body)).fixedSize(horizontal: false, vertical: true)
                                if let origin = decision.origin { Text(origin).font(.ah(.caption)).foregroundStyle(theme.muted) }
                            }
                            Spacer(minLength: MacSpace.s)
                            Button { Task { await model.removeDecision(decision.id) } } label: { Image(systemName: "xmark").font(.system(size: 11, weight: .medium)).foregroundStyle(theme.muted).frame(width: 24, height: 24).contentShape(Rectangle()) }
                                .buttonStyle(.plain).help("Unpin").accessibilityLabel("Unpin \(decision.text)")
                        }
                    }
                    TextField("Pin a decision the whole stack follows", text: $decision)
                        .textFieldStyle(.plain).font(.ah(.body))
                        .padding(.horizontal, 10).frame(height: 32)
                        .background(theme.text.opacity(0.05), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .onSubmit {
                            let text = decision.trimmingCharacters(in: .whitespacesAndNewlines)
                            decision = ""
                            if !text.isEmpty { Task { await model.addDecision(text) } }
                        }
                }
                if stack.planPath != nil {
                    part("Plan") {
                        if let plan = model.plan?.text { MarkdownView(GitHubHTML.remembered(plan), compact: true).environment(\.dropsDeadLinks, true) } else { ProgressView().controlSize(.small) }
                    }
                }
            }
            .frame(maxWidth: 752, alignment: .leading)
            .padding(.horizontal, MacSpace.l).padding(.vertical, MacSpace.xl)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .scrollBounceBehavior(.basedOnSize)
        .task(id: stack.id) {
            if let root = stack.layers.first { await model.context.load(stack: stack.id, pr: root.pr, head: root.headSha, supported: context) }
            if stack.planPath != nil { await model.loadPlan() }
        }
        .accessibilityIdentifier("review-stack-about")
    }

    /// The first pull request says it, unless there's a plan (shown whole, under it).
    private var purpose: String? {
        guard stack.planPath == nil, let root = stack.layers.first else { return nil }
        return model.context.entry(stack: stack.id, pr: root.pr)?.value?.github?.body?.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Where to start: what came back, else the lowest layer you haven't read, else the next to merge.
    private var next: Layer? {
        let open = stack.layers.filter { $0.state == "open" }
        return open.first { $0.status == .rereview || $0.status == .changes } ?? open.first { $0.status == .unreviewed } ?? stack.next.flatMap { pr in stack.layers.first { $0.pr == pr } }
    }

    private func session(_ words: String, _ owner: StackOwner) -> some View {
        MacSessionLink(words: words, owner: owner) { scene.open(owner.key) }
    }

    private func part<C: View>(_ title: String, @ViewBuilder _ content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: MacSpace.s) {
            Text(title).font(ReviewHeading.font).foregroundStyle(ReviewHeading.color(theme)).accessibilityAddTraits(.isHeader)
            content()
        }
    }
}

/// "Made in ✳ Payments review": the session, a click from opening.
struct MacSessionLink: View {
    let words: String
    let owner: StackOwner
    let open: () -> Void
    @Environment(\.theme) private var theme

    var body: some View {
        Button(action: open) {
            HStack(spacing: 6) {
                Text(words).foregroundStyle(theme.muted)
                AgentMark(agent: owner.agent, size: 14, bare: true)
                Text(owner.title).foregroundStyle(theme.text2).lineLimit(1)
            }
            .font(.ah(.callout))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help("Open \(owner.title)")
        .accessibilityLabel("Open \(owner.title)")
    }
}

// MARK: The layer's page

/// A tab: its word, on the neutral ground of whatever is picked when it's the one shown.
struct MacTab: View {
    let title: String
    let on: Bool
    let pick: () -> Void
    @Environment(\.theme) private var theme

    var body: some View {
        Button(action: pick) {
            Text(title)
                .font(.ah(.body).weight(on ? .semibold : .regular))
                .foregroundStyle(on ? theme.text : theme.text2)
                .fixedSize()
                .padding(.horizontal, MacSpace.s)
                .frame(height: 28)
                .background { if on { MacInboxRow.lit(theme) } }
                .contentShape(Rectangle())
                .ahHover(mac: MacInboxRow.shape)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// A control on the tabs' row that is a menu: its value and a small chevron.
struct MacBarMenu<Items: View>: View {
    let title: String
    let help: String
    @ViewBuilder var items: Items
    @Environment(\.theme) private var theme

    var body: some View {
        Menu { items } label: {
            HStack(spacing: MacSpace.xs) {
                Text(title).font(.ah(.callout).weight(.rests)).monospacedDigit().lineLimit(1)
                Image(systemName: "chevron.down").font(.system(size: 9, weight: .semibold))
            }
            .foregroundStyle(theme.text2)
            .padding(.horizontal, MacSpace.s).frame(height: 28)
            .contentShape(Rectangle())
            .ahHover(mac: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .menuOrder(.fixed).menuStyle(.button).buttonStyle(.plain).fixedSize()
        .help(help)
    }
}
#endif
