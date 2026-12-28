import UIKit
import XCTest

/// A big iPhone turned on its side and back, far down a long file in Review. It has a page for each way it's held, and
/// one note between them of where you were: the line you had first is where it was. After some turns the framework waits a
/// minute at a touch or a turn for animations it counts as running, while the app takes every touch: slow then, no fault. Against a
/// demo host with a long file (`DEMO_LONG_FILE=1 node scripts/demo/host.mjs`), on a Plus or a Pro Max
/// (the finger's test on an iPad too):
///
///     TEST_RUNNER_AH_DEMO_ORIGIN=http://127.0.0.1:47681 TEST_RUNNER_AH_DEMO_CODE=<setup code> \
///     TEST_RUNNER_AH_DEMO_TOKEN=<demo.json you> xcodebuild test … \
///     -only-testing:AgentHubNativeUITests/ReviewTurnUITests
@MainActor
final class ReviewTurnUITests: XCTestCase {
    private let environment = ProcessInfo.processInfo.environment
    private let app = XCUIApplication()
    private var file = ""

    override func tearDown() { XCUIDevice.shared.orientation = .portrait }

    func testTurnedThereAndBackTheLineIsWhereItWas() async throws {
        let start = try await farDownTheFile()
        let window = app.windows.firstMatch.frame
        guard window.width >= 428, window.width < 500 else { throw XCTSkip("Only a Plus or a Pro Max has a page for each way it's held.") }
        // The second time both pages are made already.
        try thereAndBack(["first", "second"], from: start)
    }

    /// The same past the first 300 lines, which is all a file shows until you ask for the rest, and near its end, with
    /// another long one under it: an iPhone's file is so much shorter on its side that the page stood in the next one. Any device.
    func testTurnedThereAndBackPastTheLinesShownAtFirst() async throws {
        try thereAndBack(["first", "second"], from: try await farDownTheFile("many.ts", in: 102, line: 380))
        // Nearer its end the page stood in the next file upright again, too.
        try thereAndBack(["near the end", "near the end again"], from: try onTo(line: 410))
    }

    /// Near the end of the last long file: on an iPhone's side the page came to stand under every file, none left to say it got wider.
    func testTurnedThereAndBackInTheLastLongFile() async throws {
        try thereAndBack(["first", "second"], from: try await farDownTheFile("zones.ts", in: 101, line: 380))
    }

    /// Near the end of a file with only short ones under it. Any device.
    func testTurnedThereAndBackWithShortFilesUnderIt() async throws {
        try thereAndBack(["first", "second"], from: try await farDownTheFile(line: 76))
    }

    private func thereAndBack(_ times: [String], from start: (number: Int, top: CGFloat)) throws {
        for time in times {
            turn(.landscapeLeft)
            let there = try XCTUnwrap(lines()[start.number], "on its side the \(time) time, line \(start.number) is out of sight")
            XCTAssertLessThan(there.minY, app.windows.firstMatch.frame.height / 2, "on its side the \(time) time, line \(start.number) is far down")

            turn(.portrait)
            let back = try XCTUnwrap(lines()[start.number], "upright again the \(time) time, line \(start.number) is out of sight")
            XCTAssertEqual(back.minY, start.top, accuracy: 2, "upright again the \(time) time, line \(start.number) isn't where it was")
        }
    }

    /// A finger that scrolls while the page is still on its way back to your line: it stays where the finger left it. On a big iPhone,
    /// and on any other device, whose page puts the line back in another way. The way back takes forty times as long, for the finger to come between.
    func testAFingerWinsOverTheWayBack() async throws {
        try await fingerWins(from: "limits.ts", in: 103, line: 40)
    }

    /// The same where its file has to be fetched first, the page having come to stand in the next one (an iPhone on its side).
    func testAFingerWinsWhereTheFileIsFetched() async throws {
        try await fingerWins(from: "many.ts", in: 102, line: 380)
    }

    private func fingerWins(from file: String, in pull: Int, line: Int) async throws {
        app.launchArguments += ["-AHWayBackPace", "40"]
        let start = try await farDownTheFile(file, in: pull, line: line)
        let began = Date()
        XCUIDevice.shared.orientation = .landscapeLeft
        drag()
        // After one of the framework's own waits (above) there'd be no way back left for the finger to win over.
        guard Date().timeIntervalSince(began) < 8 else { throw XCTSkip("The framework waited: the finger came too late.") }
        let left = try topLine()
        XCTAssertNotEqual(left.number, start.number, "the finger scrolled")
        // Longer than either way back: twenty seconds.
        try await Task.sleep(for: .seconds(20))
        let now = try topLine()
        XCTAssertEqual(now.number, left.number, "the page went on without the finger")
        XCTAssertEqual(now.top, left.top, accuracy: 2, "the page went on without the finger")
    }

    /// The page of a long file, upright, with this line or one soon after it the first in sight.
    private func farDownTheFile(_ file: String = "limits.ts", in pull: Int = 103, line: Int = 40) async throws -> (number: Int, top: CGFloat) {
        self.file = file
        guard let origin = environment["AH_DEMO_ORIGIN"].flatMap(URL.init(string:)), let token = environment["AH_DEMO_TOKEN"] else {
            throw XCTSkip("Set TEST_RUNNER_AH_DEMO_ORIGIN, _CODE and _TOKEN (a demo host with DEMO_LONG_FILE=1).")
        }
        continueAfterFailure = false
        let stack = try await DemoHost(origin: origin, token: token).stack()
        XCUIDevice.shared.orientation = .portrait
        app.launchArguments += ["-AHFreshWindow", "-AHTouchOnly"]
        app.launch()
        try enroll()
        app.open(try XCTUnwrap(URL(string: "agenthub://local/review/\(stack)/\(pull)")))
        let changes = app.buttons["Changes"].firstMatch
        XCTAssertTrue(changes.waitForExistence(timeout: 20), "the layer")
        changes.tap()
        if line > 300 {
            let rest = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Show all'")).firstMatch
            // Clear of the bar over the page's foot: under it the button counts as hittable, and the tap marks the layer reviewed.
            let height = app.windows.firstMatch.frame.height
            for _ in 0..<60 where !(rest.exists && rest.frame.maxY < height * 0.8) {
                if rest.exists, rest.frame.minY < height * 1.6 { drag() } else { app.swipeUp() }
            }
            rest.tap()
        }
        return try onTo(line: line)
    }

    private func onTo(line: Int) throws -> (number: Int, top: CGFloat) {
        for _ in 0..<24 where try firstLine().number < line { drag() }
        let start = try firstLine()
        XCTAssertGreaterThanOrEqual(start.number, line, "far enough down the file")
        return start
    }

    private func turn(_ way: UIDeviceOrientation) {
        XCUIDevice.shared.orientation = way
        _ = XCTWaiter.wait(for: [expectation(description: "settled")], timeout: 1.5)
    }

    private func drag() {
        let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.7))
        from.press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.4)), withVelocity: .slow, thenHoldForDuration: 0.2)
    }

    /// The first of the file's lines wholly under its name, and where.
    private func firstLine() throws -> (number: Int, top: CGFloat) {
        let name = try all().first { $0.label.contains("\(file), ") }
        guard let name else { return (0, 0) }
        let first = try lines().filter { $0.value.minY >= name.frame.maxY + 8 }.min { $0.value.minY < $1.value.minY }
        return first.map { ($0.key, $0.value.minY) } ?? (0, 0)
    }

    /// The first line in sight, of whichever file.
    private func topLine() throws -> (number: Int, top: CGFloat) {
        let first = try XCTUnwrap(try lines().filter { $0.value.minY >= 150 }.min { $0.value.minY < $1.value.minY }, "no line in sight")
        return (first.key, first.value.minY)
    }

    /// The long file's lines, by number: it's the first file, and the next one's numbers come under it.
    private func lines() throws -> [Int: CGRect] {
        var found: [Int: CGRect] = [:]
        for part in try all() where part.label.hasPrefix("Added line ") {
            guard let number = Int(part.label.dropFirst("Added line ".count).prefix { $0.isNumber }) else { continue }
            if found[number].map({ part.frame.minY < $0.minY }) ?? true { found[number] = part.frame }
        }
        return found
    }

    /// Everything on screen, read once: asking line by line takes seconds.
    private func all() throws -> [any XCUIElementSnapshot] {
        func under(_ part: any XCUIElementSnapshot) -> [any XCUIElementSnapshot] { [part] + part.children.flatMap(under) }
        return under(try app.snapshot())
    }

    private func enroll() throws {
        let address = app.textFields["hostAddress"]
        guard address.waitForExistence(timeout: 4) else { return }
        guard let origin = environment["AH_DEMO_ORIGIN"], let code = environment["AH_DEMO_CODE"] else {
            throw XCTSkip("Not paired: set TEST_RUNNER_AH_DEMO_ORIGIN and TEST_RUNNER_AH_DEMO_CODE.")
        }
        address.tap()
        address.typeText(origin)
        app.textFields["setupCode"].tap()
        app.textFields["setupCode"].typeText(code)
        app.buttons["connectHost"].tap()
        XCTAssertTrue(address.waitForNonExistence(timeout: 20), "pairing with the demo host")
    }
}
