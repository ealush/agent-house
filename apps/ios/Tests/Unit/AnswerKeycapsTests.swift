#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

// Approve and Deny show the keys that answer from anywhere in the window (⌃⌥↵, ⌃⌥⌫), when a
// keyboard is attached and the prompt is the focused session's (`AskKeyboard.answerHints`).

@MainActor
private func render(hints: (approve: Chord?, deny: Chord?)?) throws -> UIImage {
    let object: [String: Any] = ["id": "%1", "uid": "u1", "name": "u1", "title": "u1", "statusSource": "hook", "project": "app", "projectPath": "/app", "status": "waiting", "command": "node", "agent": "claude", "answerable": true]
    let row = SessionRow(key: "u1", host: "box", isLocal: true, dto: try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: object)))
    let hub = HubStore(api: APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: URLSessionTransport(), credentials: AccountCredentials(token: nil, onRejected: {}), device: DeviceDescriptor(name: "Mac", client: "c")))
    let view = ApproveDenyView(target: AskTarget(row: row, hub: hub) { _, _ in }, compact: false, onReply: nil, keys: AskKeyInput(), leave: {}, hints: hints)
        .padding(14)
        .frame(width: 420, height: 72)
        .environment(\.theme, Theme(palette: .light, followsSystem: false))
    let host = UIHostingController(rootView: view)
    let size = host.sizeThatFits(in: CGSize(width: 420, height: 400))
    host.view.frame = CGRect(origin: .zero, size: size)
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    window.overrideUserInterfaceStyle = .light
    window.frame = host.view.frame
    window.rootViewController = host
    window.makeKeyAndVisible()
    host.view.layoutIfNeeded()
    let format = UIGraphicsImageRendererFormat()
    format.scale = 2
    let image = UIGraphicsImageRenderer(size: size, format: format).image { _ in host.view.drawHierarchy(in: host.view.bounds, afterScreenUpdates: true) }
    window.isHidden = true
    return image
}

@Test @MainActor
func approveAndDenyShowTheirKeysWhenGivenThem() throws {
    let bindings = KeyBindings()
    let approve = try #require(bindings.hint("approve")), deny = try #require(bindings.hint("deny"))
    #expect(approve.formatted(mac: true).hasPrefix("⌃⌥") && deny.formatted(mac: true).hasPrefix("⌃⌥"))
    let plain = try render(hints: nil)
    let hinted = try render(hints: (approve, deny))
    #expect(plain.pngData() != hinted.pngData(), "the keycaps are drawn")
    // For the PR's pictures, when asked for.
    if let folder = ProcessInfo.processInfo.environment["AH_TEST_SHOTS"] {
        try plain.pngData()?.write(to: URL(fileURLWithPath: folder).appendingPathComponent("approve-deny-before.png"))
        try hinted.pngData()?.write(to: URL(fileURLWithPath: folder).appendingPathComponent("approve-deny-after.png"))
    }
}
#endif
