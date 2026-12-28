import XCTest

/// The Inbox stands still while its sessions work, on a phone against a stand-in host that gives them a new state
/// every two seconds (`POST /stand/run?seconds=&every=`, `POST /stand/reset`):
///
///     TEST_RUNNER_AH_STEADY=http://127.0.0.1:47931 xcodebuild test … -only-testing:AgentHubNativeUITests/SteadyListUITests
@MainActor
final class SteadyListUITests: XCTestCase {
    private var app: XCUIApplication!
    private var host = ""

    private func launch() async throws {
        guard let origin = ProcessInfo.processInfo.environment["AH_STEADY"] else { throw XCTSkip("Set TEST_RUNNER_AH_STEADY to a stand-in host.") }
        host = origin
        continueAfterFailure = true
        try await tell("reset")
        app = XCUIApplication()
        app.launchArguments += ["-AHFreshWindow", "-AHTouchOnly"]
        app.launch()
        let address = app.textFields["hostAddress"]
        if address.waitForExistence(timeout: 4) {
            address.tap()
            address.typeText(origin)
            app.textFields["setupCode"].tap()
            app.textFields["setupCode"].typeText("ABCD-EFGH")
            app.buttons["connectHost"].tap()
            XCTAssertTrue(address.waitForNonExistence(timeout: 20), "pairing")
        }
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'session:'")).firstMatch.waitForExistence(timeout: 20), "the sessions")
        try await Task.sleep(for: .seconds(2))
    }

    private func tell(_ what: String) async throws {
        var request = URLRequest(url: try XCTUnwrap(URL(string: "\(host)/stand/\(what)")))
        request.httpMethod = "POST"
        _ = try await URLSession.shared.data(for: request)
    }

    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    /// Every session's row and heading on screen, with where it is.
    private func rows() throws -> [String: CGFloat] {
        var found: [String: CGFloat] = [:]
        func walk(_ element: any XCUIElementSnapshot) {
            if element.identifier.hasPrefix("session:") || element.identifier.hasPrefix("team:") {
                if element.frame.height > 0, found[element.identifier] == nil { found[element.identifier] = element.frame.minY.rounded() }
                return
            }
            element.children.forEach(walk)
        }
        walk(try app.snapshot())
        return found
    }

    /// A minute of new states every two seconds: no row moves.
    func testNoRowMovesWhileTheySwitch() async throws {
        try await launch()
        keep("before")
        var last = try rows(), moved = 0, looks = 0, stirred = 0
        XCTAssertGreaterThan(last.count, 5)
        try await tell("run?seconds=60&every=2000")
        let end = Date(timeIntervalSinceNow: 60)
        while Date() < end {
            let now = try rows()
            let changed = Set(now.keys).union(last.keys).filter { now[$0] != last[$0] }.count
            (moved, looks, stirred) = (moved + changed, looks + 1, stirred + (changed > 0 ? 1 : 0))
            last = now
        }
        keep("after a minute")
        print("STEADY moved \(moved) rows in \(stirred) of \(looks) looks")
        XCTAssertEqual(moved, 0, "rows moved in \(stirred) of \(looks) looks")
    }

    /// For a film: a still second, then twenty of changes, nobody asking the app anything.
    func testForAFilm() async throws {
        try await launch()
        print("STEADY film from \(Date().timeIntervalSince1970)")
        try await Task.sleep(for: .seconds(1))
        try await tell("run?seconds=20&every=2000")
        try await Task.sleep(for: .seconds(21))
        print("STEADY film to \(Date().timeIntervalSince1970)")
    }

    /// The page from top to bottom, for its pictures; then a count pressed, and a Chief's workers opened.
    func testPictures() async throws {
        try await launch()
        // An iPad's sidebar beside its Inbox.
        if UIDevice.current.userInterfaceIdiom == .pad {
            XCUIDevice.shared.orientation = .landscapeLeft
            try await Task.sleep(for: .seconds(2))
        }
        keep("1 top")
        let count = app.buttons["inbox-count:working"].firstMatch, team = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'team:'")).firstMatch
        if count.exists {
            count.tap()
            try await Task.sleep(for: .seconds(1))
            keep("5 only the working ones")
            count.tap()
            try await Task.sleep(for: .seconds(1))
        }
        if count.exists, team.exists {
            team.tap()
            try await Task.sleep(for: .seconds(1))
            keep("6 a Chief opened")
            let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
            from.press(forDuration: 0.02, thenDragTo: from.withOffset(CGVector(dx: 0, dy: -330)), withVelocity: .default, thenHoldForDuration: 0.2)
            try await Task.sleep(for: .seconds(1))
            keep("7 its workers")
            from.press(forDuration: 0.02, thenDragTo: from.withOffset(CGVector(dx: 0, dy: 330)), withVelocity: .default, thenHoldForDuration: 0.2)
            try await Task.sleep(for: .seconds(1))
            team.tap()
            try await Task.sleep(for: .seconds(1))
        }
        for index in 2...4 {
            let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8))
            from.press(forDuration: 0.02, thenDragTo: from.withOffset(CGVector(dx: 0, dy: -480)), withVelocity: .default, thenHoldForDuration: 0.2)
            try await Task.sleep(for: .seconds(1))
            keep("\(index) further down")
        }
    }
}
