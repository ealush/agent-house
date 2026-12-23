import SwiftUI

extension View {
    /// Something over the content that comes and goes: a toast, a cue, a badge. On touch it's the
    /// system's glass, which brings its own edge and depth; the Mac has a material with a line.
    func floats(in shape: some InsettableShape, macLine: Color? = nil, macShadow: CGFloat = 12) -> some View {
        modifier(Floating(shape: shape, macLine: macLine, macShadow: macShadow))
    }
}

private struct Floating<S: InsettableShape>: ViewModifier {
    let shape: S
    let macLine: Color?
    let macShadow: CGFloat
    @Environment(\.theme) private var theme

    func body(content: Content) -> some View {
        #if targetEnvironment(macCatalyst)
        content
            .background(.regularMaterial, in: shape)
            .overlay(shape.strokeBorder(macLine ?? theme.line, lineWidth: 0.75))
            .shadow(color: theme.shadow, radius: macShadow, y: macShadow * 0.4)
        #else
        content.glassEffect(.regular, in: shape)
        #endif
    }
}
