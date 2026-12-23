import SwiftUI

extension View {
    /// A bar of ours at a list's edge, as the system draws its own: what scrolls goes under it and
    /// fades into its edge, with no ground or line of its own. A Mac's is the window's, with a line.
    @ViewBuilder func edgeBar<Bar: View>(_ edge: VerticalEdge, @ViewBuilder _ bar: () -> Bar) -> some View {
        let bar = bar()
        #if targetEnvironment(macCatalyst)
        safeAreaInset(edge: edge, spacing: 0) {
            // Only under a bar that's there: an empty one has no size, and no line.
            bar.background(.bar).overlay(alignment: edge == .top ? .bottom : .top) { Divider() }
        }
        #else
        safeAreaBar(edge: edge, spacing: 0) { bar }
        #endif
    }
}
