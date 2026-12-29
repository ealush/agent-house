import XCTest

/// Send To…: whose summary was used last is still picked on the next opening, "No summary" too, and the first line is a
/// link that opens the session it names from the conversation it was sent to.
///
/// Skipped unless there's a demo host (`node scripts/demo/host.mjs`), whose chat subscription answers by script:
///
///     TEST_RUNNER_AH_DEMO_ORIGIN=… TEST_RUNNER_AH_DEMO_CODE=… TEST_RUNNER_AH_DEMO_TOKEN=<demo.json you> \
///     xcodebuild test … -only-testing:AgentHubNativeUITests/SendToUITests
@MainActor
final class SendToUITests: XCTestCase {
    private let environment = ProcessInfo.processInfo.environment
    private let app = XCUIApplication()
    private static let from = "Welcome flow", to = "Users latency", third = "Rotate API keys"

    func testTheLastOneUsedStaysPickedAndTheFirstLineIsALink() async throws {
        guard let origin = environment["AH_DEMO_ORIGIN"], let code = environment["AH_DEMO_CODE"], let token = environment["AH_DEMO_TOKEN"], let url = URL(string: origin) else {
            throw XCTSkip("Set TEST_RUNNER_AH_DEMO_ORIGIN, TEST_RUNNER_AH_DEMO_CODE and TEST_RUNNER_AH_DEMO_TOKEN: a demo host.")
        }
        let uid = try await DemoHost(origin: url, token: token).uid(Self.from)
        let line = "From #\(uid)"
        app.launchArguments += ["-AHFreshWindow", "-AHTouchOnly"]
        app.launch()
        enroll(origin, code)

        open(Self.from)
        sendTo()
        XCTAssertTrue(says { $0.hasPrefix(line + "\n\nSession summary:\n") }, "the line, then the summary: \(words)")
        keep("send-to")
        let used = by.label
        choose("No summary")
        XCTAssertTrue(says { $0.hasPrefix(line) && !$0.contains("Session summary:") }, "the line without a summary: \(words)")
        keep("no-summary")
        app.buttons["Cancel"].firstMatch.tap()

        sendTo()
        XCTAssertTrue(says { $0.hasPrefix(line) }, "the line: \(words)")
        XCTAssertTrue(by.label.contains("No summary"), "still what was picked last: \(by.label)")
        XCTAssertFalse(words.contains("Session summary:"), words)
        // Back to the one it began with, for whoever looks at this host next.
        let name = used.replacingOccurrences(of: "Summary by, ", with: "")
        choose(name)
        XCTAssertTrue(says { $0.hasPrefix(line + "\n\nSession summary:\n") }, "asked for again: \(words)")
        choose(Self.to, in: target)
        app.buttons["Send"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Send To"].waitForNonExistence(timeout: 20), "sent")

        back()
        open(Self.to)
        // The agent answers at length: up to the message itself, by its tick on the edge.
        let tick = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Message ' AND label CONTAINS %@", line)).firstMatch
        XCTAssertTrue(tick.waitForExistence(timeout: 30), "the message is in the conversation:\n\(app.debugDescription)")
        tick.tap()
        try await Task.sleep(for: .seconds(1))
        // Its label begins with the space after the agent's logo.
        let link = app.links.matching(NSPredicate(format: "label CONTAINS %@", Self.from)).firstMatch
        XCTAssertTrue(link.waitForExistence(timeout: 10) && link.isHittable, "the session's name is a link in it:\n\(app.debugDescription)")
        keep("in-the-chat")
        // On its words a tap shows the message's menu; on the link it opens the session, and no menu.
        let menu = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Edit & Send Again'")).firstMatch
        link.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5)).withOffset(CGVector(dx: 0, dy: 80)).tap()
        XCTAssertTrue(menu.waitForExistence(timeout: 5), "the message's menu, on its words")
        link.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5)).withOffset(CGVector(dx: 0, dy: 220)).tap()
        XCTAssertTrue(menu.waitForNonExistence(timeout: 5), "put away by a tap elsewhere")
        try await Task.sleep(for: .seconds(1))
        link.tap()
        XCTAssertTrue(isOpen(Self.from), "it opens the session it names")
        keep("opened")
    }

    /// Hebrew, read from the right, the link at its end: its press was at the mirror of its place, so the link showed the
    /// message's menu and the empty room beside it opened the session.
    func testALinkInARightToLeftMessageOpensItsSession() async throws {
        guard let origin = environment["AH_DEMO_ORIGIN"], let code = environment["AH_DEMO_CODE"], let token = environment["AH_DEMO_TOKEN"], let url = URL(string: origin) else {
            throw XCTSkip("Set TEST_RUNNER_AH_DEMO_ORIGIN, TEST_RUNNER_AH_DEMO_CODE and TEST_RUNNER_AH_DEMO_TOKEN: a demo host.")
        }
        let host = DemoHost(origin: url, token: token)
        let words = "תראה לי בבקשה מה קורה עם השינוי אצל"
        try await host.send(Self.to, ["\(words) #\(try await host.uid(Self.third))"])
        app.launchArguments += ["-AHFreshWindow", "-AHTouchOnly"]
        app.launch()
        enroll(origin, code)
        open(Self.to)
        let tick = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Message ' AND label CONTAINS 'תראה לי'")).firstMatch
        XCTAssertTrue(tick.waitForExistence(timeout: 30), "the message is in the conversation:\n\(app.debugDescription)")
        tick.tap()
        try await Task.sleep(for: .seconds(1))
        // The agent's answer names that session too, and its links open without this: the one in the message is the highest.
        let links = app.links.matching(NSPredicate(format: "label CONTAINS %@", Self.third))
        XCTAssertTrue(links.firstMatch.waitForExistence(timeout: 10), "the session's name is a link in it:\n\(app.debugDescription)")
        let all = links.allElementsBoundByIndex.map(\.frame)
        let link = try XCTUnwrap(all.min { $0.minY < $1.minY })
        let screen = app.windows.firstMatch.frame
        XCTAssertTrue(screen.insetBy(dx: 0, dy: 60).contains(link), "it's in sight: \(link) of \(all)")
        keep("right-to-left")
        // On an iPad it goes on in a second line, and the middle of its frame is on the words before it: at the right of
        // its last line it is the link on both.
        let press = CGVector(dx: link.maxX - 30, dy: link.maxY - 10)
        app.coordinate(withNormalizedOffset: .zero).withOffset(press).tap()
        print("pressed at \(press), the link \(link), of \(all)")
        XCTAssertTrue(isOpen(Self.third), "it opens the session it names")
    }

    // MARK: Steps

    private var editor: XCUIElement { app.textViews["send-to-text"].firstMatch }
    private var words: String { editor.value as? String ?? "" }
    private var by: XCUIElement { app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Summary by'")).firstMatch }
    private var target: XCUIElement { app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'To,'")).firstMatch }

    private func says(_ what: (String) -> Bool) -> Bool {
        let end = Date().addingTimeInterval(25)
        while Date() < end {
            if editor.exists, what(words) { return true }
            Thread.sleep(forTimeInterval: 0.3)
        }
        return false
    }

    private func sendTo() {
        app.buttons["Session menu"].firstMatch.tap()
        let item = app.buttons["Send To…"].firstMatch
        XCTAssertTrue(item.waitForExistence(timeout: 8), "Send To… in the session's menu")
        item.tap()
        XCTAssertTrue(editor.waitForExistence(timeout: 10), "the sheet")
    }

    private func choose(_ name: String, in picker: XCUIElement? = nil) {
        (picker ?? by).tap()
        let item = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
        XCTAssertTrue(item.waitForExistence(timeout: 8), "\(name) in the menu")
        item.tap()
        Thread.sleep(forTimeInterval: 0.6)
    }

    private func open(_ title: String) {
        let row = app.descendants(matching: .any).matching(identifier: "session:\(title)").firstMatch
        app.reach(row)
        XCTAssertTrue(row.waitForExistence(timeout: 10), "\(title) in the list")
        row.tap()
        XCTAssertTrue(app.textViews["composer"].waitForExistence(timeout: 15), "\(title) is open")
    }

    /// Its name at the top: in the navigation bar on a phone, in the conversation's own header on an iPad.
    private func isOpen(_ title: String) -> Bool {
        let end = Date().addingTimeInterval(15)
        while Date() < end {
            if app.staticTexts.matching(NSPredicate(format: "label == %@", title)).allElementsBoundByIndex.contains(where: { $0.exists && $0.frame.midY < 110 }) { return true }
            Thread.sleep(forTimeInterval: 0.4)
        }
        return false
    }

    /// To the list again, on a phone; an iPad has it beside the conversation.
    private func back() {
        guard UIDevice.current.userInterfaceIdiom == .phone else { return }
        app.navigationBars.buttons.element(boundBy: 0).tap()
        Thread.sleep(forTimeInterval: 1)
    }

    private func keep(_ name: String) {
        Thread.sleep(forTimeInterval: 0.8)
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func enroll(_ origin: String, _ code: String) {
        let address = app.textFields["hostAddress"]
        if address.waitForExistence(timeout: 4) {
            address.tap()
            address.typeText(origin)
            let field = app.textFields["setupCode"]
            field.tap()
            field.typeText(code)
            app.buttons["connectHost"].tap()
            XCTAssertTrue(address.waitForNonExistence(timeout: 20), "pairing with the demo host")
        }
        if app.tabBars.buttons["Inbox"].waitForExistence(timeout: 5) { app.tabBars.buttons["Inbox"].tap() }
    }
}
