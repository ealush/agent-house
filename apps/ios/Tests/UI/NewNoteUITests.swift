import UIKit
import XCTest

/// New Note from the keyboard with the message box focused, on an iPad: the note opens with the keyboard in
/// it. It froze the app for good. Against a demo host (scripts/demo/host.mjs), on an iPad:
///
///     TEST_RUNNER_AH_DEMO_ORIGIN=http://127.0.0.1:47681 TEST_RUNNER_AH_DEMO_CODE=<setup code> \
///     xcodebuild test … -only-testing:AgentHubNativeUITests/NewNoteUITests
@MainActor
final class NewNoteUITests: XCTestCase {
    private let environment = ProcessInfo.processInfo.environment

    func testNewNoteFromAFocusedMessageBox() throws {
        guard UIDevice.current.userInterfaceIdiom == .pad else { throw XCTSkip("An iPad's: a phone has no keys for it.") }
        guard let origin = environment["AH_DEMO_ORIGIN"], let code = environment["AH_DEMO_CODE"] else {
            throw XCTSkip("Set TEST_RUNNER_AH_DEMO_ORIGIN and TEST_RUNNER_AH_DEMO_CODE (a demo host).")
        }
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments += ["-AHFreshWindow"]
        app.launch()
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
        let row = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Payments review'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20), "the demo's sessions")
        row.tap()
        let box = app.textViews["composer"].firstMatch
        XCTAssertTrue(box.waitForExistence(timeout: 10), "its message box")
        // Three times over: it's a race between two boxes for one keyboard.
        for turn in 1...3 {
            row.tap()
            box.tap()
            app.typeKey("n", modifierFlags: [.command, .option])
            let note = app.textViews["note-editor"].firstMatch
            XCTAssertTrue(note.waitForExistence(timeout: 15), "a note, time \(turn)")
            app.typeText("milk")
            XCTAssertEqual(note.value as? String, "milk", "the keyboard is in the note, time \(turn)")
        }
    }
}
