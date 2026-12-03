#if !SWIFT_PACKAGE && canImport(UIKit)
import CoreTransferable
import Foundation
import Testing
import UIKit
import UniformTypeIdentifiers
@testable import AgentHubNative

// A session dragged out of the sidebar (`SessionDrag`): with a link, it's that link to whatever
// it's dropped on outside the app; inside, panes still read it by its own type, first.

private func provider(_ drag: SessionDrag) -> NSItemProvider {
    let provider = NSItemProvider()
    provider.register(drag)
    return provider
}

private func load<T: Transferable & Sendable>(_ type: T.Type, from provider: NSItemProvider) async throws -> T {
    try await withCheckedThrowingContinuation { done in
        _ = provider.loadTransferable(type: T.self) { done.resume(with: $0) }
    }
}

@Test func aSessionWithALinkIsAlsoThatLinkAsAURLAndAsText() async throws {
    let link = try #require(URL(string: "https://desk.tail1234.ts.net/#s/u1"))
    let dragged = provider(SessionDrag(key: "u1", link: link))
    let types = dragged.registeredContentTypes
    // The app's own type comes first: a pane's drop, the composer's and the Files panel's read it as before.
    #expect(types.first == .agentHubSession)
    #expect(types.contains(.url))
    #expect(types.contains(.plainText) || types.contains(.utf8PlainText))
    #expect(try await load(URL.self, from: dragged) == link)
    #expect(try await load(String.self, from: dragged) == link.absoluteString)
    // Inside the app it's the key alone, as it was.
    #expect(try await load(SessionDrag.self, from: dragged).key == "u1")
}

@Test func aSessionWithNoLinkIsTheAppsOwnTypeAlone() {
    let types = provider(SessionDrag(key: "u1")).registeredContentTypes
    #expect(types == [.agentHubSession])
}
#endif
