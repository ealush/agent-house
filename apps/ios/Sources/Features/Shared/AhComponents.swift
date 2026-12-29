import SwiftUI

// ah's design system, the pieces every page shares (claude.ai design "ah": LargeTitle,
// SectionHeader, the page's ground and surfaces).

/// A root page's title with the brand's full stop ("Inbox."), and the line that states the
/// page under it.
struct AhLargeTitle: View {
    /// The line under the title: 17 pt on a phone and iPad, the Mac's body size on a Mac.
    static var taglineFont: Font {
        #if targetEnvironment(macCatalyst)
        return .ah(.body)
        #else
        return .custom(AhType.ui, size: 17, relativeTo: .headline)
        #endif
    }

    let title: String
    var tagline: String? = nil
    /// A phone tab's own (`tabTitle`): the switch to and from Search turns it into the other's.
    var tab: (id: String, scene: SceneModel)? = nil
    @Environment(\.theme) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            let word = AhTitleWord(word: title)
                .accessibilityAddTraits(.isHeader)
                .accessibilityLabel(title)
            if let tab { word.tabTitle(tab.id, word: title, in: tab.scene) } else { word }
            if let tagline, !tagline.isEmpty {
                Text(tagline).font(Self.taglineFont).foregroundStyle(theme.text2)
                    // Counts change in place, as numbers do, not as two sentences ghosting
                    // over each other.
                    .contentTransition(.numericText())
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 4)
        .padding(.bottom, 6)
    }
}

/// A menu's red line (`role: .destructive`) in a menu with a tint of its own: the tint colors every icon,
/// this one's too, and iOS has the icon red with its words. A Mac's menu keeps its icons as they are.
struct RedMenuLabel: View {
    let title: String
    let systemImage: String

    init(_ title: String, systemImage: String) {
        self.title = title
        self.systemImage = systemImage
    }

    var body: some View {
        #if targetEnvironment(macCatalyst)
        Label(title, systemImage: systemImage)
        #else
        Label {
            Text(title)
        } icon: {
            if let icon = UIImage(systemName: systemImage)?.withTintColor(.systemRed, renderingMode: .alwaysOriginal) { Image(uiImage: icon) }
        }
        #endif
    }
}

/// A large title's word and its full stop, as every page's title draws them.
struct AhTitleWord: View {
    let word: String
    @Environment(\.theme) private var theme

    /// A phone's and iPad's large title; a Mac's page titles are a size down, as a Mac
    /// window's content headings are (22 pt, not 26).
    static var font: Font {
        #if targetEnvironment(macCatalyst)
        return .ah(.title).weight(.bold)
        #else
        return .ah(.largeTitle)
        #endif
    }

    var body: some View {
        (Text(word).foregroundStyle(theme.text) + Text(".").foregroundStyle(theme.brand))
            .font(Self.font)
            .tracking(-0.6)
    }
}

extension View {
    /// A phone tab's title word (`SceneModel.tabTitles`): what it says and where it's drawn are
    /// kept, so switching to or from Search turns it into the other tab's in place; while that
    /// runs, it's out of sight under the one changing.
    func tabTitle(_ tab: String, word: String, in scene: SceneModel) -> some View {
        modifier(TabTitleWord(tab: tab, word: word, scene: scene))
    }
}

private struct TabTitleWord: ViewModifier {
    let tab: String
    let word: String
    let scene: SceneModel

    func body(content: Content) -> some View {
        content
            .opacity(scene.titleMorphing ? 0 : 1)
            .onGeometryChange(for: TabTitleSpot.self) { TabTitleSpot(word: word, frame: $0.frame(in: .global)) } action: { scene.tabTitles[tab] = $0 }
    }
}

/// Words beside their icon at the largest text too: there, in a list, the system's own runs them round the
/// icon, and cuts the first line off where the label isn't as wide as the row. Else it's the system's own.
struct BesideLabel: LabelStyle {
    func makeBody(configuration: Configuration) -> some View { Beside(label: configuration) }

    private struct Beside: View {
        let label: LabelStyleConfiguration
        @Environment(\.dynamicTypeSize) private var typeSize

        var body: some View {
            if typeSize.isAccessibilitySize {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    label.icon
                    label.title.multilineTextAlignment(.leading)
                }
            } else {
                Label(label)
            }
        }
    }
}

/// A list section's heading: small, semibold and quiet, with a count.
struct AhSectionHeader: View {
    let title: String
    var count: Int? = nil
    /// It stands over the card, though `ahRow` on a whole section reaches it too.
    @Environment(\.theme.onPage) private var theme

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(title).font(.ah(.footnote).weight(.semibold)).foregroundStyle(theme.text2)
            if let count { Text("\(count)").font(.ah(.footnote)).foregroundStyle(theme.faint).contentTransition(.numericText(value: Double(count))) }
        }
        .fixedSize(horizontal: false, vertical: true)
        .textCase(nil)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

extension View {
    /// The one filled answer on a card. The system's prominent button; drawn here on the Mac, whose
    /// own is grey (and, tinted, showed its grey corners round the accent). Goes before `disabled`,
    /// which it has to know of.
    @ViewBuilder func ahFilled() -> some View {
        #if targetEnvironment(macCatalyst)
        buttonStyle(MacFilledStyle())
        #else
        modifier(AhFilledTint())
        #endif
    }
}

extension View {
    /// An action beside words, small, that isn't the one you're waited for: its edge makes the button, as an
    /// answer's does. One size with `ahFilled`.
    func ahOutlined(on place: AnswerTones.Place) -> some View { modifier(AhOutlined(place: place)) }
}

private struct AhOutlined: ViewModifier {
    let place: AnswerTones.Place
    @Environment(\.theme) private var theme
    @Environment(\.colorSchemeContrast) private var contrast

    func body(content: Content) -> some View {
        let edge = theme.answer(contrast == .increased ? \.strong : \.edge, on: place)
        #if targetEnvironment(macCatalyst)
        content.buttonStyle(MacQuietStyle()).overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(edge, lineWidth: 1).allowsHitTesting(false))
        #else
        content.buttonStyle(.borderedProminent).tint(theme.answer(\.ground, on: place)).foregroundStyle(theme.text)
            .overlay(Capsule().strokeBorder(edge, lineWidth: 1).allowsHitTesting(false))
        #endif
    }
}

extension View {
    /// The other answers beside the filled one. The system's bordered button; drawn here on the Mac,
    /// whose own is a grey that hardly stands off a card.
    @ViewBuilder func ahQuiet() -> some View {
        #if targetEnvironment(macCatalyst)
        buttonStyle(MacQuietStyle())
        #else
        buttonStyle(.bordered).tint(.primary)
        #endif
    }
}

#if targetEnvironment(macCatalyst)
/// The one thing to do next when it's routine (Mark Reviewed): stands out by its ground and weight,
/// not by the pink, which means you're needed or something is sent.
struct MacRaisedStyle: ButtonStyle {
    @Environment(\.theme) private var theme
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        configuration.label
            .font(.ah(.body).weight(.semibold))
            .foregroundStyle(enabled ? theme.text : theme.faint)
            .padding(.horizontal, 12)
            .frame(height: 28)
            .background(theme.text.opacity(!enabled ? 0.08 : configuration.isPressed ? 0.12 : 0.16), in: shape)
            .contentShape(shape)
            .ahHover(mac: shape)
    }
}

private struct MacQuietStyle: ButtonStyle {
    @Environment(\.theme) private var theme
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        configuration.label
            .font(.ah(.body))
            .foregroundStyle(enabled ? theme.text : theme.faint)
            .padding(.horizontal, 12)
            .frame(height: 28)
            .background(theme.surface.opacity(configuration.isPressed ? 0.6 : 1), in: shape)
            .overlay(shape.strokeBorder(theme.lineStrong, lineWidth: 0.5))
            .contentShape(shape)
            .ahHover(mac: shape)
    }
}

private struct MacFilledStyle: ButtonStyle {
    @Environment(\.theme) private var theme
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        configuration.label
            .font(.ah(.body).weight(.medium))
            // Not to be pressed yet: neutral, never a dim pink that still looks like the answer.
            .foregroundStyle(enabled ? theme.accentInk : theme.muted)
            .padding(.horizontal, 12)
            .frame(height: 28)
            .background(enabled ? theme.accentStrong.opacity(configuration.isPressed ? 0.8 : 1) : theme.text.opacity(0.08), in: shape)
            .contentShape(shape)
            .ahHover(mac: shape)
    }
}
#else
private struct AhFilledTint: ViewModifier {
    @Environment(\.theme) private var theme
    @Environment(\.isEnabled) private var enabled

    func body(content: Content) -> some View {
        content.buttonStyle(.borderedProminent).tint(theme.answer(\.filled))
            // Its own ink: without one the words take that of the card around them. Where it can't be
            // pressed the system dims them itself, and a grey dimmed again is too faint to read.
            .foregroundStyle(enabled ? theme.accentInk : theme.text)
    }
}
#endif

/// A round control that gives under the finger, as the system's own do: a touch shrinks it a
/// little, and letting go springs it back.
struct AhPressStyle: ButtonStyle {
    /// Off for a control that draws the pointer's wash on a part of itself (an agent tile: its
    /// square, not the name under it).
    var hover = true

    func makeBody(configuration: Configuration) -> some View {
        let pressed = configuration.label
            .scaleEffect(configuration.isPressed ? 0.88 : 1)
            .opacity(configuration.isPressed ? 0.85 : 1)
            .animation(.moves(.spring(response: 0.25, dampingFraction: 0.6)), value: configuration.isPressed)
        if hover {
            // A pointer finds it, as it does the system buttons around it (Send, Stop, Queue);
            // on the Mac its wash is round as the control is (a circle is a capsule as wide as
            // it's tall).
            pressed.ahHover(mac: Capsule())
        } else {
            pressed
        }
    }
}

extension ButtonStyle where Self == AhPressStyle {
    static var ahPress: AhPressStyle { AhPressStyle() }
}

extension View {
    /// Touches land a little past a small control's edge, to the 44 points a finger needs,
    /// without the control taking more room.
    /// A Mac's pointer needs no more than what's drawn.
    @ViewBuilder func touchTarget(_ size: CGFloat = 44) -> some View {
        #if targetEnvironment(macCatalyst)
        contentShape(Rectangle())
        #else
        modifier(TouchTarget(size: size))
        #endif
    }
}

/// Buttons that share one capsule of glass (a note's tools and actions): each takes a
/// finger's whole width, with room between them, as Notes' bar has it.
/// At 32 points with 2 between, the touch areas overlapped and a thumb hit the button beside it.
enum ButtonGroup {
    /// Between two buttons in the capsule.
    static let spacing: CGFloat = 10
    /// From the capsule's rounded end to the first button.
    static let inset: CGFloat = 6
    /// Between two bare glyphs in a box's corner (the microphone and Send): 32 points drawn,
    /// 44 to touch, so their touch areas meet but don't overlap.
    static let corner: CGFloat = 12
}

private struct TouchTarget: ViewModifier {
    let size: CGFloat
    @State private var drawn = CGSize.zero

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGSize.self) { $0.size } action: { drawn = $0 }
            .contentShape(Rectangle().inset(by: -max(0, (size - min(drawn.width, drawn.height)) / 2)))
    }
}

/// Something still loading, by its shape: it fades in and out (and holds still with Reduce Motion).
/// Its own keyframes (see `PulseRing`), so what else changes as it appears isn't repeated with it.
struct Breathing: ViewModifier {
    var low: Double = 0.5
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        if reduceMotion {
            content
        } else {
            content.keyframeAnimator(initialValue: 1.0, repeating: true) { view, opacity in
                view.opacity(opacity)
            } keyframes: { _ in
                LinearKeyframe(low, duration: 0.9, timingCurve: .easeInOut)
                LinearKeyframe(1, duration: 0.9, timingCurve: .easeInOut)
            }
        }
    }
}

extension View {
    func breathing(low: Double = 0.5) -> some View { modifier(Breathing(low: low)) }
}

/// A session's row before the host has said what sessions there are: its shape, breathing.
/// A cold launch showed "No sessions running" for the second it took to ask.
struct SessionRowPlaceholder: View {
    /// How much of the title's line this one fills (rows differ, as real ones do).
    var title: CGFloat = 0.6
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(spacing: 12) {
            RoundedRectangle(cornerRadius: 9, style: .continuous).fill(theme.text.opacity(0.08)).frame(width: 32, height: 32)
            VStack(alignment: .leading, spacing: 8) {
                Capsule().fill(theme.text.opacity(0.1)).frame(width: 220 * title, height: 11)
                Capsule().fill(theme.text.opacity(0.06)).frame(width: 140, height: 8)
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 5)
        .breathing()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Loading sessions")
    }
}

/// A page's filter field, under its large title as iOS keeps one (the bar's own search sits
/// above a title that lives in the page).
struct AhSearchField: View {
    @Binding var text: String
    let prompt: String
    /// Whose focus it is: the page decides when the field takes the keyboard.
    var focused: FocusState<Bool>.Binding
    /// Shown, a Cancel beside the field, as iOS's search bars have once a search is open.
    var onCancel: (() -> Void)? = nil
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(spacing: 12) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(theme.muted).accessibilityHidden(true)
                TextField(prompt, text: $text)
                    .focused(focused)
                    .submitLabel(.search)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .accessibilityIdentifier("inbox-search")
                if !text.isEmpty {
                    Button {
                        text = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(theme.faint)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Clear")
                    .help("Clear")
                    .transition(.moves(.opacity.combined(with: .scale(scale: 0.6))))
                }
            }
            .font(.ah(.body))
            .padding(.horizontal, 12)
            .frame(minHeight: MacCheck.on ? 32 : 44)
            .background(theme.tile, in: RoundedRectangle(cornerRadius: MacCheck.on ? 8 : 22, style: .continuous))
            .contentShape(Rectangle())
            .onTapGesture { focused.wrappedValue = true }
            if let onCancel {
                Button("Cancel", action: onCancel)
                    .font(.ah(.body))
                    .buttonStyle(.borderless)
                    .tint(MacCheck.on ? theme.text2 : theme.accent)
                    .transition(.moves(.move(edge: .trailing).combined(with: .opacity)))
            }
        }
        .animation(.moves(.snappy(duration: 0.18)), value: text.isEmpty)
        .animation(.moves(.snappy(duration: 0.25)), value: onCancel == nil)
    }
}

/// A root page in ah's layers: rows on the panel's surface over the ground, the large title
/// in the content, and the bar left to its buttons.
struct AhPage: ViewModifier {
    let title: String
    /// What its list is filtered to, and whether the bar says so now.
    let filter: Standing?
    let says: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.theme) private var theme
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var width: CGFloat = 0

    /// A page wider than a reading column (an iPad with the sidebar hidden) keeps its rows in
    /// one, as a session keeps its conversation: across the whole screen, a row's time sat a
    /// foot from its title.
    static func readableMargin(_ width: CGFloat) -> CGFloat? {
        #if targetEnvironment(macCatalyst)
        // A Mac's lists run the width of the window, as its other apps' do.
        return nil
        #else
        let column = SessionScreen.readableWidth
        return width > column + 80 ? (width - column) / 2 : nil
        #endif
    }

    func body(content: Content) -> some View {
        content
            .contentMargins(.horizontal, sizeClass == .compact ? nil : Self.readableMargin(width), for: .scrollContent)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            .scrollContentBackground(.hidden)
            // Rows fade out under the bar's buttons and the status bar, as iOS 26 pages do:
            // unasked, a page's list ran its text straight through them.
            .scrollEdgeEffectStyle(.soft, for: .top)
            .background(theme.page)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            // The title lives in the page (with its full stop); the bar keeps only its buttons.
            // A filtered list says so there, once its own words are scrolled away.
            .toolbar {
                ToolbarItem(placement: .principal) {
                    if let filter {
                        // Its room is kept while it isn't shown: a bar doesn't lay itself out anew for it.
                        ZStack {
                            FilteredTitle(name: title, filter: filter).hidden()
                            if says { FilteredTitle(name: title, filter: filter).transition(.opacity) }
                        }
                        .animation(reduceMotion ? nil : .easeOut(duration: 0.15), value: says)
                        .allowsHitTesting(false)
                    } else {
                        Color.clear.frame(width: 1, height: 1).accessibilityHidden(true)
                    }
                }
            }
    }
}

extension View {
    /// A right-click menu on a Mac, where a swipe row has no swipe to find its actions in. The
    /// phone and iPad keep their swipes alone (a long press would add a second way in).
    @ViewBuilder
    func macContextMenu<M: View>(@ViewBuilder _ menu: () -> M) -> some View {
        #if targetEnvironment(macCatalyst)
        contextMenu { menu() }
        #else
        self
        #endif
    }

    func ahPage(_ title: String, filter: Standing? = nil, says: Bool = false) -> some View { modifier(AhPage(title: title, filter: filter, says: says)) }

    /// A row on the theme's card (lists on ah's ground), its separators in the theme's hairline.
    /// Off, the row keeps the list's own ground (an iPad sidebar's glass).
    /// `air`: the room over and under it in a flat list, none for a row that brings its own height
    /// (insets set outside this don't replace it: the innermost win).
    func ahRow(_ on: Bool = true, air: CGFloat = 8) -> some View { modifier(AhRowGround(on: on, air: air)) }
}

/// A menu's section: the menu is the system's, and its headings' grey with it.
typealias MenuSection = Section

/// A list's or a form's section, as the system's, with its heading and its note in the theme's grey: the system's own
/// is made for its own grounds, and on a light theme's page it's too pale to read. One that sets a color keeps it.
struct AhSection<Header: View, Content: View, Footer: View>: View {
    @ViewBuilder let content: Content
    @ViewBuilder let header: Header
    @ViewBuilder let footer: Footer
    /// They stand on the page, over and under the card.
    @Environment(\.theme.onPage) private var theme

    var body: some View {
        // An empty one isn't handed on: it would keep its room.
        if Header.self == EmptyView.self, Footer.self == EmptyView.self {
            Section { content }
        } else if Footer.self == EmptyView.self {
            Section { content } header: { quiet(header) }
        } else if Header.self == EmptyView.self {
            Section { content } footer: { quiet(footer) }
        } else {
            Section { content } header: { quiet(header) } footer: { quiet(footer) }
        }
    }

    /// A button among the words keeps the tint: the grey would be its color too.
    private func quiet(_ words: some View) -> some View {
        words.foregroundStyle(theme.muted).buttonStyle(SectionButton())
    }
}

/// A button in a section's heading or note, in the tint as the system's is there.
private struct SectionButton: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    @Environment(\.theme.onPage) private var theme

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(enabled ? AnyShapeStyle(.tint) : AnyShapeStyle(theme.faint))
            .opacity(configuration.isPressed ? 0.5 : 1)
            .contentShape(Rectangle())
    }
}

extension AhSection where Footer == EmptyView {
    init(@ViewBuilder content: () -> Content, @ViewBuilder header: () -> Header) { self.init(content: content, header: header, footer: { EmptyView() }) }
}

extension AhSection where Header == EmptyView {
    init(@ViewBuilder content: () -> Content, @ViewBuilder footer: () -> Footer) { self.init(content: content, header: { EmptyView() }, footer: footer) }
}

extension AhSection where Header == EmptyView, Footer == EmptyView {
    init(@ViewBuilder content: () -> Content) { self.init(content: content, header: { EmptyView() }, footer: { EmptyView() }) }
}

extension AhSection where Header == Text, Footer == EmptyView {
    init(_ title: String, @ViewBuilder content: () -> Content) { self.init(content: content, header: { Text(title) }, footer: { EmptyView() }) }
}

/// A form in ah's layers: on the page's ground, its rows on the theme's card.
struct AhForm<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        Form { Group { content }.ahRow() }.ahFormGround()
            #if targetEnvironment(macCatalyst)
            // A Mac form's rows: 32 pt at least, not a finger's 44.
            .environment(\.defaultMinListRowHeight, 32)
            #endif
    }
}

private struct AhFormGround: ViewModifier {
    @Environment(\.theme) private var theme
    @Environment(\.horizontalSizeClass) private var sizeClass

    func body(content: Content) -> some View {
        content
            .scrollContentBackground(.hidden)
            .background(sizeClass == .compact ? theme.background : theme.surface)
            #if targetEnvironment(macCatalyst)
            // A row that does something is ink, as a menu's is: pink is for what needs you.
            .tint(theme.text)
            #endif
    }
}

extension View {
    /// What `AhForm` puts behind a form, for a list that reads as one.
    func ahFormGround() -> some View { modifier(AhFormGround()) }

    /// A sheet's name: in its bar's middle, or on a Mac at the bar's left with its actions and Close
    /// at the right.
    @ViewBuilder func sheetTitle(_ title: String) -> some View {
        #if targetEnvironment(macCatalyst)
        navigationTitle(title)
            .toolbar(removing: .title)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    // On the edge the rows under it start on.
                    Text(title).font(.ah(.headline)).lineLimit(1).fixedSize().padding(.leading, 14).accessibilityAddTraits(.isHeader)
                }
                .macFlat()
            }
        #else
        navigationTitle(title)
        #endif
    }
}

extension View {
    /// A sheet's first section, when it has no heading: straight under the bar on a Mac.
    @ViewBuilder func sheetTop() -> some View {
        #if targetEnvironment(macCatalyst)
        listSectionMargins(.top, 0)
        #else
        self
        #endif
    }
}

extension ToolbarItemPlacement {
    /// A sheet's Close: where the system has it; on a Mac at the bar's end, clear of the title.
    static var ahClose: ToolbarItemPlacement {
        #if targetEnvironment(macCatalyst)
        .primaryAction
        #else
        .cancellationAction
        #endif
    }

    /// What a sheet with a Close does besides, at the bar's end; on a Mac before Close.
    static var ahActions: ToolbarItemPlacement {
        #if targetEnvironment(macCatalyst)
        .topBarTrailing
        #else
        .primaryAction
        #endif
    }
}

extension EnvironmentValues {
    /// Rows of a plain, full-width list (the Mac's Inbox): on the page's own surface, not cards.
    @Entry var plainRows = false
}

private struct AhRowGround: ViewModifier {
    let on: Bool
    let air: CGFloat
    @Environment(\.theme) private var theme
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.plainRows) private var plainRows
    func body(content: Content) -> some View {
        if on, plainRows {
            content
                .listRowInsets(EdgeInsets(top: air, leading: 16, bottom: air, trailing: 16))
                .listRowBackground(Color.clear)
                .listRowSeparatorTint(theme.line)
        } else if on {
            content
                .environment(\.theme, theme.inRow)
                #if targetEnvironment(macCatalyst)
                // The Mac's own inset is 4 pt: two lines touched the card's edge.
                .listRowInsets(EdgeInsets(top: 7, leading: 14, bottom: 7, trailing: 14))
                #endif
                .listRowBackground(sizeClass == .compact ? theme.card : theme.raised)
                .listRowSeparatorTint(theme.line)
        } else {
            content
        }
    }
}

/// A sheet that is a list (Jobs, Usage, Worktrees, the shortcuts): on a Mac its rows lie flat on the
/// sheet, told apart by hairlines, their edges its heading's; cards on iPhone and iPad.
struct SheetList: ViewModifier {
    func body(content: Content) -> some View {
        #if targetEnvironment(macCatalyst)
        // Grouped, not plain: a plain list's headings stick to the top on a strip of glass.
        content.listStyle(.grouped).ahFormGround()
            .listSectionSpacing(MacSpace.xl)
            .environment(\.plainRows, true)
            .environment(\.defaultMinListRowHeight, 32)
            .contentMargins(.horizontal, MacSpace.s, for: .scrollContent)
            .contentMargins(.bottom, MacSpace.xl, for: .scrollContent)
        #else
        content.ahFormGround()
        #endif
    }
}

/// ah's main panel on a big screen: the surface, edge to edge beside the sidebar (a phone's
/// content fills the screen on its own ground).
struct AhPanel: ViewModifier {
    @Environment(\.theme) private var theme
    @Environment(\.horizontalSizeClass) private var sizeClass

    func body(content: Content) -> some View {
        #if targetEnvironment(macCatalyst)
        // A Mac window's content is edge to edge: no card inset from the window, no shadow.
        content.background(theme.surface.ignoresSafeArea())
        #else
        if sizeClass == .compact {
            content
        } else {
            content.background(theme.surface.ignoresSafeArea())
        }
        #endif
    }
}

extension View {
    /// Asks before `item` goes for good: its name in the question, a destructive button over
    /// Cancel. A swipe or a row's button sets it; nothing is removed until the answer.
    func confirmingRemoval<Item>(_ item: Binding<Item?>, title: @escaping (Item) -> String, message: String, verb: String = "Remove", remove: @escaping (Item) -> Void) -> some View {
        confirmationDialog(item.wrappedValue.map(title) ?? "", isPresented: Binding(get: { item.wrappedValue != nil }, set: { if !$0 { item.wrappedValue = nil } }), titleVisibility: .visible, presenting: item.wrappedValue) { asked in
            Button(verb, role: .destructive) { remove(asked) }
        } message: { _ in
            Text(message)
        }
    }
}

/// Shown only once it has lasted a beat: a status that's over in a moment ("Catching up",
/// "Attaching…") flashed for a frame. It comes in with a fade (and a small scale, unless
/// Reduce Motion is on).
private struct AfterABeat: ViewModifier {
    let delay: Duration
    @State private var shown = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content
            .opacity(shown ? 1 : 0)
            .scaleEffect(shown || reduceMotion ? 1 : 0.9)
            .accessibilityHidden(!shown)
            .task {
                try? await Task.sleep(for: delay)
                withAnimation(reduceMotion ? nil : .snappy(duration: 0.25)) { shown = true }
            }
    }
}

extension View {
    func afterABeat(_ delay: Duration = .milliseconds(800)) -> some View { modifier(AfterABeat(delay: delay)) }

    /// Damped horizontal shake for a rejected action, with a static danger outline fallback under
    /// Reduce Motion. Pair with a clear textual explanation and `Haptics.failure()`.
    func ahShake(trigger: Int, cornerRadius: CGFloat = 10) -> some View {
        modifier(AhShake(trigger: trigger, cornerRadius: cornerRadius))
    }
}

/// Damped 3-cycle horizontal displacement used when an attempted action is rejected.
private struct ShakeEffect: GeometryEffect {
    var animatableData: CGFloat
    var amplitude: CGFloat = 7
    var cycles: CGFloat = 3

    func effectValue(size: CGSize) -> ProjectionTransform {
        let frac = animatableData - floor(animatableData)
        guard frac > 0, frac < 1 else { return ProjectionTransform(.identity) }
        let decay = 1 - frac
        let dx = sin(frac * .pi * 2 * cycles) * amplitude * decay
        return ProjectionTransform(CGAffineTransform(translationX: dx, y: 0))
    }
}

private struct AhShake: ViewModifier {
    let trigger: Int
    let cornerRadius: CGFloat
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.theme) private var theme
    @State private var phase: CGFloat = 0
    @State private var emphasized = false

    func body(content: Content) -> some View {
        content
            .modifier(ShakeEffect(animatableData: reduceMotion ? 0 : phase))
            .overlay {
                if emphasized {
                    RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                        .strokeBorder(theme.danger, lineWidth: 1.5)
                        .allowsHitTesting(false)
                }
            }
            .onChange(of: trigger) { _, _ in
                if !reduceMotion {
                    withAnimation(.easeInOut(duration: 0.38)) { phase += 1 }
                }
                emphasized = true
                Task {
                    try? await Task.sleep(for: .milliseconds(450))
                    emphasized = false
                }
            }
    }
}

extension ToolbarContent {
    /// A Mac's sheet closes with a plain glyph, not the round glass disc a phone's bar puts
    /// round every item.
    @ToolbarContentBuilder
    func macFlat() -> some ToolbarContent {
        #if targetEnvironment(macCatalyst)
        self.sharedBackgroundVisibility(.hidden)
        #else
        self
        #endif
    }
}

extension View {
    /// A card of its own in a list, for the one kind of thing that gets one: a decision that waits
    /// on you. Its own height, a gap from the next, a list's ground.
    func decisionCard() -> some View { modifier(DecisionCard()) }
}

/// The ground of whatever waits on your answer: a card like a list's own (`RequestTones`), in the Inbox, in a
/// session and over the terminal. Among a phone's cards it's one of them; anywhere else it has a line round it.
struct DecisionGround: View {
    let corner: CGFloat
    /// Where its commands are, top to bottom: each a band from edge to edge.
    var bands: [CGRect] = []
    @Environment(\.theme) private var theme
    @Environment(\.inboxCards) private var cards
    @Environment(\.colorSchemeContrast) private var contrast

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: corner, style: .continuous)
        ZStack(alignment: .top) {
            shape.fill(theme.request(\.card))
            ForEach(Array(bands.enumerated()), id: \.offset) { _, band in
                RequestBand().frame(height: band.height).offset(y: band.minY)
            }
        }
        .overlay {
            if contrast == .increased || !cards {
                shape.strokeBorder(theme.request(contrast == .increased ? \.strongLine : \.line), lineWidth: 1)
            }
        }
    }
}

private struct RequestBand: View {
    @Environment(\.theme) private var theme
    var body: some View { Rectangle().fill(theme.request(\.box)) }
}

/// Where a command stands on its request's card, so the card can draw the band under it: from its own edge
/// to edge, however far in the words start (a Mac's and an iPad's start further in than a phone's).
struct RequestBands: PreferenceKey {
    static let defaultValue: [Anchor<CGRect>] = []
    static func reduce(value: inout [Anchor<CGRect>], nextValue: () -> [Anchor<CGRect>]) { value += nextValue() }
}

extension View {
    /// Says it's a command on a request's card.
    func requestBand() -> some View { anchorPreference(key: RequestBands.self, value: .bounds) { [$0] } }

    /// The bands of the commands in what scrolls on a card: drawn there, to go with them, and inside the card's line.
    /// `first` is told where the first one starts.
    func drawsRequestBands(first: @escaping (CGFloat?) -> Void) -> some View {
        backgroundPreferenceValue(RequestBands.self) { bands in
            GeometryReader { place in
                ForEach(Array(bands.map { place[$0] }.enumerated()), id: \.offset) { _, band in RequestBand().frame(height: band.height).offset(y: band.minY) }
                Color.clear.onChange(of: bands.first.map { place[$0].minY }, initial: true) { first($1) }
            }
            .padding(.horizontal, 1)
        }
        .transformPreference(RequestBands.self) { $0 = [] }
    }

    /// The card under what waits on your answer, with the bands of its commands.
    func decisionGround(corner: CGFloat = Corner.card) -> some View {
        backgroundPreferenceValue(RequestBands.self) { bands in
            GeometryReader { card in DecisionGround(corner: corner, bands: bands.map { card[$0] }) }
        }
    }
}

/// By what a request wants: the round "?" that means it's yours to answer. With the filled answer, the only
/// accent on its card.
struct RequestMark: View {
    @Environment(\.theme) private var theme

    var body: some View {
        Image(systemName: Self.symbol).foregroundStyle(theme.request(\.mark)).accessibilityHidden(true)
    }

    static let symbol = "questionmark.circle.fill"
    /// The same, running in with a question's words, for the eyes alone. Its own label says so: one on the whole
    /// text would hide the links in it. A space, as long as the mark is: with none, a link's words are read a letter off.
    @MainActor static func among(_ theme: Theme) -> Text {
        Text(Image(systemName: symbol)).foregroundStyle(theme.request(\.mark)).accessibilityLabel(Text(verbatim: " ")) + Text("  ")
    }
}

/// The room over and under a decision's card in its list.
struct DecisionRoom: Equatable {
    var top: CGFloat = 6
    var bottom: CGFloat = 6
    /// Clear of the pane's edges and the sidebar's line; none where the list has a margin already.
    var side: CGFloat = 16
}

extension EnvironmentValues {
    @Entry var decisionRoom = DecisionRoom()
}

private struct DecisionCard: ViewModifier {
    @Environment(\.theme) private var theme
    @Environment(\.decisionRoom) private var room
    @Environment(\.inboxCards) private var cards

    private var insets: EdgeInsets {
        #if targetEnvironment(macCatalyst)
        EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16)
        #else
        // On the page's margin; among cards that's the section's.
        let side: CGFloat = cards ? 0 : room.side
        return EdgeInsets(top: room.top, leading: side, bottom: room.bottom, trailing: side)
        #endif
    }

    func body(content: Content) -> some View {
        content
            .environment(\.theme, theme.inRequest)
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .decisionGround()
            .listRowBackground(Color.clear)
            .listRowInsets(insets)
            .listRowSeparator(.hidden)
    }
}
