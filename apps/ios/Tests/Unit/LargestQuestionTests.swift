#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

// Questions at the largest text size, on a phone's width: waiting for you, and answered.
// AH_CARD_SHOTS=<folder> (TEST_RUNNER_AH_CARD_SHOTS from xcodebuild) keeps the pictures.

@MainActor
private func drawn(_ view: some View, _ name: String, size type: DynamicTypeSize = .accessibility5, width: CGFloat = 366) -> CGSize {
    let palette = ThemePalette.dark
    let host = UIHostingController(rootView: view.frame(width: width).environment(\.theme, Theme(palette: palette, followsSystem: false)).environment(\.dynamicTypeSize, type))
    host.safeAreaRegions = []
    let size = host.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude))
    if let folder = ProcessInfo.processInfo.environment["AH_CARD_SHOTS"], let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first {
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = .dark
        window.frame = CGRect(origin: .zero, size: size)
        window.rootViewController = host
        window.backgroundColor = UIColor(Theme(palette: palette, followsSystem: false).surface)
        host.view.backgroundColor = .clear
        window.makeKeyAndVisible()
        host.view.frame = window.bounds
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.3))
        let format = UIGraphicsImageRendererFormat()
        format.scale = 2
        let image = UIGraphicsImageRenderer(size: size, format: format).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
        try? image.pngData()?.write(to: URL(fileURLWithPath: folder).appendingPathComponent("\(name).png"))
        window.isHidden = true
    }
    return size
}

@MainActor
private func waiting(_ questions: [AskDTO.Question], picked: [[Int]]? = nil, typed: String? = nil) -> some View {
    let form = QuestionForm(questions: questions, initial: picked), store = AskFormStore()
    if let typed {
        let model = store.model("typed") { QuestionFormModel(form: form) { _ in true } }
        model.openOther(0)
        model.form.setOther(0, text: typed)
    }
    return QuestionFormView(form: form, progress: nil, keys: AskKeyInput(), takesPress: { true }, chat: { true }, terminal: {}, kept: typed.map { _ in (store, "typed") }) { _ in true }
        .padding(16)
        .background { DecisionGround(corner: Corner.card) }
}

private let stored = AskDTO.Question(question: "Where should sign-in sessions be stored?", header: "Storage", multiSelect: false, options: [
    .init(label: "Postgres", description: "The main database; sessions survive deploys", checked: nil, preview: nil),
    .init(label: "Signed cookies", description: "Nothing stored server-side; can’t revoke one", checked: nil, preview: nil),
])
private let events = AskDTO.Question(question: "Which events should the audit log keep?", header: "Audit log", multiSelect: true, options: [
    .init(label: "Sign-ins", description: "Every successful and failed sign-in", checked: nil, preview: nil),
    .init(label: "Role changes", description: nil, checked: nil, preview: nil),
])

/// A question the agent asked, answered: the step it leaves, open.
@MainActor
private func answered(described: String?) throws -> some View {
    let option: (String) -> JSONValue = { label in .object(["label": .string(label)].merging(described.map { ["description": .string($0)] } ?? [:]) { a, _ in a }) }
    let call = ToolCall(id: "q", name: "AskUserQuestion", args: ["questions": .array([.object(["question": .string(stored.question), "options": .array(["Postgres", "Signed cookies"].map(option))])])])
    let result = ToolResult(callId: "q", text: "", isError: false, data: ["answers": .object([stored.question: .string("Postgres")])], images: nil, truncated: nil)
    return ToolRowView(view: ToolPresentation(call: call, result: result))
}

@MainActor
@Test func anAnsweredQuestionsOptionsReadAtTheLargestTextSize() throws {
    // What an option means stands under its name there: beside it, both broke in the middle of a word.
    let named = drawn(try answered(described: nil), "answered-names")
    let short = drawn(try answered(described: "Fast"), "answered-short")
    let whole = drawn(try answered(described: "The main database; sessions survive deploys"), "answered")
    #expect(short.height > named.height + 60, "a line under each name: \(short.height), \(named.height)")
    #expect([named, short, whole].allSatisfy { $0.width <= 366 })
    // At the usual size they share a line.
    #expect(abs(drawn(try answered(described: "Fast"), "answered-usual", size: .large).height - drawn(try answered(described: nil), "answered-names-usual", size: .large).height) < 1)
}

@MainActor
@Test func aWaitingQuestionIsDrawnAtTheLargestTextSize() {
    #expect(drawn(waiting([stored]), "waiting-one").width <= 366)
    #expect(drawn(waiting([stored], typed: "In Redis"), "waiting-typed").width <= 366)
    #expect(drawn(waiting([stored, events], picked: [[0], [0]]), "waiting-form").width <= 366)
    #expect(drawn(waiting([stored, events], picked: [[0], [0]]), "waiting-form-usual", size: .large).width <= 366)
    #expect(drawn(waiting([stored], typed: "In Redis"), "waiting-typed-usual", size: .large).width <= 366)
}

/// An answer kept room for a key no phone has, which grew with the text: "commands" broke before its "s".
@MainActor
@Test func anAnswersWordsAreWholeAtTheLargestTextSize() {
    let row = { (label: String, key: String?) in ScreenChoiceRow(label: label, description: nil, key: key, primary: false, sending: false) }
    // As wide as an answer's words may be on a phone: 402 less the card's margin, its padding and the button's, both sides.
    let one = drawn(row("a", nil), "answer-letter", width: 306).height
    #expect(abs(drawn(row("commands", nil), "answer-word", width: 306).height - one) < 1)
    // A key still has its square.
    #expect(drawn(row("a", "2"), "answer-key", width: 306).height >= one)
}

/// A request that isn't the open one kept its time beside its name: "Rotate" broke before its "e".
@MainActor
@Test(.enabled(if: !MacCheck.on)) func aWaitingRequestsNameIsWholeAtTheLargestTextSize() {
    let row = { (title: String) in
        NeedsYouRow(title: title, line: "Asks", since: Date.now.timeIntervalSince1970 - 780, open: {}) { AgentMark(agent: "claude", size: InboxView.rowMark) }
    }
    // As wide as a phone's card leaves it.
    #expect(abs(drawn(row("Rotate"), "waiting-row", width: 338).height - drawn(row("R"), "waiting-row-letter", width: 338).height) < 1)
    // At the usual size the time stays at the line's end, and the row as tall as it was.
    #expect(drawn(row("Rotate"), "waiting-row-usual", size: .large, width: 338).height == InboxView.waitingRow)
}

/// "./keys/rotate.sh" was held together where no line has room for it: it broke inside "rotate", not after a slash.
@MainActor
@Test(.enabled(if: !MacCheck.on)) func aWaitingRequestsPathBreaksAfterASlashAtTheLargestTextSize() throws {
    let row = { (line: String, size: DynamicTypeSize) throws -> Data in
        let words = NeedsYouRow(title: "Rotate", line: line, open: {}) { Color.clear.frame(width: InboxView.rowMark, height: InboxView.rowMark) }
        let renderer = ImageRenderer(content: words.environment(\.dynamicTypeSize, size).frame(width: 338))
        return try #require(renderer.uiImage?.pngData())
    }
    // Broken by hand where it should break by itself.
    #expect(try row("Wants to run ./keys/rotate.sh", .accessibility5) == row("Wants to\u{2028}run ./keys/\u{2028}rotate.sh", .accessibility5))
}

/// A list first offers a card little height, and an answer took it: "Stop Here" hung out of its button.
@MainActor
@Test func anAnswerIsAsTallAsItsWordsHoweverLittleItsOffered() {
    let button = Button("Stop Here") {}.buttonStyle(AnswerStyle(centered: true)).environment(\.theme, Theme(palette: .light, followsSystem: false))
    let offered = { (type: DynamicTypeSize, height: CGFloat) in
        UIHostingController(rootView: button.environment(\.dynamicTypeSize, type)).sizeThatFits(in: CGSize(width: 338, height: height)).height
    }
    #expect(offered(.accessibility5, AnswerLayout.height) == offered(.accessibility5, 1000))
    #expect(offered(.accessibility5, AnswerLayout.height) > AnswerLayout.height + 20)
    #expect(offered(.large, AnswerLayout.height) == AnswerLayout.height)
}

/// Its hint was cut after "Or in your o…", in a field lower than the answers over it.
@MainActor
@Test func aFieldsHintIsWholeAtTheLargestTextSize() {
    let height = { (hint: String, type: DynamicTypeSize, offered: CGFloat) in
        let field = AnswerField(hint: hint, empty: true, focus: {}) { TextField("Your answer", text: .constant(""), prompt: Text(verbatim: ""), axis: .vertical).lineLimit(1...4) }
            .font(.ah(.body)).environment(\.theme, Theme(palette: .light, followsSystem: false)).environment(\.dynamicTypeSize, type)
        return UIHostingController(rootView: field).sizeThatFits(in: CGSize(width: 338, height: offered)).height
    }
    let line = height("Or", .accessibility5, 1000)
    #expect(line > AnswerLayout.height + 20)
    #expect(height("Or in your own words", .accessibility5, 1000) > line * 1.5, "on lines of its own")
    #expect(height("Or in your own words", .accessibility5, AnswerLayout.height) == height("Or in your own words", .accessibility5, 1000))
    // As high as an answer at the usual size.
    #expect(height("Or in your own words", .large, AnswerLayout.height) == AnswerLayout.height)
}
#endif
