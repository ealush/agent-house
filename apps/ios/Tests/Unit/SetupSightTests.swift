#if !SWIFT_PACKAGE && canImport(UIKit)
import Testing
import UIKit
@testable import AgentHubNative

/// What has to be read of a project's setup, on a page with a bar over its foot. `SetupSightUITests` measures the page itself.
@MainActor
@Test func whatIsPushedUnderTheBarAsItChangesIsNotRead() async throws {
    let window = UIWindow(windowScene: try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first))
    window.frame = CGRect(x: 0, y: 0, width: 390, height: 800)
    let page = UIScrollView(frame: window.bounds)
    page.contentInsetAdjustmentBehavior = .never
    page.contentInset = UIEdgeInsets(top: 100, left: 0, bottom: 200, right: 0)
    page.contentSize = CGSize(width: 390, height: 2000)
    page.contentOffset.y = -100
    window.addSubview(page)
    window.isHidden = false
    defer { window.isHidden = true }
    let sight = SetupSight()
    var told: [String: CheckoutSetupModel.Sight] = [:]
    let value = SetupMarkView(sight)
    value.saw = { told[$0] = $1 }
    func passes(_ seconds: Double = 0.7) async throws { try await Task.sleep(for: .seconds(seconds)) }
    value.key = "one"
    value.frame = CGRect(x: 20, y: 440, width: 300, height: 40)
    page.addSubview(value)
    try await passes()
    #expect(told["one"] == .read)
    // It changes where it stands, and what comes up over it pushes it down only then.
    value.key = "two"
    sight.soon()
    value.frame.origin.y = 480
    try await passes()
    #expect(told["two"] == nil, "its foot is under the bar")
    // The page goes there: read once it has stood there.
    #expect(sight.go(to: ["two"]))
    try await passes(1.2)
    #expect(told["two"] == .read)
    #expect(!sight.go(to: ["two"]), "nothing is left to be brought")
    // The bar grows over what has just changed, and nothing of the page moves.
    page.contentOffset.y = -100
    value.key = "three"
    value.frame.origin.y = 440
    page.contentInset.bottom = 240
    try await passes()
    #expect(told["three"] == nil)
    page.contentInset.bottom = 200
    try await passes()
    #expect(told["three"] == .read)
    // Its page has another shape by the time it gets there: it goes on until it's there, once.
    var far = 0
    page.contentOffset.y = -100
    value.key = "five"
    value.frame.origin.y = 900
    sight.bring(["five"]) { far += 1 }
    try await passes(0.1)
    value.frame.origin.y = 1300
    try await passes(1.6)
    #expect(told["five"] == .read && far == 0)
    let there = page.contentOffset.y
    try await passes(1)
    #expect(page.contentOffset.y == there, "and stays")
    // One that isn't drawn: whoever draws it is asked.
    sight.bring(["six"]) { far += 1 }
    try await passes(0.2)
    #expect(far == 1)
    page.contentOffset.y = -100
    // Taller than the page: from its beginning to its end, a page further each time.
    value.key = "four"
    value.frame = CGRect(x: 20, y: 300, width: 300, height: 1200)
    var pages = 0
    while told["four"] != .read, pages < 10 {
        #expect(sight.go(to: ["four"]))
        try await passes(1.2)
        pages += 1
    }
    #expect((3...5).contains(pages), "\(pages) pages")
}
#endif
