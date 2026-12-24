#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

/// A failed step at the largest text size: what it was, its summary and how it went, a line or two
/// each. Side by side, "Failed after 2s" left its name a letter's width, on a line for every letter.
@MainActor
@Test func aFailedStepHasRoomForItsNameAtTheLargestTextSize() {
    let call = ToolCall(id: "c", name: "Bash", args: ["command": .string("./keys/rotate.sh"), "description": .string("Rotate the API signing keys")])
    var result = ToolResult(callId: "c", text: "", isError: true, data: nil, images: nil, truncated: nil)
    result.ms = 68_000
    let view = ToolPresentation(call: call, result: result)
    #expect(view.state?.hasPrefix("Failed") == true)
    let host = UIHostingController(rootView: ToolRowView(view: view).environment(\.dynamicTypeSize, .accessibility5))
    let size = host.sizeThatFits(in: CGSize(width: 366, height: CGFloat.greatestFiniteMagnitude))
    let line = UIFont.preferredFont(forTextStyle: .footnote, compatibleWith: UITraitCollection(preferredContentSizeCategory: .accessibilityExtraExtraExtraLarge)).lineHeight
    #expect(size.width <= 366)
    #expect(size.height < line * 5.5, "\(size.height) high, lines of \(line)")
}
#endif
