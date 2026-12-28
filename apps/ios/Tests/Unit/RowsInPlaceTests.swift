#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

/// A row that stayed on another's place is put right: after the next change of order, and as the app comes back.
@MainActor private final class Rows {
    let window: UIWindow
    private let host: UIHostingController<AnyView>

    init?(_ order: [String]) {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return nil }
        window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 320, height: 700)
        host = UIHostingController(rootView: Self.list(order))
        window.rootViewController = host
        window.makeKeyAndVisible()
        window.layoutIfNeeded()
    }

    private static func list(_ order: [String]) -> AnyView {
        AnyView(List { ForEach(order, id: \.self) { Text($0).frame(height: 44) } }.animation(nil, value: order).background { RowsInPlace(order: [order]) })
    }

    func show(_ order: [String]) { host.rootView = Self.list(order) }

    var list: UICollectionView? { Self.list(in: host.view) }
    private static func list(in view: UIView) -> UICollectionView? { (view as? UICollectionView) ?? view.subviews.lazy.compactMap(list).first }

    /// Each row's middle in the list, from the top.
    var middles: [CGFloat] { (list?.visibleCells ?? []).map { ($0.layer.presentation()?.position.y ?? $0.center.y).rounded() }.sorted() }

    /// The third row on the second's place, as it was seen to stay, or drawn there alone.
    func misplace(drawnOnly: Bool) throws {
        let list = try #require(list), cells = list.visibleCells.sorted { $0.center.y < $1.center.y }
        guard drawnOnly else { return cells[2].center = cells[1].center }
        let stays = CABasicAnimation(keyPath: "position.y")
        stays.fromValue = cells[1].center.y
        stays.toValue = cells[1].center.y
        (stays.duration, stays.fillMode, stays.isRemovedOnCompletion) = (0.1, .forwards, false)
        cells[2].layer.add(stays, forKey: "position")
    }
}

@MainActor
@Test(arguments: [false, true]) func aRowThatStayedOnAnothersPlaceIsPutRight(drawnOnly: Bool) async throws {
    let names = ["Map tiles", "Atlas import", "Release notes", "Welcome flow", "Usage page"]
    let rows = try #require(Rows(names))
    defer { rows.window.isHidden = true }
    try await Task.sleep(for: .seconds(1))
    let right = rows.middles
    #expect(right.count == 5 && Set(right).count == 5)
    #expect(RowsInPlace.astray(in: try #require(rows.list)).isEmpty, "nothing to put right")

    // The next change of order.
    try rows.misplace(drawnOnly: drawnOnly)
    try await Task.sleep(for: .seconds(0.3))
    #expect(Set(rows.middles).count == 4, "two on one place")
    rows.show([names[1], names[0]] + names[2...])
    try await Task.sleep(for: .seconds(RowsInPlace.Keeper.after + 1))
    #expect(rows.middles == right)

    // The app comes back.
    try rows.misplace(drawnOnly: drawnOnly)
    try await Task.sleep(for: .seconds(0.3))
    #expect(Set(rows.middles).count == 4, "two on one place")
    NotificationCenter.default.post(name: UIApplication.didBecomeActiveNotification, object: UIApplication.shared)
    try await Task.sleep(for: .seconds(RowsInPlace.Keeper.after + 1))
    #expect(rows.middles == right)
}
#endif
