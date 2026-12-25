#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

private func session(_ uid: String, worker: Bool = true) throws -> SessionRow {
    let dto = try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: [
        "id": "%\(uid)", "uid": uid, "name": uid, "title": uid, "agent": "claude", "statusSource": "hook", "detail": "Said something",
        "project": "orbit", "projectPath": "/p/orbit", "status": "idle", "command": "node",
        "supervision": worker ? ["role": "worker", "managedBy": "chief"] : ["role": "chief"],
    ] as [String: Any]))
    return SessionRow(key: uid, host: "studio", isLocal: true, dto: dto)
}

/// The heights a list really gives its rows, top to bottom: a row's own height is not what's drawn
/// when the list's insets come on top of it (64 was 80 for a week).
@MainActor private func heights<Rows: View>(cards: Bool, size: DynamicTypeSize = .large, @ViewBuilder _ rows: () -> Rows) async throws -> [CGFloat] {
    let list = List { Section { rows() }.cardSection() }.modifier(FlatListStyle()).modifier(InboxCards(on: cards)).environment(\.dynamicTypeSize, size)
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    window.frame = CGRect(x: 0, y: 0, width: 402, height: 1600)
    window.rootViewController = UIHostingController(rootView: list)
    window.isHidden = false
    defer { window.isHidden = true }
    window.layoutIfNeeded()
    try await Task.sleep(for: .milliseconds(200))
    func find(_ view: UIView) -> UICollectionView? { view as? UICollectionView ?? view.subviews.lazy.compactMap(find).first }
    let drawn = try #require(find(window))
    return drawn.visibleCells.sorted { $0.frame.minY < $1.frame.minY }.map { $0.frame.height.rounded() }
}

@MainActor private func row(_ session: SessionRow, leads: Bool = false, under: SessionRow? = nil) -> SessionRowView {
    SessionRowView(row: session, multiHost: false, leads: leads, under: under) {}
}

@MainActor @Test(.enabled(if: !MacCheck.on)) func anInboxRowIsAsTallAsItSays() async throws {
    let chief = try session("chief", worker: false), worker = try session("worker"), other = try session("other", worker: false)
    for cards in [true, false] {
        let drawn = try await heights(cards: cards) {
            row(chief, leads: true).inboxRow(CardPlace(0, of: 3, on: CardName(group: "a"), joins: true))
            row(worker, under: chief).inboxRow(CardPlace(1, of: 3, on: CardName(group: "a"), line: .worker))
            row(other).inboxRow(CardPlace(2, of: 3, on: "a"))
        }
        #expect(drawn == [InboxView.chiefRow, InboxView.workerRow, InboxView.sessionRow], "cards: \(cards)")
    }
    // Search's and Review's rows, which bring their height the same way.
    #expect(try await heights(cards: false) { row(other).inboxRow() } == [64])
    // A row that doesn't still has the list's air.
    #expect(try await heights(cards: false) { Color.clear.frame(height: 40).ahRow() } == [56])
}

@MainActor @Test(.enabled(if: !MacCheck.on)) func anInboxRowGrowsWithTheText() async throws {
    let other = try session("other", worker: false)
    let drawn = try await heights(cards: true, size: .accessibility3) { row(other).inboxRow(CardPlace(0, of: 1, on: "a")) }
    #expect(try #require(drawn.first) > 100, "the words aren't cut at the largest sizes")
}

/// At the largest sizes the time stands under the words: an idle row's began 7 points further in, after a mark that isn't drawn.
@MainActor @Test(.enabled(if: !MacCheck.on)) func anIdleRowsTimeStartsWhereItsWordsDo() throws {
    // The same two letters on both lines, so their edges can be compared.
    let dto = try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: [
        "id": "%s", "uid": "s", "name": "s", "title": "3m", "agent": "claude", "statusSource": "hook", "project": "3m", "projectPath": "/p/3m",
        "status": "idle", "command": "node", "activity": Date.now.timeIntervalSince1970 - 200,
    ] as [String: Any]))
    let view = SessionRowView(row: SessionRow(key: "s", host: "studio", isLocal: true, dto: dto), multiHost: false) {}
        .frame(width: 338, alignment: .leading).background(.white)
        .environment(\.theme, Theme(palette: .light, followsSystem: false)).environment(\.dynamicTypeSize, .accessibility5)
    let image = try #require(ImageRenderer(content: view).cgImage), width = image.width, height = image.height
    var bytes = [UInt8](repeating: 0, count: width * height * 4)
    let space = CGColorSpaceCreateDeviceRGB(), info = CGImageAlphaInfo.premultipliedLast.rawValue
    try #require(CGContext(data: &bytes, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4, space: space, bitmapInfo: info))
        .draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    // Right of the agent's mark: where each line of words begins.
    let from = Int(InboxView.rowMark) + 16
    let starts: [Int?] = (0..<height).map { y in (from..<width).first { x in bytes[(y * width + x) * 4 + 1] < 160 } }
    var lines: [Int] = []
    var line: Int?
    for start in starts + [nil] {
        if let start { line = min(line ?? start, start) } else if let begun = line { lines.append(begun); line = nil }
    }
    try #require(lines.count == 3, "the name, where it is, and when: \(lines)")
    #expect(abs(lines[2] - lines[1]) <= 2, "\(lines)")
}
#endif
