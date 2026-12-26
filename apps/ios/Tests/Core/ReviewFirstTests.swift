import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// A layer whose fix came though you never reviewed it, and the two alerts beside it, as a host answered them.
private let neverReviewed = #"""
{"pr":2,"role":"","position":1,"title":"Add c","url":"https://github.com/me/proj/pull/2","author":"me","state":"open","draft":false,"headRef":"feat","baseRef":"base","headSha":"5a6cf3bb6ffdec7fc77c43d752900622ba191b44","mergeable":"MERGEABLE","checks":{"pass":1,"fail":0,"pending":0,"failing":[]},"needs":"","status":"rereview","approved":false,"samePatch":false,"rebased":false,"current":{"id":5,"baseSha":"2ce00508dc466154ed5f7aa2317bee065bfb7095","headSha":"5a6cf3bb6ffdec7fc77c43d752900622ba191b44","patchId":"2.2aa8fd4bbacb4119062cbd3588b4518a6af58f0b.2ce00508dc46.5a6cf3bb6ffd","files":2,"additions":2,"deletions":0,"summary":null,"verdict":null},"reviewed":null,"open":0,"followups":0,"blocking":0,"dispatch":{"id":2,"pr":2,"kind":"fix","state":"done","targetUid":"db1598dc","targetTitle":"Fixer","targetAgent":"claude","sentAt":1798288914,"doneAt":1798288915,"findings":[],"text":"Return 2"},"gates":[{"key":"reviewed","ok":false,"label":"Reviewed revision is current","detail":"Not marked reviewed yet"},{"key":"findings","ok":true,"label":"No open blocking findings"},{"key":"checks","ok":true,"label":"Checks passed"},{"key":"mergeable","ok":true,"label":"Mergeable"},{"key":"base","ok":false,"label":"Targets main","detail":"On #1: targets main once it merges"},{"key":"order","ok":false,"label":"Next in merge order","detail":"#1 merges first"}],"ownerUid":null,"ghStack":null,"ghPos":null}
"""#
private let twoCameBack = #"""
{"alerts":[{"stackId":"74b05ef1","stackTitle":"Add b","pr":2,"role":"","title":"Add c","kind":"rereview","at":1798288915,"firstReview":true},{"stackId":"74b05ef1","stackTitle":"Add b","pr":1,"role":"","title":"Add b","kind":"rereview","at":1798288914}],"fixing":[],"branches":[]}
"""#

@Test func aFixForALayerYouNeverReviewedReadsAsNotReviewed() throws {
    let layer = try JSONDecoder().decode(Layer.self, from: Data(neverReviewed.utf8))
    #expect(layer.status == .rereview)
    #expect(layer.reviewed == nil && !layer.approved)
    // What the app opens a layer on: the whole of it, unless you had reviewed it.
    let confidence = LayerConfidence(layer: layer)
    #expect(confidence.review == .notReviewed)
    #expect(!confidence.readyToMerge)
    let state = try JSONDecoder().decode(ReviewStateDTO.self, from: Data(twoCameBack.utf8))
    #expect(state.alerts.map(\.kind) == [.rereview, .rereview])
    #expect(layer.cameBack == "Pushed fixes, not reviewed yet")
    #expect(state.alerts.map(\.said) == ["Pushed fixes · you haven't reviewed this layer yet", "Changed since your review"])
}
