import Foundation

// What the menu bar says about this window right now (the Mac's menus): titles that follow
// state, the checkmarks on toggles, and the sessions ⌘1–⌘9 open.

extension SceneModel {
    /// The sessions ⌘1–⌘9 open: the first nine the sidebar shows, top to bottom (a folded
    /// block's rows aren't shown, so they aren't counted).
    var numberedSessions: [SessionRow] {
        let shown = sidebarSections.filter { $0.id == SessionOrdering.recentSection || !isGroupCollapsed($0.id) }
        return Array(shown.flatMap(\.rows).prefix(9))
    }

    /// ⌘1–⌘9: open the sidebar's `number`th session (1-based), if it has that many.
    func openNumberedSession(_ number: Int) {
        let rows = numberedSessions
        guard rows.indices.contains(number - 1) else { return }
        open(rows[number - 1].key)
    }

    /// A toggle's menu title as it reads now ("Hide Steps" while they show), or nil to keep
    /// the command's own.
    func menuTitle(_ id: CommandID) -> String? {
        let s = focusedSession
        switch id.rawValue {
        case "toggle-panel": return s?.panel != nil ? "Hide Side Panel" : "Show Side Panel"
        case "toggle-view": return s?.surface == .terminal ? "Show Conversation" : "Show Terminal"
        case "toggle-steps": return stepsShown ? "Hide Steps" : "Show Steps"
        case "pin": return s?.row?.dto.pinned == true ? "Unpin" : "Pin"
        default: return nil
        }
    }

    /// Whether a command's menu item carries a checkmark: a setting that's on, the side
    /// panel that's open.
    func menuChecked(_ id: CommandID) -> Bool {
        switch id.rawValue {
        case "focus-follows-pointer": return app.preferences.focusFollowsPointer
        default:
            guard id.rawValue.hasPrefix("panel-"), let panel = focusedSession?.panel else { return false }
            return id.rawValue == "panel-\(panel.rawValue)"
        }
    }

    /// Steps as Hide / Show Steps finds them: this session's in focus mode, every transcript's otherwise.
    private var stepsShown: Bool {
        if app.preferences.focusMode, let session = focusedSession { return session.stepsShown }
        return !app.preferences.stepsHidden
    }
}
