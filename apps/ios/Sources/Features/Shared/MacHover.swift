import SwiftUI

extension View {
    /// The pointer's highlight over something you click. On iPad, the system's hover effect
    /// (`.highlight`, or `.lift` for a card). On the Mac, whose idiom draws no hover effect at
    /// all, a quiet wash over it while the pointer is on it, as a Mac list or toolbar button has.
    /// `shape`: the highlight's outline (iPad's `contentShape(.hoverEffect, …)`); without one,
    /// iPad's own and, on the Mac, the view's bounds with softened corners.
    func ahHover(_ shape: some Shape, lift: Bool = false) -> some View {
        modifier(PointerHighlight(shape: AnyShape(shape), mac: AnyShape(shape), lift: lift))
    }

    func ahHover(lift: Bool = false) -> some View {
        modifier(PointerHighlight(shape: nil, mac: nil, lift: lift))
    }

    /// The same, with the Mac's wash in the control's own outline (a chip's capsule, a card's
    /// corners); iPad keeps its own outline for it.
    func ahHover(mac shape: some Shape) -> some View {
        modifier(PointerHighlight(shape: nil, mac: AnyShape(shape), lift: false))
    }
}

private struct PointerHighlight: ViewModifier {
    let shape: AnyShape?
    let mac: AnyShape?
    let lift: Bool
    #if targetEnvironment(macCatalyst)
    @State private var hovering = false
    @Environment(\.theme) private var theme
    @Environment(\.isEnabled) private var enabled
    #endif

    func body(content: Content) -> some View {
        #if targetEnvironment(macCatalyst)
        content
            .overlay {
                (mac ?? AnyShape(RoundedRectangle(cornerRadius: 6, style: .continuous)))
                    .fill(theme.text.opacity(hovering && enabled ? 0.07 : 0))
                    .allowsHitTesting(false)
            }
            .onHover { hovering = $0 }
        #else
        if let shape {
            content.contentShape(.hoverEffect, shape).hoverEffect(lift ? .lift : .highlight)
        } else {
            content.hoverEffect(lift ? .lift : .highlight)
        }
        #endif
    }
}
