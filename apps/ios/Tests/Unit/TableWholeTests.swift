#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

/// A stacked table's cells are there to their last word at every text size: two tables that differ in that word
/// alone don't look the same, as they did where a cell ended in an ellipsis.
@MainActor
@Test(.enabled(if: !MacCheck.on)) func aStackedCellIsNeverCut() async throws {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let theme = Theme(palette: .light, followsSystem: false).forReading
    func drawn(_ rows: String, _ size: DynamicTypeSize, asRow: Bool) async throws -> Data {
        let table = MarkdownView("| Where | What it says | What to do about it |\n|---|---|---|\n" + rows).environment(\.theme, theme).environment(\.dynamicTypeSize, size).padding(16)
        // As a conversation's row, as tall as it is; and in a height that's set.
        let view = asRow ? AnyView(table.fixedSize(horizontal: false, vertical: true)) : AnyView(table)
        let frame = CGSize(width: 390, height: 1400)
        let host = UIHostingController(rootView: view.padding(.top, 120).frame(width: frame.width, height: frame.height, alignment: .top).background(theme.readingPage))
        host.safeAreaRegions = []
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = .light
        window.frame = CGRect(origin: .zero, size: frame)
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        host.view.frame = window.bounds
        host.view.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(300))
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return try #require(UIGraphicsImageRenderer(size: frame, format: format).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }.pngData())
    }
    for size in [DynamicTypeSize.large, .accessibility1, .accessibility2, .accessibility3] {
        for asRow in [true, false] {
            func table(_ first: String, _ second: String, _ third: String) -> String { "| The settings \(first) | Loads the billing plan twice when \(second) | Read it once and hand it on to \(third) |" }
            let whole = try await drawn(table("page", "opened", "both"), size, asRow: asRow)
            #expect(try await drawn(table("page", "opened", "both"), size, asRow: asRow) == whole, "drawn twice, it's the same picture")
            for (cell, other) in [("first", table("pane", "opened", "both")), ("second", table("page", "closed", "both")), ("third", table("page", "opened", "them"))] {
                #expect(try await drawn(other, size, asRow: asRow) != whole, "the \(cell) cell is cut at \(size), \(asRow ? "as a row" : "in a set height")")
            }
        }
    }
}
#endif
