import XCTest

/// Answering what an agent asks, by every way in, against a demo host (scripts/demo/host.mjs): what
/// counts is that the agent got it, so each test asks the host whether it still waits.
///
/// Skipped unless a demo host is given, as `ConversationLayoutUITests` (same variables):
///
///     xcodebuild test … -only-testing:AgentHubNativeUITests/AnswerUITests
@MainActor
final class AnswerUITests: XCTestCase {
    /// What went wrong. Thrown, not asserted: a failed assertion that ends an async test
    /// (`continueAfterFailure = false`) leaves XCTest waiting for ever, with the request still up.
    private struct Failure: Error, CustomStringConvertible {
        let description: String
        init(_ description: String) { self.description = description }
    }

    private let environment = ProcessInfo.processInfo.environment
    private var app: XCUIApplication!
    private var host: DemoHost!
    /// Its agent takes `/rotate` (a permission prompt with numbered answers) and `/ask` (two questions).
    private static let session = "Rotate API keys"

    override func setUp() async throws {
        guard environment["AH_LAYOUT"] == "1", let origin = environment["AH_DEMO_ORIGIN"].flatMap(URL.init(string:)),
              let token = environment["AH_DEMO_TOKEN"], environment["AH_DEMO_CODE"] != nil else {
            throw XCTSkip("Set TEST_RUNNER_AH_LAYOUT=1 and a demo host (origin, setup code, local token).")
        }
        host = DemoHost(origin: origin, token: token)
        try await host.reset(Self.session)
        guard try await host.waits(Self.session, false) else { throw Failure("\(Self.session) still waits before the test") }
        app = XCUIApplication()
        app.launchArguments += ["-AHFreshWindow"]
    }

    override func tearDown() async throws {
        // No request is left over for the next test, or for another suite's Inbox.
        if let host { try? await host.reset(Self.session) }
    }

    func testYesInTheSession() async throws {
        try launch(touch: true)
        try await ask("/rotate")
        try open()
        try tap(answer("Yes"))
        try await answered("Yes, tapped in the session")
    }

    func testNoInTheSession() async throws {
        try launch(touch: true)
        try await ask("/rotate")
        try open()
        try tap(answer("No, and tell"))
        try await answered("No, tapped in the session")
    }

    func testYesOnTheInboxCard() async throws {
        try launch(touch: true)
        try await ask("/rotate")
        try tap(answer("Yes"))
        try await answered("Yes, tapped on the Inbox's card")
    }

    /// Two questions, one that takes one answer and one that takes several, then the check before they go.
    func testQuestionsInTheSession() async throws {
        try launch(touch: true)
        try await ask("/ask")
        try open()
        try tap(answer("Postgres"))
        try tap(answer("Sign-ins"))
        try tap(app.buttons["Answer"].firstMatch)
        try tap(answer("Submit answers"))
        try await answered("both questions answered")
    }

    // With a keyboard. XCUITest's Return and Esc never reach the app as key presses in a simulator
    // (digits, arrows and Space do), so those two are `RequestKeyTests` and `AskKeyInputTests`.

    /// A request that comes up over an empty box gives its card the keyboard.
    func testADigitOnTheCard() async throws {
        try await askWithKeyboard()
        app.typeKey("1", modifierFlags: [])
        try await answered("1 on the card")
    }

    /// Space answers with the row the arrows are on, and there's none until one is pressed.
    func testSpaceOnTheCard() async throws {
        try await askWithKeyboard()
        app.typeKey(.space, modifierFlags: [])
        try await Task.sleep(for: .seconds(1))
        guard try await host.isWaiting(Self.session) else { throw Failure("Space answered with no row picked") }
        app.typeKey(.downArrow, modifierFlags: [])
        app.typeKey(.space, modifierFlags: [])
        try await answered("Space on the card's first row")
    }

    /// Tapped, the box has the keyboard, and a digit in it still picks an answer.
    func testADigitInTheEmptyBox() async throws {
        try await askWithKeyboard()
        app.textViews["composer"].tap()
        try await Task.sleep(for: .seconds(1))
        app.typeKey("3", modifierFlags: [])
        try await answered("3 in the empty box")
    }

    // MARK: Helpers

    private func askWithKeyboard() async throws {
        try launch(touch: false)
        try open()
        app.textViews["composer"].tap()
        try await ask("/rotate")
        guard answer("Yes").waitForExistence(timeout: 10) else { throw Failure("no card for the request") }
        // Read first: a key that comes right as it appears isn't an answer (`AnswerGate`).
        try await Task.sleep(for: .seconds(2))
    }

    private func ask(_ command: String) async throws {
        try await host.send(Self.session, [command])
        guard try await host.waits(Self.session, true) else { throw Failure("\(command) asked nothing") }
    }

    private func answered(_ what: String) async throws {
        guard try await host.waits(Self.session, false) else { throw Failure("\(what): the agent still waits") }
    }

    /// An answer on a card, by how its words begin (a number may stand before them).
    private func answer(_ words: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@ OR label MATCHES %@", words, "[0-9][., ]+\(words).*")).firstMatch
    }

    private func tap(_ element: XCUIElement) throws {
        guard element.waitForExistence(timeout: 10) else { throw Failure("not on screen: \(element)") }
        for _ in 0..<4 where !element.isHittable { app.swipeUp() }
        guard element.isHittable else { throw Failure("out of reach: \(element)") }
        element.tap()
    }

    private func open() throws {
        let row = app.descendants(matching: .any).matching(identifier: "session:\(Self.session)").firstMatch
        // One that waits on you is a card in the Inbox, whose title opens it.
        try tap(row.waitForExistence(timeout: 5) ? row : app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", Self.session)).firstMatch)
        guard app.textViews["composer"].waitForExistence(timeout: 15) else { throw Failure("\(Self.session) didn't open") }
    }

    private func launch(touch: Bool) throws {
        if touch { app.launchArguments += ["-AHTouchOnly"] }
        app.launch()
        let address = app.textFields["hostAddress"]
        if address.waitForExistence(timeout: 4) {
            address.tap()
            address.typeText(environment["AH_DEMO_ORIGIN"] ?? "")
            let field = app.textFields["setupCode"]
            field.tap()
            field.typeText(environment["AH_DEMO_CODE"] ?? "")
            app.buttons["connectHost"].tap()
            guard address.waitForNonExistence(timeout: 20) else { throw Failure("pairing with the demo host") }
        }
        if app.tabBars.buttons["Inbox"].waitForExistence(timeout: 5) { app.tabBars.buttons["Inbox"].tap() }
    }
}
