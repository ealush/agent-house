import SwiftUI

// An answer to a request, the same wherever one is asked (a question, a permission, a plan, a job's
// go-ahead, an agent's choices): a button with a ground of its own and an edge you can see.

extension EnvironmentValues {
    /// What the answers stand on: a request's card, unless said.
    @Entry var answersStandOn: AnswerTones.Place = .card
}

/// A capsule while an answer is one line, a corner once it wraps or has a description: read off its
/// height, so it follows the words at any text size. A Mac's keeps its buttons' corner.
struct AnswerShape: InsettableShape {
    /// The tallest an answer of one line gets.
    let line: CGFloat
    var inset: CGFloat = 0

    func path(in rect: CGRect) -> Path {
        let corner = MacCheck.on ? Corner.button : rect.height <= line ? rect.height / 2 : Corner.answer
        let inner = rect.insetBy(dx: inset, dy: inset)
        return RoundedRectangle(cornerRadius: max(0, min(corner - inset, inner.height / 2)), style: .continuous).path(in: inner)
    }

    func inset(by amount: CGFloat) -> AnswerShape { AnswerShape(line: line, inset: inset + amount) }
}

/// An answer's room and its place among the others.
@MainActor
enum AnswerLayout {
    /// Between two of them: one group.
    static let apart: CGFloat = 8
    /// Across a phone's card; on anything wider a column, so none is a bar from edge to edge. A request's answers
    /// fill it alike, the filled one too, and two beside each other share it evenly.
    static let column: CGFloat = 480
    static let side: CGFloat = MacCheck.on ? 14 : 16
    static let air: CGFloat = MacCheck.on ? 6 : 12
    static let height: CGFloat = InboxView.answerRow
    /// The words' own height where a description is under them: 48 with the air, under a pointer too.
    static func words(described: Bool) -> CGFloat? { described ? 48 - air * 2 : nil }
}

/// What lies under an answer's words, and round them.
struct AnswerGround: ViewModifier {
    /// `field`: your own words, on the card's own ground. `waiting`: what sends the answers, until
    /// there is one; grey, never a dim pink.
    enum Look { case plain, filled, picked, field, waiting }
    var look: Look = .plain
    var pressed = false
    /// The keyboard is on it: a ring 2 points thick in the text's color, 2 clear of it.
    var ring = false
    @Environment(\.theme) private var theme
    @Environment(\.answersStandOn) private var place
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.isEnabled) private var enabled
    @ScaledMetric(relativeTo: .body) private var words: CGFloat = 21
    @State private var pointed = false

    /// One line and its air, or an answer's least height; half a line more is still one line.
    private var shape: AnswerShape { AnswerShape(line: max(AnswerLayout.height, words * 1.5 + AnswerLayout.air * 2)) }

    func body(content: Content) -> some View {
        let shape = shape
        let hovered = pointed && enabled
        let edge: KeyPath<AnswerTones, String> = look == .picked ? \.picked : contrast == .increased ? \.strong : \.edge
        content
            .background {
                if look == .filled {
                    shape.fill(pressed ? theme.answer(\.filledPressed) : theme.answer(hovered ? \.filledHovered : \.filled))
                        .overlay(shape.strokeBorder(theme.answer(\.filledEdge, on: place), lineWidth: 1))
                } else if look == .waiting {
                    shape.fill(theme.text.opacity(0.08))
                } else {
                    shape.fill(theme.answer(look == .field ? \.under : pressed ? \.pressed : hovered ? \.hovered : \.ground, on: place))
                        .overlay(shape.strokeBorder(theme.answer(edge, on: place), lineWidth: look == .picked ? 2 : 1))
                }
            }
            .overlay {
                if ring { shape.inset(by: -4).strokeBorder(theme.text, lineWidth: 2).allowsHitTesting(false) }
            }
            .contentShape(shape)
            // A Mac's pointer changes the ground, not a film over the words; an iPad's is the system's own.
            #if targetEnvironment(macCatalyst)
            .onHover { pointed = $0 }
            #else
            .ahHover(shape)
            #endif
    }
}

extension View {
    /// One of the answers to a request: how it's drawn, and that it takes no tap while it's on the move.
    func answer(look: AnswerGround.Look = .plain, ring: Bool = false, centered: Bool = false) -> some View {
        buttonStyle(AnswerStyle(look: look, ring: ring, centered: centered)).takesSteadyTaps()
    }
}

/// An answer you press, as drawn. Its words start 16 points in, or stand in the middle of one that hugs them.
/// On a request use `.answer(…)`: without it, it takes a tap while it's on the move.
struct AnswerStyle: ButtonStyle {
    var look: AnswerGround.Look = .plain
    var ring = false
    /// Two side by side, or one as wide as its word: nothing to line up with.
    var centered = false

    func makeBody(configuration: Configuration) -> some View {
        AnswerFace(look: look, ring: ring, centered: centered, configuration: configuration)
    }
}

private struct AnswerFace: View {
    let look: AnswerGround.Look
    let ring: Bool
    let centered: Bool
    let configuration: ButtonStyleConfiguration
    @Environment(\.theme) private var theme

    var body: some View {
        configuration.label
            .multilineTextAlignment(centered ? .center : .leading)
            .foregroundStyle(look == .filled ? theme.accentInk : look == .waiting ? theme.answer(\.quiet) : theme.text)
            .padding(.horizontal, AnswerLayout.side)
            .padding(.vertical, AnswerLayout.air)
            .frame(minWidth: centered ? 64 : nil, minHeight: AnswerLayout.height, alignment: centered ? .center : .leading)
            // As tall as its words, however little it's offered: at the largest text a "p" hung out of its button.
            .fixedSize(horizontal: false, vertical: true)
            .modifier(AnswerGround(look: look, pressed: configuration.isPressed, ring: ring))
    }
}

/// Your own words as an answer: the others' height, corner and edge. A tap anywhere on it types.
struct AnswerField<Field: View>: View {
    /// What stands in it while it's empty. Drawn here, not as the field's prompt: that has one line, and was cut
    /// at the largest text. The field says what it's for itself (`accessibilityLabel`).
    let hint: String
    let empty: Bool
    let focus: () -> Void
    @ViewBuilder let field: Field
    @Environment(\.theme) private var theme

    var body: some View {
        ZStack(alignment: .topLeading) {
            if empty { Text(hint).foregroundStyle(theme.answer(\.hint)).allowsHitTesting(false).accessibilityHidden(true) }
            field.textFieldStyle(.plain)
        }
        .padding(.horizontal, AnswerLayout.side)
        .padding(.vertical, AnswerLayout.air)
        .frame(maxWidth: .infinity, minHeight: AnswerLayout.height, alignment: .leading)
        // As tall as its words, however little it's offered, as the answers are.
        .fixedSize(horizontal: false, vertical: true)
        .modifier(AnswerGround(look: .field))
        .onTapGesture(perform: focus)
    }
}

/// What an agent wrote in a question or an answer: its `code` drawn as code, never with the ticks.
/// Nothing else in it is read as Markdown: "*.ts" is a pattern here, not emphasis.
struct AskWords {
    /// The words alone, as they're read out.
    static func spoken(_ words: String) -> String {
        AskParts.codeSpans(words).map(\.words).joined()
    }

    #if DEBUG
    /// Each stretch of words as it was written and as it's drawn, while a test asks (it holds whose may differ).
    @MainActor static var drawn: [(written: String, shown: String)]?
    #endif

    /// `style`: the size of the words around it, which the caller sets. `film`: behind `code`, where
    /// it isn't the card's (on the filled answer). A block of code stands on lines of its own; `oneLine`:
    /// in a row that has only one, among the words. `keepsPaths`: a path stays on one line; not where the text is
    /// so large that none holds it, and it would break inside a word instead of after a slash. `links`: its
    /// addresses open; not in a row or an answer, whose own tap does something else.
    ///
    /// `breaksWords`: a word wider than its line may break at a hyphen that isn't in it. Only for a question's own words:
    /// never where something is run, allowed or edited, nor where the words can be selected and copied. Not in one with an
    /// address either: what's read out would be a label over the whole text, and VoiceOver would lose the link.
    @MainActor static func text(_ words: String, _ theme: Theme, on place: AnswerTones.Place = .card, film: Color? = nil, style: Font.TextStyle = .body, limit: Int? = nil, oneLine: Bool = false, keepsPaths: Bool = true, links: Bool = false, breaksWords: Bool = false) -> Text {
        let spans = AskParts.codeSpans(words, limit: limit)
        let breaks = breaksWords && !(links && spans.contains { !$0.code && WordLinks.pieces($0.words).contains { $0.url != nil } })
        // A word wider than its line breaks where its language breaks it.
        let large = UITraitCollection.current.preferredContentSizeCategory.isAccessibilityCategory
        var hyphens = false
        var out = AttributedString()
        var after = false
        for span in spans {
            if !out.characters.isEmpty, span.block || after { out += AttributedString(oneLine ? " " : "\n") }
            after = span.block
            let words = oneLine ? span.words.replacingOccurrences(of: "\n", with: " ") : span.words
            let kept = keepsPaths ? AskParts.keepingPaths(words) : words
            let shown = breaks && !span.code ? Hyphens.soft(kept, large: large) : kept
            if shown != kept { hyphens = true }
            #if DEBUG
            drawn?.append((words, shown))
            #endif
            var part = links && !span.code && shown == kept ? linked(words, tint: theme.link) { keepsPaths ? AskParts.keepingPaths($0) : $0 } : AttributedString(shown)
            if span.code {
                part.font = .ahMono(style)
                part.backgroundColor = film ?? theme.codeFilm(on: place)
            }
            out += part
        }
        return hyphens ? Text(out).accessibilityLabel(Text(spoken(words))) : Text(out)
    }

    /// Words with their addresses to tap (`WordLinks`), the rest as `plain` has it. An address may break over
    /// lines: it's never cut there.
    static func linked(_ words: String, tint: Color, plain: (String) -> String = { $0 }) -> AttributedString {
        // Among Hebrew or Arabic words an address still reads from its host on.
        let apart = words.unicodeScalars.contains { Bidi.strong($0) == .rightToLeft }
        return WordLinks.pieces(words).reduce(into: AttributedString()) { out, piece in
            guard let url = piece.url else { out += AttributedString(plain(piece.words)); return }
            var link = AttributedString(apart ? Bidi.leftToRightIsolate + piece.words + Bidi.popIsolate : piece.words)
            link.link = url
            link.foregroundColor = tint
            link.underlineStyle = .single
            out += link
        }
    }
}
