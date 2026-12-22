#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

// What agents ask you and tell you, drawn as the Inbox draws them, at a small phone's width.
// AH_CARD_SHOTS=<folder> (TEST_RUNNER_AH_CARD_SHOTS from xcodebuild) keeps the pictures.

private struct NoHost: HTTPTransport {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) { throw URLError(.notConnectedToInternet) }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { fatalError("not used") }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

@MainActor
private func draw(_ view: some View, _ name: String, width: CGFloat = 320) -> CGSize {
    let host = UIHostingController(rootView: view.padding(12).frame(width: width).environment(\.theme, Theme(palette: .light, followsSystem: false)))
    host.safeAreaRegions = []
    host.view.backgroundColor = .white
    let size = host.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude))
    let window = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first.map(UIWindow.init(windowScene:))
    window?.overrideUserInterfaceStyle = .light
    window?.frame = CGRect(origin: .zero, size: size)
    window?.rootViewController = host
    window?.makeKeyAndVisible()
    host.view.frame = CGRect(origin: .zero, size: size)
    host.view.layoutIfNeeded()
    if let folder = ProcessInfo.processInfo.environment["AH_CARD_SHOTS"] {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 2
        let image = UIGraphicsImageRenderer(size: size, format: format).image { _ in host.view.drawHierarchy(in: host.view.bounds, afterScreenUpdates: true) }
        try? image.pngData()?.write(to: URL(fileURLWithPath: folder).appendingPathComponent("\(name).png"))
    }
    window?.isHidden = true
    return size
}

@MainActor
private func card(options: [String]?, freeText: Bool?) throws -> JobDecisionCard {
    let model = JobsModel(api: APIClient(origin: try #require(URL(string: "https://hub.example.ts.net")), transport: NoHost(), credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "Test", client: "test")))
    var waiting = JobsStateDTO.Waiting(id: "jb-1", name: "Storage", runId: "jr-1", title: "Which database should the job queue use?", body: "Both pass the tests. I would take SQLite: one file, and nothing else to run.")
    waiting.options = options
    waiting.freeText = freeText
    waiting.from = RaisedBy(uid: "u-1", title: "Storage layer", agent: "claude")
    return JobDecisionCard(decision: waiting, model: model)
}

@Test @MainActor
func aQuestionShowsItsOptionsWholeAndAFieldForYourOwnWords() throws {
    let plain = draw(try card(options: nil, freeText: nil), "decision")
    let words = draw(try card(options: nil, freeText: true), "question-words")
    let short = draw(try card(options: ["Postgres", "SQLite"], freeText: true), "question")
    let long = draw(try card(options: ["Postgres", "Wait until the build is signed and notarized, then ask me again"], freeText: true), "question-long")
    #expect(words.height > plain.height, "the field stands over Dismiss")
    #expect(short.height > words.height + 60, "a button for each option")
    #expect(long.height > short.height, "a long option wraps instead of being cut off")
    #expect([plain, words, short, long].allSatisfy { $0.width <= 320 })
}
#endif
