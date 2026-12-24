#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

/// How tall a block is on a card as wide as a phone's.
@MainActor private func height(_ code: String, whole: Bool = true, size: DynamicTypeSize = .large) -> CGFloat {
    let block = CodeBlockView(code: code, tone: .command, whole: whole)
        .environment(\.theme, Theme(palette: .light, followsSystem: false))
        .environment(\.dynamicTypeSize, size)
    let host = UIHostingController(rootView: block)
    host.safeAreaRegions = []
    return host.sizeThatFits(in: CGSize(width: 330, height: CGFloat.greatestFiniteMagnitude)).height
}

private func lines(_ count: Int) -> String { (1...count).map { "step \($0)" }.joined(separator: "\n") }

@MainActor @Test(arguments: [DynamicTypeSize.large, .accessibility5]) func aLongCommandWrapsRatherThanRunOffTheCard(size: DynamicTypeSize) {
    let words = "$ ./rotate.sh --host staging --host production && rm -rf ./old"
    let path = "$ /srv/" + String(repeating: "keys", count: 14)
    let one = height("$ ls", size: size)
    #expect(height(words, whole: false, size: size) == one, "any other code still scrolls")
    #expect(height(words, size: size) > one)
    #expect(height(path, size: size) > one, "inside a long word too")
}

@MainActor @Test(arguments: [DynamicTypeSize.large, .accessibility5]) func aCommandPastEightLinesSaysThereIsMore(size: DynamicTypeSize) {
    let eight = height(lines(8), size: size), nine = height(lines(9), size: size)
    #expect(eight > height(lines(7), size: size), "eight lines are all there")
    // Eight lines and the button that shows the rest, however many there are.
    #expect(nine >= eight + (MacCheck.on ? 28 : 44))
    #expect(abs(height(lines(40), size: size) - nine) < 1)
    // Long lines count as the lines they take.
    #expect(abs(height(String(repeating: "word ", count: 400), size: size) - nine) < 1)
}
#endif
