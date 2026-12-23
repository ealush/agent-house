import SwiftUI

extension View {
    /// Takes no tap for the first moment it stands, nor when `request` becomes another one. An answer
    /// acts at once, and the next request takes the place of the one just answered: the second tap of
    /// two would answer what nobody has read. (A key has its own rule, `AnswerGate`.)
    func settles(as request: String) -> some View { modifier(Settling(request: request)) }
}

private struct Settling: ViewModifier {
    /// Longer than the two taps of a double tap are apart; a mouse's two clicks may take longer.
    #if targetEnvironment(macCatalyst)
    static let moment: Duration = .milliseconds(600)
    #else
    static let moment: Duration = .milliseconds(400)
    #endif

    let request: String
    /// The request that has stood long enough. Another one is held from its first frame.
    @State private var settled: String?

    func body(content: Content) -> some View {
        content
            .overlay {
                // Over it, not a hit test turned off: the tap would go on to what's behind the card.
                if settled != request { Color.clear.contentShape(Rectangle()).onTapGesture {}.accessibilityHidden(true) }
            }
            .task(id: request) {
                guard settled != request, (try? await Task.sleep(for: Self.moment)) != nil else { return }
                settled = request
            }
    }
}
