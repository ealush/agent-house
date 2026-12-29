import SwiftUI

// How a project's new checkouts are set up (docs/spec/18-checkouts.md, CHK-7), as a page behind New session's
// Setup chip. Words and rules: `CheckoutSetup.swift`.

/// A line all of it, however long, with a mark for whatever can't be seen in it.
private struct SetupLineText: View {
    let line: CheckoutSetupDTO.Line
    var font = Font.ahMono(.callout)
    @Environment(\.theme) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(words).font(font).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            if line.secret { SetupSecretMark(text: "Looks like it holds a key") }
        }
    }

    private var words: AttributedString {
        line.drawn.reduce(into: AttributedString()) { out, part in
            if let mark = part.mark {
                var said = AttributedString("[\(mark)]")
                said.foregroundColor = theme.limited
                said.backgroundColor = theme.limited.opacity(0.16)
                out += said
            } else {
                out += AttributedString(part.text ?? "")
            }
        }
    }
}

/// What a line runs with, each variable all of it: they can have the same line run another program.
struct SetupVariables: View {
    let lines: [CheckoutSetupDTO.Line]
    var font = Font.ahMono(.callout)
    /// Where each has to be read.
    var mark: (CheckoutSetupDTO.Line) -> SetupMark? = { _ in nil }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(lines, id: \.line) { SetupLineText(line: $0, font: font).sighted(mark($0)) }
        }
        .accessibilityElement(children: .contain)
    }
}

private struct SetupSecretMark: View {
    let text: String
    @Environment(\.theme) private var theme

    var body: some View {
        // Beside its words also in a switch's own label, where a Label puts its icon above them.
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            Image(systemName: "key.fill").accessibilityHidden(true)
            Text(text)
        }
        .font(.ah(.caption)).foregroundStyle(theme.limited)
    }
}

/// For you to say: the line that runs in each new checkout before its agent, and the ignored files it gets.
struct CheckoutSetupSheet: View {
    @Bindable var model: CheckoutSetupModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.theme) private var theme
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var sight = SetupSight()
    @State private var resting = true
    /// Its buttons stand over each other.
    @State private var apart = false
    @AccessibilityFocusState private var reading: CheckoutSetupModel.Part?

    private var name: String { model.view.project?.name ?? "this project" }
    /// At the accessibility text sizes all that stands at the bottom took the screen, and its words were cut: Save alone stays there, the rest is on the page.
    private var large: Bool { typeSize.isAccessibilitySize }
    private static let wrong = "wrong"

    var body: some View {
        NavigationStack {
            ScrollViewReader { page in
                AhForm {
                    if !model.view.trusted {
                        AhSection {
                            Text("\(model.view.another ? "\(SetupWords.anotherCopy) " : "")You haven’t trusted \(name) yet, so nothing of it is run or copied. Its first agent asks you; after that you can set it up here.")
                                .foregroundStyle(theme.text2)
                        }
                    } else {
                        if large, let error = model.error { AhSection { Banner(text: error, tone: .error).formBanner().id(Self.wrong) } }
                        first
                        if let proposed = model.proposed { proposal(proposed) }
                        if model.overtaken { meanwhile(model.newer) }
                        // Right under the command they're for.
                        if model.underProposal { variables }
                        command
                        if !model.underProposal { variables }
                        if !model.files.isEmpty { files }
                        if large {
                            AhSection {
                                if let leaving { Text(leaving).foregroundStyle(theme.text2) }
                                without(page, wide: true)
                            }
                        }
                    }
                }
                .disabled(model.busy)
                // One button alone gets no ground of its own, and large words stood around it, half to be read.
                .scrollEdgeEffectStyle(large ? .hard : nil, for: .bottom)
                .edgeBar(.bottom) { if model.view.trusted { answers(page) } }
            }
            .sheetTitle("Setup of \(name)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    // Closing it is no answer: it asks again, and says so beside Save.
                    Group {
                        if model.slow { Button("Close") { dismiss() } } else if model.view.trusted, model.asked { Button("Not Now") { dismiss() } } else { Button(role: .cancel) { dismiss() } }
                    }
                    .keyboardShortcut(.cancelAction).tint(.primary)
                }
            }
        }
        .presentationDetents([.large])
        .interactiveDismissDisabled(model.busy && !model.slow)
    }

    /// In sight whatever stands above: what went wrong, what leaving means, and both answers.
    private func answers(_ page: ScrollViewProxy) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            if !large {
                if let error = model.error { Banner(text: error, tone: .error) }
                if let leaving { Text(leaving).font(.ah(.footnote)).foregroundStyle(theme.text2).fixedSize(horizontal: false, vertical: true) }
            }
            // Beside each other where there's room for both, whole. Else yours at the bottom, and so it stays however short its words
            // get: the other one never comes to stand where it was, under a finger that's still there.
            if large { save(page, wide: true) } else if apart { over(page) } else {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 12) {
                        Spacer(minLength: 0)
                        without(page, wide: false)
                        save(page, wide: false)
                    }
                    over(page).onAppear { apart = true }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 20)
        .padding(.vertical, 12)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("setup-answers")
        .stands(model.standing, to: model.door, resting: $resting)
    }

    /// What leaving it means.
    private var leaving: String? {
        model.slow ? "It may still be saved if you close this." : model.asked ? "Until you answer, new sessions start without a setup, and you’re asked again." : nil
    }

    private func over(_ page: ScrollViewProxy) -> some View {
        VStack(spacing: 10) {
            without(page, wide: true)
            save(page, wide: true)
        }
    }

    private func save(_ page: ScrollViewProxy, wide: Bool) -> some View {
        Button { save(page) } label: { words(model.saves).fontWeight(.semibold).frame(maxWidth: wide ? .infinity : nil, minHeight: MacCheck.on ? nil : 30) }
            .keyboardShortcut(.return, modifiers: .command)
            .buttonStyle(.glassProminent)
            .disabled(model.busy)
            .opacity(resting && model.unseen == nil ? 0.45 : 1)
            .accessibilityIdentifier("setup-save")
    }

    /// All of them, on as many lines as they need.
    private func words(_ text: String) -> some View { Text(text).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true) }

    /// An answer too, kept as one.
    @ViewBuilder private func without(_ page: ScrollViewProxy, wide: Bool) -> some View {
        if let without = model.without {
            Button { answer(none: true, page: page) } label: { words(without).frame(maxWidth: wide ? .infinity : nil, minHeight: MacCheck.on ? nil : 30) }
                .ahGlassButton()
                .disabled(model.busy)
                .opacity(resting ? 0.45 : 1)
                .accessibilityIdentifier("setup-none")
        }
    }

    /// Read before anything else here: a stranger's repository can propose a line too.
    private var first: some View {
        AhSection {
            let says = model.first
            Group {
                if let now = says.now { Text("\(Text(now).fontWeight(.semibold)) \(says.then)") } else { Text(says.then) }
            }
                .foregroundStyle(theme.text).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("setup-first")
        }
    }

    private func proposal(_ line: CheckoutSetupDTO.Line) -> some View {
        AhSection {
            if let was = model.view.was {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Before").font(.ah(.footnote)).foregroundStyle(theme.muted)
                    SetupLineText(line: was)
                }
            }
            VStack(alignment: .leading, spacing: 4) {
                if model.view.was != nil { Text("Now").font(.ah(.footnote)).foregroundStyle(theme.muted) }
                SetupLineText(line: line)
            }
            .sighted(mark(CheckoutSetupModel.key(line: line.line)))
            .id(CheckoutSetupModel.Part.proposed)
            .accessibilityFocused($reading, equals: .proposed)
            if line.seen {
                let used = model.line == line.line
                Button(used ? "In Use Below" : "Use This Line") { model.useProposed() }.disabled(used)
            } else {
                Label("It has characters that can’t be seen, marked above, so it can’t be run as it is.", systemImage: "exclamationmark.triangle").foregroundStyle(theme.limited)
            }
        } header: {
            Text(model.view.was != nil ? "What \(name) proposes has changed" : "\(name) proposes")
        } footer: {
            if model.view.was == nil { Text("From its .ah/workspace.json.") }
        }
    }

    /// Saved on another page or device while this stood open: what's different, also where that's only the files.
    private func meanwhile(_ line: CheckoutSetupDTO.Line?) -> some View {
        AhSection {
            Text(model.differs).foregroundStyle(theme.text).fixedSize(horizontal: false, vertical: true)
            if let line {
                SetupLineText(line: line).sighted(mark(CheckoutSetupModel.key(line: line.line)))
                let used = model.line == line.line
                Button(used ? "In Use Below" : "Use This Line") { model.useNewer() }.disabled(used)
            }
        } header: {
            Text("Saved Meanwhile")
        } footer: {
            Text("On another page or device.")
        }
    }

    /// Agreed to with the line, so shown with it.
    @ViewBuilder private var variables: some View {
        if let sets = model.variables {
            AhSection {
                if let was = sets.was { list("Before", was) { CheckoutSetupModel.key(gone: $0) } }
                list(sets.was == nil ? nil : "Now", sets.now) { CheckoutSetupModel.key(variable: $0) }
                    .id(CheckoutSetupModel.Part.variables)
                    .accessibilityFocused($reading, equals: .variables)
            } header: {
                Text(sets.was == nil ? "Runs With" : "The variables \(name) sets have changed")
            } footer: {
                Text(SetupWords.variables(model.view))
            }
        }
    }

    private func list(_ label: String?, _ lines: [CheckoutSetupDTO.Line], key: @escaping (String) -> String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            if let label { Text(label).font(.ah(.footnote)).foregroundStyle(theme.muted) }
            if lines.isEmpty {
                Text("None").foregroundStyle(theme.muted).sighted(needs(CheckoutSetupModel.noVariables))
            } else {
                SetupVariables(lines: lines) { needs(key($0.line)) }
            }
        }
    }

    private func mark(_ key: String) -> SetupMark { SetupMark(key: key, sight: sight, saw: model.saw) }
    /// One that was agreed to before and is still there is read where it stands now.
    private func needs(_ key: String) -> SetupMark? { model.variableKeys.contains(key) ? mark(key) : nil }

    private var command: some View {
        AhSection {
            CommandField(text: $model.line, hint: "pnpm install")
                .sighted(mark(CheckoutSetupModel.key(line: model.line)))
                .id(CheckoutSetupModel.Part.command)
                .accessibilityFocused($reading, equals: .command)
            if SetupWords.holdsKey(model.line) {
                Label("This looks like it holds a key. Every agent in this project could read it.", systemImage: "exclamationmark.triangle").foregroundStyle(theme.limited)
            }
        } header: {
            Text("Command")
        } footer: {
            Text("\(model.from.map { "\($0) " } ?? "")It runs the scripts that lie in that checkout: its branch’s, or a moved session’s unfinished ones. Agents here can read the command, so keep keys out.")
        }
    }

    private var files: some View {
        AhSection {
            ForEach(model.files) { file in
                let on = model.ticked.contains(file.path)
                Toggle(isOn: Binding(get: { on }, set: { model.tick(file.path, $0) })) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(file.path).font(.ahMono(.callout)).foregroundStyle(theme.text)
                        if file.secret { SetupSecretMark(text: file.turned ? "Looks like a secret now" : "Looks like a secret") }
                        Text(file.large ? "Too large to copy" : file.bytes.map { WorktreesModel.size($0) } ?? "Not at the top of the project now")
                            .font(.ah(.caption)).foregroundStyle(theme.muted)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                }
                .disabled(file.large && !on)
            }
        } header: {
            Text("Copy From the Main Checkout")
        } footer: {
            Text("Git ignores these, so a new checkout lacks them. An agent can read what you turn on, and could commit it.")
        }
    }

    /// What hasn't been read yet, first.
    private func save(_ page: ScrollViewProxy) {
        // Just come into sight, it's read in a moment: then this press goes on, unless you write on meanwhile.
        if model.comes {
            let line = model.line
            Task {
                for _ in 0..<20 where model.comes { try? await Task.sleep(for: .milliseconds(50)) }
                if model.line == line, !model.comes { save(page) }
            }
            return
        }
        if model.unseen == nil { answer(page: page) } else { bring(page) }
    }

    private func bring(_ page: ScrollViewProxy) {
        guard let part = model.unseen else { return }
        sight.bring(model.unread) { page.scrollTo(part, anchor: .top) }
        if UIAccessibility.isVoiceOverRunning { reading = part }
    }

    private func answer(none: Bool = false, page: ScrollViewProxy) {
        Task {
            let changes = model.changes
            if await model.save(none: none) { return dismiss() }
            guard model.changes > changes else {
                if large, model.error != nil { page.scrollTo(Self.wrong, anchor: .top) }
                return
            }
            // To what changed meanwhile, once all of it stands where it will.
            try? await Task.sleep(for: .seconds(ReadSoFar.stands + 0.1))
            bring(page)
        }
    }
}
