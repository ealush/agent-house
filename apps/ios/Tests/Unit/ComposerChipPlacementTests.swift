#if !SWIFT_PACKAGE && canImport(UIKit)
import Testing
import UIKit
@testable import AgentHubNative

// A chip is laid behind its letters from where the text system says they are. In a long
// message, scrolled, TextKit 2 first places the lines it hasn't laid out from an estimate and
// moves everything under them once it has; + and Send coming in narrow the text. The chips
// stayed where the words had been: a line or more over them, × and all (reported 2026-12-18).
// Then again on a phone, a chip under its name on the box's last line: whatever moves the
// letters, the chips follow them on the next layout pass.

/// The mentions with no chip round their first letter, and where that letter is. Round it: on
/// its line (their middles within a few points) and starting just before it, by the × and the
/// chip's side (about one type size), not anywhere further along.
@MainActor private func stray(_ view: ComposerTextView) -> [String] {
    view.layoutIfNeeded()
    let chips = view.subviews.filter { $0.layer.borderWidth == 1 && !$0.isUserInteractionEnabled }.map(\.frame)
    let size = view.font?.pointSize ?? 17
    return view.mentions.compactMap { mention in
        guard let at = view.position(from: view.beginningOfDocument, offset: mention.range.location + 1) else { return mention.path }
        let letter = view.caretRect(for: at)
        let point = CGPoint(x: letter.minX + 2, y: letter.midY)
        let round = chips.contains { $0.contains(point) && abs($0.midY - letter.midY) <= 4 && $0.minX >= letter.minX - size - 4 }
        return round ? nil : "\(mention.path) at \(point), chips \(chips)"
    }
}

@Test @MainActor func chipsStayUnderTheirWordsInALongScrolledMessage() async throws {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    window.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
    window.rootViewController = UIViewController()
    window.makeKeyAndVisible()
    let view = ComposerTextView()
    view.font = AhType.uiFont(.body)
    view.textContainerInset = UIEdgeInsets(top: 6, left: 40, bottom: 6, right: 44)
    view.frame = CGRect(x: 10, y: 300, width: 373, height: 200)
    window.rootViewController?.view.addSubview(view)
    let long = (0..<14).map { "Line \($0) of a message that wraps more than once in the box, with words 🙂 and more 😀." }.joined(separator: "\n")
    let names = ["video.mov", "video-2.mov", "photo.heic", "photo-2.heic", "photo-3.heic", "photo-4.heic"]
    let text = long + "\nReply or with an emoji.\n\n" + names.map { "@" + $0 }.joined(separator: " ") + " "
    view.text = text
    view.mentions = Mentions.find(text)
    view.styleMentions()
    #expect(view.mentions.count == names.count)
    view.selectedRange = NSRange(location: (text as NSString).length, length: 0)
    view.scrollRangeToVisible(view.selectedRange)
    #expect(stray(view) == [], "laid out at the end")
    try await Task.sleep(for: .milliseconds(300))
    #expect(stray(view) == [], "once the lines over them are laid out")
    view.contentOffset.y = 0
    try await Task.sleep(for: .milliseconds(200))
    view.contentOffset.y = max(0, view.contentSize.height - view.bounds.height)
    #expect(stray(view) == [], "scrolled up and back")
    // + and Send come and go: the text's room at its sides changes, its words don't.
    view.textContainerInset.left = 2
    view.textContainerInset.right = 2
    view.setNeedsLayout()
    #expect(stray(view) == [], "with more room at the sides")
}

/// A box that fits its text, a chip in the middle paragraph.
@MainActor private func box(_ text: String) throws -> (UIWindow, ComposerTextView) {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    window.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
    window.rootViewController = UIViewController()
    window.makeKeyAndVisible()
    let view = ComposerTextView()
    view.font = AhType.uiFont(.body)
    view.textContainerInset = UIEdgeInsets(top: 6, left: 40, bottom: 6, right: 44)
    view.frame = CGRect(x: 10, y: 300, width: 373, height: 300)
    window.rootViewController?.view.addSubview(view)
    view.text = text
    view.mentions = Mentions.find(text)
    view.styleMentions()
    return (window, view)
}

@Test @MainActor func aChipFollowsItsLettersAlongTheLine() async throws {
    let text = "See here @video.mp4 for it\nThe end."
    let (window, view) = try box(text)
    _ = window
    #expect(stray(view) == [], "laid out")
    // The words before it on its line grow wider; nothing else about the box changes.
    view.textStorage.addAttribute(.kern, value: 40, range: NSRange(location: 2, length: 1))
    try await Task.sleep(for: .milliseconds(100))
    #expect(stray(view) == [], "after the words before it moved it along")
}

@Test @MainActor func aChipFollowsItsLettersDownTheBox() async throws {
    let text = "First words\n@video.mp4 then\nThe end."
    let (window, view) = try box(text)
    _ = window
    let ns = text as NSString
    let chipLine = ns.range(of: "@video.mp4 then")
    let lastLine = ns.range(of: "The end.")
    func spaced(_ range: NSRange, _ before: CGFloat) {
        let style = (view.textStorage.attribute(.paragraphStyle, at: range.location, effectiveRange: nil) as? NSParagraphStyle)?.mutableCopy() as? NSMutableParagraphStyle ?? NSMutableParagraphStyle()
        style.paragraphSpacingBefore = before
        view.textStorage.addAttribute(.paragraphStyle, value: style, range: range)
    }
    spaced(lastLine, 12)
    try await Task.sleep(for: .milliseconds(100))
    #expect(stray(view) == [], "laid out")
    let height = view.contentSize.height
    // The room moves from over the last line to over the chip's: the box is as tall as it was,
    // the chip's line 12 points lower.
    spaced(lastLine, 0)
    spaced(chipLine, 12)
    try await Task.sleep(for: .milliseconds(100))
    view.layoutIfNeeded()
    #expect(abs(view.contentSize.height - height) < 0.5, "the box's height changed: \(height) → \(view.contentSize.height)")
    #expect(stray(view) == [], "after the line it's on moved down")
}
#endif
