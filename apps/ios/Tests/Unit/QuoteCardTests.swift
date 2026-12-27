#if !SWIFT_PACKAGE && canImport(UIKit)
import Testing
import UIKit
@testable import AgentHubNative

// A quote in the box is one character of its text, its card drawn over it. What the text system
// does by itself (Undo, an input method's unfinished word, Cut) has to keep the two together.

private let mark = String(QuotedMessage.mark)

@MainActor private func box(_ drawing: String, _ quotes: String...) throws -> (ComposerTextView, UIWindow) {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    window.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
    window.rootViewController = UIViewController()
    window.makeKeyAndVisible()
    let view = ComposerTextView()
    view.font = AhType.uiFont(.body)
    view.textContainerInset = UIEdgeInsets(top: 6, left: 40, bottom: 6, right: 44)
    view.frame = CGRect(x: 10, y: 100, width: 373, height: 500)
    window.rootViewController?.view.addSubview(view)
    view.fill(drawing.replacingOccurrences(of: "¶", with: mark), quotes: snippets(quotes), caret: nil)
    view.becomeFirstResponder()
    view.layoutIfNeeded()
    return (view, window)
}

private func snippets(_ bodies: [String]) -> [ComposerModel.Snippet] {
    bodies.enumerated().map { ComposerModel.Snippet(id: $0.offset, kind: .quote, body: $0.element) }
}

/// The text with `¶` for each quote, then the quotes' own words.
@MainActor private func shown(_ view: ComposerTextView) -> String {
    ([view.written.text.replacingOccurrences(of: mark, with: "¶")] + view.written.quotes.map(\.body)).joined(separator: "|")
}

@MainActor private func cards(_ view: ComposerTextView) -> [CGRect] {
    view.setNeedsLayout()
    view.layoutIfNeeded()
    return view.subviews.compactMap { $0 as? QuoteCard }.map(\.frame).sorted { $0.minY < $1.minY }
}

@MainActor private func line(_ view: ComposerTextView, at offset: Int) throws -> CGRect {
    view.caretRect(for: try #require(view.position(from: view.beginningOfDocument, offset: offset)))
}

@Test @MainActor func aQuotesCardStandsBetweenTheLinesRoundIt() throws {
    let long = String(repeating: "A paragraph that wraps and wraps. ", count: 12)
    let (view, window) = try box("Over\n¶\nBetween\n¶\nUnder", "Short.", long)
    defer { window.isHidden = true }
    let cards = cards(view)
    try #require(cards.count == 2)
    // "Over" 0…4, the mark 5, "Between" 7…14, the mark 15, "Under" 17.
    #expect(try line(view, at: 0).maxY <= cards[0].minY + 1 && cards[0].maxY <= line(view, at: 7).minY + 1, "\(cards)")
    #expect(try line(view, at: 7).maxY <= cards[1].minY + 1 && cards[1].maxY <= line(view, at: 17).minY + 1, "\(cards)")
    #expect(cards[1].height > cards[0].height && cards[1].height < 100, "a long one shows its first lines: \(cards)")
    #expect(cards.allSatisfy { $0.minX >= 40 && $0.maxX <= 373 - 44 + 1 }, "between + and Send: \(cards)")
}

@Test @MainActor func undoTakesAQuoteAwayAndBringsItBack() async throws {
    let (view, window) = try box("Words.")
    defer { window.isHidden = true }
    view.selectedRange = NSRange(location: 3, length: 0)
    view.fill("Words.\n\(mark)\n", quotes: snippets(["q"]), caret: 9)
    #expect(shown(view) == "Words.\n¶\n|q")
    let undo = try #require(view.undoManager)
    try #require(undo.canUndo, "putting a quote in is a step to undo")
    undo.undo()
    try await Task.sleep(for: .milliseconds(50))
    #expect(shown(view) == "Words." && view.selectedRange == NSRange(location: 3, length: 0))
    undo.redo()
    try await Task.sleep(for: .milliseconds(50))
    #expect(shown(view) == "Words.\n¶\n|q" && cards(view).count == 1)
    #expect(view.selectedRange == NSRange(location: 9, length: 0))
}

@Test @MainActor func undoBringsBackAQuoteTakenOut() async throws {
    let (view, window) = try box("One\n¶\nTwo", "q")
    defer { window.isHidden = true }
    #expect(view.undoManager?.canUndo == false, "a draft that opened isn't a step to undo")
    view.selectedRange = NSRange(location: 9, length: 0)
    view.fill("One\nTwo", quotes: [], caret: 3)
    #expect(shown(view) == "One\nTwo" && cards(view).isEmpty)
    try #require(view.undoManager).undo()
    try await Task.sleep(for: .milliseconds(50))
    #expect(shown(view) == "One\n¶\nTwo|q")
    #expect(view.selectedRange == NSRange(location: 9, length: 0), "the quote isn't left selected, for the next letter to replace")
}

@Test @MainActor func whatIsTypedBesideAQuoteGoesOnALineOfItsOwn() throws {
    let (view, window) = try box("¶\nBelow", "q")
    defer { window.isHidden = true }
    view.selectedRange = NSRange(location: 1, length: 0)
    view.insertText("after")
    view.partQuotes()
    #expect(shown(view) == "¶\nafter\nBelow|q" && view.selectedRange.location == 7)
    view.selectedRange = NSRange(location: 0, length: 0)
    view.insertText("over")
    view.partQuotes()
    #expect(shown(view) == "over\n¶\nafter\nBelow|q" && view.selectedRange.location == 4)
}

@Test @MainActor func anInputMethodsUnfinishedWordLeavesTheQuoteAlone() throws {
    let (view, window) = try box("¶\n", "q")
    defer { window.isHidden = true }
    view.selectedRange = NSRange(location: 2, length: 0)
    for part in ["に", "にほ", "にほん"] { view.setMarkedText(part, selectedRange: NSRange(location: (part as NSString).length, length: 0)) }
    #expect(shown(view) == "¶\nにほん|q" && view.markedTextRange != nil)
    view.setMarkedText("日本", selectedRange: NSRange(location: 2, length: 0))
    view.unmarkText()
    #expect(shown(view) == "¶\n日本|q" && cards(view).count == 1)
}

@Test @MainActor func backspaceMarksThenRemoves() throws {
    let (view, window) = try box("One\n¶\n", "q")
    defer { window.isHidden = true }
    var removed: [Int] = []
    view.removeQuote = { removed.append($0) }
    view.selectedRange = NSRange(location: 6, length: 0)
    view.deleteBackward()
    #expect(removed.isEmpty && shown(view) == "One\n¶\n|q")
    view.deleteBackward()
    #expect(removed == [0])
}
#endif
