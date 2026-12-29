import Charts
import SwiftUI

/// Usage (`apps/server/web/UsageView.tsx`): what the agents on this host used, read from their own
/// transcripts. Totals for 7, 30 or 90 days, tokens per day, by model and provider, limits the
/// providers reported, and the busiest conversations. Costs are estimates at list price.
struct UsageView: View {
    @State var model: UsageModel
    let scene: SceneModel
    let hub: HubStore
    @State private var asTable = false
    @State private var picked: Date?
    @State private var sharing: URL?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.theme.inRow) private var theme
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.colorScheme) private var scheme
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        NavigationStack {
            List {
                Group {
                    if let error = model.error {
                        Banner(text: error, tone: .error, action: model.loaded ? ("OK", { model.clearError() }) : ("Retry", { retry() }))
                            .formBanner()
                    }
                    if let machines = hub.pageMachines {
                        Section { MachineField(machines: machines, selected: model.machine, starting: false) { model.show($0) } }
                            .accessibilityIdentifier("usage-machine")
                    }
                    Section {
                        #if !targetEnvironment(macCatalyst)
                        period
                            .listRowBackground(Color.clear)
                            .listRowInsets(EdgeInsets())
                        #endif
                        tiles
                            .listRowSeparator(MacCheck.on ? .hidden : .automatic)
                            .listRowBackground(Color.clear)
                            .listRowInsets(MacCheck.on ? EdgeInsets(top: 16, leading: 16, bottom: 0, trailing: 16) : EdgeInsets(top: 8, leading: 0, bottom: 0, trailing: 0))
                    }
                    .sheetTop()
                    if !model.loaded && model.error == nil {
                        ProgressView().frame(maxWidth: .infinity).listRowBackground(Color.clear).afterABeat(.milliseconds(300))
                    } else if model.loaded {
                        limits
                        perDay
                        byModel
                        byProvider
                        busiest
                        notes
                    }
                }
                .ahRow()
            }
            .modifier(SheetList())
            .sheetTitle("Usage")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .ahClose) { Button(role: .close) { dismiss() }.keyboardShortcut(.cancelAction).tint(.primary) }.macFlat()
                #if targetEnvironment(macCatalyst)
                ToolbarItem(placement: .ahActions) { MacPeriodSwitch(period: $model.period) }.macFlat()
                #endif
                ToolbarItemGroup(placement: .ahActions) {
                    // The export is the host's own numbers, whichever machine is shown.
                    if model.machine == nil {
                        Menu {
                            ForEach(UsageExportFormat.allCases, id: \.self) { format in
                                Button("Export \(format.rawValue.uppercased())", systemImage: format == .csv ? "tablecells" : "curlybraces") {
                                    Task { sharing = await model.export(format, host: hub.hostname ?? "host") }
                                }
                            }
                        } label: {
                            Image(systemName: "square.and.arrow.up")
                        }
                        .accessibilityLabel("Export")
                        .disabled(model.exporting)
                    }
                    Button { Task { await model.refresh() } } label: {
                        if model.refreshing { ProgressView() } else { Image(systemName: "arrow.clockwise") }
                    }
                    .tint(.primary)
                    .accessibilityLabel("Refresh Usage")
                    .help("Refresh Usage")
                    .disabled(model.refreshing)
                }
                .macFlat()
            }
            .task(id: "\(model.period.rawValue)|\(model.machine ?? "")") { await model.load() }
            .onChange(of: hub.pageMachines) { _, machines in if machines?.machine(model.machine) == nil { model.show(nil) } }
            .refreshable { await model.refresh() }
            .sheet(item: Binding(get: { sharing.map(SharedFile.init) }, set: { sharing = $0?.url })) { shared in
                ActivitySheet(items: [shared.url])
            }
        }
    }

    /// Its own function: written inline in the banner's either-or, Xcode 26 can't tell which
    /// `Task.init` it means ("ambiguous use of 'init(name:priority:operation:)'").
    private func retry() {
        Task { await model.load() }
    }

    private var period: some View {
        Picker("Period", selection: $model.period) {
            ForEach(UsageModel.Period.allCases) { Text($0.title).tag($0) }
        }
        .pickerStyle(.segmented)
    }

    // MARK: Totals

    private var tiles: some View {
        let t = model.totals
        let columns = Array(repeating: GridItem(.flexible(), spacing: 10), count: sizeClass == .compact ? 2 : 4)
        let priceHint = (t.subscription ? "Your plan bills differently. " : "") + "At list price" + (t.unpriced > 0 ? "; \(UsageModel.short(t.unpriced)) tokens have no price" : "")
        return LazyVGrid(columns: columns, spacing: 10) {
            UsageTile(label: "Tokens in", value: UsageModel.short(t.sent), hint: "Prompt and cache writes")
            UsageTile(label: "Tokens out", value: UsageModel.short(t.output), hint: "Replies, reasoning included")
            UsageTile(label: "Cache reads", value: UsageModel.short(t.cacheRead), hint: "Context read again from cache")
            UsageTile(label: "Estimated cost", value: UsageModel.usd(t.cost), hint: priceHint, estimate: true)
        }
    }

    // MARK: Per day

    @ViewBuilder
    private var perDay: some View {
        let series = model.series
        let most = series.map(\.total).max() ?? 0
        AhSection {
            if asTable {
                ForEach(series.reversed().filter { $0.row != nil }) { point in
                    HStack {
                        Text(point.day).font(.ahMono(.callout))
                        Spacer()
                        Text("in \(UsageModel.short(point.row?.tokens.sent ?? 0)) · out \(UsageModel.short(point.row?.tokens.output ?? 0)) · cache \(UsageModel.short(point.row?.tokens.cacheRead ?? 0))")
                            .font(.ah(.caption)).foregroundStyle(theme.muted)
                        Text(UsageModel.usd(point.row?.cost.estimateUsd)).font(.ah(.callout).monospacedDigit()).frame(minWidth: 64, alignment: .trailing)
                    }
                }
                if series.allSatisfy({ $0.row == nil }) { Text("Nothing recorded in this period.").foregroundStyle(theme.muted) }
            } else {
                VStack(alignment: .leading, spacing: 8) {
                    Chart(series) { point in
                        BarMark(x: .value("Day", point.date, unit: .day), y: .value("Tokens", point.total))
                            .foregroundStyle(bar(point.date))
                            .cornerRadius(3)
                    }
                    #if targetEnvironment(macCatalyst)
                    // The day under the pointer, without a click.
                    .chartOverlay { chart in
                        GeometryReader { room in
                            Rectangle().fill(.clear).contentShape(Rectangle()).onContinuousHover { phase in
                                guard case .active(let point) = phase, let plot = chart.plotFrame else { picked = nil; return }
                                picked = chart.value(atX: point.x - room[plot].minX, as: Date.self)
                            }
                        }
                    }
                    #else
                    .chartXSelection(value: $picked)
                    #endif
                    .chartYAxis {
                        AxisMarks(position: .leading, values: .automatic(desiredCount: 3)) { value in
                            AxisGridLine().foregroundStyle(theme.line)
                            AxisValueLabel { if let n = value.as(Double.self) { Text(UsageModel.short(n)).foregroundStyle(scaleInk) } }
                        }
                    }
                    .chartXAxis {
                        AxisMarks(values: .automatic(desiredCount: 4)) { _ in
                            AxisValueLabel(format: .dateTime.day().month(.abbreviated)).foregroundStyle(scaleInk)
                        }
                    }
                    .frame(height: 180)
                    .accessibilityLabel("Tokens per day, the last \(model.period.rawValue) days; the most in a day was \(UsageModel.short(most))")
                    Text(readout(series)).font(.ah(.caption)).foregroundStyle(theme.muted).contentTransition(.numericText())
                }
                .padding(.vertical, 6)
            }
        } header: {
            HStack {
                AhSectionHeader(title: "Tokens per day")
                Spacer()
                Button(asTable ? "Chart" : "Table") { withAnimation(.moves(.snappy)) { asTable.toggle() } }
                    .font(.ah(.caption).weight(.semibold)).textCase(nil)
                    .tint(theme.text2)
            }
        }
    }

    /// The numbers beside the bars and the dates under them.
    private var scaleInk: Color { theme.chartWords(scheme, contrast) }

    /// Quiet bars on a Mac, the day pointed at in full ink; the accent's elsewhere.
    private func bar(_ day: Date) -> Color {
        let here = picked.map { Calendar.current.isDate($0, inSameDayAs: day) }
        if MacCheck.on { return here == true ? theme.text : theme.text.opacity(0.32) }
        return here == false ? theme.accent.opacity(0.35) : theme.accent
    }

    private func readout(_ series: [UsageModel.DayPoint]) -> String {
        guard let picked, let point = series.first(where: { Calendar.current.isDate($0.date, inSameDayAs: picked) }) else {
            let most = "Most in a day: \(UsageModel.short(series.map(\.total).max() ?? 0))"
            return MacCheck.on ? most : "\(most). Touch a day for its numbers."
        }
        guard let row = point.row else { return "\(point.day): nothing recorded" }
        return "\(point.day): \(UsageModel.short(row.tokens.total)) tokens · in \(UsageModel.short(row.tokens.sent)) · out \(UsageModel.short(row.tokens.output)) · cache reads \(UsageModel.short(row.tokens.cacheRead))"
    }

    // MARK: Limits

    @ViewBuilder
    private var limits: some View {
        // Another machine's ah may be an older one, which can't read it.
        let claudeHint = model.machine == nil && hub.shownState?.supports("usage", version: 2) == true
            && model.byModel?.rows.contains(where: { $0.harness == "claude" }) == true
            && model.limits?.windows.contains(where: { $0.harness == "claude" }) == false
        if let limits = model.limits, claudeHint || !limits.windows.isEmpty || !limits.cooldowns.isEmpty {
            AhSection {
                ForEach(limits.windows) { w in
                    VStack(alignment: .leading, spacing: 6) {
                        // At the largest text the number stands under the name: beside it, it broke the name's words.
                        let row = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout())
                        row {
                            Text(UsageModel.windowWords(w, agent: agent(w.harness))).font(.ah(.callout)).fixedSize(horizontal: false, vertical: true)
                            if !typeSize.isAccessibilitySize { Spacer() }
                            Text(w.usedPercent.map { "\(Int(min(max($0, 0), 100)))% used" } ?? "Use unknown")
                                .font(.ah(.callout).monospacedDigit()).foregroundStyle(tint(w.usedPercent)).layoutPriority(1)
                        }
                        if let used = w.usedPercent { ProgressView(value: min(max(used, 0), 100), total: 100).tint(tint(used)) }
                        let warning = UsageModel.limitWarning(w.usedPercent) ?? "", detail = UsageModel.windowDetail(w)
                        Text("\(Text(warning).foregroundStyle(tint(w.usedPercent)))\(String(detail.dropFirst(warning.count)))").font(.ah(.caption)).foregroundStyle(theme.faint)
                    }
                    .padding(.vertical, 2)
                }
                ForEach(limits.cooldowns) { c in
                    Button { open(c.uid) } label: {
                        VStack(alignment: .leading, spacing: 3) {
                            Text("\(agent(c.harness)): \(c.text)").font(.ah(.callout)).foregroundStyle(theme.text)
                            Text("\(c.resetsAt.map { "Until \(JobsModel.when($0))" } ?? "Until unknown") · \(c.source == "screen" ? "on its screen" : "in its transcript")").font(.ah(.caption)).foregroundStyle(theme.faint)
                        }
                    }
                    .disabled(hub.row(c.uid) == nil)
                }
                if claudeHint {
                    Text("No recent Claude limits. Open /usage in Claude Code, then refresh Usage.")
                        .font(.ah(.callout)).foregroundStyle(theme.text2)
                }
            } header: {
                AhSectionHeader(title: "Limits")
            }
        }
    }

    private func tint(_ used: Double?) -> Color {
        guard let used else { return theme.muted }
        return used >= 90 ? theme.danger : used >= 80 ? theme.limited : MacCheck.on ? theme.text2 : theme.done
    }

    // MARK: Breakdowns

    @ViewBuilder
    private var byModel: some View {
        if let rows = model.byModel?.rows, !rows.isEmpty {
            AhSection {
                ForEach(rows) { row in breakdownRow(title: row.key, detail: "\(row.sessions) conversation\(row.sessions == 1 ? "" : "s") · \(row.messages) messages", row: row) }
            } header: {
                AhSectionHeader(title: "By model", count: rows.count)
            }
        }
    }

    @ViewBuilder
    private var byProvider: some View {
        if let rows = model.byProvider?.rows, rows.count > 1 || rows.first?.cost.billing != nil {
            AhSection {
                ForEach(rows) { row in breakdownRow(title: providerName(row.key), detail: billingWords(row.cost.billing), row: row) }
            } header: {
                AhSectionHeader(title: "By provider", count: rows.count)
            }
        }
    }

    private func providerName(_ id: String) -> String {
        switch id {
        case "anthropic": return "Anthropic"
        case "openai": return "OpenAI"
        case "google": return "Google"
        case "xai": return "xAI"
        case "unknown": return "Unknown provider"
        default: return id.capitalized
        }
    }

    private func billingWords(_ billing: String?) -> String {
        switch billing {
        case "subscription": return "On a plan: not billed per token"
        case "api": return "Billed per token"
        default: return "Billing unknown"
        }
    }

    private func breakdownRow(title: String, detail: String, row: UsageRowDTO) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.ah(.callout).weight(.semibold)).lineLimit(1)
                Text(detail).font(.ah(.caption)).foregroundStyle(theme.muted)
                Text("in \(UsageModel.short(row.tokens.sent)) · out \(UsageModel.short(row.tokens.output)) · cache reads \(UsageModel.short(row.tokens.cacheRead))")
                    .font(.ah(.caption)).foregroundStyle(theme.faint)
            }
            Spacer(minLength: 8)
            Text(row.cost.estimateUsd == nil ? "No price" : UsageModel.usd(row.cost.estimateUsd))
                .font(.ah(.callout).monospacedDigit())
                .foregroundStyle(row.cost.estimateUsd == nil ? theme.faint : theme.text)
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private var busiest: some View {
        if let rows = model.bySession?.rows, !rows.isEmpty {
            AhSection {
                ForEach(rows.prefix(8)) { row in
                    let live = row.uid.flatMap { hub.row($0) }
                    Button { if let uid = row.uid { open(uid) } } label: {
                        HStack(spacing: 12) {
                            if let agent = row.harness { AgentMark(agent: agent) }
                            VStack(alignment: .leading, spacing: 2) {
                                Text(title(row, live: live)).font(.ah(.callout)).foregroundStyle(theme.text).lineLimit(1)
                                Text("\(UsageModel.short(row.tokens.total)) tokens · \(row.messages) messages").font(.ah(.caption)).foregroundStyle(theme.muted)
                            }
                            Spacer(minLength: 8)
                            Text(UsageModel.usd(row.cost.estimateUsd)).font(.ah(.callout).monospacedDigit()).foregroundStyle(theme.text2)
                        }
                    }
                    .disabled(live == nil)
                }
            } header: {
                AhSectionHeader(title: "Busiest conversations")
            }
        }
    }

    private func title(_ row: UsageRowDTO, live: SessionRow?) -> String {
        if let live { return live.title }
        if let uid = row.uid, let past = hub.history.first(where: { $0.dto.ref == uid || $0.id == uid }) { return past.dto.title }
        return row.key
    }

    @ViewBuilder
    private var notes: some View {
        let metered: Set<String> = ["claude", "codex", "pi", "copilot"]
        let unmetered = Set((hub.shownState?.windows ?? []).compactMap(\.agent).filter { !metered.contains($0) }).map(agent).sorted()
        if let notes = model.byModel?.notes {
            AhSection {
                EmptyView()
            } footer: {
                VStack(alignment: .leading, spacing: 6) {
                    Text(notes.tokens)
                    Text(notes.cost)
                    if !unmetered.isEmpty { Text("Running here without token records: \(unmetered.joined(separator: ", ")).") }
                }
            }
        }
    }

    private func agent(_ id: String) -> String { hub.shownState?.presets.first { $0.id == id }?.name ?? id.capitalized }

    private func open(_ uid: String) {
        guard hub.row(uid) != nil else { return }
        scene.sheet = nil
        scene.open(uid)
    }
}

/// A number at a glance: what it counts, the number, and where it came from.
private struct UsageTile: View {
    let label: String
    let value: String
    let hint: String
    var estimate = false
    @Environment(\.theme.inRow) private var theme

    var body: some View {
        #if targetEnvironment(macCatalyst)
        // Four numbers in a row, no boxes; what each counts is in its tooltip.
        VStack(alignment: .leading, spacing: 2) {
            Text(value).font(.ah(.title2).weight(.semibold).monospacedDigit()).foregroundStyle(theme.text)
            Text(label).font(.ah(.caption)).foregroundStyle(theme.muted).lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .help(hint)
        .accessibilityElement(children: .combine)
        .accessibilityHint(hint)
        #else
        touchBody
        #endif
    }

    private var touchBody: some View {
        VStack(alignment: .leading, spacing: 4) {
            // Side by side when they fit; the tag under its label when a narrow tile can't hold
            // both (they broke mid-word: "Estimate d cost", "estima te").
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 6) {
                    Text(label).font(.ah(.caption).weight(.semibold)).foregroundStyle(theme.text2).lineLimit(1)
                    if estimate { StatusTag(text: "estimate", color: theme.limited).fixedSize() }
                }
                VStack(alignment: .leading, spacing: 4) {
                    Text(label).font(.ah(.caption).weight(.semibold)).foregroundStyle(theme.text2).lineLimit(1)
                    if estimate { StatusTag(text: "estimate", color: theme.limited).fixedSize() }
                }
            }
            Text(value).font(.ah(.title2).weight(.bold).monospacedDigit()).foregroundStyle(theme.text).contentTransition(.numericText())
            Text(hint).font(.ah(.caption2)).foregroundStyle(theme.muted).lineLimit(2, reservesSpace: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(sizeClassCard, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    @Environment(\.horizontalSizeClass) private var sizeClass
    private var sizeClassCard: Color { sizeClass == .compact ? theme.card : theme.raised }
}

/// One conversation's usage, per model, from its session's menu.
struct SessionUsageSheet: View {
    let scene: SceneModel
    let session: SessionModel
    @State private var model: SessionUsageModel?
    @Environment(\.theme.inRow) private var theme

    var body: some View {
        NavigationStack {
            List {
                Group {
                    if let model {
                        if let error = model.error { Banner(text: error, tone: .error).formBanner() }
                        if let usage = model.usage {
                            if !usage.metered {
                                EmptyState(symbol: "chart.bar", title: "Usage Unknown", message: "This agent doesn't record its usage where the host can read it. Claude Code and Codex do.")
                                    .listRowBackground(Color.clear)
                            } else if usage.models.isEmpty {
                                EmptyState(symbol: "chart.bar", title: "Nothing Recorded Yet", message: "Its usage shows up within a minute of its next reply.")
                                    .listRowBackground(Color.clear)
                            } else {
                                Section {
                                    LabeledContent("Tokens", value: UsageModel.short(model.total))
                                    LabeledContent("Estimated cost", value: UsageModel.usd(model.cost))
                                }
                                AhSection {
                                    ForEach(usage.models) { m in
                                        VStack(alignment: .leading, spacing: 3) {
                                            HStack {
                                                Text(m.model).font(.ah(.callout).weight(.semibold))
                                                Spacer()
                                                Text(m.cost.estimateUsd == nil ? "No price" : UsageModel.usd(m.cost.estimateUsd)).font(.ah(.callout).monospacedDigit())
                                            }
                                            Text("in \(UsageModel.short(m.input + m.cacheWrite)) · out \(UsageModel.short(m.output)) · cache reads \(UsageModel.short(m.cacheRead)) · \(m.messages) messages")
                                                .font(.ah(.caption)).foregroundStyle(theme.muted)
                                        }
                                        .padding(.vertical, 2)
                                    }
                                } header: {
                                    AhSectionHeader(title: "By model", count: usage.models.count)
                                } footer: {
                                    if let notes = usage.notes { Text("\(notes.tokens) \(notes.cost)") }
                                }
                            }
                        } else if model.error == nil {
                            ProgressView().frame(maxWidth: .infinity).listRowBackground(Color.clear).afterABeat(.milliseconds(300))
                        }
                    }
                }
                .ahRow()
            }
            .ahFormGround()
            .sheetTitle("Usage")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .ahClose) { Button(role: .close) { scene.sheet = nil }.keyboardShortcut(.cancelAction).tint(.primary) }.macFlat() }
            .task {
                guard let uid = session.row?.uid else { return }
                let m = SessionUsageModel(api: session.api, uid: uid)
                model = m
                await m.load()
            }
        }
    }
}

#if targetEnvironment(macCatalyst)
/// 7, 30 or 90 days in the sheet's bar, as tall as the buttons beside it and in the app's type
/// (the system's segmented control there is larger than the title, in the system's own).
private struct MacPeriodSwitch: View {
    @Binding var period: UsageModel.Period
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(spacing: 2) {
            ForEach(UsageModel.Period.allCases) { choice in
                let on = choice == period
                Button { period = choice } label: {
                    Text(choice.title)
                        .font(.ah(.callout))
                        .foregroundStyle(on ? theme.text : theme.text2)
                        .padding(.horizontal, 10)
                        .frame(height: 24)
                        .background(on ? theme.text.opacity(0.12) : .clear, in: Capsule())
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .ahHover(mac: Capsule())
            }
        }
        .padding(2)
        .background(theme.text.opacity(0.06), in: Capsule())
        .fixedSize()
        .accessibilityRepresentation {
            Picker("Period", selection: $period) { ForEach(UsageModel.Period.allCases) { Text($0.title).tag($0) } }
        }
    }
}
#endif
