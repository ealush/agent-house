#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

/// A question you answered draws `code` as it did while it waited: in its words, its options, what they
/// mean and your answer. With the ticks drawn, each of these would be as long as the same words in
/// another pair of marks. AH_CARD_SHOTS=<folder> keeps a picture.
@MainActor
@Test func anAnsweredQuestionDrawsCodeWithoutItsTicks() throws {
    func step(_ question: String, _ choice: String, _ means: String, _ answer: String) -> some View {
        let call = ToolCall(id: "q", name: "AskUserQuestion", args: ["questions": .array([.object(["question": .string(question), "options": .array([.object(["label": .string(choice), "description": .string(means)])])])])])
        let result = ToolResult(callId: "q", text: "", isError: false, data: ["answers": .object([question: .string(answer)])], images: nil, truncated: nil)
        return ToolRowView(view: ToolPresentation(call: call, result: result))
    }
    func height(_ view: some View) -> CGFloat {
        UIHostingController(rootView: view.environment(\.dynamicTypeSize, .large)).sizeThatFits(in: CGSize(width: 366, height: CGFloat.greatestFiniteMagnitude)).height
    }
    let ticks = Array(repeating: "`i`", count: 60).joined(separator: " "), marks = ticks.replacingOccurrences(of: "`", with: "´")
    #expect(height(step(ticks, "A", "B", "C")) < height(step(marks, "A", "B", "C")), "the question")
    #expect(height(step("Q", ticks, "B", "C")) < height(step("Q", marks, "B", "C")), "an option")
    #expect(height(step("Q", "A", ticks, "C")) < height(step("Q", "A", marks, "C")), "what it means")
    #expect(height(step("Q", "A", "B", ticks)) < height(step("Q", "A", "B", marks)), "your answer")

    guard let folder = ProcessInfo.processInfo.environment["AH_CARD_SHOTS"] else { return }
    for (name, palette) in [("dark", ThemePalette.dark), ("light", .light)] {
        let theme = Theme(palette: palette, followsSystem: false)
        let view = step("Where should `SessionStore` keep them?", "In `sessions.json`", "One file, read by `loadAll()`", "In `sessions.json`").padding(12).frame(width: 390, alignment: .leading).background(theme.surface).environment(\.theme, theme)
        let renderer = ImageRenderer(content: view.environment(\.colorScheme, palette.isDark ? .dark : .light))
        renderer.scale = 3
        try #require(renderer.uiImage?.pngData()).write(to: URL(fileURLWithPath: folder).appendingPathComponent("answered-code-\(name).png"))
    }
}
#endif
