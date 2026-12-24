#if !SWIFT_PACKAGE && canImport(UIKit) && !targetEnvironment(macCatalyst)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

/// A host whose stream says what the test gives it, when it gives it.
private final class SayingHost: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var out: AsyncThrowingStream<Data, any Error>.Continuation?
    private var waiting: [Data] = []

    func say(_ state: String) {
        let data = Data("event: state\ndata: \(state)\n\n".utf8)
        lock.withLock { if let out { out.yield(data) } else { waiting.append(data) } }
    }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        (Data("{}".utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) {
        let (stream, out) = AsyncThrowingStream<Data, any Error>.makeStream()
        lock.withLock { self.out = out; waiting.forEach { out.yield($0) }; waiting = [] }
        return (HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "text/event-stream"])!, stream)
    }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

private struct Row {
    var uid: String, status = "busy", queued = 0, chief: String? = nil, leads = false
    var json: String {
        let ask = status == "waiting" ? #","askId":"a-\#(uid)","answerable":false,"ask":{"kind":"choice","text":"Which color?","options":[{"key":"1","label":"Red"},{"key":"2","label":"Blue"}]}"# : ""
        let team = leads ? #","supervision":{"role":"chief"}"# : chief.map { #","supervision":{"role":"worker","managedBy":"\#($0)"}"# } ?? ""
        return #"{"id":"@\#(uid)","uid":"\#(uid)","name":"\#(uid)","title":"\#(uid)","statusSource":"hook","project":"app","projectPath":"~/app","status":"\#(status)","activity":\#(1_798_000_000 + uid.count),"agent":"claude","feed":"claude","queued":\#(queued)\#(ask)\#(team)}"#
    }
}

private func state(_ rows: [Row]) -> String {
    #"{"api":28,"hostname":"box","windows":[\#(rows.map(\.json).joined(separator: ","))],"history":[],"presets":[],"features":{"supervision":1}}"#
}

/// Every group's card lies exactly under its rows: on the screen, not only in the layout.
@MainActor private func faults(_ window: UIWindow, _ what: String) throws -> [String] {
    func find(_ view: UIView) -> UICollectionView? { view as? UICollectionView ?? view.subviews.lazy.compactMap(find).first }
    func marks(_ view: UIView) -> [CardMarkView] { (view as? CardMarkView).map { [$0] } ?? view.subviews.flatMap(marks) }
    func now(_ view: UIView) -> CGRect { (view.layer.presentation() ?? view.layer).frame }
    let list = try #require(find(window))
    var rows: [CardName: CGRect] = [:]
    for cell in list.visibleCells { for mark in marks(cell) { rows[mark.place.card] = rows[mark.place.card]?.union(now(cell)) ?? now(cell) } }
    let grounds = list.subviews.compactMap { $0 as? CardGrounds }.flatMap(\.subviews).filter { !$0.isHidden && $0.layer.opacity > 0 && $0.frame.height > 0 }
    return rows.sorted { $0.value.minY < $1.value.minY }.filter { row in !grounds.contains { abs(now($0).minY - row.value.minY) < 1 && now($0).maxY > row.value.maxY - 1 } }.map { name, rect in
        "\(what): \(name.group) rows \(rect.minY)...\(rect.maxY); cards " + grounds.map { ground in
            let moves = (ground.layer.animationKeys() ?? []).compactMap { key in ground.layer.animation(forKey: key).map { "\(key) begin \($0.beginTime) lasts \($0.duration) goes \($0.isRemovedOnCompletion) \($0)" } }
            return "model \(ground.frame.minY)...\(ground.frame.maxY) shown \(now(ground).minY)...\(now(ground).maxY) \(moves)"
        }.joined(separator: " | ")
    }
}

@Suite(.serialized, .enabled(if: !MacCheck.on)) @MainActor struct InboxRestTests {
    @Test func cardsLieUnderTheirRowsAfterTheHostAnswers() async throws {
        let host = SayingHost(), device = DeviceDescriptor(name: "phone", client: "c")
        let api = APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: device)
        let hub = HubStore(api: api)
        let scene = SceneModel(sceneID: "rest", app: AppModel(services: AppServices(
            database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
            vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(), transport: host, device: device, allowLoopback: true)))
        scene.narrow = true
        func team(_ status: String) -> [Row] { [Row(uid: "chief", status: status, queued: 2, leads: true)] + ["h", "e"].map { Row(uid: "worker \($0)", status: "idle", chief: "chief") } }
        func work(_ names: [String]) -> [Row] { names.map { Row(uid: $0) } }
        let quiet = [Row(uid: "design", status: "idle")]
        let cached = try JSONDecoder().decode(HubStateDTO.self, from: Data(state(team("idle") + work(["d", "f", "g"]) + quiet).utf8))
        hub.useCache(HubStore.StateCache(load: { cached }, store: { _ in }))

        let windows = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: windows)
        window.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
        window.rootViewController = UIHostingController(rootView: NavigationStack { InboxView(scene: scene, hub: hub, search: SearchModel(api: api)) })
        window.isHidden = false
        defer { window.isHidden = true; hub.stop() }
        try await Task.sleep(for: .milliseconds(700))
        var bad = try faults(window, "last time's")
        hub.start()
        try await Task.sleep(for: .milliseconds(400))
        let steps: [(String, [Row])] = [
            ("live", team("idle") + work(["d", "f", "g"]) + quiet), ("the chief works", team("busy") + work(["d", "f", "g"]) + quiet),
            ("more", team("idle") + work(["d", "f", "g", "vest"]) + quiet), ("asked", [Row(uid: "type", status: "waiting"), Row(uid: "review", status: "waiting")] + team("idle") + work(["d", "f"]) + quiet),
            ("answered", team("idle") + work(["d", "f", "g", "type", "review"]) + quiet), ("fewer", work(["d"]) + quiet),
        ]
        for (name, rows) in steps {
            host.say(state(rows))
            try await Task.sleep(for: .milliseconds(800))
            bad += try faults(window, name)
        }
        #expect(hub.phase == .live)
        // As on a busy House: the next change comes before the last has arrived.
        for step in 0..<40 {
            let rows = (0..<14).filter { ($0 + step) % 5 != 0 }.map { Row(uid: "s\($0)", status: ($0 * 7 + step) % 4 == 0 ? "idle" : "busy", queued: ($0 + step) % 9 == 0 ? 2 : 0) }
            host.say(state((step % 11 == 0 ? [Row(uid: "type", status: "waiting")] : []) + team(step % 3 == 0 ? "busy" : "idle") + rows))
            if step % 7 == 0 { withAnimation(.snappy(duration: 0.2)) { scene.app.preferences.inboxGrouping = step % 14 == 0 ? .project : .status } }
            try await Task.sleep(for: .milliseconds(150))
        }
        try await Task.sleep(for: .milliseconds(2000))
        bad += try faults(window, "after a busy time")
        #expect(bad.isEmpty, "\(bad.joined(separator: "\n"))")
    }
}
#endif
