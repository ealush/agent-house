#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

// The rule's own times are in YourAnswersTests. Here: the cards that are really drawn tell their door which request they
// show, so the one that follows your answer is held for its second there too (`YourAnswers`).

private struct NoHost: HTTPTransport {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) { throw URLError(.notConnectedToInternet) }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.unsupportedURL) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

private enum Where: CaseIterable, Sendable { case inbox, conversation, terminal, question }

@MainActor
@Observable
private final class Shown {
    var id = "a1"
}

private struct Page: View {
    let shown: Shown
    let place: Where
    let hub: HubStore

    private func row(_ id: String) -> SessionRow {
        let json = #"{"id":"%1","uid":"u1","name":"u1","title":"Rotate API keys","statusSource":"screen","project":"app","projectPath":"/app","status":"waiting","command":"node","agent":"claude","answerable":true,"activity":1,"askId":"\#(id)","ask":{"kind":"command","text":"Run it?"}}"#
        return SessionRow(key: "u1", host: "box", isLocal: true, dto: try! JSONDecoder().decode(SessionDTO.self, from: Data(json.utf8)))
    }

    var body: some View {
        VStack(spacing: 0) {
            if place == .question {
                let asked = JobsStateDTO.Waiting(id: "jb", name: "Keys", runId: shown.id, title: "Which?", body: "", options: ["One", "Two"], from: RaisedBy(uid: "u1", title: "Rotate API keys"))
                JobDecisionCard(decision: asked, model: hub.decisions)
            } else {
                AskPanelView(target: AskTarget(row: row(shown.id), hub: hub) { _, _ in }, compact: place == .inbox, room: place == .terminal ? 400 : nil)
            }
            Spacer(minLength: 0)
        }
        .padding(20)
    }
}

@MainActor
private func grounds(in view: UIView) -> [SettlingGroundView] {
    (view as? SettlingGroundView).map { [$0] } ?? view.subviews.flatMap { grounds(in: $0) }
}

/// How long the card's next request holds a press, from when it's asked for. What's looked at is only when it lets go: a
/// busy machine makes that later, never sooner.
@MainActor
@Test(arguments: Where.allCases, [true, false])
private func theCardHoldsWhatFollowsYourAnswer(_ place: Where, _ yours: Bool) async throws {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let hub = HubStore(api: APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: NoHost(), credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "phone", client: "c")))
    let shown = Shown(), window = UIWindow(windowScene: scene)
    window.frame = CGRect(x: 0, y: 0, width: 390, height: 600)
    window.rootViewController = UIHostingController(rootView: Page(shown: shown, place: place, hub: hub))
    window.isHidden = false
    defer { window.isHidden = true }
    func held() throws -> Bool {
        window.layoutIfNeeded()
        let ground = try #require(grounds(in: window).first)
        return ground.hitTest(CGPoint(x: ground.bounds.midX, y: ground.bounds.midY), with: nil) != nil
    }
    func letsGo() async throws -> TimeInterval {
        let from = CACurrentMediaTime()
        while try held() {
            try #require(CACurrentMediaTime() - from < 20, "it's held for good")
            try await Task.sleep(for: .milliseconds(20))
        }
        return CACurrentMediaTime() - from
    }
    #expect(try await letsGo() >= AnswerDoor.usual)

    if yours { hub.yours.answered(SessionAsk(session: "u1", name: "a1")) }
    let from = CACurrentMediaTime()
    shown.id = "a2"
    // Until the card has heard of it, it's still the first one's.
    while try !held() {
        try #require(CACurrentMediaTime() - from < 20, "the next one is never held")
        try await Task.sleep(for: .milliseconds(5))
    }
    let took = try await letsGo()
    if yours { #expect(CACurrentMediaTime() - from >= YourAnswers.rest, "held for \(took) s") }
    #expect(!(try held()), "and then it's free")
}
#endif
