import CoreGraphics
import XCTest

/// No session's name lies on another's, on the way or once the list stands: against a stand-in host whose rows move
/// while others are still on their way (`POST /stand/shake?seed=`, a second and a half of it, then nothing):
///
///     TEST_RUNNER_AH_STEADY=http://127.0.0.1:47931 xcodebuild test … -only-testing:AgentHubNativeUITests/RowsApartUITests
@MainActor
final class RowsApartUITests: XCTestCase {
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
        if UIDevice.current.userInterfaceIdiom == .pad { XCUIDevice.shared.orientation = .landscapeLeft }
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'session:'")).firstMatch.waitForExistence(timeout: 20), "the sessions")
        try await Task.sleep(for: .seconds(2))
    }

    private func tell(_ what: String) async throws {
        var request = URLRequest(url: try XCTUnwrap(URL(string: "\(host)/stand/\(what)")))
        request.httpMethod = "POST"
        _ = try await URLSession.shared.data(for: request)
    }

    private func keep(_ image: XCUIScreenshot, _ name: String) {
        let shot = XCTAttachment(screenshot: image)
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    /// The sessions' rows in one list, from the top: the sidebar's, or the page's.
    private func rows(sidebar: Bool) throws -> [(name: String, frame: CGRect)] {
        var found: [(String, CGRect)] = []
        func walk(_ element: any XCUIElementSnapshot) {
            if element.identifier.hasPrefix("session:") {
                if element.frame.height > 0, (element.frame.minX < 100 && element.frame.maxX < 420) == sidebar { found.append((String(element.identifier.dropFirst(8)), element.frame)) }
                return
            }
            element.children.forEach(walk)
        }
        walk(try app.snapshot())
        return found.sorted { $0.1.minY < $1.1.minY }
    }

    /// Where there are words in a column of the screen: each line's middle and height, in points.
    private func lines(_ shot: XCUIScreenshot, in column: CGRect) -> [(middle: CGFloat, height: CGFloat)] {
        let image = shot.image, scale = image.scale
        // Upright, whatever the device's turn, in grey.
        let width = Int(column.width * scale), height = Int(column.height * scale)
        guard width > 0, height > 0, let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: 0) else { return [] }
        UIGraphicsPushContext(context)
        context.translateBy(x: 0, y: CGFloat(height))
        context.scaleBy(x: scale, y: -scale)
        image.draw(at: CGPoint(x: -column.minX, y: -column.minY))
        UIGraphicsPopContext()
        guard let data = context.data else { return [] }
        let pixels = data.bindMemory(to: UInt8.self, capacity: width * height)
        var found: [(CGFloat, CGFloat)] = [], from: Int?
        for y in 0...height {
            var ink = 0
            if y < height {
                let ground = Int(pixels[y * width + width - 1])
                for x in 0..<width where abs(Int(pixels[y * width + x]) - ground) > 70 { ink += 1 }
            }
            if ink > 1 { from = from ?? y } else if let start = from {
                found.append((column.minY + CGFloat(start + y) / 2 / scale, CGFloat(y - start) / scale))
                from = nil
            }
        }
        return found
    }

    /// Rows move over and over: alone, with the app sent away and brought back, under a long press, with a swipe. After each
    /// round every row stands in a place of its own, one after another, its words in it; and on the way no name is on another.
    private func shaken(sidebar: Bool) async throws {
        try await launch()
        let place = sidebar ? "sidebar" : "page", start = try rows(sidebar: sidebar)
        guard let first = start.first, let last = start.last(where: { $0.frame.maxY < app.frame.maxY - 100 }) else { return XCTFail("no rows in the \(place)") }
        let step = start.dropFirst().first.map { $0.frame.minY - first.frame.minY } ?? 0
        // The names' column: after the mark, and as wide as the shortest of them.
        let column = CGRect(x: first.frame.minX + (sidebar ? 34 : 44), y: first.frame.minY, width: 170, height: last.frame.maxY - first.frame.minY)
        let still = lines(XCUIScreen.main.screenshot(), in: column), tallest = still.map(\.height).max() ?? 0
        let away = app.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.97)), row = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: first.frame.minX + 110, dy: first.frame.midY + 3 * step))
        var passing = 0, pictures = 0, wrong = 0
        for round in 1...16 {
            try await tell("shake?seed=\(round)")
            var touched = false
            switch round {
            case 3:
                // Its menu, which a tap beside it closes. (Once: with it open the tool waits a minute for a spinner to stand still.)
                row.press(forDuration: 0.9)
                away.tap()
                touched = true
            case _ where round % 4 == 0:
                row.press(forDuration: 0.02, thenDragTo: row.withOffset(CGVector(dx: -80, dy: 0)), withVelocity: .default, thenHoldForDuration: 0.2)
                away.tap()
                touched = true
            case _ where round % 4 == 1:
                let end = Date(timeIntervalSinceNow: 1.8)
                var shots: [XCUIScreenshot] = []
                while Date() < end { shots.append(XCUIScreen.main.screenshot()) }
                // Two names a little apart make one line that's too tall.
                let over = shots.filter { lines($0, in: column).contains { $0.height > tallest + 3 } }
                if let one = over.first, passing == 0 { keep(one, "\(place), on the way, round \(round)") }
                (pictures, passing) = (pictures + shots.count, passing + over.count)
            default:
                XCUIDevice.shared.press(.home)
                try await Task.sleep(for: .seconds(1))
                app.activate()
            }
            // For 4 s after a touch the list stands as it did under the finger.
            try await Task.sleep(for: .seconds(touched ? 5.5 : 2.5))
            let after = try rows(sidebar: sidebar), rest = lines(XCUIScreen.main.screenshot(), in: column)
            let steps = zip(after, after.dropFirst()).map { ($1.frame.minY - $0.frame.minY).rounded() }
            let bare = after.filter { row in row.frame.maxY <= column.maxY && !rest.contains { row.frame.minY < $0.middle && $0.middle < row.frame.maxY } }
            if after.count != start.count || steps.contains(where: { $0 != step.rounded() }) || !bare.isEmpty {
                wrong += 1
                print("ROWS \(place) round \(round) wrong: \(after.map { "\($0.name) \(Int($0.frame.minY))" }), without words \(bare.map(\.name))")
                keep(XCUIScreen.main.screenshot(), "\(place), at rest, round \(round)")
            }
        }
        print("ROWS \(place): a name on another in \(passing) of \(pictures) pictures, wrong at rest after \(wrong) of 16 rounds")
        XCTAssertEqual(passing, 0, "\(place): names lay on each other on the way in \(passing) of \(pictures) pictures")
        XCTAssertEqual(wrong, 0, "\(place): rows stayed wrong after \(wrong) of 16 rounds")
    }

    func testNoNameLiesOnAnotherInTheSidebar() async throws {
        guard UIDevice.current.userInterfaceIdiom == .pad else { throw XCTSkip("An iPad's.") }
        try await shaken(sidebar: true)
    }

    func testNoNameLiesOnAnotherOnThePage() async throws { try await shaken(sidebar: false) }
}
