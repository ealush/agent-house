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

/// Beside a long "Failed after 3h 17m" the summary gave up nothing, and "Ran a command" broke over two lines.
/// Seen as drawn: two short lines are no higher than the row is anyway.
@MainActor
@Test(arguments: [false, true], [320.0, 366.0, 700.0]) func aStepsNameStaysOnItsLineBesideHowItWent(_ failed: Bool, _ width: Double) throws {
    let call = ToolCall(id: "c", name: "Bash", args: ["command": .string("./keys/rotate.sh"), "description": .string("Rotate the API signing keys and revoke the old ones")])
    var result = ToolResult(callId: "c", text: "", isError: failed, data: nil, images: nil, truncated: nil)
    result.ms = 11_820_000
    let view = ToolPresentation(call: call, result: result)
    #expect(!failed || view.state == "Failed after 3h 17m")
    let renderer = ImageRenderer(content: ToolRowView(view: view).environment(\.dynamicTypeSize, .large).frame(width: CGFloat(width)).background(.white))
    renderer.scale = 2
    let image = try #require(renderer.cgImage)
    // AH_CARD_SHOTS=<folder> (TEST_RUNNER_AH_CARD_SHOTS from xcodebuild) keeps the pictures.
    if let folder = ProcessInfo.processInfo.environment["AH_CARD_SHOTS"] {
        try? UIImage(cgImage: image).pngData()?.write(to: URL(fileURLWithPath: folder).appendingPathComponent("step-\(failed ? "failed" : "done")-\(Int(width)).png"))
    }
    var grey = [UInt8](repeating: 255, count: image.width * image.height)
    let context = try #require(CGContext(data: &grey, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue))
    context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    // Where the name starts, past the mark: 30 to 60 points in.
    let inked = (0..<image.height).filter { y in (60..<120).contains { x in grey[y * image.width + x] < 200 } }
    let top = try #require(inked.first), foot = try #require(inked.last)
    let line = Int(UIFont.preferredFont(forTextStyle: .footnote, compatibleWith: UITraitCollection(preferredContentSizeCategory: .large)).lineHeight * 2)
    #expect(foot - top < line, "ink from \(top) to \(foot), a line is \(line)")
}

/// A job due again whose last run failed says so, on the Mac's row as on the others.
@MainActor
@Test func aJobsRowSaysItsLastRunFailed() throws {
    let job = { (last: String) in
        try JSONDecoder().decode(JobDTO.self, from: Data(#"{"id":"jb-1","name":"Morning triage","state":"scheduled","action":{"kind":"launch","agent":"claude","prompt":"x"},"trigger":{"kind":"file","path":"/x"},"policy":{},"nextRunAt":1794990000,"runCount":1,"createdAt":1,"updatedAt":1,"lastRun":{"id":"jr-1","jobId":"jb-1","seq":1,"state":"\#(last)","triggeredBy":"schedule","scheduledFor":1,"attempt":1,"delivery":{},"outcome":{},"createdAt":1}}"#.utf8))
    }
    let red = { (last: String) throws -> Int in
        let row = JobRow(job: try job(last), jobs: [], presets: [], machines: []).environment(\.theme, Theme(palette: .light, followsSystem: false))
        let renderer = ImageRenderer(content: row.padding(12).frame(width: 700).background(.white))
        renderer.scale = 2
        let image = try #require(renderer.cgImage)
        if let folder = ProcessInfo.processInfo.environment["AH_CARD_SHOTS"] {
            try? UIImage(cgImage: image).pngData()?.write(to: URL(fileURLWithPath: folder).appendingPathComponent("job-\(MacCheck.on ? "mac" : "touch")-\(last).png"))
        }
        var pixels = [UInt8](repeating: 255, count: image.width * image.height * 4)
        let context = try #require(CGContext(data: &pixels, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        return stride(from: 0, to: pixels.count, by: 4).count { at in
            let r = Int(pixels[at]), g = Int(pixels[at + 1]), b = Int(pixels[at + 2])
            return r > 150 && r - g > 80 && r - b > 80
        }
    }
    #expect(try red("succeeded") == 0)
    #expect(try red("failed") > 100)
}
#endif
