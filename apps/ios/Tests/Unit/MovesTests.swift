#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

/// With Reduce Motion nothing springs or slides: a card that comes is where it stays from its first frame,
/// and still fades in.
@MainActor
@Test(.serialized, arguments: [true, false])
func nothingSlidesUnderReduceMotion(reduced: Bool) async throws {
    ReducedMotion.test = reduced
    defer { ReducedMotion.test = nil }
    #expect((Animation.moves(.snappy) == nil) == reduced)

    let shown = Shown(), scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    window.frame = CGRect(x: 0, y: 0, width: 300, height: 600)
    window.rootViewController = UIHostingController(rootView: Coming(shown: shown))
    window.makeKeyAndVisible()
    defer { window.isHidden = true }
    try await Task.sleep(for: .milliseconds(200))
    let before = Set(marks(in: window).map(ObjectIdentifier.init))
    withAnimation(.moves(.spring(duration: 0.6))) { shown.card = true }
    var places: [CGFloat] = [], strengths: [Float] = []
    // Frame by frame while it comes, and once more when it's long at rest: a spring settles past its duration.
    for frame in 0...40 {
        try await Task.sleep(for: .milliseconds(frame < 40 ? 16 : 1500))
        guard let mark = marks(in: window).first(where: { !before.contains(ObjectIdentifier($0)) }) else { continue }
        let layer = mark.layer.presentation() ?? mark.layer
        strengths.append(sequence(first: layer, next: \.superlayer).reduce(1) { $0 * ($1.presentation() ?? $1).opacity })
        places.append(layer.convert(CGPoint.zero, to: window.layer.presentation() ?? window.layer).y)
    }
    let first = try #require(places.first), last = try #require(places.last)
    #expect((abs(first - last) < 1) == reduced, "\(places)")
    #expect(strengths.contains { $0 > 0.05 && $0 < 0.95 }, "it fades: \(strengths)")
    #expect(strengths.last == 1, "it ends half-way: \(strengths)")
}

@MainActor @Observable private final class Shown { var card = false }

private struct Coming: View {
    let shown: Shown
    var body: some View {
        VStack {
            Spacer()
            if shown.card { Mark().frame(width: 200, height: 200).transition(.moves(.move(edge: .bottom).combined(with: .opacity))) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

private final class MarkView: UIView {}
private struct Mark: UIViewRepresentable {
    func makeUIView(context: Context) -> MarkView { MarkView() }
    func updateUIView(_ view: MarkView, context: Context) {}
}

@MainActor private func marks(in view: UIView) -> [MarkView] {
    (view as? MarkView).map { [$0] } ?? view.subviews.flatMap(marks)
}
#endif
