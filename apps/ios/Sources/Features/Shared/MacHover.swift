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

extension View {
    /// Actions that come up over this while the pointer is on it (the Mac): a message's Copy, a
    /// row's Pin, in a small floating bar, as Mail's and Messages' rows have them. The same
    /// actions stay in its menus and on the keyboard; nothing elsewhere.
    func macHoverActions<Actions: View>(alignment: Alignment = .topTrailing, @ViewBuilder _ actions: @escaping () -> Actions) -> some View {
        #if targetEnvironment(macCatalyst)
        modifier(HoverActions(alignment: alignment, actions: actions))
        #else
        self
        #endif
    }
}

#if targetEnvironment(macCatalyst)
private struct HoverActions<Actions: View>: ViewModifier {
    let alignment: Alignment
    @ViewBuilder let actions: () -> Actions
    @State private var hovering = false
    @Environment(\.theme) private var theme

    func body(content: Content) -> some View {
        content
            .overlay(alignment: alignment) {
                if hovering {
                    HStack(spacing: 2) { actions() }
                        .buttonStyle(.borderless)
                        .labelStyle(.iconOnly)
                        .font(.ah(.footnote))
                        .foregroundStyle(theme.text2)
                        .padding(.horizontal, 4)
                        .padding(.vertical, 2)
                        .background(theme.raised, in: Capsule())
                        .overlay(Capsule().strokeBorder(theme.faint.opacity(0.35), lineWidth: 0.5))
                        .shadow(color: .black.opacity(0.12), radius: 4, y: 1)
                        .padding(4)
                        .transition(.opacity)
                }
            }
            .onHover { hovering = $0 }
            .animation(.easeOut(duration: 0.12), value: hovering)
    }
}

/// One action in a hover bar: its glyph, named for VoiceOver and as its tooltip.
struct HoverAction: View {
    let title: String
    let symbol: String
    let action: () -> Void

    var body: some View {
        Button(action: action) { Label(title, systemImage: symbol).frame(width: 24, height: 22) }
            .ahHover(mac: Capsule())
            .help(title)
    }
}
#endif
