#if !SWIFT_PACKAGE && canImport(UIKit)
import Observation
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

@MainActor @Observable private final class Room {
    var keys: CGFloat = 0
    var box: CGFloat = 60
}

/// A page of rows with a Chief's box at `place`, and a keyboard over its foot.
private struct Page: View {
    let page: SteadyPage, room: Room, place: Int

    var body: some View {
        ScrollViewReader { proxy in
            List {
                ForEach(0..<20, id: \.self) { index in
                    Color.gray.frame(height: index == place ? room.box : 60).listRowInsets(EdgeInsets()).id(index == place ? "box:chief" : "row:\(index)")
                }
            }
            .listStyle(.plain)
            .safeAreaPadding(.bottom, room.keys)
            .modifier(KeepsBoxInSight(page: page, end: 600 - room.keys, proxy: proxy))
        }
    }
}

/// Under another Chief's workers the box was covered by the keyboard: you didn't see what you wrote.
@MainActor @Test(.enabled(if: !MacCheck.on)) func theBoxYouWriteInStandsClearOfTheKeyboard() async throws {
    func list(_ place: Int) async throws -> (UICollectionView, SteadyPage, Room, UIWindow) {
        let window = UIWindow(windowScene: try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)), page = SteadyPage(), room = Room()
        window.frame = CGRect(x: 0, y: 0, width: 400, height: 600)
        window.rootViewController = UIHostingController(rootView: Page(page: page, room: room, place: place).ignoresSafeArea())
        window.isHidden = false
        window.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(200))
        func find(_ view: UIView) -> UICollectionView? { view as? UICollectionView ?? view.subviews.lazy.compactMap(find).first }
        return (try #require(find(window)), page, room, window)
    }
    func foot(_ list: UICollectionView, _ place: Int) -> CGFloat { (list.layoutAttributesForItem(at: IndexPath(item: place, section: 0))?.frame.maxY ?? .infinity) - list.contentOffset.y }
    func settles(_ done: () -> Bool) async throws { for _ in 0..<60 where !done() { try await Task.sleep(for: .milliseconds(50)) } }
    let nobody = InboxSections(rows: [], reviews: [], hostsOnline: 1, hostsTotal: 1, narrow: true)

    let (low, page, room, window) = try await list(8)
    defer { window.isHidden = true }
    #expect(foot(low, 8) > 300)
    page.write(to: "chief", on: nil, drawn: nobody)
    room.keys = 300
    try await settles { foot(low, 8) <= 301 }
    #expect(foot(low, 8) <= 301, "over the keys")
    // Another line of words, and another.
    room.box = 120
    page.boxHeight = 120
    try await settles { foot(low, 8) <= 301 }
    #expect(foot(low, 8) <= 301 && foot(low, 8) > 200, "as it grows too")

    let (high, other, keys, second) = try await list(1)
    defer { second.isHidden = true }
    let stood = high.contentOffset.y
    other.write(to: "chief", on: nil, drawn: nobody)
    keys.keys = 300
    try await Task.sleep(for: .milliseconds(600))
    #expect(high.contentOffset.y == stood, "in sight already: nothing moves")
}
#endif
