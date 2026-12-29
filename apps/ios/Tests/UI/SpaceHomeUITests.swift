import UIKit
import XCTest

/// A Space's home on a phone: its sessions straight under its title, not under a card of its
/// folder, projects and tabs and a Chief of Staff pitch. Its own things (Files, Tasks,
/// Knowledge, a Chief, its settings) are its menu's, in the bar; its notes a tap away. Against
/// a demo host (scripts/demo/host.mjs) with a Space that has sessions, notes and no Chief:
///
///     TEST_RUNNER_AH_DEMO_ORIGIN=http://127.0.0.1:47681 TEST_RUNNER_AH_DEMO_CODE=<setup code> \
///     TEST_RUNNER_AH_PORTAL_SPACE='<the Space’s name>' xcodebuild test … \
///     -only-testing:AgentHubNativeUITests/SpaceHomeUITests
///
/// TEST_RUNNER_AH_TOUR_OUT=<folder on the Mac> also keeps the screenshots there.
@MainActor
final class SpaceHomeUITests: XCTestCase {
    private let environment = ProcessInfo.processInfo.environment

    func testSessionsComeFirst() throws {
        let (app, space) = try openSpace()
        let window = app.windows.firstMatch.frame
        let menu = app.buttons["space-menu"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 10), "the Space's menu in the bar")
        let sessions = app.segmentedControls.buttons["Sessions"].firstMatch
        let notes = app.segmentedControls.buttons["Notes"].firstMatch
        XCTAssertTrue(sessions.waitForExistence(timeout: 5), "Sessions, by the title")
        XCTAssertTrue(notes.exists, "Notes, beside it")
        XCTAssertLessThan(notes.frame.maxY, window.height * 0.4, "the switch near the top, the sessions right under it")
        let title = app.descendants(matching: .any)["inbox-project"].firstMatch
        XCTAssertEqual(notes.frame.midY, title.frame.midY, accuracy: 12, "the switch on the title's line")


        // What used to stand over the sessions is gone from the list.
        XCTAssertFalse(app.descendants(matching: .any)["space-portal-tabs"].exists, "no tab strip")
        XCTAssertFalse(app.descendants(matching: .any)["space-portal-path"].exists, "no folder card")
        XCTAssertFalse(app.buttons["space-chief-banner-start"].exists, "no Chief of Staff pitch")
        keep(app, "space-home")

        // The Space's menu: its tools, a Chief, its settings (a menu's items go by their names).
        menu.tap()
        for item in ["Files", "Tasks", "Knowledge", "Context", "Start Chief of Staff…", "Space Settings…"] {
            XCTAssertTrue(app.buttons[item].firstMatch.waitForExistence(timeout: 5), "\(item) in the Space's menu")
        }
        keep(app, "space-menu")
        app.buttons["Files"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["\(space) Files"].waitForExistence(timeout: 8), "Files in a sheet")
        keep(app, "space-files")
        app.navigationBars["\(space) Files"].buttons.firstMatch.tap()
        XCTAssertTrue(notes.waitForExistence(timeout: 5), "back on the Space")

        // Its notes, a tap away: the Space's own, with New Note.
        notes.tap()
        XCTAssertTrue(app.buttons["space-notes-new"].firstMatch.waitForExistence(timeout: 5), "the Space's notes")
        XCTAssertTrue(notes.isSelected, "Notes chosen")
        keep(app, "space-notes")
        sessions.tap()
        XCTAssertFalse(app.buttons["space-notes-new"].exists, "the sessions again")
    }

    /// A phone's search is the tab bar's Search at its end, not a field over the title: tapped,
    /// the search field at the screen's foot, over the tab bar, ✕ beside it, rises with the
    /// keyboard. A session found opens over it and Back comes back to it; ✕ goes back to
    /// the tab you were on, the search put away.
    func testSearchIsTheTabBarsOwn() throws {
        guard environment["AH_DEMO_ORIGIN"] != nil else {
            throw XCTSkip("Set TEST_RUNNER_AH_DEMO_ORIGIN and TEST_RUNNER_AH_DEMO_CODE (a demo host).")
        }
        let app = try launch()
        let window = app.windows.firstMatch.frame
        let title = app.descendants(matching: .any)["inbox-project"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 20), "the Inbox's title")
        let rows = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'session:'"))
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 10), "the host's sessions")
        let search = app.textFields["inbox-search"].firstMatch
        XCTAssertFalse(search.exists, "no search on the page")
        let inbox = app.tabBars.buttons["Inbox"].firstMatch
        let review = app.tabBars.buttons["Review"].firstMatch
        let tab = app.tabBars.buttons["Search"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 5), "Search in the tab bar")
        XCTAssertGreaterThan(tab.frame.minX, max(inbox.frame.maxX, review.frame.maxX), "at the bar's end, after the tabs")
        keep(app, "search-tab")

        // From Review: the field at the foot, the keyboard up and typing into it.
        review.tap()
        tab.tap()
        XCTAssertTrue(search.waitForExistence(timeout: 5), "the search field")
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5), "the keyboard up")
        XCTAssertTrue(search.value(forKey: "hasKeyboardFocus") as? Bool ?? false, "the caret in the search")
        XCTAssertGreaterThan(search.frame.minY, window.height * 0.4, "at the screen's foot")
        XCTAssertLessThanOrEqual(search.frame.maxY, keyboard.frame.minY + 1, "over the keyboard")
        XCTAssertTrue(app.staticTexts["Search"].exists, "the page's title")
        // A word the demo host's sessions answer to: its Shell session.
        app.typeText("shell")
        XCTAssertEqual(search.value as? String, "shell", "typing goes into it")
        // Search chosen in the tab bar (under the keyboard); ✕ beside the field.
        XCTAssertTrue(tab.isSelected, "Search chosen")
        let close = app.buttons["Close"].firstMatch
        XCTAssertTrue(close.exists, "✕")
        XCTAssertGreaterThan(close.frame.minX, search.frame.maxX - 1, "on the field's right")
        XCTAssertEqual(close.frame.midY, search.frame.midY, accuracy: 4, "on its line")
        keep(app, "search-typing")

        // The list dragged: the keyboard goes down, the field stays at the foot with ✕ beside it.
        let list = app.collectionViews.firstMatch
        list.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4)).press(forDuration: 0.05, thenDragTo: list.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)))
        XCTAssertTrue(keyboard.waitForNonExistence(timeout: 5), "the keyboard down")
        XCTAssertTrue(search.exists, "the search still there")
        XCTAssertEqual(search.value as? String, "shell", "its words kept")
        XCTAssertGreaterThan(search.frame.minY, window.height * 0.8, "at the foot")
        XCTAssertTrue(close.exists, "✕ beside it")
        XCTAssertEqual(close.frame.midY, search.frame.midY, accuracy: 4, "on its line")
        XCTAssertLessThanOrEqual(search.frame.maxY, tab.frame.minY + 1, "over the tab bar")
        keep(app, "search-resting")

        // A session found opens over it; Back comes back to the search as it was.
        let found = rows.firstMatch
        XCTAssertTrue(found.waitForExistence(timeout: 5), "a session found")
        found.tap()
        let back = app.navigationBars.buttons.element(boundBy: 0)
        XCTAssertTrue(back.waitForExistence(timeout: 8), "the session, pushed")
        XCTAssertTrue(search.waitForNonExistence(timeout: 5), "the search under it")
        keep(app, "search-session")
        back.tap()
        XCTAssertTrue(search.waitForExistence(timeout: 5), "back on the search")
        XCTAssertEqual(search.value as? String, "shell", "as it was")

        // ✕: back to Review, the search put away and Search at the bar's end again.
        close.tap()
        XCTAssertTrue(search.waitForNonExistence(timeout: 5), "the search put away")
        XCTAssertTrue(review.waitForExistence(timeout: 5), "the tabs back")
        XCTAssertTrue(review.isSelected, "on Review")
        XCTAssertTrue(tab.exists, "Search at the bar's end")
        keep(app, "search-left")
    }

    /// Search keeps to the Space the Inbox is narrowed to, and says so: under its title, and
    /// in its field until something's typed.
    func testSearchSaysItsSpace() throws {
        let (app, space) = try openSpace()
        let tab = app.tabBars.buttons["Search"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 5), "Search in the tab bar")
        tab.tap()
        let search = app.textFields["inbox-search"].firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 5), "the search field")
        XCTAssertTrue(app.staticTexts["In \(space)."].waitForExistence(timeout: 5), "the Space under the title")
        XCTAssertEqual(search.placeholderValue, "Search \(space)", "the Space in the field")
        keep(app, "search-space")
        // ✕: the search done, back on the tab it was opened from; back on the Inbox, put back on the whole of it
        // (the other tests start there).
        app.buttons["Close"].firstMatch.tap()
        let inbox = app.tabBars.buttons["Inbox"].firstMatch
        XCTAssertTrue(inbox.waitForExistence(timeout: 5), "the tabs")
        keep(app, "search-closed")
        inbox.tap()
        let title = app.descendants(matching: .any)["inbox-project"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 5), "the Inbox")
        title.tap()
        let all = app.buttons.matching(NSPredicate(format: "label == 'All Sessions' OR label == 'All Spaces'")).firstMatch
        if all.waitForExistence(timeout: 5) { all.tap() }
    }

    /// A Space's New Note is a box at the screen's foot, as a chat's is, over the tab bar;
    /// tapped, the new note opens with the keyboard up.
    func testNewNoteIsABoxAtTheFoot() throws {
        let (app, space) = try openSpace()
        let window = app.windows.firstMatch.frame
        let notes = app.segmentedControls.buttons["Notes"].firstMatch
        XCTAssertTrue(notes.waitForExistence(timeout: 10), "Notes, by the title")
        notes.tap()
        let box = app.buttons["space-notes-new"].firstMatch
        XCTAssertTrue(box.waitForExistence(timeout: 5), "the box")
        XCTAssertEqual(box.label, "New Note in \(space)")
        XCTAssertGreaterThan(box.frame.minY, window.height * 0.7, "at the screen's foot")
        let inbox = app.tabBars.buttons["Inbox"].firstMatch
        if inbox.exists { XCTAssertLessThanOrEqual(box.frame.maxY, inbox.frame.minY, "over the tab bar") }
        keep(app, "space-notes-box")

        box.tap()
        XCTAssertTrue(app.descendants(matching: .any)["note-editor"].firstMatch.waitForExistence(timeout: 8), "the new note")
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "the keyboard up")
        keep(app, "space-note-new")
    }

    /// Typed into, a note says where it's kept: in the bar as it's typed, on Done, and on the
    /// way back. The note is this test's own: it needs none on the demo host.
    func testANoteSaysItsSaved() throws {
        let (app, _) = try openSpace()
        let notes = app.segmentedControls.buttons["Notes"].firstMatch
        XCTAssertTrue(notes.waitForExistence(timeout: 10), "Notes, by the title")
        notes.tap()
        let box = app.buttons["space-notes-new"].firstMatch
        XCTAssertTrue(box.waitForExistence(timeout: 5), "New Note")
        box.tap()
        let new = app.descendants(matching: .any)["note-editor"].firstMatch
        XCTAssertTrue(new.waitForExistence(timeout: 8), "the new note")
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "the keyboard up")
        new.typeText("Kept.")
        app.buttons["note-done"].firstMatch.tap()
        XCTAssertTrue(notes.waitForExistence(timeout: 5), "back on the Space")

        let note = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'note:'")).firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 5), "a note in the Space")
        note.tap()

        let editor = app.descendants(matching: .any)["note-editor"].firstMatch
        XCTAssertTrue(editor.waitForExistence(timeout: 8), "the note's text")
        editor.tap()
        editor.typeText(" One more line.")
        let saved = NSPredicate(format: "label BEGINSWITH 'Saved to '")
        XCTAssertTrue(app.navigationBars.staticTexts.matching(saved).firstMatch.waitForExistence(timeout: 5), "the bar says where it's saved")
        let done = app.buttons["note-done"].firstMatch
        XCTAssertTrue(done.exists, "Done in the bar")
        XCTAssertTrue(done.label.hasPrefix("Done, Saved to "), "Done says where it's saved")
        keep(app, "note-saved")

        done.tap()
        XCTAssertTrue(notes.waitForExistence(timeout: 5), "back on the Space")
        XCTAssertTrue(app.staticTexts.matching(saved).firstMatch.waitForExistence(timeout: 3), "the way back says it's saved")
        keep(app, "note-left")
    }

    /// A Chief is quiet: over its Space's sessions, once, its session's row, its box (the session's own
    /// composer) and one line for its workers; nothing else says who's managed. Against a Space on the demo
    /// host with a Chief and workers: TEST_RUNNER_AH_CHIEF_SPACE='<the Space's name>'.
    func testAChiefIsQuiet() throws {
        guard let name = environment["AH_CHIEF_SPACE"], !name.isEmpty else {
            throw XCTSkip("Set TEST_RUNNER_AH_CHIEF_SPACE (a Space with a Chief on the demo host) and a demo host.")
        }
        let (app, _) = try openSpace(name)
        let open = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'session:' AND label CONTAINS 'Chief of Staff'")).firstMatch
        XCTAssertTrue(open.waitForExistence(timeout: 10), "the Chief's row over the sessions")
        let chief = String(open.identifier.dropFirst("session:".count))
        XCTAssertEqual(app.buttons.matching(identifier: open.identifier).count, 1, "once on the page")
        XCTAssertFalse(app.buttons["Open"].exists, "no Open button: the line opens it")
        XCTAssertFalse(app.staticTexts["Supervised"].exists, "no Supervised on its workers' rows")
        // The Chief owns the Space's sessions (features.spaceChief): nothing to adopt.
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'space-adopt-'")).firstMatch.exists, "no Adopt")

        // Its box is the session's composer: + to attach, the microphone, the text.
        let box = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'space-chief-quick-'")).firstMatch
        XCTAssertTrue(box.waitForExistence(timeout: 10), "the Chief's box")
        let field = box.textViews["composer"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10), "its text")
        XCTAssertTrue(box.buttons["Attach"].exists, "+ to attach")
        XCTAssertTrue(box.buttons["dictate"].exists, "the microphone")
        // A draft left in it (the host keeps one) is cleared first: the box is measured empty.
        if let left = field.value as? String, !left.isEmpty, left != field.placeholderValue {
            field.tap()
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: left.count))
        }
        XCTAssertLessThan(box.frame.height, 80, "a line, not a card")
        // The sessions start high on the screen: the title, the search and its switch, the
        // Chief, and then them, with nothing to say all's well between.
        let first = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'session:'")).firstMatch
        XCTAssertTrue(first.waitForExistence(timeout: 5), "the Space's sessions")
        // What waits for you stands before them, when something does: then that's what starts there.
        let asks = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Needs you, '")).firstMatch
        let top = asks.exists ? asks.frame.minY : first.frame.minY
        XCTAssertLessThan(top, app.windows.firstMatch.frame.height * 0.5, "\(asks.exists ? "what needs you" : "the first session") in the screen's top half")
        XCTAssertFalse(app.staticTexts["All caught up"].exists, "no All caught up: the sections say it")
        keep(app, "chief-line")

        // Its suggestions come up over it, and the box stays above the keyboard.
        field.tap()
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5), "the keyboard")
        field.typeText("Look at @")
        XCTAssertTrue(box.buttons.matching(NSPredicate(format: "label CONTAINS '.'")).firstMatch.waitForExistence(timeout: 8), "the Chief's files to pick")
        XCTAssertLessThanOrEqual(field.frame.maxY, keyboard.frame.minY + 1, "the box under the keyboard")
        keep(app, "chief-suggestions")
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 9) + "Anything blocked?")
        let send = box.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Send to ' OR label BEGINSWITH 'Queue for '")).firstMatch
        XCTAssertTrue(send.waitForExistence(timeout: 5), "Send, with words in the box")
        send.tap()
        let said = NSPredicate(format: "label == %@ OR label == %@", "Sent to \(chief)", "Queued for \(chief)")
        XCTAssertTrue(app.staticTexts.matching(said).firstMatch.waitForExistence(timeout: 8), "it says it went to \(chief)")
        XCTAssertEqual(field.value as? String ?? "", field.placeholderValue ?? "", "the box empty again")
        keep(app, "chief-sent")

        // A long paste is a chip over the words, as in the session's box (it went nowhere to be seen).
        UIPasteboard.general.string = (1...12).map { "Log line \($0) for the Chief." }.joined(separator: "\n")
        field.press(forDuration: 1.0)
        let paste = app.menuItems["Paste"].exists ? app.menuItems["Paste"] : app.buttons["Paste"]
        XCTAssertTrue(paste.waitForExistence(timeout: 5), "no Paste in the Chief's box")
        paste.tap()
        let chips = box.descendants(matching: .any)["composer-snippets"]
        XCTAssertTrue(chips.waitForExistence(timeout: 5), "a long paste into the Chief's box made no chip")
        XCTAssertFalse((field.value as? String ?? "").contains("Log line"), "the long paste went into the words")
        keep(app, "chief-chip")
        chips.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Remove '")).firstMatch.tap()
        XCTAssertTrue(chips.waitForNonExistence(timeout: 5), "the chip stayed after Remove")

        // A worker's header says nothing of who manages it.
        let worker = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'session:' AND identifier != %@", "session:\(chief)")).firstMatch
        app.swipeDown()
        // Its workers stand under it once its line opens them.
        let team = app.buttons["team:\(chief)"].firstMatch
        if team.waitForExistence(timeout: 5), !worker.exists, team.value as? String == "Collapsed" { team.tap() }
        XCTAssertTrue(worker.waitForExistence(timeout: 5), "a worker in the Space")
        worker.tap()
        // Open once the Inbox's title has gone: a worker may be an agent or a shell, and a shell
        // has no composer to wait for.
        XCTAssertTrue(app.descendants(matching: .any)["inbox-project"].firstMatch.waitForNonExistence(timeout: 10), "the worker open")
        XCTAssertFalse(app.staticTexts["Managed by"].exists, "no Managed by in a worker's header")
        keep(app, "worker")
    }

    /// A task said to be done whose last check failed says so and stands on top, whatever its
    /// urgency (TEST_RUNNER_AH_PORTAL_FAILED_TASK is its title, on the Space of the demo host; the
    /// host has another, more urgent one, open).
    func testADoneTaskWhoseCheckFailed() throws {
        guard let title = environment["AH_PORTAL_FAILED_TASK"], !title.isEmpty else {
            throw XCTSkip("Set TEST_RUNNER_AH_PORTAL_FAILED_TASK (a task on the demo host, done, its check failed).")
        }
        let (app, _) = try openSpace()
        let menu = app.buttons["space-menu"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 10), "the Space's menu in the bar")
        menu.tap()
        app.buttons["Tasks"].firstMatch.tap()
        let task = app.staticTexts[title].firstMatch
        XCTAssertTrue(task.waitForExistence(timeout: 10), "\(title) in the Space's tasks")
        keep(app, "space-tasks")
        let state = app.staticTexts["Says done, check failed"].firstMatch
        XCTAssertTrue(state.exists, "its state says both")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Check failed'")).firstMatch.exists, "and what the check came to")
        let other = app.staticTexts["In progress"].firstMatch
        XCTAssertTrue(other.exists, "an open task beside it")
        XCTAssertLessThan(state.frame.maxY, other.frame.minY, "on top")
    }

    /// The app on the demo host, the Inbox narrowed to the Space.
    private func openSpace(_ name: String? = nil) throws -> (XCUIApplication, String) {
        guard let space = name ?? environment["AH_PORTAL_SPACE"], !space.isEmpty else {
            throw XCTSkip("Set TEST_RUNNER_AH_PORTAL_SPACE (a Space on the demo host) and a demo host.")
        }
        let app = try launch()
        let title = app.descendants(matching: .any)["inbox-project"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 20), "the Inbox's title menu")
        title.tap()
        let entry = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", space)).firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 8), "\(space) in the Inbox's menu")
        entry.tap()
        return (app, space)
    }

    /// The app on the demo host, paired.
    private func launch() throws -> XCUIApplication {
        continueAfterFailure = true
        let app = XCUIApplication()
        app.launchArguments += ["-AHFreshWindow", "-AHTouchOnly"]
        app.launch()
        try enrollIfNeeded(app)
        return app
    }

    private func keep(_ app: XCUIApplication, _ name: String) {
        let shot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let folder = environment["AH_TOUR_OUT"] {
            try? shot.pngRepresentation.write(to: URL(fileURLWithPath: folder).appendingPathComponent("\(name)-\(Int(app.windows.firstMatch.frame.width))pt.png"))
        }
    }

    /// A fresh install pairs with the demo host using the setup code it was given.
    private func enrollIfNeeded(_ app: XCUIApplication) throws {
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
