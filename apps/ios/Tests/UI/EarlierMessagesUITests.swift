import XCTest

/// Reading back into a long conversation on a host that's slow, fails, or goes away: the words stay under the
/// finger, and the host is asked once. Against a demo host with a slow road to it (scripts/demo/slow.mjs):
///
///     node scripts/demo/slow.mjs /tmp/ah-demo 47791
///     TEST_RUNNER_AH_SLOW_ORIGIN=http://127.0.0.1:47791 TEST_RUNNER_AH_SLOW_CONTROL=http://127.0.0.1:47792 \
///     TEST_RUNNER_AH_DEMO_ORIGIN=… TEST_RUNNER_AH_DEMO_TOKEN=… xcodebuild test … \
///     -only-testing:AgentHubNativeUITests/EarlierMessagesUITests
@MainActor
final class EarlierMessagesUITests: XCTestCase {
    private let environment = ProcessInfo.processInfo.environment
    private var app: XCUIApplication!
    private var control: URL!
    private var host: DemoHost!
    private static let session = "Users latency"

    // No async `tearDown`: a test on the main actor that stops at its first failure waits there for it, for good.
    override func setUp() async throws {
        guard environment["AH_SLOW_ORIGIN"] != nil, let control = environment["AH_SLOW_CONTROL"].flatMap(URL.init(string:)),
              let demo = environment["AH_DEMO_ORIGIN"].flatMap(URL.init(string:)), let token = environment["AH_DEMO_TOKEN"] else {
            throw XCTSkip("Set TEST_RUNNER_AH_SLOW_ORIGIN and TEST_RUNNER_AH_SLOW_CONTROL (scripts/demo/slow.mjs) and a demo host.")
        }
        continueAfterFailure = false
        self.control = control
        host = DemoHost(origin: demo, token: token)
        _ = try await ask("set", ["older": "0", "away": "0"])
    }

    /// The conversation as the demo's agent writes it now, opened for the first time.
    private func open(_ prompt: String = "/long 120") async throws {
        try await host.reset(Self.session)
        try await host.send(Self.session, [prompt])
        app = XCUIApplication()
        app.launchEnvironment["AH_EPHEMERAL"] = "1"
        app.launchArguments += ["-AHFreshWindow", "-AHTouchOnly", "-AHLayoutProbe"]
        app.launch()
        let address = app.textFields["hostAddress"]
        XCTAssertTrue(address.waitForExistence(timeout: 15), "nothing to pair")
        address.tap()
        address.typeText(try XCTUnwrap(environment["AH_SLOW_ORIGIN"]))
        app.textFields["setupCode"].tap()
        app.textFields["setupCode"].typeText(try await ask("code"))
        app.buttons["connectHost"].tap()
        XCTAssertTrue(address.waitForNonExistence(timeout: 20), "not paired over the slow road")
        let row = app.descendants(matching: .any).matching(identifier: "session:\(Self.session)").firstMatch
        app.reach(row, unfolding: true)
        row.tap()
        XCTAssertTrue(transcript.waitForExistence(timeout: 15), "no transcript")
        try await Task.sleep(for: .seconds(2))
    }

    /// Every page fails: one request a drag, the words under the finger all the way, and a button that says so.
    func testAHostThatFailsIsAskedOnceADrag() async throws {
        try await open()
        _ = try await ask("set", ["older": "fail"])
        toTheTop()
        XCTAssertTrue(pill("Couldn’t load earlier messages. Try again").waitForExistence(timeout: 10), "it doesn't say it failed")
        try await Task.sleep(for: .seconds(5))
        _ = try await ask("set", ["older": "fail"])
        pull()
        let asked = try await ask("asked")
        try held("while pages fail")
        XCTAssertLessThanOrEqual(Int(asked) ?? .max, 1, "asked \(asked) times under one finger")
        // Pressed, with the host well again.
        _ = try await ask("set", ["older": "0"])
        try await movesNothing("a page asked for by hand") {
            pill("Couldn’t load earlier messages. Try again").tap()
        }
    }

    /// The same in a conversation that fits on the screen, its end in reach all the while: pulled down on a phone, with
    /// its host restarting, it jumped back up three times a second.
    func testAShortConversationOnAHostThatFailsStaysUnderTheFinger() async throws {
        _ = try await ask("set", ["older": "fail"])
        try await open("/steps 2000")
        XCTAssertLessThan(try number("contentHeight"), 500, "not a short one")
        pull()
        try held("in a short conversation, while pages fail")
    }

    /// The host goes away while you read the oldest messages there are: nothing pretends to load, and once it's
    /// back the page before is there without being asked for.
    func testAHostThatGoesAwayIsNotAsked() async throws {
        try await open()
        _ = try await ask("set", ["older": "fail"])
        toTheTop()
        _ = try await ask("set", ["older": "0", "away": "1"])
        XCTAssertTrue(pill("Earlier messages").waitForExistence(timeout: 20), "it doesn't say it's only waiting")
        pull()
        try held("while nobody is there")
        XCTAssertTrue(pill("Earlier messages").exists, "it says something else without a connection")
        try await movesNothing("the page that comes with the connection") {
            _ = try await ask("set", ["older": "0", "away": "0"])
        }
    }

    /// A page takes its time, and comes in at the top, or once you've read on.
    func testALatePageMovesNothing() async throws {
        try await open()
        _ = try await ask("set", ["older": "hold"])
        toTheTop(loading: true)
        pull()
        try held("with a page on its way")
        try await movesNothing("a page that came late") {
            _ = try await ask("set", ["older": "0"])
        }
        // Up again until the next one is on its way, then on down.
        _ = try await ask("set", ["older": "hold"])
        toTheTop(loading: true)
        drag(from: 0.7, to: 0.45, velocity: 300)
        try await movesNothing("a page that came once you'd read on") {
            _ = try await ask("set", ["older": "0"])
        }
    }

    /// The page comes in under a finger that has stopped, and rests on the words.
    func testALatePageUnderARestingFingerMovesNothing() async throws {
        try await open()
        _ = try await ask("set", ["older": "9000"])
        toTheTop(loading: true)
        let height = try number("contentHeight")
        drag(from: 0.3, to: 0.5, velocity: 400, hold: 12)
        try held("with a page coming in under a finger at rest")
        XCTAssertGreaterThan(try number("contentHeight"), height + 100, "no page came in")
    }

    /// One turn of two thousand steps folds into a line: at rest a few pages of it are read in, not all of it.
    func testStepsThatFoldAreNotAllReadIn() async throws {
        try await open("/steps 2000")
        try await Task.sleep(for: .seconds(15))
        let atRest = Int(try await ask("asked")) ?? -1
        try await Task.sleep(for: .seconds(5))
        let later = Int(try await ask("asked")) ?? -1
        drag(from: 0.3, to: 0.5, velocity: 400)
        try await Task.sleep(for: .seconds(8))
        let dragged = Int(try await ask("asked")) ?? -1
        print("PAGE folded steps: \(atRest) asked for at rest, \(later) five seconds on, \(dragged) after a drag")
        XCTAssertTrue((1...4).contains(atRest), "\(atRest) pages asked for with no finger near")
        XCTAssertEqual(later, atRest, "still reading in, with no finger near")
        XCTAssertGreaterThan(dragged, later, "a drag asks for no more")
    }

    // MARK: Steps

    private var transcript: XCUIElement { app.collectionViews["transcript"] }
    private func pill(_ words: String) -> XCUIElement { transcript.buttons[words].firstMatch }

    private func ask(_ path: String, _ query: [String: String] = [:]) async throws -> String {
        var parts = try XCTUnwrap(URLComponents(url: control.appendingPathComponent(path), resolvingAgainstBaseURL: false))
        parts.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) }
        return String(decoding: try await URLSession.shared.data(for: URLRequest(url: try XCTUnwrap(parts.url), timeoutInterval: 10)).0, as: UTF8.self)
    }

    /// `loading`: to where a page is on its way. One that came in on the way up put the top further off.
    private func toTheTop(loading: Bool = false) {
        let words = loading ? ["Loading…"] : ["Earlier messages", "Loading…", "Couldn’t load earlier messages. Try again"]
        let pills = transcript.buttons.matching(NSPredicate(format: "label IN %@", words)).firstMatch
        for _ in 0..<60 where !(pills.exists && pills.isHittable) { transcript.swipeDown(velocity: 6000) }
        XCTAssertTrue(pills.exists, "never got to the top\(loading ? " with a page on its way" : "")")
    }

    private func drag(from: CGFloat, to: CGFloat, velocity: CGFloat, hold: TimeInterval = 1) {
        let start = transcript.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: from))
        start.press(forDuration: 0.05, thenDragTo: transcript.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: to)), withVelocity: XCUIGestureVelocity(velocity), thenHoldForDuration: hold)
    }

    /// Slowly down at the top, for seven seconds or so: past the edge nearly all the way.
    private func pull() { drag(from: 0.3, to: 0.7, velocity: 50) }

    /// What the app saw of the words under the last touch, frame by frame: they never went against the finger.
    private func held(_ when: String) throws { try stayed("pull", when) }

    /// After `what` a page comes in above: the words being read stay where they are, frame by frame. Seen by the app
    /// itself: asked for from here, a place can be one that's never drawn, between the list's change and its layout.
    private func movesNothing(_ name: String, within seconds: Double = 8, _ what: () async throws -> Void) async throws {
        let height = try number("contentHeight")
        try await what()
        try await Task.sleep(for: .seconds(seconds))
        try stayed("rest", name)
        XCTAssertGreaterThan(try number("contentHeight"), height + 100, "\(name): no page came in")
    }

    private func stayed(_ which: String, _ when: String) throws {
        let seen = try XCTUnwrap(try transcriptProbe()[which] as? [String: Any], "\(when): nothing seen")
        print("WORDS \(which), \(when): \(seen)")
        XCTAssertGreaterThan(seen["frames"] as? Int ?? 0, 60, "\(when): too few frames seen to say")
        XCTAssertEqual(seen["lost"] as? Int, 0, "\(when): the words weren't there to be followed, \(seen)")
        // A look at a page that's in and not laid out yet is left out, once at a time. A page or two come in meanwhile:
        // many such looks would be words that come and go.
        XCTAssertLessThanOrEqual(try XCTUnwrap(seen["skipped"] as? Int, "\(when): it doesn't say what it skipped"), 3, "\(when): too many looks left out, \(seen)")
        XCTAssertEqual(seen["back"] as? Int, 0, "\(when): the words moved, \(seen)")
    }

    private func number(_ name: String) throws -> Double { try transcriptProbe()[name] as? Double ?? 0 }

    private func transcriptProbe() throws -> [String: Any] {
        let text = app.descendants(matching: .any)["layout-probe"].value as? String ?? ""
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any], "no layout probe")
        return try XCTUnwrap(json["transcript"] as? [String: Any], "no transcript in the layout probe")
    }
}
