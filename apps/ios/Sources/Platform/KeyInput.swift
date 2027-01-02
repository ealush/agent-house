import UIKit
import CoreTransferable
import UniformTypeIdentifiers

extension KeyPress {
    /// A hardware key as UIKit reports it: the physical key's HID usage, what the layout
    /// produces without modifiers, and the modifiers held.
    init(_ key: UIKey) {
        var modifiers: KeyPress.Modifiers = []
        if key.modifierFlags.contains(.command) { modifiers.insert(.command) }
        if key.modifierFlags.contains(.control) { modifiers.insert(.control) }
        if key.modifierFlags.contains(.alternate) { modifiers.insert(.option) }
        if key.modifierFlags.contains(.shift) { modifiers.insert(.shift) }
        self.init(hidUsage: key.keyCode.rawValue, characters: key.charactersIgnoringModifiers, modifiers: modifiers)
    }

    var isModifierOnly: Bool { KeyPress.modifierUsages.contains(hidUsage) }
}

extension Chord {
    /// The UIKeyCommand input for this chord's key.
    var keyCommandInput: String {
        switch key {
        case "ArrowUp": return UIKeyCommand.inputUpArrow
        case "ArrowDown": return UIKeyCommand.inputDownArrow
        case "ArrowLeft": return UIKeyCommand.inputLeftArrow
        case "ArrowRight": return UIKeyCommand.inputRightArrow
        case "Escape": return UIKeyCommand.inputEscape
        case "End": return UIKeyCommand.inputEnd
        case "Home": return UIKeyCommand.inputHome
        case "PageUp": return UIKeyCommand.inputPageUp
        case "PageDown": return UIKeyCommand.inputPageDown
        case "Enter": return "\r"
        case "Backspace": return "\u{8}"
        case "Tab": return "\t"
        default: return key
        }
    }

    var modifierFlags: UIKeyModifierFlags {
        var flags: UIKeyModifierFlags = []
        if meta { flags.insert(.command) }
        if ctrl { flags.insert(.control) }
        if alt { flags.insert(.alternate) }
        if shift { flags.insert(.shift) }
        return flags
    }
}

/// The app's commands in the iPad menu bar and the ⌘-hold shortcut overlay, grouped as the
/// catalog groups them, with this device's bindings. Chords that also edit text (pane focus
/// at the caret's edge, close pane in an empty box) get no menu shortcut: the responders
/// that own a text field apply them only at the edge, so the menu never steals them.
enum MenuCommands {
    static let action = #selector(SceneRootController.runKeyCommand(_:))
    static let chordAction = #selector(SceneRootController.startChord(_:))

    /// How each menu reads: sections of related commands, the families of four directions
    /// folded into submenus. A command the layout doesn't name lands in a last section, so a
    /// new one is never missing from the menu bar.
    enum Part {
        case section([CommandID])
        case submenu(String, String, [CommandID])
        /// ⌘1–⌘9, the sidebar's first nine sessions (the Mac's Go menu).
        case numberedSessions
        /// Show in Finder and Open In ▸, the apps on this Mac the session's folder opens in
        /// (the Mac's Session menu). Open in Terminal is in it, as Terminal.
        case openIn
    }

    /// Where a menu's commands go: a menu of the app's own (after View), or the top of one of
    /// the system's (the Mac's File, View and Help).
    enum Home: Equatable {
        case own(CommandGroup, String)
        case system(UIMenu.Identifier)

        var identifier: UIMenu.Identifier {
            switch self {
            case .own(_, let title): return UIMenu.Identifier("dev.ealush.ah.native.\(title.lowercased())")
            case .system(let id): return UIMenu.Identifier("dev.ealush.ah.native.in.\(id.rawValue)")
            }
        }
    }

    #if targetEnvironment(macCatalyst)
    /// The Mac's menu bar, where a Mac user looks for things: making things in File, what the
    /// window shows in View, moving around in Go (with ⌘1–⌘9), the shortcut table in Help.
    static let layout: [(Home, [Part])] = [
        (.system(.file), [
            .section(["new-session", "new-note", "new-project"]),
            .section(["open-in-new-window", "open-link"]),
            .section(["note-new-session", "note-save-file"]),
            .section(["reopen-closed"]),
        ]),
        // The system's View ▸ Show Sidebar is Toggle Sidebar here (AppDelegate.buildMenu).
        (.system(.view), [
            .section(["toggle-view", "toggle-steps"]),
            .submenu("Side Panel", "sidebar.right", ["toggle-panel", "panel-inbox", "panel-diff", "panel-files", "panel-chat", "panel-queue", "panel-snapshots", "panel-preview", "panel-stack", "panel-terminal"]),
            .section(["text-bigger", "text-smaller", "text-reset"]),
            .submenu("Terminal Text", "terminal", ["terminal-text-bigger", "terminal-text-smaller", "terminal-text-reset"]),
        ]),
        (.own(.navigate, "Go"), [
            .section(["go-back", "go-forward"]),
            .section(["switcher", "go-to-session"]),
            .section(["cycle-prev", "cycle-next"]),
            .numberedSessions,
            .section(["go-inbox", "go-review", "go-search", "go-jobs", "go-usage", "worktrees"]),
            .section(["focus-sidebar", "focus-main"]),
            .section(["copy-link", "share-link", "reload-page"]),
        ]),
        (.own(.session, "Session"), [
            .section(["reply", "attach-files", "dictate", "approve", "deny", "interrupt"]),
            .section(["send-now", "clear-queue", "pick-model", "pick-effort"]),
            .section(["rename", "pin", "switch-branch", "fork", "send-to", "continue-in", "move-machine", "open-in-review"]),
            .section(["find", "find-next", "find-prev"]),
            .section(["jump-latest", "browse-messages", "copy-last"]),
            .submenu("Terminal", "terminal", ["toggle-keys", "scrollback", "copy-attach"]),
            .openIn,
            .section(["session-usage", "conversation-lineage"]),
            .section(["session-menu", "terminate"]),
            .submenu("Note", "note.text", ["note-preview", "note-send", "note-insert", "note-new-session-file", "note-project", "note-duplicate", "note-delete"]),
        ]),
        (.own(.workspace, "Workspace"), [
            .section(["split-right", "split-below", "split-left", "split-above", "toggle-split", "exit-split"]),
            .section(["open-in-pane", "replace-pane", "maximize-pane", "close-pane", "scratchpad"]),
            .submenu("Focus Pane", "arrow.up.and.down.and.arrow.left.and.right", ["focus-pane-left", "focus-pane-right", "focus-pane-up", "focus-pane-down", "focus-pane-next", "focus-pane-prev"]),
            .submenu("Move Pane", "arrow.left.circle", ["move-pane-left", "move-pane-right", "move-pane-up", "move-pane-down"]),
            .submenu("Swap Pane", "arrow.left.arrow.right", ["swap-pane-left", "swap-pane-right", "swap-pane-up", "swap-pane-down"]),
            .submenu("Resize", "arrow.left.and.right", ["resize-left", "resize-right", "resize-up", "resize-down", "balance-panes", "resize-mode"]),
            .section(["pane-mode"]),
            .section(["focus-follows-pointer"]),
        ]),
        (.system(.help), [
            .section(["show-shortcuts"]),
        ]),
    ]

    /// File's own New Window (`newWindow()`) is this command on the Mac.
    static let leftOut: Set<CommandID> = ["new-window"]
    #else
    static let leftOut: Set<CommandID> = []

    static let layout: [(Home, [Part])] = [
        (.own(.navigate, "Go"), [
            .section(["switcher", "go-to-session", "cycle-prev", "cycle-next"]),
            .section(["go-inbox", "go-review", "go-search", "go-jobs", "go-usage", "worktrees"]),
            .section(["new-session", "new-project", "new-note"]),
            .section(["toggle-sidebar", "focus-sidebar", "focus-main"]),
            .section(["copy-link", "share-link", "open-link", "reload-page"]),
            .section(["show-shortcuts"]),
        ]),
        (.own(.session, "Session"), [
            .section(["reply", "attach-files", "dictate", "approve", "deny", "interrupt"]),
            .section(["send-now", "clear-queue", "pick-model", "pick-effort"]),
            .section(["rename", "pin", "switch-branch", "fork", "send-to", "open-in-review"]),
            .section(["toggle-view", "toggle-steps", "jump-latest", "browse-messages", "copy-last"]),
            .submenu("Side Panel", "sidebar.right", ["toggle-panel", "panel-inbox", "panel-diff", "panel-files", "panel-chat", "panel-queue", "panel-snapshots", "panel-preview", "panel-stack"]),
            .submenu("Terminal", "terminal", ["toggle-keys", "terminal-text-bigger", "terminal-text-smaller", "terminal-text-reset", "scrollback", "copy-attach"]),
            .section(["session-menu", "terminate"]),
            .submenu("Note", "note.text", ["note-preview", "note-send", "note-insert", "note-new-session", "note-new-session-file", "note-save-file", "note-project", "note-duplicate", "note-delete"]),
        ]),
        (.own(.workspace, "Workspace"), [
            .section(["split-right", "split-below", "split-left", "split-above", "toggle-split", "exit-split"]),
            .section(["open-in-pane", "replace-pane", "maximize-pane", "close-pane", "scratchpad"]),
            .submenu("Focus Pane", "arrow.up.and.down.and.arrow.left.and.right", ["focus-pane-left", "focus-pane-right", "focus-pane-up", "focus-pane-down", "focus-pane-next", "focus-pane-prev"]),
            .submenu("Move Pane", "arrow.left.circle", ["move-pane-left", "move-pane-right", "move-pane-up", "move-pane-down"]),
            .submenu("Swap Pane", "arrow.left.arrow.right", ["swap-pane-left", "swap-pane-right", "swap-pane-up", "swap-pane-down"]),
            .submenu("Resize", "arrow.left.and.right", ["resize-left", "resize-right", "resize-up", "resize-down", "balance-panes", "resize-mode"]),
            .section(["pane-mode"]),
            .section(["new-window", "open-in-new-window"]),
            .section(["focus-follows-pointer"]),
        ]),
    ]
    #endif

    /// Every command the layout names, per menu, in order.
    static var placed: [(Home, [CommandID])] {
        layout.map { home, parts in
            (home, parts.flatMap { part -> [CommandID] in
                switch part {
                case .section(let ids), .submenu(_, _, let ids): return ids
                case .numberedSessions: return []
                case .openIn: return ["reveal-in-finder", "open-in-terminal"]
                }
            })
        }
    }

    /// `taken`: the key equivalents the system's own menu items hold (`systemChords`), which
    /// no item here may repeat (`KeyBindings.menuChord`). `leaving`: commands a system item
    /// already is.
    static func menus(bindings: KeyBindings, taken: Set<Chord> = [], leaving: Set<CommandID> = [], folderOpeners: @escaping @MainActor () -> [FolderOpener] = { [] }) -> [(Home, UIMenu)] {
        // The palette and Settings have their own items in the app menu.
        let shown = CommandCatalog.all.filter { $0.id != "command-palette" && $0.id != "go-settings" && !leftOut.contains($0.id) && !leaving.contains($0.id) }
        // Menu order first: where two commands could take the same key, the one higher up does.
        var seen: Set<CommandID> = []
        let order = (Self.placed.flatMap(\.1) + shown.map(\.id)).filter { seen.insert($0).inserted }
        let keys = bindings.menuChords(order, taken: taken.union(numberedChords))
        let byID = Dictionary(uniqueKeysWithValues: shown.map { ($0.id, $0) })
        let named = Set(Self.placed.flatMap(\.1))
        return layout.map { home, parts in
            func items(_ ids: [CommandID]) -> [UIMenuElement] {
                ids.compactMap { id in byID[id].map { element(for: $0, chord: keys[id]) } }
            }
            var children: [UIMenuElement] = parts.compactMap { part in
                switch part {
                case .section(let ids):
                    let elements = items(ids)
                    return elements.isEmpty ? nil : UIMenu(title: "", options: .displayInline, children: elements)
                case .submenu(let name, let symbol, let ids):
                    let elements = items(ids)
                    return elements.isEmpty ? nil : UIMenu(title: name, image: UIImage(systemName: symbol), children: elements)
                case .numberedSessions:
                    return UIMenu(title: "", options: .displayInline, children: numberedSessions())
                case .openIn:
                    return UIMenu(title: "", options: .displayInline, children: items(["reveal-in-finder"]) + [openIn(folderOpeners)])
                }
            }
            switch home {
            case .own(let group, let title):
                // A command the layout doesn't name, in its group's own menu.
                let rest = shown.filter { $0.group == group && !named.contains($0.id) }.map { element(for: $0, chord: keys[$0.id]) }
                if !rest.isEmpty { children.append(UIMenu(title: "", options: .displayInline, children: rest)) }
                return (home, UIMenu(title: title, identifier: home.identifier, options: [], children: children))
            case .system:
                return (home, UIMenu(title: "", identifier: home.identifier, options: .displayInline, children: children))
            }
        }
    }

    /// ⌘1 to ⌘9, the key equivalents `numberedSessions` holds.
    #if targetEnvironment(macCatalyst)
    static let numberedChords: Set<Chord> = Set((1...9).map { Chord("\($0)", meta: true) })
    #else
    static let numberedChords: Set<Chord> = []
    #endif

    static let numberedAction = #selector(SceneRootController.openNumberedSession(_:))

    /// ⌘1–⌘9: the sidebar's first nine sessions, each item titled with its session's name as
    /// the menu opens (`SceneRootController.validate`), dimmed past the last one.
    static func numberedSessions() -> [UIMenuElement] {
        (1...9).map { number in
            UIKeyCommand(title: "Session \(number)", image: nil, action: numberedAction, input: "\(number)", modifierFlags: .command, propertyList: "\(number)", alternates: [], discoverabilityTitle: "Open the sidebar's session \(number)", attributes: [], state: .off)
        }
    }

    static let openInAction = #selector(SceneRootController.openFolderIn(_:))

    /// Open In ▸: the apps on this Mac a session's folder opens in, the last one chosen first,
    /// read as the menu opens (an app installed since shows up).
    static func openIn(_ openers: @escaping @MainActor () -> [FolderOpener]) -> UIMenu {
        UIMenu(title: "Open In", image: UIImage(systemName: "arrow.up.forward.app"), children: [
            UIDeferredMenuElement.uncached { done in
                let apps = MainActor.assumeIsolated { openers() }
                done(apps.map { UICommand(title: $0.title, image: UIImage(systemName: $0.symbol), action: openInAction, propertyList: $0.name) })
            },
        ])
    }

    #if targetEnvironment(macCatalyst)
    static let reviewAction = #selector(SceneRootController.runReviewItem(_:))

    /// The Review menu: what its page's bar, rail and buttons do. These aren't commands (a
    /// session and a pane have those), so `placed` doesn't name them.
    static func review() -> UIMenu {
        UIMenu(title: "Review", identifier: UIMenu.Identifier("dev.ealush.ah.native.review"), children: ReviewMenuItem.groups.map { group in
            UIMenu(title: "", options: .displayInline, children: group.map { item in
                let image = UIImage(systemName: item.symbol)
                guard let chord = item.chord else {
                    return UICommand(title: item.title, image: image, action: reviewAction, propertyList: item.rawValue)
                }
                return UIKeyCommand(title: item.title, image: image, action: reviewAction, input: chord.keyCommandInput, modifierFlags: chord.modifierFlags, propertyList: item.rawValue)
            })
        })
    }
    #endif

    /// File ▸ Close (⌘W): the focused pane when the window is split, else the window, as the
    /// system's Close does (`SceneRootController.closePaneOrWindow`).
    static func close() -> UIMenu {
        UIMenu(title: "", options: .displayInline, children: [
            UIKeyCommand(title: "Close", image: nil, action: #selector(SceneRootController.closePaneOrWindow(_:)), input: "w", modifierFlags: .command, propertyList: nil, alternates: [], discoverabilityTitle: "Close the pane, or the window when it has one", attributes: [], state: .off),
        ])
    }

    /// `chord`: the key equivalent `KeyBindings.menuChords` chose. A two-key chord can't be
    /// one; `chordStarts` catches its first key.
    private static func element(for command: Command, chord: Chord?) -> UIMenuElement {
        let image = UIImage(systemName: CommandCatalog.icon(command.id))
        if let chord {
            let element = UIKeyCommand(title: command.title, image: image, action: action, input: chord.keyCommandInput, modifierFlags: chord.modifierFlags, propertyList: command.id.rawValue, alternates: [], discoverabilityTitle: command.detail, attributes: [], state: .off)
            element.wantsPriorityOverSystemBehavior = command.scopes.contains(.field)
            return element
        }
        return UICommand(title: command.title, image: image, action: action, propertyList: command.id.rawValue, alternates: [], discoverabilityTitle: command.detail, attributes: [], state: .off)
    }

    /// The key equivalents the menus `builder` holds so far (the system's own, and any of the
    /// app's already in), as chords.
    static func systemChords(_ builder: any UIMenuBuilder) -> Set<Chord> {
        func walk(_ element: UIMenuElement) -> [Chord] {
            if let menu = element as? UIMenu { return menu.children.flatMap(walk) }
            return (element as? UIKeyCommand).flatMap(Chord.init(keyCommand:)).map { [$0] } ?? []
        }
        return Set(builder.menu(for: .root).map(walk) ?? [])
    }

    /// Hidden key commands for the first key of every two-key chord, so a chord starts
    /// wherever the keyboard is (the second key arrives through `runKeyCommand` or a
    /// responder's `pressesBegan`).
    static func chordStarts(bindings: KeyBindings) -> UIMenu {
        var leads: [Chord] = []
        for command in CommandCatalog.all {
            for chord in bindings.chords(command.id) where chord.isSequence && !leads.contains(chord.lead) { leads.append(chord.lead) }
        }
        let elements: [UIMenuElement] = leads.map { lead in
            let element = UIKeyCommand(title: lead.formatted(), image: nil, action: chordAction, input: lead.keyCommandInput, modifierFlags: lead.modifierFlags, propertyList: "chord", alternates: [], discoverabilityTitle: nil, attributes: .hidden, state: .off)
            element.wantsPriorityOverSystemBehavior = true
            return element
        }
        return UIMenu(title: "", identifier: UIMenu.Identifier("dev.ealush.ah.native.chords"), options: .displayInline, children: elements)
    }

    /// New Window on ⌥⌘N: ⌘N makes a session, as ⌘N makes the main thing in Mail or Notes.
    static func newWindow() -> UIMenu {
        let element = UIKeyCommand(title: "New Window", image: UIImage(systemName: "macwindow.badge.plus"), action: #selector(AppDelegate.newWindow(_:)), input: "n", modifierFlags: [.command, .alternate], propertyList: nil, alternates: [], discoverabilityTitle: "Open another window", attributes: [], state: .off)
        return UIMenu(title: "", identifier: UIMenu.Identifier("dev.ealush.ah.native.new-window"), options: .displayInline, children: [element])
    }

    /// Settings… on ⌘, as every app has it, whatever else Settings is bound to.
    static func settings() -> UIMenu {
        let element = UIKeyCommand(title: "Settings…", image: UIImage(systemName: "gearshape"), action: action, input: ",", modifierFlags: .command, propertyList: "go-settings", alternates: [], discoverabilityTitle: "Open settings", attributes: [], state: .off)
        element.wantsPriorityOverSystemBehavior = true
        return UIMenu(title: "", identifier: UIMenu.Identifier("dev.ealush.ah.native.settings"), options: .displayInline, children: [element])
    }

    /// The app's guide: the README, from installing a host to every client.
    static let helpURL = URL(string: "https://github.com/ealush/agent-house#readme")!

    /// Help's own item (⌘?, as every Mac app's), opening the guide.
    static func help() -> UIMenu {
        let element = UIKeyCommand(title: "Agent House Help", image: UIImage(systemName: "questionmark.circle"), action: #selector(AppDelegate.openHelp(_:)), input: "?", modifierFlags: .command, propertyList: nil, alternates: [], discoverabilityTitle: "Open the Agent House guide", attributes: [], state: .off)
        return UIMenu(title: "", identifier: UIMenu.Identifier("dev.ealush.ah.native.help"), options: .displayInline, children: [element])
    }

    /// The palette's own chord, at the top of the app menu.
    static func palette(bindings: KeyBindings) -> UIMenu {
        let chord = bindings.hint("command-palette") ?? Chord("p", meta: true, shift: true)
        let element = UIKeyCommand(title: "Command Palette…", image: UIImage(systemName: "command"), action: action, input: chord.keyCommandInput, modifierFlags: chord.modifierFlags, propertyList: "command-palette", alternates: [], discoverabilityTitle: "Search the actions you can run right now", attributes: [], state: .off)
        element.wantsPriorityOverSystemBehavior = true
        return UIMenu(title: "", identifier: UIMenu.Identifier("dev.ealush.ah.native.palette"), options: .displayInline, children: [element])
    }
}

/// Short, native feedback for holds, thresholds and outcomes. Generators are cached and can be
/// prepared at gesture start so the Taptic Engine responds with minimal latency at detents.
@MainActor
enum Haptics {
    enum Kind { case light, medium, rigid, selection, notification }

    private static let selectionGenerator = UISelectionFeedbackGenerator()
    private static let notificationGenerator = UINotificationFeedbackGenerator()
    private static var impactGenerators: [UIImpactFeedbackGenerator.FeedbackStyle: UIImpactFeedbackGenerator] = [:]

    private static func impact(_ style: UIImpactFeedbackGenerator.FeedbackStyle) -> UIImpactFeedbackGenerator {
        if let cached = impactGenerators[style] { return cached }
        let generator = UIImpactFeedbackGenerator(style: style)
        impactGenerators[style] = generator
        return generator
    }

    static func prepare(_ kind: Kind) {
        switch kind {
        case .light: impact(.light).prepare()
        case .medium: impact(.medium).prepare()
        case .rigid: impact(.rigid).prepare()
        case .selection: selectionGenerator.prepare()
        case .notification: notificationGenerator.prepare()
        }
    }

    /// What was asked for, written down for a test: a simulator gives nothing to feel. A task's own,
    /// so tests beside each other don't hear one another.
    @MainActor
    final class Heard { var felt: [String] = [] }
    @TaskLocal static var heard: Heard?

    static func tick() { heard?.felt.append("tick"); impact(.light).impactOccurred(intensity: 0.48) }
    static func tap() { heard?.felt.append("tap"); impact(.light).impactOccurred() }
    static func rigid() { heard?.felt.append("rigid"); impact(.rigid).impactOccurred(intensity: 0.72) }
    static func threshold() { heard?.felt.append("threshold"); impact(.medium).impactOccurred() }
    /// It has worked. Never at a press the host may still refuse.
    static func success() { heard?.felt.append("success"); notificationGenerator.notificationOccurred(.success) }
    static func warning() { heard?.felt.append("warning"); notificationGenerator.notificationOccurred(.warning) }
    static func failure() { heard?.felt.append("failure"); notificationGenerator.notificationOccurred(.error) }
    static func selection() { heard?.felt.append("selection"); selectionGenerator.selectionChanged() }
}

/// A session (by key) or a pane (`pane:…`) on the move between the sidebar and panes. Its
/// own content type, so a pane reacts to sessions and panes only, never to a file path or
/// a queued message dragged past it (those travel as plain text).
///
/// With a `link` (Copy Link's), it's also that link for whatever it's dropped on outside the
/// app, as a browser tab dragged out is: Messages, Mail and Notes take it, a terminal or text
/// field types it, and Finder keeps it as a .webloc.
struct SessionDrag: Codable, Transferable {
    let key: String
    var link: URL? = nil

    /// Only the key: inside the app a drop is read by its key, and the link goes as its own types.
    private enum CodingKeys: String, CodingKey { case key }

    static var transferRepresentation: some TransferRepresentation {
        CodableRepresentation(contentType: .agentHubSession)
        ProxyRepresentation { (drag: SessionDrag) in drag.link ?? URL(fileURLWithPath: "/") }
            .exportingCondition { $0.link != nil }
        ProxyRepresentation { (drag: SessionDrag) in drag.link?.absoluteString ?? "" }
            .exportingCondition { $0.link != nil }
    }
}

/// A sidebar block (project or host) on the move to a new place in the list.
struct GroupDrag: Codable, Transferable {
    let id: String

    static var transferRepresentation: some TransferRepresentation {
        CodableRepresentation(contentType: .agentHubGroup)
    }
}

extension UTType {
    /// Declared in Info.plist (UTExportedTypeDeclarations).
    static let agentHubSession = UTType(exportedAs: "dev.ealush.ah.native.session")
    static let agentHubGroup = UTType(exportedAs: "dev.ealush.ah.native.group")
}

extension UIResponder {
    nonisolated(unsafe) private static weak var found: UIResponder?

    /// Whatever has the keyboard in the app right now.
    @MainActor static var current: UIResponder? {
        found = nil
        UIApplication.shared.sendAction(#selector(UIResponder.recordFirstResponder), to: nil, from: nil, for: nil)
        return found
    }

    @objc private func recordFirstResponder() { UIResponder.found = self }
}
