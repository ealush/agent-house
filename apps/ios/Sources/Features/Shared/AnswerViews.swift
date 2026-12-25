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

/// An answer you press. Its words start 16 points in, or stand in the middle of one that hugs them.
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
    let focus: () -> Void
    @ViewBuilder let field: Field

    var body: some View {
        field
            .textFieldStyle(.plain)
            .padding(.horizontal, AnswerLayout.side)
            .padding(.vertical, AnswerLayout.air)
            .frame(maxWidth: .infinity, minHeight: AnswerLayout.height, alignment: .leading)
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
    /// so large that none holds it, and it would break inside a word instead of after a slash.
    ///
    /// `breaksWords`: a word wider than its line may break at a hyphen that isn't in it. Only for a question's own words:
    /// never where something is run, allowed or edited, nor where the words can be selected and copied.
    @MainActor static func text(_ words: String, _ theme: Theme, on place: AnswerTones.Place = .card, film: Color? = nil, style: Font.TextStyle = .body, limit: Int? = nil, oneLine: Bool = false, keepsPaths: Bool = true, breaksWords: Bool = false) -> Text {
        // A word wider than its line breaks where its language breaks it.
        let large = UITraitCollection.current.preferredContentSizeCategory.isAccessibilityCategory
        var hyphens = false
        var out = AttributedString()
        var after = false
        for span in AskParts.codeSpans(words, limit: limit) {
            if !out.characters.isEmpty, span.block || after { out += AttributedString(oneLine ? " " : "\n") }
            after = span.block
            let words = oneLine ? span.words.replacingOccurrences(of: "\n", with: " ") : span.words
            let kept = keepsPaths ? AskParts.keepingPaths(words) : words
            let shown = breaksWords && !span.code ? Hyphens.soft(kept, large: large) : kept
            if shown != kept { hyphens = true }
            #if DEBUG
            drawn?.append((words, shown))
            #endif
            var part = AttributedString(shown)
            if span.code {
                part.font = .ahMono(style)
                part.backgroundColor = film ?? theme.codeFilm(on: place)
            }
            out += part
        }
        return hyphens ? Text(out).accessibilityLabel(Text(spoken(words))) : Text(out)
    }
}
