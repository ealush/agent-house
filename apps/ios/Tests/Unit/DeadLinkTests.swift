#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

/// What's drawn in a review's box: a link that leads nowhere is its words there, and a link anywhere else.
@MainActor
@Test func aReviewsBoxDrawsNoDeadLinks() async throws {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let words = "[site](https://example.com/a) [list](mailto:list@example.com) [guide](docs/guide.md) [below](#checked) [notes](/srv/orbit/notes.md)"
    func texts(_ view: UIView) -> [UITextView] { (view as? UITextView).map { [$0] } ?? view.subviews.flatMap(texts) }
    func links(_ view: some View, files: HostFiles? = nil) async throws -> [String] {
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: view.environment(\.hostFiles, files).environment(\.textMenu, TextMenu { _ in [] }))
        window.isHidden = false
        defer { window.isHidden = true }
        for _ in 0..<100 where texts(window).allSatisfy({ $0.attributedText.length == 0 }) {
            window.layoutIfNeeded()
            try await Task.sleep(for: .milliseconds(20))
        }
        let drawn = try #require(texts(window).first { $0.attributedText.length > 0 }?.attributedText)
        #expect(drawn.string.withoutLinkMarks == "site list guide below notes")
        var found: [String] = []
        drawn.enumerateAttribute(.link, in: NSRange(location: 0, length: drawn.length)) { value, range, _ in
            if value != nil { found.append(drawn.attributedSubstring(from: range).string.withoutLinkMarks) }
        }
        return found
    }
    #expect(try await links(MarkdownView(words).modifier(ReviewBox())) == ["site", "list"])
    #expect(try await links(MarkdownView(words)) == ["site", "list", "guide", "below", "notes"])
    // Where a file opens, a link to one is a link.
    let opens = HostFiles(load: { _ in nil }, open: { _ in })
    #expect(try await links(MarkdownView(words).modifier(ReviewBox()), files: opens) == ["site", "list", "notes"])
}
#endif
