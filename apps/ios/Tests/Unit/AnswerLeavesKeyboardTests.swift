#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

// A press on an answer that's taken back (slid off, the other button) leaves the keyboard where it was, so
// the word typed next goes in the box and its space answers nobody. A button in a browser keeps the keyboard
// it was pressed with; here only the arrows put it on an answer.

/// A host that takes answers and counts them.
private final class CountingHost: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var taken = 0
    var answers: Int { lock.withLock { taken } }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        if request.url?.path.hasSuffix("/answer") == true { lock.withLock { taken += 1 } }
        return (Data("{}".utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.unsupportedURL) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

/// A session waiting for a yes to a command.
@MainActor
private func waiting(on host: CountingHost) throws -> AskTarget {
    let json = #"{"api":28,"hostname":"studio","windows":[{"id":"@1","uid":"s","name":"s","title":"Rotate API keys","statusSource":"hook","project":"app","projectPath":"~/app","status":"waiting","activity":1,"agent":"claude","feed":"claude","branch":"main","askId":"a1","answerable":true,"ask":{"kind":"command","text":"./keys/rotate.sh"}}],"history":[],"presets":[],"features":{}}"#
    let state = try JSONDecoder().decode(HubStateDTO.self, from: Data(json.utf8))
    let hub = HubStore(api: APIClient(origin: URL(string: "https://studio.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPad", client: "c")))
    hub.useCache(HubStore.StateCache(load: { state }, store: { _ in }))
    return AskTarget(row: try #require(hub.row("s")), hub: hub) { _, _ in }
}

/// `card` in a window, over a box with the caret in it.
@MainActor
private func shown(_ card: some View) async throws -> (window: UIWindow, card: UIView, box: UITextView) {
    let window = UIWindow(windowScene: try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first))
    window.frame = CGRect(x: 0, y: 0, width: 402, height: 600)
    let page = UIViewController(), host = UIHostingController(rootView: card.environment(\.theme, Theme(palette: .light, followsSystem: false)))
    let box = UITextView(frame: CGRect(x: 0, y: 500, width: 402, height: 60))
    page.addChild(host)
    host.view.frame = CGRect(x: 0, y: 0, width: 402, height: 500)
    page.view.addSubview(host.view)
    page.view.addSubview(box)
    host.didMove(toParent: page)
    window.rootViewController = page
    window.makeKeyAndVisible()
    try await Task.sleep(for: .milliseconds(300))
    try #require(box.becomeFirstResponder())
    return (window, host.view, box)
}

@MainActor
private func all(in view: UIView) -> [UIView] { [view] + view.subviews.flatMap { all(in: $0) } }

/// Space and Return choose the answer the arrows are on. Nothing else puts them on one.
@Test @MainActor
func spaceAndReturnAnswerOnlyWhereTheArrowsWent() async throws {
    let host = CountingHost(), keys = AskKeyInput()
    let (window, _, _) = try await shown(ApproveDenyView(target: try waiting(on: host), onReply: nil, keys: keys, leave: {}))
    defer { window.isHidden = true }
    try #require(keys.handle != nil, "the card takes keys")
    for _ in 0..<3 { keys.press(.choose) }
    try await Task.sleep(for: .milliseconds(200))
    #expect(host.answers == 0)
    keys.press(.right)
    keys.press(.choose)
    try await Task.sleep(for: .milliseconds(200))
    #expect(host.answers == 1, "and there they do")
}

/// The system's focus finds no answer to stop on, and the caret stays in the box.
@Test(arguments: [false, true]) @MainActor
func noAnswerTakesTheKeyboardFromTheBox(_ inbox: Bool) async throws {
    let (window, card, box) = try await shown(AskPanelView(target: try waiting(on: CountingHost()), compact: inbox))
    defer { window.isHidden = true }
    let views = all(in: card)
    try #require(views.count > 5, "the card is drawn")
    // The command can be selected, and so is a stop: it answers nothing.
    let stops = views.filter(\.canBecomeFocused).map { String(describing: type(of: $0)) }.filter { !$0.hasPrefix("TextSelection") }
    #expect(stops == [])
    #expect(box.isFirstResponder)
}
#endif
