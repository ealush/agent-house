import SwiftUI

/// The Mac form's spacing: one 4-point rhythm, so every gap on the page is a step of it.
/// Not only in the Mac build: views that every device shares read it where `MacCheck.on`.
enum MacSpace {
    /// Inside a control: a badge's height, a field's text from its border.
    static let xs: CGFloat = 4
    /// Between a heading and its card, a card and its note, a symbol and its text.
    static let s: CGFloat = 8
    /// A row's inset in its card, and between neighbours in a row.
    static let m: CGFloat = 12
    /// Between the header's parts.
    static let l: CGFloat = 16
    /// Between groups, and the page's margins.
    static let xl: CGFloat = 24
    /// Between a row's title and its detail line.
    static let line: CGFloat = 2
    /// The label column of a field row.
    static let label: CGFloat = 96
    /// A card's corners; a field's and a tile's are a step less.
    static let corner: CGFloat = 10
    /// The main button's least width, so Connect and Set Up This Mac read as the same button.
    static let button: CGFloat = 136
}

#if targetEnvironment(macCatalyst)

/// Setup on a Mac, as a Mac app lays out a form: a column of grouped rows in the middle of
/// the window, its buttons along the bottom edge (the main one rightmost), not the phone's
/// form stretched across the window.
struct MacSetupPage<Top: View, Content: View, Actions: View>: View {
    @ViewBuilder let top: Top
    @ViewBuilder let content: Content
    @ViewBuilder let actions: Actions
    @Environment(\.theme) private var theme
    @Environment(\.displayScale) private var displayScale

    /// The column's width: a settings pane's, about half a desktop window.
    static var column: CGFloat { 560 }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: MacSpace.xl) {
                top
                content
            }
            .frame(maxWidth: Self.column)
            .padding(MacSpace.xl)
            .frame(maxWidth: .infinity)
        }
        .scrollBounceBehavior(.basedOnSize)
        .background(theme.background.ignoresSafeArea())
        .safeAreaInset(edge: .bottom, spacing: 0) {
            HStack(spacing: MacSpace.m) { actions }
                .frame(minHeight: 28)
                .frame(maxWidth: Self.column)
                .padding(.horizontal, MacSpace.xl)
                .padding(.vertical, MacSpace.l)
                .frame(maxWidth: .infinity)
                .background(theme.background)
                .overlay(alignment: .top) { Rectangle().fill(theme.line).frame(height: 1 / displayScale) }
        }
    }
}

/// A group of rows on one card, with a heading over it and a note under it, as in the Mac's
/// System Settings.
struct MacFormGroup<Content: View>: View {
    var title: String?
    var footer: Text?
    @ViewBuilder let content: Content
    @Environment(\.theme) private var theme
    @Environment(\.displayScale) private var displayScale

    init(_ title: String? = nil, footer: Text? = nil, @ViewBuilder content: () -> Content) {
        self.title = title
        self.footer = footer
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: MacSpace.s) {
            if let title {
                Text(title)
                    .font(.ah(.body).weight(.semibold))
                    .foregroundStyle(theme.text)
                    .accessibilityAddTraits(.isHeader)
            }
            VStack(spacing: 0) {
                Group(subviews: content) { rows in
                    ForEach(rows.indices, id: \.self) { index in
                        if index > 0 {
                            Rectangle().fill(theme.line).frame(height: 1 / displayScale).padding(.leading, MacSpace.m)
                        }
                        rows[index]
                            .padding(.horizontal, MacSpace.m)
                            .padding(.vertical, MacSpace.s)
                            .frame(minHeight: MacSpace.xl + MacSpace.s)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
            .background(theme.raised, in: RoundedRectangle(cornerRadius: MacSpace.corner, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: MacSpace.corner, style: .continuous).strokeBorder(theme.line, lineWidth: 1 / displayScale))
            if let footer {
                footer
                    .font(.ah(.footnote))
                    .foregroundStyle(theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A labelled field: the label in a column of its own, the field beside it.
struct MacFieldRow<Field: View>: View {
    let label: String
    @ViewBuilder let field: Field
    @Environment(\.theme) private var theme
    @Environment(\.displayScale) private var displayScale

    init(_ label: String, @ViewBuilder field: () -> Field) {
        self.label = label
        self.field = field()
    }

    var body: some View {
        HStack(spacing: MacSpace.m) {
            Text(label)
                .foregroundStyle(theme.text)
                .frame(width: MacSpace.label, alignment: .leading)
            field
                .textFieldStyle(.plain)
                .padding(.horizontal, MacSpace.s)
                .padding(.vertical, MacSpace.xs)
                .background(theme.background, in: RoundedRectangle(cornerRadius: MacSpace.corner - MacSpace.xs, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: MacSpace.corner - MacSpace.xs, style: .continuous).strokeBorder(theme.lineStrong, lineWidth: 1 / displayScale))
                .frame(maxWidth: .infinity)
        }
    }
}

/// A short state word in a tinted capsule (Running, Stopped, Not set up).
struct MacStatusBadge: View {
    let title: String
    let color: Color
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(spacing: MacSpace.xs) {
            Circle().fill(color).frame(width: 6, height: 6)
            Text(title).font(.ah(.footnote).weight(.medium)).foregroundStyle(theme.text2)
        }
        .padding(.horizontal, MacSpace.s)
        .padding(.vertical, MacSpace.xs)
        .background(color.opacity(0.14), in: Capsule())
        .fixedSize()
    }
}

/// A rounded tile behind a row's symbol, as System Settings draws its panes'.
struct MacSymbolTile: View {
    let symbol: String
    var tint: Color
    @Environment(\.theme) private var theme

    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: 15, weight: .medium))
            .foregroundStyle(tint)
            .frame(width: 32, height: 32)
            .background(tint.opacity(0.14), in: RoundedRectangle(cornerRadius: MacSpace.s, style: .continuous))
            .accessibilityHidden(true)
    }
}

extension Text {
    /// A command or path inside a sentence, in ah's mono face at the sentence's size.
    static func code(_ text: String, _ style: Font.TextStyle = .footnote) -> Text {
        Text(verbatim: text).font(.ahMono(style))
    }
}
#endif
