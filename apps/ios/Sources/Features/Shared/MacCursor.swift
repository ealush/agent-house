import SwiftUI

extension View {
    /// The Mac's resize pointer while the pointer is over this (a divider): left-right for one
    /// between columns, up-down for one between rows. Nothing elsewhere: iPad's pointer takes
    /// its shape from the hover effect.
    func macResizeCursor(horizontal: Bool) -> some View {
        #if targetEnvironment(macCatalyst)
        onHover { inside in MacCursor.resize(horizontal: horizontal, inside) }
        #else
        self
        #endif
    }
}

#if targetEnvironment(macCatalyst)
/// AppKit's `NSCursor`, reached by name: Mac Catalyst has no cursor of its own for a resize.
@MainActor
enum MacCursor {
    private static var pushed = false

    static func resize(horizontal: Bool, _ inside: Bool) {
        guard let cursors = NSClassFromString("NSCursor") as? NSObject.Type else { return }
        if inside, !pushed,
           let cursor = cursors.value(forKey: horizontal ? "resizeLeftRightCursor" : "resizeUpDownCursor") as? NSObject {
            cursor.perform(NSSelectorFromString("push"))
            pushed = true
        } else if !inside, pushed {
            cursors.perform(NSSelectorFromString("pop"))
            pushed = false
        }
    }
}
#endif
