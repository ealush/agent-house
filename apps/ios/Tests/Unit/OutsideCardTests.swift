#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

/// What you say yes to is all there to read: at any text size the card an outside agent asks with is no wider than its
/// place. Its two buttons side by side were, at the largest text, and every line lost its first letters over the edge.
/// 288: a small phone's card.
@MainActor @Test(arguments: [DynamicTypeSize.large, .xxxLarge, .accessibility1, .accessibility5], [CGFloat(288), 338])
func anOutsideAgentsCardIsNoWiderThanItsPlace(size: DynamicTypeSize, width: CGFloat) {
    let model = OutsideAgentsModel(api: APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: URLSessionTransport(),
                                                         credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "Test", client: "test")))
    model.allSpacesOffered = true
    let ask = OutsideRequest(id: "r1", name: "Northwind", about: "Plans the week.", fingerprint: String(repeating: "7ec1eece", count: 8),
                             source: "a local token", spaceIds: ["sp-1"], permissions: ["message sessions in the Spaces you choose", "receive replies"], expiresAt: 1_799_490_000)
    let card = OutsideApprovalCard(ask: ask, spaces: [OutsideSpace(id: "sp-1", name: "Atlas"), OutsideSpace(id: "sp-2", name: "Birch")], model: model)
    let host = UIHostingController(rootView: card.environment(\.dynamicTypeSize, size))
    host.safeAreaRegions = []
    let drawn = host.sizeThatFits(in: CGSize(width: width, height: 20_000))
    #expect(drawn.width <= width + 0.5, "\(drawn.width) wide in \(width)")
}
#endif
