import Charts
import SwiftUI

/// Generative UI: every `ah-widget` type drawn natively, with unknown ones shown as their data.
struct WidgetView: View {
    let model: WidgetModel
    /// In a turn the conversation has moved past: choices and actions are kept to read,
    /// not to press (a late tap would answer a question nobody's asking).
    var answered = false
    /// What you said next, once it's answered.
    var answer: String? = nil
    /// Sends a reply to the agent (choices, card actions).
    let reply: (String) -> Void
    @Environment(\.theme) private var theme
    @Environment(\.openURL) private var openURL
    @Environment(\.hostFiles) private var hostFiles
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var scheme
    @Environment(\.colorSchemeContrast) private var contrast
    @State private var picked: Int?
    @State private var asTable = false
    /// Over its heading or question and under it, more than between paragraphs; a phone's column has no room to spare.
    private static var air: CGFloat { UIDevice.current.userInterfaceIdiom == .phone ? 0 : 8 }

    var body: some View {
        if answered || picked != nil, case .choices(let prompt, let options) = model {
            SettledChoices(question: prompt, options: options, chosen: picked ?? model.chosen(by: answer))
        } else {
            // On the page, as the words around it: what's raised is what waits for you.
            // Titles and figures name no color of their own: the theme's, not the device's black or white.
            content.foregroundStyle(theme.text).padding(.vertical, Self.air).frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// How a verdict turned out, as a shape before its title; nothing on one that only informs.
    private func mark(_ tone: WidgetModel.Tone) -> String? {
        switch tone {
        case .success: "checkmark.circle.fill"
        case .warning: "exclamationmark.triangle.fill"
        case .danger: "xmark.octagon.fill"
        case .info: nil
        }
    }

    @ViewBuilder
    private var content: some View {
        switch model {
        case .card(let title, let body, let tone, let actions):
            VStack(alignment: .leading, spacing: 8) {
                if !title.isEmpty {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        if let mark = mark(tone) { Image(systemName: mark).imageScale(.small).foregroundStyle(self.tone(tone)).accessibilityHidden(true) }
                        Text(title).font(.ah(.headline))
                    }
                }
                if !body.isEmpty { MarkdownView(body, compact: true).said() }
                if !actions.isEmpty, answered {
                    // Out of date, a button is only words: what you answered, or that nobody did.
                    let used = picked ?? model.chosen(by: answer)
                    HStack(spacing: 6) {
                        if used != nil { Image(systemName: "checkmark") }
                        Text(used.flatMap { actions.indices.contains($0) ? actions[$0].label : nil } ?? "\(actions.map(\.label).joined(separator: ", ")) · not used")
                    }
                    .font(.ah(.caption)).foregroundStyle(theme.muted)
                    .accessibilityElement(children: .combine)
                } else if !actions.isEmpty {
                    HStack {
                        ForEach(Array(actions.enumerated()), id: \.offset) { i, action in
                            ReplyButton(label: action.label, prominent: i == 0, disabled: picked != nil) {
                                picked = i
                                reply(action.reply)
                            }
                        }
                    }
                }
            }
        case .choices(let prompt, let options):
            VStack(alignment: .leading, spacing: 10) {
                if !prompt.isEmpty { AskWords.text(prompt, theme, on: .surface, style: .headline, links: true, breaksWords: true).font(.ah(.headline)).foregroundStyle(theme.text) }
                // Each is an answer sent at once: a button, as a permission's are.
                VStack(alignment: .leading, spacing: AnswerLayout.apart) {
                    ForEach(Array(options.enumerated()), id: \.offset) { i, option in
                        Button {
                            guard picked == nil else { return }
                            Haptics.selection()
                            withAnimation(reduceMotion ? nil : .snappy(duration: 0.18)) { picked = i }
                            reply(option.reply)
                        } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                AskWords.text(option.label, theme, on: .surface, breaksWords: true)
                                if let d = option.description { AskWords.text(d, theme, on: .surface, style: .footnote, breaksWords: true).font(.ah(.footnote)).foregroundStyle(theme.answer(\.quiet, on: .surface)) }
                            }
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, minHeight: AnswerLayout.words(described: option.description != nil), alignment: .leading)
                        }
                        .answer()
                    }
                }
                .frame(maxWidth: AnswerLayout.column, alignment: .leading)
                .environment(\.answersStandOn, .surface)
            }
        case .table(let title, let columns, let rows):
            tableView(title: title, columns: columns, rows: rows)
        case .checklist(let title, let items):
            ChecklistView(title: title, items: items)
        case .stats(let title, let items):
            VStack(alignment: .leading, spacing: 8) {
                if !title.isEmpty { Text(title).font(.ah(.headline)) }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 120), alignment: .leading)], spacing: 10) {
                    ForEach(Array(items.enumerated()), id: \.offset) { _, stat in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(stat.label).font(.ah(.caption)).foregroundStyle(theme.muted)
                            Text(stat.value).font(.ah(.title3).weight(.semibold)).monospacedDigit()
                            if let delta = stat.delta { Text(delta).font(.ah(.caption)).foregroundStyle(tone(stat.tone)) }
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
            }
        case .barChart(let title, let unit, let data):
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    if !title.isEmpty { Text(title).font(.ah(.headline)) }
                    Spacer()
                    Button(asTable ? "Chart" : "Table") { asTable.toggle() }.font(.ah(.caption)).buttonStyle(.bordered).tint(theme.text2)
                }
                if asTable {
                    tableView(title: "", columns: ["", unit.isEmpty ? "Value" : unit], rows: data.map { [$0.label, $0.value.plainString] })
                } else {
                    Chart(Array(data.enumerated()), id: \.offset) { _, bar in
                        BarMark(x: .value(unit.isEmpty ? "Value" : unit, bar.value), y: .value("Label", bar.label))
                            .foregroundStyle(theme.chart) // ah draws data in blue; pink is only for what needs you
                            .annotation(position: .trailing) {
                                Text(bar.value.plainString + (unit.isEmpty ? "" : " \(unit)")).font(.ah(.caption2)).foregroundStyle(theme.chartWords(scheme, contrast))
                            }
                    }
                    // The lines and places a chart has by itself, its words in the theme's grey. Ticks at the names would move it aside.
                    .chartXAxis { AxisMarks { AxisGridLine(); AxisTick(); AxisValueLabel().foregroundStyle(theme.chartWords(scheme, contrast)) } }
                    .chartYAxis { AxisMarks { AxisGridLine(); AxisValueLabel().foregroundStyle(theme.chartWords(scheme, contrast)) } }
                    .frame(height: CGFloat(max(1, data.count)) * 28 + 20)
                    .accessibilityLabel("\(title.isEmpty ? "Bar chart" : title): " + data.map { "\($0.label) \($0.value.plainString) \(unit)" }.joined(separator: ", "))
                }
            }
        case .progress(let label, let value, let max):
            VStack(alignment: .leading, spacing: 6) {
                if !label.isEmpty { Text(label).font(.ah(.headline)) }
                ProgressView(value: value, total: max).tint(theme.accent)
                Text("\(value.plainString) / \(max.plainString)").font(.ah(.caption)).foregroundStyle(theme.muted).monospacedDigit()
            }
        case .links(let title, let items):
            VStack(alignment: .leading, spacing: 8) {
                if !title.isEmpty { Text(title).font(.ah(.headline)) }
                ForEach(Array(items.enumerated()), id: \.offset) { _, link in
                    Button {
                        switch link.target {
                        case .web(let url): openURL(url)
                        case .hostFile(let path): Task { await hostFiles?.open?(path) }
                        case .unsupported: break
                        }
                    } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Label(link.label, systemImage: linkSymbol(link.target)).foregroundStyle(theme.link)
                            if let d = link.description { Text(d).font(.ah(.caption)).foregroundStyle(theme.muted) }
                        }
                    }
                    .buttonStyle(.plain)
                    .ahHover()
                    .disabled({
                        switch link.target {
                        case .web: false
                        case .hostFile: hostFiles?.open == nil
                        case .unsupported: true
                        }
                    }())
                }
            }
        case .image(let title, let source, let alt, let caption):
            VStack(alignment: .leading, spacing: 6) {
                if !title.isEmpty { Text(title).font(.ah(.headline)) }
                switch source {
                case .inline(let data):
                    if let image = UIImage(data: data) { Image(uiImage: image).resizable().scaledToFit().accessibilityLabel(alt) }
                case .hostFile(let path):
                    HostImage(source: path, alt: alt)
                case .remote(let url):
                    HostImage(source: url.absoluteString, alt: alt)
                case .unavailable(let raw):
                    Label("Image not available: \(raw)", systemImage: "photo").font(.ah(.caption)).foregroundStyle(theme.muted)
                }
                if !caption.isEmpty { Text(caption).font(.ah(.caption)).foregroundStyle(theme.muted) }
            }
        case .code(let title, let code):
            VStack(alignment: .leading, spacing: 6) {
                if !title.isEmpty { Text(title).font(.ah(.headline)) }
                CodeBlockView(code: code)
            }
        case .diff(let title, let lines):
            VStack(alignment: .leading, spacing: 6) {
                if !title.isEmpty { Text(title).font(.ah(.headline)) }
                DiffLinesView(lines: lines, maxLines: 200)
            }
        case .unknown(let type, let title, let json):
            VStack(alignment: .leading, spacing: 6) {
                Text(title).font(.ah(.headline))
                Text("“\(type)” isn’t a widget this app knows; here are its fields.").font(.ah(.caption)).foregroundStyle(theme.muted)
                CodeBlockView(code: json, language: "json")
            }
        }
    }

    @State private var tableWidth: CGFloat = 0

    private func tableView(title: String, columns: [String], rows: [[String]]) -> some View {
        let width = max(columns.count, rows.map(\.count).max() ?? 0)
        let numeric = (0..<width).map { c in TableFit.isNumbers(rows.map { c < $0.count ? $0[c] : "" }) }
        return VStack(alignment: .leading, spacing: 8) {
            if !title.isEmpty { Text(title).font(.ah(.headline)) }
            let lengths = (0..<width).map { c in ([columns] + rows).map { $0.indices.contains(c) ? TableFit.length($0[c]) : 0 } }
            FittedTable(columns: width, rows: rows.count, least: TableFit.width(columns: lengths, spacing: 20) + 4) {
                ScrollView(.horizontal, showsIndicators: false) {
                    let top = columns.isEmpty ? 0 : 1
                    TableLayout(room: tableWidth > 0 ? tableWidth - 4 : 480, alignments: numeric.map { $0 ? .trailing : .leading }, gap: 20, lead: 7, ruled: true) {
                        if !columns.isEmpty {
                            ForEach(0..<width, id: \.self) { c in
                                Text(c < columns.count ? columns[c] : "")
                                    .font(.ah(.caption).weight(.semibold))
                                    .foregroundStyle(theme.muted)
                                    .layoutValue(key: TableLayout.Cell.self, value: .init(row: 0, column: c))
                            }
                        }
                        ForEach(rows.indices, id: \.self) { r in
                            ForEach(0..<width, id: \.self) { c in
                                Text(c < rows[r].count ? rows[r][c] : "")
                                    .font(numeric[c] ? .ah(.callout).monospacedDigit() : .ah(.callout))
                                    .fontWeight(c == 0 ? .rests : .regular)
                                    .foregroundStyle(theme.text)
                                    .layoutValue(key: TableLayout.Cell.self, value: .init(row: r + top, column: c))
                            }
                            if r + top > 0 {
                                Divider().overlay(theme.faint.opacity(0.2)).layoutValue(key: TableLayout.Rule.self, value: r + top - 1)
                            }
                        }
                    }
                    .padding(.horizontal, 2)
                }
                .scrollEdgeFade()
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { tableWidth = $0 }
            } cell: { row, c in
                let cells = row.map { rows[$0] } ?? columns
                Text(c < cells.count ? cells[c] : "")
                    .font(row == nil || c == 1 ? .ah(.footnote) : .ah(.callout))
                    .foregroundStyle(row == nil ? theme.muted : theme.text)
            } said: { row, c in
                let cells = row.map { rows[$0] } ?? columns
                return c < cells.count ? cells[c] : ""
            }
        }
    }

    private func tone(_ tone: WidgetModel.Tone) -> Color {
        switch tone {
        case .success: return theme.done
        case .warning: return theme.limited
        case .danger: return theme.danger
        case .info: return theme.muted
        }
    }

    private func linkSymbol(_ target: WidgetModel.LinkTarget) -> String {
        switch target {
        case .web: return "safari"
        case .hostFile: return "doc"
        case .unsupported: return "nosign"
        }
    }
}

/// A question the conversation has moved past, on one line: what it asked and what you answered.
/// What there was to choose from is behind it.
private struct SettledChoices: View {
    let question: String
    let options: [WidgetModel.Reply]
    let chosen: Int?
    @Environment(\.theme) private var theme
    @Environment(\.rowWillResize) private var rowWillResize
    @State private var open = false

    private var line: String {
        let answer = chosen.flatMap { options.indices.contains($0) ? options[$0].label : nil }
        let said = [question, answer ?? ""].filter { !$0.isEmpty }
        return said.isEmpty ? "\(options.count) choices" : said.joined(separator: " · ")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                rowWillResize?()
                withAnimation(.moves(.snappy)) { open.toggle() }
            } label: {
                HStack(spacing: 6) {
                    Text(line).lineLimit(open ? nil : 1).multilineTextAlignment(.leading)
                    Image(systemName: "chevron.forward").font(.ah(.caption2)).foregroundStyle(theme.faint).rotationEffect(.degrees(open ? 90 : 0))
                }
                .foregroundStyle(theme.muted)
                .frame(minHeight: 32)
                .contentShape(Rectangle().inset(by: MacCheck.on ? 0 : -6))
            }
            .buttonStyle(.plain)
            .ahHover()
            .accessibilityHint(open ? "Hides the choices" : "Shows the choices")
            .accessibilityValue(open ? "Expanded" : "Collapsed")
            if open {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(Array(options.enumerated()), id: \.offset) { i, option in
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Image(systemName: "checkmark").foregroundStyle(theme.muted).opacity(i == chosen ? 1 : 0).accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(option.label).foregroundStyle(i == chosen ? theme.text : theme.text2)
                                if let more = option.description { Text(more).foregroundStyle(theme.muted) }
                            }
                        }
                        .accessibilityElement(children: .combine)
                        .accessibilityAddTraits(i == chosen ? .isSelected : [])
                    }
                }
                .padding(.bottom, 8)
                .transition(.moves(.opacity))
            }
        }
        .font(.ah(.caption))
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// An answer to the agent: the first one prominent.
private struct ReplyButton: View {
    let label: String
    let prominent: Bool
    let disabled: Bool
    let action: () -> Void

    var body: some View {
        if prominent {
            Button(label, action: action).ahFilled().disabled(disabled)
        } else {
            Button(label, action: action).ahQuiet().disabled(disabled)
        }
    }
}
