import XCTest

/// A yes to a project's setup is only to what stood in sight since it last changed: measured on the screen, against the title over
/// the page and the bar with its buttons, with a real finger. A variable changed while the page stood open was under that bar, and
/// Save was offered.
///
/// Skipped unless there's a demo host, a project of its own that it trusts, and what changes that one's proposal
/// (`node scripts/demo/propose.mjs <project folder>`):
///
///     TEST_RUNNER_AH_DEMO_ORIGIN=… TEST_RUNNER_AH_DEMO_CODE=… TEST_RUNNER_AH_SETUP_PROJECT=<its name>
///     TEST_RUNNER_AH_SETUP_CONTROL=http://127.0.0.1:47793 xcodebuild test … -only-testing:AgentHubNativeUITests/SetupSightUITests
@MainActor
final class SetupSightUITests: XCTestCase {
    private let environment = ProcessInfo.processInfo.environment
    private let app = XCUIApplication()

    func testWhatChangedIsInSightBeforeSaveIsOffered() async throws { try await changes(at: nil) }

    func testWhatChangedIsInSightBeforeSaveIsOfferedAtTheLargestText() async throws { try await changes(at: "UICTContentSizeCategoryAccessibilityXXXL") }

    private func changes(at size: String?) async throws {
        guard let control = environment["AH_SETUP_CONTROL"].flatMap(URL.init(string:)), let project = environment["AH_SETUP_PROJECT"] else {
            throw XCTSkip("Set TEST_RUNNER_AH_SETUP_PROJECT and TEST_RUNNER_AH_SETUP_CONTROL (scripts/demo/propose.mjs) and a demo host.")
        }
        let run = size == nil ? "a" : "b"
        var sets = (0..<12).map { (name: "TIDE_\($0)", value: "\(run)0") }
        try await propose(sets, to: control)
        app.launchArguments += ["-AHFreshWindow", "-AHTouchOnly"] + (size.map { ["-UIPreferredContentSizeCategoryName", $0] } ?? [])
        app.launch()
        try enroll()
        try open(project)
        // The first, one in their middle and the last, from where the page stands once all of it is read, and from its very end.
        for (round, (at, end)) in [(0, false), (6, false), (11, false), (0, true)].enumerated() {
            try read()
            if end { for _ in 0..<6 { app.swipeUp(velocity: .fast) } }
            sets[at].value = "\(run)\(round + 1)"
            try await propose(sets, to: control)
            let new = "\(sets[at].name)=\(sets[at].value)"
            // It rests for a second after what it says has changed.
            try await Task.sleep(for: .seconds(1.3))
            save.tap()
            var seen = false, log: [String] = []
            let began = Date()
            // By itself: no press more.
            while Date().timeIntervalSince(began) < 5 {
                let now = try look(new)
                log.append("\(Int(Date().timeIntervalSince(began) * 1000)) ms \(now)")
                guard now.stands else { continue }
                seen = seen || now.whole
                XCTAssertTrue(seen || !now.offered, "\(new) wasn't in sight yet:\n\(log.joined(separator: "\n"))")
            }
            let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            shot.name = "changed-\(run)\(round + 1)"
            shot.lifetime = .keepAlways
            add(shot)
            XCTAssertTrue(seen, "\(new) wasn't brought into sight:\n\(log.joined(separator: "\n"))")
            print("SETUP-SIGHT \(new)\n\(log.joined(separator: "\n"))")
        }
        try read()
        try await Task.sleep(for: .seconds(1.3))
        save.tap()
        XCTAssertTrue(save.waitForNonExistence(timeout: 10), "it's saved in the end")
    }

    private var save: XCUIElement { app.buttons["setup-save"].firstMatch }

    /// Pressed until it says that it saves.
    private func read() throws {
        for _ in 0..<40 {
            if try look("").offered { return }
            save.tap()
            Thread.sleep(forTimeInterval: 0.6)
        }
        XCTFail("not all of it could be read: \(try look(""))")
    }

    /// The page at one moment: what its button says, where `value` stands, and what's free between its title and the bar.
    private struct Look: CustomStringConvertible {
        let button: String, value: CGRect?, top: CGFloat, bar: CGFloat
        /// The refusal is said, or what's new is here: before that the button is about what stood there.
        let stands: Bool
        var offered: Bool { button.hasPrefix("Save") && button != "Saving…" || button == "Keep Mine" }
        var whole: Bool { value.map { $0.height > 0 && $0.minY >= top - 1 && $0.maxY <= bar + 1 } ?? false }
        var description: String { "“\(button)” value \(value.map { "\(Int($0.minY))–\(Int($0.maxY))" } ?? "not drawn") free \(Int(top))–\(Int(bar))" }
    }
    private func look(_ value: String) throws -> Look {
        var all: [any XCUIElementSnapshot] = []
        func walk(_ one: any XCUIElementSnapshot) {
            all.append(one)
            one.children.forEach(walk)
        }
        walk(try app.snapshot())
        let button = all.last { $0.identifier == "setup-save" }?.label ?? ""
        let title = all.last { $0.elementType == .navigationBar && $0.identifier.hasPrefix("Setup of") }?.frame.maxY ?? 0
        let bar = all.first { $0.identifier == "setup-answers" }?.frame.minY ?? 0
        let first = all.first { $0.identifier == "setup-first" }?.label ?? ""
        let at = all.first { $0.elementType == .staticText && $0.label == value }?.frame
        return Look(button: button, value: at, top: title, bar: bar, stands: at != nil || first.contains("changed") || all.contains { $0.label.contains("look at it again") })
    }

    private func propose(_ sets: [(name: String, value: String)], to control: URL) async throws {
        var url = URLComponents(url: control.appendingPathComponent("set"), resolvingAgainstBaseURL: false)!
        url.queryItems = [URLQueryItem(name: "setup", value: "make tides")] + sets.map { URLQueryItem(name: $0.name, value: $0.value) }
        _ = try await URLSession.shared.data(from: url.url!)
    }

    private func open(_ project: String) throws {
        try tap(app.buttons["New Session"].firstMatch)
        let folder = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Folder, '")).firstMatch
        XCTAssertTrue(folder.waitForExistence(timeout: 10))
        if folder.label != "Folder, \(project)" {
            try tap(folder)
            try tap(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ AND NOT label BEGINSWITH 'Folder, '", project)).firstMatch)
        }
        try tap(app.buttons["Look at It"].firstMatch)
        XCTAssertTrue(save.waitForExistence(timeout: 10))
    }

    private func tap(_ one: XCUIElement) throws {
        // At the largest text it can be further down than its list draws.
        _ = one.waitForExistence(timeout: 5)
        for _ in 0..<12 where !(one.exists && one.isHittable) { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(one.exists, "\(one)")
        one.tap()
        Thread.sleep(forTimeInterval: 1)
    }

    private func enroll() throws {
        let address = app.textFields["hostAddress"]
        guard address.waitForExistence(timeout: 4) else { return }
        guard let origin = environment["AH_DEMO_ORIGIN"], let code = environment["AH_DEMO_CODE"] else {
            throw XCTSkip("Not paired: set TEST_RUNNER_AH_DEMO_ORIGIN and TEST_RUNNER_AH_DEMO_CODE.")
        }
        address.tap()
        address.typeText(origin)
        let field = app.textFields["setupCode"]
        field.tap()
        field.typeText(code)
        app.buttons["connectHost"].tap()
        XCTAssertTrue(address.waitForNonExistence(timeout: 20), "pairing with the demo host")
    }
}
