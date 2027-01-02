import XCTest

/// Answering what an agent asks, by every way in, against a demo host (scripts/demo/host.mjs): what
/// counts is which answer the agent got, so each test reads what the agent did with it.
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
    /// The run of a job's question this test put.
    private var asked: String?
    /// The other sessions this test had ask.
    private var others: Set<String> = []
    /// The notice this test put.
    private var told: String?
    /// The Spaces this test made, and the session in each.
    private var made: [(space: String, uid: String)] = []

    override func setUp() async throws {
        guard environment["AH_LAYOUT"] == "1", let origin = environment["AH_DEMO_ORIGIN"].flatMap(URL.init(string:)),
              let token = environment["AH_DEMO_TOKEN"], environment["AH_DEMO_CODE"] != nil else {
            throw XCTSkip("Set TEST_RUNNER_AH_LAYOUT=1 and a demo host (origin, setup code, its device's token).")
        }
        host = DemoHost(origin: origin, token: token)
        try await host.reset(Self.session)
        guard try await host.waits(Self.session, false) else { throw Failure("\(Self.session) still waits before the test") }
        app = XCUIApplication()
        app.launchArguments += ["-AHFreshWindow"]
    }

    override func tearDown() async throws {
        // No request is left over for the next test, or for another suite's Inbox.
        if let host { for session in others.union([Self.session]) { try? await host.reset(session) } }
        if let host, let asked, try await host.decision(asked) == nil { try? await host.dismiss(asked) }
        if let host, let told { try? await host.dismiss(notice: told) }
        if let host { for one in made { try? await host.remove(space: one.space, of: one.uid) } }
    }

    func testYesInTheSession() async throws {
        try launch(touch: true)
        try await ask("/rotate")
        try open()
        try tap(answer("Yes"))
        try await answered("Yes, tapped in the session", .once)
    }

    func testNoInTheSession() async throws {
        try launch(touch: true)
        try await ask("/rotate")
        try open()
        try tap(answer("No, and tell"))
        try await answered("No, tapped in the session", .declined)
    }

    func testYesOnTheInboxCard() async throws {
        try launch(touch: true)
        try await ask("/rotate")
        // Another request may be the open one: this one is a row then, and a tap opens its card.
        if !answer("Yes").waitForExistence(timeout: 5) { try tap(request) }
        try tap(answer("Yes"))
        try await answered("Yes, tapped on the Inbox's card", .once)
    }

    /// Beside another session, on an iPad: the closed panel's button says one more needs you and opens nothing by
    /// itself; the Inbox's tab has the request, its yes goes to the one that asked, and the session you're in stays.
    func testYesInThePanelBesideAnotherSession() async throws {
        guard UIDevice.current.userInterfaceIdiom == .pad else { throw XCTSkip("A phone has no side panel.") }
        defer { XCUIDevice.shared.orientation = .portrait }
        let beside = "Users latency"
        others.insert(beside)
        try await host.reset(beside)
        try launch(touch: true)
        XCUIDevice.shared.orientation = .landscapeLeft
        try tap(app.descendants(matching: .any).matching(identifier: "session:\(beside)").firstMatch)
        guard app.textViews["composer"].waitForExistence(timeout: 15) else { throw Failure("\(beside) didn't open") }
        let button = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Side Panel'")).firstMatch
        guard button.waitForExistence(timeout: 10) else { throw Failure("no panel's button") }
        // The demo's other questions count too.
        let before = count(button)
        try await ask("/rotate")
        guard try await says(button, before + 1) else { throw Failure("the button says \(button.label), not one more than \(before)") }
        let tab = app.buttons["panel-tab-inbox"].firstMatch, yes = answer("Yes")
        guard !tab.exists, !yes.exists else { throw Failure("the panel opened by itself") }
        attach("beside-1-closed")
        try tap(button)
        guard tab.waitForExistence(timeout: 10), try await says(tab, before + 1) else { throw Failure("the Inbox's tab says \(tab.exists ? tab.label : "nothing")") }
        guard count(button) == 0 else { throw Failure("said twice: on the tab and on the button") }
        if !tab.isSelected { try tap(tab) }
        attach("beside-2-inbox")
        try tap(yes)
        try await answered("Yes, tapped in the panel", .once)
        guard try await says(tab, before) else { throw Failure("answered, and the tab says \(tab.label)") }
        guard tab.isSelected, app.textViews["composer"].exists, app.staticTexts[beside].firstMatch.exists else { throw Failure("it left the session you were in") }
        attach("beside-3-answered")
    }

    /// The number in "Inbox, 2 need you elsewhere"; none: 0.
    private func count(_ element: XCUIElement) -> Int { Int(element.label.filter(\.isNumber)) ?? 0 }

    private func says(_ element: XCUIElement, _ number: Int) async throws -> Bool {
        for _ in 0..<40 {
            if count(element) == number { return true }
            try await Task.sleep(for: .milliseconds(250))
        }
        return false
    }

    /// Two Spaces, one question: it's in its own Space's Inbox and in the whole one, not in the other's, and the
    /// menu says where it waits.
    func testAQuestionShowsInItsOwnSpaceAndTheWholeInboxOnly() async throws {
        for (space, session) in [("Orchard", "Welcome flow"), ("Garden", "Users latency")] {
            let uid = try await host.uid(session)
            made.append((space, uid))
            try await host.space(space, for: uid)
        }
        asked = try await host.question("Which apples first?", by: "Welcome flow")
        try launch(touch: true)
        // Its card or its row, which begin with it: a session's row can say it too, as its last words.
        let question = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Which apples first?'")).firstMatch
        guard question.waitForExistence(timeout: 15) else { throw Failure("the whole Inbox doesn't show it") }
        attach("spaces-1-all")
        try show("Garden", picture: "spaces-2-menu", needing: ["Orchard"])
        try await Task.sleep(for: .seconds(2))
        attach("spaces-3-garden")
        if question.exists { throw Failure("Garden shows Orchard's question") }
        // Where nothing needs you, a line says how many do elsewhere, and leads to all of them.
        try tap(app.buttons["inbox-needs-elsewhere"].firstMatch)
        guard question.waitForExistence(timeout: 5) else { throw Failure("the line doesn't lead to all Spaces") }
        try show("Orchard")
        guard question.waitForExistence(timeout: 5) else { throw Failure("its own Space doesn't show it") }
        attach("spaces-4-orchard")
        // The demo's scheduled job asks one too: no session's, so no Space's.
        if app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Deploy orbit-web to staging?'")).firstMatch.exists { throw Failure("Orchard shows a scheduled job's question") }
        try show("All ")
        guard question.waitForExistence(timeout: 5) else { throw Failure("the whole Inbox doesn't show it again") }
    }

    /// What you typed for a question is there again after a look into another Space.
    func testWordsTypedForAQuestionStayWhileYouLookIntoAnotherSpace() async throws {
        let uid = try await host.uid("Users latency")
        made.append(("Garden", uid))
        try await host.space("Garden", for: uid)
        asked = try await host.question(Self.question, options: ["Postgres", "SQLite"])
        try launch(touch: true)
        if !app.buttons["SQLite"].waitForExistence(timeout: 10) { try tap(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", Self.question)).firstMatch) }
        let field = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Your answer to \(Self.question)")).firstMatch
        try await Task.sleep(for: .seconds(1))
        try tap(field)
        field.typeText("Neither yet")
        // The menu is under the keyboard's reach: its Return puts nothing in, a swipe puts it away.
        app.swipeDown()
        try show("Garden")
        guard field.waitForNonExistence(timeout: 5) else { throw Failure("Garden shows a question that isn't its own") }
        try show("All ")
        if !field.waitForExistence(timeout: 5) { try tap(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", Self.question)).firstMatch) }
        guard field.waitForExistence(timeout: 5) else { throw Failure("the question isn't back") }
        guard field.value as? String == "Neither yet" else { throw Failure("the words are gone: \(String(describing: field.value))") }
    }

    /// Narrows the Inbox, by its title's menu. `needing`: the Spaces beside which it says one needs you.
    private func show(_ space: String, picture: String? = nil, needing: [String] = []) throws {
        let title = app.descendants(matching: .any)["inbox-project"].firstMatch
        guard title.waitForExistence(timeout: 10) else { throw Failure("no title") }
        // On its word: its row is as wide as the page.
        title.staticTexts.firstMatch.tap()
        // The menu's, not a block's in an iPad's sidebar, which has the same name.
        let entries = app.buttons.matching(NSPredicate(format: "NOT identifier BEGINSWITH 'group:'"))
        let entry = entries.matching(NSPredicate(format: "label BEGINSWITH %@", space)).firstMatch
        guard entry.waitForExistence(timeout: 8) else { throw Failure("\(space) isn't in the menu") }
        if let picture { attach(picture) }
        for one in needing {
            guard entries.matching(NSPredicate(format: "label BEGINSWITH %@ AND label CONTAINS '1 needs you'", one)).firstMatch.exists else { throw Failure("the menu doesn't say one needs you in \(one): \(entries.matching(NSPredicate(format: "label BEGINSWITH %@", one)).firstMatch.debugDescription.prefix(300))") }
        }
        entry.tap()
    }

    /// A question by itself is the card's title, said once, with what leads up to it under it.
    func testAQuestionIsItsCardsTitle() async throws {
        try launch(touch: true)
        try await ask("/folder")
        let title = app.staticTexts["Is this a directory you created or one you trust?"].firstMatch
        if !title.waitForExistence(timeout: 5) { try tap(request) }
        guard title.waitForExistence(timeout: 10) else { throw Failure("the question isn't the title") }
        attach("folder-1-inbox")
        // The path has marks in it that keep it on one line.
        let lead = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Adding a new directory:' AND label ENDSWITH %@", "This session hasn't worked here before.")).firstMatch
        guard lead.exists, lead.frame.minY >= title.frame.maxY else { throw Failure("what leads up to it isn't under it") }
        let allows = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'read, edit, and execute files here' AND label ENDSWITH 'Your answer holds for this session.'")).firstMatch
        guard allows.exists, allows.frame.minY >= lead.frame.maxY, allows.frame.maxY <= answer("No, start without it").frame.minY else { throw Failure("what a yes allows isn't over the answers") }
        guard !app.staticTexts["Waiting for you"].exists else { throw Failure("it's introduced") }
        try tap(answer("No, start without it"))
        attach("folder-2-sent")
        guard try await host.waits(Self.session, false) else { throw Failure("the agent still waits") }
        guard try await host.screen(Self.session).contains("Started without it") else { throw Failure("the agent got another answer") }
    }

    /// A request its screen shows only the end of says so, and the terminal is one tap away.
    func testARequestWithoutItsBeginningSaysSo() async throws {
        try launch(touch: true)
        try await ask("/rotate cut")
        let said = app.staticTexts["Part of this may be missing. Read it in the terminal before you answer."]
        if !said.waitForExistence(timeout: 5) { try tap(request) }
        guard said.waitForExistence(timeout: 10) else { throw Failure("the card says nothing of what's missing") }
        attach("1-inbox")
        try tap(app.buttons["Open Terminal"].firstMatch)
        try await Task.sleep(for: .seconds(3))
        attach("2-terminal")
        // The app keeps a session on the side it was left on: back to its messages, for whoever opens it next.
        try tap(app.buttons["Session menu"].firstMatch)
        try tap(app.buttons["Messages"].firstMatch)
        guard app.textViews["composer"].waitForExistence(timeout: 10) else { throw Failure("it didn't go back to its messages") }
    }

    /// And it has every answer its terminal has, the yes too, under the word that part may be missing.
    func testARequestWithoutItsBeginningTakesItsYes() async throws {
        try launch(touch: true)
        try await ask("/rotate cut")
        let said = app.staticTexts["Part of this may be missing. Read it in the terminal before you answer."]
        if !said.waitForExistence(timeout: 5) { try tap(request) }
        guard said.waitForExistence(timeout: 10) else { throw Failure("the card says nothing of what's missing") }
        let (yes, no) = (answer("Yes"), answer("No"))
        guard yes.waitForExistence(timeout: 5), no.exists else { throw Failure("its terminal has a yes and a no, and the card hasn't") }
        guard said.frame.maxY <= yes.frame.minY, yes.frame.maxY <= no.frame.minY else { throw Failure("not in the terminal's order, under what is said of it") }
        attach("yes-1-asks")
        try tap(yes)
        guard try await host.waits(Self.session, false) else { throw Failure("the agent still waits") }
        guard try await host.screen(Self.session).contains("Rotated") else { throw Failure("the agent got another answer") }
        attach("yes-2-taken")
    }

    /// In a pane too short for its answers, as a phone's with the keyboard up, those in sight are there, and a no.
    func testInAPaneTooShortForItsAnswersTheYesIsThereToo() async throws {
        try launch(touch: true)
        try await ask("/rotate short")
        let said = app.staticTexts["Part of this may be missing. Read it in the terminal before you answer."]
        if !said.waitForExistence(timeout: 5) { try tap(request) }
        guard said.waitForExistence(timeout: 10) else { throw Failure("the card says nothing of what's missing") }
        attach("short-1-asks")
        let yes = answer("Yes")
        guard yes.waitForExistence(timeout: 5) else { throw Failure("its terminal has a yes, and the card hasn't") }
        guard answer("Cancel").exists else { throw Failure("a yes, and no way to say no") }
        try tap(yes)
        guard try await host.waits(Self.session, false) else { throw Failure("the agent still waits") }
        guard try await host.screen(Self.session).contains("Rotated") else { throw Failure("the agent got another answer") }
        attach("short-2-taken")
    }

    /// What a yes runs is in sight to its last word, or the card says there's more.
    func testNoneOfACommandIsOutOfSightWithoutAWord() async throws {
        // Room for all of the tall one: the test before this may have left a phone's few rows.
        try await host.terminal(Self.session, columns: 80, rows: 40)
        try launch(touch: true)
        for (asked, ends) in [("/rotate wide", "rm -rf ./keys/old"), ("/rotate tall", "rm -rf ./keys/old")] {
            try await ask(asked)
            let command = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH '$ ' AND label CONTAINS %@", ends)).firstMatch
            if !command.waitForExistence(timeout: 5) { try tap(request) }
            guard command.waitForExistence(timeout: 10) else { throw Failure("\(asked): the card has no command") }
            let all = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Show all'")).firstMatch
            attach("\(asked.dropFirst(8))-1-inbox")
            guard command.frame.minX >= 0, command.frame.maxX <= app.frame.width else { throw Failure("\(asked): it runs off the side, \(command.frame)") }
            if asked == "/rotate tall" {
                // It came in with the Inbox in front: its card says it, and no nudge over the title says it again.
                guard !app.buttons["Dismiss"].firstMatch.exists else { throw Failure("a nudge for the request that's open here") }
                guard all.exists else { throw Failure("nothing says there's more") }
                try tap(all)
                guard app.buttons["Show less"].firstMatch.waitForExistence(timeout: 5) else { throw Failure("it didn't open") }
                attach("tall-2-all")
            } else {
                guard !all.exists else { throw Failure("all of it is there, and it offers more") }
            }
            try tap(answer("No"))
            guard try await host.waits(Self.session, false) else { throw Failure("\(asked): not answered") }
        }
    }

    /// At the largest text size a card is taller than the screen. In the conversation its answers are reached with the
    /// page; over the terminal they're held at its foot, with the command's first line in sight above them.
    func testTheAnswersAreReachedAtTheLargestText() async throws {
        try launch(touch: true)
        app.terminate()
        app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        try launch(touch: true)
        for (asked, last) in [("/rotate cut", "No"), ("/rotate", "No, and tell")] {
            try await ask(asked)
            try open()
            try reach(answer(last), "in the conversation")
            attach("\(asked.dropFirst())-1-conversation")
            app.open(URL(string: "agenthub://local/\(try await host.uid(Self.session))?view=terminal")!)
            // Its window is the phone's now, and the host has read the request off it again. Nothing is scrolled.
            try await Task.sleep(for: .seconds(8))
            guard answer(last).waitForExistence(timeout: 15) else { throw Failure("\(asked): no card over the terminal") }
            attach("\(asked.dropFirst())-2-terminal")
            let copy = app.buttons["Copy code"].firstMatch, yes = answer("Yes"), no = answer(last)
            // One whose beginning isn't on the screen has its yes too: whether to read the rest first is yours to decide.
            guard yes.exists, copy.isHittable, yes.isHittable, no.isHittable else { throw Failure("\(asked): out of sight over the terminal, the command \(copy.frame), yes \(yes.exists ? "\(yes.frame)" : "none"), no \(no.frame)") }
            guard copy.frame.midY < yes.frame.minY, no.frame.maxY < app.frame.maxY else { throw Failure("\(asked): the command \(copy.frame) isn't over the answers, \(yes.frame) \(no.frame)") }
            guard !app.buttons["Open Terminal"].exists else { throw Failure("\(asked): a way to the terminal, over the terminal") }
            // The yes stays: the card's height takes no row of the window the host reads the request off.
            if asked == "/rotate" {
                for _ in 0..<16 {
                    guard yes.exists else { throw Failure("\(asked): the yes went away over the terminal") }
                    try await Task.sleep(for: .milliseconds(400))
                }
            }
            no.tap()
            try await answered("\(asked): No, at the largest text over the terminal", .declined)
            try tap(app.buttons["Session menu"].firstMatch)
            try tap(app.buttons["Messages"].firstMatch)
            guard app.textViews["composer"].waitForExistence(timeout: 10) else { throw Failure("it didn't go back to its messages") }
            app.terminate()
            try launch(touch: true)
        }
    }

    /// The host reads a request off the terminal the card lies over. At the largest text the two chased each other,
    /// every second and a half: the card with its Yes left the terminal too short to show all of the request, the one
    /// without gave it the room back. At every size the card holds still.
    func testTheCardOverTheTerminalStandsStill() async throws {
        // Paired at an ordinary size, where all of the form is on the screen.
        try launch(touch: true)
        let arguments = app.launchArguments
        for size in ["AccessibilityXXXL", "XXXL", "L"] {
            app.terminate()
            app.launchArguments = arguments + ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategory\(size)"]
            try launch(touch: true)
            try await ask("/rotate")
            let uid = try await host.uid(Self.session)
            app.open(URL(string: "agenthub://local/\(uid)?view=terminal")!)
            let card = app.buttons["Copy code"].firstMatch.waitForExistence(timeout: 15)
            // Its window is the phone's now, and the host has read the request off it again.
            try await Task.sleep(for: .seconds(8))
            let seen = await cardsSeen(for: 10)
            attach("card over the terminal, \(size)")
            // The session goes back to its messages first, whatever was seen: the next test opens it there.
            app.open(URL(string: "agenthub://local/\(uid)?view=gui")!)
            try await host.reset(Self.session)
            guard try await host.waits(Self.session, false) else { throw Failure("\(size): it still waits") }
            guard card, seen.first != "no card" else { throw Failure("\(size): no card over the terminal") }
            guard seen.count == 1 else { throw Failure("\(size): the card changed \(seen.count - 1) times in 10 s: \(seen.prefix(4).joined(separator: ", then "))") }
        }
    }

    /// The card over the terminal as it stood, one entry each time it changed: where its command and its answers are.
    /// Read as they're drawn, never asked whether they can be tapped: of one that's just gone that's a failure.
    private func cardsSeen(for seconds: TimeInterval) async -> [String] {
        let parts = [("command", app.buttons["Copy code"].firstMatch), ("Yes", answer("Yes")), ("No", answer("No, and tell"))]
        let end = Date(timeIntervalSinceNow: seconds)
        var seen: [String] = []
        repeat {
            let now = parts.compactMap { name, element in (try? element.snapshot()).map { "\(name) at \(Int($0.frame.minY.rounded()))" } }
            let card = now.isEmpty ? "no card" : now.joined(separator: " ")
            if seen.last != card { seen.append(card) }
            try? await Task.sleep(for: .milliseconds(200))
        } while Date() < end
        return seen
    }

    /// In a low room over the terminal a yes never stands without the beginning of its command, however the card is
    /// dragged. With no room for both it's left out, and a line says so.
    func testAYesOverTheTerminalNeverStandsWithoutItsCommand() async throws {
        defer { XCUIDevice.shared.orientation = .portrait }
        // With the keyboard up the terminal's caret blinks for ever, and every drag would wait a minute for it to end.
        app.launchEnvironment["AH_STILL"] = "1"
        try launch(touch: true)
        for (place, keyboard) in [("on its side", false), ("keyboard up", true), ("on its side, keyboard up", true)] {
            try await ask("/rotate")
            app.open(URL(string: "agenthub://local/\(try await host.uid(Self.session))?view=terminal")!)
            try await Task.sleep(for: .seconds(4))
            guard answer("No, and tell").waitForExistence(timeout: 15) else { throw Failure("\(place): no card over the terminal") }
            XCUIDevice.shared.orientation = place.hasPrefix("on its side") ? .landscapeLeft : .portrait
            if keyboard { app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)).tap() }
            try await Task.sleep(for: .seconds(3))
            attach("\(place) 0")
            let copy = app.buttons["Copy code"].firstMatch, yes = answer("Yes"), no = answer("No, and tell")
            if !yes.exists {
                let why = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'There’s too little room here'")).firstMatch
                guard why.exists else { throw Failure("\(place): no yes, and nothing says why") }
            }
            for step in 1...5 {
                guard !(yes.exists && yes.isHittable) || copy.isHittable else { throw Failure("\(place): a yes without its command, after \(step - 1) drags") }
                let from = (yes.exists && yes.isHittable ? yes : no).coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5))
                from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: -45)), withVelocity: .slow, thenHoldForDuration: 0.1)
                attach("\(place) \(step)")
            }
            XCUIDevice.shared.orientation = .portrait
            // The app keeps a session on the side it was left on: back to its messages, for whoever opens it next.
            app.open(URL(string: "agenthub://local/\(try await host.uid(Self.session))?view=gui")!)
            guard app.textViews["composer"].waitForExistence(timeout: 10) else { throw Failure("\(place): it didn't go back to its messages") }
            app.terminate()
            try launch(touch: true)
            try open()
            try tap(answer("No, and tell"))
            guard try await host.waits(Self.session, false) else { throw Failure("\(place): not answered") }
        }
    }

    /// On the screen and tappable, after scrolling at most as a person would.
    private func reach(_ answer: XCUIElement, _ place: String) throws {
        guard answer.waitForExistence(timeout: 10) else { throw Failure("\(place): no \(answer)") }
        // One that isn't drawn any more can't be asked whether it's hittable.
        func inReach() -> Bool { answer.exists && answer.isHittable && app.frame.contains(CGPoint(x: answer.frame.midX, y: answer.frame.midY)) }
        // From the card's side: at this size the arrow to the latest stands where a swipe of the app
        // starts, over the taller message box, and a drag on a button scrolls nothing.
        for _ in 0..<8 where !inReach() {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.55))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.2)), withVelocity: .slow, thenHoldForDuration: 0.1)
        }
        if !inReach() {
            attach("out of reach \(place)")
            throw Failure("\(place): out of reach, \(answer.exists ? "\(answer.frame)" : "not drawn")")
        }
    }

    private func attach(_ name: String) {
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = name
        picture.lifetime = .keepAlways
        add(picture)
    }

    // The host reads that a request is over off its agent's screen, a while after the answer: the
    // card goes when the host has taken it, not then, and the first tap is the only one that's needed.

    func testTheInboxCardGoesWhileTheHostStillSaysItWaits() async throws {
        try launch(touch: true)
        try await ask("/rotate stale")
        if !answer("Yes").waitForExistence(timeout: 5) { try tap(request) }
        try await goesAtOnce("the Inbox's card", app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'rotate.sh'")).firstMatch)
    }

    func testTheConversationsCardGoesWhileTheHostStillSaysItWaits() async throws {
        try launch(touch: true)
        try await ask("/rotate stale")
        try open()
        try await goesAtOnce("the conversation's card", answer("Yes"))
    }

    private func goesAtOnce(_ what: String, _ card: XCUIElement) async throws {
        guard card.waitForExistence(timeout: 10) else { throw Failure("\(what) isn't there") }
        try tap(answer("Yes"))
        let gone = card.waitForNonExistence(timeout: 3)
        guard try await host.isWaiting(Self.session) else { throw Failure("the host knew already: this showed nothing") }
        guard gone else { throw Failure("\(what) is still there") }
        // It stays away, and nobody is told that it was answered.
        try await Task.sleep(for: .seconds(2))
        guard try await host.isWaiting(Self.session) else { throw Failure("the host knew already: this showed nothing") }
        guard !card.exists else { throw Failure("\(what) came back") }
        let told = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Couldn’t' OR label CONTAINS 'no longer waiting'")).firstMatch
        guard !told.exists else { throw Failure("told: \(told.label)") }
        try await answered("Yes on \(what)", .once)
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
        try await answered("both questions answered", .questions("Postgres", "Sign-ins"))
    }

    // A job's question on the Inbox's card: an option, your own words, and Dismiss, which is neither.

    func testAnOptionOfAJobsQuestion() async throws {
        try await askFromAJob()
        try tap(app.buttons["SQLite"].firstMatch)
        try await decided("SQLite tapped", ["decision": "answered", "choice": "SQLite", "answer": "SQLite"])
    }

    func testYourOwnWordsForAJobsQuestion() async throws {
        try await askFromAJob()
        guard !app.buttons["Answer"].exists else { throw Failure("Answer is there with nothing typed") }
        let field = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Your answer to \(Self.question)")).firstMatch
        try tap(field)
        field.typeText("Neither yet")
        try tap(app.buttons["Answer"].firstMatch)
        try await decided("words typed", ["decision": "answered", "answer": "Neither yet"])
    }

    func testDismissingAJobsQuestion() async throws {
        try await askFromAJob()
        try tap(app.buttons["Dismiss"].firstMatch)
        try await decided("Dismiss tapped", ["decision": "declined"])
    }

    // What a session asks you itself, at the foot of its own conversation.

    func testYourOwnWordsForAQuestionInItsConversation() async throws {
        let field = try await askInItsConversation()
        attach("asked-1-question")
        try tap(field)
        field.typeText("The yellow ones")
        try tap(app.buttons["Answer"].firstMatch)
        try await decided("words typed in the conversation", ["decision": "answered", "answer": "The yellow ones"])
        guard field.waitForNonExistence(timeout: 5) else { throw Failure("the card is still there") }
        guard app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'You answered'")).firstMatch.waitForExistence(timeout: 15) else { throw Failure("the conversation doesn't say you answered") }
        try await Task.sleep(for: .seconds(1))
        attach("asked-2-answered")
        try boxIsLeftAlone()
    }

    /// Answered on another device while you write: your words stay on the card, and nothing else takes them or the keyboard.
    func testWordsBegunForAQuestionAnsweredElsewhereStayOnItsCard() async throws {
        let field = try await askInItsConversation()
        try tap(field)
        field.typeText("The yellow ones, if")
        if let asked { try await host.answer(asked, "The green ones") }
        for words in ["You answered it first, somewhere else:", "The green ones", "You had begun:", "The yellow ones, if"] {
            guard app.staticTexts[words].firstMatch.waitForExistence(timeout: 10) else { throw Failure("the card doesn't say \(words)") }
        }
        try await Task.sleep(for: .seconds(1))
        attach("asked-3-too-late")
        try boxIsLeftAlone()
        try tap(app.buttons["Close"].firstMatch)
        guard app.staticTexts["You had begun:"].waitForNonExistence(timeout: 5) else { throw Failure("Close leaves the card there") }
    }

    /// The field on the card of a question the session has just asked, in its conversation.
    private func askInItsConversation() async throws -> XCUIElement {
        let question = "Which tomatoes first?"
        try launch(touch: true)
        asked = try await host.question(question, by: Self.session)
        // By its link: its row may fold into "2 more" as another session finishes.
        guard let link = URL(string: "agenthub://local/\(try await host.uid(Self.session))?view=gui") else { throw Failure("no link to \(Self.session)") }
        app.open(link)
        let field = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Your answer to \(question)")).firstMatch
        guard field.waitForExistence(timeout: 15) else { throw Failure("its conversation doesn't show the question") }
        // A card that has just come up takes no answer for a moment (`AnswerGate`).
        try await Task.sleep(for: .seconds(2))
        return field
    }

    private func boxIsLeftAlone() throws {
        let box = app.textViews["composer"]
        guard box.value(forKey: "hasKeyboardFocus") as? Bool != true else { throw Failure("the box took the keyboard") }
        guard (box.value as? String)?.contains("yellow") != true else { throw Failure("the box took the words") }
    }

    // An address in what's asked opens its page, and that's all a tap on it does.

    func testALinkInAJobsQuestionOpensAndAnswersNothing() async throws {
        try await askFromAJob("Publish https://orbit.example/draft now?", body: "What changed is in https://orbit.example/changes, for both sizes.")
        attach("links-1-question")
        for link in ["orbit.example/draft", "orbit.example/changes"] {
            try opens(link)
            guard app.buttons["SQLite"].isHittable, !app.keyboards.firstMatch.exists else { throw Failure("\(link): the card isn't as it was") }
            guard let asked, try await host.decision(asked) == nil else { throw Failure("\(link): the question was answered") }
        }
        try tap(app.buttons["SQLite"].firstMatch)
        try await decided("SQLite tapped after the links", ["decision": "answered", "choice": "SQLite", "answer": "SQLite"])
    }

    func testALinkInANoticeOpensAndLeavesItThere() async throws {
        try launch(touch: true)
        let id = try await host.notice("The nightly report is at https://orbit.example/report.")
        told = id
        let link = app.links["orbit.example/report"].firstMatch
        for _ in 0..<6 where !(link.waitForExistence(timeout: 3) && link.isHittable) { app.swipeUp() }
        attach("links-2-notice")
        try opens("orbit.example/report")
        guard link.isHittable else { throw Failure("the notice went") }
    }

    func testALinkInAnAgentsQuestionOpensAndAnswersNothing() async throws {
        try launch(touch: true)
        try await ask("/ask link")
        try open()
        guard answer("Postgres").waitForExistence(timeout: 10) else { throw Failure("no question") }
        attach("links-3-session")
        // Read out as it's written: the mark before it is for the eyes alone.
        let read = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'where should sessions be stored?'")).firstMatch
        guard read.exists, read.label.trimmingCharacters(in: .whitespaces).hasPrefix("After ") else { throw Failure("read out as \(read.exists ? read.label : "nothing")") }
        try opens("orbit.example/notes")
        guard answer("Postgres").exists, !app.keyboards.firstMatch.exists else { throw Failure("the question isn't as it was") }
        guard try await host.isWaiting(Self.session) else { throw Failure("the question was answered") }
    }

    /// Taps a link, sees the browser come up, and comes back.
    private func opens(_ shown: String) throws {
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        safari.terminate()
        try tap(app.links[shown].firstMatch)
        guard safari.wait(for: .runningForeground, timeout: 20) else { throw Failure("\(shown) opened nothing") }
        app.activate()
        guard app.wait(for: .runningForeground, timeout: 10) else { throw Failure("not back from \(shown)") }
    }

    private static let question = "Which database should the job queue use?"

    private func askFromAJob(_ question: String = question, body: String? = nil) async throws {
        try launch(touch: true)
        asked = try await host.question(question, body: body, options: ["Postgres", "SQLite"])
        // Under another request it's a row, and a tap opens its card.
        if !app.buttons["SQLite"].waitForExistence(timeout: 10) {
            // An address in the row has marks in it that keep it on one line: by the words before it.
            let words = question.components(separatedBy: "http")[0]
            try tap(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch)
        }
        // A card that has just come up takes no answer for a moment (`AnswerGate`).
        try await Task.sleep(for: .seconds(2))
    }

    private func decided(_ what: String, _ expected: [String: String]) async throws {
        for _ in 0..<40 {
            if let asked, let got = try await host.decision(asked) {
                guard got == expected else { throw Failure("\(what): the job got \(got), not \(expected)") }
                return
            }
            try await Task.sleep(for: .milliseconds(250))
        }
        throw Failure("\(what): the job got no answer")
    }

    // Two taps in a row are one answer, wherever the next request comes up: a request that takes the
    // place of the one just answered hasn't been read.

    func testTwoTapsInTheSessionAnswerOneRequest() async throws {
        try launch(touch: true)
        try await ask("/rotate twice")
        try open()
        try await tapsTwice("the session")
    }

    /// The next request can come up between UIKit's look for what's under the finger and the finger's lift: then
    /// nothing that lies over its answers is ever asked (4 of 10 on an iPad). So with nothing over them it must hold too.
    func testTwoTapsInTheSessionAnswerOneRequestWithNothingOverTheAnswers() async throws {
        app.launchArguments += ["-AHNoGrounds"]
        try launch(touch: true)
        try await ask("/rotate twice")
        try open()
        try await tapsTwice("the session, nothing over its answers")
    }

    func testTwoTapsOnTheInboxCardAnswerOneRequestWithNothingOverTheAnswers() async throws {
        app.launchArguments += ["-AHNoGrounds"]
        try launch(touch: true)
        try await ask("/rotate twice")
        if !answer("Yes").waitForExistence(timeout: 5) { try tap(request) }
        try await tapsTwice("the Inbox's card, nothing over its answers")
    }

    func testTwoTapsOnTheInboxCardAnswerOneRequest() async throws {
        try launch(touch: true)
        try await ask("/rotate twice")
        if !answer("Yes").waitForExistence(timeout: 5) { try tap(request) }
        try await tapsTwice("the Inbox's card")
    }

    private func tapsTwice(_ place: String) async throws {
        let yes = answer("Yes")
        guard yes.waitForExistence(timeout: 10), yes.isHittable else { throw Failure("no Yes on \(place)") }
        // Read first, as a person does.
        try await Task.sleep(for: .seconds(1))
        let at = CGPoint(x: yes.frame.midX, y: yes.frame.midY)
        let gap = try TwoTaps.tap(at, apart: 0.26)
        guard gap < 0.6 else { throw Failure("the taps came out \(Int(gap * 1000)) ms apart, too far for two in a row") }
        // Long enough for both to have been answered.
        try await Task.sleep(for: .seconds(4))
        guard let now = try await host.asks(Self.session) else { throw Failure("\(place): the second tap answered the next request") }
        guard now.contains("revoke.sh") else { throw Failure("\(place): the first tap answered nothing") }
        // One tap still answers it at once: it stands where the answered one stood.
        try tap(answer("Yes"))
        try await answered("the next request on \(place), after a moment", .once)
    }

    /// A request that comes up under a resting finger is in reach once the finger lifts: the
    /// conversation waits with going to its end meanwhile, and a lift without a drag says nothing.
    func testARequestUnderAFingerIsInReachOnceItLifts() async throws {
        try launch(touch: true)
        try open()
        let host = host!, session = Self.session
        let asking = Task.detached {
            try await Task.sleep(for: .seconds(1))
            try await host.send(session, ["/rotate"])
        }
        // Beside the words, where a long press has nothing to select.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.985, dy: 0.45)).press(forDuration: 6)
        try await asking.value
        let yes = answer("Yes")
        guard try await host.waits(session, true) else { throw Failure("/rotate asked nothing") }
        guard yes.waitForExistence(timeout: 10) else { throw Failure("the request is up, and its card isn't on screen") }
        try await Task.sleep(for: .seconds(1))
        let foot = app.textViews["composer"].frame.minY
        guard yes.frame.maxY <= foot else { throw Failure("Yes ends at \(Int(yes.frame.maxY)), under the composer at \(Int(foot))") }
        try tap(yes)
        try await answered("Yes, after the finger lifted", .once)
    }

    // With a keyboard. XCUITest's Return and Esc never reach the app as key presses in a simulator
    // (digits, arrows and Space do), so those two are `RequestKeyTests` and `AskKeyInputTests`.

    /// A request that comes up over an empty box gives its card the keyboard.
    func testADigitOnTheCard() async throws {
        try await askWithKeyboard()
        app.typeKey("1", modifierFlags: [])
        try await answered("1 on the card", .once)
    }

    /// The middle one, which grants more than this once.
    func testTheSecondDigitOnTheCard() async throws {
        try await askWithKeyboard()
        app.typeKey("2", modifierFlags: [])
        try await answered("2 on the card", .always)
    }

    /// Space answers with the row the arrows are on, and there's none until one is pressed.
    func testSpaceOnTheCard() async throws {
        try await askWithKeyboard()
        app.typeKey(.space, modifierFlags: [])
        try await Task.sleep(for: .seconds(1))
        guard try await host.isWaiting(Self.session) else { throw Failure("Space answered with no row picked") }
        app.typeKey(.downArrow, modifierFlags: [])
        app.typeKey(.space, modifierFlags: [])
        try await answered("Space on the card's first row", .once)
    }

    /// Tapped, the box has the keyboard, and a digit in it still picks an answer.
    func testADigitInTheEmptyBox() async throws {
        try await askWithKeyboard()
        app.textViews["composer"].tap()
        try await Task.sleep(for: .seconds(1))
        app.typeKey("3", modifierFlags: [])
        try await answered("3 in the empty box", .declined)
    }

    /// Scrolled away, a request is answered by no key: it comes back into sight first.
    func testADigitNeverAnswersWhatIsScrolledAway() async throws {
        try await askWithKeyboard()
        app.textViews["composer"].tap()
        let yes = answer("Yes"), page = app.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.25))
        for _ in 0..<8 where yes.exists && yes.isHittable {
            page.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.7)), withVelocity: .fast, thenHoldForDuration: 0.05)
        }
        guard !(yes.exists && yes.isHittable) else { throw Failure("too short a conversation to scroll the card away") }
        attach("scrolled away")
        app.typeKey("3", modifierFlags: [])
        try await Task.sleep(for: .seconds(2))
        guard try await host.isWaiting(Self.session) else { throw Failure("3 answered a request that was out of sight") }
        guard yes.exists, yes.isHittable else { throw Failure("the request didn't come into sight") }
        attach("back in sight")
        app.typeKey("3", modifierFlags: [])
        try await answered("3, with the request in sight", .declined)
    }

    // MARK: Under the finger

    /// Stands before `lower` in the Inbox, whatever was asked first: the host's own order, its oldest first. Both
    /// are there on every demo host.
    private static let upper = "Welcome flow"
    private static let lower = "Users latency"

    /// A request that sorts before the open one goes in under it: a finger on its way to No meets No.
    func testARequestThatComesLeavesTheOpenOneWhereItIs() async throws {
        try await askIn(Self.lower)
        try launch(touch: true)
        // Under the demo's own question, open since the launch, it's a row, and a tap opens its card.
        if !answer("No, and tell").waitForExistence(timeout: 10) {
            attach("comes-1-a-row")
            try tap(card(Self.lower))
        }
        let point = try middle(of: answer("No, and tell"))
        try await askIn(Self.upper)
        try inTheInbox(Self.upper)
        try press(point)
        try await answered("a press where No stood, one asking since", .declined, in: Self.lower)
        try await host.reset(Self.upper)
    }

    /// One over the open request that ends leaves its room: a finger on its way to Yes meets Yes.
    func testARequestThatEndsLeavesTheOpenOneWhereItIs() async throws {
        try await askIn(Self.upper)
        try await askIn(Self.lower)
        try launch(touch: true)
        guard card(Self.lower).waitForExistence(timeout: 15) else { throw Failure("\(Self.lower) isn't in the Inbox") }
        card(Self.lower).tap()
        try await Task.sleep(for: .seconds(1))
        guard app.navigationBars["Inbox"].exists else { throw Failure("the Inbox isn't in front") }
        let point = try middle(of: answer("Yes"))
        try await host.reset(Self.upper)
        guard try await host.waits(Self.upper, false) else { throw Failure("\(Self.upper) still waits") }
        // The app has heard too, however busy the machine: its card has gone, or stays as one that asks nothing any more.
        for _ in 0..<80 where card(Self.upper).exists && card(Self.upper).isEnabled { try await Task.sleep(for: .milliseconds(250)) }
        if card(Self.upper).exists, card(Self.upper).isEnabled { throw Failure("\(Self.upper) still asks in the Inbox") }
        try await Task.sleep(for: .seconds(1.5))
        try press(point)
        try await answered("a press where Yes stood, the one over it gone", .once, in: Self.lower)
    }

    /// The same for a job's question, which stands under every session that asks.
    func testARequestThatComesLeavesAJobsQuestionWhereItIs() async throws {
        let run = try await host.question("Deploy now?", options: ["Deploy", "Deploy and tag", "Wait"])
        asked = run
        try launch(touch: true)
        // Under the demo's own question it's a row, and a tap opens its card.
        if !app.buttons["Wait"].waitForExistence(timeout: 10) {
            try tap(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Deploy now?'")).firstMatch)
            try await Task.sleep(for: .seconds(1))
        }
        let point = try middle(of: app.buttons["Wait"].firstMatch)
        try await askIn(Self.upper)
        try inTheInbox(Self.upper)
        try press(point)
        for _ in 0..<40 {
            if let got = try await host.decision(run) {
                guard got.values.contains("Wait") else { throw Failure("a press where Wait stood answered \(got)") }
                try await host.reset(Self.upper)
                return
            }
            try await Task.sleep(for: .milliseconds(250))
        }
        throw Failure("a press where Wait stood answered nothing")
    }

    /// In a session the card hangs on the message box, and what's queued stands in the box: the answers move,
    /// and one that has just come under the finger takes no tap.
    func testAnAnswerThatHasJustMovedTakesNoTap() async throws {
        app.launchArguments += ["-AHAnswerMoment", "6"]
        try launch(touch: true)
        try await ask("/rotate")
        try open()
        let yes = answer("Yes"), always = answer("Yes, and don"), id = try await host.uid(Self.session)
        let stood = try middle(of: yes)
        // Where one message in the queue puts "don't ask again".
        try await host.send(Self.session, ["Later: check the audit log"])
        try await moved(yes, from: stood)
        let point = try middle(of: always)
        try await host.emptyQueue(id)
        try await moved(always, from: point)
        try await Task.sleep(for: .seconds(8))
        try await host.send(Self.session, ["Later: check the audit log"])
        try await moved(yes, from: stood)
        guard always.frame.contains(point) else { throw Failure("don't ask again is at \(always.frame), not at \(point)") }
        try press(point)
        try await Task.sleep(for: .seconds(1))
        guard try await host.isWaiting(Self.session) else { throw Failure("it answered, with an answer that had just come there") }
        try await host.emptyQueue(id)
        // Where it has stood, it's an answer like any other.
        try await Task.sleep(for: .seconds(9))
        try press(try middle(of: yes))
        try await answered("Yes, once it stood", .once)
    }

    private func askIn(_ session: String) async throws {
        // The one left waiting by a test that failed says nothing of this one.
        try await host.reset(session)
        guard try await host.waits(session, false) else { throw Failure("\(session) still waits before the test") }
        others.insert(session)
        try await host.send(session, ["/rotate"])
        guard try await host.waits(session, true) else { throw Failure("\(session) asked nothing") }
    }

    /// A session's request in the Inbox, its card's title or its row. Not the sidebar's row beside it on an
    /// iPad, which opens the session and stays when the request ends.
    private func card(_ session: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@ AND NOT identifier BEGINSWITH 'session:'", session)).firstMatch
    }

    private func inTheInbox(_ session: String) throws {
        guard card(session).waitForExistence(timeout: 15) else { throw Failure("\(session) isn't in the Inbox") }
        // Wherever it goes in, it's there by now.
        usleep(1_500_000)
    }

    /// Where a finger would go for it, once it has stood a moment.
    private func middle(of element: XCUIElement) throws -> CGPoint {
        guard element.waitForExistence(timeout: 15) else { throw Failure("not on screen: \(element)") }
        var frame = element.frame
        for _ in 0..<10 {
            usleep(500_000)
            if element.frame == frame { break }
            frame = element.frame
        }
        return CGPoint(x: frame.midX, y: frame.midY)
    }

    private func moved(_ element: XCUIElement, from point: CGPoint) async throws {
        for _ in 0..<50 {
            if !element.frame.contains(point) { return }
            try await Task.sleep(for: .milliseconds(200))
        }
        throw Failure("nothing moved: \(element) at \(element.frame)")
    }

    /// The point, not the answer: a finger doesn't follow what moves.
    private func press(_ point: CGPoint) throws {
        app.windows.firstMatch.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: point.x, dy: point.y)).tap()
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

    /// What the demo's agent does with each answer, as its terminal says it.
    private enum Got: Equatable {
        case once, always, declined, questions(String, String)

        /// Read off its terminal, after the last request's rows: what's above them is an earlier
        /// answer's. Nil: none yet.
        init?(_ terminal: String) {
            let last = ["No, and tell Claude what to do differently (esc)", "2. Cancel"].compactMap { terminal.range(of: $0, options: .backwards)?.upperBound }.max()
            let screen = terminal[(last ?? terminal.startIndex)...]
            if screen.contains("Declined. Tell me what to do instead.") {
                self = .declined
            } else if screen.contains("Rotated:") || screen.contains("Revoked:") {
                self = screen.contains("won’t ask again") ? .always : .once
            } else if let line = screen.split(separator: "\n").first(where: { $0.contains("Sessions: ") }), let audit = line.range(of: " · Audit: "), let sessions = line.range(of: "Sessions: ") {
                self = .questions(String(line[sessions.upperBound..<audit.lowerBound]), line[audit.upperBound...].trimmingCharacters(in: .whitespaces))
            } else {
                return nil
            }
        }
    }

    private func answered(_ what: String, _ expected: Got, in session: String = AnswerUITests.session) async throws {
        guard try await host.waits(session, false) else { throw Failure("\(what): the agent still waits") }
        var screen = ""
        for _ in 0..<20 {
            screen = try await host.screen(session)
            if let got = Got(screen) {
                guard got == expected else { throw Failure("\(what): the agent got \(got), not \(expected)") }
                return
            }
            try await Task.sleep(for: .milliseconds(250))
        }
        throw Failure("\(what): the agent says nothing of an answer:\n\(screen)")
    }

    /// An answer on a card, by how its words begin (a number may stand before them). Whole words: "No" isn't the
    /// "Notes" over an Inbox narrowed to a Space.
    private func answer(_ words: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label MATCHES %@", "([0-9][., ]+)?\(words)\\b[\\s\\S]*")).firstMatch
    }

    private func tap(_ element: XCUIElement) throws {
        guard element.waitForExistence(timeout: 10) else { throw Failure("not on screen: \(element)") }
        // A card that has just come up takes no tap for a moment.
        let settled = Date(timeIntervalSinceNow: 1)
        while !element.isHittable, Date() < settled { usleep(100_000) }
        for _ in 0..<4 where !element.isHittable { app.swipeUp() }
        guard element.isHittable else { throw Failure("out of reach: \(element)") }
        element.tap()
    }

    /// The session's request in the Inbox: its card's title, or its row.
    private var request: XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", Self.session)).firstMatch
    }

    private func open() throws {
        let row = app.descendants(matching: .any).matching(identifier: "session:\(Self.session)").firstMatch
        // A quiet one's row may be further down, where the list hasn't made it yet.
        if !request.waitForExistence(timeout: 5) { app.reach(row) }
        if row.exists {
            app.reach(row)
            try tap(row)
        } else {
            // One that waits on you is in the Inbox under "Needs you". As the open request, its title
            // opens it; as a row under another one, the first tap opens its card.
            try tap(request)
            if !app.textViews["composer"].waitForExistence(timeout: 5) { try tap(request) }
        }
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
