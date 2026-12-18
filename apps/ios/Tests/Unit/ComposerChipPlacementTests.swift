#if !SWIFT_PACKAGE && canImport(UIKit)
import Testing
import UIKit
@testable import AgentHubNative

// A chip is laid behind its letters from where the text system says they are. In a long
// message, scrolled, TextKit 2 first places the lines it hasn't laid out from an estimate and
// moves everything under them once it has; + and Send coming in narrow the text. The chips
// stayed where the words had been: a line or more over them, × and all (reported 2026-12-18).

/// The mentions whose first letter has no chip under it, and where that letter is.
@MainActor private func stray(_ view: ComposerTextView) -> [String] {
    view.layoutIfNeeded()
    let chips = view.subviews.filter { $0.layer.borderWidth == 1 && !$0.isUserInteractionEnabled }.map(\.frame)
    return view.mentions.compactMap { mention in
        guard let at = view.position(from: view.beginningOfDocument, offset: mention.range.location + 1) else { return mention.path }
        let letter = view.caretRect(for: at)
        let point = CGPoint(x: letter.minX + 2, y: letter.midY)
        return chips.contains { $0.contains(point) } ? nil : "\(mention.path) at \(point), chips \(chips)"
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
#endif
