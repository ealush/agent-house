import SwiftUI
import UIKit

/// Review's landing: stacks in progress, and starting a review.
struct ReviewHomeView: View {
    @Bindable var scene: SceneModel
    @State var model: ReviewModel
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var starting = false
    @State private var confirmRemove: StackSummary?
    /// The list has been asked for and answered once (with stacks, none, or an error).
    @State private var loaded = false
    /// The stack whose merge sheet is up, read in full (its layers' gates) when its Merge was tapped.
    @State private var merging: ReviewStack?
    /// The stack being read for that, while it is.
    @State private var fetching: String?

    private var openStacks: [StackSummary] { model.stacks.filter { $0.state == "open" } }
    private var doneStacks: [StackSummary] { model.stacks.filter { $0.state != "open" } }

    var body: some View {
        List {
            AhSection { } header: {
                let waiting = openStacks.reduce(0) { $0 + $1.needsYou }
                let tagline: String? = {
                    // The stacks and their counts are right under it.
                    waiting > 0 ? "\(waiting) need\(waiting == 1 ? "s" : "") you." : nil
                }()
                #if !targetEnvironment(macCatalyst)
                AhLargeTitle(title: "Review", tagline: tagline, tab: ("review", scene)).textCase(nil).inboxHeading()
                #endif
            }
            if let error = model.error { Banner(text: error, tone: .error).listRowBackground(Color.clear) }
            if model.stacks.isEmpty && !loaded {
                // Until the host has answered once: the shape of what's coming, not an empty
                // page that then says there's nothing (before it knows).
                Section {
                    InboxLead()
                    ForEach(0..<2, id: \.self) { index in StackPlaceholder().modifier(InboxTextEdge()).inboxRow(CardPlace(index, of: 2, on: CardName(group: "loading"), line: .edge)) }
                }
                .flatSection()
            } else if model.stacks.isEmpty && model.listRead && !model.loading.contains("stacks") {
                EmptyState(symbol: "square.stack.3d.up", title: "No Stacks in Review", message: "Start from a PR chain, a GitHub stack, or PRs you pick — or jump straight from a session.", action: ("Start a Review", { starting = true }))
                    .listRowBackground(Color.clear)
            }
            if !openStacks.isEmpty {
                AhSection {
                    if doneStacks.isEmpty { InboxLead() }
                    stackRows(openStacks, on: "open")
                } header: {
                    if !doneStacks.isEmpty { InboxHeading(title: "In review", count: openStacks.count) }
                }
                .flatSection()
            }
            if !doneStacks.isEmpty {
                AhSection {
                    stackRows(doneStacks, on: "done")
                } header: {
                    InboxHeading(title: "Done", count: doneStacks.count)
                }
                .flatSection()
            }
        }
        #if targetEnvironment(macCatalyst)
        .listStyle(.plain)
        .environment(\.plainRows, true)
        .environment(\.defaultMinListRowHeight, 0)
        .listSectionSpacing(MacSpace.xl)
        .contentMargins(.horizontal, max(MacSpace.l, (width - 920) / 2), for: .scrollContent)
        .contentMargins(.vertical, MacSpace.s, for: .scrollContent)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        #else
        .modifier(FlatListStyle())
        .listSectionSpacing(scene.standsOnCards ? 0 : 12)
        .modifier(InboxCards(on: scene.standsOnCards))
        #endif
        .ahPage("Review")
        #if targetEnvironment(macCatalyst)
        // As the Inbox: the title and its action are the page's own, no bar over them.
        .toolbar(.hidden, for: .navigationBar)
        #else
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { starting = true } label: { Label("Start a Review", systemImage: "plus").foregroundStyle(theme.background) }
                    .buttonStyle(.glassProminent)
                    .tint(theme.text)
            }
        }
        #endif
        // Stacks arriving, leaving or changing places move there, rather than cut.
        .animation(reduceMotion ? nil : .snappy(duration: 0.3), value: model.stacks.map(\.id))
        .animation(reduceMotion ? nil : .smooth(duration: 0.25), value: loaded)
        .task {
            await model.loadList()
            loaded = true
        }
        .refreshable { await model.loadList() }
        .onChange(of: scene.reviewStartAsked, initial: true) { _, asked in
            guard asked else { return }
            scene.reviewStartAsked = false
            starting = true
        }
        .sheet(item: $merging) { stack in
            StackMergeSheet(model: model, stack: stack, hostHoldsPlan: scene.hub?.state(host: nil)?.supports("reviewMergePlan") == true) { layer in
                scene.openReview(ReviewRoute(stack: stack.id, pr: layer.pr))
            }
        }
        .sheet(isPresented: $starting) {
            NavigationStack { StartReviewView(model: model) { id in starting = false; scene.openReview(ReviewRoute(stack: id)) } }
        }
        .confirmationDialog(
            confirmRemove.map { "Remove “\($0.title)” from Review?" } ?? "Remove from Review?",
            isPresented: Binding(get: { confirmRemove != nil }, set: { if !$0 { confirmRemove = nil } }),
            titleVisibility: .visible
        ) {
            if let stack = confirmRemove {
                Button("Remove from Review", role: .destructive) {
                    confirmRemove = nil
                    Haptics.tap()
                    Task {
                        let ok = await model.remove(stackId: stack.id)
                        if ok {
                            Haptics.success()
                            scene.toast("Removed “\(stack.title)”")
                        } else if let err = model.error {
                            Haptics.failure()
                            scene.toast(err, error: true)
                        }
                    }
                }
            }
            Button("Cancel", role: .cancel) { confirmRemove = nil }
        } message: {
            Text("Removes this review from Agent Hub only. Pull requests and branches on GitHub are not touched.")
        }
    }

    /// A group's stacks, on one card.
    private func stackRows(_ stacks: [StackSummary], on group: String) -> some View {
        ForEach(Array(stacks.enumerated()), id: \.element.id) { index, stack in
            stackRow(stack, CardPlace(index, of: stacks.count, on: CardName(group: group), line: .edge))
        }
    }

    #if targetEnvironment(macCatalyst)
    @State private var width: CGFloat = 0

    private func stackRow(_ stack: StackSummary, _ place: CardPlace) -> some View {
        MacStackRow(stack: stack, removing: model.loading.contains("remove:\(stack.id)"), fetching: fetching == stack.id,
                    open: { scene.openReview(ReviewRoute(stack: stack.id)) },
                    merge: stack.offersMergeOnList ? { startMerge(stack) } : nil,
                    actions: AnyView(actions(stack)))
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
    }
    #else
    @ViewBuilder
    private func stackRow(_ stack: StackSummary, _ place: CardPlace) -> some View {
        let removing = model.loading.contains("remove:\(stack.id)")
        StackRow(stack: stack, removing: removing, fetching: fetching == stack.id, merge: stack.state == "open" && stack.offersMergeOnList ? { startMerge(stack) } : nil) {
            Haptics.selection()
            scene.openReview(ReviewRoute(stack: stack.id))
        }
        .disabled(removing)
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button {
                confirmRemove = stack
            } label: {
                Label("Remove", systemImage: "trash")
            }
            .tint(theme.swipe(\.danger))
            .disabled(removing)
        }
        .contextMenu { actions(stack) }
        .swipeActions(edge: .leading, allowsFullSwipe: true) {
            if canMerge(stack) {
                Button { startMerge(stack) } label: { Label("Merge", systemImage: "arrow.triangle.merge") }
                    .tint(theme.done)
                    .disabled(removing || fetching != nil)
            }
        }
        .modifier(InboxTextEdge())
        .inboxRow(place)
    }

    #endif

    @ViewBuilder private func actions(_ stack: StackSummary) -> some View {
        Button("Open Review", systemImage: "square.stack.3d.up") {
            scene.openReview(ReviewRoute(stack: stack.id))
        }
        if let linked = stack.linkedSession {
            Button("Open Session “\(linked.title)”", systemImage: "terminal") {
                scene.open(linked)
            }
        }
        if canMerge(stack) {
            Button("Merge…", systemImage: "arrow.triangle.merge") { startMerge(stack) }
        }
        LinkButtons(place: Place(.review(ReviewRoute(stack: stack.id))), scene: scene)
        Divider()
        Button("Remove from Review", systemImage: "trash", role: .destructive) {
            confirmRemove = stack
        }
    }

    /// Something in it is still open to merge.
    private func canMerge(_ stack: StackSummary) -> Bool { stack.state == "open" && stack.merged < stack.layers }

    /// Reads the stack in full, then puts up its merge: the next layer, or as much as can land.
    private func startMerge(_ stack: StackSummary) {
        guard fetching == nil else { return }
        Haptics.selection()
        fetching = stack.id
        Task {
            defer { fetching = nil }
            if let full = await model.fetchStack(stack.id) {
                merging = full
            } else if let error = model.error {
                scene.toast(error, error: true)
            }
        }
    }
}

/// A stack's row before the list has loaded: its shape, breathing.
private struct StackPlaceholder: View {
    @Environment(\.theme) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Capsule().fill(theme.text.opacity(0.1)).frame(width: 180, height: 12)
            Capsule().fill(theme.text.opacity(0.07)).frame(width: 120, height: 8)
        }
        .padding(.vertical, 8)
        .breathing()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Loading reviews")
    }
}

/// A layer status's color in the shared vocabulary.
enum LayerColor {
    static func color(_ status: LayerStatus, _ theme: Theme) -> Color {
        switch status.tone {
        case .needs: return theme.brand
        case .busy: return theme.run
        case .ready: return theme.done
        case .merged: return theme.done.opacity(0.5)
        case .off: return theme.faint.opacity(0.4)
        case .todo: return theme.faint
        }
    }

    /// The same for a status written out in a tag: merged and switched-off layers stay
    /// readable, where a mark of theirs fades.
    static func tag(_ status: LayerStatus, _ theme: Theme) -> Color {
        switch status.tone {
        case .needs: return theme.brand
        case .busy: return theme.run
        case .ready, .merged: return theme.done
        case .off, .todo: return theme.muted
        }
    }
}

/// A new review: pick a repo, then GitHub's chain under a PR, a GitHub stack, or PRs by hand.
private struct StartReviewView: View {
    let model: ReviewModel
    let created: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.theme.inRow) private var theme
    @State private var repo: ReviewRepo?
    @State private var candidates: Candidates?
    @State private var picked: [Int] = []
    @State private var pullLink = ""
    @State private var creating = false
    @State private var error: String?

    var body: some View {
        List {
            Group {
            if let error { Banner(text: error, tone: .error) }
            if creating {
                HStack(spacing: 10) {
                    ProgressView().controlSize(.small)
                    Text("Starting review…").font(.ah(.callout).weight(.medium)).foregroundStyle(theme.text)
                }
            }
            if repo == nil {
                AhSection("Pull request link") {
                    HStack(spacing: 8) {
                        TextField("owner/repo#123 or GitHub URL", text: $pullLink)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.URL)
                            .onSubmit { openPullLink() }
                        Button("Open") { openPullLink() }
                            .ahFilled()
                            .controlSize(.small)
                            .disabled(creating || ReviewPullLink.parse(pullLink) == nil)
                    }
                }
                AhSection("Repository") {
                    if model.repos.isEmpty {
                        Text("No repositories found yet. Paste a GitHub pull request link above, or start a session in a GitHub repository.")
                            .font(.ah(.caption))
                            .foregroundStyle(theme.muted)
                    }
                    ForEach(model.repos, id: \.root) { r in
                        Button {
                            Haptics.selection()
                            repo = r
                            Task {
                                do { candidates = try await model.review.candidates(root: r.root) } catch { self.error = APIError.wrap(error).message }
                            }
                        } label: {
                            // The checkout as well as the repository: one repo checked out three
                            // times (worktrees) read as the same line three times.
                            HStack(spacing: 10) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(r.repo).foregroundStyle(theme.text)
                                    Text("\(Self.checkout(r.root)) · onto \(r.trunk)").font(.ah(.caption)).foregroundStyle(theme.muted).lineLimit(1).truncationMode(.head)
                                }
                                Spacer(minLength: 8)
                                Image(systemName: "chevron.right").font(.ah(.footnote).weight(.semibold)).foregroundStyle(theme.faint)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
            } else if let candidates {
                if !candidates.native.isEmpty {
                    AhSection("GitHub stacks") {
                        ForEach(candidates.native, id: \.number) { stack in
                            Button { start(.native(stack.number)) } label: {
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text("Stack #\(String(stack.number))").foregroundStyle(theme.text)
                                        Text("\(stack.prs.map { "#\($0)" }.joined(separator: " → ")) onto \(stack.base)").font(.ah(.caption)).foregroundStyle(theme.muted)
                                    }
                                    Spacer(minLength: 8)
                                    Image(systemName: "chevron.right").font(.ah(.footnote).weight(.semibold)).foregroundStyle(theme.faint)
                                }
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .disabled(creating)
                        }
                    }
                }
                AhSection("A chain: pick its top PR") {
                    ForEach(candidates.trees) { tree in TreeRow(tree: tree, depth: 0, disabled: creating, pick: { start(.chain($0)) }) }
                }
                AhSection("Or pick PRs, in review order") {
                    ForEach(flatten(candidates.trees), id: \.number) { pr in
                        Button {
                            if let i = picked.firstIndex(of: pr.number) { picked.remove(at: i) } else { picked.append(pr.number) }
                        } label: {
                            HStack {
                                Image(systemName: picked.contains(pr.number) ? "checkmark.circle.fill" : "circle")
                                    .foregroundStyle(picked.contains(pr.number) ? theme.accent : theme.faint)
                                    .contentTransition(.symbolEffect(.replace))
                                Text("#\(String(pr.number))").foregroundStyle(theme.muted).monospacedDigit()
                                Text(pr.title).foregroundStyle(theme.text).lineLimit(1)
                                if let order = picked.firstIndex(of: pr.number) { Spacer(); Text("\(order + 1)").foregroundStyle(theme.muted).monospacedDigit() }
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(creating || pr.inStack != nil)
                    }
                    // The one action here, said with its count, and only once there's a pick.
                    Button { start(.manual(picked)) } label: {
                        HStack(spacing: 8) {
                            if creating { ProgressView().controlSize(.small).tint(theme.muted) }
                            Text(creating ? "Starting review…" : picked.isEmpty ? "Pick PRs to review" : "Review \(picked.count) PR\(picked.count == 1 ? "" : "s")").fontWeight(.semibold)
                        }
                        .frame(maxWidth: .infinity)
                    }
                    .ahFilled()
                    .buttonBorderShape(.capsule)
                    .disabled(creating || picked.isEmpty)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 8, leading: 0, bottom: 8, trailing: 0))
                }
            } else {
                HStack(spacing: 10) {
                    ProgressView().controlSize(.small)
                    Text("Loading pull requests…").font(.ah(.callout)).foregroundStyle(theme.muted)
                }
            }
            }
            .ahRow()
        }
        .ahFormGround()
        .navigationTitle("Start a Review")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button(role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction).tint(.primary) }
            // Picked PRs start from the bar too, with ⌘↩, as every sheet that makes something
            // does (the stacks and chains above start with a tap of their own).
            if !picked.isEmpty {
                ToolbarItem(placement: .confirmationAction) {
                    Button(creating ? "Starting…" : "Start") { start(.manual(picked)) }
                        .disabled(creating)
                        .keyboardShortcut(.return, modifiers: .command)
                }
            }
        }
        .task { if model.repos.isEmpty { await model.loadList() } }
    }

    /// A checkout by its last two folders (`.worktrees/orbit-api`, `files/orbit-api`): enough
    /// to tell a repository's checkouts apart.
    static func checkout(_ root: String) -> String {
        root.split(separator: "/").suffix(2).joined(separator: "/")
    }

    private func flatten(_ trees: [CandidateTree]) -> [Candidate] {
        trees.flatMap { [$0.pr] + flatten($0.children) }
    }

    private func openPullLink() {
        guard let parsed = ReviewPullLink.parse(pullLink), !creating else { return }
        Haptics.tap()
        creating = true
        error = nil
        Task {
            defer { creating = false }
            do {
                let res = try await model.review.openPull(repo: parsed.repo, pr: parsed.pr)
                Haptics.success()
                created(res.stack.id)
            } catch {
                Haptics.failure()
                self.error = APIError.wrap(error).message
            }
        }
    }

    private func start(_ pick: ReviewAPI.Pick) {
        guard let repo, !creating else { return }
        Haptics.tap()
        creating = true
        error = nil
        Task {
            defer { creating = false }
            if let id = await model.create(root: repo.root, pick: pick, title: nil) {
                Haptics.success()
                created(id)
            } else {
                Haptics.failure()
                error = model.error
            }
        }
    }

    private struct TreeRow: View {
        let tree: CandidateTree
        let depth: Int
        var disabled = false
        let pick: (Int) -> Void
        @Environment(\.theme) private var theme
        var body: some View {
            Button {
                pick(tree.pr.number)
            } label: {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    // Only indent when a chain forks (capped at 3), so deep linear chains keep full titles.
                    if depth > 0 {
                        Image(systemName: "arrow.turn.down.right")
                            .font(.ah(.caption))
                            .foregroundStyle(theme.faint)
                            .padding(.leading, CGFloat(min(depth, 3) - 1) * 14)
                    }
                    Text("#\(String(tree.pr.number))").foregroundStyle(theme.muted).monospacedDigit()
                    Text(tree.pr.title).foregroundStyle(theme.text).lineLimit(2)
                    Spacer(minLength: 8)
                    Text("+\(tree.pr.additions)").foregroundStyle(theme.done)
                    Text("−\(tree.pr.deletions)").foregroundStyle(theme.danger)
                }
                .font(.ah(.callout))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(disabled || tree.pr.inStack != nil)
            let nextDepth = tree.children.count > 1 ? min(depth + 1, 3) : depth
            ForEach(tree.children) { child in TreeRow(tree: child, depth: nextDepth, disabled: disabled, pick: pick) }
        }
    }
}

/// One stack: what it is for, where it stands, what's next, and every layer.
struct StackCockpitView: View {
    @Bindable var scene: SceneModel
    @Bindable var model: ReviewModel
    let route: ReviewRoute
    @Environment(\.theme) private var theme
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var mergingStack = false
    @State private var managing = false
    /// Its author, purpose, decisions to pin and plan: under the layers, closed until asked for.
    @State private var showsDetails = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var hostContext: Bool { scene.hub?.state(host: nil)?.supports("reviewContext") == true }
    private var hostReadiesAll: Bool { scene.hub?.state(host: nil)?.supports("reviewReady") == true }
    @State private var showingReviewer = false
    /// Which of the two an iPad's page shows with no room for both, the code first (it outlives a turn to where they
    /// stand side by side, and back), and how far a finger has pulled the list in.
    private enum Shown { case list, code }
    @State private var shown: Shown = .code
    @State private var pulled: CGFloat = 0
    @State private var reviewerDispatch: StackDispatchRequest?
    @State private var decision = ""
    /// The layers' list has the keyboard, for j/k (and the arrows) to walk them.
    @FocusState private var spineFocused: Bool
    /// The stack's list has a layer's page next to it, and says of that layer what the page does; on its own it's as the host has it.
    private var besideCode: Bool { MacCheck.on ? !scene.reviewAbout : sizeClass == .regular && !scene.narrow }

    var body: some View {
        Group {
            if let stack = besideCode ? model.stackAsShown : model.stack {
                #if targetEnvironment(macCatalyst)
                macPage(stack)
                #else
                if besideCode {
                    padPage(stack)
                } else {
                    spine(stack)
                }
                #endif
            } else if let error = model.error {
                if MacCheck.on {
                    EmptyState(symbol: "exclamationmark.triangle", title: "This Review Didn’t Open", message: error, action: ("Back to Review", { scene.reviewPath = [] }))
                } else {
                    Banner(text: error, tone: .error).padding()
                }
            } else if model.removed {
                EmptyState(symbol: "trash", title: "Review Deleted", message: "It’s gone from the list too.")
            } else {
                ProgressView()
            }
        }
        #if targetEnvironment(macCatalyst)
        // Loading, gone or failed stands on the page's ground too, not on the window's.
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(theme.surface)
        #endif
        // Deleted from its Manage sheet: back to the list, not a page spinning for a stack
        // that isn't there.
        .onChange(of: model.removed) { _, gone in if gone { scene.reviewPath = [] } }
        // On a phone the page opens on the stack's card, its title in full: the bar names
        // the place (a truncated second copy of the title read as a mistake).
        .navigationTitle(scene.narrow ? "Stack" : (model.stack?.title ?? "Stack"))
        // Beside the code too, where the bar says the layer's number: a large one took the presses under it until
        // the page was scrolled, and the way to the list stands there.
        .navigationBarTitleDisplayMode(scene.narrow || besideCode ? .inline : .automatic)
        #if targetEnvironment(macCatalyst)
        // The window's bar has the title and these actions, and asks for them here.
        .toolbar(.hidden, for: .navigationBar)
        .onChange(of: scene.reviewAsked, initial: true) { _, asked in
            guard let asked, model.stack != nil else { return }
            scene.reviewAsked = nil
            switch asked {
            case .reviewer: showingReviewer = true
            case .merge: mergingStack = true
            case .manage: managing = true
            }
        }
        .onChange(of: route) { scene.reviewAbout = false }
        #else
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                // Turns while it syncs, and takes no second tap meanwhile: nothing showed it had begun.
                Button {
                    Haptics.selection()
                    Task { await model.refresh() }
                } label: {
                    if model.loading.contains("sync") { ProgressView().controlSize(.small) } else { Image(systemName: "arrow.clockwise") }
                }
                .disabled(model.loading.contains("sync"))
                .accessibilityLabel(model.loading.contains("sync") ? "Syncing with GitHub" : "Sync with GitHub").tint(.primary)
                Button {
                    Haptics.selection()
                    showingReviewer = true
                } label: {
                    Label("Reviewer", systemImage: "sparkles")
                }
                .disabled(model.stack == nil)
                .tint(.primary)
                // A phone has it in the bar at the bottom, beside what to review next.
                if !scene.narrow {
                    Button { mergingStack = true } label: { Label("Merge the stack", systemImage: "arrow.triangle.merge") }
                        .disabled(model.stack == nil)
                        .tint(.primary)
                }
                Button { managing = true } label: { Label("Manage", systemImage: "slider.horizontal.3") }
                    .disabled(model.stack == nil)
                    .tint(.primary)
            }
            .macFlat()
        }
        #endif
        // On a phone a layer is its own page, which picks it; here it would only race that one.
        .task(id: route) { await model.open(route, selecting: !scene.narrow) }
        .sheet(isPresented: $mergingStack) {
            if let stack = model.stack { StackMergeSheet(model: model, stack: stack, hostHoldsPlan: scene.hub?.state(host: nil)?.supports("reviewMergePlan") == true) }
        }
        .sheet(isPresented: $managing) {
            if let stack = model.stack { StackManageSheet(model: model, stack: stack, scene: scene) }
        }
        .sheet(isPresented: $showingReviewer) {
            ReviewerChatSheet(scene: scene, model: model) { text in
                showingReviewer = false
                if let targetLayer = model.activeOpenLayer {
                    reviewerDispatch = StackDispatchRequest(layer: targetLayer, initialExtra: text)
                } else {
                    scene.toast("No open pull request to send feedback to", error: true)
                }
            }
        }
        .sheet(item: $reviewerDispatch) { req in
            DispatchSheet(scene: scene, model: model, layer: req.layer, initialExtra: req.initialExtra)
        }
    }

    #if !targetEnvironment(macCatalyst)
    /// The list beside the layer it picked, where both have room: by the room the page has, as "regular" is also
    /// said of an upright iPad with its sidebar open, and the code was left some 200 points there. Without it, one at
    /// a time: the list comes over the code. The layer's page is the same view all along, so it keeps its place, what's
    /// open in it and what's half written.
    private func padPage(_ stack: ReviewStack) -> some View {
        GeometryReader { room in
            let folded = !ReviewStack.listStandsBeside(width: Double(room.size.width))
            let listAlone = folded && shown == .list
            HStack(spacing: 0) {
                if !folded {
                    spine(stack).frame(width: 320)
                    Divider()
                }
                VStack(spacing: 0) {
                    if folded { wayToList(stack) }
                    if model.layer != nil {
                        LayerView(scene: scene, model: model)
                    } else {
                        EmptyState(symbol: "square.stack.3d.up", title: "Pick a Layer", message: "Its evidence and decision show here.")
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .environment(\.stackListFolded, folded)
                .environment(\.stackListAlone, listAlone)
                // Under the list nothing of it is pressed, by a finger, a key or VoiceOver.
                .disabled(listAlone)
                .accessibilityHidden(listAlone)
                .gesture(CodeTouches(
                    left: room.frame(in: .global).minX + (folded ? 0 : 321), pulls: folded && !listAlone,
                    touched: { if !folded { shown = .code } },
                    pulled: { pulled = min(max(0, $0), room.size.width) },
                    ended: { opens in withAnimation(.moves(.snappy(duration: 0.25))) { if opens { shown = .list }; pulled = 0 } }
                ))
            }
            .overlay {
                if listAlone || folded && pulled > 0 {
                    spine(stack, alone: true)
                        .background(theme.surface.ignoresSafeArea())
                        .offset(x: listAlone ? 0 : pulled - room.size.width)
                        .transition(.moves(.move(edge: .leading)))
                }
            }
            // Turned to where both have room and back, the page is what you looked at last: a layer picked there is its code.
            .onChange(of: model.selectedPR) { if !folded { shown = .code } }
            .onChange(of: listAlone, initial: true) { scene.stackListKeys = listAlone ? { listTook($0) } : nil }
            .onDisappear { scene.stackListKeys = nil }
        }
        // Come to from elsewhere (a link, the Inbox), it's the layer that was asked for.
        .onChange(of: route) { shown = .code }
    }

    private func wayToList(_ stack: ReviewStack) -> some View {
        Button {
            Haptics.selection()
            withAnimation(.moves(.snappy(duration: 0.25))) { shown = .list }
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "chevron.left")
                Text("Stack · \(stack.progress)").monospacedDigit()
            }
            .font(.ah(.subheadline).weight(.semibold))
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(theme.link)
        .accessibilityLabel("Stack, \(stack.progress)")
        .accessibilityHint("Shows its layers")
        .accessibilityIdentifier("review-layers")
        .padding(.horizontal, 16)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func showCode() {
        withAnimation(.moves(.snappy(duration: 0.25))) { shown = .code }
    }
    #endif

    #if targetEnvironment(macCatalyst)
    /// The rail beside what it picked; with no room for it, its menu starts the page's own row.
    private func macPage(_ stack: ReviewStack) -> some View {
        // The room it's given, not what its parts would take.
        GeometryReader { room in
        let folded = room.size.width < 760
        HStack(spacing: 0) {
            if !folded {
                MacStackRail(scene: scene, model: model, stack: stack).frame(width: 240)
                Rectangle().fill(theme.line).frame(width: 1)
            }
            Group {
                if scene.reviewAbout {
                    MacStackDetails(scene: scene, model: model, stack: stack, context: hostContext, readies: hostReadiesAll)
                } else if model.layer != nil {
                    LayerView(scene: scene, model: model)
                } else {
                    ProgressView()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .environment(\.macRailFolded, folded)
        }
        .frame(width: room.size.width, height: room.size.height)
        }
        .background(theme.surface)
    }
    #endif

    /// What the stack's rows lie on: a phone's card, else the column itself.
    private var ground: Color { scene.standsOnCards ? theme.cards(\.card) : scene.narrow ? theme.card : .clear }

    /// `alone`: an iPad's page with no room for the code beside it. A layer pressed brings its code.
    private func spine(_ stack: ReviewStack, alone: Bool = false) -> some View {
        ScrollViewReader { proxy in
        // On a phone a layer pushes, so no row stays lit after coming back.
        List(selection: Binding(get: { scene.narrow ? nil : model.selectedPR }, set: { pr in if let pr { Task { await model.select(pr) } } })) {
            // The page's title, on its ground: what it is and how far it has come, then the one thing
            // to do next. A phone's bar says "Stack", and beside a layer the bar above the two
            // columns carries the layer's number.
            Section {
                VStack(alignment: .leading, spacing: 8) {
                    Text(stack.title)
                        .font(.ah(.title2).weight(.semibold))
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                    StackFacts(stack: stack)
                    if let origin = stack.origin {
                        SessionLinkChip(prefix: "Session", owner: origin) {
                            Haptics.selection()
                            scene.open(origin)
                        }
                    }
                    if let owner = stack.owner, owner.uid != stack.origin?.uid {
                        SessionLinkChip(prefix: "Fixes", owner: owner) {
                            Haptics.selection()
                            scene.open(owner)
                        }
                    }
                    if let syncError = stack.syncError { Text(syncError).font(.ah(.caption)).foregroundStyle(theme.danger) }
                    if scene.narrow { stackActions(stack).padding(.top, 8) }
                }
                .padding(.vertical, 4)
            }
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
            // The order they land in, from the trunk up: each layer on the one below it.
            Section {
                ForEach(stack.layers.reversed()) { layer in
                    Group {
                        let row = LayerRow(layer: layer, top: layer.pr == stack.layers.last?.pr, pushes: scene.narrow || alone)
                        if alone {
                            // A button, as pressing the layer you came from goes back to it too: it's picked already.
                            Button { picked(layer) } label: { row.contentShape(Rectangle()) }
                                .buttonStyle(.plain)
                                .accessibilityAddTraits(layer.pr == model.selectedPR ? .isSelected : [])
                        } else {
                            row
                        }
                    }
                        .environment(\.theme, scene.narrow ? theme.inRow : theme)
                        .tag(layer.pr)
                        // Beside its page a layer is lit as a session is in the sidebar, on the column's ground.
                        .listRowBackground(RoundedRectangle(cornerRadius: scene.narrow ? 0 : 12, style: .continuous)
                            .fill(scene.narrow ? ground : model.selectedPR == layer.pr ? theme.tile : .clear))
                        .background {
                            if scene.narrow {
                                NavigationLink("", value: ReviewRoute(stack: stack.id, pr: layer.pr)).opacity(0)
                            }
                        }
                }
                StackTrunkRow(name: stack.trunk)
                    .environment(\.theme, scene.narrow ? theme.inRow : theme)
                    .listRowBackground(ground)
            }
            .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
            .listRowSeparator(.hidden)
            if !stack.decisions.isEmpty {
                AhSection {
                    ForEach(stack.decisions) { decision in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(decision.text).font(.ah(.callout))
                            if let origin = decision.origin { Text(origin).font(.ah(.caption)).foregroundStyle(theme.muted) }
                        }
                            // Red by tint, not role: the row stays until the host's stack comes back.
                            .swipeActions { Button { Task { await model.removeDecision(decision.id) } } label: { Image(systemName: "pin.slash") }.accessibilityLabel("Unpin").tint(theme.swipe(\.danger)) }
                            .macContextMenu { Button("Unpin", systemImage: "pin.slash") { Task { await model.removeDecision(decision.id) } } }
                    }
                } header: {
                    AhSectionHeader(title: "Pinned decisions", count: stack.decisions.count)
                }
                .ahRow(scene.narrow && !scene.standsOnCards)
                .listRowBackground(ground)
                .listRowSeparatorTint(theme.line)
            }
            // A plain section: the list's own folding one draws a second chevron.
            AhSection {
                if showsDetails { details(stack) }
            } header: {
                Button {
                    withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) { showsDetails.toggle() }
                } label: {
                    HStack(spacing: 6) {
                        Text("Stack details").font(.ah(.footnote).weight(.semibold))
                        Image(systemName: "chevron.right").font(.ah(.caption2).weight(.semibold)).rotationEffect(.degrees(showsDetails ? 90 : 0))
                        Spacer(minLength: 0)
                    }
                    .foregroundStyle(theme.muted)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .textCase(nil)
                .accessibilityIdentifier("stack-details")
                .accessibilityHint(showsDetails ? "Hides its author, purpose, decisions and plan" : "Shows its author, purpose, decisions and plan")
            }
            .listRowBackground(ground)
            .listRowSeparatorTint(theme.line)
        }
        .listStyle(.sidebar)
        .listSectionSpacing(scene.narrow ? 16 : 8)
        .contentMargins(.top, 0, for: .scrollContent)
        // j/k walk the layers when not typing, as on the web. They only reach a view that
        // has the keyboard: on the page around the list they never arrived.
        .focusable(!scene.narrow && !alone)
        .focused($spineFocused)
        .focusEffectDisabled()
        .onKeyPress(phases: .down) { press in
            guard !scene.narrow, !alone, let current = model.selectedPR, let index = stack.layers.firstIndex(where: { $0.pr == current }) else { return .ignored }
            switch press.characters {
            case "j": if index + 1 < stack.layers.count { Task { await model.select(stack.layers[index + 1].pr) } }
            case "k": if index > 0 { Task { await model.select(stack.layers[index - 1].pr) } }
            default: return .ignored
            }
            return .handled
        }
        .onAppear {
            guard alone else { if scene.hardwareKeyboard && !scene.narrow { spineFocused = true }; return }
            if let pr = model.selectedPR { proxy.scrollTo(pr, anchor: .center) }
        }
        .onChange(of: model.selectedPR) { _, pr in if alone, let pr { proxy.scrollTo(pr) } }
        }
    }

    /// A key while the list has the page to itself, from the window: a touch takes the keyboard from any view that had
    /// it. The newest layer is on top, so the arrows go the way they point; j and k are next and previous.
    private func listTook(_ press: KeyPress) -> Bool {
        guard !mergingStack, !managing, !showingReviewer, reviewerDispatch == nil, !(UIResponder.current is any UITextInput) else { return false }
        func walk(_ step: Int) { if let layer = model.neighbor(step) { Task { await model.select(layer.pr) } } }
        switch press.key {
        case "ArrowUp", "j": walk(1)
        case "ArrowDown", "k": walk(-1)
        case "Enter": picked(model.layer)
        case "Escape": picked(nil)
        default: return false
        }
        return true
    }

    /// A layer pressed in the list that has the page to itself: its code comes. With none, the code you came from.
    private func picked(_ layer: Layer?) {
        #if !targetEnvironment(macCatalyst)
        if let layer {
            Haptics.selection()
            if layer.pr != model.selectedPR { Task { await model.select(layer.pr) } }
        }
        showCode()
        #endif
    }

    /// Everything else about it: drafts still to open on GitHub, who started it and why, a decision
    /// to pin, its plan.
    @ViewBuilder
    private func details(_ stack: ReviewStack) -> some View {
        // Drafts on GitHub: reviewers and checks that skip drafts don't see them yet.
        if hostReadiesAll, !model.drafts.isEmpty {
            StackReadyButton(scene: scene, model: model, stack: stack)
        }
        if hostContext, let root = stack.layers.first {
            ReviewStackAboutView(stack: stack, entry: model.context.entry(stack: stack.id, pr: root.pr), plan: model.plan?.text)
                .id("about:\(stack.id)")
                .environment(\.hostFiles, HostFiles(place: "review|\(stack.id)", load: { [review = model.review, id = stack.id] src in try? await review.image(id, src: src) }))
                .task(id: "\(stack.id):\(root.pr):\(root.headSha)") {
                    async let context: Void = model.context.load(stack: stack.id, pr: root.pr, head: root.headSha, supported: hostContext)
                    if stack.planPath != nil { await model.loadPlan() }
                    await context
                }
        }
        HStack(spacing: 10) {
            Image(systemName: "pin").foregroundStyle((scene.narrow ? theme.inRow : theme).faint).accessibilityHidden(true)
            TextField("Pin a decision the whole stack follows", text: $decision)
        }
        .font(.ah(.callout))
        .onSubmit {
            let text = decision.trimmingCharacters(in: .whitespacesAndNewlines)
            decision = ""
            if !text.isEmpty { Task { await model.addDecision(text) } }
        }
        // With its context, the plan is what the stack is for, above.
        if stack.planPath != nil, !hostContext {
            if let plan = model.plan?.text { MarkdownView(GitHubHTML.remembered(plan), compact: true).environment(\.dropsDeadLinks, true) } else { Button("Show the Plan") { Task { await model.loadPlan() } } }
        }
    }

    /// A phone's one next step: the layer to review, and the merge once anything can land. (Beside a
    /// layer, the page is already on it, and the bar has the merge.)
    @ViewBuilder
    private func stackActions(_ stack: ReviewStack) -> some View {
        let plan = StackMergePlan(stack: stack, method: stack.mergeMethod)
        let open = stack.layers.filter { $0.state == "open" }
        let next = stack.toReview
        if next != nil || !plan.lands.isEmpty {
            // Side by side while they fit, one over the other at the largest type sizes.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { stackButtons(stack, next: next, plan: plan, open: open) }
                VStack(spacing: 8) { stackButtons(stack, next: next, plan: plan, open: open) }
            }
        }
    }

    @ViewBuilder
    private func stackButtons(_ stack: ReviewStack, next: Layer?, plan: StackMergePlan, open: [Layer]) -> some View {
        if let next {
            StackButton(title: "Review \(next.name)", fill: theme.text, ink: theme.background) {
                Haptics.selection()
                scene.reviewPath.append(ReviewRoute(stack: stack.id, pr: next.pr))
            }
        }
        if !plan.lands.isEmpty {
            let words = plan.lands.count == open.count ? "Merge the Stack…" : "Merge \(plan.lands.count) Layer\(plan.lands.count == 1 ? "" : "s")…"
            StackButton(title: words, fill: next == nil ? theme.done : theme.tile, ink: next == nil ? theme.background : theme.text) { mergingStack = true }
        }
    }
}

/// A stack page's button: as wide as its share of the row, a finger tall.
private struct StackButton: View {
    let title: String
    let fill: Color
    let ink: Color
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(.ah(.body).weight(.semibold))
                .lineLimit(1)
                .foregroundStyle(ink)
                .frame(maxWidth: .infinity, minHeight: 48)
                .padding(.horizontal, 12)
                .background(fill, in: Capsule())
                .contentShape(Capsule())
        }
        .buttonStyle(.ahPress)
    }
}

/// How far a stack has come, and how big it is, in one quiet line under its title.
private struct StackFacts: View {
    let stack: ReviewStack
    @Environment(\.theme) private var theme

    var body: some View {
        let live = stack.layers.filter { $0.status != .closed && $0.status != .skipped }
        let done = live.filter { $0.status == .approved || $0.status == .merged }.count
        let files = stack.layers.reduce(0) { $0 + ($1.current?.files ?? 0) }
        VStack(alignment: .leading, spacing: 4) {
            Text(stack.repo).foregroundStyle(theme.muted)
            HStack(spacing: 8) {
                Text(done == live.count ? "All \(live.count) reviewed" : "\(done) of \(live.count) reviewed")
                    .foregroundStyle(done == live.count ? theme.done : theme.text2)
                    .contentTransition(.numericText())
                Text("\(files) file\(files == 1 ? "" : "s")").foregroundStyle(theme.muted)
                Text("+\(stack.layers.reduce(0) { $0 + ($1.current?.additions ?? 0) })").foregroundStyle(theme.done)
                Text("−\(stack.layers.reduce(0) { $0 + ($1.current?.deletions ?? 0) })").foregroundStyle(theme.danger)
            }
            .monospacedDigit()
        }
        .font(.ah(.footnote))
        .accessibilityElement(children: .combine)
    }
}

/// The line a stack hangs on, and one layer's place on it: hollow until you've reviewed it.
private struct StackRail: View {
    var status: LayerStatus?
    var top = false
    @Environment(\.theme) private var theme

    var body: some View {
        let color = status.map { LayerColor.color($0, theme) } ?? theme.faint
        let done = status == .approved || status == .merged
        ZStack(alignment: .top) {
            Rectangle().fill(theme.line).frame(width: 2)
                .padding(.top, top ? Self.center : 0)
                .frame(maxHeight: status == nil ? Self.center : .infinity, alignment: .top)
            ZStack {
                Circle().fill(theme.raised).frame(width: 18, height: 18)
                if done {
                    Image(systemName: "checkmark.circle.fill").font(.system(size: 16)).foregroundStyle(color)
                } else {
                    Circle().strokeBorder(color, lineWidth: 2).frame(width: status == nil ? 8 : 14, height: status == nil ? 8 : 14)
                }
            }
            .frame(width: 18, height: 18)
            .padding(.top, Self.center - 9)
        }
        .frame(width: 18)
        .frame(maxHeight: .infinity, alignment: .top)
        .accessibilityHidden(true)
    }

    /// Down to the middle of a row's first line.
    static let center: CGFloat = 22
}

/// Where a stack lands: the foot of its rail.
private struct StackTrunkRow: View {
    let name: String
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            StackRail()
            Text(name).font(.ahMono(.footnote)).foregroundStyle(theme.muted).padding(.top, 13).padding(.bottom, 14)
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Lands on \(name)")
    }
}

/// Takes every draft layer out of draft on GitHub, after asking.
struct StackReadyButton: View {
    let scene: SceneModel
    let model: ReviewModel
    let stack: ReviewStack
    /// Asking before every draft goes ready for review on GitHub.
    @State private var confirmReady = false
    @Environment(\.theme) private var theme

    var body: some View {
        let count = model.drafts.count
        button(count)
        .disabled(model.loading.contains("ready"))
        .accessibilityIdentifier("stack-ready-all")
        .confirmationDialog(count == 1 ? "Mark \(model.drafts[0].name) ready for review?" : "Mark all \(count) drafts ready for review?", isPresented: $confirmReady, titleVisibility: .visible) {
            Button(count == 1 ? "Ready for Review" : "Ready All \(count)") {
                Task {
                    guard let out = await model.readyAll() else {
                        Haptics.failure()
                        if let error = model.error { scene.toast(error, error: true) }
                        return
                    }
                    let name = { (pr: Int) in stack.layers.first { $0.pr == pr }?.name ?? "#\(String(pr))" }
                    if out.failed.isEmpty {
                        Haptics.success()
                        scene.toast(out.ready.count == 1 ? "\(name(out.ready[0])) is ready for review" : "\(out.ready.count) layers ready for review")
                    } else {
                        Haptics.failure()
                        scene.toast(out.failed.map { "\(name($0.pr)): \($0.why)" }.joined(separator: "; "), error: true)
                    }
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("\(model.drafts.map(\.name).joined(separator: ", ")) \(count == 1 ? "comes" : "come") out of draft on GitHub.")
        }
    }

    /// A Mac's button; on touch a row of the stack's details.
    @ViewBuilder private func button(_ count: Int) -> some View {
        let ask = {
            Haptics.selection()
            confirmReady = true
        }
        if MacCheck.on {
            Button(action: ask) {
                HStack(spacing: 6) {
                    if model.loading.contains("ready") { ProgressView().controlSize(.small) }
                    Text(count == 1 ? "Take #\(String(model.drafts[0].pr)) Out of Draft…" : "Take \(count) Out of Draft…")
                }
                .font(.ah(.subheadline).weight(.semibold))
            }
            .ahQuiet()
        } else {
            Button(action: ask) {
                HStack(spacing: 10) {
                    if model.loading.contains("ready") { ProgressView().controlSize(.small) } else { Image(systemName: "eye").foregroundStyle(theme.muted).accessibilityHidden(true) }
                    Text(count == 1 ? "Mark the Draft Ready for Review" : "Mark \(count) Drafts Ready for Review").foregroundStyle(theme.text)
                    Spacer(minLength: 0)
                }
                .font(.ah(.callout))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }
}

/// A layer pushed on a phone. A link or a restored window can land here with its stack still
/// to load.
extension EnvironmentValues {
    /// The layer is pushed over the session it was opened from (`SceneModel.reviewOverSession`):
    /// another layer opens in place, the Review tab's path isn't its own.
    @Entry var reviewOverSession = false
}

/// A layer's review over the session it was opened from, on a phone (`ReviewOverController`).
struct ReviewOverPage: View {
    let scene: SceneModel
    let model: ReviewModel
    let route: ReviewRoute
    @Environment(\.theme) private var theme

    var body: some View {
        LayerPage(scene: scene, model: model, route: route)
            .environment(\.reviewOverSession, true)
            .environment(\.inboxCards, scene.standsOnCards)
            .scrollContentBackground(.hidden)
            .background(theme.page(cards: scene.standsOnCards).ignoresSafeArea())
    }
}

struct LayerPage: View {
    @Bindable var scene: SceneModel
    @Bindable var model: ReviewModel
    let route: ReviewRoute
    @State private var shown = false

    var body: some View {
        Group {
            // Once shown, the page follows the model within its stack: a merge moves on to the
            // next layer ahead of the path, which catches up when the merge sheet goes.
            if model.layer != nil, model.stack?.id == route.stack, shown || model.selectedPR == route.pr {
                LayerView(scene: scene, model: model)
            } else if let error = model.error {
                Banner(text: error, tone: .error).padding()
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .onChange(of: model.selectedPR == route.pr && model.stack?.id == route.stack, initial: true) { _, here in
            if here { shown = true }
        }
        .task(id: route) {
            // Opened again on the layer it was left at too: that did nothing, and the old code stayed up.
            if model.stack?.id == route.stack, model.heard, let pr = route.pr, model.selectedPR != pr {
                await model.select(pr)
            } else {
                await model.open(route)
            }
        }
    }
}

private struct LayerRow: View {
    let layer: Layer
    /// The last to land: nothing sits on it, so the rail starts here.
    var top = false
    /// On a phone the row pushes the layer's page: it says so with the list's chevron (the
    /// link under it is hidden, and its own went with it).
    var pushes = false
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            StackRail(status: layer.status, top: top)
            VStack(alignment: .leading, spacing: 4) {
                // The title gets two lines: one cut most of them off mid-word on a phone.
                Text(layer.title).font(.ah(.body)).foregroundStyle(layer.status == .merged ? theme.muted : theme.text).lineLimit(2)
                facts.font(.ah(.footnote)).foregroundStyle(theme.muted).lineLimit(2)
            }
            .padding(.vertical, 12)
            Spacer(minLength: 0)
            if pushes {
                Image(systemName: "chevron.right")
                    .font(.ah(.footnote).weight(.semibold))
                    .foregroundStyle(theme.faint)
                    .frame(maxHeight: .infinity)
                    .accessibilityHidden(true)
            }
        }
        .accessibilityElement(children: .combine)
    }

    /// Its number, how it stands, and what's in its way. That its checks pass goes unsaid.
    private var facts: Text {
        let confidence = LayerConfidence(layer: layer)
        var words: [Text] = [Text(layer.name).monospacedDigit(), Text(layer.status.word).foregroundStyle(LayerColor.tag(layer.status, theme))]
        if confidence.checks == .failing || confidence.checks == .pending { words.append(Text(confidence.checksText).foregroundStyle(confidence.checks == .failing ? theme.danger : theme.run)) }
        if layer.blocking > 0 { words.append(Text("\(layer.blocking) blocking").foregroundStyle(theme.danger)) } else if layer.open > 0 { words.append(Text("\(layer.open) open")) }
        if confidence.review == .changedSinceReview, layer.status != .rereview { words.append(Text("Changed since your review").foregroundStyle(theme.accent)) }
        return words.dropFirst().reduce(words[0]) { Text("\($0) · \($1)") }
    }
}

/// One layer as a decision: understand it, inspect the evidence, challenge it, verify it,
/// decide, and merge exactly what you reviewed. The decision floats at the bottom, where the
/// thumb is, whatever's been scrolled to; a tapped line turns it into that line's actions.
struct LayerView: View {
    @Bindable var scene: SceneModel
    @Bindable var model: ReviewModel
    @Environment(\.theme) private var theme
    @Environment(\.reviewOverSession) private var overSession
    @Environment(\.openURL) private var openURL
    @State private var selectedLines: (path: String, index: Int, lines: [DiffLine])?
    /// The comment being written, on its own lines and commit: for the queue, or straight to the session.
    @State private var queueing: ReviewModel.Unfinished?
    @State private var messaging: ReviewModel.Unfinished?
    @State private var dispatchRequest: LayerDispatchRequest?
    /// The layer the merge sheet was opened for: the page moves on to the next layer once it
    /// merges, and the sheet stays with this one to say how it went.
    @State private var mergeRequest: LayerMergeRequest?
    @State private var closingLayer: Layer?
    /// Reject's Request changes, waiting for its sheet to go before the send sheet comes.
    @State private var changesAsked = false
    @State private var showingReviewer = false
    @State private var showingChecks = false
    @State private var resolving: Finding?
    /// A finding opened from its line in the diff.
    @State private var atLine: Finding?
    /// Why (its context, intent, what it touches), what (the diff, findings, checks), what was
    /// said, and what happened: one at a time under the layer's header.
    #if targetEnvironment(macCatalyst)
    enum ContextSection: String, CaseIterable { case changes = "Changes", overview = "Overview", conversation = "Conversation", history = "History", architecture = "Architecture" }
    @State var contextSection: ContextSection = .changes
    /// A Mac opens on the code: what it's for is a tab away, and what holds it is over the first file.
    private static func startSection(_ layer: Layer) -> ContextSection { .changes }
    @Environment(\.macRailFolded) var railFolded
    #else
    @Environment(\.stackListFolded) private var listFolded
    @Environment(\.stackListAlone) private var listAlone
    private enum ContextSection: String, CaseIterable { case overview = "Overview", changes = "Changes", conversation = "Conversation", history = "History" }
    @State private var contextSection: ContextSection = .overview
    /// A first read starts on why; a layer that came back starts on what changed.
    private static func startSection(_ layer: Layer) -> ContextSection { layer.status == .rereview ? .changes : .overview }
    #endif
    private var hostContext: Bool { scene.hub?.state(host: nil)?.supports("reviewContext") == true }
    private var hostVerdict: Bool { scene.hub?.state(host: nil)?.supports("reviewVerdict") == true }
    @State private var reviewingOnGitHub = false
    /// Someone else's PR that no session here made or is fixing: your review goes to its author.
    private func toAuthor(_ layer: Layer) -> Bool {
        guard hostVerdict, model.linkedSession == nil, let stack = model.stack else { return false }
        return model.context.entry(stack: stack.id, pr: layer.pr)?.value?.othersPR(author: layer.author) == true
    }
    private func ownPR(_ layer: Layer) -> Bool {
        guard let stack = model.stack else { return false }
        return model.context.entry(stack: stack.id, pr: layer.pr)?.value?.othersPR(author: layer.author) == false
    }
    private var hostChecks: Bool { scene.hub?.state(host: nil)?.supports("reviewChecks") == true }

    /// "Try Again" with what went wrong, never "none" for a GitHub that couldn't be read.
    private func importThreads() {
        Task {
            let out = await model.importThreads()
            guard out.failed else { return scene.toast(out.words) }
            scene.toast(out.words, error: true, symbol: "exclamationmark.circle.fill", undoTitle: "Try Again") { importThreads() }
        }
    }

    /// A Mac's briefing, open past what the layer does.
    @State private var briefed = false
    /// Files folded shut in the diff, by path.
    @State private var folded: Set<String> = []
    /// Files shown whole (past the first 300 lines): you asked, or a line further down was.
    @State private var whole: Set<String> = []
    /// Where you were on this commit, until the page is back there: meanwhile nothing notes where it is.
    @State private var returning: ReviewModel.Place?
    /// How the page was as the place was last noted, and the way back to it once its lines wrap anew.
    @State private var noted: Down?
    /// Each file's lines, where they begin; how high the name pinned over them is.
    @State private var tops = TopsByFile()
    @State private var nameHeight: CGFloat = 0
    @State private var holding: Task<Void, Never>?
    @State private var touched = false
    /// A big iPhone has a page for each way it's held, both alive and with one place between them. Only the one on
    /// screen notes it and scrolls, and not as it's turned away from either: which way this one is, while it's shown.
    @State private var shownNarrow: Bool?
    /// Turned away from and back, a page took no scroll any more: it's built anew then, as the other one is.
    @State private var turnedAway = false
    @State private var builds = 0

    var body: some View {
        if let (layer, confidence, stack) = model.page {
            ScrollViewReader { proxy in
                ScrollView {
                    // Lazy, a file to a section: only the files in sight are built (a long
                    // layer built every line of every file before it drew anything, and again
                    // on each tap), and the file being read keeps its name, its counts and
                    // its Viewed box pinned at the top.
                    LazyVStack(alignment: .leading, spacing: 0, pinnedViews: [.sectionHeaders]) {
                        #if targetEnvironment(macCatalyst)
                        macContent(layer, confidence, stack, proxy)
                        #else
                        header(layer).padding(.bottom, 10)
                        // Beside the stack's rail its place is there already.
                        if stack.layers.count > 1, scene.narrow || overSession || listFolded {
                            ReviewOrientationStrip(stack: stack, layer: layer, openLayer: { go(to: $0) }).padding(.bottom, 6)
                        }
                        verdictStrip(layer, confidence, stack, proxy).padding(.bottom, 16)
                        if hostContext {
                            Picker("Layer sections", selection: $contextSection) {
                                ForEach(ContextSection.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                            }
                            .pickerStyle(.segmented).padding(.bottom, 16).id("layer-sections")
                            .accessibilityIdentifier("review-context-tabs")
                        }
                        if !hostContext {
                            understand(layer).padding(.bottom, 28)
                            architecture(layer, proxy).padding(.bottom, 28)
                            inspectHead(layer, proxy).padding(.bottom, 12)
                            diffFiles(layer, proxy)
                            challenge(layer, stack, proxy).id("challenge").padding(.top, 28).counted(Self.underFiles, in: tops)
                            verify(layer, confidence).padding(.top, 28).counted(Self.underFiles, in: tops)
                        } else if contextSection == .overview {
                            ReviewContextCard(stack: stack, layer: layer, entry: model.context.entry(stack: stack.id, pr: layer.pr), openLayer: { go(to: $0) }, conversation: { contextSection = .conversation }, retry: { readContext(stack, layer, force: true) })
                                .id("context:\(layer.pr)").padding(.bottom, 28)
                            understand(layer).padding(.bottom, 28)
                            if !model.diffFiles.isEmpty {
                                ReviewWhatChanged(files: model.diffFiles, viewed: model.viewed) { path in openFile(path, proxy) }
                                    .padding(.bottom, 28)
                            }
                            architecture(layer, proxy).padding(.bottom, 28)
                        } else if contextSection == .changes {
                            inspectHead(layer, proxy).padding(.bottom, 12)
                            diffFiles(layer, proxy)
                            challenge(layer, stack, proxy).id("challenge").padding(.top, 28).counted(Self.underFiles, in: tops)
                            verify(layer, confidence).padding(.top, 28).counted(Self.underFiles, in: tops)
                        } else if contextSection == .conversation {
                            ReviewConversationView(entry: model.context.entry(stack: stack.id, pr: layer.pr), retry: { readContext(stack, layer, force: true) })
                                .id("conversation:\(layer.pr)")
                        } else {
                            ReviewHistoryView(stack: stack, entry: model.context.entry(stack: stack.id, pr: layer.pr), openLayer: { go(to: $0) }, retry: { readContext(stack, layer, force: true) })
                                .id("history:\(layer.pr)")
                        }
                        #endif
                    }
                    #if targetEnvironment(macCatalyst)
                    .padding(.horizontal, MacSpace.l)
                    .padding(.bottom, MacSpace.xl)
                    #else
                    .padding()
                    #endif
                }
                .coordinateSpace(.named(Self.pageSpace))
                #if !targetEnvironment(macCatalyst)
                // The files say so too, as long as one is built: the page can come to stand under them all.
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { old, new in
                    guard old > 0, abs(old - new) > 1, shownNarrow == scene.narrow, !touched, returning == nil, holding == nil else { return }
                    holdPlace(proxy)
                }
                #endif
                // A finger on the page, or the page still running from one, is where you want to be.
                .onScrollPhaseChange { _, phase in
                    touched = phase == .tracking || phase == .interacting || phase == .decelerating
                    if touched { letGo() }
                }
                #if targetEnvironment(macCatalyst)
                .safeAreaInset(edge: .top, spacing: 0) { macTabs(layer, stack, proxy) }
                #endif
                .environment(\.hostFiles, HostFiles(place: "review|\(stack.id)", load: { [review = model.review, id = stack.id] src in try? await review.image(id, src: src) }))
                .refreshable {
                    await model.refresh()
                    await model.context.load(stack: stack.id, pr: layer.pr, head: model.layer?.headSha ?? layer.headSha, supported: hostContext, force: true)
                }
                #if DEBUG
                // `cmd:review-tab:<overview|changes|conversation|history>` in the debug route hook.
                .onReceive(NotificationCenter.default.publisher(for: Notification.Name("dev.ealush.ah.debug.reviewTab"))) { note in
                    if let raw = note.object as? String, let tab = ContextSection.allCases.first(where: { $0.rawValue.lowercased() == raw }) { contextSection = tab }
                }
                #endif
                .onChange(of: contextSection) { _, _ in
                    selectedLines = nil
                    #if !targetEnvironment(macCatalyst)
                    if returning == nil { withAnimation(.moves(.snappy)) { proxy.scrollTo("layer-sections", anchor: .top) } }
                    #endif
                    model.keepPlace { $0.section = contextSection.rawValue }
                }
                .onChange(of: folded) { model.keepPlace { $0.folded = folded } }
                .onChange(of: whole) { model.keepPlace { $0.whole = whole } }
                // Another layer opens at its top, not wherever the last one was read to; so does a newer commit.
                .id("\(layer.pr):\(model.turned):\(builds)")
                .onChange(of: returning != nil && model.diff != nil, initial: true) { _, ready in
                    if ready { goBack(proxy) }
                }
                #if !targetEnvironment(macCatalyst)
                .onAppear {
                    shownNarrow = scene.narrow
                    guard turnedAway else { return }
                    turnedAway = false
                    builds += 1
                    tops.starts = [:]
                    takeUp(model.place, of: layer)
                }
                .onDisappear {
                    turnedAway = shownNarrow != nil && shownNarrow != scene.narrow
                    shownNarrow = nil
                    holding?.cancel()
                    holding = nil
                }
                #endif
                .transition(.opacity)
                // The page fades out under the buttons, so nothing reads between them. Left to itself, the
                // system lays a blurred box with a hard top there: the bar has no glass of its own.
                .scrollEdgeEffectStyle(MacCheck.on ? .automatic : .soft, for: .bottom)
                .safeAreaBar(edge: .bottom, spacing: 0) {
                    VStack(spacing: 8) {
                        // Out of reach, the page stays as it was last read, and says so: it
                        // went on looking current with nothing coming in.
                        if case .offline = scene.hub?.phase {
                            Banner(text: "Can’t reach your host: this is the review as it was last read.", tone: .warning)
                                .padding(.horizontal)
                                .transition(.moves(.move(edge: .bottom).combined(with: .opacity)))
                                .accessibilityIdentifier("review-offline")
                        } else if let error = model.error {
                            Banner(text: error, tone: .error, action: ("Dismiss", { model.clearError() }))
                                .padding(.horizontal)
                                .transition(.moves(.move(edge: .bottom).combined(with: .opacity)))
                        }
                        // Over the decision it's about, in the band the bar floats in: nothing on the
                        // page or in the bar moves when it comes.
                        if !MacCheck.on, let pushed = model.pushed {
                            NewPushButton(words: model.pushWords, loading: model.loading.contains("push"), show: showPush)
                                .id(pushed.current?.id)
                                .padding(.horizontal)
                                .transition(.opacity)
                        }
                        if let words = model.unfinishedWords, queueing == nil, messaging == nil {
                            UnfinishedComment(words: words, comments: model.unfinished.reversed(), of: model.words(of:), open: takeUp, discard: discard)
                                .transition(.opacity)
                        }
                        bar(layer, confidence, proxy)
                    }
                    .animation(.moves(.snappy), value: model.error)
                    .animation(.moves(.snappy), value: model.unfinishedWords)
                    .animation(.moves(.snappy), value: model.pushed?.current?.id)
                    .animation(.moves(.snappy), value: scene.hub?.phase)
                }
            }
            .animation(.smooth(duration: 0.2), value: layer.pr)
            // ⌘⌥↓ / ⌘⌥↑ walk the layers from anywhere on the page. They live here, on buttons that are
            // always built: a shortcut on an item inside the dock's menu isn't registered until the
            // menu has been opened, so from the page the chord did nothing.
            .background { if !MacCheck.on { layerChords } }
            .onChange(of: "\(layer.pr):\(model.turned)", initial: true) {
                takeUp(model.place, of: layer)
            }
            // Back in reach: read again, and what failed while it wasn't goes (its error stayed
            // until the app was started again).
            .onChange(of: scene.hub?.phase.isUsable ?? false) { _, usable in
                guard usable else { return }
                Task { await model.refresh() }
            }
            .task(id: "\(stack.id):\(layer.pr):\(layer.headSha):\(hostContext)") {
                await model.context.load(stack: stack.id, pr: layer.pr, head: layer.headSha, supported: hostContext)
            }
            // As the web's page: it hears of a push by itself, and shows none of it.
            .task(id: "\(stack.id):\(scene.hub?.phase.isUsable ?? false)") {
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(ReviewModel.listens))
                    guard !Task.isCancelled else { return }
                    if scene.hub?.phase.isUsable == true { await model.listen() }
                }
            }
            // A push while you read: counted for its line, or gone along with when it's the same change.
            .task(id: "\(layer.pr):\(model.meeting ?? 0)") { await model.meetPush() }
            // The page's heading has the title; the bar keeps the layer's number. Where the list isn't beside the code to
            // say which layer this is, the bar has the title too: the heading goes as you read.
            #if targetEnvironment(macCatalyst)
            .navigationTitle(layer.name)
            #else
            .navigationTitle(listAlone ? "Stack" : listFolded ? "\(layer.name) · \(layer.title)" : layer.name)
            #endif
            .navigationBarTitleDisplayMode(.inline)
            #if !targetEnvironment(macCatalyst)
            .toolbar {
                // Beside a stack's rail the bar above both has it.
                if scene.narrow {
                    ToolbarItem(placement: .primaryAction) {
                        Button {
                            Haptics.selection()
                            showingReviewer = true
                        } label: {
                            Label("Open Reviewer Chat", systemImage: "sparkles")
                        }
                        .tint(.primary)
                        .badge(model.attachments.count)
                    }
                }
            }
            #endif
            .sheet(item: $queueing, onDismiss: { selectedLines = nil }) { NewFindingSheet(model: model, comment: $0) }
            .sheet(item: $messaging, onDismiss: { selectedLines = nil }) { QuickCommentSheet(scene: scene, model: model, comment: $0) }
            .sheet(item: $dispatchRequest) { req in
                DispatchSheet(scene: scene, model: model, layer: layer, kind: req.kind, initialExtra: req.initialExtra)
            }
            .sheet(item: $resolving) { finding in
                ResolveThreadSheet(model: model, finding: finding)
            }
            // A finding opened from its line: all of it, and all it offers, over the diff.
            .sheet(item: $atLine) { finding in
                FindingAtLineSheet(model: model, id: finding.id, layer: layer.pr, resolve: { f in atLine = nil; resolving = f }, ask: { f in
                    atLine = nil
                    model.attach(.finding(id: f.id))
                    showingReviewer = true
                })
            }
            .sheet(isPresented: $reviewingOnGitHub) {
                GitHubReviewSheet(model: model, layer: layer, own: ownPR(layer))
            }
            // A merge moves on to the next layer; the path follows once the sheet has gone.
            .sheet(item: $mergeRequest, onDismiss: followSelection) { req in
                MergeLayerSheet(scene: scene, model: model, request: req)
            }
            .sheet(item: $closingLayer, onDismiss: {
                followSelection()
                // Request changes: the send sheet, once this one has gone.
                if changesAsked {
                    changesAsked = false
                    dispatchRequest = LayerDispatchRequest(kind: nil, initialExtra: "")
                }
            }) { target in
                RejectSheet(scene: scene, model: model, layer: target) { changesAsked = true }
            }
            .sheet(isPresented: $showingReviewer) {
                ReviewerChatSheet(scene: scene, model: model) { text in
                    showingReviewer = false
                    dispatchRequest = LayerDispatchRequest(kind: nil, initialExtra: text)
                }
            }
            .sheet(isPresented: $showingChecks) {
                ChecksDetailSheet(scene: scene, model: model, stackId: stack.id, layer: layer)
            }
        }
    }

    /// The page as it was left on this commit, here or on the page for the other way the phone is held.
    private func takeUp(_ left: ReviewModel.Place?, of layer: Layer) {
        letGo()
        selectedLines = nil
        returning = left
        folded = left?.folded ?? []
        whole = left?.whole ?? []
        contextSection = left?.section.flatMap(ContextSection.init) ?? Self.startSection(layer)
    }

    /// The page stays where it is now: no way back goes on.
    private func letGo() {
        returning = nil
        holding?.cancel()
        holding = nil
    }

    #if DEBUG
    /// `-AHWayBackPace 40`: the ways back take that many times as long, for a test's finger to come between (`ReviewTurnUITests`).
    private static let pace = max(1, UserDefaults.standard.integer(forKey: "AHWayBackPace"))
    #else
    private static let pace = 1
    #endif

    /// Back to where you were on this commit: its file first, which builds its lines, then as far down it.
    private func goBack(_ proxy: ScrollViewProxy) {
        guard let left = returning else { return }
        Task {
            defer { returning = nil }
            guard contextSection == .changes || !hostContext, let file = left.file, model.diffFiles.contains(where: { $0.path == file }) else { return }
            guard let line = left.line, !left.folded.contains(file) else {
                for delay in [0, 120, 200] {
                    try? await Task.sleep(for: .milliseconds(delay * Self.pace))
                    guard returning != nil else { return }
                    if delay == 0 { proxy.scrollTo(Self.fileID(file), anchor: .top) } else { stand(at: left, in: file, proxy) }
                }
                return await settle()
            }
            // Its lines are laid out when they are: at fixed times a busy phone was left at the top of the file.
            var way = ReviewModel.WayBack(to: left.standsAt)
            while returning != nil {
                switch way.next(from: tops.stands(line, in: file)) {
                case .file: proxy.scrollTo(Self.fileID(file), anchor: .top)
                case .line: stand(at: left, in: file, proxy)
                case .there: return await settle()
                }
                try? await Task.sleep(for: .milliseconds(50 * Self.pace))
            }
        }
        func settle() async {
            // Until it stands: the way there isn't somewhere you were.
            try? await Task.sleep(for: .milliseconds(150))
        }
    }

    /// The line that was the first in sight is the first again, as far down the page. Before the lines have been laid out,
    /// or from a place without one, as far down the file as it was.
    private func stand(at place: ReviewModel.Place, in file: String, _ proxy: ScrollViewProxy) {
        let begins = tops.of(file).all
        guard let line = place.line, let noted, begins.indices.contains(line) else {
            return proxy.scrollTo(Self.bodyID(file), anchor: UnitPoint(x: 0, y: place.down))
        }
        let tall = begins.indices.contains(line + 1) ? begins[line + 1] - begins[line] : 18
        proxy.scrollTo("\(file):\(line)", anchor: UnitPoint(x: 0, y: place.anchor(line: Double(tall), seen: Double(noted.seen))))
    }

    /// The page turned, or was given more or less room, and its lines wrap anew: the first line in sight stays the
    /// first. Left to itself the page kept the points it had scrolled, which are other lines.
    ///
    /// Wider, a file gets shorter; either way its height is a guess at first. The page can stand past its end then, in
    /// one further down or under them all, and its lines are taken out, none there to go to. So the file comes first,
    /// which builds them, as on the way back above.
    private func holdPlace(_ proxy: ScrollViewProxy) {
        guard let place = model.place, let file = place.file, let line = place.line else { return }
        holding?.cancel()
        // Not from the page's top, where the file isn't built either.
        let further = model.diffFiles.map(\.path).drop { $0 != file }.dropFirst() + [Self.underFiles]
        var past = !isShut(file) && tops.isBuilt(any: further)
        if past, tops.stands(line, in: file) == nil { proxy.scrollTo(Self.fileID(file), anchor: .top) } else { stand(at: place, in: file, proxy) }
        holding = Task {
            // Half a second at least: a turn lays the page out more than once.
            var way = ReviewModel.WayBack(to: place.standsAt, least: 10)
            while true {
                try? await Task.sleep(for: .milliseconds(50 * Self.pace))
                // A finger that scrolls ends it here (`letGo`).
                guard !Task.isCancelled else { return }
                past = past || !isShut(file) && tops.isBuilt(any: further)
                switch way.next(from: tops.stands(line, in: file), past: past) {
                case .file: proxy.scrollTo(Self.fileID(file), anchor: .top)
                case .line: stand(at: place, in: file, proxy)
                case .there: return holding = nil
                }
            }
        }
    }

    /// A finding on no line picked: the latest left unfinished, still on its own lines, or a new one.
    private func addFinding() {
        selectedLines = nil
        var comment = model.unfinished.last ?? model.begin(path: nil, lines: [], sends: false)
        comment.sends = false
        queueing = comment
    }

    /// Go on with a comment left unfinished, on the lines it's about.
    private func takeUp(_ comment: ReviewModel.Unfinished) {
        Haptics.selection()
        selectedLines = nil
        if comment.sends { messaging = comment } else { queueing = comment }
    }

    private func discard() {
        let left = model.unfinished, key = model.begunKey
        guard !left.isEmpty else { return }
        Haptics.tap()
        model.discard(left, on: key)
        scene.toast(left.count > 1 ? "Comments discarded" : "Comment discarded", undoTitle: "Undo") { for one in left { model.leave(one, on: key) } }
    }

    /// The newest push, on what it changed. The lines picked are the old code's.
    private func showPush() {
        Haptics.selection()
        Task {
            await model.showPush()
            guard model.pushed == nil, model.error == nil else { return }
            selectedLines = nil
            contextSection = .changes
            // That commit's too: it was on Changes already, and nothing noted it.
            model.keepPlace { $0.section = contextSection.rawValue }
        }
    }

    /// A file from What changed: Changes, scrolled to it once its section is built.
    private func openFile(_ path: String, _ proxy: ScrollViewProxy) {
        contextSection = .changes
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(350))
            withAnimation(.moves(.smooth(duration: 0.35))) { proxy.scrollTo(Self.fileID(path), anchor: .top) }
        }
    }

    private func readContext(_ stack: ReviewStack, _ layer: Layer, force: Bool = false) {
        Task { await model.context.load(stack: stack.id, pr: layer.pr, head: layer.headSha, supported: hostContext, force: force) }
    }

    /// What it is and how it stands, short: the code starts right under it. Its page on GitHub is
    /// in the menu, who wrote it and when are in Overview.
    private func header(_ layer: Layer) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(layer.title)
                .font(.ah(.title2).weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            HStack(spacing: 6) {
                Text(layer.role.isEmpty ? "#\(String(layer.pr))" : "#\(String(layer.pr)) · \(layer.role)").monospacedDigit().foregroundStyle(theme.muted)
                Text("·").foregroundStyle(theme.faint)
                Text(layer.status.word).foregroundStyle(LayerColor.tag(layer.status, theme))
                if layer.draft {
                    Text("·").foregroundStyle(theme.faint)
                    Text("Draft").foregroundStyle(theme.muted)
                }
                if let cur = layer.current, cur.files > 0 || cur.additions > 0 || cur.deletions > 0 {
                    Text("·").foregroundStyle(theme.faint)
                    Text("\(cur.files) file\(cur.files == 1 ? "" : "s")").foregroundStyle(theme.muted)
                    Text("+\(cur.additions)").foregroundStyle(theme.done)
                    Text("−\(cur.deletions)").foregroundStyle(theme.danger)
                }
            }
            .font(.ah(.footnote).weight(.medium).monospacedDigit())
            .lineLimit(1)
            .minimumScaleFactor(0.8)
        }
        .accessibilityElement(children: .combine)
    }

    /// What's in its way, what its checks and findings say, each a tap from the whole of it, and
    /// the session it came from. That it needs your review is its state, and the button below.
    private func verdictStrip(_ layer: Layer, _ confidence: LayerConfidence, _ stack: ReviewStack, _ proxy: ScrollViewProxy) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if let linked = model.linkedSession {
                SessionLinkChip(prefix: stack.owner?.uid == linked.uid && stack.origin?.uid != linked.uid ? "Fixes" : "Session", owner: linked) {
                    Haptics.selection()
                    scene.open(linked)
                }
            }

            // Rows that wrap: in one row that scrolled sideways, the findings chip was laid out
            // past the card's edge on a phone and its sliver didn't take a tap.
            FlowLayout(spacing: 8) {
                    // Merge readiness badge
                    if layer.state != "open" || confidence.onlyNeedsReview {
                        EmptyView()
                    } else if confidence.readyToMerge {
                        verdictPill("Ready for \(layer.baseRef)", symbol: "checkmark.seal.fill", color: theme.done)
                    } else if let blocker = confidence.missing.first {
                        verdictPill(blocker, symbol: "exclamationmark.circle", color: theme.limited)
                    }

                    // CI checks badge (tappable on hosts with reviewChecks to inspect runs/logs & rerun)
                    let checksBadge: AnyView = {
                        switch confidence.checks {
                        case .failing:
                            return AnyView(verdictPill("\(layer.checks.fail) failing", symbol: "xmark.circle.fill", color: theme.danger))
                        case .pending:
                            return AnyView(verdictPill("\(layer.checks.pending) running", symbol: "clock.fill", color: theme.run))
                        case .passing:
                            return AnyView(verdictPill("\(layer.checks.pass) passing", symbol: "checkmark.circle.fill", color: theme.done))
                        case .none:
                            return AnyView(verdictPill("No CI", symbol: "questionmark.circle", color: theme.muted))
                        }
                    }()
                    if hostChecks && confidence.checks != .none {
                        Button {
                            Haptics.selection()
                            showingChecks = true
                        } label: {
                            checksBadge
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint("Inspect CI checks and logs")
                    } else {
                        checksBadge
                    }

                    // Findings badge: the findings sit under the whole diff, so it takes you there.
                    let proposed = model.findings(for: layer.pr).filter { $0.state == .proposed }.count
                    if layer.blocking > 0 || layer.open > 0 || proposed > 0 {
                        Button {
                            Haptics.selection()
                            contextSection = .changes
                            // The page is lazy: past a long diff the first scroll lands on an
                            // estimate while sections materialize; stepping settles right on Findings.
                            withAnimation(.moves(.snappy)) { proxy.scrollTo("challenge", anchor: .top) }
                            Task {
                                for delay in [180, 280] {
                                    try? await Task.sleep(for: .milliseconds(delay))
                                    withAnimation(.moves(.snappy)) { proxy.scrollTo("challenge", anchor: .top) }
                                }
                            }
                        } label: {
                            if layer.blocking > 0 {
                                verdictPill("\(layer.blocking) blocking", symbol: "exclamationmark.triangle.fill", color: theme.danger)
                            } else if layer.open > 0 {
                                verdictPill("\(layer.open) open", symbol: "bubble.left.fill", color: theme.brand)
                            } else {
                                verdictPill("\(proposed) proposed", symbol: "sparkles", color: theme.brand)
                            }
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint("Shows the layer's findings")
                    }
                }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func verdictPill(_ text: String, symbol: String, color: Color) -> some View {
        Label(text, systemImage: symbol)
            .font(.ah(.caption).weight(.semibold))
            .lineLimit(1)
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(color.opacity(0.14), in: Capsule())
            .foregroundStyle(color)
    }

    private func section<Content: View>(_ title: String, _ symbol: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: MacCheck.on ? 8 : 12) {
            if !title.isEmpty { Label(title, systemImage: symbol).font(ReviewHeading.font).foregroundStyle(ReviewHeading.color(theme)).accessibilityAddTraits(.isHeader) }
            content()
        }
    }

    /// A Mac's: what the layer does, the rest of it a click away, and whose words they are.
    private func briefing(_ briefing: ReviewBriefing) -> some View {
        VStack(alignment: .leading, spacing: MacSpace.s) {
            MarkdownView(briefing.lead, compact: true)
            if !briefing.rest.isEmpty {
                Button { briefed.toggle() } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "chevron.forward").font(.system(size: 9, weight: .semibold)).rotationEffect(.degrees(briefed ? 90 : 0))
                        Text(briefing.restWords)
                    }
                    .font(.ah(.callout)).foregroundStyle(theme.text2)
                    .frame(height: 28).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityValue(briefed ? "Expanded" : "Collapsed")
                if briefed { MarkdownView(briefing.rest, compact: true) }
            }
            HStack(spacing: MacSpace.s) {
                Text("Written by a model from this diff").font(.ah(.caption)).foregroundStyle(theme.muted)
                if model.summarizing {
                    ProgressView().controlSize(.mini)
                } else {
                    Button("Write Again") { Task { await model.brief(force: true) } }
                        .buttonStyle(.plain).font(.ah(.caption).weight(.medium)).foregroundStyle(theme.text2)
                        .help("Write the briefing again")
                }
            }
        }
    }

    private func understand(_ layer: Layer) -> some View {
        section(MacCheck.on ? "Briefing" : "Intent", "lightbulb") {
            if MacCheck.on, let summary = layer.current?.summary, !summary.isEmpty {
                briefing(ReviewBriefing(summary)).environment(\.dropsDeadLinks, true)
            } else if let summary = layer.current?.summary, !summary.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text("Model briefing — a summary, not evidence").font(.ah(.caption)).foregroundStyle(theme.faint)
                        Spacer()
                        if model.summarizing {
                            ProgressView().controlSize(.mini)
                        } else {
                            Button("Write Again", systemImage: "arrow.clockwise") { Task { await model.brief(force: true) } }
                                .labelStyle(.iconOnly)
                                .buttonStyle(.borderless)
                                .font(.ah(.caption))
                                .tint(MacCheck.on ? theme.text2 : nil)
                                .help("Write the briefing again")
                        }
                    }
                    MarkdownView(summary, compact: true)
                }
                .modifier(ReviewBox())
                .transition(.moves(.opacity))
            } else if model.summarizing {
                HStack(spacing: 10) {
                    ProgressView()
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Writing a briefing…").font(.ah(.subheadline))
                        Text("The model reads this layer’s diff and its stack. It shows here when it’s done.").font(.ah(.caption)).foregroundStyle(theme.muted)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .modifier(ReviewBox(elsewhere: .init()))
                .transition(.moves(.opacity))
            } else if let blocked = model.briefingBlocked {
                VStack(alignment: .leading, spacing: 8) {
                    Label(blocked, systemImage: "text.bubble").font(.ah(.callout)).foregroundStyle(theme.muted)
                    HStack {
                        if blocked.contains("Settings") {
                            Button("Open Settings") { scene.sheet = .settings(SettingsSection.subscriptions.rawValue) }.buttonStyle(.bordered)
                        }
                        Button("Try Again") { Task { await model.brief() } }.buttonStyle(.borderless)
                    }
                }
            } else {
                // Gone at once: fading, it stood where it was while the text over it came in and moved the page on.
                Button("Brief Me on This Layer", systemImage: "text.bubble") { Task { await model.brief() } }.buttonStyle(.bordered)
                    .transition(.asymmetric(insertion: .opacity, removal: .identity))
            }
            if !hostContext || model.context.entry(stack: model.stack?.id ?? "", pr: layer.pr)?.value?.github == nil, let description = model.description, !description.body.isEmpty {
                DisclosureGroup("The PR’s description") {
                    MarkdownView(blocks: ReviewContextText.markdown(description.body), compact: true)
                        .environment(\.dropsDeadLinks, true)
                        .environment(\.hostFiles, HostFiles(place: "review|\(model.stack?.id ?? "")", load: { [review = model.review, id = model.stack?.id ?? ""] src in try? await review.image(id, src: src) }))
                }
                .modifier(ReviewBox())
            }
        }
        .animation(.smooth, value: model.summarizing)
    }

    /// The diff's head: which diff, how much of it is read, and the way to any file in it.
    private func inspectHead(_ layer: Layer, _ proxy: ScrollViewProxy) -> some View {
        section("Evidence", "doc.text.magnifyingglass") {
            Picker("Diff", selection: Binding(get: { model.diffScope }, set: { scope in Task { await model.loadDiff(scope) } })) {
                ForEach(model.scopes, id: \.self) { Text($0.label).tag($0) }
            }
            .pickerStyle(.segmented)
            .disabled(!model.canPickScope)
            if let failed = model.diffError {
                // Said where the diff goes, with the way to ask again, whether or not an
                // earlier scope's diff is still up under it.
                Banner(text: failed, tone: .error, action: ("Try Again", { Task { await model.loadDiff(model.diffScope) } }))
            }
            if let diff = model.diff {
                let files = model.diffFiles
                HStack(spacing: 8) {
                    let seen = files.filter { model.viewed.contains($0.path) }.count
                    Text(seen > 0 ? "\(seen) of \(files.count) viewed" : files.count == 1 ? "1 file" : "\(files.count) files")
                        .foregroundStyle(seen == files.count && seen > 0 ? theme.done : theme.text2)
                        .contentTransition(.numericText())
                    let added = files.reduce(0) { $0 + $1.additions }, removed = files.reduce(0) { $0 + $1.deletions }
                    if added > 0 { Text("+\(added)").foregroundStyle(theme.done) }
                    if removed > 0 { Text("−\(removed)").foregroundStyle(theme.danger) }
                    Spacer(minLength: 8)
                    if files.count > 1 { filesMenu(files, proxy) }
                }
                .font(.ah(.caption).weight(.semibold).monospacedDigit())
                // How far through the files you are, as a bar that fills.
                if files.count > 1 {
                    let seen = files.filter { model.viewed.contains($0.path) }.count
                    ProgressView(value: Double(seen), total: Double(files.count))
                        .tint(seen == files.count ? theme.done : theme.accentStrong)
                        .animation(.moves(.snappy(duration: 0.3)), value: seen)
                        .accessibilityHidden(true)
                }
                Text("\(diff.from.prefix(7))…\(diff.to.prefix(7))\(diff.kind == "range" ? " · range-diff" : "")")
                    .font(.ahMono(.caption2))
                    .foregroundStyle(theme.faint)
                    .lineLimit(1)
                if diff.truncated { Label("This diff is long; only its start is shown here.", systemImage: "scissors").font(.ah(.caption)).foregroundStyle(theme.limited) }
                if diff.text.isEmpty {
                    Text(Self.emptyDiff(model.diffScope)).foregroundStyle(theme.muted)
                }
            } else if model.diffError == nil, model.loading.contains("diff") {
                DiffPlaceholder()
            }
        }
        // A diff on its way in over the one shown (another scope): the old one steps back.
        .opacity(model.diff != nil && model.loading.contains("diff") ? 0.5 : 1)
        .animation(.smooth(duration: 0.2), value: model.loading.contains("diff"))
    }

    private static func emptyDiff(_ scope: DiffScope) -> String {
        switch scope {
        case .since: "Nothing changed since your review."
        case .push: "No line of the code changed in this push, only what it’s compared with."
        case .this, .cumulative: "No changes."
        }
    }

    /// Every file in the diff, to go straight to: its name, what it changes, whether it's viewed.
    private func filesMenu(_ files: [FileDiff], _ proxy: ScrollViewProxy) -> some View {
        let names = ReviewDiffPlaces.names(files.map(\.path))
        return Menu {
            ForEach(files) { file in
                Button {
                    Haptics.selection()
                    withAnimation(.moves(.smooth(duration: 0.35))) { proxy.scrollTo(Self.fileID(file.path), anchor: .top) }
                } label: {
                    Label {
                        Text(names[file.path] ?? file.path)
                        Text("+\(file.additions) −\(file.deletions) · \((file.path as NSString).deletingLastPathComponent)")
                    } icon: {
                        Image(systemName: model.viewed.contains(file.path) ? "checkmark.circle.fill" : "circle")
                    }
                }
            }
        } label: {
            Label("Files", systemImage: "list.bullet.indent")
                .font(.ah(.caption).weight(.semibold))
                .padding(.horizontal, 10)
                .frame(minHeight: 28)
                .background(theme.tile, in: Capsule())
                .contentShape(Capsule())
        }
        .menuOrder(.fixed)
        .accessibilityLabel("Jump to a file")
    }

    /// A file's section is found by the list's own id for it (its path), which the scroll
    /// view knows for sections it hasn't built yet; an id on the pinned header isn't.
    static func fileID(_ path: String) -> String { path }
    /// A file's lines, all of them one view.
    private static func bodyID(_ path: String) -> String { "lines of \(path)" }
    /// What stands under the files, counted as one more of them: no path is empty.
    private static let underFiles = ""
    /// The page itself: what's in sight of it, under the bar and what stands over it.
    private static let pageSpace = "layer page"

    /// How much of a file's lines has gone up past the top of the page, as the anchor that puts it back there
    /// (`ScrollViewProxy.scrollTo`); nil while its lines aren't what's at the top.
    private struct Down: Equatable {
        var part: Double?
        /// The page is above its first line.
        var above = false
        var width: CGFloat = 0
        /// Where the lines begin in the page, and how much of it there is to see.
        var top: CGFloat = 0
        var seen: CGFloat = 0
    }

    /// The files, each a section whose header pins while its lines scroll under it.
    @ViewBuilder
    private func diffFiles(_ layer: Layer, _ proxy: ScrollViewProxy) -> some View {
        if model.diff != nil {
            ForEach(model.diffFiles, id: \.path) { file in
                AhSection {
                    if !isShut(file.path) {
                        DiffFileBody(
                            file: file,
                            selected: selectedLines?.path == file.path ? selectedLines?.index : nil,
                            maxLines: whole.contains(file.path) ? nil : 300,
                            findings: model.findings(for: layer.pr).filter { $0.isOpen && $0.path == file.path },
                            pick: { index, line in pick(file.path, index, line) },
                            open: { finding in
                                Haptics.selection()
                                atLine = finding
                            },
                            tops: MacCheck.on ? nil : tops.of(file.path),
                            all: { whole.insert(file.path) }
                        )
                        .equatable()
                        .id(Self.bodyID(file.path))
                        .onGeometryChange(for: Down.self) { page in
                            // The page's width, not the file's own: as it changes, two files can have two for a moment.
                            let whole = page.bounds(of: .named(Self.pageSpace))?.size ?? .zero
                            var down = Down(width: whole.width, top: page.frame(in: .named(Self.pageSpace)).minY, seen: whole.height)
                            guard let seen = page.bounds(of: .scrollView), seen.minY < page.size.height else { return down }
                            down.above = seen.minY < 0
                            let room = page.size.height - seen.height
                            if !down.above { down.part = room > 1 ? Double(min(1, seen.minY / room)) : 0 }
                            return down
                        } action: { down in
                            tops.starts[file.path] = down.top
                            #if !targetEnvironment(macCatalyst)
                            let last = noted?.width
                            noted = down
                            guard shownNarrow == scene.narrow else { return }
                            if returning == nil, let last, abs(last - down.width) > 1 {
                                // Under a finger nothing is put back: the line in front from here on is your place.
                                if touched { model.keepPlace { $0.file = nil } } else { holdPlace(proxy) }
                            }
                            #endif
                            guard returning == nil, holding == nil else { return }
                            if let part = down.part {
                                let begins = tops.of(file.path).all.map(Double.init)
                                let line = ReviewModel.Place.firstLine(begins, from: Double(nameHeight - down.top))
                                let at = line.map { Double(down.top) + begins[$0] } ?? 0
                                model.keepPlace { $0.file = file.path; $0.down = part; $0.line = line; $0.standsAt = at }
                            } else if down.above, model.place?.file == file.path {
                                // Up over it, to the file before or the page's top.
                                model.keepPlace { $0.file = nil }
                            }
                        }
                        .counted(file.path, in: tops)
                        // Stepping back while another scope's diff is on its way (the lines
                        // only: dimmed, the pinned header let them show through it).
                        .opacity(model.loading.contains("diff") ? 0.5 : 1)
                        #if targetEnvironment(macCatalyst)
                        .padding(.horizontal, -MacSpace.l)
                        .padding(.bottom, MacSpace.s)
                        #else
                        .padding(.bottom, 14)
                        #endif
                        .transition(.moves(.opacity))
                    } else {
                        Color.clear.frame(height: 6)
                    }
                } header: {
                    fileHeader(file, layer, proxy)
                        .padding(.vertical, Self.fileHeaderPad)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { nameHeight = $0 }
                        // The page's ground behind it, edge to edge: lines pass under it.
                        #if targetEnvironment(macCatalyst)
                        .background { theme.surface.padding(.horizontal, -16) }
                        #else
                        .background { theme.page(cards: scene.standsOnCards).padding(.horizontal, -16) }
                        #endif
                }
            }
        }
    }

    #if targetEnvironment(macCatalyst)
    private static let fileHeaderPad: CGFloat = 3
    #else
    private static let fileHeaderPad: CGFloat = 8
    #endif

    /// A viewed file stays folded until it's opened again; any other is open until folded.
    private func isShut(_ path: String) -> Bool {
        folded.contains(path) != model.viewed.contains(path)
    }

    /// Folding a file from deep inside it leaves its header where it was, the next file
    /// coming up under it: left to the scroll view, the page stayed as far down as it had
    /// been and landed somewhere in the files after.
    private func toggleFold(_ path: String, _ proxy: ScrollViewProxy? = nil) {
        let shutting = !isShut(path)
        withAnimation(.moves(.snappy(duration: 0.25))) {
            if folded.contains(path) { folded.remove(path) } else { folded.insert(path) }
        }
        if shutting { settle(on: path, proxy) }
    }

    /// Once the fold has been laid out (the next turn), the page goes to the file's start.
    private func settle(on path: String, _ proxy: ScrollViewProxy?) {
        guard let proxy else { return }
        Task {
            withAnimation(.moves(.snappy(duration: 0.25))) { proxy.scrollTo(Self.fileID(path), anchor: .top) }
        }
    }

    /// Viewed folds the file away and counts it; un-viewed opens it again.
    private func toggleViewed(_ path: String, _ proxy: ScrollViewProxy? = nil) {
        let on = !model.viewed.contains(path)
        if on { Haptics.tap() } else { Haptics.selection() }
        withAnimation(.moves(.snappy(duration: 0.28))) {
            model.setViewed(path, on)
            folded.remove(path)
            if selectedLines?.path == path { selectedLines = nil }
        }
        if on { settle(on: path, proxy) }
    }

    /// A file's name over its folder, what it adds and removes, a tap to fold it, and its
    /// Viewed box.
    private func fileHeader(_ file: FileDiff, _ layer: Layer, _ proxy: ScrollViewProxy) -> some View {
        let shut = isShut(file.path)
        let viewed = model.viewed.contains(file.path)
        let name = (file.path as NSString).lastPathComponent
        let folder = (file.path as NSString).deletingLastPathComponent
        return HStack(spacing: 8) {
            Button {
                toggleFold(file.path, proxy)
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "chevron.right")
                        .font(.ah(.caption2).weight(.bold))
                        .foregroundStyle(theme.faint)
                        .rotationEffect(.degrees(shut ? 0 : 90))
                    HStack(spacing: 0) {
                        if !folder.isEmpty { Text(folder + "/").foregroundStyle(theme.muted) }
                        Text(name).fontWeight(.semibold).foregroundStyle(viewed ? theme.muted : theme.text)
                    }
                    .font(.ahMono(.caption))
                    .lineLimit(1)
                    .truncationMode(.head)
                    Spacer(minLength: 6)
                    HStack(spacing: 4) {
                        if file.additions > 0 { Text("+\(file.additions)").foregroundStyle(theme.done) }
                        if file.deletions > 0 { Text("−\(file.deletions)").foregroundStyle(theme.danger) }
                    }
                    .font(.ah(.caption2).weight(.semibold).monospacedDigit())
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(file.path), \(file.additions) added, \(file.deletions) removed")
            .accessibilityHint(shut ? "Shows its changes" : "Folds its changes away")
            Button { toggleViewed(file.path, proxy) } label: {
                Image(systemName: viewed ? "checkmark.circle.fill" : "circle")
                    .font(MacCheck.on ? .system(size: 14) : .ah(.title3))
                    .foregroundStyle(viewed ? theme.done : theme.faint)
                    .contentTransition(.symbolEffect(.replace))
                    .frame(width: 36, height: 30)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .touchTarget()
            .accessibilityLabel("Viewed")
            .accessibilityAddTraits(viewed ? .isSelected : [])
            .help(viewed ? "Mark as not viewed" : "Mark as viewed")
            Menu {
                Button("Ask the Reviewer About This File", systemImage: "sparkles") {
                    Haptics.selection()
                    model.attach(.file(pr: layer.pr, path: file.path))
                    showingReviewer = true
                }
                Button(viewed ? "Mark as Not Viewed" : "Mark as Viewed", systemImage: viewed ? "circle" : "checkmark.circle") { toggleViewed(file.path, proxy) }
                Button(shut ? "Unfold" : "Fold", systemImage: shut ? "chevron.down" : "chevron.up") { toggleFold(file.path, proxy) }
            } label: {
                Image(systemName: "ellipsis").foregroundStyle(theme.muted).frame(width: 32, height: 30).contentShape(Rectangle())
            }
            #if targetEnvironment(macCatalyst)
            .menuStyle(.button).buttonStyle(.plain).fixedSize()
            #endif
            .accessibilityLabel("More for \(name)")
            .help("More for \(name)")
        }
    }

    // MARK: Architecture

    /// How the layer changes the system, read from its whole diff (This layer) at the head shown.
    @ViewBuilder
    private func architecture(_ layer: Layer, _ proxy: ScrollViewProxy) -> some View {
        section(MacCheck.on ? "" : "Architecture", "point.3.filled.connected.trianglepath.dotted") {
            if let overview = model.architecture {
                if overview.isEmpty {
                    Text("This layer’s diff is empty.").font(.ah(.callout)).foregroundStyle(theme.muted)
                } else {
                    ArchitectureSection(overview: overview, stale: model.architectureIsStale, currentHead: layer.current?.headSha ?? layer.headSha,
                                        reload: { Task { await model.loadDiff(.this) } },
                                        show: { show($0, proxy) })
                }
            } else if model.diffScope != .this {
                Button("Read it from this layer’s whole change", systemImage: "point.3.filled.connected.trianglepath.dotted") { Task { await model.loadDiff(.this) } }
                    .font(.ah(.callout)).buttonStyle(.borderless)
            } else if model.loading.contains("diff") {
                ProgressView().frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    /// A claim's line, in the diff: its file opens (whole, when the line is past the first
    /// 300), the page scrolls to it, and it's picked, as a finding's line is.
    private func show(_ evidence: ArchitectureOverview.Evidence, _ proxy: ScrollViewProxy) {
        guard let file = model.diffFiles.first(where: { $0.path == evidence.path }), file.lines.indices.contains(evidence.index) else { return }
        Haptics.selection()
        withAnimation(.moves(.snappy(duration: 0.25))) {
            if isShut(file.path) { toggleFold(file.path) }
            if evidence.index >= 300 { whole.insert(file.path) }
            selectedLines = (file.path, evidence.index, [file.lines[evidence.index]])
            proxy.scrollTo(Self.fileID(file.path), anchor: .top)
        }
        Task {
            try? await Task.sleep(for: .milliseconds(280))
            withAnimation(.moves(.smooth(duration: 0.4))) { proxy.scrollTo("\(file.path):\(evidence.index)", anchor: .center) }
        }
    }

    /// Where a finding's line sits in the diff shown, if it's there.
    private func place(of finding: Finding) -> (file: FileDiff, index: Int)? {
        guard let path = finding.path, let file = model.diffFiles.first(where: { $0.path == path }) else { return nil }
        guard let start = finding.lineStart else { return (file, 0) }
        return file.lines.firstIndex { $0.number == start && $0.kind != .del }.map { (file, $0) }
    }

    private func canShow(_ finding: Finding) -> Bool { place(of: finding) != nil }

    /// A finding's place, in the diff: its file opens, the page scrolls to the line, and the
    /// line is picked, its actions in the bar.
    private func show(_ finding: Finding, _ proxy: ScrollViewProxy) {
        guard let (file, index) = place(of: finding) else { return }
        Haptics.selection()
        withAnimation(.moves(.snappy(duration: 0.25))) {
            if isShut(file.path) { toggleFold(file.path) }
            if file.lines.indices.contains(index), file.lines[index].number != nil {
                selectedLines = (file.path, index, [file.lines[index]])
            }
            // The file first: its lines are only there to scroll to once it's been built.
            proxy.scrollTo(Self.fileID(file.path), anchor: .top)
        }
        Task {
            try? await Task.sleep(for: .milliseconds(280))
            withAnimation(.moves(.smooth(duration: 0.4))) { proxy.scrollTo("\(file.path):\(index)", anchor: .center) }
        }
    }

    /// A tapped line is picked (tap it again to let go); the bar below turns into its actions.
    private func pick(_ path: String, _ index: Int, _ line: DiffLine) {
        guard line.number != nil else { return }
        Haptics.selection()
        withAnimation(.moves(.snappy(duration: 0.2))) {
            if selectedLines?.path == path && selectedLines?.index == index {
                selectedLines = nil
            } else {
                selectedLines = (path, index, [line])
            }
        }
    }

    private func challenge(_ layer: Layer, _ stack: ReviewStack, _ proxy: ScrollViewProxy) -> some View {
        let messages = model.thread.filter { $0.pr == nil || $0.pr == layer.pr }
        let findings = model.findings(for: layer.pr)
        return section("Reviewer & Findings", "bubble.left.and.exclamationmark.bubble.right") {
            Button {
                Haptics.selection()
                showingReviewer = true
            } label: {
                HStack(alignment: .center, spacing: 10) {
                    Image(systemName: "sparkles")
                        .font(.ah(.title3))
                        .foregroundStyle(theme.accent)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(messages.isEmpty ? "Converse with the Reviewer" : "Reviewer conversation (\(messages.count))")
                            .font(.ah(.subheadline).weight(.semibold))
                            .foregroundStyle(theme.text)
                        if let last = messages.last(where: { $0.role != "user" }) {
                            Text(last.text.replacingOccurrences(of: "\n", with: " "))
                                .font(.ah(.caption))
                                .foregroundStyle(theme.muted)
                                .lineLimit(2)
                        } else {
                            Text("Ask whether to merge, explore risks, or turn answers into fixes for \(model.linkedSession?.title ?? "the session").")
                                .font(.ah(.caption))
                                .foregroundStyle(theme.muted)
                                .lineLimit(2)
                        }
                    }
                    Spacer(minLength: 6)
                    if model.loading.contains("ask") {
                        ProgressView().controlSize(.small)
                    } else {
                        Image(systemName: "chevron.right")
                            .font(.ah(.footnote).weight(.semibold))
                            .foregroundStyle(theme.faint)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .modifier(ReviewBox(elsewhere: .init()))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            HStack {
                Text("Findings").font(.ah(.subheadline).weight(.semibold))
                if !findings.isEmpty { Text("\(findings.count)").font(.ah(.caption).monospacedDigit()).foregroundStyle(theme.muted) }
                Spacer()
                Menu {
                    Button("Add a Finding", systemImage: "flag") { addFinding() }
                    Button("Import GitHub Threads", systemImage: "square.and.arrow.down") { importThreads() }
                } label: {
                    Label("Add", systemImage: "plus").font(.ah(.caption).weight(.semibold))
                } primaryAction: {
                    addFinding()
                }
            }
            .padding(.top, 6)
            if findings.isEmpty { Text("No findings on this layer. Tap any diff line to ask, queue a comment, or send directly to the session.").font(.ah(.callout)).foregroundStyle(theme.muted) }
            ForEach(findings) { finding in
                FindingRow(
                    finding: finding,
                    model: model,
                    resolve: { resolving = finding },
                    ask: {
                        Haptics.selection()
                        model.attach(.finding(id: finding.id))
                        showingReviewer = true
                    },
                    show: canShow(finding) ? { show(finding, proxy) } : nil
                )
            }
        }
        .animation(.smooth, value: model.loading.contains("ask"))
        .animation(.smooth, value: findings.count)
    }

    private func verify(_ layer: Layer, _ confidence: LayerConfidence) -> some View {
        section(MacCheck.on ? "Tests and gates" : "Tests & Gates", "checkmark.shield") {
            // One checklist: your review and the checks first, then the host's gates, less the
            // two that would only say those again.
            let gates = layer.gates.filter { $0.key != "reviewed" && $0.key != "checks" }
            VStack(alignment: .leading, spacing: 0) {
                CheckRow(state: reviewState(confidence), text: confidence.reviewText)
                Divider().padding(.leading, 40)
                CheckRow(state: checksState(confidence.checks), text: confidence.checksText)
                ForEach(gates, id: \.key) { gate in
                    Divider().padding(.leading, 40)
                    CheckRow(state: gate.ok ? .ok : .no, text: gate.label, detail: gate.ok ? nil : gate.detail)
                }
            }
            .padding(.horizontal, MacCheck.on ? -12 : 0)
            .modifier(ReviewBox(padding: 0))
            switch layer.needs {
            case "conflict":
                Label("Conflicts with its base: needs a restack", systemImage: "exclamationmark.triangle").foregroundStyle(theme.limited).font(.ah(.callout))
            case "merging", "queued":
                Label(layer.needs == "queued" ? "In GitHub’s merge queue" : "GitHub is merging it", systemImage: "clock").foregroundStyle(theme.run).font(.ah(.callout))
            default:
                EmptyView()
            }
            if let verdict = confidence.verdict {
                VStack(alignment: .leading, spacing: 6) {
                    Text("The reviewer model’s verdict on the fixes. It can be wrong (it has called a finding fixed with one of its cases still failing): check before you accept.").font(.ah(.caption)).foregroundStyle(theme.faint)
                    Text(verdict.summary).font(.ah(.callout))
                    ForEach(verdict.items, id: \.id) { item in
                        Label("Finding \(item.id): \(item.verdict) — \(item.evidence)", systemImage: item.verdict == "addressed" ? "checkmark" : item.verdict == "partly" ? "circle.lefthalf.filled" : "xmark").font(.ah(.caption))
                    }
                    if !verdict.unrequested.isEmpty {
                        Text("Changes nobody asked for:").font(.ah(.caption).weight(.semibold)).foregroundStyle(theme.limited)
                        ForEach(verdict.unrequested, id: \.self) { change in
                            Text("• \(change.title)\(change.path.map { " (\($0))" } ?? "")").font(.ah(.caption))
                        }
                    }
                    Button {
                        Haptics.tap()
                        Task {
                            await model.acceptFixes()
                            if model.error == nil {
                                Haptics.success()
                                scene.toast("Accepted fixes")
                            }
                        }
                    } label: {
                        HStack(spacing: 6) {
                            if model.loading.contains("accept") { ProgressView().controlSize(.small) }
                            Text(model.loading.contains("accept") ? "Accepting…" : "Accept These Fixes")
                        }
                    }
                    .buttonStyle(.bordered)
                    .disabled(model.loading.contains("accept") || !model.canDecide)
                    .modifier(PushedFirst(model: model))
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .modifier(ReviewBox(elsewhere: .init()))
            }
            if confidence.agentWorking, let dispatch = layer.dispatch {
                if dispatch.kind == "github" {
                    // Changes requested on GitHub: its author has them; a push brings it back here.
                    Label("Changes requested on GitHub · waiting on its author", systemImage: "person.crop.circle.badge.clock")
                        .foregroundStyle(theme.run)
                } else {
                    Label("\(dispatch.targetTitle ?? "The agent") is fixing \(dispatch.findings.count) finding\(dispatch.findings.count == 1 ? "" : "s")", systemImage: "wrench.and.screwdriver")
                        .foregroundStyle(theme.run)
                }
            }
        }
    }

    private func reviewState(_ confidence: LayerConfidence) -> CheckRow.State {
        switch confidence.review {
        case .current, .rebasedSamePatch: return .ok
        case .changedSinceReview: return .attention
        case .notReviewed: return .todo
        }
    }

    private func checksState(_ outcome: Checks.Outcome) -> CheckRow.State {
        switch outcome {
        case .passing: return .ok
        case .failing: return .no
        case .pending: return .waiting
        case .none: return .unknown
        }
    }

    // MARK: The decision bar

    @ViewBuilder
    private func bar(_ layer: Layer, _ confidence: LayerConfidence, _ proxy: ScrollViewProxy) -> some View {
        // Each button is glass of its own, in no shared container (`check-workspace.py`).
        ZStack {
            if let selected = selectedLines, let line = selected.lines.first, let number = line.number {
                lineBar(layer, selected.path, number, line)
                    .transition(.moves(AnyTransition(.blurReplace)))
            } else {
                decisionBar(layer, confidence)
                    .transition(.moves(AnyTransition(.blurReplace)))
            }
        }
        #if targetEnvironment(macCatalyst)
        .frame(minHeight: 52)
        .padding(.horizontal, MacSpace.l)
        .frame(maxWidth: .infinity)
        .background(theme.surface)
        .overlay(alignment: .top) { Rectangle().fill(theme.line).frame(height: 1) }
        #else
        .padding(.horizontal, 14)
        .padding(.top, 6)
        .padding(.bottom, 8)
        #endif
        .animation(.moves(.snappy(duration: 0.25)), value: selectedLines?.index)
        .animation(.moves(.snappy(duration: 0.3)), value: confidence)
    }

    /// A line picked in the diff: ask the reviewer about it, queue a finding on it, or send it to
    /// the session. Labelled while they fit on one line; at larger text, icons (still named for
    /// VoiceOver) rather than words broken in two.
    private func lineBar(_ layer: Layer, _ path: String, _ number: Int, _ line: DiffLine) -> some View {
        ViewThatFits(in: .horizontal) {
            lineBarRow(layer, path, number, line, titles: true)
            lineBarRow(layer, path, number, line, titles: false)
        }
        .padding(6)
        .ahGlass(in: Capsule())
    }

    private func lineBarRow(_ layer: Layer, _ path: String, _ number: Int, _ line: DiffLine, titles: Bool) -> some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 1) {
                Text("L\(String(number))").font(.ah(.subheadline).weight(.semibold)).monospacedDigit().lineLimit(1)
                Text((path as NSString).lastPathComponent).font(.ahMono(.caption2)).foregroundStyle(theme.muted).lineLimit(1).truncationMode(.middle)
            }
            .padding(.leading, 6)
            .frame(minWidth: 44, alignment: .leading)
            .layoutPriority(-1)
            Spacer(minLength: 4)
            Button {
                Haptics.selection()
                model.attach(.lines(pr: layer.pr, path: path, start: number, end: number, text: line.text))
                selectedLines = nil
                showingReviewer = true
            } label: {
                lineAction("Ask", "sparkles", titles: titles)
            }
            .ahGlassButton()
            .accessibilityLabel("Ask the Reviewer About L\(String(number))")
            .accessibilityIdentifier("line-ask")
            // Queue is the one to reach for (a finding kept with the review, sent with the rest);
            // Send goes to the session at once.
            Button {
                Haptics.selection()
                queueing = model.begin(path: path, lines: selectedLines?.lines ?? [line], sends: false)
            } label: {
                lineAction("Queue", "flag.fill", titles: titles).foregroundStyle(theme.accentInk)
            }
            .ahGlassButton(prominent: true, tint: theme.accentStrong)
            .accessibilityLabel("Queue a Finding on L\(String(number))")
            .accessibilityIdentifier("line-queue")
            Button {
                Haptics.selection()
                messaging = model.begin(path: path, lines: [line], sends: true)
            } label: {
                lineAction("Send", "paperplane", titles: titles)
            }
            .ahGlassButton()
            .accessibilityLabel("Send L\(String(number)) to the Session Now")
            .accessibilityIdentifier("line-send")
            Button {
                selectedLines = nil
            } label: {
                Image(systemName: "xmark").font(.ah(.subheadline).weight(.semibold)).frame(width: 20, height: 20)
            }
            .ahGlassButton(in: Circle())
            .buttonBorderShape(.circle)
            .accessibilityLabel("Let go of the line")
        }
    }

    /// One of the line bar's actions: its word never breaks, and goes when there's no room for it.
    private func lineAction(_ title: String, _ symbol: String, titles: Bool) -> some View {
        Label(title, systemImage: symbol)
            .labelStyle(LineActionLabelStyle(titles: titles))
            .font(.ah(.subheadline).weight(.semibold))
            .lineLimit(1)
            .fixedSize()
            .accessibilityLabel(title)
    }

    @ViewBuilder
    private func decisionBar(_ layer: Layer, _ confidence: LayerConfidence) -> some View {
        #if targetEnvironment(macCatalyst)
        macDecisionBar(layer, confidence)
        #else
        if scene.narrow {
            phoneDecisionBar(layer, confidence)
        } else {
            // One row while it fits; at the largest type sizes the decision takes a row of its own
            // over the secondary actions and menu, rather than being cut to "I reviewe…".
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    primary(layer, confidence)
                        .frame(maxWidth: .infinity)
                    secondary(layer, confidence)
                }
                VStack(spacing: 8) {
                    primary(layer, confidence)
                        .frame(maxWidth: .infinity)
                    HStack(spacing: 8) {
                        Spacer(minLength: 0)
                        secondary(layer, confidence)
                    }
                }
            }
        }
        #endif
    }

    /// A phone's foot is one row: the decision, the one step that follows it when there is one, and
    /// a menu with the rest. The Reviewer is in the bar at the top.
    private func phoneDecisionBar(_ layer: Layer, _ confidence: LayerConfidence) -> some View {
        HStack(spacing: 8) {
            primary(layer, confidence).frame(maxWidth: .infinity)
            if layer.state == "open", openFindings(layer) > 0 {
                feedback(layer)
            } else if confidence.review == .current || confidence.review == .rebasedSamePatch || layer.state != "open" {
                nextLayer
            }
            more(layer, confidence)
        }
    }

    private func openFindings(_ layer: Layer) -> Int { model.findings(for: layer.pr).filter(\.isOpen).count }

    @ViewBuilder
    private func secondary(_ layer: Layer, _ confidence: LayerConfidence) -> some View {
        Button {
            Haptics.selection()
            showingReviewer = true
        } label: {
            ZStack(alignment: .topTrailing) {
                Image(systemName: "sparkles")
                    .font(.ah(.subheadline).weight(.semibold))
                    .frame(width: 22, height: 22)
                    .padding(.vertical, 6)
                if !model.attachments.isEmpty {
                    Circle()
                        .fill(theme.brand)
                        .frame(width: 7, height: 7)
                        .offset(x: 4, y: 2)
                }
            }
        }
        .ahGlassButton(in: Circle())
        .buttonBorderShape(.circle)
        .accessibilityLabel("Open Reviewer Chat")

        if layer.state == "open" { feedback(layer) }
        nextLayer
        more(layer, confidence)
    }

    /// Your findings, on their way: to the session that made it, or to its author on GitHub.
    private func feedback(_ layer: Layer) -> some View {
        let openCount = openFindings(layer)
        // Nobody here made it: your review goes to its author, on GitHub.
        let author = toAuthor(layer)
        return Button {
            Haptics.selection()
            if author { reviewingOnGitHub = true } else { dispatchRequest = LayerDispatchRequest(kind: nil, initialExtra: "") }
        } label: {
            HStack(spacing: 4) {
                Image(systemName: author ? "arrow.triangle.pull" : "paperplane")
                if openCount > 0 {
                    Text("\(openCount)").monospacedDigit()
                }
            }
            .font(.ah(.subheadline).weight(.semibold))
            .padding(.vertical, 6)
        }
        .ahGlassButton()
        .accessibilityIdentifier(author ? "review-on-github" : "send-to-session")
        .accessibilityLabel(author ? (layer.open > 0 ? "Request Changes on GitHub, \(layer.open) open" : "Review on GitHub") : openCount > 0 ? "Send \(openCount) findings to session" : "Send feedback to session")
    }

    @ViewBuilder private var nextLayer: some View {
        if let next = model.neighbor(1) {
            Button { go(to: next) } label: {
                HStack(spacing: 4) {
                    Text(next.role.isEmpty ? "#\(String(next.pr))" : next.role).lineLimit(1)
                    Image(systemName: "chevron.down")
                }
                .font(.ah(.subheadline).weight(.semibold))
                .padding(.vertical, 6)
            }
            .ahGlassButton()
            .accessibilityLabel("Next layer, \(next.name)")
        }
    }

    /// The one thing to do next: accept fixes, merge, approve & merge, mark reviewed, or what it's waiting on.
    @ViewBuilder
    private func primary(_ layer: Layer, _ confidence: LayerConfidence) -> some View {
        let reviewed = confidence.review == .current || confidence.review == .rebasedSamePatch
        if layer.state == "merged" || layer.state == "closed" {
            Label(layer.state == "merged" ? "Merged" : "Closed", systemImage: layer.state == "merged" ? "checkmark.circle.fill" : "xmark.circle")
                .font(.ah(.subheadline).weight(.semibold))
                .foregroundStyle(layer.state == "merged" ? theme.done : theme.muted)
                .modifier(DecisionNote())
        } else if confidence.verdict != nil {
            let accepting = model.loading.contains("accept")
            Button {
                Haptics.tap()
                Task {
                    await model.acceptFixes()
                    if model.error == nil {
                        Haptics.success()
                        scene.toast("Accepted fixes")
                    } else {
                        Haptics.failure()
                    }
                }
            } label: {
                HStack(spacing: 6) {
                    if accepting { ProgressView().tint(theme.accentInk) } else { Image(systemName: "checkmark.seal.fill") }
                    Text(accepting ? "Accepting…" : "Accept Fixes").lineLimit(1)
                }
                .font(.ah(.subheadline).weight(.semibold))
                .foregroundStyle(theme.accentInk)
                .modifier(DecisionLabel())
            }
            .modifier(DecisionButton(tint: theme.accentStrong))
            .disabled(accepting || !model.canDecide)
            .modifier(PushedFirst(model: model))
        } else if confidence.readyToMerge {
            Button {
                Haptics.selection()
                mergeRequest = model.stackAsShown.map { LayerMergeRequest(stack: $0, pr: layer.pr, approveHead: false) }
            } label: {
                // Ink on the green, as ah's light controls carry it: white on it barely read.
                Label("Merge #\(String(layer.pr))…", systemImage: "arrow.triangle.merge")
                    .foregroundStyle(MacCheck.on ? theme.accentInk : theme.background)
                    .font(.ah(.subheadline).weight(.semibold))
                    .modifier(DecisionLabel())
            }
            .modifier(DecisionButton(tint: theme.done))
            .disabled(model.behind)
            .modifier(PushedFirst(model: model))
        } else if !reviewed {
            // Reviewing comes first, even with every other gate green: a green Approve & Merge
            // was the main action on a layer nobody had read yet (it's in ⋯ for that case).
            let approving = model.loading.contains("approve")
            Button {
                Haptics.tap()
                Task {
                    await model.markReviewed(true)
                    if model.error == nil, model.layer?.approved == true {
                        Haptics.success()
                        scene.toast("Marked #\(String(layer.pr)) reviewed")
                    } else {
                        Haptics.failure()
                    }
                }
            } label: {
                HStack(spacing: 6) {
                    if approving { ProgressView().tint(MacCheck.on ? theme.text : theme.accentInk) } else { Image(systemName: "checkmark.seal") }
                    Text(approving ? "Saving…" : confidence.review == .changedSinceReview ? "Reviewed Changes" : "Mark Reviewed").lineLimit(1)
                }
                .font(.ah(.subheadline).weight(.semibold))
                .foregroundStyle(MacCheck.on ? theme.text : theme.accentInk)
                .modifier(DecisionLabel())
            }
            .modifier(DecisionButton(tint: theme.accentStrong, routine: true))
            .disabled(approving || !model.canDecide)
            .modifier(PushedFirst(model: model))
        } else {
            VStack(spacing: 1) {
                Label("Reviewed", systemImage: "checkmark.seal.fill")
                    .font(.ah(.subheadline).weight(.semibold))
                    .foregroundStyle(theme.done)
                if let waiting = confidence.missing.first {
                    Text("Waiting on: \(waiting)").font(.ah(.caption2)).foregroundStyle(theme.muted).lineLimit(1)
                }
            }
            .modifier(DecisionNote())
            .accessibilityElement(children: .combine)
        }
    }

    /// Everything else a layer can be asked for, in one place.
    private func more(_ layer: Layer, _ confidence: LayerConfidence) -> some View {
        Menu {
            if let previous = model.neighbor(-1) {
                Button("Previous Layer: \(previous.name)", systemImage: "chevron.up") { go(to: previous) }
            }
            // Beside the menu where there's room, or once this layer is read.
            if scene.narrow, !MacCheck.on, let next = model.neighbor(1) {
                Button("Next Layer: \(next.name)", systemImage: "chevron.down") { go(to: next) }
            }
            if layer.state == "open" {
                Section {
                    if confidence.onlyNeedsReview {
                        Button("Approve & Merge #\(String(layer.pr))…", systemImage: "arrow.triangle.merge") {
                            Haptics.selection()
                            mergeRequest = model.stackAsShown.map { LayerMergeRequest(stack: $0, pr: layer.pr, approveHead: true) }
                        }
                        .disabled(!model.canDecide)
                        .modifier(PushedFirst(model: model))
                    }
                    if scene.narrow, !MacCheck.on, toAuthor(layer) {
                        Button("Review on GitHub…", systemImage: "arrow.triangle.pull") { reviewingOnGitHub = true }
                            .accessibilityIdentifier("review-on-github")
                    }
                    let sessionTitle = model.linkedSession?.title ?? "Session"
                    Button("Send to \(sessionTitle)…", systemImage: "paperplane") {
                        dispatchRequest = LayerDispatchRequest(kind: nil, initialExtra: "")
                    }
                    Button("Ask the Agent to Merge…", systemImage: "arrow.triangle.merge") {
                        dispatchRequest = LayerDispatchRequest(kind: "merge", initialExtra: "")
                    }
                    .disabled(!confidence.readyToMerge || model.behind)
                    switch layer.needs {
                    case "restack", "conflict":
                        Button("Ask the Agent to Restack…", systemImage: "square.stack.3d.up") {
                            dispatchRequest = LayerDispatchRequest(kind: "restack", initialExtra: "")
                        }
                    case "retarget":
                        Button("Retarget onto \(model.stack?.trunk ?? "trunk")", systemImage: "arrow.turn.down.right") {
                            Haptics.tap()
                            Task {
                                await model.retarget()
                                if model.error == nil { scene.toast("Retargeted #\(String(layer.pr))") }
                            }
                        }
                        .disabled(model.loading.contains("retarget"))
                    default:
                        EmptyView()
                    }
                    if layer.draft {
                        Button("Mark Ready for Review", systemImage: "eye") {
                            Haptics.tap()
                            Task {
                                await model.ready()
                                if model.error == nil { scene.toast("Marked #\(String(layer.pr)) ready") }
                            }
                        }
                        .disabled(model.loading.contains("ready"))
                    }
                }
            }
            Section {
                if layer.approved && confidence.review != .changedSinceReview {
                    Button(role: .destructive) {
                        Haptics.tap()
                        Task {
                            await model.markReviewed(false)
                            if model.error == nil { scene.toast("Withdrew review") }
                        }
                    } label: { RedMenuLabel("Withdraw My Review", systemImage: "arrow.uturn.backward") }
                }
                if layer.state == "open" {
                    Button(role: .destructive) {
                        Haptics.selection()
                        closingLayer = layer
                    } label: { RedMenuLabel("Reject #\(String(layer.pr))…", systemImage: "xmark.circle") }
                }
            }
            // Its links are one line, so the menu fits a phone's screen without scrolling.
            Section {
                if let url = URL(string: layer.url) {
                    Button("Open on GitHub", systemImage: "safari") { openURL(url) }
                }
                share(layer)
            }
        } label: {
            #if targetEnvironment(macCatalyst)
            Image(systemName: "ellipsis").font(.system(size: 14, weight: .regular)).foregroundStyle(theme.text2)
                .frame(width: 28, height: 28).contentShape(Rectangle())
                .ahHover(mac: RoundedRectangle(cornerRadius: 6, style: .continuous))
            #else
            Image(systemName: "ellipsis")
                .font(.ah(.subheadline).weight(.semibold))
                .frame(width: 22, height: 22)
                .padding(.vertical, 6)
            #endif
        }
        #if targetEnvironment(macCatalyst)
        .menuStyle(.button).buttonStyle(.plain).fixedSize()
        #else
        .ahGlassButton(in: Circle())
        .buttonBorderShape(.circle)
        #endif
        .tint(.primary)
        .accessibilityLabel("More for \(layer.name)")
    }

    /// Every way to hand this layer on: its page on GitHub, or a link to this review, to paste in a
    /// session's box or open on another device.
    private func share(_ layer: Layer) -> some View {
        Menu("Share", systemImage: "square.and.arrow.up") {
            if let url = URL(string: layer.url) {
                ShareLink(item: url) { Label("Share the PR", systemImage: "arrow.triangle.pull") }
            }
            if let id = model.stack?.id {
                LinkButtons(place: Place(.review(ReviewRoute(stack: id, pr: layer.pr))), scene: scene)
            }
        }
    }

    /// On a phone, puts the path at the layer shown, without the stack's animation, so a link
    /// or a restored window lands where you are.
    private func followSelection() {
        guard scene.narrow, !overSession, let id = model.stack?.id, let pr = model.selectedPR, let last = scene.reviewPath.last, last.stack == id, last.pr != pr else { return }
        var quiet = Transaction()
        quiet.disablesAnimations = true
        withTransaction(quiet) { scene.reviewPath[scene.reviewPath.count - 1] = ReviewRoute(stack: id, pr: pr) }
    }

    private static let nextKey = KeyEquivalent.downArrow, previousKey = KeyEquivalent.upArrow

    /// Hidden buttons carrying the layer chords (the visible ones only display them). The Mac's
    /// are its Review menu's.
    private var layerChords: some View {
        ZStack {
            if let next = model.neighbor(1) {
                Button("Next layer") { go(to: next) }.keyboardShortcut(Self.nextKey, modifiers: [.command, .option])
            }
            if let previous = model.neighbor(-1) {
                Button("Previous layer") { go(to: previous) }.keyboardShortcut(Self.previousKey, modifiers: [.command, .option])
            }
        }
        .opacity(0)
        .frame(width: 0, height: 0)
        .accessibilityHidden(true)
        .allowsHitTesting(false)
    }

    /// Another layer of the stack: in place beside the list, as its own page on a phone.
    private func go(to layer: Layer) {
        Haptics.selection()
        if scene.narrow, !overSession, let id = model.stack?.id, !scene.reviewPath.isEmpty {
            scene.reviewPath[scene.reviewPath.count - 1] = ReviewRoute(stack: id, pr: layer.pr)
        } else {
            Task { await model.select(layer.pr) }
        }
    }
}

/// The layer's one decision: wide under a thumb, a plain filled button at the end of a Mac's row.
private struct DecisionLabel: ViewModifier {
    func body(content: Content) -> some View {
        if MacCheck.on { content.fixedSize() } else { content.frame(maxWidth: .infinity).padding(.vertical, 6) }
    }
}

private struct DecisionButton: ViewModifier {
    let tint: Color
    /// Nothing is sent or merged by it: on a Mac it's raised, not pink.
    var routine = false
    func body(content: Content) -> some View {
        #if targetEnvironment(macCatalyst)
        if routine { content.buttonStyle(MacRaisedStyle()) } else { content.ahFilled() }
        #else
        content.ahGlassButton(prominent: true, tint: tint)
        #endif
    }
}

private struct DecisionNote: ViewModifier {
    func body(content: Content) -> some View {
        if MacCheck.on { content.fixedSize() } else { content.frame(maxWidth: .infinity, minHeight: 44).ahGlass(in: Capsule()) }
    }
}

enum MacCheck {
    #if targetEnvironment(macCatalyst)
    static let on = true
    #else
    static let on = false
    #endif
}

#if targetEnvironment(macCatalyst)
// The layer's page on a Mac: one row of tabs, one line of what holds it, then the code.
extension LayerView {
    /// Under the window's bar: what to look at; for the code, which of it and which file.
    private func macTabs(_ layer: Layer, _ stack: ReviewStack, _ proxy: ScrollViewProxy) -> some View {
        let tabs: [ContextSection] = hostContext ? ContextSection.allCases : [.changes, .overview, .architecture]
        return HStack(spacing: MacSpace.xs) {
            if railFolded { MacRailMenu(scene: scene, model: model, stack: stack) }
            // Side by side while there's room, else the one shown and a menu of the rest.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: MacSpace.xs) {
                    ForEach(tabs, id: \.self) { tab in MacTab(title: tab.rawValue, on: contextSection == tab) { contextSection = tab } }
                }
                MacBarMenu(title: contextSection.rawValue, help: "What this page shows") {
                    ForEach(tabs, id: \.self) { tab in Toggle(tab.rawValue, isOn: Binding(get: { contextSection == tab }, set: { _ in contextSection = tab })) }
                }
            }
            .layoutPriority(-1)
            Spacer(minLength: MacSpace.s)
            if model.pushed != nil {
                NewPushButton(words: model.pushWords, loading: model.loading.contains("push"), show: showPush)
            }
            if contextSection == .changes { macScope(proxy) }
            Menu {
                Button("Add a Finding…", systemImage: "flag") { addFinding() }
                Button("Import GitHub Threads", systemImage: "square.and.arrow.down") { importThreads() }
            } label: {
                Image(systemName: "ellipsis").font(.system(size: 14, weight: .regular)).foregroundStyle(theme.text2)
                    .frame(width: 28, height: 28).contentShape(Rectangle())
                    .ahHover(mac: RoundedRectangle(cornerRadius: 6, style: .continuous))
            }
            .menuOrder(.fixed).menuStyle(.button).buttonStyle(.plain).fixedSize()
            .help("Findings").accessibilityLabel("Findings menu")
        }
        .padding(.horizontal, MacSpace.s)
        .frame(height: 36)
        .background(theme.surface)
        .overlay(alignment: .bottom) { Rectangle().fill(theme.line).frame(height: 1) }
        .accessibilityIdentifier("review-context-tabs")
    }

    @ViewBuilder private func macScope(_ proxy: ScrollViewProxy) -> some View {
        MacBarMenu(title: model.diffScope.label, help: "Which changes are shown") {
            MenuSection(model.diff.map { "\($0.from.prefix(7)) to \($0.to.prefix(7))\($0.kind == "range" ? ", range-diff" : "")" } ?? "") {
                ForEach(model.scopes, id: \.self) { scope in
                    Toggle(isOn: Binding(get: { model.diffScope == scope }, set: { _ in Task { await model.loadDiff(scope) } })) {
                        Text(scope.label)
                        Text(scope == .push ? "What the push changed" : scope == .this ? "Against its base" : scope == .since ? "What changed after you read it" : "Everything up to this layer")
                    }
                }
            }
        }
        let files = model.diffFiles
        if !files.isEmpty {
            let names = ReviewDiffPlaces.names(files.map(\.path))
            MacBarMenu(title: "Files · \(files.filter { model.viewed.contains($0.path) }.count)/\(files.count)", help: "Go to a file; how many you’ve marked viewed") {
                ForEach(files) { file in
                    Button { withAnimation(.moves(.smooth(duration: 0.2))) { proxy.scrollTo(Self.fileID(file.path), anchor: .top) } } label: {
                        Text(names[file.path] ?? file.path)
                        Text("+\(file.additions) −\(file.deletions) · \((file.path as NSString).deletingLastPathComponent)")
                        Image(systemName: model.viewed.contains(file.path) ? "checkmark.circle.fill" : "circle")
                    }
                }
            }
        }
    }

    @ViewBuilder private func macContent(_ layer: Layer, _ confidence: LayerConfidence, _ stack: ReviewStack, _ proxy: ScrollViewProxy) -> some View {
        macFacts(layer, confidence, stack, proxy)
        let entry = model.context.entry(stack: stack.id, pr: layer.pr)
        switch contextSection {
        case .changes:
            macDiffNotes
            diffFiles(layer, proxy)
            VStack(alignment: .leading, spacing: MacSpace.xl) {
                if !model.findings(for: layer.pr).isEmpty { challenge(layer, stack, proxy).id("challenge") }
                if confidence.verdict != nil { verify(layer, confidence) }
            }
            .frame(maxWidth: 752, alignment: .leading)
            .padding(.top, MacSpace.l)
        case .overview:
            VStack(alignment: .leading, spacing: MacSpace.xl) {
                if hostContext {
                    ReviewContextCard(stack: stack, layer: layer, entry: entry, openLayer: { go(to: $0) }, conversation: { contextSection = .conversation }, retry: { readContext(stack, layer, force: true) })
                        .id("context:\(layer.pr)")
                }
                understand(layer)
                if !model.diffFiles.isEmpty { ReviewWhatChanged(files: model.diffFiles, viewed: model.viewed) { path in openFile(path, proxy) } }
                verify(layer, confidence)
            }
            .labelStyle(.titleOnly)
            .frame(maxWidth: 752, alignment: .leading)
            .padding(.top, MacSpace.s)
        case .conversation:
            ReviewConversationView(entry: entry, retry: { readContext(stack, layer, force: true) })
                .id("conversation:\(layer.pr)").frame(maxWidth: 752, alignment: .leading).padding(.top, MacSpace.s)
        case .history:
            ReviewHistoryView(stack: stack, entry: entry, openLayer: { go(to: $0) }, retry: { readContext(stack, layer, force: true) })
                .id("history:\(layer.pr)").frame(maxWidth: 752, alignment: .leading).padding(.top, MacSpace.s)
        case .architecture:
            architecture(layer, proxy).labelStyle(.titleOnly).padding(.top, MacSpace.s)
        }
    }

    /// One line over the first file: what holds the layer, each a click from the reason. Checks that
    /// pass and a review you haven't written yet aren't said: the button under the page asks for that.
    private func macFacts(_ layer: Layer, _ confidence: LayerConfidence, _ stack: ReviewStack, _ proxy: ScrollViewProxy) -> some View {
        FlowLayout(spacing: MacSpace.l) {
            if layer.state == "open", confidence.readyToMerge { fact("Ready for \(layer.baseRef)", .plain) }
            ForEach(Array(StackWords.exceptions(layer).enumerated()), id: \.offset) { _, one in
                if one.words.contains("check") || one.words.contains("Checks") {
                    if hostChecks { Button { showingChecks = true } label: { fact(one.words, one.tone, symbol: one.tone == .bad ? "xmark.circle.fill" : "clock") }.buttonStyle(.plain).help("Checks and their logs") } else { fact(one.words, one.tone) }
                } else if one.words.contains("blocking") || one.words.contains("finding") {
                    Button { toFindings(proxy) } label: { fact(one.words, one.tone, symbol: "flag.fill") }.buttonStyle(.plain).help("Go to the findings")
                } else {
                    fact(one.words, one.tone)
                }
            }
            let proposed = model.findings(for: layer.pr).filter { $0.state == .proposed }.count
            if proposed > 0 { Button { toFindings(proxy) } label: { fact("\(proposed) proposed", .needs, symbol: "sparkles") }.buttonStyle(.plain).help("Findings the reviewer proposed") }
            if layer.state == "open", confidence.checks == .none { fact("No checks", .quiet) }
            // The gates that say no and aren't said above, then the layer under it that merges first.
            let said: Set = layer.draft ? ["reviewed", "findings", "checks", "mergeable"] : ["reviewed", "findings", "checks"]
            let gates = confidence.blockers.filter { !said.contains($0.key) && !(layer.needs == "conflict" && $0.key == "mergeable") }
            if layer.state == "open" {
                ForEach(gates, id: \.key) { gate in fact(gate.detail ?? gate.label, .quiet) }
                // One that names the layer under it has said this too.
                if let order = confidence.order, !gates.contains(where: { $0.key == "below" || $0.key == "base" }) { fact(order.detail ?? order.label, .quiet) }
            }
            if let linked = model.linkedSession {
                MacSessionLink(words: stack.owner?.uid == linked.uid && stack.origin?.uid != linked.uid ? "Fixes go to" : "Made in", owner: linked) { scene.open(linked) }.frame(height: 20)
            }
        }
        .padding(.vertical, MacSpace.xs)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func fact(_ words: String, _ tone: StackWords.Tone, symbol: String? = nil) -> some View {
        HStack(spacing: MacSpace.xs) {
            if let symbol { Image(systemName: symbol).font(.system(size: 11, weight: .medium)) }
            Text(words).lineLimit(1)
        }
        .font(.ah(.callout)).monospacedDigit()
        .foregroundStyle(StackWords.color(tone, theme))
        .frame(height: 20)
        .contentShape(Rectangle())
    }

    /// The findings sit under the whole diff, which is built as it's scrolled to: the first scroll
    /// lands on an estimate, the next ones on them.
    private func toFindings(_ proxy: ScrollViewProxy) {
        contextSection = .changes
        Task {
            for delay in [0, 180, 280] {
                try? await Task.sleep(for: .milliseconds(delay))
                withAnimation(.moves(.snappy(duration: 0.2))) { proxy.scrollTo("challenge", anchor: .top) }
            }
        }
    }

    /// What the diff can't say by itself: it failed, it's cut, it's empty, it's on its way.
    @ViewBuilder private var macDiffNotes: some View {
        if let failed = model.diffError {
            Banner(text: failed, tone: .error, action: ("Try Again", { Task { await model.loadDiff(model.diffScope) } })).padding(.bottom, MacSpace.s)
        }
        if let diff = model.diff {
            if diff.truncated { Text("This diff is long; only its start is shown here.").font(.ah(.callout)).foregroundStyle(theme.limited).padding(.bottom, MacSpace.s) }
            if diff.text.isEmpty { Text(Self.emptyDiff(model.diffScope)).font(.ah(.body)).foregroundStyle(theme.muted) }
        } else if model.diffError == nil, model.loading.contains("diff") {
            DiffPlaceholder()
        }
    }

    /// The page's last row: ask and answer at its start, the next layer and the decision at its end.
    private func macDecisionBar(_ layer: Layer, _ confidence: LayerConfidence) -> some View {
        HStack(spacing: MacSpace.s) {
            Button { showingReviewer = true } label: {
                let count = model.thread.filter { $0.pr == nil || $0.pr == layer.pr }.count
                HStack(spacing: 6) {
                    Text(count > 0 ? "Reviewer · \(count)" : "Ask Reviewer")
                    if !model.attachments.isEmpty { Circle().fill(theme.brand).frame(width: 6, height: 6) }
                }
            }
            .ahQuiet()
            if layer.state == "open" {
                if toAuthor(layer) {
                    // Nobody here made it: your review goes to its author, on GitHub.
                    Button(layer.open > 0 ? "Request Changes (\(layer.open))…" : "Review on GitHub…") { reviewingOnGitHub = true }
                        .ahQuiet().accessibilityIdentifier("review-on-github")
                } else {
                    let name = model.linkedSession?.title ?? "Session"
                    Button(layer.open > 0 ? "Send \(layer.open) Findings…" : "Send Feedback…") { dispatchRequest = LayerDispatchRequest(kind: nil, initialExtra: "") }
                        .ahQuiet().help("To \(name)")
                }
            }
            Spacer(minLength: MacSpace.s)
            more(layer, confidence)
            if let next = model.neighbor(1) {
                Button("Next Layer") { go(to: next) }.ahQuiet().help("\(next.title) (⌥⌘↑)")
            }
            primary(layer, confidence)
        }
        .lineLimit(1)
    }
}
#endif

/// The question for the reviewer: the box every composer has (`ComposerBox`), its chips (a long
/// paste), its dictation and Return as a session's, and Send as its accent circle, a spinner
/// while an answer is in flight. Words alone: the reviewer takes no files.
private struct ReviewerQuestionField: View {
    let scene: SceneModel
    let model: ReviewModel
    var wholeStack: Bool = false
    @Environment(\.theme) private var theme
    @ScaledMetric(relativeTo: .body) private var control: CGFloat = 44
    @ScaledMetric(relativeTo: .body) private var least: CGFloat = 52
    /// Made once, as the box first shows: made in `init`, a new box each time the sheet drew
    /// again, and making one reads and writes the outbox, which drew the sheet again, forever.
    @State private var box: ComposerModel?
    @State private var dictation: DictationModel?
    @State private var keyboardAsk = 0

    private var busy: Bool { model.loading.contains("ask") }

    var body: some View {
        Group {
            if let box, let dictation {
                let message = ComposerMessage(identifier: "reviewer-question", placeholder: wholeStack ? "Ask the reviewer about this stack" : "Ask the reviewer about this PR",
                                              dictation: dictation, busy: busy, send: { ask(box, dictation) })
                ComposerBox(composer: box, role: .message(message), scene: scene, keyboardAsk: keyboardAsk) {
                    if !dictation.isDictating && (!box.isEmpty || busy) { sendButton(box, dictation) }
                }
            } else {
                Color.clear.frame(height: least)
            }
        }
        .onAppear {
            if box == nil {
                let api = model.review.api
                box = ComposerModel(api: api, outbox: scene.app.outbox, key: "reviewer", uid: "", isShell: false)
                dictation = DictationModel(api: api, thisDevice: DictationModel.thisDeviceName, hostDoesVoice: { [weak scene] in scene?.hub?.state(host: nil)?.supports("voice") ?? false }, makeCapture: { DictationModel.makeCapture() })
            }
            keyboardAsk += 1
        }
        .task {
            // Once the sheet's presentation transition settles into its window, focus the field.
            try? await Task.sleep(for: .milliseconds(250))
            keyboardAsk += 1
        }
    }

    private func sendButton(_ box: ComposerModel, _ dictation: DictationModel) -> some View {
        Button { ask(box, dictation) } label: {
            Group {
                if busy {
                    ProgressView().controlSize(.small).tint(theme.accentInk)
                } else {
                    Image(systemName: "arrow.up")
                        .font(.system(size: control * 0.34, weight: .bold))
                        .foregroundStyle(theme.accentInk)
                }
            }
            .frame(width: control - 12, height: control - 12)
            .background(theme.accentStrong, in: Circle())
            .opacity(busy || dictation.isWriting ? 0.45 : 1)
            .touchTarget()
        }
        .buttonStyle(.ahPress)
        .disabled(busy || dictation.isWriting)
        .keyboardShortcut(.return, modifiers: .command)
        .transition(.moves(.scale(scale: 0.6).combined(with: .opacity)))
        .accessibilityLabel(busy ? "Asking reviewer" : "Ask")
    }

    /// The chips' text and the words; not lost when it doesn't go: back in the box (unless a
    /// new one's begun).
    private func ask(_ box: ComposerModel, _ dictation: DictationModel) {
        let question = box.message
        guard !busy, !dictation.isWriting, !question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        Haptics.tap()
        let typed = box.words, chips = box.snippets.filter { $0.kind != .quote }
        box.text = ""
        for chip in chips { box.removeSnippet(chip.id) }
        Task {
            guard !(await model.ask(question, wholeStack: wholeStack)), box.isEmpty else { return }
            box.words = typed
            for chip in chips { box.addSnippet(kind: chip.kind, body: chip.body, source: chip.source) }
        }
    }
}

private extension View {
    /// Counted as built while it's there.
    func counted(_ path: String, in tops: TopsByFile) -> some View {
        onAppear { tops.built[path, default: 0] += 1 }.onDisappear { tops.built[path, default: 0] -= 1 }
    }
}

/// A page's files, each with where its lines begin.
@MainActor private final class TopsByFile {
    private var files: [String: LineTops] = [:]
    /// Where each file's lines begin in the page, and the files that are built.
    var starts: [String: CGFloat] = [:]
    var built: [String: Int] = [:]
    /// How far down the page a line stands; nil until its file is laid out.
    func stands(_ line: Int, in path: String) -> Double? {
        let begins = of(path).all
        guard built[path, default: 0] > 0, let start = starts[path], begins.indices.contains(line) else { return nil }
        return Double(start + begins[line])
    }
    func isBuilt(any paths: some Sequence<String>) -> Bool { paths.contains { built[$0, default: 0] > 0 } }
    func of(_ path: String) -> LineTops {
        if let kept = files[path] { return kept }
        let tops = LineTops()
        files[path] = tops
        return tops
    }
}

/// One file's lines. Its own view, the same until its lines or its picked line change: a
/// tap on one file, or a fold of another, leaves the rest of the diff as it was drawn.
private struct DiffFileBody: View, Equatable {
    let file: FileDiff
    let selected: Int?
    var maxLines: Int? = 300
    /// The file's open findings: each marks its lines, and sits under the last of them.
    var findings: [Finding] = []
    let pick: (Int, DiffLine) -> Void
    var open: (Finding) -> Void = { _ in }
    /// Where its lines begin, noted for the page to go back to one.
    var tops: LineTops? = nil
    /// Its lines past the first 300, asked for: the page's to remember, with your place among them.
    let all: () -> Void
    @Environment(\.theme) private var theme

    nonisolated static func == (a: DiffFileBody, b: DiffFileBody) -> Bool {
        a.selected == b.selected && a.maxLines == b.maxLines && a.file == b.file && a.findings == b.findings
    }

    var body: some View {
        let placed = ReviewDiffPlaces.findings(findings, in: file.lines)
        var marks: [Int: Color] = [:]
        var under: [Int: [Finding]] = [:]
        for (finding, lines) in placed {
            // Which lines it's about; how bad it is, it says itself.
            for i in lines { marks[i] = theme.faint }
            under[lines.last!, default: []].append(finding)
        }
        let below = under.mapValues { list in
            AnyView(VStack(spacing: 6) { ForEach(list) { f in InlineFinding(finding: f) { open(f) } } }.padding(.horizontal, 8).padding(.vertical, 6))
        }
        return DiffLinesView(lines: file.lines, maxLines: maxLines, onLineAt: pick, selected: selected.map { [$0] } ?? [], idPrefix: file.path, marks: marks, below: below, tops: tops, all: all)
    }
}

/// A finding where it's about, under its line in the diff: how much it matters, what it says,
/// and a tap to everything it offers.
private struct InlineFinding: View {
    let finding: Finding
    let open: () -> Void
    @Environment(\.theme) private var theme

    static func color(_ severity: Finding.Severity, _ theme: Theme) -> Color {
        severity == .blocking ? theme.danger : severity == .should ? theme.limited : theme.muted
    }

    var body: some View {
        Button(action: open) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Image(systemName: "flag.fill").font(.ah(.caption2))
                    Text(finding.severity.label).font(.ah(.caption2).weight(.bold)).textCase(MacCheck.on ? nil : .uppercase)
                    Spacer(minLength: 4)
                    Text(finding.state.label).font(.ah(.caption2)).foregroundStyle(theme.faint)
                }
                .foregroundStyle(Self.color(finding.severity, theme))
                Text(finding.title).font(.ah(.footnote).weight(.medium)).foregroundStyle(theme.text).multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                if !finding.body.isEmpty {
                    Text(finding.body.replacingOccurrences(of: "\n", with: " ")).font(.ah(.caption)).foregroundStyle(theme.muted).lineLimit(2)
                }
            }
            .padding(MacCheck.on ? 6 : 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            // On a Mac it's words under its lines, whose edge has its color: no box.
            .background(MacCheck.on ? .clear : theme.raised, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(MacCheck.on ? .clear : Self.color(finding.severity, theme).opacity(0.5), lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("inline-finding-\(finding.id)")
        .accessibilityHint("Shows the finding and what you can do with it")
    }
}

/// Where a diff is about to be: a few lines' worth of its shape, breathing, rather than a
/// spinner in an empty box.
private struct DiffPlaceholder: View {
    @Environment(\.theme) private var theme
    private static let widths: [CGFloat] = [0.55, 0.82, 0.4, 0.7, 0.62, 0.3]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Self.widths.indices, id: \.self) { index in
                Capsule()
                    .fill(theme.text.opacity(0.08))
                    .frame(height: 8)
                    .frame(width: 240 * Self.widths[index])
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(theme.sunken, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .breathing(low: 0.55)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Loading the diff")
    }
}

/// A short tinted word: a layer's status, Draft.
struct StatusTag: View {
    let text: String
    let color: Color

    var body: some View {
        // A word in its color is enough on a Mac: a pill there is something to click.
        if MacCheck.on { Text(text).font(.ah(.caption).weight(.medium)).foregroundStyle(color) } else { pill }
    }

    private var pill: some View {
        Text(text)
            .font(.ah(.caption2).weight(.semibold))
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(color.opacity(0.14), in: Capsule())
            .foregroundStyle(color)
    }
}

/// One line of a checklist: its state as a glyph in the state's color, the words in the text's.
struct CheckRow: View {
    enum State { case ok, no, waiting, todo, attention, unknown }
    let state: State
    let text: String
    var detail: String? = nil
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Image(systemName: symbol)
                .foregroundStyle(color)
                .frame(width: 18)
            VStack(alignment: .leading, spacing: 2) {
                Text(text).foregroundStyle(theme.text)
                if let detail { Text(detail).font(.ah(.caption)).foregroundStyle(theme.muted) }
            }
            Spacer(minLength: 0)
        }
        .font(.ah(.callout))
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .accessibilityElement(children: .combine)
    }

    private var symbol: String {
        switch state {
        case .ok: return "checkmark.circle.fill"
        case .no: return "xmark.circle.fill"
        case .waiting: return "clock.fill"
        case .todo: return "circle.dashed"
        case .attention: return "exclamationmark.circle.fill"
        case .unknown: return "questionmark.circle"
        }
    }

    private var color: Color {
        switch state {
        case .ok: return theme.done
        case .no: return theme.danger
        case .waiting: return theme.run
        case .todo: return theme.muted
        case .attention: return theme.brand
        case .unknown: return theme.limited
        }
    }
}

private struct StackDispatchRequest: Identifiable {
    let id = UUID()
    let layer: Layer
    let initialExtra: String
}

private struct LayerDispatchRequest: Identifiable {
    let id = UUID()
    let kind: String?
    let initialExtra: String
}

/// "New push: +1 −1 · Show": the page stays on the commit you opened until this is pressed.
private struct NewPushButton: View {
    let words: String
    let loading: Bool
    let show: () -> Void
    @Environment(\.theme) private var theme
    /// It comes up over the page by itself: a tap already on its way was meant for what's under it.
    @State private var settled = false

    var body: some View {
        Button(action: show) {
            // In a narrow column (an iPad held upright, its sidebar open) the counts go whole, not the words by half.
            ViewThatFits(in: .horizontal) {
                line(words)
                line("New push")
            }
        }
        .disabled(loading)
        .modifier(NewPushLook())
        .allowsHitTesting(settled)
        .help("This page stays on the commit you opened until you ask for the new one")
        .accessibilityLabel("\(words). Show")
        .accessibilityHint("The page stays on the commit you opened until you ask for the new one")
        .accessibilityIdentifier("review-new-push")
        .task {
            AccessibilityNotification.Announcement(words).post()
            try? await Task.sleep(for: .milliseconds(600))
            settled = true
        }
    }

    private func line(_ words: String) -> some View {
        HStack(spacing: 6) {
            if loading { ProgressView().controlSize(.mini) } else { Image(systemName: "arrow.up.circle.fill") }
            Text(words).monospacedDigit().foregroundStyle(theme.text)
            Text("·").foregroundStyle(theme.faint)
            Text("Show").foregroundStyle(theme.link)
        }
        .lineLimit(1)
    }
}

/// Why a decision is off while a push waits to be shown: said to a pointer and to VoiceOver, and in
/// sight as the line over the buttons.
private struct PushedFirst: ViewModifier {
    let model: ReviewModel
    func body(content: Content) -> some View {
        if model.pushed != nil {
            content.help(ReviewModel.pushedFirst).accessibilityHint(ReviewModel.pushedFirst)
        } else {
            content
        }
    }
}

private struct NewPushLook: ViewModifier {
    func body(content: Content) -> some View {
        #if targetEnvironment(macCatalyst)
        content.font(.ah(.callout)).ahQuiet().fixedSize()
        #else
        content.font(.ah(.subheadline).weight(.semibold)).ahGlassButton().touchTarget()
        #endif
    }
}

private struct LayerMergeRequest: Identifiable {
    let id = UUID()
    /// The stack as it was when you asked.
    let stack: ReviewStack
    let pr: Int
    let approveHead: Bool
}

/// "Unfinished comment · users.ts:12 · on 1a2b3c4": a tap goes on with it, ✕ lets it go. Several are a menu of them.
private struct UnfinishedComment: View {
    let words: String
    /// The latest first.
    let comments: [ReviewModel.Unfinished]
    let of: (ReviewModel.Unfinished) -> String
    let open: (ReviewModel.Unfinished) -> Void
    let discard: () -> Void

    var body: some View {
        HStack(spacing: 6) {
            if comments.count == 1, let one = comments.first {
                Button { open(one) } label: { label }
                    .modifier(NewPushLook())
                    .help("Go on with it")
                    .accessibilityHint("Opens it again, on the lines it’s about")
                    .accessibilityIdentifier("review-unfinished")
                Button(action: discard) { Image(systemName: "xmark") }
                    .modifier(NewPushLook())
                    .help("Discard it")
                    .accessibilityLabel("Discard the unfinished comment")
            } else {
                Menu {
                    ForEach(comments) { one in
                        Button { open(one) } label: {
                            Text(one.title.isEmpty ? one.body : one.title)
                            Text(of(one))
                        }
                    }
                    Divider()
                    Button("Discard All", systemImage: "trash", role: .destructive, action: discard)
                } label: { label }
                    .modifier(NewPushLook())
                    .help("Go on with one of them")
                    .accessibilityIdentifier("review-unfinished")
            }
        }
        .padding(.horizontal)
    }

    @Environment(\.theme) private var theme
    private var label: some View {
        HStack(spacing: 6) {
            Image(systemName: "square.and.pencil")
            #if targetEnvironment(macCatalyst)
            Text(words).monospacedDigit().foregroundStyle(theme.text).truncationMode(.middle)
            #else
            // Where it is under what it is: on one line a phone cut the file's name to fit the commit.
            let parts = words.split(separator: " · ", maxSplits: 1).map(String.init)
            VStack(alignment: .leading, spacing: 0) {
                ViewThatFits(in: .horizontal) {
                    Text(parts[0])
                    Text(parts[0].replacingOccurrences(of: "Unfinished comment", with: "Unfinished"))
                }
                .foregroundStyle(theme.text)
                if parts.count > 1 { Text(parts[1]).font(.ah(.caption)).monospacedDigit().foregroundStyle(theme.muted).lineLimit(2).truncationMode(.middle).multilineTextAlignment(.leading) }
            }
            #endif
        }
        .lineLimit(1)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(words)
    }
}

/// Compact pill showing the linked session (origin or owner) with live dot and one-tap jump.
private struct SessionLinkChip: View {
    let prefix: String
    let owner: StackOwner
    let action: () -> Void
    @Environment(\.theme) private var theme

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                AgentMark(agent: owner.agent, size: 16)
                if owner.live {
                    Circle().fill(theme.done).frame(width: 6, height: 6)
                }
                Text(prefix).foregroundStyle(theme.muted)
                Text(owner.title).fontWeight(.medium).foregroundStyle(theme.text).lineLimit(1)
                Image(systemName: "arrow.up.right")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(theme.faint)
            }
            .font(.ah(.caption))
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(theme.tile, in: Capsule())
        }
        .buttonStyle(.borderless)
        .accessibilityLabel("Open \(prefix.lowercased()) session \(owner.title)")
    }
}

/// A finding opened from its line in the diff, kept current: changed here (its severity, its
/// state), the sheet shows it as it now is; gone, it closes.
private struct FindingAtLineSheet: View {
    let model: ReviewModel
    let id: Int
    let layer: Int
    let resolve: (Finding) -> Void
    let ask: (Finding) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                if let finding = model.findings(for: layer).first(where: { $0.id == id }) {
                    FindingRow(finding: finding, model: model, resolve: { resolve(finding) }, ask: { ask(finding) }).padding()
                }
            }
            .navigationTitle("Finding")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }
}

private struct FindingRow: View {
    let finding: Finding
    let model: ReviewModel
    let resolve: () -> Void
    let ask: () -> Void
    /// Scrolls the page to the finding's line, when the diff shown has it.
    var show: (() -> Void)? = nil
    @Environment(\.theme) private var theme
    /// Waiving a blocking finding: the host wants a reason, and refused it without one.
    @State private var waiving = false
    @State private var reason = ""

    var body: some View {
        let busy = model.loading.contains("finding:\(finding.id)")
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(finding.severity.rawValue).font(.ah(.caption2).weight(.bold)).textCase(.uppercase)
                    .foregroundStyle(finding.severity == .blocking ? theme.danger : finding.severity == .should ? theme.limited : theme.muted)
                Text(finding.title).font(.ah(.callout).weight(.medium)).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 6)
                if busy {
                    ProgressView().controlSize(.mini)
                } else {
                    Text(finding.state.label).font(.ah(.caption)).foregroundStyle(theme.faint)
                    menu
                }
            }
            if !finding.body.isEmpty { MarkdownView(blocks: finding.words, compact: true).environment(\.dropsDeadLinks, true) }
            HStack(spacing: 6) {
                Text("from \(finding.source)").font(.ah(.caption2)).foregroundStyle(theme.faint)
                if let path = finding.path {
                    let where_ = "\((path as NSString).lastPathComponent)\(finding.lineStart.map { ":\($0)" } ?? "")"
                    if let show {
                        Button(action: show) {
                            Label(where_, systemImage: "arrow.down.right.circle").font(.ahMono(.caption2))
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(theme.accentStrong)
                        .accessibilityLabel("Show \(where_) in the diff")
                    } else {
                        Text(where_).font(.ahMono(.caption2)).foregroundStyle(theme.faint)
                    }
                }
            }
            // The reviewer's proposal waits on you: keep it or let it go, in plain sight.
            if finding.state == .proposed {
                HStack(spacing: 8) {
                    Button("Keep", systemImage: "checkmark") {
                        Haptics.tap()
                        Task { await model.setFinding(finding, state: .open) }
                    }
                        .buttonStyle(.bordered)
                        .tint(theme.accentStrong)
                    Button("Dismiss", systemImage: "xmark") {
                        Haptics.tap()
                        Task { await model.setFinding(finding, state: .dismissed) }
                    }
                        .buttonStyle(.bordered)
                        .tint(theme.muted)
                }
                .font(.ah(.caption).weight(.semibold))
                .controlSize(.small)
                .padding(.top, 2)
            }
        }
        .opacity(busy ? 0.55 : 1)
        .contextMenu { actions }
        .modifier(ReviewBox(elsewhere: .init(color: theme.raised.opacity(0.6), padding: 10, corner: 12)))
        .alert("Why Won’t It Be Fixed?", isPresented: $waiving) {
            TextField("Reason", text: $reason)
            Button("Won’t Fix") {
                let note = reason.trimmingCharacters(in: .whitespacesAndNewlines)
                Task { await model.setFinding(finding, state: .wontfix, note: .some(note)) }
            }
            .disabled(reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("A blocking finding is waived with a reason, kept with it.")
        }
    }

    /// What a long press offers, behind a visible ⋯ as well: no one finds a long press.
    private var menu: some View {
        Menu { actions } label: {
            Image(systemName: "ellipsis").foregroundStyle(theme.muted).frame(width: 26, height: 20).contentShape(Rectangle())
        }
        .accessibilityLabel("More for \(finding.title)")
        .help("More for \(finding.title)")
    }

    @ViewBuilder
    private var actions: some View {
        if finding.state == .proposed { Button("Keep It", systemImage: "checkmark") { Task { await model.setFinding(finding, state: .open) } } }
        if let show { Button("Show in the Diff", systemImage: "arrow.down.right.circle", action: show) }
        Button("Ask the Reviewer About It", systemImage: "sparkles", action: ask)
        if finding.ghThread { Button("Reply and Resolve on GitHub…", systemImage: "checkmark.bubble") { resolve() } }
        if let url = finding.ghUrl.flatMap(URL.init(string:)) { Link(destination: url) { Label("Open on GitHub", systemImage: "arrow.up.right.square") } }
        Menu("Severity") { ForEach(Finding.Severity.allCases, id: \.self) { s in Button(s.label) { Task { await model.setFinding(finding, severity: s) } } } }
        Button("Mark Addressed", systemImage: "checkmark.circle") { Task { await model.setFinding(finding, state: .addressed) } }
        Button(finding.severity == .blocking ? "Won’t Fix…" : "Won’t Fix", systemImage: "xmark.circle") {
            if finding.severity == .blocking {
                reason = ""
                waiving = true
            } else {
                Task { await model.setFinding(finding, state: .wontfix) }
            }
        }
        if !finding.ghThread {
            Button("Remove", systemImage: "trash", role: .destructive) {
                Haptics.tap()
                Task { await model.deleteFinding(finding.id) }
            }
        } else {
            Button("Dismiss", systemImage: "xmark.bin", role: .destructive) { Task { await model.setFinding(finding, state: .dismissed) } }
        }
    }
}

private struct NewFindingSheet: View {
    let model: ReviewModel
    /// On the lines and commit it was opened with, whatever the page does under it.
    @State var comment: ReviewModel.Unfinished
    @Environment(\.dismiss) private var dismiss
    @State private var saving = false
    /// The layer it was begun on (`begunKey`).
    @State private var key: String?
    /// Why the last Queue didn't save, here in the sheet: the page's banner is under it.
    @State private var failed: String?
    @FocusState private var naming: Bool
    @FocusState private var detailing: Bool
    @Environment(\.theme.inRow) private var theme

    var body: some View {
        NavigationStack {
            AhForm {
                if let path = comment.path {
                    // The line itself under its place: what the finding is about, in sight.
                    AhSection("Where") {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("\(path)\(comment.lines.first?.number.map { ":\($0)" } ?? "")").font(.ahMono(.caption)).foregroundStyle(theme.muted)
                            if let code = comment.lines.first?.text.trimmingCharacters(in: .whitespaces), !code.isEmpty {
                                Text(code).font(.ahMono(.footnote)).lineLimit(3)
                            }
                        }
                    }
                }
                Section {
                    TextField("What’s wrong", text: $comment.title)
                        .focused($naming)
                        .submitLabel(.next)
                        .onSubmit { detailing = true }
                    TextField("Details (optional)", text: $comment.body, axis: .vertical)
                        .lineLimit(2...6)
                        .focused($detailing)
                }
                AhSection("Severity") {
                    Picker("Severity", selection: $comment.severity) { ForEach(Finding.Severity.allCases, id: \.self) { Text($0.label).tag($0) } }
                        .pickerStyle(.segmented)
                        .labelsHidden()
                }
                if let failed {
                    Section { Banner(text: failed, tone: .error).formBanner() }
                }
            }
            // A new finding starts with its name: the keyboard's up for it.
            .onAppear {
                naming = true
                if key == nil { key = model.begunKey }
            }
            .onDisappear { model.leave(comment, on: key) }
            .navigationTitle("Queue Comment")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction).tint(.primary) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "Saving…" : "Queue") {
                        guard !saving else { return }
                        Haptics.tap()
                        saving = true
                        Task {
                            defer { saving = false }
                            if await model.queue(comment, on: key) {
                                Haptics.success()
                                dismiss()
                            } else {
                                failed = model.error
                                Haptics.failure()
                            }
                        }
                    }.keyboardShortcut(.return, modifiers: .command)
                    .disabled(saving || comment.title.trimmingCharacters(in: .whitespaces).isEmpty)
                    .buttonStyle(.glassProminent)
                }
            }
        }
        .presentationDetents([.medium])
        .interactiveDismissDisabled(saving)
    }
}

/// One-step inline line comment sent directly back to the originating session.
private struct QuickCommentSheet: View {
    let scene: SceneModel
    let model: ReviewModel
    /// On the line and commit it was opened with, whatever the page does under it.
    @State var comment: ReviewModel.Unfinished
    @Environment(\.dismiss) private var dismiss
    @Environment(\.theme.inRow) private var theme
    @State private var sending = false
    /// The layer it was begun on (`begunKey`).
    @State private var key: String?
    @FocusState private var focused: Bool

    var body: some View {
        let sessionTitle = model.linkedSession?.title ?? "Session"
        NavigationStack {
            AhForm {
                AhSection("Line") {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("\(comment.path ?? "")\(comment.lines.first?.number.map { ":\($0)" } ?? "")")
                            .font(.ahMono(.caption))
                            .foregroundStyle(theme.muted)
                        let code = (comment.lines.first?.text ?? "").trimmingCharacters(in: .whitespaces)
                        if !code.isEmpty {
                            Text(code).font(.ahMono(.footnote)).lineLimit(3)
                        }
                    }
                }
                AhSection("Comment for \(sessionTitle)") {
                    TextField("Tell the session what to fix here…", text: $comment.title, axis: .vertical)
                        .lineLimit(2...6)
                        .focused($focused)
                }
                AhSection("Severity") {
                    Picker("Severity", selection: $comment.severity) {
                        ForEach(Finding.Severity.allCases, id: \.self) { Text($0.label).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                }
            }
            .onAppear {
                focused = true
                guard key == nil else { return }
                key = model.begunKey
                // One box here: what a comment begun for the queue said in two is all in it.
                if !comment.body.isEmpty { (comment.title, comment.body) = ([comment.title, comment.body].filter { !$0.isEmpty }.joined(separator: "\n\n"), "") }
            }
            .onDisappear { model.leave(comment, on: key) }
            .navigationTitle("Send to \(sessionTitle)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction).tint(.primary)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(sending ? "Sending…" : "Send") {
                        guard !sending else { return }
                        Haptics.tap()
                        sending = true
                        Task {
                            defer { sending = false }
                            if let result = await model.send(comment, on: key) {
                                Haptics.success()
                                scene.toast(result.outcome == "queued" ? "Queued for \(sessionTitle)" : "Sent to \(sessionTitle)")
                                dismiss()
                            } else {
                                Haptics.failure()
                                if let err = model.error { scene.toast(err, error: true) }
                            }
                        }
                    }
                    .keyboardShortcut(.return, modifiers: .command)
                    .disabled(sending || comment.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .buttonStyle(.glassProminent)
                }
            }
        }
        .presentationDetents([.medium])
        .interactiveDismissDisabled(sending)
    }
}

/// Request fixes or send feedback directly back to the originating session.
/// The send sheet. Its message box and dictation are made once, as it appears, and kept: made
/// in an initializer, as they were, every pass of the layer's body made new ones, each taking
/// the Outbox's returned words and so changing what that body read, and the phone spun at
/// full CPU with the sheet frozen.
private struct DispatchSheet: View {
    let scene: SceneModel
    let model: ReviewModel
    let layer: Layer
    var kind: String? = nil
    var initialExtra: String = ""
    @State private var parts: (box: ComposerModel, dictation: DictationModel)?

    var body: some View {
        Group {
            if let parts {
                DispatchSheetForm(scene: scene, model: model, layer: layer, kind: kind, initialExtra: initialExtra, box: parts.box, dictation: parts.dictation)
            } else {
                Color.clear
            }
        }
        .onAppear {
            guard parts == nil else { return }
            let api = model.review.api
            parts = (
                ComposerModel(api: api, outbox: scene.app.outbox, key: "review:\(layer.pr)", uid: "", isShell: false),
                DictationModel(api: api, thisDevice: DictationModel.thisDeviceName, hostDoesVoice: { [weak scene] in scene?.hub?.state(host: nil)?.supports("voice") ?? false }, makeCapture: { DictationModel.makeCapture() })
            )
        }
    }
}

private struct DispatchSheetForm: View {
    let scene: SceneModel
    let model: ReviewModel
    let layer: Layer
    /// nil: fix findings / feedback; "restack" or "merge": the agent carries that out.
    var kind: String? = nil
    var initialExtra: String = ""
    @Environment(\.dismiss) private var dismiss
    @Environment(\.theme) private var theme
    @State private var selected: Set<Int> = []
    /// The message, in a box of its own: files attached to it upload to the host as they're
    /// added, and dictation writes into it, as a session's box does. Its words aren't a
    /// session's draft.
    let box: ComposerModel
    let dictation: DictationModel
    @State private var target: String?
    @State private var drafting = false
    @State private var sending = false
    /// Also on the PR, as a review: off until you turn it on, then remembered for this host (a
    /// post is public and can't be taken back from here).
    @AppStorage private var post: Bool

    init(scene: SceneModel, model: ReviewModel, layer: Layer, kind: String?, initialExtra: String, box: ComposerModel, dictation: DictationModel) {
        self.scene = scene
        self.model = model
        self.layer = layer
        self.kind = kind
        self.initialExtra = initialExtra
        self.box = box
        self.dictation = dictation
        _post = AppStorage(wrappedValue: false, Self.postKey(model.review.api))
    }

    /// One switch a host, peers included: what was turned on for one isn't for another.
    static func postKey(_ api: APIClient) -> String {
        "review.postToGitHub@\(api.origin.absoluteString)\(api.scope.map { "/h/\($0)" } ?? "")"
    }

    /// What the stack's session is to it, said as it is: working on one of its branches, the
    /// session the review was opened from (which may only have posted the link), or the one
    /// earlier sends went to.
    static func why(_ owner: StackOwner, stack: ReviewStack?) -> String {
        if let branch = owner.branch, stack?.layers.contains(where: { $0.headRef == branch }) == true { return "on \(branch)" }
        if owner.uid == stack?.origin?.uid { return "the review was opened from it" }
        return "this review's sends go to it"
    }

    /// The host takes files and posts to GitHub with a send (`reviewPost`); an older one gets the words alone.
    private var hostPosts: Bool { scene.hub?.state(host: nil)?.supports("reviewPost") == true }
    private var text: String {
        get { box.text }
        nonmutating set { box.text = newValue }
    }
    /// What works where it goes: a new agent starts on the host itself.
    private var reach: MachineReach { target.flatMap { scene.hub?.reach(session: $0, host: model.review.api.scope) } ?? .here }
    /// The files go where the session that gets them can read them.
    private func place() {
        if box.place(on: reach.machine?.id, takesFiles: reach.files), let why = reach.noFiles { box.notify("\(why): the ones attached were let go") }
    }
    private var uploading: Bool { box.attachments.contains { $0.path == nil } }
    private var canSend: Bool { !box.message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !sending && !uploading && !dictation.isDictating }

    /// To the session (or a new agent), with the chips' text and the words, and the files.
    private func send() {
        place()
        guard canSend else { return }
        let sessionTitle = model.linkedSession?.title ?? "Session"
        Haptics.tap()
        sending = true
        Task {
            defer { sending = false }
            let preset = target == nil ? (scene.hub?.presets(host: nil).first { $0.offered && !$0.isShell }?.id) : nil
            let files = hostPosts ? box.attachments.compactMap(\.path) : []
            if let result = await model.dispatch(findings: kind == nil ? Array(selected) : [], text: box.message, to: target, newSessionPreset: preset, kind: kind, pr: layer.pr, postToGitHub: kind == nil && hostPosts && post, attachments: files) {
                Haptics.success()
                // Sent either way; GitHub saying no is its own news.
                if let error = result.github?.error {
                    scene.toast("Sent to \(sessionTitle), not on GitHub: \(error)", error: true)
                } else {
                    scene.toast(result.outcome == "queued" ? "Queued for \(sessionTitle)" : "Sent to \(sessionTitle)")
                }
                dismiss()
            } else {
                Haptics.failure()
            }
        }
    }

    private var openFindings: [Finding] {
        model.findings(for: layer.pr).filter(\.isOpen)
    }

    var body: some View {
        let sessionTitle = model.linkedSession?.title ?? "Session"
        NavigationStack {
            AhForm {
                if kind == nil && !openFindings.isEmpty {
                    AhSection("Findings to fix") {
                        ForEach(openFindings) { finding in
                            Toggle(finding.title, isOn: Binding(get: { selected.contains(finding.id) }, set: { on in if on { selected.insert(finding.id) } else { selected.remove(finding.id) } }))
                        }
                    }
                }
                AhSection {
                    if DictationCard.shows(dictation) { DictationCard(dictation: dictation, composer: box) }
                    // The box every composer has (`ComposerBox`): files (to a host that takes them),
                    // the chips, the words and dictation, as a session's has them. Send is the bar's.
                    ComposerBox(composer: box, role: .message(ComposerMessage(identifier: "review-message", placeholder: "Message \(sessionTitle)", dictation: dictation, takesFiles: hostPosts && reach.files, busy: sending, send: send)), scene: scene, micRings: true) {}
                        .listRowInsets(EdgeInsets(top: 6, leading: 0, bottom: 6, trailing: 0))
                        .listRowBackground(Color.clear)
                    if kind == nil && !openFindings.isEmpty {
                        Button {
                            guard !drafting else { return }
                            Haptics.selection()
                            drafting = true
                            Task {
                                defer { drafting = false }
                                if let drafted = await model.draftDispatch(findings: Array(selected), extra: initialExtra, pr: layer.pr) {
                                    text = drafted
                                }
                            }
                        } label: {
                            HStack(spacing: 8) {
                                if drafting { ProgressView().controlSize(.small) }
                                Text(drafting ? "Drafting…" : "Draft from Selected Findings")
                            }
                        }
                        .disabled(drafting)
                    }
                } header: {
                    Text("Message")
                } footer: {
                    if kind == nil && hostPosts {
                        Text("Files go to the agent, never to GitHub.")
                    } else if kind != nil {
                        Text("The agent does this itself; the review follows what lands on GitHub. Nothing is marked reviewed for you.")
                    } else if openFindings.isEmpty {
                        Text("Sends this feedback straight back to the session working on #\(String(layer.pr)).")
                    }
                }
                if kind == nil && hostPosts {
                    AhSection {
                        Toggle("Also Post on GitHub", isOn: $post)
                            .accessibilityIdentifier("review-post")
                    } footer: {
                        Text("One review on #\(String(layer.pr)) at the head you reviewed: each finding on its line, the rest and your own words in its body.")
                    }
                }
                AhSection("Send to") {
                    Picker("Session", selection: $target) {
                        if let owner = model.stack?.owner { Text("“\(owner.title)” (\(Self.why(owner, stack: model.stack)))").tag(Optional(owner.uid)) }
                        if let origin = model.stack?.origin, origin.uid != model.stack?.owner?.uid { Text("“\(origin.title)” (the review was opened from it)").tag(Optional(origin.uid)) }
                        Text("A new agent in a fresh worktree").tag(String?.none)
                    }
                }
            }
            // A task sheet's title sits in its bar, as New Session's and Fork's do: large, a
            // long one was cut off ("Ask the agent to mer…").
            .navigationTitle(kind == "restack" ? "Restack \(layer.name)" : kind == "merge" ? "Ask the agent to merge" : "Send to \(sessionTitle)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction).tint(.primary) }
                ToolbarItem(placement: .confirmationAction) {
                    // Says so when it goes on GitHub too: a post is public.
                    Button(sending ? "Sending…" : kind == nil && hostPosts && post ? "Send & Post" : "Send", action: send)
.keyboardShortcut(.return, modifiers: .command)
                    .disabled(!canSend)
                    .buttonStyle(.glassProminent)
                }
            }
            .task {
                selected = Set(openFindings.map(\.id))
                target = model.stack?.owner?.uid ?? model.stack?.origin?.uid
                if let kind {
                    drafting = true
                    text = await model.draftDispatch(findings: [], kind: kind, method: kind == "merge" ? model.stack?.mergeMethod : nil, pr: layer.pr) ?? ""
                    drafting = false
                } else if !initialExtra.isEmpty {
                    drafting = true
                    text = await model.draftDispatch(findings: Array(selected), extra: initialExtra, pr: layer.pr) ?? initialExtra
                    drafting = false
                } else if !selected.isEmpty {
                    drafting = true
                    text = await model.draftDispatch(findings: Array(selected), pr: layer.pr) ?? ""
                    drafting = false
                }
            }
        }
        .interactiveDismissDisabled(sending)
        .onChange(of: reach, initial: true) { place() }
        .onChange(of: box.events.count) { _, count in
            guard count > 0 else { return }
            for event in box.takeEvents() {
                switch event {
                case .failed(let message): scene.toast(message, error: true)
                case .notice(let text): scene.toast(text)
                default: break
                }
            }
        }
    }
}

/// Rejecting a layer says what you want for it: changed (it stays, and the send sheet opens to
/// say what), out of the stack (its PR stays open on GitHub), or closed on GitHub.
private struct RejectSheet: View {
    enum Choice: Hashable { case changes, out, close }
    let scene: SceneModel
    let model: ReviewModel
    let layer: Layer
    /// Request changes was picked: what to write goes in the send sheet, once this one's gone.
    let requestChanges: () -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.theme.inRow) private var theme
    @State private var choice: Choice = .changes
    @State private var comment = ""
    @State private var removeIfDone = true
    @State private var working = false

    private var canTakeOut: Bool { (model.stack?.layers.count ?? 0) > 1 }

    var body: some View {
        NavigationStack {
            AhForm {
                Section {
                    LabeledContent("PR", value: "#\(String(layer.pr)) \(layer.title)")
                }
                AhSection {
                    row(.changes, "Request Changes", "It stays in the stack. You say what should change next, and the agent gets it with the layer and commit it's about.", "arrow.uturn.backward.circle")
                    row(.out, "Take It Out of the Stack", canTakeOut ? "Its PR stays open on GitHub; it leaves this review with its findings." : "It's the only layer in the stack.", "rectangle.stack.badge.minus")
                    row(.close, "Close #\(String(layer.pr)) on GitHub", "Out completely: the PR is closed, its branch stays.", "xmark.circle")
                } header: {
                    Text("What happens to it")
                }
                if choice == .close {
                    AhSection("A comment on the PR (optional)") {
                        TextField("Why this PR is being closed…", text: $comment, axis: .vertical)
                            .lineLimit(2...5)
                    }
                    Section {
                        Toggle("Remove the review if this was the last open PR", isOn: $removeIfDone)
                    }
                }
            }
            .navigationTitle("Reject \(layer.name)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction).tint(.primary)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(working ? "Working…" : confirmTitle, role: choice == .changes ? nil : .destructive) { go() }
                        .disabled(working)
                        .buttonStyle(.glassProminent)
                        .tint(choice == .changes ? theme.accentStrong : theme.danger)
                        .accessibilityIdentifier("reject-confirm")
                }
            }
        }
        .presentationDetents([.medium, .large])
        .interactiveDismissDisabled(working)
    }

    private var confirmTitle: String {
        switch choice {
        case .changes: return "Write It…"
        case .out: return "Take Out"
        case .close: return "Close PR"
        }
    }

    private func row(_ value: Choice, _ title: String, _ hint: String, _ symbol: String) -> some View {
        Button {
            Haptics.selection()
            choice = value
        } label: {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: choice == value ? "largecircle.fill.circle" : "circle")
                    .foregroundStyle(choice == value ? theme.accent : theme.faint)
                    .font(.ah(.title3))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Label(title, systemImage: symbol).font(.ah(.body).weight(.semibold)).foregroundStyle(theme.text)
                    Text(hint).font(.ah(.caption)).foregroundStyle(theme.muted).fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(value == .out && !canTakeOut)
        .opacity(value == .out && !canTakeOut ? 0.5 : 1)
        .accessibilityAddTraits(choice == value ? .isSelected : [])
        .accessibilityIdentifier("reject-\(value)")
    }

    private func go() {
        guard !working else { return }
        switch choice {
        case .changes:
            requestChanges()
            dismiss()
        case .out:
            working = true
            Haptics.threshold()
            Task {
                defer { working = false }
                await model.removeLayer(layer.pr)
                if model.error == nil {
                    Haptics.success()
                    scene.toast("Took #\(String(layer.pr)) out of the stack; its PR is still open")
                    dismiss()
                } else if let err = model.error {
                    Haptics.failure()
                    scene.toast(err, error: true)
                }
            }
        case .close:
            working = true
            Haptics.threshold()
            let note = comment.trimmingCharacters(in: .whitespacesAndNewlines)
            Task {
                defer { working = false }
                if await model.closeLayer(comment: note.isEmpty ? nil : note, removeIfDone: removeIfDone) {
                    Haptics.success()
                    scene.toast("Closed #\(String(layer.pr))")
                    dismiss()
                } else {
                    Haptics.failure()
                    if let err = model.error { scene.toast(err, error: true) }
                }
            }
        }
    }
}

/// Dedicated, always-accessible Reviewer conversation sheet (medium/large detents so the diff stays visible above).
private struct ReviewerChatSheet: View {
    let scene: SceneModel
    @Bindable var model: ReviewModel
    let onSendToSession: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.theme) private var theme
    @State private var wholeStack = false
    @State private var subscriptions: [Subscription] = []
    @State private var confirmingClear = false

    private static let starters: [String] = [
        "Should I merge this?",
        "What could break here?",
        "Summarize the key risks",
        "What should I ask the agent to fix?",
    ]

    private var visibleMessages: [ThreadMessage] {
        guard !wholeStack, let pr = model.selectedPR else { return model.thread }
        return model.thread.filter { $0.pr == nil || $0.pr == pr }
    }

    /// The newest answer at its start; a question of yours (or nothing yet) at the bottom.
    private func toLatest(_ proxy: ScrollViewProxy) {
        if let last = visibleMessages.last, last.role != "user" {
            proxy.scrollTo(last.id, anchor: .top)
        } else {
            proxy.scrollTo("bottom", anchor: .bottom)
        }
    }

    var body: some View {
        let sessionTitle = model.linkedSession?.title ?? "Session"
        let busy = model.loading.contains("ask")
        NavigationStack {
            VStack(spacing: 0) {
                if model.selectedPR != nil || !subscriptions.isEmpty {
                    HStack(spacing: 8) {
                        if let pr = model.selectedPR {
                            Picker("Scope", selection: $wholeStack) {
                                Text("#\(String(pr))").tag(false)
                                Text("Whole stack").tag(true)
                            }
                            .pickerStyle(.segmented)
                            .frame(maxWidth: 210)
                        }
                        Spacer(minLength: 8)
                        if !subscriptions.isEmpty {
                            let active = subscriptions.first { $0.id == model.threadSubscription } ?? subscriptions.first { $0.isDefault } ?? subscriptions.first
                            Menu {
                                ForEach(subscriptions) { sub in
                                    Button {
                                        Haptics.selection()
                                        Task { await model.pickSubscription(sub.id) }
                                    } label: {
                                        HStack {
                                            Text("\(sub.name) · \(sub.model)")
                                            if sub.id == active?.id { Image(systemName: "checkmark") }
                                        }
                                    }
                                }
                            } label: {
                                Label(active?.name ?? "Model", systemImage: "cpu")
                                    .font(.ah(.caption).weight(.medium))
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 5)
                                    .background(theme.tile, in: Capsule())
                                    .foregroundStyle(theme.text2)
                            }
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 8)
                    Divider()
                }

                ScrollViewReader { proxy in
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 14) {
                            if let error = model.error {
                                Banner(text: error, tone: .error, action: ("Dismiss", { model.clearError() }))
                            }

                            if visibleMessages.isEmpty && !busy {
                                VStack(alignment: .leading, spacing: 12) {
                                    Text("Ask about risks, edge cases, or whether this is ready to land. You can send any answer straight back to \(sessionTitle).")
                                        .font(.ah(.callout))
                                        .foregroundStyle(theme.muted)
                                    VStack(alignment: .leading, spacing: MacCheck.on ? 0 : 8) {
                                        ForEach(Self.starters, id: \.self) { prompt in
                                            Button {
                                                Haptics.tap()
                                                Task { _ = await model.ask(prompt, wholeStack: wholeStack) }
                                            } label: {
                                                HStack {
                                                    if !MacCheck.on { Image(systemName: "sparkles").foregroundStyle(theme.accent) }
                                                    Text(prompt).foregroundStyle(theme.text)
                                                    Spacer()
                                                    if !MacCheck.on { Image(systemName: "arrow.up.right").font(.ah(.caption2)).foregroundStyle(theme.faint) }
                                                }
                                                .font(MacCheck.on ? .ah(.body) : .ah(.subheadline))
                                                .padding(.horizontal, MacCheck.on ? 8 : 12)
                                                .padding(.vertical, MacCheck.on ? 8 : 10)
                                                .background(MacCheck.on ? .clear : theme.tile, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                                                .contentShape(Rectangle())
                                            }
                                            .buttonStyle(.plain)
                                            .modifier(StarterEdge())
                                            .disabled(busy)
                                        }
                                    }
                                }
                                .padding(.top, 4)
                            }

                            ForEach(visibleMessages) { message in
                                if message.role == "user" {
                                    VStack(alignment: .trailing, spacing: 4) {
                                        if !message.context.isEmpty {
                                            HStack(spacing: 6) {
                                                ForEach(Array(message.context.enumerated()), id: \.offset) { _, ctx in
                                                    Text(ctx.label)
                                                        .font(.ahMono(.caption2))
                                                        .padding(.horizontal, 8)
                                                        .padding(.vertical, 3)
                                                        .background(theme.tile, in: Capsule())
                                                        .foregroundStyle(theme.muted)
                                                }
                                            }
                                        }
                                        UserBubble(text: message.text)
                                    }
                                    .frame(maxWidth: .infinity, alignment: .trailing)
                                } else {
                                    VStack(alignment: .leading, spacing: 8) {
                                        Text("Reviewer").font(.ah(.caption2).weight(.semibold)).foregroundStyle(theme.faint)
                                        MarkdownView(message.text, compact: true).environment(\.dropsDeadLinks, true)
                                        HStack(spacing: 8) {
                                            Button {
                                                Haptics.selection()
                                                onSendToSession(message.text)
                                            } label: {
                                                Label("Send to \(sessionTitle)", systemImage: "paperplane")
                                                    .font(.ah(.caption).weight(.semibold))
                                                    .lineLimit(1)
                                            }
                                            .buttonStyle(.bordered)
                                            .controlSize(.small)
                                            .tint(theme.accent)

                                            Button {
                                                UIPasteboard.general.string = message.text
                                                Haptics.tap()
                                                scene.toast("Copied")
                                            } label: {
                                                Label("Copy", systemImage: "doc.on.doc")
                                                    .font(.ah(.caption))
                                            }
                                            .buttonStyle(.bordered)
                                            .controlSize(.small)
                                            .tint(theme.muted)

                                            Button {
                                                Haptics.tap()
                                                let firstLine = message.text.split(separator: "\n", maxSplits: 1).first.map(String.init) ?? message.text
                                                let snippet = String(firstLine.prefix(180))
                                                Task {
                                                    await model.addDecision(snippet)
                                                    if model.error == nil {
                                                        Haptics.success()
                                                        scene.toast("Pinned decision")
                                                    }
                                                }
                                            } label: {
                                                Label("Pin", systemImage: "pin")
                                                    .font(.ah(.caption))
                                            }
                                            .buttonStyle(.bordered)
                                            .controlSize(.small)
                                            .tint(theme.muted)
                                        }
                                    }
                                    .padding(12)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .background(theme.raised.opacity(0.55), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                                }
                            }

                            if busy {
                                HStack(spacing: 8) {
                                    ProgressView().controlSize(.small)
                                    Text("Reviewer is thinking…").font(.ah(.caption)).foregroundStyle(theme.muted)
                                }
                                .padding(.vertical, 4)
                                .id("thinking")
                            }

                            if !busy && !model.followups.isEmpty {
                                VStack(alignment: .leading, spacing: 6) {
                                    Text("Suggested next steps").font(.ah(.caption2).weight(.semibold)).foregroundStyle(theme.faint)
                                    ForEach(model.followups, id: \.self) { followup in
                                        Button {
                                            Haptics.tap()
                                            if followup.kind == "session" {
                                                onSendToSession(followup.text)
                                            } else {
                                                Task { _ = await model.ask(followup.text, wholeStack: wholeStack) }
                                            }
                                        } label: {
                                            HStack(spacing: 8) {
                                                Image(systemName: followup.kind == "session" ? "paperplane.fill" : "sparkles")
                                                    .foregroundStyle(followup.kind == "session" ? theme.brand : theme.accent)
                                                Text(followup.title)
                                                    .foregroundStyle(theme.text)
                                                    .multilineTextAlignment(.leading)
                                                Spacer(minLength: 4)
                                            }
                                            .font(.ah(.caption).weight(.medium))
                                            .padding(.horizontal, 12)
                                            .padding(.vertical, 8)
                                            .background(theme.tile, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                        }
                                        .buttonStyle(.plain)
                                    }
                                }
                                .padding(.top, 4)
                            }

                            Color.clear.frame(height: 1).id("bottom")
                        }
                        .padding(16)
                    }
                    // An answer opens at its start (a long one opened at its end, half a sheet
                    // under its first words); what you asked, at the bottom.
                    .onChange(of: visibleMessages.count) { _, _ in
                        withAnimation(.moves(.smooth(duration: 0.25))) { toLatest(proxy) }
                    }
                    .onAppear { toLatest(proxy) }
                    .onChange(of: busy) { _, nowBusy in
                        if nowBusy { withAnimation(.moves(.smooth(duration: 0.25))) { proxy.scrollTo("thinking", anchor: .bottom) } }
                    }
                }

                Divider()

                VStack(alignment: .leading, spacing: 8) {
                    if !model.attachments.isEmpty {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 6) {
                                ForEach(model.attachments, id: \.key) { context in
                                    Button {
                                        Haptics.selection()
                                        withAnimation(.moves(.snappy)) { model.attachments.removeAll { $0.key == context.key } }
                                    } label: {
                                        Label(Self.contextLabel(context), systemImage: "xmark")
                                            .font(.ah(.caption2).weight(.medium))
                                    }
                                    .buttonStyle(.bordered)
                                    .controlSize(.small)
                                }
                            }
                        }
                    }
                    ReviewerQuestionField(scene: scene, model: model, wholeStack: wholeStack)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(theme.background)
            }
            // Its own ground: a Mac's sheet has none, and the words were light on white.
            .background(theme.surface.ignoresSafeArea())
            .sheetTitle("Reviewer")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .ahClose) {
                    Button(role: .close) { dismiss() }.keyboardShortcut(.cancelAction).tint(.primary)
                }.macFlat()
                if !model.thread.isEmpty {
                    ToolbarItem(placement: .ahActions) {
                        Button("Clear", systemImage: "trash", role: .destructive) {
                            confirmingClear = true
                        }
                        .disabled(busy)
                    }
                }
            }
            .confirmationDialog("Clear reviewer conversation?", isPresented: $confirmingClear, titleVisibility: .visible) {
                Button("Clear Conversation", role: .destructive) {
                    Haptics.tap()
                    Task {
                        await model.clearThread()
                        if model.error == nil { scene.toast("Cleared conversation") }
                    }
                }
                Button("Cancel", role: .cancel) {}
            }
            .task {
                if model.selectedPR == nil { wholeStack = true }
                if let api = scene.hub?.api {
                    subscriptions = (try? await api.subscriptions()) ?? []
                }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private static func contextLabel(_ context: AskContext) -> String {
        switch context {
        case .finding(let id): return "Finding \(id)"
        case .file(_, let path): return (path as NSString).lastPathComponent
        case .lines(_, let path, let start, let end, _): return "\((path as NSString).lastPathComponent):\(start)\(end > start ? "–\(end)" : "")"
        }
    }
}

/// Merging one layer: exactly what lands, what's known about it, and the host's check at the
/// moment you confirm (anything else landing stops it). A merge that goes through closes the sheet
/// and says so in a toast; one that doesn't keeps it open, saying why.
private struct MergeLayerSheet: View {
    let scene: SceneModel
    let model: ReviewModel
    let pr: Int
    let approveHead: Bool
    @Environment(\.dismiss) private var dismiss
    @Environment(\.theme) private var theme
    @State private var dialog: MergeDialog

    init(scene: SceneModel, model: ReviewModel, request: LayerMergeRequest) {
        self.scene = scene
        self.model = model
        pr = request.pr
        approveHead = request.approveHead
        _dialog = State(initialValue: MergeDialog(.layer(request.pr, approving: request.approveHead), stack: request.stack))
    }

    var body: some View {
        let lands = dialog.lands
        NavigationStack {
            AhForm {
                MergeChangedNote(dialog: dialog)
                if let layer = dialog.layer {
                    AhSection {
                        ForEach(lands.dropLast()) { under in
                            LabeledContent("With it", value: "#\(String(under.pr)) \(under.title), at \(under.shownHead.prefix(7))")
                        }
                        LabeledContent("PR", value: "#\(String(layer.pr)) \(layer.title)")
                        LabeledContent("Into", value: (lands.first ?? layer).baseRef)
                        LabeledContent("Exactly this head", value: String(layer.shownHead.prefix(12)))
                        LabeledContent("Method", value: dialog.stack.mergeMethod)
                    } header: {
                        Text("What lands")
                    } footer: {
                        if lands.count > 1 { Text("GitHub merges a layer of its stack together with what’s under it.") }
                    }
                    known(layer, LayerConfidence(layer: layer))
                }
                if let failure = dialog.failure {
                    Section {
                        Label(failure, systemImage: "exclamationmark.triangle").foregroundStyle(theme.limited)
                            .accessibilityIdentifier("merge-failure")
                    }
                }
            }
            .navigationTitle(approveHead ? "Approve & Merge #\(String(pr))" : "Merge #\(String(pr))")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(role: dialog.failure == nil ? .cancel : .close) { dismiss() }.keyboardShortcut(.cancelAction).tint(.primary) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(dialog.merging ? "Merging…" : approveHead ? "Approve & Merge" : "Merge") {
                        guard dialog.takesPress else { return }
                        Haptics.tap()
                        Task {
                            guard let outcome = await dialog.merge(with: model, hostHoldsPlan: scene.hub?.state(host: nil)?.supports("reviewMergePlan") == true) else { return }
                            if let toast = outcome.toast(pr: pr) {
                                Haptics.success()
                                scene.toast(toast)
                                dismiss()
                            } else {
                                Haptics.failure()
                            }
                        }
                    }
                    .disabled(!dialog.canMerge)
                    .buttonStyle(.glassProminent)
                    .accessibilityIdentifier("merge-layer-confirm")
                }
            }
        }
        .presentationDetents([.medium, .large])
        .shows("\(dialog.list)", to: dialog.door, moment: dialog.moment)
        .interactiveDismissDisabled(dialog.merging)
    }

    private func known(_ layer: Layer, _ confidence: LayerConfidence) -> some View {
        AhSection("What’s known") {
            if approveHead {
                Label("Approves and merges exact head \(layer.shownHead.prefix(12)) into \(layer.baseRef)", systemImage: "checkmark.seal.fill")
                    .foregroundStyle(theme.done)
            } else {
                Label(confidence.reviewText, systemImage: "checkmark.seal")
            }
            Label(confidence.checksText, systemImage: confidence.checks == .passing ? "checkmark.circle" : "exclamationmark.triangle")
            if confidence.checks == .none { Text("No CI ran on this head. Merging relies on your review alone.").font(.ah(.caption)) }
            Label("\(confidence.openFindings) open finding\(confidence.openFindings == 1 ? "" : "s"), \(confidence.blockingFindings) blocking", systemImage: "flag")
        }
    }
}

/// Over a merge dialog's list when the stack changed under it: what's different, and that nothing merged.
private struct MergeChangedNote: View {
    let dialog: MergeDialog
    @Environment(\.theme) private var theme

    var body: some View {
        if let changed = dialog.changed {
            Section {
                VStack(alignment: .leading, spacing: 4) {
                    Label("The stack changed. Nothing merged.", systemImage: "exclamationmark.triangle").foregroundStyle(theme.limited)
                    Text(changed).foregroundStyle(theme.text)
                    Text(dialog.stuck ? "Review it as it is now, then merge it." : "Below is what would land now.").foregroundStyle(theme.muted)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("merge-changed")
            }
        }
    }
}

/// Merging the stack bottom-up: what lands, what holds it (and why), never marking a layer reviewed for you.
struct StackMergeSheet: View {
    let model: ReviewModel
    let hostHoldsPlan: Bool
    /// Open a layer you haven't reviewed (it holds the merge), where the sheet is shown away
    /// from its stack: the list. Without it, the sheet only says so.
    var review: ((Layer) -> Void)?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.theme.inRow) private var theme
    @State private var dialog: MergeDialog

    init(model: ReviewModel, stack: ReviewStack, hostHoldsPlan: Bool, review: ((Layer) -> Void)? = nil) {
        self.model = model
        self.hostHoldsPlan = hostHoldsPlan
        self.review = review
        _dialog = State(initialValue: MergeDialog(.stack, stack: stack))
    }

    var body: some View {
        @Bindable var dialog = dialog
        let full = dialog.full, plan = dialog.plan, stack = dialog.stack
        NavigationStack {
            AhForm {
                MergeChangedNote(dialog: dialog)
                if stack.methods.count > 1 {
                    Picker("Method", selection: $dialog.method) { ForEach(stack.methods, id: \.self) { Text($0.capitalized).tag($0) } }
                        .disabled(dialog.merging)
                }
                if full.lands.count > 1, let next = full.lands.first {
                    Picker("What lands", selection: $dialog.justNext) {
                        Text("Just \(next.name)").tag(true)
                        Text("All \(full.lands.count)").tag(false)
                    }
                    .pickerStyle(.segmented)
                    .disabled(dialog.merging)
                    .accessibilityIdentifier("merge-scope")
                }
                AhSection {
                    ForEach(plan.rows) { row in
                        HStack {
                            Image(systemName: icon(row.state))
                                .foregroundStyle(row.state == .ready ? theme.done : row.state == .waits || row.state == .stays ? theme.faint : theme.limited)
                                .accessibilityHidden(true)
                            VStack(alignment: .leading) {
                                Text("\(row.layer.name) \(row.layer.title)").lineLimit(1)
                                    .foregroundStyle(row.state == .waits || row.state == .stays ? theme.muted : theme.text)
                                if let why = row.why { Text(why).font(.ah(.caption)).foregroundStyle(theme.muted) }
                            }
                        }
                        .accessibilityElement(children: .combine)
                    }
                } header: {
                    Text("Bottom to top, into \(stack.trunk)")
                } footer: {
                    if let review, let stop = plan.stop, stop.state == .review, dialog.result == nil {
                        Button("Review \(stop.layer.name)") {
                            dismiss()
                            review(stop.layer)
                        }
                        .font(.ah(.subheadline).weight(.semibold))
                        .padding(.top, 4)
                        .accessibilityIdentifier("merge-review-first")
                    }
                }
                if let failure = dialog.failure {
                    Section {
                        Label(failure, systemImage: "exclamationmark.triangle").foregroundStyle(theme.limited)
                            .accessibilityIdentifier("merge-failure")
                    }
                }
                if let result = dialog.result {
                    AhSection("Result") {
                        if !result.merged.isEmpty { Text("Merged \(result.merged.map { "#\($0)" }.joined(separator: ", "))") }
                        if let stopped = result.stopped { Text("Stopped at #\(String(stopped.pr)): \(stopped.why)") }
                        if let waiting = result.waiting { Text("Waiting on \(waiting)") }
                        if !result.restack.isEmpty { Text("Needs a restack: \(result.restack.map { "#\($0)" }.joined(separator: ", "))") }
                    }
                }
            }
            .navigationTitle(plan.lands.isEmpty ? "Nothing can merge yet" : "Merge \(plan.lands.count) layer\(plan.lands.count == 1 ? "" : "s")")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(role: dialog.result == nil ? .cancel : .close) { dismiss() }.keyboardShortcut(.cancelAction).tint(.primary) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(dialog.merging ? "Merging…" : "Merge") {
                        guard dialog.takesPress else { return }
                        Task {
                            await dialog.merge(with: model, hostHoldsPlan: hostHoldsPlan)
                            if dialog.result?.merged.isEmpty == false { Haptics.success() } else if dialog.changed != nil || dialog.failure != nil { Haptics.failure() }
                        }
                    }
                    .disabled(!dialog.canMerge)
                    .buttonStyle(.glassProminent)
                    .accessibilityIdentifier("merge-confirm")
                }
            }
        }
        .shows("\(dialog.list)", to: dialog.door, moment: dialog.moment)
        .interactiveDismissDisabled(dialog.merging)
    }

    private func icon(_ state: StackMergePlan.State) -> String {
        switch state {
        case .ready: return "checkmark.circle.fill"
        case .waits: return "pause.circle"
        case .stays: return "circle.dashed"
        case .review, .held, .restack: return "exclamationmark.circle"
        }
    }
}

/// CI checks for one layer: run statuses, failing tests, failure log excerpts, known-flake
/// signals, whether a layer above passed CI, and a button to rerun failed workflow jobs.
private struct ChecksDetailSheet: View {
    let scene: SceneModel
    let model: ReviewModel
    let stackId: String
    let layer: Layer
    @Environment(\.dismiss) private var dismiss
    @Environment(\.theme) private var theme
    @Environment(\.openURL) private var openURL
    @State private var detail: LayerChecksDetail?
    @State private var loading = true
    @State private var error: String?
    @State private var rerunning = false

    private var hasRerunnable: Bool {
        detail?.runs.contains(where: { $0.isFailure && $0.runId != nil }) == true
    }

    var body: some View {
        NavigationStack {
            List {
                if let error {
                    Banner(text: error, tone: .error)
                }
                if let above = detail?.passedAbove {
                    Section {
                        Label("Layer above (\(above.name)), which contains this one, passed CI.", systemImage: "checkmark.seal.fill")
                            .font(.ah(.callout))
                            .foregroundStyle(theme.done)
                    }
                }
                if loading && detail == nil {
                    HStack(spacing: 10) {
                        ProgressView().controlSize(.small)
                        Text("Reading check runs from GitHub…").font(.ah(.callout)).foregroundStyle(theme.muted)
                    }
                } else if let detail {
                    AhSection("Check runs") {
                        if detail.runs.isEmpty {
                            Text("No check runs reported for this revision.").font(.ah(.callout)).foregroundStyle(theme.muted)
                        }
                        ForEach(detail.runs) { run in
                            VStack(alignment: .leading, spacing: 6) {
                                HStack(spacing: 8) {
                                    Image(systemName: run.isFailure ? "xmark.circle.fill" : run.isPassing ? "checkmark.circle.fill" : "clock.fill")
                                        .foregroundStyle(run.isFailure ? theme.danger : run.isPassing ? theme.done : theme.run)
                                    Text(run.name).font(.ah(.subheadline).weight(.semibold)).foregroundStyle(theme.text)
                                    if run.flaky == true {
                                        Text("Known flake")
                                            .font(.ah(.caption2).weight(.semibold))
                                            .padding(.horizontal, 6).padding(.vertical, 2)
                                            .background(theme.limited.opacity(0.16), in: Capsule())
                                            .foregroundStyle(theme.limited)
                                    }
                                    Spacer()
                                    if let urlString = run.url, let url = URL(string: urlString) {
                                        Button { openURL(url) } label: {
                                            Image(systemName: "arrow.up.right").font(.ah(.caption))
                                        }
                                        .buttonStyle(.borderless)
                                    }
                                }
                                if let tests = run.failedTests, !tests.isEmpty {
                                    VStack(alignment: .leading, spacing: 2) {
                                        ForEach(tests, id: \.self) { t in
                                            Text("• \(t)").font(.ahMono(.caption2)).foregroundStyle(theme.danger)
                                        }
                                    }
                                }
                                if let excerpt = run.excerpt, !excerpt.isEmpty {
                                    DisclosureGroup("Failure log") {
                                        ScrollView(.horizontal, showsIndicators: true) {
                                            Text(excerpt)
                                                .font(.ahMono(.caption2))
                                                .foregroundStyle(theme.text2)
                                                .textSelection(.enabled)
                                                .frame(maxWidth: .infinity, alignment: .leading)
                                        }
                                    }
                                    .font(.ah(.caption))
                                }
                            }
                            .padding(.vertical, 4)
                        }
                    }
                }
            }
            .ahFormGround()
            .sheetTitle("CI · \(layer.name)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .ahClose) {
                    Button(role: .close) { dismiss() }.keyboardShortcut(.cancelAction).tint(.primary)
                }.macFlat()
                if hasRerunnable {
                    ToolbarItem(placement: .ahActions) {
                        Button(rerunning ? "Rerunning…" : "Rerun Failed") { rerun() }
                            .disabled(rerunning)
                            .buttonStyle(.glassProminent)
                    }
                }
            }
            .task { await load() }
        }
        .presentationDetents([.medium, .large])
    }

    private func load() async {
        loading = true
        error = nil
        do {
            detail = try await model.review.checks(stackId, pr: layer.pr)
        } catch {
            self.error = APIError.wrap(error).message
        }
        loading = false
    }

    private func rerun() {
        guard !rerunning else { return }
        rerunning = true
        Haptics.tap()
        Task {
            defer { rerunning = false }
            do {
                let res = try await model.review.rerunChecks(stackId, pr: layer.pr)
                Haptics.success()
                scene.toast("Rerunning \(res.rerun.count) failed workflow\(res.rerun.count == 1 ? "" : "s")")
                await model.refresh()
                dismiss()
            } catch {
                Haptics.failure()
                self.error = APIError.wrap(error).message
            }
        }
    }
}

/// The line bar's labels: icon and title, or the icon alone when the row has no room for words.
private struct LineActionLabelStyle: LabelStyle {
    let titles: Bool
    func makeBody(configuration: Configuration) -> some View {
        if titles {
            HStack(spacing: 6) { configuration.icon; configuration.title }
        } else {
            configuration.icon
        }
    }
}

/// A Mac's starters are flat rows whose words start on the sheet's edge; the pointer's tint runs past it.
private struct StarterEdge: ViewModifier {
    func body(content: Content) -> some View {
        #if targetEnvironment(macCatalyst)
        content.ahHover(mac: RoundedRectangle(cornerRadius: 10, style: .continuous)).padding(.horizontal, -8)
        #else
        content
        #endif
    }
}

/// A Review part's heading: a Mac's is small and quiet, its words are what's read.
@MainActor
enum ReviewHeading {
    static var font: Font { MacCheck.on ? .ah(.caption).weight(.semibold) : .ah(.headline) }
    static func color(_ theme: Theme) -> Color { MacCheck.on ? theme.text2 : theme.text }
}

extension EnvironmentValues {
    /// An iPad's page has no room for the stack's list beside the layer: the layer's page says where it is in it.
    @Entry var stackListFolded = false
    /// The stack's list is over the layer's page.
    @Entry var stackListAlone = false
}

#if !targetEnvironment(macCatalyst)
/// The code's own touches on an iPad: that there was one, and a finger from its left edge, which pulls the stack's list
/// in over it as Back does on a phone. UIKit's, to go before the scroll views under it and the sidebar's own swipe.
/// What's under the finger comes first while it has a use for it: a table scrolled sideways goes back, a held finger picks words.
private struct CodeTouches: UIGestureRecognizerRepresentable {
    /// Where the code's left edge is in the window: with the sidebar open, not the screen's.
    let left: CGFloat
    let pulls: Bool
    let touched: () -> Void
    let pulled: (CGFloat) -> Void
    /// Whether the list stays.
    let ended: (Bool) -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator(self) }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.maximumNumberOfTouches = 1
        pan.delegate = context.coordinator
        return pan
    }

    func updateUIGestureRecognizer(_ pan: UIPanGestureRecognizer, context: Context) { context.coordinator.now = self }

    func handleUIGestureRecognizerAction(_ pan: UIPanGestureRecognizer, context: Context) {
        let moved = pan.translation(in: nil).x, speed = pan.velocity(in: nil).x
        switch pan.state {
        case .changed: pulled(moved)
        case .ended: ended(speed > 500 || (moved > 160 && speed > -200))
        case .cancelled, .failed: ended(false)
        default: break
        }
    }

    @MainActor
    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var now: CodeTouches
        private weak var under: UIView?
        private var began: TimeInterval = 0
        init(_ now: CodeTouches) { self.now = now }

        /// A finger that aims beside the sidebar's edge lands anywhere up to here: over the lines' numbers, short of their words.
        static let strip: CGFloat = 44

        func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            let x = touch.location(in: nil).x - now.left
            if x >= 0 { now.touched() }
            (under, began) = (touch.view, touch.timestamp)
            return now.pulls && (0..<Self.strip).contains(x)
        }

        func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
            guard let speed = (gesture as? UIPanGestureRecognizer)?.velocity(in: nil) else { return true }
            return speed.x > abs(speed.y) && !wanted
        }

        /// The finger is for what it's on.
        private var wanted: Bool {
            // As long as a press takes to pick a word.
            if ProcessInfo.processInfo.systemUptime - began > 0.5 { return true }
            if let text = UIResponder.current as? any UITextInput, text.selectedTextRange?.isEmpty == false { return true }
            var view = under
            while let on = view {
                if let page = on as? UIScrollView, page.contentOffset.x > 1 - page.adjustedContentInset.left { return true }
                view = on.superview
            }
            return false
        }

        func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool { other is UIPanGestureRecognizer }
    }
}
#endif
