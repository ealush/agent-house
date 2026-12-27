import UIKit
import XCTest

/// A House of two machines on a phone. Against a demo host with a second machine, "studio"
/// (`DEMO_MACHINE=1 node scripts/demo/host.mjs`):
///
///     TEST_RUNNER_AH_DEMO_ORIGIN=http://127.0.0.1:47681 TEST_RUNNER_AH_DEMO_CODE=<setup code> \
///     TEST_RUNNER_AH_DEMO_MACHINE=studio xcodebuild test … \
///     -only-testing:AgentHubNativeUITests/HostsUITests
///
/// TEST_RUNNER_AH_TOUR_OUT=<folder on the Mac> also keeps the screenshots there.
@MainActor
final class HostsUITests: XCTestCase {
    private let environment = ProcessInfo.processInfo.environment

    /// Settings → Hosts: both machines, what one says of itself, pausing it and back, and the
    /// command that adds another, gone once its sheet closes.
    func testSettingsListsTheMachinesAndAddsOne() throws {
        let (app, name) = try openDemo()
        openHosts(app)
        let machine = app.buttons["machine:\(name)"].firstMatch
        XCTAssertTrue(machine.waitForExistence(timeout: 10), "\(name) listed")
        XCTAssertTrue(machine.label.contains("Online"), "and how it is: \(machine.label)")
        keep(app, "hosts")

        machine.tap()
        let test = app.buttons["machine-test"].firstMatch
        XCTAssertTrue(app.navigationBars[name].waitForExistence(timeout: 5), "\(name)’s page")
        // Its status, agents and folders come first: on a phone the buttons can be under the edge,
        // where a list hasn't made them yet.
        scroll(app, to: test, "Test Connection")
        test.tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Answered in '")).firstMatch.waitForExistence(timeout: 8), "it answered")
        let drain = app.buttons["machine-drain"].firstMatch
        scroll(app, to: drain, "Pause New Sessions")
        XCTAssertEqual(drain.label, "Pause New Sessions")
        drain.tap()
        XCTAssertTrue(app.buttons["Take Sessions Again"].waitForExistence(timeout: 8), "paused")
        keep(app, "hosts-machine")
        app.buttons["Take Sessions Again"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Pause New Sessions"].waitForExistence(timeout: 8), "and back")
        // Removing asks first; this one stays.
        let remove = app.buttons["machine-remove"].firstMatch
        scroll(app, to: remove, "Remove")
        remove.tap()
        let warning = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'no longer sees them'")).firstMatch
        XCTAssertTrue(warning.waitForExistence(timeout: 5), "what removing does, before it does")
        keep(app, "hosts-remove")
        let cancel = app.buttons["Cancel"].firstMatch
        // A bubble without Cancel closes with a tap beside it: on the page's title, since one on the
        // status bar did nothing, and Back then only closed the bubble.
        if cancel.exists { cancel.tap() } else { app.navigationBars[name].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap() }
        XCTAssertTrue(warning.waitForNonExistence(timeout: 5), "the question gone")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        let add = app.buttons["add-machine"].firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 5), "Add a Machine")
        add.tap()
        // A demo host on loopback has no address another machine reaches, and says so.
        let command = app.staticTexts["join-command"].firstMatch
        let unreachable = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Another machine can’t reach this host'")).firstMatch
        XCTAssertTrue(command.waitForExistence(timeout: 8) || unreachable.exists, "the command, or why there’s none")
        if command.exists { XCTAssertTrue(command.label.hasPrefix("ah join https://"), command.label) }
        keep(app, "hosts-add")
        app.buttons["Close"].firstMatch.tap()
        XCTAssertTrue(command.waitForNonExistence(timeout: 5), "the code gone with its sheet")
    }

    /// A session on the other machine ("Landing page"): its header says where it is, its menu
    /// moves it and has no attach command, and files attach to it.
    func testASessionOnTheOtherMachineHasWhatOneHereHas() throws {
        let (app, name) = try openDemo()
        let row = app.descendants(matching: .any)["session:Landing page"].firstMatch
        // Finished shows its three newest sessions: this one can be behind "2 more", or further down.
        let more = app.buttons["inbox-more-finished"].firstMatch
        if !row.waitForExistence(timeout: 5), more.exists {
            app.reach(more)
            more.tap()
        }
        app.reach(row)
        XCTAssertTrue(row.waitForExistence(timeout: 20), "the session on \(name)")
        row.tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch.waitForExistence(timeout: 10), "its machine, under its title")
        XCTAssertFalse(app.buttons["Attach, off"].exists, "files attach")
        keep(app, "far-session")
        app.buttons["Session menu"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Move to Another Machine…"].waitForExistence(timeout: 5), "moves")
        XCTAssertTrue(app.buttons["Fork…"].exists, "forks")
        XCTAssertFalse(app.buttons["Copy Attach Command"].exists, "its tmux is another machine’s")
        keep(app, "far-session-menu")
    }

    /// Moving "Payments review", which has work in progress: it's brought from the start, what looks
    /// like a secret only when it's turned on, and each answer is said anew. It isn't moved.
    func testMovingASessionAsksAboutItsUnfinishedWork() throws {
        let (app, name) = try openDemo()
        let row = app.descendants(matching: .any)["session:Payments review"].firstMatch
        // Reached first: far down a phone's Inbox it has no row yet.
        app.reach(row, unfolding: true)
        XCTAssertTrue(row.waitForExistence(timeout: 20), "a session with work in progress")
        row.tap()
        let menu = app.buttons["Session menu"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 10), "its menu")
        menu.tap()
        app.buttons["Move to Another Machine…"].firstMatch.tap()

        func says(_ start: String) -> XCUIElement { app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", start)).firstMatch }
        let move = app.buttons["move-session"].firstMatch
        XCTAssertTrue(says("1 file of unfinished work goes to \(name)").waitForExistence(timeout: 20), "what goes")
        XCTAssertTrue(says("The folder on ").exists, "and what stays")
        XCTAssertTrue(move.isEnabled, "nothing more to agree to")
        keep(app, "move-work")

        let secret = app.switches["move-secret:keys/deploy.pem"].firstMatch
        scroll(app, to: secret, "what looks like a secret")
        XCTAssertEqual(secret.value as? String, "0", "off from the start")
        flip(secret)
        XCTAssertTrue(says("2 files of unfinished work go to \(name)").waitForExistence(timeout: 10), "it goes too")
        keep(app, "move-work-secret")

        let bring = app.switches["move-bring"].firstMatch
        XCTAssertEqual(bring.value as? String, "1")
        flip(bring)
        XCTAssertTrue(says("Only the conversation goes to \(name)").waitForExistence(timeout: 10), "left behind")
        XCTAssertTrue(secret.waitForNonExistence(timeout: 5), "and nothing to ask about it")
        XCTAssertTrue(move.isEnabled)
        keep(app, "move-work-left")
        app.buttons["Cancel"].firstMatch.tap()
        XCTAssertTrue(move.waitForNonExistence(timeout: 5))
    }

    /// The switch itself: a tap in the middle of its row is on its words.
    private func flip(_ toggle: XCUIElement) {
        let inner = toggle.switches.firstMatch
        (inner.exists ? inner : toggle).tap()
    }

    /// Usage and Worktrees are about this host until the other machine is picked.
    func testUsageAndWorktreesAreAboutTheMachinePicked() throws {
        let (app, name) = try openDemo()
        for (page, row) in [("Usage…", "usage-machine"), ("Worktrees…", "worktrees-machine")] {
            let more = app.buttons["More"].firstMatch
            XCTAssertTrue(more.waitForExistence(timeout: 20), "More, in the Inbox’s bar")
            more.tap()
            app.buttons[page].firstMatch.tap()
            let machine = app.descendants(matching: .any)[row].firstMatch
            XCTAssertTrue(machine.waitForExistence(timeout: 8), "\(page) has its Machine row")
            let menu = machine.buttons.firstMatch
            (menu.exists ? menu : machine).tap()
            let other = app.buttons[name].firstMatch
            XCTAssertTrue(other.waitForExistence(timeout: 5), "\(name) to pick")
            other.tap()
            if page == "Worktrees…" { XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'ah/landing-page'")).firstMatch.waitForExistence(timeout: 8), "its worktree") }
            if page == "Usage…" { XCTAssertTrue(app.buttons["Export"].waitForNonExistence(timeout: 5), "the export is the host’s own") }
            keep(app, row)
            app.buttons["Close"].firstMatch.tap()
        }
    }

    private func openHosts(_ app: XCUIApplication) {
        let settings = app.buttons["Settings"].firstMatch
        XCTAssertTrue(settings.waitForExistence(timeout: 20), "Settings, in the Inbox’s bar")
        settings.tap()
        let hosts = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Hosts'")).firstMatch
        XCTAssertTrue(hosts.waitForExistence(timeout: 5), "Hosts, in Settings")
        hosts.tap()
    }

    /// The app on the demo host, paired, and its second machine's name.
    private func openDemo() throws -> (XCUIApplication, String) {
        guard let name = environment["AH_DEMO_MACHINE"], !name.isEmpty else {
            throw XCTSkip("Set TEST_RUNNER_AH_DEMO_MACHINE (a machine joined to the demo host: DEMO_MACHINE=1) and a demo host.")
        }
        continueAfterFailure = true
        let app = XCUIApplication()
        app.launchArguments += ["-AHFreshWindow", "-AHTouchOnly"]
        app.launch()
        let address = app.textFields["hostAddress"]
        guard address.waitForExistence(timeout: 4) else { return (app, name) }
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
        return (app, name)
    }

    /// By short drags that end at rest, until it can be tapped: a swipe flings past it.
    private func scroll(_ app: XCUIApplication, to element: XCUIElement, _ what: String) {
        for _ in 0..<12 where !(element.exists && element.isHittable) {
            let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
            from.press(forDuration: 0.02, thenDragTo: from.withOffset(CGVector(dx: 0, dy: -200)), withVelocity: .default, thenHoldForDuration: 0.15)
        }
        XCTAssertTrue(element.exists && element.isHittable, "\(what), in reach")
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
}
