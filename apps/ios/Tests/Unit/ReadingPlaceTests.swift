#if !SWIFT_PACKAGE && canImport(UIKit)
import Foundation
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

// Leaving a conversation and coming back opens it where you were, in the middle of a long message too.

private final class QuietHost: HTTPTransport, @unchecked Sendable {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        (Data("{}".utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.unsupportedURL) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

private func said(_ seq: Int, paragraphs: Int) -> FeedBlock {
    let text = (1...paragraphs).map { "Paragraph \($0) of message \(seq), long enough to take a line or two on any screen it is read on." }.joined(separator: "\n\n")
    return .agent(key: "m\(seq)", seq: seq, at: 0, items: [.part(key: "m\(seq).0", part: .text(text))])
}

/// A conversation in a window, no host behind it.
@MainActor
struct Reader {
    let session: SessionModel
    let scene: SceneModel
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 800))
    let blocks: [FeedBlock]

    init(_ blocks: [FeedBlock]) throws {
        let host = QuietHost()
        let device = DeviceDescriptor(name: "iPad", client: "c")
        let api = APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: device)
        session = SessionModel(key: "s", hub: HubStore(api: api), outbox: Outbox(), surface: .gui)
        scene = SceneModel(sceneID: "reading", app: AppModel(services: AppServices(
            database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
            vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(), transport: host, device: device, allowLoopback: true
        )))
        self.blocks = blocks
    }

    /// The conversation opened, its rows drawn and measured. `first`: what came before the rest;
    /// `news`: what was said since it was last open.
    func open(first: [FeedBlock]? = nil, news: [FeedBlock] = []) async throws -> TranscriptController {
        let controller = TranscriptController(session: session, scene: scene, scroll: TranscriptScroll())
        window.rootViewController = controller
        window.isHidden = false
        controller.setInsets(top: 60, bottom: 80)
        if let first {
            controller.update(TranscriptContent(blocks: first))
            try await settle()
        }
        controller.update(TranscriptContent(blocks: blocks + news))
        try await settle()
        return controller
    }

    func settle() async throws {
        for _ in 0..<10 {
            window.layoutIfNeeded()
            try await Task.sleep(for: .milliseconds(50))
        }
    }

    func view(_ controller: TranscriptController) throws -> UICollectionView {
        try #require(controller.view.subviews.compactMap { $0 as? UICollectionView }.first)
    }

    /// Up from the end by `distance`, as a finger leaves it.
    func readBack(_ controller: TranscriptController, by distance: CGFloat) async throws {
        let list = try view(controller)
        // In steps, as a scroll goes: every row on the way is drawn.
        for _ in 0..<10 {
            list.contentOffset.y -= distance / 10
            controller.scrollViewDidEndDecelerating(list)
            try await settle()
        }
    }

    /// Where the view is in the message in the middle of it: the message, and how far into it.
    func place(_ controller: TranscriptController) throws -> (path: IndexPath, into: CGFloat) {
        let list = try view(controller)
        let middle = CGPoint(x: list.bounds.midX, y: list.bounds.midY)
        let path = try #require(list.indexPathForItem(at: middle))
        return (path, middle.y - (try #require(list.layoutAttributesForItem(at: path))).frame.minY)
    }
}

enum Since: CaseIterable, Sendable {
    /// The conversation as it was; its end in first, the rest after; with a message more.
    case nothing, endFirst, aMessage
}

@MainActor
@Test(arguments: Since.allCases)
func aConversationOpensAgainWhereYouWereInALongMessage(_ since: Since) async throws {
    // Forty paragraphs, then enough after them that the long one isn't drawn at the end.
    let reader = try Reader([said(1, paragraphs: 2), said(2, paragraphs: 40)] + (3...22).map { said($0, paragraphs: 2) })
    let first = try await reader.open()
    let list = try reader.view(first)
    let after = try #require(list.layoutAttributesForItem(at: IndexPath(item: 2, section: 0))).frame.minY
    try await reader.readBack(first, by: list.contentOffset.y - after + 1500)
    let left = try reader.place(first)
    #expect(left.path.item == 1 && left.into > 400, "not in the middle of the long message: \(left)")

    let back = try await reader.open(first: since == .endFirst ? Array(reader.blocks.suffix(4)) : nil, news: since == .aMessage ? [said(23, paragraphs: 6)] : [])
    let found = try reader.place(back)
    #expect(found.path == left.path)
    #expect(abs(found.into - left.into) < 3, "left \(left.into) into it, back at \(found.into)")
}

@MainActor
@Test(arguments: [false, true])
func aConversationLeftAtItsEndOpensAtItsEnd(_ news: Bool) async throws {
    let reader = try Reader([said(1, paragraphs: 40), said(2, paragraphs: 2)])
    let first = try await reader.open()
    // Up a little and back down, as one looks for something.
    try await reader.readBack(first, by: 600)
    try await reader.readBack(first, by: -900)
    let list = try reader.view(try await reader.open(news: news ? [said(3, paragraphs: 30)] : []))
    #expect(abs(list.contentOffset.y - (list.contentSize.height + list.contentInset.bottom - list.bounds.height)) < 1)
}
#endif
