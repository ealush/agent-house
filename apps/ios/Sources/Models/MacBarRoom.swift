import Foundation

/// How wide a Mac window's bar lets its title be: what the page's part of it has left beside its own buttons. At
/// one width for every window, a long title was cut with a third of the bar empty, and in a small one it put the
/// buttons away in the bar's » menu.
enum MacBarRoom {
    /// What stands in the bar beside the title, as wide as AppKit draws it.
    enum Item {
        case button, choice, word(CGFloat), space

        var width: CGFloat {
            switch self {
            case .button: 44
            case .choice: 82
            case .word(let width): width
            case .space: 8
            }
        }
    }

    /// The window's own buttons and the sidebar's, over the page once the sidebar is hidden.
    static let windowButtons: CGFloat = 130
    /// The title's distance from the divider, the bar's edge, and air before the first button.
    static let margins: CGFloat = 52

    /// `page`: from the sidebar's edge to the window's. Never so little that a title says nothing.
    static func title(page: CGFloat, sidebar: Bool, beside items: [Item]) -> CGFloat {
        max(140, page - (sidebar ? 0 : windowButtons) - margins - items.reduce(0) { $0 + $1.width })
    }
}
