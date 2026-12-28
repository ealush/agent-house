import XCTest

extension XCUIApplication {
    /// Scrolls a phone's Inbox until `row` is clear of its bars: what needs you is on top, so a
    /// session's row can be further down, or just under the tab bar. By frame: hittability can't be
    /// asked while a tab pops back. `unfolding`: a session a Chief has taken on is a row only
    /// once the Chief's workers are unfolded, all of them where "14 more" stands, so on the way down they are.
    @MainActor func reach(_ row: XCUIElement, unfolding: Bool = false) {
        guard UIDevice.current.userInterfaceIdiom == .phone else { return }
        _ = row.waitForExistence(timeout: 5)
        Thread.sleep(forTimeInterval: 0.5)
        let tabs = tabBars.firstMatch, bar = navigationBars.firstMatch
        let top = bar.exists ? bar.frame.maxY : 100
        func clear() -> Bool { row.exists && row.frame.height > 0 && row.frame.minY >= top && (!tabs.exists || row.frame.maxY <= tabs.frame.minY) }
        let folded = buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'team:' AND value == 'Collapsed'")).firstMatch
        let more = buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'more:' AND value == 'Collapsed'")).firstMatch
        func onScreen(_ line: XCUIElement) -> Bool { line.exists && line.frame.minY >= top && (!tabs.exists || line.frame.maxY <= tabs.frame.minY) }
        // By short drags that end at rest: a swipe flings a row that's just out of reach past the top.
        for _ in 0..<12 where !clear() {
            if unfolding, !row.exists, let line = [folded, more].first(where: onScreen) {
                line.tap()
                Thread.sleep(forTimeInterval: 0.5)
                continue
            }
            let above = row.exists && row.frame.height > 0 && row.frame.minY < top
            let from = coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: above ? 0.4 : 0.65))
            from.press(forDuration: 0.02, thenDragTo: from.withOffset(CGVector(dx: 0, dy: above ? 200 : -200)), withVelocity: .default, thenHoldForDuration: 0.15)
        }
    }
}
