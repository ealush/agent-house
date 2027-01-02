import AVFoundation
import UIKit
import UniformTypeIdentifiers
import XCTest

/// Where things are on the conversation screen, against a demo host (scripts/demo/host.mjs) that the
/// tests drive themselves: a long conversation, a turn streaming in (the demo agent's `/stream` and
/// `/burst`), a queue of a dozen. Each test asserts geometry, not existence:
/// - the bar stands on the keyboard (no gap, no overlap) or on the bottom edge;
/// - the queue stays inside the screen and under the navigation bar;
/// - the transcript is drawn, judged from the screenshot's pixels, because a blank transcript still
///   lists its rows to accessibility;
/// - what you're reading stays where it is.
///
/// Skipped unless a demo host is given, with its signed-in device's token for driving the session:
///
///     TEST_RUNNER_AH_LAYOUT=1 TEST_RUNNER_AH_DEMO_ORIGIN=http://127.0.0.1:47691 \
///     TEST_RUNNER_AH_DEMO_CODE=<scripts/demo/code.mjs> TEST_RUNNER_AH_DEMO_TOKEN=<demo.json you> \
///     xcodebuild test … -only-testing:AgentHubNativeUITests/ConversationLayoutUITests
///
/// TEST_RUNNER_AH_TOUR_OUT=<folder on the Mac> also keeps the screenshots taken along the way there.
@MainActor
final class ConversationLayoutUITests: XCTestCase {
    private let environment = ProcessInfo.processInfo.environment
    private var app: XCUIApplication!
    private var host: DemoHost!
    /// The demo's orbit-api session (its agent takes `/stream`, `/burst`, `/stubborn` and `/long`), and another.
    private static let main = "Users latency"
    private static let other = "Welcome flow"

    override func setUp() async throws {
        guard environment["AH_LAYOUT"] == "1", let origin = environment["AH_DEMO_ORIGIN"].flatMap(URL.init(string:)),
              let token = environment["AH_DEMO_TOKEN"], environment["AH_DEMO_CODE"] != nil else {
            throw XCTSkip("Set TEST_RUNNER_AH_LAYOUT=1 and a demo host (origin, setup code, its device's token).")
        }
        continueAfterFailure = false
        host = DemoHost(origin: origin, token: token)
        // The last test's app ends first: still running, it could save its draft after the reset
        // that empties it, and this test would open on the other's words.
        XCUIApplication().terminate()
        // Each test starts from a quiet session: no turn running, nothing queued.
        try await host.reset(Self.main)
        try await host.reset(Self.other)
        app = XCUIApplication()
        app.launchArguments += ["-AHFreshWindow", "-AHTouchOnly", "-AHLayoutProbe"]
        app.launch()
        try enroll()
    }

    override func tearDown() {
        // The next test's setUp quiets the session; here only what outlives the app.
        XCUIDevice.shared.orientation = .portrait
    }

    // MARK: The tests (numbered as in the plan: docs/native/CONVERSATION-LAYOUT.md)

    /// 1. Open a conversation and focus the composer.
    func test01OpenAndFocus() async throws {
        try await host.send(Self.main, ["/long 40"])
        open(Self.main)
        assertBarOnEdge("opened")
        assertTranscriptDrawn("opened")
        focusComposer()
        assertBarOnKeyboard("focused")
        assertTranscriptDrawn("focused")
    }

    /// 2. The keyboard up and down, again and again: the bar lands on it each time, at one width.
    func test02KeyboardUpAndDown() throws {
        open(Self.main)
        var columns: Set<Int> = []
        for round in 1...5 {
            focusComposer()
            assertBarOnKeyboard("up \(round)")
            columns.insert(Int(dock.frame.minX.rounded()) * 10_000 + Int(dock.frame.width.rounded()))
            dismissKeyboardByTap()
            assertBarOnEdge("down \(round)")
            columns.insert(Int(dock.frame.minX.rounded()) * 10_000 + Int(dock.frame.width.rounded()))
        }
        XCTAssertEqual(columns.count, 1, "the bar changed its width or place across the keyboard going up and down")
        assertTranscriptDrawn("after the rounds")
    }

    /// 3. Typing line after line: the box grows up to its most, then scrolls inside, and stays on the keyboard.
    func test03MultilineToMaxHeight() throws {
        open(Self.main)
        focusComposer()
        var heights: [CGFloat] = []
        for line in 1...16 {
            composer.typeText(line == 1 ? "Line 1" : "\nLine \(line)")
            heights.append(box.frame.height)
            assertBarOnKeyboard("line \(line)")
        }
        for (a, b) in zip(heights, heights.dropFirst()) {
            XCTAssertGreaterThanOrEqual(b, a - 0.5, "the box shrank while the text grew: \(heights)")
        }
        XCTAssertGreaterThan(heights.last!, heights.first! + 40, "the box didn't grow with the text: \(heights)")
        XCTAssertEqual(heights.suffix(4).max()! - heights.suffix(4).min()!, 0, accuracy: 0.5, "the box kept growing past its most: \(heights)")
        // The conversation keeps a usable share of the screen.
        XCTAssertGreaterThan(dock.frame.minY - topEdge, 120, "the box left the conversation \(dock.frame.minY - topEdge) pt")
        assertTranscriptDrawn("sixteen lines")
    }

    /// 4. Paste text, then two pictures: the pictures go in the box, inside the bar, on the keyboard.
    func test04PasteTextAndImages() throws {
        open(Self.main)
        focusComposer()
        UIPasteboard.general.string = "Pasted words that run on long enough to wrap onto a second line in the box."
        paste()
        XCTAssertTrue((composer.value as? String ?? "").contains("Pasted words"), "the pasted text isn't in the box")
        UIPasteboard.general.images = [Self.picture(.systemPink), Self.picture(.systemTeal)]
        paste()
        let strip = app.descendants(matching: .any)["attachments"]
        XCTAssertTrue(strip.waitForExistence(timeout: 10), "no attachment strip after pasting pictures")
        XCTAssertTrue(dock.frame.contains(strip.frame.insetBy(dx: 1, dy: 1)), "the pictures sit outside the bar: \(strip.frame) vs \(dock.frame)")
        assertBarOnKeyboard("pictures pasted")
        assertTranscriptDrawn("pictures pasted")
    }

    /// 28. The Inbox's menu opens with no keyboard, round after round, and Search and the box still
    /// raise it when tapped. The window's root held the keyboard for its key commands, and a menu's
    /// type-to-select brought the on-screen keyboard up behind it wherever a keyboard reads as
    /// attached but the screen's is what shows: a Simulator forwarding its Mac's, as this one runs,
    /// so not as the touch-only phone the other tests are. (A session's ⋯ there finds its box
    /// already focused, as a session opens with a keyboard attached.)
    func test28MenusOpenWithoutTheKeyboard() throws {
        // As the app opens (as a tour starts), not just after pairing, whose field had the keyboard last.
        app.terminate()
        app.launchArguments.removeAll { $0 == "-AHTouchOnly" }
        app.launch()
        let title = app.descendants(matching: .any)["inbox-project"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 15), "no Inbox title")
        settle(2)
        for round in 1...5 {
            title.tap()
            XCTAssertTrue(app.buttons["New Space…"].waitForExistence(timeout: 5), "the Inbox's menu didn't open (round \(round))")
            // It came up a moment after the menu: given the time to. On the screen, not just listed
            // (a keyboard put away stays in the tree, under the window's foot).
            settle(2)
            keep("inbox menu \(round)")
            XCTAssertFalse(keyboardOnScreen, "the keyboard came up with the Inbox's menu (round \(round))")
            closeMenu(app.buttons["New Space…"], tapping: CGVector(dx: 0.9, dy: 0.55))
        }
        if isPhone {
            app.tabBars.buttons["Search"].tap()
            XCTAssertTrue(keyboard.waitForExistence(timeout: 5), "Search didn't raise the keyboard")
            app.buttons["Close"].tap()
            XCTAssertTrue(keyboard.waitForNonExistence(timeout: 5), "the keyboard stayed after closing Search")
        }
        open(Self.main)
        focusComposer()
        keep("the box tapped after the menus")
    }

    /// 29. A session another device has open says so on its own row, and opens from it.
    func test29ContinueFromAnotherDeviceOpensTheSession() async throws {
        try await host.focus(Self.other, device: "Desk Mac")
        if isPhone, app.tabBars.buttons["Inbox"].exists { app.tabBars.buttons["Inbox"].tap() }
        let row = app.buttons["session:\(Self.other)"].firstMatch
        app.reach(row, unfolding: true)
        let said = expectation(for: NSPredicate(format: "label CONTAINS 'Open on Desk Mac'"), evaluatedWith: row)
        await fulfillment(of: [said], timeout: 15)
        keep("open-elsewhere")
        row.tap()
        XCTAssertTrue(composer.waitForExistence(timeout: 10), "its row didn't open \(Self.other)")
        XCTAssertTrue(app.staticTexts[Self.other].firstMatch.exists, "the session opened isn't \(Self.other)")
    }

    /// A tap outside a menu (at `point`, a fraction of the window) closes it.
    private func closeMenu(_ item: XCUIElement, tapping point: CGVector) {
        app.coordinate(withNormalizedOffset: point).tap()
        XCTAssertTrue(item.waitForNonExistence(timeout: 5), "the menu stayed open")
        settle(0.5)
    }

    /// 5. A queue of twelve, opened all the way: inside the screen, under the bar, and the box still there.
    func test05LargeQueueExpanded() async throws {
        try await host.send(Self.main, ["/stream 400"] + Self.queued(12))
        open(Self.main)
        focusComposer()
        XCTAssertTrue(tray.waitForExistence(timeout: 15), "no queue tray with twelve queued")
        expandQueue()
        assertQueueBounded("expanded")
        assertBarOnKeyboard("queue expanded")
        XCTAssertTrue(composer.isHittable, "the box is covered with the queue open")
        assertTranscriptDrawn("queue expanded")
    }

    /// 35. A queue that has waited a minute says how long, and what it waits for (the host's
    /// `queueHeld`): behind a running turn, that turn.
    func test35QueueSaysHowLongItWaited() async throws {
        try await host.send(Self.main, ["/stream 400"] + Self.queued(2))
        settle(65)
        open(Self.main)
        XCTAssertTrue(tray.waitForExistence(timeout: 15), "no queue tray with two queued")
        let line = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Up next'")).firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 5))
        if (line.value as? String)?.hasPrefix("Folded") == true {
            line.tap()
            settle()
        }
        XCTAssertEqual(line.value as? String, "Open, Waited 1 min · Sent one by one when this turn ends")
        keep("queue waited")
    }

    /// 6. Add and remove queued messages with the keyboard up: the box doesn't move.
    func test06QueueEditsWithKeyboard() async throws {
        try await host.send(Self.main, ["/stream 400"] + Self.queued(10))
        open(Self.main)
        focusComposer()
        XCTAssertTrue(tray.waitForExistence(timeout: 15))
        let rest = box.frame.maxY
        app.buttons.matching(NSPredicate(format: "identifier == %@ OR label == %@", "Remove", "Remove")).firstMatch.tap()
        settle()
        XCTAssertEqual(box.frame.maxY, rest, accuracy: 1, "cancelling a queued message moved the box")
        assertBarOnKeyboard("cancelled one")
        composer.typeText("One more for the queue")
        app.buttons["Queue"].tap()
        settle()
        XCTAssertEqual(box.frame.maxY, rest, accuracy: 1, "queueing a message moved the box")
        assertBarOnKeyboard("queued one")
        assertQueueBounded("after edits")
    }

    /// 6b. A Send Now the host refuses (the agent didn't stop) says why, and still does once the
    /// tray has read the queue again: the message is still in it.
    func test06bRefusedSendNowSaysWhy() async throws {
        try await host.send(Self.main, ["/stubborn 400"] + Self.queued(2))
        open(Self.main)
        XCTAssertTrue(tray.waitForExistence(timeout: 15), "no queue tray with two queued")
        app.buttons["Send Now"].firstMatch.tap()
        let why = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Couldn’t send it now")).firstMatch
        // ah gives up on the stop after about six seconds.
        XCTAssertTrue(why.waitForExistence(timeout: 20), "a refused Send Now said nothing")
        XCTAssertTrue(why.label.contains("did not stop"), why.label)
        // Past the tray's next read of the queue (every three seconds).
        try await Task.sleep(for: .seconds(4))
        XCTAssertTrue(why.exists, "the tray's reload cleared why it wasn't sent")
        XCTAssertEqual(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Queued follow-up'")).count, 2, "the message left the queue")
        keep("refused")
    }

    /// 6c. A message that joins the queue moves the others up: a finger on its way to one's Remove takes out no other.
    func test06cRemoveTakesNoTapWhereAnotherRowJustStood() async throws {
        try await host.send(Self.main, ["/stream 400", "First follow-up", "Second follow-up"])
        app.terminate()
        app.launchArguments += ["-AHAnswerMoment", "30"]
        app.launch()
        open(Self.main)
        let removes = tray.buttons.matching(identifier: "Remove")
        XCTAssertTrue(removes.element(boundBy: 1).waitForExistence(timeout: 15), "no queue of two")
        settle(1.5)
        let first = removes.element(boundBy: 0).frame, point = CGPoint(x: first.midX, y: first.midY)
        try await host.send(Self.main, ["Third follow-up"])
        for _ in 0..<60 where !removes.element(boundBy: 1).frame.contains(point) { settle(0.25) }
        XCTAssertTrue(removes.element(boundBy: 1).frame.contains(point), "the second row isn't where the first one stood")
        let there = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: point.x, dy: point.y))
        there.tap()
        settle(2)
        var left = try await host.queued(Self.main)
        XCTAssertEqual(left, ["First follow-up", "Second follow-up", "Third follow-up"], "it took out the one that slid there")
        // Where it has stood, it's that one's Remove.
        settle(32)
        there.tap()
        settle(4)
        left = try await host.queued(Self.main)
        XCTAssertEqual(left, ["First follow-up", "Third follow-up"])
    }

    /// 7. Folding the queue doesn't move the box.
    func test07CollapseQueueKeepsBox() async throws {
        try await host.send(Self.main, ["/stream 400"] + Self.queued(12))
        open(Self.main)
        focusComposer()
        XCTAssertTrue(tray.waitForExistence(timeout: 15))
        expandQueue()
        let rest = box.frame
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Up next'")).firstMatch.tap()
        settle()
        XCTAssertEqual(box.frame.maxY, rest.maxY, accuracy: 1, "folding the queue moved the box")
        XCTAssertEqual(box.frame.minX, rest.minX, accuracy: 1)
        assertBarOnKeyboard("queue folded")
        assertTranscriptDrawn("queue folded")
    }

    /// 8. Another session with the keyboard up: its own conversation, its own draft, and the draft
    /// left in the first is still there on coming back.
    func test08SwitchSessionsWithKeyboard() throws {
        open(Self.main)
        focusComposer()
        composer.typeText("Draft for the first")
        back()
        open(Self.other)
        focusComposer()
        assertBarOnKeyboard("second session")
        assertTranscriptDrawn("second session")
        XCTAssertFalse((composer.value as? String ?? "").contains("Draft for the first"), "the first session's draft showed in the second")
        back()
        open(Self.main, keepDraft: true)
        XCTAssertTrue((composer.value as? String ?? "").contains("Draft for the first"), "the draft was lost going to another session and back")
        assertTranscriptDrawn("back to the first")
    }

    /// 9. Another model from the settings: the draft and the queue stay as they were.
    func test09SwitchModelKeepsState() async throws {
        try await host.send(Self.main, ["/stream 400"] + Self.queued(4))
        open(Self.main)
        focusComposer()
        composer.typeText("Draft that outlives a model change")
        XCTAssertTrue(tray.waitForExistence(timeout: 15))
        app.buttons["Show session settings"].tap()
        // The chip is a menu, labelled "Model, <value>"; its choices are toggles.
        let model = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Model, '")).firstMatch
        XCTAssertTrue(model.waitForExistence(timeout: 5), "no model chip in the settings")
        model.tap()
        let choice = app.descendants(matching: .any).matching(NSPredicate(format: "(label CONTAINS 'Sonnet' OR label CONTAINS 'Haiku') AND NOT (label BEGINSWITH 'Model, ')")).firstMatch
        XCTAssertTrue(choice.waitForExistence(timeout: 5), "no other model to pick")
        choice.tap()
        settle()
        XCTAssertTrue((composer.value as? String ?? "").contains("Draft that outlives"), "changing the model lost the draft")
        XCTAssertTrue(tray.exists, "changing the model lost the queue")
        assertTranscriptDrawn("model changed")
    }

    /// 10. Typing while the transcript streams: the bar holds still, and the newest step stays in view.
    func test10StreamWhileTyping() async throws {
        try await host.send(Self.main, ["/stream 200"])
        open(Self.main)
        focusComposer()
        let rest = dock.frame
        let before = transcriptWords()
        for word in ["streaming", "under", "the", "box", "while", "typing", "a", "few", "words"] {
            composer.typeText(word + " ")
            settle(0.6)
            XCTAssertEqual(dock.frame.maxY, rest.maxY, accuracy: 1, "the box moved while the transcript streamed")
        }
        assertBarOnKeyboard("typed while streaming")
        // Following the turn: what's in view moved on, and the transcript is held at its end.
        XCTAssertNotEqual(transcriptWords(), before, "the transcript didn't move on as the turn streamed")
        if let anchor = (probe()?.json["transcript"] as? [String: Any])?["anchor"] as? String {
            XCTAssertEqual(anchor, "end", "the transcript let go of the end while it streamed")
        }
        assertTranscriptDrawn("while streaming")
    }

    /// 11. Reading back while the turn streams on: what you're reading stays where it is.
    func test11ScrollBackWhileStreaming() async throws {
        try await host.send(Self.main, ["/long 30"])
        try await Task.sleep(for: .seconds(2))
        try await host.send(Self.main, ["/stream 200"])
        open(Self.main)
        transcript.swipeDown()
        transcript.swipeDown()
        settle(1.5)
        let reading = try XCTUnwrap(middleText(), "nothing to read in the middle of the transcript")
        let label = reading.label, before = reading.frame.minY
        settle(6)
        let after = transcriptTexts().first { $0.label == label }
        XCTAssertNotNil(after, "what was being read left the screen as the turn streamed on")
        if let after { XCTAssertEqual(after.frame.minY, before, accuracy: 4, "what was being read moved \(after.frame.minY - before) pt as the turn streamed on") }
        assertTranscriptDrawn("reading back")
    }

    /// 12. Away from the session and back: where you were reading is where it opens.
    func test12AwayAndBack() async throws {
        try await host.send(Self.main, ["/long 30"])
        open(Self.main)
        transcript.swipeDown()
        transcript.swipeDown()
        settle(1.5)
        let reading = try XCTUnwrap(middleText())
        let label = reading.label
        back()
        // An iPad's sidebar stays: away is another session in its place.
        if !isPhone { open(Self.other) }
        open(Self.main)
        settle(1.5)
        XCTAssertNotNil(transcriptTexts().first { $0.label == label }, "came back somewhere else than where it was left")
        assertTranscriptDrawn("back again")
    }

    /// 13. Turning the phone with the keyboard up, and back.
    func test13RotateWithKeyboard() throws {
        open(Self.main)
        focusComposer()
        XCUIDevice.shared.orientation = .landscapeLeft
        settle(1.5)
        if keyboardUp { assertBarOnKeyboard("landscape") } else { assertBarOnEdge("landscape") }
        assertTranscriptDrawn("landscape", minimumHeight: 20)
        XCUIDevice.shared.orientation = .portrait
        settle(1.5)
        if keyboardUp { assertBarOnKeyboard("portrait again") } else { assertBarOnEdge("portrait again") }
        assertTranscriptDrawn("portrait again")
    }

    /// 15. Dragging the keyboard away with the transcript: it goes, and the bar comes down with it.
    func test15InteractiveDismissal() throws {
        open(Self.main)
        focusComposer()
        let start = transcript.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.98))
        start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.1)
        settle(1.5)
        XCTAssertFalse(keyboardUp, "the keyboard stayed up after dragging it down")
        assertBarOnEdge("dragged away")
        assertTranscriptDrawn("dragged away")
    }

    /// 20. The phone locked with the keyboard up, then unlocked: the bar is on the keyboard if it
    /// came back, or on the bottom edge if it didn't — never over the space a gone keyboard left.
    func test20LockWithKeyboardUp() throws {
        open(Self.main)
        focusComposer()
        assertBarOnKeyboard("before locking")
        XCUIDevice.shared.perform(NSSelectorFromString("pressLockButton"))
        settle(2)
        // Wake, then unlock (no passcode on the simulator).
        XCUIDevice.shared.press(.home)
        settle(1)
        XCUIDevice.shared.press(.home)
        settle(1)
        app.activate()
        settle(2)
        if keyboardUp { assertBarOnKeyboard("unlocked, keyboard back") } else { assertBarOnEdge("unlocked, keyboard gone") }
        assertTranscriptDrawn("unlocked")
    }

    /// 21. Home with the keyboard up, then back to the app: the same.
    func test21AwayToHomeWithKeyboardUp() throws {
        open(Self.main)
        focusComposer()
        XCUIDevice.shared.press(.home)
        settle(2)
        app.activate()
        settle(2)
        if keyboardUp { assertBarOnKeyboard("back, keyboard back") } else { assertBarOnEdge("back, keyboard gone") }
        assertTranscriptDrawn("back")
    }

    /// 22. Light mode, a session's agent terminal: the bar over it is styled for the dark terminal
    /// (light title and buttons), so what's behind the bar is the terminal's dark, not the page's
    /// white, or its title is white on white.
    func test22TerminalHeaderInLightMode() throws {
        XCUIDevice.shared.appearance = .light
        // The simulator is left in light mode (XCTest takes no "unspecified" back).
        defer { XCUIDevice.shared.appearance = .light }
        open(Self.main)
        guard isPhone else { return try terminalUnderAnIPadsHeader() }
        app.buttons["Session menu"].tap()
        let terminal = app.buttons["Agent Terminal"].exists ? app.buttons["Agent Terminal"] : app.menuItems["Agent Terminal"]
        XCTAssertTrue(terminal.waitForExistence(timeout: 5), "no Agent Terminal in the session menu")
        terminal.tap()
        settle(2)
        let shot = XCUIScreen.main.screenshot()
        keep("terminal in light mode", shot)
        let bar = app.navigationBars.firstMatch.frame
        // The middle of the bar, under the title, clear of the round buttons at its ends.
        let band = CGRect(x: bar.minX + bar.width * 0.3, y: bar.minY + 4, width: bar.width * 0.4, height: max(8, bar.height - 8))
        let shade = Self.brightness(in: shot.image, region: band)
        XCTAssertLessThan(shade, 0.45, "behind the terminal's bar is \(Int(shade * 100))% bright: its light title can't be read")
        // Back to its messages: the session keeps the surface it was left on, and the next test
        // opens it expecting its conversation.
        app.buttons["Session menu"].tap()
        let messages = app.buttons["Messages"].exists ? app.buttons["Messages"] : app.menuItems["Messages"]
        if messages.waitForExistence(timeout: 5) { messages.tap() }
        settle()
    }

    /// An iPad's header is the screen's own: it switches there, and it stays the page's over a dark terminal.
    private func terminalUnderAnIPadsHeader() throws {
        let terminal = app.buttons["Agent Terminal"].firstMatch, messages = app.buttons["Messages"].firstMatch
        XCTAssertTrue(terminal.waitForExistence(timeout: 5), "no Agent Terminal in the session's header")
        let spot = terminal.frame
        terminal.tap()
        settle(2)
        let shot = XCUIScreen.main.screenshot()
        keep("terminal in light mode", shot)
        // Over the title, clear of its words and of the controls.
        let header = Self.brightness(in: shot.image, region: CGRect(x: spot.minX - 300, y: spot.minY - 8, width: 300, height: 4))
        XCTAssertGreaterThan(header, 0.8, "the header is \(Int(header * 100))% bright: its dark title can't be read")
        let below = Self.brightness(in: shot.image, region: CGRect(x: spot.minX - 300, y: window.midY, width: 300, height: 100))
        XCTAssertLessThan(below, 0.45, "no terminal under the header: \(Int(below * 100))% bright")
        messages.tap()
        XCTAssertTrue(composer.waitForExistence(timeout: 5), "the messages didn't come back")
    }

    /// 16. A turn writing fifteen steps a second while typing: every keystroke lands, the bar holds, the
    /// transcript keeps drawing.
    func test16HighFrequencyUpdates() async throws {
        try await host.send(Self.main, ["/burst 400"])
        open(Self.main)
        focusComposer()
        let rest = dock.frame
        let typed = "every key lands while it streams"
        for character in typed {
            composer.typeText(String(character))
        }
        XCTAssertEqual(composer.value as? String, typed, "keystrokes were lost while the transcript streamed fast")
        XCTAssertEqual(dock.frame.maxY, rest.maxY, accuracy: 1, "the box moved under fast streaming")
        for sample in 1...4 {
            assertTranscriptDrawn("burst \(sample)")
            settle(0.5)
        }
        assertBarOnKeyboard("after the burst")
    }

    /// 17. New session's box takes what a session's does: pasted words as words, pasted pictures as
    /// tiles inside the box (not dropped as nothing), and the microphone in its corner.
    func test17NewSessionPasteAndMicrophone() throws {
        if isPhone, app.tabBars.buttons["Inbox"].exists { app.tabBars.buttons["Inbox"].tap() }
        let new = app.buttons["New Session"].firstMatch
        XCTAssertTrue(new.waitForExistence(timeout: 15), "no New Session button")
        new.tap()
        let field = app.textViews["new-session-message"]
        XCTAssertTrue(field.waitForExistence(timeout: 10), "no box on New Session")
        XCTAssertTrue(app.buttons["dictate"].waitForExistence(timeout: 5), "no microphone in New Session's box")
        field.tap()
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5), "no keyboard after tapping New Session's box")
        settle()
        UIPasteboard.general.string = "Pasted words for the first message."
        paste(into: field)
        XCTAssertTrue((field.value as? String ?? "").contains("Pasted words"), "the pasted text isn't in New Session's box")
        UIPasteboard.general.images = [Self.picture(.systemPink), Self.picture(.systemTeal)]
        paste(into: field)
        let strip = app.descendants(matching: .any)["attachments"]
        XCTAssertTrue(strip.waitForExistence(timeout: 10), "no attachment strip after pasting pictures into New Session")
        let removes = strip.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Remove '"))
        let both = expectation(for: NSPredicate(format: "count == 2"), evaluatedWith: removes)
        wait(for: [both], timeout: 10)
        XCTAssertTrue((field.value as? String ?? "").contains("Pasted words"), "pasting pictures changed the words")
        XCTAssertLessThan(strip.frame.maxY, field.frame.minY + 1, "the pictures aren't above the words in the box")
        // A video and a PDF, as Photos and Files copy them: each a tile too.
        UIPasteboard.general.setData(try Self.video(), forPasteboardType: UTType.mpeg4Movie.identifier)
        paste(into: field)
        UIPasteboard.general.setData(Self.document(), forPasteboardType: UTType.pdf.identifier)
        paste(into: field)
        let four = expectation(for: NSPredicate(format: "count == 4"), evaluatedWith: removes)
        wait(for: [four], timeout: 20)
        XCTAssertTrue(strip.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Remove ' AND label ENDSWITH '.mp4'")).firstMatch.exists, "the pasted video has no tile")
        XCTAssertTrue(strip.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Remove ' AND label ENDSWITH '.pdf'")).firstMatch.exists, "the pasted PDF has no tile")
        keep("pasted")
    }

    /// 23. New session starts with nothing said: its box's Send is there while the box is empty
    /// (a session's isn't), and starts it; the session takes over the screen. Nothing else on the
    /// stage starts it.
    func test23NewSessionStartsWithoutAMessage() throws {
        if isPhone, app.tabBars.buttons["Inbox"].exists { app.tabBars.buttons["Inbox"].tap() }
        let new = app.buttons["New Session"].firstMatch
        XCTAssertTrue(new.waitForExistence(timeout: 15), "no New Session button")
        new.tap()
        let field = app.textViews["new-session-message"]
        XCTAssertTrue(field.waitForExistence(timeout: 10), "no box on New Session")
        XCTAssertEqual(field.value as? String ?? "", "", "New Session's box isn't empty")
        let send = app.buttons["new-session-send"]
        XCTAssertTrue(send.waitForExistence(timeout: 10), "no Send in New Session's empty box")
        wait(for: [expectation(for: NSPredicate(format: "isEnabled == true"), evaluatedWith: send)], timeout: 10)
        XCTAssertFalse(app.buttons["Start Without a Message"].exists, "the stage still has its own Start Without a Message")
        keep("start-empty")
        send.tap()
        XCTAssertTrue(composer.waitForExistence(timeout: 20), "the started session didn't take over New Session")
        XCTAssertFalse(field.exists, "New Session's box is still there after starting")
        keep("started-empty")
    }

    /// 42. New session shows every agent and every setting there is as a button of its own, with no swipe to
    /// find one. Over the keyboard every setting is still there, and the agents are one line on a phone: the
    /// picked one in sight, and a mark cut by the edge where there are more. A changed setting says its value.
    func test42NewSessionShowsEverySetting() throws {
        if isPhone, app.tabBars.buttons["Inbox"].exists { app.tabBars.buttons["Inbox"].tap() }
        let new = app.buttons["New Session"].firstMatch
        XCTAssertTrue(new.waitForExistence(timeout: 15), "no New Session button")
        new.tap()
        let field = app.textViews["new-session-message"]
        XCTAssertTrue(field.waitForExistence(timeout: 10), "no box on New Session")
        let claude = app.buttons["Claude Code"].firstMatch, codex = app.buttons["Codex"].firstMatch, shell = app.buttons["Shell"].firstMatch
        XCTAssertTrue(claude.waitForExistence(timeout: 10), "no Claude Code to start")
        claude.tap()
        Thread.sleep(forTimeInterval: 0.6)
        func within(_ button: XCUIElement, _ what: String, _ when: String) {
            XCTAssertTrue(button.exists && button.isHittable, "\(what) isn't in sight \(when)")
            XCTAssertGreaterThanOrEqual(button.frame.minX, window.minX, "\(what) runs off the window \(when)")
            XCTAssertLessThanOrEqual(button.frame.maxX, window.maxX, "\(what) runs off the window \(when)")
            XCTAssertLessThan(button.frame.maxY, field.frame.minY + 1, "\(what) isn't over the box \(when)")
        }
        // At rest every agent is in sight, on a phone as on an iPad: none past an edge, none to swipe to.
        let agents = app.buttons.matching(identifier: "new-session-agent").allElementsBoundByIndex
        XCTAssertGreaterThan(agents.count, 5, "too few agents here to tell")
        for agent in agents + [codex, shell] { within(agent, agent.label, "at rest") }
        func setting(_ name: String) -> XCUIElement { app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch }
        func inSight(_ when: String) {
            XCTAssertTrue(claude.isSelected, "Claude Code isn't the picked one \(when)")
            within(claude, "the picked agent", when)
            for name in ["Folder, ", "Model, ", "Effort, ", "Permissions, ", "More settings"] { within(setting(name), name, when) }
            for name in ["Space, ", "Supervision, ", "Setup of new checkouts, "] where setting(name).exists { within(setting(name), name, when) }
            within(app.switches["new-session-trust"].firstMatch, "the trust switch", when)
        }
        inSight("at rest")
        keep("at-rest")
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "no keyboard after tapping the box")
        Thread.sleep(forTimeInterval: 1)
        inSight("over the keyboard")
        keep("over-the-keyboard")
        if isPhone {
            // One line, and the mark at its end is cut: there are more.
            XCTAssertEqual(codex.frame.midY, claude.frame.midY, accuracy: 1)
            XCTAssertEqual(shell.frame.midY, claude.frame.midY, accuracy: 1, "the agents aren't one line")
            XCTAssertTrue(agents.contains { $0.frame.minX < window.maxX - 8 && $0.frame.maxX > window.maxX + 8 }, "nothing at the edge says there are more agents")
            // Off the edge a mark has no point to press, and asking whether it has one fails: by where it is.
            func whole(_ mark: XCUIElement) -> Bool { mark.exists && mark.frame.minX >= window.minX && mark.frame.maxX <= window.maxX }
            XCTAssertFalse(whole(shell), "all of them fit, and it's one line")
            func swipe(to mark: XCUIElement, by distance: CGFloat) {
                let y = claude.frame.midY - window.minY
                for _ in 0..<8 where !whole(mark) {
                    let from = app.windows.firstMatch.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: window.midX - distance / 2, dy: y))
                    from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: distance, dy: 0)))
                    Thread.sleep(forTimeInterval: 0.5)
                }
                XCTAssertTrue(whole(mark) && mark.isHittable, "the line doesn't reach \(mark.label)")
            }
            swipe(to: shell, by: -220)
            shell.tap()
            Thread.sleep(forTimeInterval: 0.6)
            XCTAssertTrue(shell.isSelected && whole(shell), "picked, it isn't in sight")
            keep("over-the-keyboard-shell")
            swipe(to: claude, by: 220)
            claude.tap()
            Thread.sleep(forTimeInterval: 0.6)
        }
        setting("Effort, ").tap()
        let high = app.buttons["High"].firstMatch
        XCTAssertTrue(high.waitForExistence(timeout: 5), "no High effort to pick, one tap from the page")
        high.tap()
        XCTAssertTrue(app.buttons["Effort, High"].firstMatch.waitForExistence(timeout: 5), "the changed effort doesn't say its value")
        keep("settings")
    }

    /// 44. "Trust the folder automatically" is on the page, not behind More, and on. Turned off, it's off
    /// for that agent when New Session opens again, and still on for another.
    func test44NewSessionTrustsTheFolderUntilYouTurnItOff() throws {
        func openNew() throws {
            if isPhone, app.tabBars.buttons["Inbox"].exists { app.tabBars.buttons["Inbox"].tap() }
            let new = app.buttons["New Session"].firstMatch
            XCTAssertTrue(new.waitForExistence(timeout: 15), "no New Session button")
            new.tap()
            XCTAssertTrue(app.textViews["new-session-message"].waitForExistence(timeout: 10), "no box on New Session")
        }
        func pick(_ agent: String) {
            let button = app.buttons[agent].firstMatch
            XCTAssertTrue(button.waitForExistence(timeout: 10), "no \(agent) to start")
            button.tap()
            settle(0.6)
        }
        let trust = app.switches["new-session-trust"].firstMatch
        func isOn() -> Bool { trust.value as? String == "1" }
        try openNew()
        pick("Claude Code")
        XCTAssertTrue(trust.waitForExistence(timeout: 5) && trust.isHittable, "the switch isn't on the page")
        XCTAssertTrue(trust.label.hasPrefix("Trust the folder automatically"), "it says \(trust.label)")
        XCTAssertTrue(isOn(), "it isn't on")
        keep("trust-on")
        // The switch itself, at the line's end: a tap on the words doesn't flip it.
        trust.coordinate(withNormalizedOffset: CGVector(dx: 1, dy: 0.5)).withOffset(CGVector(dx: -24, dy: 0)).tap()
        settle(0.6)
        XCTAssertFalse(isOn(), "a tap didn't turn it off")
        pick("Codex")
        XCTAssertTrue(isOn(), "turned off for Claude Code, it's off for Codex too")
        app.terminate()
        app.launch()
        try openNew()
        pick("Claude Code")
        XCTAssertTrue(trust.waitForExistence(timeout: 5))
        XCTAssertFalse(isOn(), "turned off, it's on again")
        keep("trust-off")
        // On again, for the tests after this one.
        trust.coordinate(withNormalizedOffset: CGVector(dx: 1, dy: 0.5)).withOffset(CGVector(dx: -24, dy: 0)).tap()
        settle(0.6)
        XCTAssertTrue(isOn())
    }

    /// 24. A block swiped right to quote it follows the finger the whole way: drawn where the drag
    /// has it while the finger is down (the probe reads where it was drawn, not where it was asked
    /// to be), not still until it springs back at the end, while the rest of the message stays; let
    /// go past the mark, it's a quote in the box. From the screen's edge, the same swipe is Back.
    func test24SwipeToQuoteFollowsTheFinger() async throws {
        try await host.send(Self.main, ["/long 12"])
        open(Self.main)
        settle(1.5)
        // Words between the top bar and the box (the transcript runs on under both); a tool's
        // step has none to quote, and doesn't swipe.
        let words = try XCTUnwrap(pointsOnScreen(), "no list of points on screen to swipe")
        let wordsY = words.frame.midY
        let start = words.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5))
        let end = start.withOffset(CGVector(dx: window.width * 0.45, dy: 0))
        start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.6)
        settle(1)
        let swipe = (probe()?.json["transcript"] as? [String: Any])?["swipe"] as? [String: Any]
        let shown = swipe?["shown"] as? Double ?? 0, asked = swipe?["asked"] as? Double ?? 0
        let rest = swipe?["rest"] as? Double ?? -1
        XCTAssertGreaterThan(asked, 60, "the drag didn't swipe the block (\(swipe ?? [:]))")
        XCTAssertGreaterThan(shown, asked * 0.8, "the block was drawn \(Int(shown)) pt along of the \(Int(asked)) the finger took it (\(swipe ?? [:]))")
        XCTAssertEqual(rest, 0, accuracy: 0.5, "the rest of the message moved with the block (\(swipe ?? [:]))")
        let chips = app.descendants(matching: .any)["snippet-chip-quote"]
        XCTAssertTrue(chips.waitForExistence(timeout: 5), "letting go past the mark put no quote in the box")
        keep("swiped-to-quote")
        // Out of the box again, so the next test's box starts empty.
        removeQuote()
        XCTAssertTrue(chips.waitForNonExistence(timeout: 5), "the quote didn't leave the box")

        // From the screen's edge, across the same words: Back, not a quote. An iPad has the list beside it.
        guard isPhone else { return assertBesideItsList(Self.main, "the quoting swipe") }
        let edge = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 3, dy: wordsY))
        // Slowly, most of the way across: a fast synthesized drag doesn't go back, even off the words.
        edge.press(forDuration: 0.05, thenDragTo: edge.withOffset(CGVector(dx: window.width * 0.75, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0)
        XCTAssertTrue(composer.waitForNonExistence(timeout: 5), "a swipe from the screen's edge didn't go back")
        XCTAssertFalse(chips.exists, "a swipe from the screen's edge quoted the words")
    }

    /// 25. New session's box is a session's (`ComposerBox`): a long paste is a chip over the words,
    /// not the words themselves; # brings up the host's sessions; and the session starts with the
    /// chip's text as its first message.
    func test25NewSessionBoxIsTheSessionsBox() throws {
        if isPhone, app.tabBars.buttons["Inbox"].exists { app.tabBars.buttons["Inbox"].tap() }
        let new = app.buttons["New Session"].firstMatch
        XCTAssertTrue(new.waitForExistence(timeout: 15), "no New Session button")
        new.tap()
        let field = app.textViews["new-session-message"]
        XCTAssertTrue(field.waitForExistence(timeout: 10), "no box on New Session")
        field.tap()
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5), "no keyboard after tapping New Session's box")
        settle()
        UIPasteboard.general.string = (1...12).map { "Pasted line \($0) for the first message." }.joined(separator: "\n")
        paste(into: field)
        let chips = app.descendants(matching: .any)["composer-snippets"]
        XCTAssertTrue(chips.waitForExistence(timeout: 5), "a long paste into New Session's box made no chip")
        XCTAssertFalse((field.value as? String ?? "").contains("Pasted line"), "the long paste went into the words, not a chip")
        field.typeText("#")
        let suggestions = app.descendants(matching: .any)["suggestions"]
        XCTAssertTrue(suggestions.waitForExistence(timeout: 10), "# brought up no sessions in New Session's box")
        keep("new-session-chip-and-suggestions")
        field.typeText(XCUIKeyboardKey.delete.rawValue)
        field.typeText("Read this first.")
        XCTAssertTrue(suggestions.waitForNonExistence(timeout: 5), "the suggestions stayed up")
        app.buttons["new-session-send"].tap()
        XCTAssertTrue(composer.waitForExistence(timeout: 30), "the started session didn't take over New Session")
        let first = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Pasted line 12 for the first message.'")).firstMatch
        XCTAssertTrue(first.waitForExistence(timeout: 20), "the session's first message hasn't the chip's text")
        keep("new-session-started-with-chip")
    }

    /// 26. Review's boxes are the composer's box (`ComposerBox`): the question to the reviewer and the
    /// message to the agent both make a long paste a chip over the words, as a session's does.
    func test26ReviewBoxesAreTheComposersBox() throws {
        app.open(URL(string: "agenthub://local/review")!)
        let stack = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Cache the users query'")).firstMatch
        XCTAssertTrue(stack.waitForExistence(timeout: 15), "no demo stack in Review")
        stack.tap()
        let reviewer = app.navigationBars.buttons["Reviewer"].firstMatch
        XCTAssertTrue(reviewer.waitForExistence(timeout: 10), "no Reviewer in the stack's bar")
        reviewer.tap()
        let question = app.textViews["reviewer-question"]
        XCTAssertTrue(question.waitForExistence(timeout: 10), "the reviewer's question isn't the composer's box")
        question.tap()
        settle()
        UIPasteboard.general.string = (1...12).map { "Stack trace line \($0)" }.joined(separator: "\n")
        paste(into: question)
        XCTAssertTrue(app.descendants(matching: .any)["composer-snippets"].waitForExistence(timeout: 5), "a long paste into the reviewer's box made no chip")
        XCTAssertFalse((question.value as? String ?? "").contains("Stack trace line"), "the long paste went into the words")
        keep("reviewer-chip")
        app.buttons["Close"].firstMatch.tap()
        XCTAssertTrue(question.waitForNonExistence(timeout: 5), "the reviewer's sheet stayed")

        // An iPad has the first one open beside the stack.
        if isPhone {
            let layer = app.buttons["Review #101"].firstMatch
            XCTAssertTrue(layer.waitForExistence(timeout: 10), "no Review #101")
            layer.tap()
        }
        // Somebody else's pull request: the foot has its review on GitHub, the page's menu its session.
        let more = app.buttons["More for #101"].firstMatch
        XCTAssertTrue(more.waitForExistence(timeout: 10), "no menu on the layer")
        settle()
        // On a phone its foot stands alone: the tabs make way, and are back on the page above it.
        let tab = app.tabBars.buttons["Inbox"].firstMatch
        if isPhone { XCTAssertFalse(tab.exists && tab.isHittable, "the tab bar is over the pull request's foot") }
        more.tap()
        let send = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Send to '")).firstMatch
        XCTAssertTrue(send.waitForExistence(timeout: 10), "no Send to the session in the layer's menu")
        send.tap()
        let message = app.textViews["review-message"]
        XCTAssertTrue(message.waitForExistence(timeout: 10), "the message to the agent isn't the composer's box")
        message.tap()
        settle()
        paste(into: message)
        XCTAssertTrue(app.descendants(matching: .any)["composer-snippets"].waitForExistence(timeout: 5), "a long paste into the message to the agent made no chip")
        // And it goes: the demo's stack has no session yet, so to a new agent. GitHub isn't asked for.
        message.tap()
        message.typeText("Look at this first.")
        keep("dispatch-chip")
        let go = app.navigationBars.buttons["Send"].firstMatch
        XCTAssertTrue(go.isEnabled, "the message can't be sent")
        go.tap()
        let sent = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Sent to ' OR label BEGINSWITH 'Queued for '")).firstMatch
        XCTAssertTrue(sent.waitForExistence(timeout: 15), "nothing says the message was sent")
        XCTAssertTrue(message.waitForNonExistence(timeout: 5), "the message's sheet stayed after sending")
        if isPhone {
            app.navigationBars.buttons.element(boundBy: 0).tap()
            settle(1.5)
            XCTAssertTrue(tab.exists && tab.isHittable, "the tab bar didn't come back with the stack's page")
        }
    }

    /// 47. A swipe back from a pull request, let go halfway, leaves it whole and the tabs away; carried
    /// through, it brings the stack's page and the tabs back.
    func test47ASwipeBackLetGoHalfwayKeepsThePullRequest() throws {
        guard isPhone else { throw XCTSkip("an iPad has the pull request beside its stack") }
        app.open(URL(string: "agenthub://local/review")!)
        let stack = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Cache the users query'")).firstMatch
        XCTAssertTrue(stack.waitForExistence(timeout: 15), "no demo stack in Review")
        stack.tap()
        let layer = app.buttons["Review #101"].firstMatch
        XCTAssertTrue(layer.waitForExistence(timeout: 10), "no Review #101")
        let tab = app.tabBars.buttons["Inbox"].firstMatch
        XCTAssertTrue(tab.exists && tab.isHittable, "no tabs on the stack's page")
        layer.tap()
        let more = app.buttons["More for #101"].firstMatch
        XCTAssertTrue(more.waitForExistence(timeout: 10), "no menu on the layer")
        settle()
        let foot = more.frame, window = app.windows.firstMatch.frame
        let edge = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 3, dy: window.height * 0.5))
        edge.press(forDuration: 0.05, thenDragTo: edge.withOffset(CGVector(dx: window.width * 0.3, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0.6)
        settle(1.5)
        XCTAssertTrue(more.exists && more.isHittable, "let go halfway, the swipe went back")
        XCTAssertEqual(more.frame.minX, foot.minX, accuracy: 1, "the page isn't back in its place")
        XCTAssertEqual(more.frame.minY, foot.minY, accuracy: 1, "the page's foot moved")
        XCTAssertFalse(tab.exists && tab.isHittable, "the tab bar is over the pull request's foot")
        keep("swipe-let-go-halfway")
        edge.press(forDuration: 0.05, thenDragTo: edge.withOffset(CGVector(dx: window.width * 0.75, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0)
        XCTAssertTrue(more.waitForNonExistence(timeout: 5), "a swipe carried through didn't go back")
        settle(1.5)
        XCTAssertTrue(layer.exists && layer.isHittable, "Back didn't come to the stack's page")
        XCTAssertTrue(tab.exists && tab.isHittable, "the tab bar didn't come back with the stack's page")
    }

    /// 48. Two that finish take one card's room; a tap on it fans them out, and the next tap anywhere else
    /// only folds them: what's under it isn't pressed till they're folded.
    func test48ATapBesideTheFannedNoticesOnlyFoldsThem() async throws {
        guard isPhone else { throw XCTSkip("the tabs are the phone's") }
        app.tabBars.buttons["Review"].firstMatch.tap()
        let inbox = app.tabBars.buttons["Inbox"].firstMatch, review = app.tabBars.buttons["Review"].firstMatch
        XCTAssertTrue(review.waitForExistence(timeout: 5) && review.isSelected, "not in Review")
        let tab = spot(inbox)
        try await fanTwoNotices()
        keep("notices-fanned")
        tab.tap()
        settle()
        XCTAssertEqual(crosses.count, 0, "a tap elsewhere didn't fold them")
        XCTAssertTrue(review.isSelected, "the tap that folds them went through to the tab under it")
        tab.tap()
        settle()
        XCTAssertTrue(inbox.isSelected, "folded, a tap doesn't reach the tab bar")
    }

    /// 49. The same tap on a request's Yes answers nothing while they're fanned; folded, that very tap does.
    func test49ATapOnAnAnswerBesideTheFannedNoticesAnswersNothing() async throws {
        guard isPhone else { throw XCTSkip("the notices lie over the phone's Inbox") }
        let asking = "Rotate API keys"
        if try await !host.isWaiting(asking) { try await host.send(asking, ["/rotate"]) }
        let asked = try await host.waits(asking, true)
        XCTAssertTrue(asked, "nothing is asked")
        app.tabBars.buttons["Inbox"].firstMatch.tap()
        let yes = app.buttons["Yes"].firstMatch
        XCTAssertTrue(yes.waitForExistence(timeout: 10), "the request's Yes isn't in the Inbox")
        try await fanTwoNotices()
        keep("notices-fanned-over-a-request")
        let answer = spot(yes)
        XCTAssertGreaterThan(yes.frame.midY, crosses.element(boundBy: 1).frame.maxY + 20, "a card lies on the Yes itself")
        answer.tap()
        settle()
        XCTAssertEqual(crosses.count, 0, "a tap on the Yes didn't fold them")
        let answered = try await host.waits(asking, false, for: 4)
        XCTAssertFalse(answered, "the tap that folds them answered the request under it")
        answer.tap()
        let then = try await host.waits(asking, false)
        XCTAssertTrue(then, "folded, the same tap doesn't answer")
        try await host.send(asking, ["/rotate"])
    }

    private var crosses: XCUIElementQuery { app.buttons.matching(NSPredicate(format: "label == 'Dismiss'")) }
    private func spot(_ element: XCUIElement) -> XCUICoordinate {
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: element.frame.midX, dy: element.frame.midY))
    }

    /// Two sessions finish (told half a minute after both have stopped), and a tap fans their card out.
    private func fanTwoNotices() async throws {
        try await host.send(Self.main, ["Look at the index."])
        try await host.send(Self.other, ["Look at the copy."])
        let pile = app.descendants(matching: .any).matching(NSPredicate(format: "label ENDSWITH ', 2 finished'")).firstMatch
        XCTAssertTrue(pile.waitForExistence(timeout: 75), "two that finished aren't one card")
        // Once it has come down from above the screen: on its way, a tap lands where it just was.
        settle()
        XCTAssertEqual(crosses.count, 0, "folded, each has a cross of its own")
        pile.coordinate(withNormalizedOffset: CGVector(dx: 0.55, dy: 0.5)).tap()
        settle()
        XCTAssertEqual(crosses.count, 2, "a tap didn't fan them out")
    }

    /// 43. Every line of a pull request's menu does what it says, those that lie over the page's foot
    /// too: they opened the menu again (the foot's buttons shared one glass container).
    func test43EveryLineOfAPullRequestsMenuIsMade() throws {
        guard isPhone else { throw XCTSkip("on a phone the menu lies over the foot") }
        app.open(URL(string: "agenthub://local/review")!)
        let stack = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Cache the users query'")).firstMatch
        XCTAssertTrue(stack.waitForExistence(timeout: 15), "no demo stack in Review")
        stack.tap()
        let layer = app.buttons["Review #101"].firstMatch
        XCTAssertTrue(layer.waitForExistence(timeout: 10), "no Review #101")
        layer.tap()
        var over = 0
        for words in ["Send to ", "Approve & Merge ", "Reject ", "Next Layer: ", "Previous Layer: "] {
            let more = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'More for #'")).firstMatch
            XCTAssertTrue(more.waitForExistence(timeout: 10), "no menu on the page")
            let foot = more.frame.minY - 60
            more.tap()
            let share = app.buttons["Share"].firstMatch
            XCTAssertTrue(share.waitForExistence(timeout: 5), "the menu didn't open")
            settle(0.6)
            XCTAssertTrue(share.isHittable, "the menu's last line is out of sight: it's longer than the screen")
            let line = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", words)).firstMatch
            guard line.exists, line.isEnabled else {
                app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12)).tap()
                XCTAssertTrue(share.waitForNonExistence(timeout: 5), "the menu didn't close")
                continue
            }
            if line.frame.maxY > foot { over += 1 }
            line.tap()
            XCTAssertTrue(share.waitForNonExistence(timeout: 5), "'\(words)' opened the menu again")
            settle()
            // What asks first is left again: nothing is sent, merged or rejected here.
            let cancel = app.navigationBars.buttons["Cancel"].firstMatch
            if cancel.exists { cancel.tap(); XCTAssertTrue(cancel.waitForNonExistence(timeout: 5), "its sheet stayed") }
            settle()
        }
        // The links are one level down, and do what they say too.
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'More for #'")).firstMatch.tap()
        let share = app.buttons["Share"].firstMatch
        XCTAssertTrue(share.waitForExistence(timeout: 5), "the menu didn't open")
        settle(0.6)
        share.tap()
        let link = app.buttons["Copy Link"].firstMatch
        XCTAssertTrue(link.waitForExistence(timeout: 5), "no Copy Link under Share")
        XCTAssertTrue(app.buttons["Share Link…"].firstMatch.exists && app.buttons["Share the PR"].firstMatch.exists, "Share lacks a line")
        settle(0.6)
        link.tap()
        XCTAssertTrue(link.waitForNonExistence(timeout: 5), "Copy Link opened the menu again")
        XCTAssertGreaterThan(over, 0, "no line lay over the foot, so this shows nothing")
    }

    /// 27. A chip in the box is still a chip after the app is closed and opened again: the host keeps
    /// the draft's chips with its text (`draftParts`), not only what they'd send ("> …" in the words).
    func test27ChipsSurviveARelaunch() throws {
        open(Self.main)
        focusComposer()
        UIPasteboard.general.string = (1...12).map { "Kept line \($0)" }.joined(separator: "\n")
        paste()
        composer.typeText("Why?")
        XCTAssertTrue(app.descendants(matching: .any)["composer-snippets"].waitForExistence(timeout: 5), "the long paste made no chip")
        // The draft goes to the host shortly after typing stops, and at once as the app leaves.
        settle(2)
        XCUIDevice.shared.press(.home)
        settle(2)
        app.terminate()
        app.launchArguments.removeAll { $0 == "-AHFreshWindow" }
        app.launch()
        // The window comes back where it was (the session open), or at the Inbox.
        if !composer.waitForExistence(timeout: 10) { open(Self.main) }
        let chips = app.descendants(matching: .any)["composer-snippets"]
        XCTAssertTrue(chips.waitForExistence(timeout: 10), "the chip came back as words, not a chip")
        XCTAssertEqual(composer.value as? String, "Why?", "the words aren't what was typed after the chip")
        keep("chip-after-relaunch")
        chips.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Remove '")).firstMatch.tap()
    }

    /// 30. A reply swiped to quote it quotes the block under the finger, not all of it: a swipe on
    /// the last item of one of the demo's lists ("### After step …", then "- Point …") puts that
    /// item alone in the box, the badge held in the item's vertical middle (not the finger's height)
    /// from the drag's start to the end of its snap-back. A swipe on a tool's step, a few points
    /// under the words before it, quotes nothing: it's Back, as a swipe right anywhere without a
    /// block under it is.
    func test30SwipeQuotesTheBlockUnderTheFinger() async throws {
        try await host.send(Self.main, ["/long 2"])
        open(Self.main)
        settle(1.5)
        let shown = try XCTUnwrap(pointsOnScreen(), "no list of points on screen to swipe")
        let start = shown.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.93))
        let end = start.withOffset(CGVector(dx: window.width * 0.45, dy: 0))
        start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.6)
        settle(1)
        let swipe = (probe()?.json["transcript"] as? [String: Any])?["swipe"] as? [String: Any]
        let quoted = swipe?["quoted"] as? Int ?? 0, whole = swipe?["whole"] as? Int ?? 0
        XCTAssertGreaterThan(quoted, 0, "the swipe quoted nothing (\(swipe ?? [:]))")
        XCTAssertLessThan(quoted, whole / 4, "the swipe quoted \(quoted) of the reply's \(whole) characters, not one block (\(swipe ?? [:]))")
        XCTAssertEqual(swipe?["drift"] as? Double ?? -1, 0, accuracy: 1, "the badge left the block's vertical middle (\(swipe ?? [:]))")
        let chip = app.descendants(matching: .any)["snippet-chip-quote"]
        XCTAssertTrue(chip.waitForExistence(timeout: 5), "letting go past the mark put no quote in the box")
        XCTAssertTrue(chip.label.contains("- Point "), "the quote isn't the list's item: \(chip.label)")
        XCTAssertFalse(chip.label.contains("After step"), "the quote took the list's heading too: \(chip.label)")
        keep("swiped-a-block")
        removeQuote()
        XCTAssertTrue(chip.waitForNonExistence(timeout: 5), "the quote didn't leave the box")
        // The quote raised the keyboard, and the steps above the list went under the top bar.
        transcript.swipeDown()
        settle(1.5)

        let steps = app.descendants(matching: .any).matching(NSPredicate(format: "label MATCHES '.*, Done( in .*)?' OR identifier == 'tool-steps'")).allElementsBoundByIndex
        let step = steps.last { $0.frame.minY > topEdge && $0.frame.maxY < dock.frame.minY && $0.frame.width > 0 }
        let tool = try XCTUnwrap(step, "no tool's step on screen to swipe: \(steps.map { "\($0.elementType.rawValue) \($0.frame) \($0.label)" })")
        let from = tool.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.2))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: window.width * 0.7, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0)
        settle(1)
        XCTAssertFalse(chip.exists, "a swipe on a tool's step quoted something: \(chip.exists ? chip.label : "")")
        if isPhone {
            XCTAssertTrue(composer.waitForNonExistence(timeout: 5), "a swipe right on a tool's step didn't go back")
        } else {
            assertBesideItsList(Self.main, "a swipe right on a tool's step")
        }
    }

    /// 41. A reply swiped to the left reacts to the block under the finger (VIEW-5), its badge in the
    /// block's vertical middle: letting go puts the reactions over it, a touch elsewhere puts them away, and one tapped is sent at once, the
    /// block quoted, while what's in the box stays there.
    func test41SwipeLeftReactsToTheBlock() async throws {
        try await host.send(Self.main, ["/long 2"])
        open(Self.main)
        settle(1.5)
        // Half a message in the box, the keyboard put away again.
        focusComposer()
        composer.typeText("Half a thought")
        dismissKeyboardByTap()
        settle(1)
        func swipeLeft() throws {
            let shown = try XCTUnwrap(pointsOnScreen(), "no list of points on screen to swipe")
            let start = shown.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.93))
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: -window.width * 0.45, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0.6)
            settle(1)
        }
        let bar = app.descendants(matching: .any)["reactions"]
        try swipeLeft()
        XCTAssertTrue(bar.waitForExistence(timeout: 5), "letting go past the mark put no reactions over the block")
        let swipe = (probe()?.json["transcript"] as? [String: Any])?["swipe"] as? [String: Any]
        XCTAssertEqual(swipe?["drift"] as? Double ?? -1, 0, accuracy: 1, "the badge left the block's vertical middle (\(swipe ?? [:]))")
        let labels = Reaction.labels.map { app.buttons["reaction-\($0)"] }
        XCTAssertTrue(labels.allSatisfy(\.exists), "not all five reactions: \(labels.map(\.exists))")
        XCTAssertFalse(app.descendants(matching: .any)["snippet-chip-quote"].exists, "a swipe left quoted the block into the box")
        XCTAssertGreaterThan(bar.frame.minY, topEdge, "the reactions are under the top bar: \(bar.frame)")
        XCTAssertLessThan(bar.frame.maxY, dock.frame.minY, "the reactions are under the box: \(bar.frame)")
        keep("reactions-over-a-block")
        // A touch elsewhere: they go, and nothing is sent.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)).tap()
        XCTAssertTrue(bar.waitForNonExistence(timeout: 5), "a touch elsewhere didn't put the reactions away")
        try swipeLeft()
        XCTAssertTrue(bar.waitForExistence(timeout: 5), "the second swipe put no reactions over the block")
        app.buttons["reaction-Agree"].tap()
        XCTAssertTrue(bar.waitForNonExistence(timeout: 5), "the reactions stayed after one was picked")
        let sent = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'You:' AND label CONTAINS '👍 Agree' AND label CONTAINS 'Point'")).firstMatch
        XCTAssertTrue(sent.waitForExistence(timeout: 10), "no message of yours with the block and 👍 Agree")
        settle(1)
        keep("reaction-sent")
        XCTAssertEqual(composer.value as? String, "Half a thought", "the box didn't keep what was in it")
    }

    /// 31. A code block wider than the message scrolls under a swipe: left, to show its end; right,
    /// back while it has more to show on its left. At its start, a swipe right quotes it, fence and
    /// all (the demo agent's `/wide`).
    func test31SwipeOnAWideBlockScrollsThenQuotes() async throws {
        try await host.send(Self.main, ["/wide"])
        open(Self.main)
        settle(2)
        let code = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'SELECT users.id'")).firstMatch
        XCTAssertTrue(code.waitForExistence(timeout: 15), "no wide code block in the reply")
        let y = code.frame.midY
        XCTAssertTrue(y > topEdge && y < dock.frame.minY, "the code block isn't on screen (\(y))")
        let origin = app.coordinate(withNormalizedOffset: .zero)
        let chip = app.descendants(matching: .any)["snippet-chip-quote"]
        // Across the transcript, not the window: an iPad's list is beside it.
        let across = transcript.frame
        func swipe(right: Bool) {
            let start = origin.withOffset(CGVector(dx: across.minX + across.width * (right ? 0.25 : 0.75), dy: y))
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: across.width * (right ? 0.5 : -0.5), dy: 0)), withVelocity: .fast, thenHoldForDuration: 0.6)
            settle(1)
        }
        swipe(right: false)
        XCTAssertFalse(chip.exists, "a swipe left quoted the block instead of scrolling it")
        swipe(right: true)
        XCTAssertFalse(chip.exists, "a swipe right quoted the block while it had more to show on its left")
        XCTAssertTrue(composer.exists, "a swipe right on the scrolled block went back")
        var swipes = 2
        while !chip.exists && swipes < 8 {
            swipe(right: true)
            swipes += 1
        }
        XCTAssertTrue(chip.waitForExistence(timeout: 3), "\(swipes) swipes never quoted the code block at its start")
        XCTAssertTrue(chip.label.contains("```sql") && chip.label.contains("SELECT"), "the quote isn't the code block: \(chip.label)")
        XCTAssertFalse(chip.label.contains("slow query"), "the quote took the paragraph before it too: \(chip.label)")
        keep("swiped-a-wide-block")
        removeQuote()
    }

    /// 32. Words selected in a reply and quoted from their edit menu are a quote over the box's
    /// words, as a swipe's are, not `> ` lines typed into them; its × takes all of it out.
    func test32QuotedSelectionIsAQuoteNotLinesInTheText() async throws {
        try await host.send(Self.main, ["/long 2"])
        open(Self.main)
        settle(1.5)
        // The box's keyboard down first: holding on the words while it's up gave the box's menu.
        if keyboardUp {
            transcript.swipeDown()
            settle(1.5)
        }
        let words = try XCTUnwrap(pointsOnScreen(), "no list of points on screen to select")
        let shownWords = words.value as? String ?? ""
        // A double tap selects a word and brings its edit menu up (a synthesized hold selects it
        // but leaves the menu down; a tap then is the message's own menu, which quotes all of it).
        words.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.1)).doubleTap()
        // The edit menu's item, whichever kind of element it is once it's up.
        let quote = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Quote in Reply'")).firstMatch
        XCTAssertTrue(quote.waitForExistence(timeout: 5), "selecting words showed no Quote in Reply")
        quote.tap()
        let card = app.descendants(matching: .any)["snippet-chip-quote"]
        XCTAssertTrue(card.waitForExistence(timeout: 5), "Quote in Reply put no quote in the box")
        // The selected word alone: a few characters, from the words that were held, not the reply's start.
        let parts = card.label.components(separatedBy: ", ")
        let count = parts.count > 2 ? Int(parts[1].components(separatedBy: " ").first ?? "") ?? 0 : 0
        let preview = parts.dropFirst(2).joined(separator: ", ")
        XCTAssertTrue(count > 0 && count < 20, "the quote is \(count) characters, not the selected word: \(card.label)")
        XCTAssertTrue(!preview.isEmpty && shownWords.contains(preview), "the quote isn't from the held words: \(card.label)")
        XCTAssertFalse((composer.value as? String ?? "").contains("> "), "the quote went into the words as lines: \(composer.value ?? "")")
        keep("quoted-selection")
        removeQuote()
        XCTAssertTrue(card.waitForNonExistence(timeout: 5), "× left the quote in the box")
    }

    /// 36. Holding on a word and dragging on selects what the finger passes, across paragraphs and
    /// into a list, as a selection on a web page does: not only the paragraph it started in. The
    /// demo agent's `/chips` is two paragraphs and a list in one reply.
    func test36DragSelectsAcrossParagraphs() async throws {
        try await host.send(Self.main, ["/chips"])
        open(Self.main)
        settle(2)
        keyboardDown()
        let words = try XCTUnwrap(shownWords("Blocking: "), "no reply with paragraphs on screen to select")
        let quoted = try await quoteByDragging(
            from: words.coordinate(withNormalizedOffset: CGVector(dx: 0.45, dy: 0.04)),
            to: words.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.95)), "paragraphs")
        XCTAssertTrue(quoted.contains("keeps one id per note"), "the first paragraph's end isn't in the quote: \(quoted)")
        XCTAssertTrue(quoted.contains("Every pull request on it"), "the drag stopped short of the second paragraph: \(quoted)")
        XCTAssertTrue(quoted.contains("- #101, cache keys"), "the drag stopped short of the list: \(quoted)")
    }

    /// 37. A drag from a paragraph, over a code block wider than the screen, to the paragraph after
    /// it selects all three: the code whole (what's scrolled out of sight too), in its fence.
    func test37DragSelectsAcrossACodeBlock() async throws {
        try await host.send(Self.main, ["/wide"])
        open(Self.main)
        settle(2)
        keyboardDown()
        let before = try XCTUnwrap(shownWords("The slow query"), "no paragraph before the code on screen")
        let after = try XCTUnwrap(shownWords("It reads every team"), "no paragraph after the code on screen")
        let quoted = try await quoteByDragging(
            // Within "The slow", and past "It reads every": the same words at an iPad's width.
            from: before.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 60, dy: before.frame.height / 2)),
            to: after.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.5)), "code")
        XCTAssertTrue(quoted.contains("query, as the log has it:"), "the paragraph before isn't in the quote: \(quoted)")
        XCTAssertTrue(quoted.contains("```sql\nSELECT users.id"), "the code isn't in the quote, in its fence: \(quoted)")
        XCTAssertTrue(quoted.contains("ORDER BY users.name;\n```"), "the code's hidden end isn't in the quote: \(quoted)")
        XCTAssertTrue(quoted.contains("It reads every"), "the drag stopped short of the paragraph after: \(quoted)")
    }

    /// 38. A drag from a paragraph, over a table, to the paragraph after it selects the table's
    /// cells, given as Markdown's table rows.
    func test38DragSelectsAcrossATable() async throws {
        try await host.send(Self.main, ["/table"])
        open(Self.main)
        settle(2)
        keyboardDown()
        let before = try XCTUnwrap(shownWords("Before and after the fix"), "no paragraph before the table on screen")
        let after = try XCTUnwrap(shownWords("Both read from the dashboard"), "no paragraph after the table on screen")
        let quoted = try await quoteByDragging(
            from: before.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5)),
            to: after.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)), "table")
        XCTAssertTrue(quoted.contains("| Check | Before | After |\n| --- | --- | --- |"), "the table's header isn't in the quote: \(quoted)")
        XCTAssertTrue(quoted.contains("| Cache hit rate | 12% | 97% |"), "the table's last row isn't in the quote: \(quoted)")
        XCTAssertTrue(quoted.contains("Both read"), "the drag stopped short of the paragraph after: \(quoted)")
    }

    /// 39. A double tap picks a word; its end handle, dragged down, takes the words on to where
    /// it's let go, across paragraphs, and a tap away lets them go.
    func test39HandleDragsTheSelectionOn() async throws {
        try await host.send(Self.main, ["/chips"])
        open(Self.main)
        settle(2)
        keyboardDown()
        // The middle of "invalidation": nearer its start, the tap picked the word before it.
        let words = try XCTUnwrap(shownWords("Blocking: "), "no reply with paragraphs on screen to select")
        // So far from the left whatever the width: an iPad's first line goes on past it.
        let word = words.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 222, dy: 10))
        word.doubleTap()
        let handle = app.descendants(matching: .any)["selection-end"]
        XCTAssertTrue(handle.waitForExistence(timeout: 5), "a double tap on a word showed no handles")
        let target = words.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.62))
        handle.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 0.1, thenDragTo: target, withVelocity: .slow, thenHoldForDuration: 0.3)
        settle(1)
        keep("handle-dragged")
        let quote = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Quote in Reply'")).firstMatch
        XCTAssertTrue(quote.waitForExistence(timeout: 5), "letting go of the handle showed no edit menu")
        // A tap away lets the words go: no handles, no menu.
        words.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)).tap()
        XCTAssertTrue(handle.waitForNonExistence(timeout: 5), "a tap away left the words selected")
        // Again, and quoted: the words reach into the second paragraph.
        word.doubleTap()
        XCTAssertTrue(handle.waitForExistence(timeout: 5), "a second double tap showed no handles")
        handle.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 0.1, thenDragTo: target, withVelocity: .slow, thenHoldForDuration: 0.3)
        settle(1)
        XCTAssertTrue(quote.waitForExistence(timeout: 5), "letting go of the handle showed no edit menu")
        quote.tap()
        let quoted = try await host.quotes(Self.main).last ?? ""
        XCTAssertTrue(quoted.hasPrefix("invalidation fix") && quoted.contains("CI rerun"), "the handle didn't take the words on into the second paragraph: \(quoted)")
        removeQuote()
    }

    /// 40. A quote right under a paragraph, its italic holding bold words and a file link (a Gemini
    /// reply, 2026-12-13), is as tall as its words, and its bold is bold: no stray stars.
    func test40AQuoteIsAsTallAsItsWords() async throws {
        try await host.send(Self.main, ["/quote"])
        open(Self.main)
        settle(2)
        keyboardDown()
        // Its top on screen, however tall it is.
        func quote() -> XCUIElement? {
            app.textViews.matching(NSPredicate(format: "value CONTAINS %@", "The schema says")).allElementsBoundByIndex
                .last { $0.exists && $0.frame.minY > topEdge && $0.frame.minY < dock.frame.minY - 80 }
        }
        // Dragged, never flicked: a flick goes on for about a screen, and took the quote from under the box to under the bar.
        var found = quote()
        for _ in 0..<40 where found == nil {
            dragDown()
            found = quote()
        }
        let words = try XCTUnwrap(found, "the quote never came on screen")
        settle(1)
        keep("quote")
        let shown = words.value as? String ?? ""
        XCTAssertFalse(shown.contains("**"), "the quote's bold is drawn as stars: \(shown)")
        XCTAssertTrue(shown.contains("The schema says that the two fields"), "the quote's words: \(shown)")
        XCTAssertLessThan(words.frame.height, 200, "the quote's words are \(words.frame.height) pt tall")
        let after = app.textViews.matching(NSPredicate(format: "value BEGINSWITH %@", "In fact, where")).firstMatch
        XCTAssertTrue(after.waitForExistence(timeout: 3), "the paragraph after the quote isn't there")
        XCTAssertLessThan(after.frame.minY - words.frame.maxY, 60, "a gap of \(after.frame.minY - words.frame.maxY) pt under the quote")
    }

    /// The prose on screen whose words contain these.
    private func shownWords(_ containing: String) -> XCUIElement? {
        app.textViews.matching(NSPredicate(format: "value CONTAINS %@", containing)).allElementsBoundByIndex
            .last { $0.isHittable && $0.frame.minY > topEdge && $0.frame.maxY < dock.frame.minY }
    }

    /// Takes the conversation a third of what's seen of it towards its beginning, and holds before letting go, so
    /// that it stops there: whatever is looked for on the way comes to stand on screen once.
    private func dragDown() {
        let top = topEdge, seen = dock.frame.minY - top, words = transcript.frame
        let from = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: words.midX, dy: top + seen * 0.3))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: seen / 3)), withVelocity: .default, thenHoldForDuration: 0.3)
        settle(0.3)
    }

    private func keyboardDown() {
        guard keyboardUp else { return }
        transcript.swipeDown()
        settle(1.5)
    }

    /// Holds on a word, drags on to `to` and lets go, then quotes what's selected from its menu:
    /// the quote, as the box keeps it with its draft on the host. Takes the quote out again.
    private func quoteByDragging(from: XCUICoordinate, to: XCUICoordinate, _ name: String) async throws -> String {
        from.press(forDuration: 1.0, thenDragTo: to, withVelocity: .slow, thenHoldForDuration: 0.4)
        settle(1)
        keep("dragged-across-\(name)")
        let quote = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Quote in Reply'")).firstMatch
        XCTAssertTrue(quote.waitForExistence(timeout: 5), "letting go of the drag showed no edit menu")
        quote.tap()
        let card = app.descendants(matching: .any)["snippet-chip-quote"]
        XCTAssertTrue(card.waitForExistence(timeout: 5), "Quote in Reply put no quote in the box")
        keep("quoted-across-\(name)")
        let quoted = try await host.quotes(Self.main)
        removeQuote()
        XCTAssertTrue(card.waitForNonExistence(timeout: 5), "× left the quote in the box")
        return try XCTUnwrap(quoted.last, "the box kept no quote with its draft")
    }

    /// Takes the first quote in the box out by its ✕.
    private func removeQuote() { app.buttons["Remove Quoted reply"].firstMatch.tap() }

    /// 33. Many quotes in the box stay in reach: the box grows as for words, no more, and scrolls
    /// inside, with the keyboard up; each card's ✕ takes it out (five quotes, kept with the draft
    /// on the host as another device would leave them).
    func test33ManyQuotesStayInReach() async throws {
        let quotes = (1...5).map { "Quoted block \($0), first line.\nIts second line.\nAnd a third." }
        try await host.draft(Self.main, quotes: quotes)
        open(Self.main, keepDraft: true)
        let cards = app.descendants(matching: .any).matching(identifier: "snippet-chip-quote")
        XCTAssertTrue(cards.firstMatch.waitForExistence(timeout: 10), "the draft's quotes didn't come back as cards")
        focusComposer()
        settle(1)
        XCTAssertLessThanOrEqual(composer.frame.height, 260, "five quotes made the box \(Int(composer.frame.height)) pt tall")
        XCTAssertTrue(composer.frame.minY > topEdge, "the box went under the top bar (\(composer.frame), top \(topEdge))")
        keep("many-quotes")
        // Each ✕ in reach, scrolled to where it isn't.
        let removes = app.buttons.matching(NSPredicate(format: "label == 'Remove Quoted reply'"))
        var taps = 0
        while removes.count > 0 && taps < 16 {
            if let shown = removes.allElementsBoundByIndex.first(where: { $0.isHittable && composer.frame.contains(CGPoint(x: $0.frame.midX, y: $0.frame.midY)) }) { shown.tap() } else { composer.swipeDown() }
            taps += 1
            settle(0.5)
        }
        XCTAssertEqual(cards.count, 0, "\(cards.count) quotes left in the box after \(taps) tries")
    }

    /// 52. The owner's own: a paragraph dragged into the box, a reply under it, another dragged,
    /// and a reply under that one. The box shows them in that order, and that's what it would send.
    func test52EachQuoteGoesWhereYouWrite() async throws {
        try await host.send(Self.main, ["/long 2"])
        open(Self.main)
        settle(1.5)
        let cards = app.descendants(matching: .any).matching(identifier: "snippet-chip-quote")
        try swipeToQuote()
        XCTAssertTrue(cards.firstMatch.waitForExistence(timeout: 5), "the first drag put no quote in the box")
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5), "no keyboard after the first quote")
        composer.typeText("Yes to this.")
        // Another of the list's items, now that the keyboard has moved it.
        settle(1)
        try swipeToQuote(besides: cards.firstMatch.label)
        XCTAssertEqual(cards.count, 2, "the second drag put no quote of its own in the box")
        composer.typeText("Not this one.")
        settle(1)
        keep("quotes-in-place")
        let shown = cards.allElementsBoundByIndex.map(\.frame).sorted { $0.minY < $1.minY }
        XCTAssertGreaterThan(shown[1].minY - shown[0].maxY, 15, "no line of words between the two quotes: \(shown)")

        let sent = try await host.draftText(Self.main, until: { $0.hasSuffix("Not this one.") })
        let blocks = sent.components(separatedBy: "\n\n")
        XCTAssertEqual(blocks.count, 4, "not a quote, a reply, a quote, a reply: \(sent)")
        guard blocks.count == 4 else { return }
        XCTAssertTrue(blocks[0].hasPrefix("> ") && blocks[1] == "Yes to this." && blocks[2].hasPrefix("> ") && blocks[3] == "Not this one.", "not in the order they were written: \(sent)")
        XCTAssertNotEqual(blocks[0], blocks[2])

        // Left and come back to: each in its place still.
        app.terminate()
        app.launch()
        if !composer.waitForExistence(timeout: 10) { open(Self.main, keepDraft: true) }
        XCTAssertTrue(cards.firstMatch.waitForExistence(timeout: 10), "the quotes came back as words")
        XCTAssertEqual(cards.count, 2)
        let again = try await host.draftText(Self.main, until: { !$0.isEmpty })
        XCTAssertEqual(again, sent, "opening the draft changed it")
    }

    /// 53. Backspace right under a quote marks it, again takes it out, and Undo brings it back
    /// where it was; Select All and typing go over the quotes as over any words.
    func test53BackspaceAndUndoTakeAQuoteAsOneThing() async throws {
        try await host.draft(Self.main, quotes: ["The first paragraph."], words: "")
        open(Self.main, keepDraft: true)
        let card = app.descendants(matching: .any)["snippet-chip-quote"]
        XCTAssertTrue(card.waitForExistence(timeout: 10), "the draft's quote didn't come back as a card")
        focusComposer()
        composer.typeText(XCUIKeyboardKey.delete.rawValue)
        settle(0.5)
        XCTAssertTrue(card.exists && card.isSelected, "the first Backspace didn't mark the quote")
        keep("quote-marked")
        composer.typeText(XCUIKeyboardKey.delete.rawValue)
        XCTAssertTrue(card.waitForNonExistence(timeout: 5), "the second Backspace left the quote in")
        wakeHardwareKeys()
        composer.typeKey("z", modifierFlags: .command)
        XCTAssertTrue(card.waitForExistence(timeout: 5), "Undo didn't bring the quote back")
        composer.typeText("Under it.")
        let sent = try await host.draftText(Self.main, until: { $0.hasSuffix("Under it.") })
        XCTAssertEqual(sent, "> The first paragraph.\n\nUnder it.")
        composer.typeKey("a", modifierFlags: .command)
        composer.typeText("All new")
        XCTAssertTrue(card.waitForNonExistence(timeout: 5), "typing over everything left the quote")
        XCTAssertEqual(composer.value as? String, "All new")
    }

    /// 54. However the page came on screen, ↓ goes to the end and the settings chips stand on what's under them: opened,
    /// after another session, after the terminal, and in a split.
    func test54ThePageWorksHoweverItCame() async throws {
        try await openWithAQueue()
        assertPageWorks("opened")
        if isPhone { back() }
        open(Self.other)
        if isPhone { back() }
        open(Self.main)
        assertPageWorks("after another session")
        let terminal = app.buttons["Agent Terminal"].firstMatch, words = app.buttons["Messages"].firstMatch
        if terminal.exists {
            terminal.tap()
            XCTAssertTrue(words.waitForExistence(timeout: 5), "no way back from the terminal")
            words.tap()
            settle(1)
            assertPageWorks("after the terminal")
        }
        let split = app.buttons["Split"].firstMatch
        if split.exists {
            split.tap()
            let right = app.buttons.matching(NSPredicate(format: "label BEGINSWITH[c] 'split right'")).firstMatch
            XCTAssertTrue(right.waitForExistence(timeout: 5), "no split")
            right.tap()
            settle(1)
            // The new pane's search has the keyboard; dragging the conversation puts it away.
            if keyboardUp {
                transcript.swipeDown()
                XCTAssertTrue(keyboard.waitForNonExistence(timeout: 5), "the keyboard stayed up in a split")
                settle(1)
            }
            assertPageWorks("in a split")
        }
    }

    /// 55. A window comes back on the session it was left on, its queue open, and the page works as before. (It leaves the
    /// screen for a moment as its columns are set up, and the bar stayed as tall as with the open queue: the chips stood
    /// 88 pt over the folded one, and once the queue was gone the bar's empty part took every press on ↓.)
    func test55ARestoredWindowsPageWorks() async throws {
        try await openWithAQueue()
        XCUIDevice.shared.press(.home)
        settle(2)
        app.launchArguments.removeAll { $0 == "-AHFreshWindow" }
        // Whether the queue is in before the page leaves is chance: about every second launch went wrong.
        for time in 1...4 {
            app.terminate()
            app.launch()
            if !composer.waitForExistence(timeout: 10) { open(Self.main) }
            XCTAssertTrue(tray.waitForExistence(timeout: 15), "restored \(time): no queue")
            settle(1.5)
            assertPageWorks("restored \(time)")
            // Reading back folds the chips and opens the queue again; then it goes.
            transcript.swipeDown(velocity: .fast)
            try await host.emptyQueue(try await host.uid(Self.main))
            XCTAssertTrue(tray.waitForNonExistence(timeout: 10), "restored \(time): the queue is still there")
            settle(1)
            assertArrowWorks("restored \(time), the queue gone")
            if time < 4 { try await host.send(Self.main, Self.queued(2)) }
        }
        if isPhone { back() }
        open(Self.other)
        if isPhone { back() }
        open(Self.main)
        assertPageWorks("restored, after another session")
    }

    private func openWithAQueue() async throws {
        if !isPhone { XCUIDevice.shared.orientation = .landscapeLeft }
        try await host.send(Self.main, ["/long 12"])
        open(Self.main)
        try await host.send(Self.main, ["/stream 600"] + Self.queued(2))
        XCTAssertTrue(tray.waitForExistence(timeout: 15), "no queue")
        settle(1)
    }

    private func assertArrowWorks(_ when: String, line: UInt = #line) {
        transcript.swipeDown(velocity: .fast)
        let latest = app.buttons["jump-to-latest"].firstMatch
        XCTAssertTrue(latest.waitForExistence(timeout: 5), "\(when): read back, and no way to the end", line: line)
        latest.tap()
        XCTAssertTrue(latest.waitForNonExistence(timeout: 4), "\(when): ↓ did nothing", line: line)
    }

    private func assertPageWorks(_ when: String, line: UInt = #line) {
        assertArrowWorks(when, line: line)
        openSettings()
        XCTAssertTrue(modelChip.waitForExistence(timeout: 5), "\(when): no chips", line: line)
        settle(1)
        keep(when)
        let under = tray.exists ? tray : dock
        let gap = under.frame.minY - modelChip.frame.maxY
        XCTAssertTrue((0...14).contains(gap), "\(when): the chips stand \(gap) pt over what's under them", line: line)
    }

    /// The simulator drops the first hardware key a test sends (it never reaches the app): an arrow
    /// goes first, so that ⌘Z isn't the one lost.
    private func wakeHardwareKeys() {
        app.typeKey(.rightArrow, modifierFlags: [])
        settle(0.5)
    }

    /// Drags an item of the demo's lists right until it's quoted: one that isn't `besides`.
    private func swipeToQuote(besides: String? = nil) throws {
        let cards = app.descendants(matching: .any).matching(identifier: "snippet-chip-quote")
        let before = cards.count
        for y in besides == nil ? [0.93, 0.8] : [0.65, 0.5, 0.8] {
            // Its top may be under the bar: the box grew, the keyboard is up.
            let lists = app.textViews.matching(NSPredicate(format: "value CONTAINS 'Point 1: the users query'")).allElementsBoundByIndex
            let shown = try XCTUnwrap(lists.last { $0.frame.maxY < dock.frame.minY && $0.frame.maxY > topEdge + 40 }, "no list of points on screen to swipe")
            guard shown.frame.minY + shown.frame.height * y > topEdge + 20 else { continue }
            let start = shown.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: y))
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: window.width * 0.45, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0.6)
            settle(1)
            guard cards.count > before else { continue }
            if besides == nil || cards.allElementsBoundByIndex.contains(where: { $0.label != besides }) { return }
        }
        XCTFail("no drag put another quote in the box")
    }

    /// 34. A block swiped from a "#N" chip in its words moves whole, chip and all: held on the chip
    /// first, the block's picture is drawn (it went blank), and a chip that starts a line, reaching
    /// past the words' edge, goes with it (its left side stayed behind). Let go, the link's own press
    /// is over: it didn't open, and the chip looks as it did before it was touched (not lit, not
    /// lifted): UIKit ends the link's press as the swipe takes the touch (they don't recognize
    /// together). The demo agent's `/chips`: a chip mid-line, one starting a paragraph, one starting a
    /// list's item.
    func test34SwipeFromAChipMovesTheBlockWhole() async throws {
        try await host.send(Self.main, ["/chips"])
        open(Self.main)
        settle(2)
        // The reply's words are one text view: its first "#102" is mid-line in "Blocking: …", its
        // first "#101" starts the next paragraph, and its second starts the list's first item.
        let blocks: [(starts: String, chip: String, nth: Int, quoted: String)] = [
            ("Blocking: ", "102", 0, "Blocking: #102"),
            ("#101, the cache", "101", 0, "#101, the cache"),
            ("cache keys", "101", 1, "#101, cache keys"),
        ]
        // The keyboard a quote raised down, and back to the reply at the end; then the block's chip.
        func chipOf(_ block: (starts: String, chip: String, nth: Int, quoted: String)) throws -> XCUIElement {
            if keyboardUp {
                transcript.swipeDown()
                settle(1)
                transcript.swipeUp()
                settle(1.5)
            }
            let texts = app.textViews.matching(NSPredicate(format: "value CONTAINS %@", block.starts)).allElementsBoundByIndex
            let words = try XCTUnwrap(texts.last { $0.frame.height > 0 }, "no words with \(block.starts)")
            // The chip in those words: its link, top to bottom.
            let links = words.links.allElementsBoundByIndex.filter { $0.label.contains(block.chip) || ($0.value as? String ?? "").contains(block.chip) }.sorted { $0.frame.minY < $1.frame.minY }
            let chip = try XCTUnwrap(links.count > block.nth ? links[block.nth] : nil, "no #\(block.chip) chip for \(block.starts): \(words.links.allElementsBoundByIndex.map { "\($0.label) \($0.frame)" })")
            XCTAssertTrue(chip.frame.minY > topEdge && chip.frame.maxY < dock.frame.minY, "the #\(block.chip) chip for \(block.starts) isn't on screen (\(chip.frame))")
            return chip
        }
        // The measure tells two chips apart (#102 and #101), so the same picture after a swipe is no accident.
        let other = Self.difference(try chipOf(blocks[0]).screenshot().image, try chipOf(blocks[1]).screenshot().image)
        XCTAssertGreaterThan(other, 0.02, "two different chips measured alike (\(other))")
        for block in blocks {
            let chip = try chipOf(block)
            let untouched = chip.screenshot().image
            // Held briefly first, its link pressed (lit), then dragged; held much longer, the link
            // lifts to be dragged itself and the swipe doesn't begin.
            let start = chip.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            start.press(forDuration: 0.2, thenDragTo: start.withOffset(CGVector(dx: window.width * 0.45, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0.6)
            settle(1)
            let swipe = (probe()?.json["transcript"] as? [String: Any])?["swipe"] as? [String: Any]
            let drawn = swipe?["drawn"] as? Double ?? 0, chipOut = swipe?["chipOut"] as? Double ?? -1
            XCTAssertGreaterThan(drawn, 0.01, "\(block.starts): the dragged block was drawn blank (\(swipe ?? [:]))")
            XCTAssertEqual(chipOut, 0, accuracy: 0.5, "\(block.starts): a chip reached \(chipOut) pt past the dragged block, left in its place (\(swipe ?? [:]))")
            let card = app.descendants(matching: .any)["snippet-chip-quote"]
            XCTAssertTrue(card.waitForExistence(timeout: 5), "\(block.starts): the swipe from its chip quoted nothing")
            XCTAssertTrue(card.label.contains(block.quoted), "\(block.starts): the quote isn't its block: \(card.label)")
            // The link's press ended with the swipe: still in the conversation, nothing opened.
            XCTAssertTrue(transcript.exists && composer.exists, "\(block.starts): letting go opened the #\(block.chip) link")
            removeQuote()
            XCTAssertTrue(card.waitForNonExistence(timeout: 5), "the quote didn't leave the box")
            // And the chip is as it was before it was touched: not lit, not lifted.
            let after = try chipOf(block).screenshot().image
            let difference = Self.difference(untouched, after)
            print("chip \(block.chip) in \(block.starts): difference after the swipe \(difference)")
            XCTAssertLessThan(difference, 0.02, "\(block.starts): the #\(block.chip) chip looks pressed after the swipe (difference \(difference))")
            keep("chip-after-swipe-\(block.nth)-\(block.chip)")
        }
    }

    /// How far apart two pictures of the same thing are: the mean of their pixels' differences,
    /// 0 (the same) to 1, drawn at one small size.
    private static func difference(_ a: UIImage, _ b: UIImage) -> Double {
        let w = 48, h = 16
        func pixels(_ image: UIImage) -> [UInt8] {
            var data = [UInt8](repeating: 0, count: w * h * 4)
            if let cg = image.cgImage, let context = CGContext(data: &data, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) {
                context.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
            }
            return data
        }
        let (x, y) = (pixels(a), pixels(b))
        var total = 0
        for i in 0..<x.count where i % 4 != 3 { total += abs(Int(x[i]) - Int(y[i])) }
        return Double(total) / Double(w * h * 3 * 255)
    }

    /// 18. Subagents: the chip is one of the setting chips over the box, its count changing in place
    /// (the box and the dock don't move, and the other chips stay whole beside it); its browser
    /// lists the tree, nested ones too; a child opens read-only (no box, its bar instead) and its bar
    /// goes back up to the parent, as Back does on a phone.
    func test18SubagentsChipBrowserAndChild() async throws {
        try await host.send(Self.main, ["/delegate 45"])
        open(Self.main)
        openSettings()
        XCTAssertTrue(subagentsChip.waitForExistence(timeout: 20), "no Subagents chip among the settings once the agent spawned subagents")
        let rest = box.frame
        let dockRest = dock.frame
        let active = expectation(for: NSPredicate(format: "label CONTAINS 'active'"), evaluatedWith: subagentsChip)
        await fulfillment(of: [active], timeout: 15)
        for sample in 1...4 {
            XCTAssertEqual(box.frame.minY, rest.minY, accuracy: 1, "the box moved as the count changed (\(sample))")
            XCTAssertEqual(dock.frame.height, dockRest.height, accuracy: 1, "the dock changed height as the count changed (\(sample))")
            XCTAssertLessThanOrEqual(subagentsChip.frame.maxY, dock.frame.minY + 1, "the chip isn't over the box")
            settle(0.7)
        }
        assertTranscriptDrawn("chip shown")
        // Whole, one line, inside the screen, and not over the chip beside it.
        XCTAssertLessThan(subagentsChip.frame.height, 60, "the chip broke onto two lines")
        XCTAssertGreaterThanOrEqual(subagentsChip.frame.minX, window.minX)
        let next = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Model,'")).firstMatch
        if next.exists, next.frame.width > 0 {
            XCTAssertLessThanOrEqual(subagentsChip.frame.maxX, next.frame.minX + 1, "the Subagents chip covers the Model chip")
        }
        keep("subagents-chip")

        subagentsChip.tap()
        let list = app.descendants(matching: .any)["subagents-list"]
        XCTAssertTrue(list.waitForExistence(timeout: 10), "no subagents browser")
        for name in ["API boundary refactor", "Contract validator", "Test reliability", "Domain model audit"] {
            XCTAssertTrue(app.descendants(matching: .any)["subagent:\(name)"].waitForExistence(timeout: 10), "\(name) isn't in the browser")
        }
        keep("subagents-browser")
        app.descendants(matching: .any)["subagent:Contract validator"].tap()
        let footer = app.descendants(matching: .any)["subagent-footer"]
        XCTAssertTrue(footer.waitForExistence(timeout: 10), "a subagent opened without its read-only bar")
        XCTAssertFalse(composer.exists, "a read-only subagent has a box")
        XCTAssertTrue(transcript.waitForExistence(timeout: 10), "no transcript for the subagent")
        assertTranscriptDrawn("subagent")
        XCTAssertGreaterThan(footer.frame.minY, window.midY, "the bar isn't where the box would be")
        XCTAssertLessThanOrEqual(footer.frame.maxY, window.maxY + 1, "the bar runs off the screen")
        keep("subagent-child")

        // Up to its parent (another subagent), then up again to the session.
        app.buttons["subagent-parent"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["subagent-footer"].waitForExistence(timeout: 10), "the parent subagent didn't open")
        if isPhone {
            app.navigationBars.buttons.firstMatch.tap()
        } else {
            app.buttons["subagent-parent"].tap()
        }
        XCTAssertTrue(composer.waitForExistence(timeout: 10), "back at the session, its box isn't there")
        assertBarOnEdge("back at the parent")
    }

    /// 19. Typing while subagents report: every key lands and the box holds still as counts change.
    func test19TypingWhileSubagentsWork() async throws {
        try await host.send(Self.main, ["/delegate 30"])
        open(Self.main)
        openSettings()
        XCTAssertTrue(subagentsChip.waitForExistence(timeout: 20), "no Subagents chip")
        focusComposer()
        let rest = dock.frame
        let typed = "subagents keep working while I type this"
        for character in typed { composer.typeText(String(character)) }
        XCTAssertEqual(composer.value as? String, typed, "keystrokes were lost while subagents reported")
        XCTAssertEqual(dock.frame.maxY, rest.maxY, accuracy: 1, "the box moved while subagents reported")
        assertBarOnKeyboard("typing with subagents")
        clearDraft()
    }

    /// 45. The settings chips, and the / suggestions in their place, stand right on the box: in both
    /// widths of an iPad, in the next session too, and after a queue that came and went. (They floated
    /// 39 points too high, over the working line.)
    func test45ChipsStandOnTheBox() async throws {
        if !isPhone { XCUIDevice.shared.orientation = .landscapeLeft }
        try await host.send(Self.main, ["/long 6"])
        open(Self.main)
        openSettings()
        assertChipsOnTheBox("chips open")
        if isPhone { back() }
        open(Self.other)
        openSettings()
        assertChipsOnTheBox("chips in the next session")
        for sign in ["/", "@"] {
            focusComposer()
            composer.typeText(sign)
            let list = app.descendants(matching: .any)["suggestions"]
            XCTAssertTrue(list.waitForExistence(timeout: 10), "no suggestions for \(sign)")
            settle(1)
            let gap = dock.frame.minY - list.frame.maxY
            XCTAssertTrue(gap >= 0 && gap <= 14, "the suggestions for \(sign) stand \(gap) pt over the box")
            XCTAssertGreaterThanOrEqual(list.frame.minY, topEdge, "the suggestions for \(sign) lie over the session's name")
            keep("suggestions \(sign == "/" ? "commands" : "files")")
            clearDraft()
        }
        if !isPhone {
            XCUIDevice.shared.orientation = .portrait
            settle(1.5)
            openSettings()
            assertChipsOnTheBox("chips in portrait")
        }

        if isPhone { back() }
        open(Self.main)
        try await host.send(Self.main, ["/stream 400", "One more thing for later."])
        XCTAssertTrue(tray.waitForExistence(timeout: 15), "no queue")
        openSettings()
        settle(1)
        XCTAssertLessThanOrEqual(modelChip.frame.maxY, tray.frame.minY + 1, "the chips lie over the queue")
        XCTAssertGreaterThanOrEqual(modelChip.frame.maxY, tray.frame.minY - 14, "the chips float over the queue")
        let uid = try await host.uid(Self.main)
        try await host.emptyQueue(uid)
        XCTAssertTrue(tray.waitForNonExistence(timeout: 15), "the queue is still there")
        settle(1)
        openSettings()
        assertChipsOnTheBox("chips after the queue")
    }

    /// 46. On a phone with the keyboard up, the / suggestions keep between the bar and the box at every text size,
    /// and the last of them can be reached.
    func test46SuggestionsKeepToTheirRoom() throws {
        for size in ["", "UICTContentSizeCategoryAccessibilityXXXL"] {
            if !size.isEmpty {
                app.terminate()
                app.launchArguments += ["-UIPreferredContentSizeCategoryName", size]
                app.launch()
                try enroll()
            }
            open(Self.other)
            focusComposer()
            composer.typeText("/")
            let list = app.descendants(matching: .any)["suggestions"]
            XCTAssertTrue(list.waitForExistence(timeout: 10), "no suggestions")
            settle(1)
            keep(size.isEmpty ? "suggestions, normal text" : "suggestions, largest text")
            XCTAssertGreaterThanOrEqual(list.frame.minY, topEdge, "the suggestions lie over the session's name \(size)")
            let gap = dock.frame.minY - list.frame.maxY
            XCTAssertTrue(gap >= 0 && gap <= 14, "the suggestions stand \(gap) pt over the box \(size)")
            let last = list.buttons.matching(NSPredicate(format: "label CONTAINS '/permissions'")).firstMatch
            for _ in 0..<12 where !(last.exists && last.isHittable && last.frame.midY < list.frame.maxY) { list.swipeUp(velocity: .slow) }
            XCTAssertTrue(last.isHittable && last.frame.midY < list.frame.maxY, "the last suggestion can't be reached \(size)")
            keep(size.isEmpty ? "the last one, normal text" : "the last one, largest text")
            // The box is whole again once the / is gone.
            composer.typeText(XCUIKeyboardKey.delete.rawValue)
            XCTAssertTrue(app.buttons["Attach"].firstMatch.waitForExistence(timeout: 5), "+ isn't back \(size)")
        }
    }

    /// 47. A session that finished before six others is found and opened as a person would: none is folded away for
    /// having finished. The tests share a host, and leave more finished sessions the longer they run.
    func test47ASessionThatFinishedBeforeOthersOpens() async throws {
        guard isPhone else { throw XCTSkip("A phone's: an iPad opens a session from its sidebar.") }
        // Finished already on a new host; read by an earlier test, it finishes again, before the others do.
        if try await !host.finished().contains(Self.other) { try await host.send(Self.other, ["Note this first"]) }
        try await finishes([Self.other])
        let titles = (1...5).map { "Finished \($0)" }
        for title in titles {
            let uid = try await host.start(title, beside: Self.other)
            addTeardownBlock { [host] in try await host?.end(uid) }
        }
        for title in titles { try await host.send(title, ["Note this"]) }
        try await finishes(titles)
        let all = try await host.finished()
        XCTAssertGreaterThanOrEqual(all.count, 7, "finished: \(all)")
        app.reach(app.descendants(matching: .any)["session:\(Self.other)"].firstMatch)
        keep("seven finished sessions")
        open(Self.other)
        XCTAssertTrue(app.staticTexts[Self.other].firstMatch.exists, "the session opened isn't \(Self.other)")
    }

    /// Waits until each has finished, and nobody has read it.
    private func finishes(_ titles: [String], line: UInt = #line) async throws {
        let end = Date(timeIntervalSinceNow: 45)
        while Date() < end {
            if try await Set(titles).isSubset(of: host.finished()) { return }
            try await Task.sleep(for: .milliseconds(500))
        }
        let finished = try await host.finished()
        XCTFail("not finished in 45 s: \(titles.filter { !finished.contains($0) })", line: line)
    }

    /// 47. A comment on a line of the changes, left half-written, is back on its line when you come back to it.
    func test47AHalfWrittenCommentIsThereWhenYouComeBack() throws {
        open(Self.other)
        openChanges()
        changedLine.tap()
        XCTAssertTrue(commentField.waitForExistence(timeout: 5), "no box for the comment")
        settle(1)
        commentField.typeText("Why three steps?")
        closeChanges.tap()
        XCTAssertTrue(commentField.waitForNonExistence(timeout: 5), "the changes didn't close")
        openChanges()
        XCTAssertTrue(commentField.waitForExistence(timeout: 10), "the box isn't back on its line")
        XCTAssertEqual(commentField.value as? String, "Why three steps?")
        keep("a half-written comment, back")
        // Cancelled, it's gone for good.
        app.buttons["Cancel"].firstMatch.tap()
        closeChanges.tap()
        openChanges()
        XCTAssertFalse(commentField.waitForExistence(timeout: 3), "a cancelled comment came back")
    }

    /// 48. The line you comment on stands above the box and the keyboard, also as the comment grows.
    func test48TheCommentedLineStandsOverTheBox() throws {
        open(Self.other)
        openChanges()
        changedLine.tap()
        XCTAssertTrue(commentField.waitForExistence(timeout: 5), "no box for the comment")
        settle(2)
        keep("the commented line")
        XCTAssertLessThan(changedLine.frame.maxY, boxTop, "the line is behind the box")
        XCTAssertGreaterThan(changedLine.frame.minY, closeChanges.frame.maxY, "the line is behind the title")
        commentField.typeText("Why three steps? Two were enough for the old one, and nobody asked for a third.\nAnd what does it say now?")
        settle(2)
        XCTAssertLessThan(changedLine.frame.maxY, boxTop, "the line is behind the box once it grew")
        // As tall as the field gets.
        commentField.typeText("\nIs the third one new?\nWho sees it?\nAnd can they skip it?")
        settle(2)
        keep("the commented line, the longest box")
        XCTAssertLessThan(changedLine.frame.maxY, boxTop, "the line is behind the box at its tallest")
        XCTAssertGreaterThan(changedLine.frame.minY, closeChanges.frame.maxY, "the line is behind the title, the box at its tallest")
        app.buttons["Cancel"].firstMatch.tap()
    }

    /// Where the comment's box starts: a little over the line's place, its first words.
    private var boxTop: CGFloat { app.staticTexts["README.md:10"].firstMatch.frame.minY - 10 }

    private var changedLine: XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'line ' AND label CONTAINS 'New workspaces start'")).firstMatch }

    /// "Close" on a phone's sheet, "Close Diff" beside an iPad's conversation.
    private var closeChanges: XCUIElement { app.buttons.matching(NSPredicate(format: "label IN {'Close', 'Close Diff'}")).firstMatch }

    private var commentField: XCUIElement { app.descendants(matching: .any)["diff-comment"].firstMatch }

    private func openChanges() {
        // Its panels are among the chips over the box.
        openSettings()
        let panels = app.buttons["Panels"].firstMatch
        XCTAssertTrue(panels.waitForExistence(timeout: 5), "no panels over the box")
        panels.tap()
        let changes = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Diff'")).firstMatch
        XCTAssertTrue(changes.waitForExistence(timeout: 5), "no Diff among the panels")
        changes.tap()
        XCTAssertTrue(changedLine.waitForExistence(timeout: 15), "no line to comment on")
        settle(1)
    }

    /// 50. A tap on what you quoted goes to where it's from: near the end, and in a part not read in yet.
    func test50ATapOnAQuoteGoesToItsParagraph() async throws {
        try await host.send(Self.main, ["/long 120"])
        open(Self.main)
        // A point of the 118th turn's list and one of the first turn's, each there once.
        for request in [2357, 17] {
            let point = "Point 2: the users query misses the cache on request \(request)."
            try await host.send(Self.main, ["> - \(point)\n\nWhy this one?"])
            let said = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'You: ' AND label CONTAINS %@", "request \(request).")).firstMatch
            XCTAssertTrue(said.waitForExistence(timeout: 20), "the message with the quote isn't there")
            // Its answer says the words again; until it's in, the message moves up under the finger.
            XCTAssertTrue(app.textViews.matching(NSPredicate(format: "value BEGINSWITH 'Done: noted' AND value CONTAINS %@", point)).firstMatch.waitForExistence(timeout: 40), "\(request): no answer")
            let latest = app.buttons["jump-to-latest"].firstMatch
            settle(2)
            if latest.exists { latest.tap(); settle(1.5) }
            keep("quote \(request), before")
            // Its first lines are the quote's, your words are under them.
            said.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0)).withOffset(CGVector(dx: 0, dy: 22)).tap()
            let list = app.textViews.matching(NSPredicate(format: "value CONTAINS %@ AND value CONTAINS 'Point 1:'", point)).firstMatch
            XCTAssertTrue(list.waitForExistence(timeout: 60), "\(request): the conversation didn't go there")
            settle(2.5)
            keep("quote \(request), gone to")
            XCTAssertTrue(list.exists, "\(request): it left again")
            // The point is the list's second: its text starts a little over the edge the point stands under.
            XCTAssertLessThan(list.frame.minY, topEdge + 20, "\(request): the point isn't at the top")
            XCTAssertGreaterThan(list.frame.maxY, topEdge + 20, "\(request): the point is over the top edge")
            XCTAssertTrue(latest.exists, "\(request): no way back to the end")
            latest.tap()
            settle(1.5)
        }
    }

    private var modelChip: XCUIElement { app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Model,'")).firstMatch }

    private func assertChipsOnTheBox(_ when: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(modelChip.waitForExistence(timeout: 5), "\(when): no chips", file: file, line: line)
        settle(1)
        let gap = dock.frame.minY - modelChip.frame.maxY
        XCTAssertGreaterThanOrEqual(gap, 0, "\(when): the chips lie over the box", file: file, line: line)
        XCTAssertLessThanOrEqual(gap, 14, "\(when): the chips float \(gap) pt over the box", file: file, line: line)
        keep(when)
    }

    // MARK: Elements

    private var subagentsChip: XCUIElement { app.buttons["subagents-chip"].firstMatch }

    /// The setting chips out over the box (the grabber on the box's top edge).
    private func openSettings() {
        let grabber = app.buttons["Show session settings"].firstMatch
        if grabber.waitForExistence(timeout: 10) { grabber.tap() }
        settle()
    }

    /// 51. A message that waits its turn is named the moment it's sent: on the line of a folded queue with others in
    /// it, and on a phone on its side with the keyboard up, where the queue has no room.
    func test51WhatYouJustQueuedIsNeverOutOfSight() async throws {
        try await host.send(Self.main, ["/stream 200"] + Self.queued(1))
        open(Self.main)
        focusComposer()
        XCTAssertTrue(tray.waitForExistence(timeout: 15), "no queue")
        let line = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Up next'")).firstMatch
        let folds = (line.value as? String)?.hasPrefix("Open") == true
        if folds {
            line.tap()
            settle()
        }
        try queue("Olive goes on the folded line", on: line)
        keep("queued, folded")
        guard isPhone else { return }
        XCUIDevice.shared.orientation = .landscapeLeft
        settle(1.5)
        if !keyboardUp { focusComposer() }
        try queue("Papaya goes on it with no room", on: line)
        keep("queued, on its side")
        // The line gives way again.
        XCTAssertTrue(line.waitForNonExistence(timeout: 12), "the queue's line stayed where the box needs the room")
        XCUIDevice.shared.orientation = .portrait
        settle(1.5)
        // As it was, for the tests after it.
        if folds, line.waitForExistence(timeout: 5) { line.tap() }
    }

    /// 52. A queued message from a sender claiming a 40-character name: "name not verified"
    /// stands whole on screen, the name giving way, at the usual text size and the largest
    /// (where the doubt has a line of its own). Needs the demo host's own token too
    /// (`TEST_RUNNER_AH_DEMO_LOCAL_TOKEN=<demo.json localToken>`): only a sender ah can't
    /// name may claim one.
    func test56AClaimedNameKeepsItsDoubtWhole() async throws {
        guard let local = environment["AH_DEMO_LOCAL_TOKEN"] else {
            throw XCTSkip("Set TEST_RUNNER_AH_DEMO_LOCAL_TOKEN (demo.json localToken) and a demo host.")
        }
        try await host.send(Self.main, ["/stream 400"])
        try await host.sendClaimed(Self.main, name: String(repeating: "A", count: 40), icon: "🪐",
                                   text: "Then tell the chief", localToken: local)
        open(Self.main)
        try assertDoubtWhole("usual text")
        keep("claimed name queued")
        // The largest text: the same queue, read again.
        app.terminate()
        app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        app.launch()
        try enroll()
        open(Self.main)
        try assertDoubtWhole("largest text", stacked: true)
        keep("claimed name queued, largest text")
    }

    /// 57. A swipe right on your own message quotes it, as on an answer: a quote in the box, never its bare
    /// words over it. A drag across it that scrolls puts nothing there (what turns into one: `SwipeTravel`).
    func test57ASwipeOnYourOwnMessageQuotesIt() async throws {
        try await host.send(Self.main, ["Look at the index."])
        open(Self.main)
        settle(1.5)
        // The answer says the words again: yours is the one with nothing before them, on the right.
        func own() throws -> XCUIElement {
            let said = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Look at the index.' AND NOT label CONTAINS 'Done' AND NOT label CONTAINS 'request'"))
            return try XCTUnwrap(said.allElementsBoundByIndex.last {
                $0.isHittable && $0.frame.minY > topEdge && $0.frame.maxY < dock.frame.minY && $0.frame.maxX > window.maxX - 60
            }, "no message of your own on screen")
        }
        let bubble = try own()
        let quote = app.descendants(matching: .any)["snippet-chip-quote"], reused = app.descendants(matching: .any)["snippet-chip-reuse"]
        let start = bubble.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5))
        start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 60, dy: 100)), withVelocity: .slow, thenHoldForDuration: 0.2)
        settle(1)
        XCTAssertFalse(quote.exists || reused.exists, "a scroll across your own message put it in the box")
        let again = try own().coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5))
        again.press(forDuration: 0.05, thenDragTo: again.withOffset(CGVector(dx: 100, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0.4)
        XCTAssertTrue(quote.waitForExistence(timeout: 5), "a swipe right put no quote in the box")
        XCTAssertTrue(quote.label.contains("Look at the index.") && !quote.label.contains("Done"), "the quote isn't your message: \(quote.label)")
        XCTAssertFalse(reused.exists, "a swipe right put your message over the box as it is")
        settle(1)
        keep("own-message-quoted")
        removeQuote()
    }

    /// The queue's row says the claimed name and, whole, that nobody checked it: both inside the tray and the
    /// window, side by side or, stacked, the doubt under the name. (A row's own identifier covers its texts', so
    /// they're found by what they say.) The tray's top line stays "Sender unknown".
    private func assertDoubtWhole(_ when: String, stacked: Bool = false) throws {
        XCTAssertTrue(tray.waitForExistence(timeout: 15), "no queue tray, \(when)")
        // A test before may have left the queue folded, which the app remembers: its rows are shown open.
        let line = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Sender unknown'")).firstMatch
        if (line.value as? String)?.hasPrefix("Folded") == true {
            line.tap()
            settle()
        }
        let doubt = tray.staticTexts["name not verified"].firstMatch
        XCTAssertTrue(doubt.waitForExistence(timeout: 15), "no doubt shown, \(when)")
        settle()
        let name = tray.staticTexts[String(repeating: "A", count: 40)].firstMatch
        XCTAssertTrue(name.exists, "no claimed name shown, \(when)")
        XCTAssertTrue(tray.staticTexts["Sender unknown · 1"].exists || tray.buttons["Sender unknown, 1"].exists, "the top line names nobody, \(when)")
        for (what, frame) in [("name", name.frame), ("doubt", doubt.frame)] {
            for (where_, box) in [("tray", tray.frame), ("window", window)] {
                XCTAssertGreaterThanOrEqual(frame.minX, box.minX, "the \(what) starts outside the \(where_), \(when): \(frame) in \(box)")
                XCTAssertLessThanOrEqual(frame.maxX, box.maxX, "the \(what) ends outside the \(where_), \(when): \(frame) in \(box)")
            }
            XCTAssertGreaterThan(frame.width, 40, "the \(what) is squeezed, \(when): \(frame)")
        }
        if stacked {
            XCTAssertGreaterThanOrEqual(doubt.frame.minY, name.frame.maxY - 1, "the doubt has no line of its own, \(when)")
        } else {
            XCTAssertGreaterThanOrEqual(doubt.frame.minX, name.frame.maxX, "the doubt is not beside the name, \(when)")
        }
    }

    private func queue(_ words: String, on line: XCUIElement) throws {
        composer.typeText(words)
        app.buttons["Queue"].firstMatch.tap()
        XCTAssertTrue(line.waitForExistence(timeout: 2), "no line of the queue")
        XCTAssertTrue((line.value as? String ?? "").contains(words), "it isn't named: \(line.value as? String ?? "")")
    }

    private var composer: XCUIElement { app.textViews["composer"] }
    /// The lowest of the demo's lists of points ("### After step …", "- Point 1: …") wholly
    /// between the top bar and the box.
    private func pointsOnScreen() -> XCUIElement? {
        app.textViews.matching(NSPredicate(format: "value CONTAINS 'Point 1: the users query'")).allElementsBoundByIndex
            .last { $0.isHittable && $0.frame.minY > topEdge && $0.frame.maxY < dock.frame.minY }
    }

    private var dock: XCUIElement { app.descendants(matching: .any)["composer-dock"] }
    private var tray: XCUIElement { app.descendants(matching: .any)["queue-tray"] }
    private var transcript: XCUIElement { app.collectionViews["transcript"] }
    /// The box itself: the text field's frame stands for it (the box is a few points around it).
    /// Its words. (Whether the box holds still is the dock's to say: with a second line the words
    /// stand lower in it, though its edges haven't moved.)
    private var box: XCUIElement { composer }
    /// Where the conversation ends: the box's bar, or a read-only subagent's, which stands in its place.
    private var barTop: CGFloat { (dock.exists ? dock : app.descendants(matching: .any)["subagent-footer"]).frame.minY }
    private var keyboard: XCUIElement { app.keyboards.firstMatch }
    private var keyboardUp: Bool { keyboard.exists && keyboard.frame.height > 60 }
    private var keyboardOnScreen: Bool { keyboardUp && keyboard.frame.minY < window.maxY - 1 }
    private var window: CGRect { app.windows.firstMatch.frame }
    /// The bottom of the navigation bar (a phone's pushed session), or the window's top.
    private var topEdge: CGFloat {
        let bar = app.navigationBars.firstMatch
        return bar.exists ? bar.frame.maxY : window.minY
    }

    private var isPhone: Bool { UIDevice.current.userInterfaceIdiom == .phone }

    // MARK: Steps

    private func open(_ title: String, keepDraft: Bool = false) {
        if isPhone, app.tabBars.buttons["Inbox"].exists { app.tabBars.buttons["Inbox"].tap() }
        let row = app.descendants(matching: .any).matching(identifier: "session:\(title)").firstMatch
        app.reach(row, unfolding: true)
        // An iPad in portrait may have put its sidebar away behind the session.
        if !isPhone, !row.waitForExistence(timeout: 3), app.buttons["Show Sidebar"].exists { app.buttons["Show Sidebar"].tap() }
        XCTAssertTrue(row.waitForExistence(timeout: 15), "no session row for \(title)")
        row.tap()
        XCTAssertTrue(composer.waitForExistence(timeout: 15), "no composer in \(title)")
        XCTAssertTrue(transcript.waitForExistence(timeout: 15), "no transcript in \(title)")
        settle(1.5)
        if !keepDraft { clearDraft() }
    }

    /// A draft left from an earlier test (they're kept per session, across launches) goes first.
    private func clearDraft() {
        var cleared = false
        for _ in 0..<3 {
            let left = (composer.value as? String) ?? ""
            guard !left.isEmpty, left != composer.placeholderValue else { break }
            // All of it selected, then deleted: deleting from a tap's caret left the text after it, and
            // a tap in the box's corner lands on Send (or Queue) instead.
            composer.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.2)).tap()
            composer.press(forDuration: 1.1)
            let all = app.menuItems["Select All"].exists ? app.menuItems["Select All"] : app.buttons["Select All"]
            if all.waitForExistence(timeout: 3) {
                all.tap()
                composer.typeText(XCUIKeyboardKey.delete.rawValue)
            } else {
                composer.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: left.count + 2))
            }
            cleared = true
        }
        if cleared { dismissKeyboardByTap() }
    }

    /// Away from the session: a phone goes back to its list; an iPad keeps its sidebar beside the
    /// session, where the next `open` picks another.
    private func back() {
        if keyboardUp { dismissKeyboardByTap() }
        guard isPhone else { return }
        let back = app.navigationBars.buttons.firstMatch
        XCTAssertTrue(back.waitForExistence(timeout: 5))
        back.tap()
        settle()
    }

    /// An iPad has nowhere to go back to: the session is still there, and its row in the list to the left of it.
    private func assertBesideItsList(_ title: String, _ what: String) {
        XCTAssertTrue(composer.exists && transcript.exists, "\(what) left the session")
        let row = app.descendants(matching: .any).matching(identifier: "session:\(title)").firstMatch
        guard row.exists else { return XCTFail("after \(what) the list isn't beside the session") }
        XCTAssertGreaterThan(row.frame.width, 100, "after \(what) the list has no width: \(row.frame)")
        XCTAssertTrue(row.frame.minX >= window.minX && row.frame.maxX <= transcript.frame.minX + 1, "after \(what) the list isn't beside the session: \(row.frame), the transcript \(transcript.frame)")
    }

    private func focusComposer() {
        composer.tap()
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5), "no keyboard after tapping the box")
        settle()
    }

    private func dismissKeyboardByTap() {
        transcript.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25)).tap()
        let gone = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: keyboard)
        wait(for: [gone], timeout: 5)
        settle()
    }

    private func paste(into field: XCUIElement? = nil) {
        (field ?? composer).press(forDuration: 1.0)
        let item = app.menuItems["Paste"].exists ? app.menuItems["Paste"] : app.buttons["Paste"]
        XCTAssertTrue(item.waitForExistence(timeout: 5), "no Paste in the box's menu")
        item.tap()
        settle()
    }

    private func expandQueue() {
        let more = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Show ' AND label ENDSWITH 'more queued messages'")).firstMatch
        if !more.exists {
            // Folded to its line: open it first.
            app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Up next'")).firstMatch.tap()
            settle()
        }
        if more.waitForExistence(timeout: 3) { more.tap() }
        settle()
    }

    /// Long enough for an animation (the keyboard's, a fold's) to land.
    private func settle(_ seconds: TimeInterval = 0.8) {
        Thread.sleep(forTimeInterval: seconds)
    }

    // MARK: Assertions

    /// On the keyboard: no gap under the bar and no overlap with the keys. XCUI's keyboard is its
    /// keys, without the suggestions row above them (part of the keyboard all the same), so against
    /// it alone a bar on the keyboard sits up to a suggestions row above. The app's layout probe
    /// (`-AHLayoutProbe`, debug builds) has the keyboard's real top: there, the dock's bottom is it.
    private func assertBarOnKeyboard(_ when: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(keyboardUp, "\(when): no keyboard", file: file, line: line)
        let bar = dock.frame, keys = keyboard.frame
        XCTAssertLessThanOrEqual(bar.maxY, keys.minY + 1, "\(when): the bar is \(bar.maxY - keys.minY) pt into the keys", file: file, line: line)
        XCTAssertGreaterThanOrEqual(bar.maxY, keys.minY - 64, "\(when): a \(keys.minY - bar.maxY) pt gap between the bar and the keys", file: file, line: line)
        if let probe = probe() {
            XCTAssertEqual(probe.dockBottom, probe.keyboardTop, accuracy: 1, "\(when): the dock ends at \(probe.dockBottom), the keyboard starts at \(probe.keyboardTop)", file: file, line: line)
            XCTAssertLessThanOrEqual(probe.keyboardTop, keys.minY + 1, "\(when): the keyboard guide is under the keys' top", file: file, line: line)
        }
        assertBarUnderTop(when, file: file, line: line)
        keep(when)
    }

    /// What the app's layout probe says (debug builds launched with `-AHLayoutProbe`), or nil.
    private func probe() -> (keyboardTop: CGFloat, dockBottom: CGFloat, json: [String: Any])? {
        let element = app.descendants(matching: .any)["layout-probe"]
        guard element.exists, let text = element.value as? String, let data = text.data(using: .utf8),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let top = json["keyboardTopInWindow"] as? Double,
              let dock = json["dockInWindow"] as? [[Double]], dock.count == 2, dock[0].count == 2, dock[1].count == 2 else { return nil }
        return (CGFloat(top), CGFloat(dock[0][1] + dock[1][1]), json)
    }

    /// No keyboard: the bar stands on the bottom edge (above the home indicator).
    private func assertBarOnEdge(_ when: String, file: StaticString = #filePath, line: UInt = #line) {
        let bar = dock.frame
        XCTAssertLessThanOrEqual(bar.maxY, window.maxY + 0.5, "\(when): the bar runs off the bottom", file: file, line: line)
        XCTAssertGreaterThanOrEqual(bar.maxY, window.maxY - 56, "\(when): the bar floats \(window.maxY - bar.maxY) pt above the bottom", file: file, line: line)
        assertBarUnderTop(when, file: file, line: line)
        keep(when)
    }

    private func assertBarUnderTop(_ when: String, file: StaticString, line: UInt) {
        XCTAssertGreaterThanOrEqual(dock.frame.minY, topEdge - 0.5, "\(when): the bar reaches up under the navigation bar", file: file, line: line)
    }

    /// The queue: under the navigation bar, above the box, and no more than half the room above the keyboard.
    private func assertQueueBounded(_ when: String, file: StaticString = #filePath, line: UInt = #line) {
        let queue = tray.frame
        let floor = keyboardUp ? keyboard.frame.minY : window.maxY
        XCTAssertGreaterThanOrEqual(queue.minY, topEdge - 0.5, "\(when): the queue reaches under the navigation bar (\(queue.minY) < \(topEdge))", file: file, line: line)
        XCTAssertLessThanOrEqual(queue.maxY, box.frame.minY + 0.5, "\(when): the queue overlaps the box", file: file, line: line)
        XCTAssertLessThanOrEqual(queue.height, (floor - topEdge) * 0.5 + 1, "\(when): the queue takes \(Int(queue.height)) of \(Int(floor - topEdge)) pt", file: file, line: line)
        if let strip = Optional(app.descendants(matching: .any)["attachments"]), strip.exists {
            XCTAssertFalse(queue.intersects(strip.frame), "\(when): the queue and the pictures overlap", file: file, line: line)
        }
    }

    /// The transcript between the top bar and the composer is drawn: the screenshot has text in it,
    /// not one flat color (a blank transcript still lists its rows to accessibility).
    private func assertTranscriptDrawn(_ when: String, minimumHeight: CGFloat = 60, file: StaticString = #filePath, line: UInt = #line) {
        let top = topEdge, bottom = barTop
        XCTAssertGreaterThanOrEqual(bottom - top, minimumHeight, "\(when): the transcript has \(bottom - top) pt", file: file, line: line)
        guard bottom - top >= 20 else { return }
        let shot = XCUIScreen.main.screenshot()
        let region = CGRect(x: window.minX + 40, y: top + 4, width: window.width - 56, height: bottom - top - 8)
        let ink = Self.ink(in: shot.image, region: region)
        XCTAssertGreaterThan(ink, 0.004, "\(when): the transcript is blank (\(String(format: "%.4f", ink)) of it has ink)", file: file, line: line)
        keep(when, shot)
    }

    /// Text rows of the transcript in view, top to bottom.
    private func transcriptTexts() -> [XCUIElement] {
        let top = topEdge, bottom = barTop
        return transcript.staticTexts.allElementsBoundByIndex
            .filter { $0.exists && $0.frame.minY > top + 2 && $0.frame.maxY < bottom - 2 && !$0.label.isEmpty }
            .sorted { $0.frame.minY < $1.frame.minY }
    }

    /// What the transcript says in view, top to bottom: its texts, its steps (a step's row is a
    /// button: "Ran npm test, Done") and its prose (a text view, `SelectableProse`, whose words
    /// are its value). With the keyboard up the view is a few lines tall, and often it holds only
    /// steps and prose: counting texts alone, it said nothing before or after.
    private func transcriptWords() -> [String] {
        let top = topEdge, bottom = barTop
        // Read in one go: asked for one at a time, they took minutes as the turn wrote more of them.
        guard let root = try? transcript.snapshot() else { return [] }
        var said: [(CGFloat, String)] = []
        func walk(_ e: any XCUIElementSnapshot) {
            if e.frame.minY > top + 2, e.frame.maxY < bottom - 2 {
                switch e.elementType {
                case .staticText, .button: said.append((e.frame.minY, e.label))
                case .textView: said.append((e.frame.minY, e.value as? String ?? ""))
                default: break
                }
            }
            e.children.forEach(walk)
        }
        walk(root)
        return said.filter { !$0.1.isEmpty }.sorted { $0.0 < $1.0 }.map(\.1)
    }

    /// A text near the middle of the transcript's view, to watch: one whose words show once in
    /// view, so it's the one found again. A step's "Thinking", "Read" or "The agent took 15s"
    /// repeat down the screen, and the first of them was taken for the one watched: test 11
    /// reported 397 points of movement with every text where it had been.
    private func middleText() -> XCUIElement? {
        let middle = (topEdge + dock.frame.minY) / 2
        let texts = transcriptTexts()
        let counts = Dictionary(texts.map { ($0.label, 1) }, uniquingKeysWith: +)
        return texts.filter { counts[$0.label] == 1 }.min { abs($0.frame.midY - middle) < abs($1.frame.midY - middle) }
    }

    /// Keeps a screenshot in the results (and in AH_TOUR_OUT, when set) named for the moment.
    private func keep(_ when: String, _ shot: XCUIScreenshot? = nil) {
        let shot = shot ?? XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = "\(name) \(when)"
        attachment.lifetime = .keepAlways
        add(attachment)
        if let folder = environment["AH_TOUR_OUT"] {
            let file = "\(name)-\(when)".replacingOccurrences(of: "[^A-Za-z0-9-]+", with: "-", options: .regularExpression)
            try? shot.pngRepresentation.write(to: URL(fileURLWithPath: folder).appendingPathComponent(file + ".png"))
        }
    }

    // MARK: Helpers

    /// The share of a region's pixels far from its most common shade: text, glyphs and tiles have
    /// some; a blank surface (or one flat gradient) has next to none.
    private static func ink(in image: UIImage, region: CGRect) -> Double {
        guard let cg = image.cgImage else { return 0 }
        let scale = CGFloat(cg.width) / image.size.width
        let pixels = CGRect(x: region.minX * scale, y: region.minY * scale, width: region.width * scale, height: region.height * scale).integral
        guard let crop = cg.cropping(to: pixels) else { return 0 }
        // Small enough to count quickly, big enough that a line of text survives.
        let width = 160, height = max(8, Int(160 * pixels.height / max(pixels.width, 1)))
        var gray = [UInt8](repeating: 0, count: width * height)
        let drawn: Bool = gray.withUnsafeMutableBytes { buffer in
            guard let context = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return false }
            context.draw(crop, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        guard drawn else { return 0 }
        var histogram = [Int](repeating: 0, count: 256)
        for value in gray { histogram[Int(value)] += 1 }
        let common = histogram.indices.max { histogram[$0] < histogram[$1] } ?? 0
        let far = gray.filter { abs(Int($0) - common) > 40 }.count
        return Double(far) / Double(gray.count)
    }

    /// A region's average brightness, 0 (black) to 1 (white).
    private static func brightness(in image: UIImage, region: CGRect) -> Double {
        guard let cg = image.cgImage else { return 1 }
        let scale = CGFloat(cg.width) / image.size.width
        let pixels = CGRect(x: region.minX * scale, y: region.minY * scale, width: region.width * scale, height: region.height * scale).integral
        guard let crop = cg.cropping(to: pixels) else { return 1 }
        let width = 64, height = max(4, Int(64 * pixels.height / max(pixels.width, 1)))
        var gray = [UInt8](repeating: 0, count: width * height)
        let drawn: Bool = gray.withUnsafeMutableBytes { buffer in
            guard let context = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return false }
            context.draw(crop, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        guard drawn, !gray.isEmpty else { return 1 }
        return Double(gray.reduce(0) { $0 + Int($1) }) / Double(gray.count) / 255
    }

    private static func picture(_ color: UIColor) -> UIImage {
        UIGraphicsImageRenderer(size: CGSize(width: 120, height: 90)).image { context in
            color.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 120, height: 90))
        }
    }

    /// A one-page PDF.
    private static func document() -> Data {
        UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 200, height: 260)).pdfData { context in
            context.beginPage()
            ("Pasted document" as NSString).draw(at: CGPoint(x: 20, y: 20), withAttributes: [.font: UIFont.systemFont(ofSize: 16)])
        }
    }

    /// A second of video: thirty pink frames, H.264 in an MP4.
    private static func video() throws -> Data {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".mp4")
        let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: 160, AVVideoHeightKey: 120])
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: 160, kCVPixelBufferHeightKey as String: 120])
        writer.add(input)
        writer.startWriting()
        writer.startSession(atSourceTime: .zero)
        for frame in 0..<30 {
            while !input.isReadyForMoreMediaData { Thread.sleep(forTimeInterval: 0.01) }
            var buffer: CVPixelBuffer?
            CVPixelBufferPoolCreatePixelBuffer(nil, adaptor.pixelBufferPool!, &buffer)
            guard let buffer else { continue }
            CVPixelBufferLockBaseAddress(buffer, [])
            let base = CVPixelBufferGetBaseAddress(buffer)!.assumingMemoryBound(to: UInt8.self)
            for i in stride(from: 0, to: CVPixelBufferGetBytesPerRow(buffer) * 120, by: 4) { base[i] = 0x90; base[i + 1] = 0x2D; base[i + 2] = 0xFF; base[i + 3] = 0xFF }
            CVPixelBufferUnlockBaseAddress(buffer, [])
            adaptor.append(buffer, withPresentationTime: CMTime(value: CMTimeValue(frame), timescale: 30))
        }
        input.markAsFinished()
        let done = DispatchSemaphore(value: 0)
        writer.finishWriting { done.signal() }
        done.wait()
        defer { try? FileManager.default.removeItem(at: url) }
        return try Data(contentsOf: url)
    }

    private static func queued(_ count: Int) -> [String] {
        (1...count).map { "Queued follow-up \($0) of \(count): check the users cache again after this." }
    }

    /// A fresh install pairs with the demo host using the setup code it was given.
    private func enroll() throws {
        let address = app.textFields["hostAddress"]
        guard address.waitForExistence(timeout: 4) else { return }
        guard let origin = environment["AH_DEMO_ORIGIN"], let code = environment["AH_DEMO_CODE"] else { throw XCTSkip("Not paired") }
        address.tap()
        address.typeText(origin)
        let field = app.textFields["setupCode"]
        field.tap()
        field.typeText(code)
        // On a phone it stands below the fold, and a list makes only the rows in sight.
        if !app.buttons["connectHost"].waitForExistence(timeout: 2) { app.swipeUp() }
        app.buttons["connectHost"].tap()
        XCTAssertTrue(address.waitForNonExistence(timeout: 20), "pairing with the demo host")
    }
}

/// The demo host's API, as the device signed in to it (`you` in demo.json): what another device of yours would do
/// to the session. The host's own token would send as "Sender unknown", and answers nothing for you.
/// The reactions a swipe left offers (the app's `Reaction.all`), by the label each button is named by.
enum Reaction {
    static let labels = ["Agree", "Disagree", "Explain", "Do it", "Ship it"]
}

struct DemoHost {
    let origin: URL
    let token: String

    private func call(_ method: String, _ path: String, _ body: [String: Any]? = nil) async throws -> Any {
        let data = try await read(method, path, body)
        return data.isEmpty ? [:] : try JSONSerialization.jsonObject(with: data)
    }

    private func read(_ method: String, _ path: String, _ body: [String: Any]? = nil) async throws -> Data {
        var request = URLRequest(url: origin.appendingPathComponent(path))
        request.httpMethod = method
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("1", forHTTPHeaderField: "X-AH")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let body { request.httpBody = try JSONSerialization.data(withJSONObject: body) }
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else { throw NSError(domain: "DemoHost", code: status, userInfo: [NSLocalizedDescriptionKey: "\(method) \(path): \(status) \(String(decoding: data, as: UTF8.self))"]) }
        return data
    }

    func uid(_ title: String) async throws -> String {
        let state = try await call("GET", "/api/state") as? [String: Any]
        let windows = state?["windows"] as? [[String: Any]] ?? []
        guard let uid = windows.first(where: { $0["title"] as? String == title })?["uid"] as? String else {
            throw NSError(domain: "DemoHost", code: 404, userInfo: [NSLocalizedDescriptionKey: "no live session titled \(title)"])
        }
        return uid
    }

    /// The stack under review, for a link to one of its layers.
    func stack() async throws -> String {
        let list = try await call("GET", "/api/review/stacks") as? [[String: Any]]
        guard let id = list?.first?["id"] as? String else {
            throw NSError(domain: "DemoHost", code: 404, userInfo: [NSLocalizedDescriptionKey: "no stack under review"])
        }
        return id
    }

    /// The sessions that finished and nobody has read since.
    func finished() async throws -> [String] {
        let state = try await call("GET", "/api/state") as? [String: Any]
        return (state?["windows"] as? [[String: Any]] ?? []).filter { $0["status"] as? String == "attention" }.compactMap { $0["title"] as? String }
    }

    /// A new session of Claude Code in a worktree of `other`'s project, listed by the host; its uid.
    func start(_ title: String, beside other: String) async throws -> String {
        let state = try await call("GET", "/api/state") as? [String: Any]
        let cwd = (state?["windows"] as? [[String: Any]] ?? []).first { $0["title"] as? String == other }?["cwd"] as? String
        let made = try await call("POST", "/api/windows", ["preset": "claude", "cwd": cwd ?? "", "session": "orbit", "label": title, "worktree": true]) as? [String: Any]
        guard let uid = made?["uid"] as? String else {
            throw NSError(domain: "DemoHost", code: 404, userInfo: [NSLocalizedDescriptionKey: "\(title) wasn't started"])
        }
        for _ in 0..<40 {
            if try await (try? self.uid(title)) == uid { break }
            try await Task.sleep(for: .milliseconds(250))
        }
        return uid
    }

    func end(_ uid: String) async throws { _ = try await call("POST", "/api/sessions/\(uid)/terminate", [:]) }

    /// Whether its agent waits on an answer.
    func isWaiting(_ title: String) async throws -> Bool {
        let state = try await call("GET", "/api/state") as? [String: Any]
        let windows = state?["windows"] as? [[String: Any]] ?? []
        return windows.first { $0["title"] as? String == title }?["status"] as? String == "waiting"
    }

    /// What its agent asks now, as the host read it; nil while it asks nothing.
    func asks(_ title: String) async throws -> String? {
        let state = try await call("GET", "/api/state") as? [String: Any]
        let window = (state?["windows"] as? [[String: Any]] ?? []).first { $0["title"] as? String == title }
        guard window?["status"] as? String == "waiting" else { return nil }
        return String(describing: window?["ask"] ?? "")
    }

    /// Waits until its agent asks (or no longer does).
    func waits(_ title: String, _ waiting: Bool, for seconds: Double = 15) async throws -> Bool {
        let end = Date(timeIntervalSinceNow: seconds)
        while Date() < end {
            if try await isWaiting(title) == waiting { return true }
            try await Task.sleep(for: .milliseconds(250))
        }
        return false
    }

    /// What its terminal shows now.
    func screen(_ title: String) async throws -> String {
        String(decoding: try await read("GET", "/api/sessions/\(try await uid(title))/capture"), as: UTF8.self)
    }

    /// Its terminal's size, as a viewer that looks in and leaves sets it: it keeps the last one's, and a phone's with
    /// the keyboard up is a few rows, where an agent's longer request loses its beginning.
    func terminal(_ title: String, columns: Int, rows: Int) async throws {
        let state = try await call("GET", "/api/state") as? [String: Any]
        let window = (state?["windows"] as? [[String: Any]] ?? []).first { $0["title"] as? String == title }
        guard let id = window?["id"] as? String, var parts = URLComponents(url: origin, resolvingAgainstBaseURL: false) else {
            throw NSError(domain: "DemoHost", code: 404, userInfo: [NSLocalizedDescriptionKey: "no terminal for \(title)"])
        }
        parts.scheme = "ws"
        parts.path = "/ws/\(id)"
        var request = URLRequest(url: parts.url ?? origin)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let viewer = URLSession.shared.webSocketTask(with: request)
        viewer.resume()
        try await viewer.send(.string("{\"t\":\"r\",\"c\":\(columns),\"r\":\(rows)}"))
        try await Task.sleep(for: .seconds(1))
        viewer.cancel(with: .normalClosure, reason: nil)
    }

    /// A message from a sender ah can't name, claiming a name: the host's own token sends
    /// it (with an Origin, as the host's own token has to), and it waits in the queue
    /// behind the turn that's running.
    func sendClaimed(_ title: String, name: String, icon: String, text: String, localToken: String) async throws {
        let uid = try await uid(title)
        var request = URLRequest(url: origin.appendingPathComponent("/api/sessions/\(uid)/send"))
        request.httpMethod = "POST"
        request.setValue("Bearer \(localToken)", forHTTPHeaderField: "Authorization")
        request.setValue("1", forHTTPHeaderField: "X-AH")
        request.setValue(origin.absoluteString, forHTTPHeaderField: "Origin")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["text": text, "from": name, "icon": icon])
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            throw NSError(domain: "DemoHost", code: status, userInfo: [NSLocalizedDescriptionKey: "claimed send: \(status) \(String(decoding: data, as: UTF8.self))"])
        }
    }

    /// Each line as a message; while the first one's turn runs, the rest wait in the queue.
    func send(_ title: String, _ lines: [String]) async throws {
        let uid = try await uid(title)
        for (index, text) in lines.enumerated() {
            _ = try await call("POST", "/api/sessions/\(uid)/send", ["text": text])
            if index == 0 { try await Task.sleep(for: .seconds(1.5)) }
        }
    }

    /// The quotes over the box's words, as its draft on the host keeps them (`draftParts`), once
    /// there are some (the box saves its draft a moment after it changes).
    func quotes(_ title: String) async throws -> [String] {
        let uid = try await uid(title)
        for _ in 0..<20 {
            let answer = try await call("GET", "/api/sessions/\(uid)/draft") as? [String: Any]
            let parts = (answer?["draft"] as? [String: Any])?["parts"] as? [[String: Any]] ?? []
            let quotes = parts.filter { $0["kind"] as? String == "quote" }.compactMap { $0["body"] as? String }
            if !quotes.isEmpty { return quotes }
            try await Task.sleep(for: .milliseconds(500))
        }
        return []
    }

    /// The draft's text once it's as asked for (a box saves it a moment after it's typed).
    func draftText(_ title: String, until ready: @Sendable (String) -> Bool) async throws -> String {
        let uid = try await uid(title)
        var text = ""
        for _ in 0..<20 {
            let answer = try await call("GET", "/api/sessions/\(uid)/draft") as? [String: Any]
            text = (answer?["draft"] as? [String: Any])?["text"] as? String ?? ""
            if ready(text) { return text }
            try await Task.sleep(for: .milliseconds(500))
        }
        return text
    }

    /// A draft left with quotes over its words, as a box that held them keeps it (`draftParts`).
    func draft(_ title: String, quotes: [String], words: String = "") async throws {
        let uid = try await uid(title)
        let lead = quotes.map { $0.split(separator: "\n", omittingEmptySubsequences: false).map { "> \($0)" }.joined(separator: "\n") }
        let text = (lead + (words.isEmpty ? [] : [words])).joined(separator: "\n\n")
        let parts = quotes.map { ["kind": "quote", "body": $0] }
        _ = try await call("PUT", "/api/sessions/\(uid)/draft", ["text": text, "parts": parts, "device": "UI tests", "client": "ui-tests"])
    }

    /// As if another device (`device`) had the session open: the host's focus is there.
    func focus(_ title: String, device: String) async throws {
        _ = try await call("POST", "/api/focus", ["key": try await uid(title), "device": device, "client": "ui-tests-elsewhere"])
    }

    /// A job's question put to you now; its run.
    func question(_ title: String, body: String? = nil, options: [String]) async throws -> String {
        var action: [String: Any] = ["kind": "decide", "title": title, "options": options, "freeText": true]
        // The host refuses an empty one.
        if let body { action["body"] = body }
        let job = try await call("POST", "/api/jobs", ["name": "UI tests", "trigger": ["kind": "manual"], "action": action]) as? [String: Any]
        guard let id = job?["id"] as? String, let run = try await call("POST", "/api/jobs/\(id)/run", [:]) as? [String: Any], let asked = run["id"] as? String else {
            throw NSError(domain: "DemoHost", code: 404, userInfo: [NSLocalizedDescriptionKey: "the question \(title) wasn't put"])
        }
        return asked
    }

    /// A question the demo's agent in this session puts to you itself (`/question`, with `ah ask`); its run.
    func question(_ title: String, by session: String) async throws -> String {
        let uid = try await uid(session)
        try await send(session, ["/question \(title)"])
        for _ in 0..<40 {
            let state = try await call("GET", "/api/state") as? [String: Any]
            let waiting = (state?["jobs"] as? [String: Any])?["waiting"] as? [[String: Any]] ?? []
            if let asked = waiting.first(where: { $0["title"] as? String == title && ($0["from"] as? [String: Any])?["uid"] as? String == uid }), let run = asked["runId"] as? String { return run }
            try await Task.sleep(for: .milliseconds(500))
        }
        throw NSError(domain: "DemoHost", code: 404, userInfo: [NSLocalizedDescriptionKey: "\(session) didn't ask \(title)"])
    }

    /// A Space of its own for this session; one an earlier test removed comes back, its name being taken.
    func space(_ name: String, for uid: String) async throws {
        do { _ = try await call("POST", "/api/spaces", ["name": name]) } catch let error as NSError where error.code == 409 {
            _ = try await call("POST", "/api/spaces/restore", ["name": name])
        }
        _ = try await call("PUT", "/api/sessions/\(uid)/space", ["space": name])
    }

    /// The Space gone, and its session where its project puts it.
    func remove(space name: String, of uid: String) async throws {
        _ = try? await call("PUT", "/api/sessions/\(uid)/space", ["space": NSNull()])
        _ = try await call("POST", "/api/spaces/remove", ["name": name])
    }

    /// How a question was answered (`outcome`: its `decision`, and the `choice` or `answer`); nil until it is.
    func decision(_ run: String) async throws -> [String: String]? {
        let outcome = (try await call("GET", "/api/jobs/runs/\(run)") as? [String: Any])?["outcome"] as? [String: Any]
        // Its `body` is the question's own text, not the answer.
        return outcome?["decision"] == nil ? nil : outcome?.filter { ["decision", "choice", "answer"].contains($0.key) }.compactMapValues { $0 as? String }
    }

    func dismiss(_ run: String) async throws {
        _ = try await call("POST", "/api/jobs/runs/\(run)/decide", ["approve": false])
    }

    /// Answered with one of its options, as from another device.
    func answer(_ run: String, _ choice: String) async throws {
        _ = try await call("POST", "/api/jobs/runs/\(run)/decide", ["choice": choice])
    }

    /// What an agent wants you to know; its id.
    func notice(_ text: String) async throws -> String {
        let answer = try await call("POST", "/api/notices", ["text": text]) as? [String: Any]
        guard let id = answer?["id"] as? String else {
            throw NSError(domain: "DemoHost", code: 404, userInfo: [NSLocalizedDescriptionKey: "the notice wasn't put"])
        }
        return id
    }

    func dismiss(notice id: String) async throws { _ = try await call("POST", "/api/notices/dismiss", ["ids": [id]]) }

    /// What waits in its queue, in order.
    func queued(_ title: String) async throws -> [String] {
        let rows = try await call("GET", "/api/sessions/\(try await uid(title))/queue") as? [[String: Any]] ?? []
        return rows.compactMap { $0["text"] as? String }
    }

    func emptyQueue(_ uid: String) async throws { _ = try await call("DELETE", "/api/sessions/\(uid)/queue") }

    /// Nothing running and nothing queued.
    func reset(_ title: String) async throws {
        let uid = try await uid(title)
        _ = try? await call("DELETE", "/api/sessions/\(uid)/queue")
        _ = try? await call("POST", "/api/sessions/\(uid)/interrupt", [:])
        // A draft left in the box (a quoted message) would come back with the keyboard over it.
        _ = try? await call("PUT", "/api/sessions/\(uid)/draft", ["text": "", "device": "UI tests", "client": "ui-tests"])
        try await Task.sleep(for: .seconds(1))
    }
}
