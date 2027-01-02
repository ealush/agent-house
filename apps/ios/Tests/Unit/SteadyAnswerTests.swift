#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

// What a finger or a click meets where an answer is: `UIWindow.hitTest`, as UIKit asks it when one comes down.

private struct NoHost: HTTPTransport {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) { throw URLError(.notConnectedToInternet) }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.notConnectedToInternet) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

/// A finger that came down then, whenever it's asked about.
private final class Finger: UIEvent {
    let at: TimeInterval
    init(at: TimeInterval) { self.at = at; super.init() }
    override var type: UIEvent.EventType { .touches }
    override var timestamp: TimeInterval { at }
}

/// One answer, `top` down the window; moved by setting it.
@MainActor
private final class Page {
    let window: UIWindow
    private let host: UIHostingController<AnyView>

    /// `list`: it's on the card "a", which stands over a list.
    init?(top: CGFloat, over list: RowMoves? = nil) {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return nil }
        window = UIWindow(windowScene: scene)
        // Above the app's own overlay window (normal + 1): its toasts and nudges stand at the
        // bottom of the screen, where this page's answer may be, and they are not this test's cover.
        // A test that puts a cover over the answer puts its window one above this one.
        window.windowLevel = .normal + 10
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 700)
        host = UIHostingController(rootView: AnyView(Self.answer(top).environment(\.rowMoves, list).environment(\.overList, list == nil ? nil : "a")))
        host.safeAreaRegions = []
        window.rootViewController = host
        window.makeKeyAndVisible()
        window.layoutIfNeeded()
    }

    private static func answer(_ top: CGFloat) -> AnyView {
        AnyView(VStack {
            Button("Yes") {}.answer().padding(.top, top)
            Spacer()
        }.frame(width: 390, height: 700))
    }

    func move(to top: CGFloat) {
        host.rootView = Self.answer(top)
        window.layoutIfNeeded()
    }

    func wait(_ seconds: TimeInterval) { RunLoop.main.run(until: Date(timeIntervalSinceNow: seconds)) }

    /// Whether a finger there would reach the answer; nil where it would meet something else. `came`: when it came
    /// down, now if nil.
    func takes(_ y: CGFloat, came: TimeInterval? = nil) -> Bool? {
        let point = CGPoint(x: 195, y: y)
        guard let hit = window.hitTest(point, with: came.map { Finger(at: $0) }) else { return nil }
        if hit is SteadyGroundView { return false }
        // The page gives itself for its button and for its empty room alike: only the answer's own room is the answer.
        guard let ground, ground.bounds.contains(ground.convert(point, from: window)) else { return nil }
        return hit.isDescendant(of: host.view) ? true : nil
    }

    /// What lies over the answer and may hold a press.
    var ground: SteadyGroundView? { Self.ground(in: host.view) }

    /// Whether the answer holds a finger in its middle, asked itself; `came`: when that came down, now if nil.
    /// Nil: nothing there to ask.
    func holds(came: TimeInterval? = nil) -> Bool? {
        guard let ground else { return nil }
        return ground.hitTest(CGPoint(x: ground.bounds.midX, y: ground.bounds.midY), with: came.map { Finger(at: $0) }) != nil
    }

    /// Out of the window and back to where it was, as a page is when what holds it changes.
    func takeOutAndPutBack() throws {
        let view = try #require(host.view), holder = try #require(view.superview)
        view.removeFromSuperview()
        holder.addSubview(view)
        window.layoutIfNeeded()
    }

    private static func ground(in view: UIView) -> SteadyGroundView? {
        (view as? SteadyGroundView) ?? view.subviews.lazy.compactMap(ground).first
    }

    /// What lies over the answer now, for saying so when it takes no tap.
    var coverFrames: [CGRect] {
        guard let ground else { return [] }
        return AnswerWatch.shared.covers(of: ground, in: window) { $0.convert($0.bounds, to: $1) }
    }

    func close() { window.isHidden = true }
}

// Serialized: every test here shares `AnswerWatch` and the one window scene, and spins the
// run loop while it waits. In parallel, another test's toast or sheet lies over this one's
// answer at the same place, and the answer rightly takes no tap for a moment that isn't its own.
@Suite(.serialized) @MainActor struct SteadyAnswerTests {
@Test func anAnswerTakesTheFingerWhereItHasStood() throws {
    let page = try #require(Page(top: 300))
    defer { page.close() }
    #expect(page.takes(320) == false, "it has only just come")
    page.wait(0.8)
    #expect(page.takes(320) == true)
    // Nothing looked meanwhile, and nothing had to.
    page.wait(1.5)
    #expect(page.takes(320) == true)
    page.move(to: 372)
    #expect(page.takes(392) == false, "it has just moved here")
    page.wait(0.8)
    #expect(page.takes(392) == true)
}

/// The app is busy as the finger comes down, and hears of it when the answer has long stood there.
@Test func aFingerIsJudgedByWhenItCameDown() throws {
    let page = try #require(Page(top: 300))
    defer { page.close() }
    page.wait(1)
    page.move(to: 372)
    let moved = CACurrentMediaTime()
    page.wait(0.05)
    Thread.sleep(forTimeInterval: 0.8)
    #expect(page.takes(392, came: moved + 0.05) == false, "it had just moved here")
    #expect(page.takes(392) == true, "it has stood here since")
}

/// A card that has just come in over a list stands where a row was, and the finger was going for that.
@Test func anAnswerOfACardThatHasJustComeOverAListRestsAsLongAsItsRows() throws {
    let list = RowMoves()
    list.stands([])
    let page = try #require(Page(top: 300, over: list))
    defer { page.close() }
    let came = CACurrentMediaTime()
    list.stands(["a"], now: came)
    page.wait(1.2)
    for after in [0.45, 0.6, 0.74] { #expect(page.takes(320, came: came + after) == false, "\(after) s after it came") }
    #expect(page.takes(320, came: came + 1) == true)
    // Another one comes in over it: this one has long been read.
    list.stands(["b", "a"])
    #expect(page.takes(320) == true)
}

/// And a card, which holds every tap for its first moment.
@Test func aCardJudgesAFingerByWhenItCameDown() throws {
    let card = SettlingGroundView(frame: CGRect(x: 0, y: 0, width: 300, height: 200)), middle = CGPoint(x: 150, y: 100)
    func holds(_ came: TimeInterval) -> Bool { card.hitTest(middle, with: Finger(at: came)) != nil }
    card.asks("a")
    #expect(holds(CACurrentMediaTime()), "it isn't drawn yet")
    let asked = CACurrentMediaTime()
    // It counts as drawn once the run loop is about to rest, which it may not come to in one short turn when UIKit has work:
    // till it takes a finger.
    let long = Date(timeIntervalSinceNow: 10)
    repeat { RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05)) } while holds(CACurrentMediaTime()) && Date() < long
    let drawn = CACurrentMediaTime()
    Thread.sleep(forTimeInterval: SettlingGroundView.moment + 0.3)
    #expect(holds(asked + 0.01), "it had only just come")
    #expect(!holds(drawn + SettlingGroundView.moment), "it had stood, and is only asked late")
    card.asks("b")
    #expect(holds(CACurrentMediaTime()), "another request")
}

/// A toast stands over an answer and goes by itself, as the finger comes down: the app's own toasts, in their own window.
@Test func anAnswerAToastHasJustLeftTakesNoTap() throws {
    // Other suites in this test host open the software keyboard. Its screen frame is a cover
    // in AnswerWatch even above the app's windows: y=650 was under it before any toast came.
    // Put both the answer and the real toast above it, without dismissing another test's keyboard.
    let page = try #require(Page(top: 300)), point = CGPoint(x: 195, y: 320)
    let scene = SceneModel(sceneID: "steady", app: AppModel(services: AppServices(
        database: try AppDatabase(directory: testFolder.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(), transport: NoHost(), device: DeviceDescriptor(name: "Test", client: "test"), allowLoopback: true)))
    let over = UIWindow(windowScene: try #require(page.window.windowScene))
    over.frame = page.window.frame
    let targets = OverlayTargets()
    let toasts = UIHostingController(rootView: ToastStack(scene: scene, targets: targets)
        .frame(width: 390)
        .padding(.top, 300)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading))
    toasts.safeAreaRegions = []
    toasts.view.backgroundColor = .clear
    over.rootViewController = toasts
    over.windowLevel = page.window.windowLevel + 1
    over.isHidden = false
    defer { over.isHidden = true; page.close() }
    // Till it takes a finger: a slow machine, or a cover just gone, may take longer than a moment.
    for _ in 0..<100 where page.takes(point.y) != true { page.wait(0.05) }
    #expect(page.takes(point.y) == true, "covers: \(page.coverFrames)")
    scene.toast("Sent to the agent, and it took it from there", duration: 60)
    page.wait(1.5)
    let up = try #require(scene.toasts.first)
    try #require(targets.contains(point), "the toast must take touches over the answer")
    try #require(page.coverFrames.contains { $0.contains(point) }, "the toast must cover the tested point: \(page.coverFrames)")
    #expect(page.takes(point.y) == false, "the toast is over the answer")
    scene.dismissToast(up.id)
    // A slow machine may take longer over this than an answer's moment: the finger came down as the toast went.
    let gone = CACurrentMediaTime()
    page.wait(0.1)
    #expect(page.takes(point.y, came: gone) == false, "the toast was there a moment ago")
    for _ in 0..<100 where page.takes(point.y) != true { page.wait(0.05) }
    #expect(page.takes(point.y) == true, "covers: \(page.coverFrames)")
    #expect(!targets.contains(point), "the toast no longer takes the touch")
}

/// So does what a page presents: a sheet or a dialog that closes by itself. It sleeps instead of running the
/// run loop: UIKit ends a presentation on the main queue, which waits for this test else, and the sheet never closed.
@Test func anAnswerASheetHasJustLeftTakesNoTap() async throws {
    let page = try #require(Page(top: 300))
    defer { page.close() }
    let root = try #require(page.window.rootViewController)
    try await Task.sleep(for: .seconds(1))
    #expect(page.takes(320) == true)
    // Another test may hold the main thread just as it goes; then nobody can say what a finger met, and it's asked again.
    for _ in 0..<10 {
        root.present(UIViewController(), animated: false)
        try await Task.sleep(for: .seconds(1))
        #expect(page.takes(320) != true, "the sheet is over it")
        root.dismiss(animated: false)
        var seen = CACurrentMediaTime()
        while root.presentedViewController != nil {
            seen = CACurrentMediaTime()
            try await Task.sleep(for: .milliseconds(10))
        }
        let met = page.takes(320)
        guard CACurrentMediaTime() - seen < 0.3 else { continue }
        #expect(met != true, "the sheet was over it a moment ago")
        try await Task.sleep(for: .seconds(1))
        #expect(page.takes(320) == true)
        return
    }
    Issue.record("never seen just after the sheet had gone")
}

/// And a menu, which isn't presented as a sheet is.
@Test(.enabled(if: !MacCheck.on)) func anAnswerAMenuHasJustLeftTakesNoTap() throws {
    let page = try #require(Page(top: 300))
    defer { page.close() }
    let button = UIButton(type: .system)
    button.frame = CGRect(x: 20, y: 500, width: 120, height: 44)
    button.setTitle("More", for: .normal)
    button.menu = UIMenu(children: (1...3).map { number in UIAction(title: "Item \(number)") { _ in } })
    button.showsMenuAsPrimaryAction = true
    page.window.rootViewController?.view.addSubview(button)
    page.wait(1)
    #expect(page.takes(320) == true)
    button.performPrimaryAction()
    page.wait(1.5)
    #expect(page.window.subviews.count > 1, "it's open")
    #expect(page.takes(320) != true, "the menu is over it")
    button.contextMenuInteraction?.dismissMenu()
    let gone = CACurrentMediaTime()
    page.wait(0.1)
    #expect(page.takes(320, came: gone) != true, "the menu was over it a moment ago")
    page.wait(1.5)
    #expect(page.takes(320) == true)
}

/// An Inbox stands open all day: with nothing moving, nothing looks.
@Test func atRestNothingLooks() throws {
    let page = try #require(Page(top: 300))
    defer { page.close() }
    page.wait(1.5)
    var following = 0
    for _ in 0..<20 {
        page.wait(0.05)
        if AnswerWatch.shared.isFollowing { following += 1 }
    }
    #expect(following == 0)
}

/// Core Animation moves it without waking the app: it has stood where it came to rest, not since the finger came.
@Test func anAnswerThatSlidIntoPlaceTakesTheFirstTap() throws {
    let page = try #require(Page(top: 300))
    defer { page.close() }
    page.wait(1)
    let view = try #require(page.window.rootViewController?.view)
    let set = CACurrentMediaTime()
    UIView.animate(withDuration: 1) { view.transform = CGAffineTransform(translationX: 0, y: 120) }
    page.wait(2.5)
    // Asked itself: on iOS 26 a hit test without a finger's own event passes it by while UIKit moves the page. A finger
    // meets it there too, and it held each one that came on the way.
    #expect(page.holds(came: set + 0.5) == true, "on its way")
    #expect(page.holds() == false)
    #expect(page.takes(440) == true)
}

/// The page went out of the window and came back to the same place, with nothing moving: the answer stands there, and
/// its first tap counts. It was swallowed however long it had stood, as nobody had looked.
@Test func anAnswerPutBackWhereItWasTakesTheFirstTap() throws {
    let page = try #require(Page(top: 300))
    defer { page.close() }
    page.wait(1.5)
    #expect(page.holds() == false)
    try page.takeOutAndPutBack()
    let back = CACurrentMediaTime()
    page.wait(1)
    #expect(page.holds(came: back) == true, "it had only just come back")
    #expect(page.holds() == false, "it has stood there since")
}

/// Its slide starts later than anyone looks for: where it comes to rest is seen all the same.
@Test func anAnswerWhoseSlideWaitsTakesTheFirstTapOnceItStands() throws {
    let page = try #require(Page(top: 300))
    defer { page.close() }
    page.wait(1.5)
    let view = try #require(page.window.rootViewController?.view), set = CACurrentMediaTime()
    UIView.animate(withDuration: 0.3, delay: 1) { view.transform = CGAffineTransform(translationX: 0, y: 120) }
    page.wait(2.5)
    #expect(page.holds(came: set + 1.4) == true, "it had only just come to rest")
    #expect(page.holds() == false, "it has stood there since")
}

/// A pointer passing over it, or a wheel, isn't a press; whatever else asks is judged, a Mac's click too.
@Test func onlyAPressIsHeld() throws {
    final class Event: UIEvent {
        let kind: UIEvent.EventType
        init(_ kind: UIEvent.EventType) { self.kind = kind; super.init() }
        override var type: UIEvent.EventType { kind }
    }
    let page = try #require(Page(top: 300))
    defer { page.close() }
    let ground = try #require(page.ground)
    // Asked itself: SwiftUI has a say of its own in what a pointer meets.
    func holds(_ event: UIEvent?) -> Bool { ground.hitTest(CGPoint(x: ground.bounds.midX, y: ground.bounds.midY), with: event) != nil }
    #expect(holds(Event(.touches)) && holds(nil), "it has only just come")
    #expect(!holds(Event(.hover)) && !holds(Event(.scroll)))
    page.wait(0.8)
    #expect(!holds(Event(.touches)) && !holds(nil))
}
}
#endif
