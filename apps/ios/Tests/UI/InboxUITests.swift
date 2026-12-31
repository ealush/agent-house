import XCTest

/// The Inbox's cards on a phone, by touch, against a demo host (scripts/demo/host.mjs) with a Chief of
/// Staff whose workers are at work, finished and at rest:
///
///     TEST_RUNNER_AH_INBOX=1 TEST_RUNNER_AH_DEMO_ORIGIN=http://127.0.0.1:47691 \
///     TEST_RUNNER_AH_DEMO_CODE=<scripts/demo/code.mjs> xcodebuild test … \
///     -only-testing:AgentHubNativeUITests/InboxUITests
@MainActor
final class InboxUITests: XCTestCase {
    private let environment = ProcessInfo.processInfo.environment
    private var app: XCUIApplication!

    private func launch(_ arguments: [String] = [], family: Bool = true) throws {
        guard environment["AH_INBOX"] == "1", let origin = environment["AH_DEMO_ORIGIN"], let code = environment["AH_DEMO_CODE"] else {
            throw XCTSkip("Set TEST_RUNNER_AH_INBOX=1 and a demo host with a Chief of Staff and workers.")
        }
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone, "the cards are a phone's")
        continueAfterFailure = false
        app = XCUIApplication()
        app.launchArguments += ["-AHFreshWindow", "-AHTouchOnly"] + arguments
        app.launch()
        let address = app.textFields["hostAddress"]
        if address.waitForExistence(timeout: 4) {
            address.tap()
            address.typeText(origin)
            app.textFields["setupCode"].tap()
            app.textFields["setupCode"].typeText(code)
            // On a phone it stands below the fold, and a list makes only the rows in sight.
            if !app.buttons["connectHost"].waitForExistence(timeout: 2) { app.swipeUp() }
            app.buttons["connectHost"].tap()
            XCTAssertTrue(address.waitForNonExistence(timeout: 20), "pairing with the demo host")
        }
        XCTAssertTrue(app.buttons["New Session"].firstMatch.waitForExistence(timeout: 15), "the Inbox")
        guard family else { return }
        // At a large text size its line is made only once it's scrolled to.
        app.reach(team)
        XCTAssertTrue(team.exists, "a Chief with workers")
    }

    private var team: XCUIElement { app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'team:'")).firstMatch }
    /// A row is as wide as the list; its words are what's moved in.
    private func words(_ row: XCUIElement) -> CGRect { row.staticTexts.firstMatch.frame }
    /// The rows that say they're under this Chief, from the top, as VoiceOver meets them.
    private var workers: [XCUIElement] { workers(of: String(team.identifier.dropFirst("team:".count))) }
    private func workers(of chief: String) -> [XCUIElement] { sessions.filter { $0.label.contains("Worker of \(chief).") } }
    /// One of those, by its name.
    private func worker(_ identifier: String) -> XCUIElement {
        let chief = String(team.identifier.dropFirst("team:".count))
        return app.buttons.matching(NSPredicate(format: "identifier == %@ AND label CONTAINS %@", identifier, "Worker of \(chief).")).firstMatch
    }
    /// All of the Chief's workers, and the Chief at the top: with others above it, they stand behind the bar at
    /// the bottom, where a swipe is the bar's.
    private func unfold() {
        if team.value as? String == "Collapsed" { team.tap() }
        Thread.sleep(forTimeInterval: 0.6)
        let chief = app.buttons["session:" + team.identifier.dropFirst("team:".count)].firstMatch, bar = app.navigationBars.firstMatch
        let top = (bar.exists ? bar.frame.maxY : 100) + 24
        for _ in 0..<6 where chief.frame.minY > top + 40 {
            let before = chief.frame.minY, from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.65))
            from.press(forDuration: 0.02, thenDragTo: from.withOffset(CGVector(dx: 0, dy: -min(before - top, 200))), withVelocity: .slow, thenHoldForDuration: 0.3)
            Thread.sleep(forTimeInterval: 0.4)
            // The list's end: everything is in view.
            if before - chief.frame.minY < 4 { break }
        }
    }
    private var sessions: [XCUIElement] { app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'session:'")).allElementsBoundByIndex }

    /// Every row `rows` finds from here to the list's end, in the order they stand: the list makes only those near
    /// the screen. `look` sees each screenful. It stays at the end.
    private func all(_ rows: () -> [XCUIElement], look: ([XCUIElement]) -> Void = { _ in }) -> [String] {
        var found: [String] = []
        for _ in 0..<12 {
            let here = rows(), names = here.map(\.identifier)
            look(here)
            let new = names.filter { !found.contains($0) }
            // What's new stands under what was seen, never between.
            XCTAssertEqual(Array(names.suffix(new.count)), new, "the rows keep their order while the list is scrolled")
            found += new
            guard let last = here.last, let at = names.last else { break }
            let before = last.frame.minY, from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
            from.press(forDuration: 0.02, thenDragTo: from.withOffset(CGVector(dx: 0, dy: -260)), withVelocity: .slow, thenHoldForDuration: 0.3)
            Thread.sleep(forTimeInterval: 0.4)
            if let now = rows().first(where: { $0.identifier == at }), abs(before - now.frame.minY) < 4 { break }
        }
        return found
    }

    /// Up again until `element` is clear of the bar.
    private func back(to element: XCUIElement) {
        let bar = app.navigationBars.firstMatch, top = bar.exists ? bar.frame.maxY : 100
        for _ in 0..<12 where !(element.exists && element.frame.minY >= top) {
            let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4))
            from.press(forDuration: 0.02, thenDragTo: from.withOffset(CGVector(dx: 0, dy: 260)), withVelocity: .default, thenHoldForDuration: 0.2)
        }
        XCTAssertTrue(element.exists, "back at the top")
    }

    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    /// The Chief, the line under it and the workers follow one another with nothing between, the
    /// workers moved in, closed until they're opened.
    func testAChiefAndItsWorkersAreOneCard() throws {
        try launch()
        let chief = app.buttons["session:" + team.identifier.dropFirst("team:".count)].firstMatch
        XCTAssertEqual(team.value as? String, "Collapsed", "closed until you open them")
        // No heading over the Chiefs: the badge on the row says it, and VoiceOver hears it in the row.
        XCTAssertFalse(app.staticTexts["Chiefs"].firstMatch.exists, "no Chiefs heading")
        XCTAssertTrue(chief.label.contains("Chief of Staff"), chief.label)
        // After what's pinned, its card is a card's step from that card, no hole where a heading was.
        if let above = sessions.filter({ $0.frame.maxY <= chief.frame.minY + 1 }).max(by: { $0.frame.maxY < $1.frame.maxY }), above.label.contains("Pinned") {
            XCTAssertEqual(chief.frame.minY - above.frame.maxY, 8, accuracy: 1, "a card's gap over the Chief")
        }
        XCTAssertEqual(chief.frame.maxY, team.frame.minY, accuracy: 1, "its workers' line right under it")
        XCTAssertGreaterThanOrEqual(team.frame.height, 44, "a finger's height")
        let count = try XCTUnwrap(Int(team.label.prefix { $0.isNumber }), team.label)
        unfold()
        XCTAssertEqual(team.value as? String, "Expanded")
        keep("family")
        let first = try XCTUnwrap(workers.first)
        XCTAssertEqual(first.frame.minY, team.frame.maxY, accuracy: 1, "the first right under its line")
        // Its line, and the Chief, are gone from the list further down.
        let edge = words(chief).minX, name = String(team.identifier.dropFirst("team:".count))
        let found = all({ workers(of: name) }) { workers in
            for (worker, next) in zip(workers, workers.dropFirst()) {
                XCTAssertEqual(next.frame.minY, worker.frame.maxY, accuracy: 1, "\(next.identifier) follows on the same card")
            }
            for worker in workers {
                XCTAssertEqual(worker.frame.height, 60, accuracy: 1, worker.identifier)
                XCTAssertGreaterThan(words(worker).minX, edge + 16, "\(worker.identifier) is moved in")
            }
        }
        XCTAssertGreaterThan(found.count, 1)
        XCTAssertEqual(found.count, count, "as many as its line says")
        back(to: team)
        team.tap()
        XCTAssertEqual(team.value as? String, "Collapsed")
        XCTAssertTrue(worker(found[0]).waitForNonExistence(timeout: 3), "folded away")
    }

    /// What a swipe uncovers is on the card, which is 16 from the window's edges, with a gap to its edge.
    private func onItsCard(_ action: XCUIElement, _ name: String) throws {
        Thread.sleep(forTimeInterval: 0.6)
        let window = app.windows.firstMatch.frame, card = window.insetBy(dx: 16, dy: 0), at = action.frame
        XCTAssertGreaterThanOrEqual(at.minX, card.minX + 4, "\(name) at \(at) is on the card's left edge")
        XCTAssertLessThanOrEqual(at.maxX, card.maxX - 4, "\(name) at \(at) is on the card's right edge")
    }

    /// Swipes and the long press still work on a row that is a piece of a card.
    func testARowKeepsItsSwipesAndItsMenu() throws {
        try launch()
        unfold()
        // By its name: the rows move while it's swiped.
        let worker = worker(try XCTUnwrap(workers.first).identifier)
        worker.swipeLeft(velocity: .slow)
        XCTAssertTrue(app.buttons["Terminate"].firstMatch.waitForExistence(timeout: 3), "Terminate, swiped left")
        try onItsCard(app.buttons["Terminate"].firstMatch, "Terminate")
        keep("swiped-left")
        team.tap()
        XCTAssertTrue(app.buttons["Terminate"].firstMatch.waitForNonExistence(timeout: 3))
        if team.value as? String == "Collapsed" { team.tap() }
        worker.swipeRight(velocity: .slow)
        XCTAssertTrue(app.buttons["Pin"].firstMatch.waitForExistence(timeout: 3), "Pin, swiped right")
        try onItsCard(app.buttons["Pin"].firstMatch, "Pin")
        keep("swiped-right")
        // Folding closes the swipe. No blind scroll here: with nothing waiting on top, it took the row out of the list.
        team.tap()
        if team.value as? String == "Collapsed" { team.tap() }
        app.reach(worker)
        worker.press(forDuration: 1)
        XCTAssertTrue(app.buttons["Copy Link"].firstMatch.waitForExistence(timeout: 5), "its menu")
        keep("menu")
        app.buttons["Open"].firstMatch.tap()
        XCTAssertTrue(team.waitForNonExistence(timeout: 8), "opened from its menu")
    }

    /// The filter shows only those, and its heading's Show All everything where it was.
    func testTheFilterShowsOnlyThose() throws {
        try launch()
        let filter = app.buttons["inbox-filter"].firstMatch, choice = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Working '")).firstMatch
        XCTAssertTrue(filter.isHittable)
        XCTAssertGreaterThanOrEqual(min(filter.frame.width, filter.frame.height), 43.5, "a finger's room")
        XCTAssertEqual(filter.value as? String, "All")
        XCTAssertFalse(app.staticTexts["Pinned"].firstMatch.exists, "a pinned one has its pin, no heading")
        XCTAssertFalse(app.staticTexts["Chiefs"].firstMatch.exists, "a Chief has its badge, no heading")
        let before = sessions.map(\.identifier)
        filter.tap()
        XCTAssertTrue(choice.waitForExistence(timeout: 5), "its menu")
        guard let count = Int(choice.label.filter(\.isNumber)), count > 0 else { throw XCTSkip("nobody is at work") }
        keep("filter-menu")
        choice.tap()
        let all = app.buttons["inbox-show-all"].firstMatch
        app.reach(all)
        XCTAssertTrue(all.waitForExistence(timeout: 5), "the way back, over those")
        keep("only-working")
        XCTAssertEqual(filter.value as? String, "Working")
        XCTAssertFalse(app.staticTexts["Sessions"].firstMatch.exists)
        XCTAssertFalse(app.staticTexts["Chiefs"].firstMatch.exists, "the filter brings no heading back")
        XCTAssertEqual(self.all { sessions }.count, count, "as many as it says")
        back(to: all)
        all.tap()
        XCTAssertTrue(all.waitForNonExistence(timeout: 5))
        back(to: filter)
        XCTAssertEqual(filter.value as? String, "All")
        Thread.sleep(forTimeInterval: 0.6)
        // As far as both screenfuls reach.
        let after = sessions.map(\.identifier), both = min(before.count, after.count)
        XCTAssertGreaterThan(both, 2)
        XCTAssertEqual(Array(after.prefix(both)), Array(before.prefix(both)), "everything where it was")
    }

    /// Scrolled so far that neither the button nor the heading is in sight, the bar says what the list is filtered to.
    func testTheBarSaysTheFilterOnceItIsScrolledAway() throws {
        try launch(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"])
        let filter = app.buttons["inbox-filter"].firstMatch, said = app.descendants(matching: .any)["inbox-bar-title"].firstMatch
        back(to: filter)
        filter.tap()
        let choice = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Working '")).firstMatch
        XCTAssertTrue(choice.waitForExistence(timeout: 5))
        guard choice.isEnabled else { throw XCTSkip("nobody is at work") }
        choice.tap()
        XCTAssertTrue(choice.waitForNonExistence(timeout: 5))
        XCTAssertFalse(said.exists, "the button and the heading say it")
        let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.6))
        for _ in 0..<8 where !said.exists {
            from.press(forDuration: 0.02, thenDragTo: from.withOffset(CGVector(dx: 0, dy: -140)), withVelocity: .slow, thenHoldForDuration: 0.3)
            Thread.sleep(forTimeInterval: 0.4)
        }
        keep("bar-says-the-filter")
        XCTAssertTrue(said.exists, "the bar says it")
        XCTAssertTrue(said.label.hasSuffix(", Working"), said.label)
        XCTAssertFalse(filter.exists && filter.isHittable && filter.frame.midY > app.navigationBars.firstMatch.frame.maxY)
        back(to: filter)
        XCTAssertTrue(said.waitForNonExistence(timeout: 5), "back at the top the button says it")
    }

    /// At the largest text the rows grow with their words and stay on the screen.
    func testLargeTextStaysOnItsCard() throws {
        try launch(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXL"])
        let width = app.windows.firstMatch.frame.width
        Thread.sleep(forTimeInterval: 0.6)
        keep("large-text")
        XCTAssertGreaterThan(team.frame.height, 44)
        for row in sessions where row.frame.height > 0 {
            XCTAssertGreaterThan(row.frame.height, 80, row.identifier)
            for text in row.staticTexts.allElementsBoundByIndex where text.frame.width > 0 {
                XCTAssertGreaterThanOrEqual(text.frame.minX, 31, "\(row.identifier): \(text.label)")
                XCTAssertLessThanOrEqual(text.frame.maxX, width - 31, "\(row.identifier): \(text.label)")
            }
        }
    }

    /// How a long Inbox scrolls, in numbers to compare with another build's: hitches while it's flung
    /// down and up again. It fails only if the list doesn't move. Put thirty sessions on the host.
    func testScrollingIsMeasured() throws {
        try launch(family: false)
        let options = XCTMeasureOptions()
        options.iterationCount = 5
        let before = sessions.map(\.identifier)
        guard before.count >= 10 else { throw XCTSkip("too few sessions to scroll") }
        measure(metrics: [XCTHitchMetric(application: app), XCTOSSignpostMetric.scrollingAndDecelerationMetric, XCTCPUMetric(application: app)], options: options) {
            app.swipeUp(velocity: .fast)
            app.swipeUp(velocity: .fast)
            app.swipeDown(velocity: .fast)
            app.swipeUp(velocity: .fast)
        }
        XCTAssertNotEqual(before, sessions.map(\.identifier), "it didn't scroll")
        // Back at the top for whoever comes next.
        for _ in 0..<4 { app.swipeDown(velocity: .fast) }
    }
}
