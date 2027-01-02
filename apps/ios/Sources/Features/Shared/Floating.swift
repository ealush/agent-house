import SwiftUI
import UIKit

extension View {
    /// Something over the content that comes and goes: a toast, a cue, a badge. On touch it's
    /// `ahGlass`; the Mac has a material with a line.
    func floats(in shape: some InsettableShape, macLine: Color? = nil, macShadow: CGFloat = 12) -> some View {
        modifier(Floating(shape: shape, macLine: macLine, macShadow: macShadow))
    }

    /// The system's glass on a ground of ours, on iPhone and iPad: glass is all that would draw such a
    /// control's shape, and if it isn't drawn the text scrolled under it reads through (the tab
    /// bar's, `PhoneTabBarController`). The ground lies on the glass, under the content: under it, the
    /// glass lightened it. It's the raised tone with an edge, washed with `tint`, or `fill` where the
    /// color means something. `quiet` softens the edge, for chips and lists. A Mac has the glass alone.
    func ahGlass(tint: Color? = nil, interactive: Bool = false, fill: Color? = nil, quiet: Bool = false, in shape: some InsettableShape) -> some View {
        #if targetEnvironment(macCatalyst)
        glassEffect(.regular.tint(fill ?? tint).interactive(interactive), in: shape)
        #else
        modifier(GlassGround(shape: shape, fill: fill, tint: tint, quiet: quiet)).glassEffect(.regular.interactive(interactive), in: shape)
        #endif
    }

    /// A button on the same ground, in the system's glass style and size. `prominent` is the page's one
    /// filled button, in `tint` or the theme's own. In a toolbar the system draws the glass, so
    /// a button there keeps the system's style.
    func ahGlassButton(prominent: Bool = false, tint: Color? = nil, in shape: some InsettableShape = Capsule()) -> some View {
        modifier(GlassButton(shape: shape, prominent: prominent, tint: tint))
    }
}

private struct GlassButton<S: InsettableShape>: ViewModifier {
    let shape: S
    let prominent: Bool
    let tint: Color?
    @Environment(\.theme) private var theme

    func body(content: Content) -> some View {
        #if targetEnvironment(macCatalyst)
        if prominent, let tint {
            content.buttonStyle(.glassProminent).tint(tint == theme.accentStrong ? theme.systemFill : tint)
        } else if prominent {
            content.ahProminent()
        } else {
            content.buttonStyle(.glass)
        }
        #else
        // The ground has the color; glass over it would lighten it. The style still answers a press.
        if prominent {
            content.buttonStyle(.glass(.identity)).tint(theme.accentInk)
                .modifier(GlassGround(shape: shape, fill: tint ?? theme.accentStrong, tint: nil))
        } else {
            content.buttonStyle(.glass(.identity)).modifier(GlassGround(shape: shape, fill: nil, tint: nil))
        }
        #endif
    }
}

private struct GlassGround<S: InsettableShape>: ViewModifier {
    let shape: S
    let fill: Color?
    let tint: Color?
    var quiet = false
    @Environment(\.theme) private var theme
    @Environment(\.isEnabled) private var isEnabled

    func body(content: Content) -> some View {
        content.background {
            if let fill {
                shape.fill(Color(uiColor: theme.uiPlatter)).overlay(shape.fill(fill.opacity(isEnabled ? 1 : 0.45)))
            } else {
                shape.fill(Color(uiColor: theme.uiPlatter))
                    .overlay(shape.fill(tint ?? .clear))
                    .overlay(shape.strokeBorder(Color(uiColor: theme.platterEdge(quiet: quiet)), lineWidth: 1))
            }
        }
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
        content.ahGlass(in: shape)
        #endif
    }
}

/// The ground and edge of a capsule UIKit draws as glass, as `ahGlass`'s: without the glass the
/// control still has its shape, and nothing reads through it.
@MainActor
class GlassGroundView: UIView {
    private let fill = UIView()

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        isAccessibilityElement = false
        cornerConfiguration = .capsule()
        fill.cornerConfiguration = .capsule()
        addSubview(fill)
    }

    required init?(coder: NSCoder) { fatalError() }

    /// The edge is what the fill leaves free all round. Laid out, not stretched along: glass that had no
    /// size yet gave the fill two points too many, and it covered the edge on the right and below.
    override func layoutSubviews() {
        super.layoutSubviews()
        fill.frame = CGRect(x: 1, y: 1, width: max(0, bounds.width - 2), height: max(0, bounds.height - 2))
    }

    /// Onto the glass, under what stands on it.
    func lie(on glass: UIVisualEffectView) {
        frame = glass.contentView.bounds
        autoresizingMask = [.flexibleWidth, .flexibleHeight]
        glass.contentView.insertSubview(self, at: 0)
    }

    func paint(_ theme: Theme) {
        backgroundColor = theme.uiPlatterEdge
        fill.backgroundColor = theme.uiPlatter
    }
}
