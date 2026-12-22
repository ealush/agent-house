import Foundation

/// A key pressed while a waiting agent's answer controls have the keyboard
/// (`apps/server/web/AskPanel.tsx`): digits pick, arrows and Tab move, Space and Return choose the
/// row, ⌘Return sends the form, Esc goes back to the input. Anything else (⌘K…) is the
/// window's.
enum AskKey: Equatable, Sendable {
    case up, down, left, right
    /// Space or Return: the row the cursor is on.
    case choose
    /// ⌘Return: send the form.
    case submit
    /// Esc: back to the composer or terminal.
    case leave
    case digit(Int)
    /// A row's own hotkey ("(y)es").
    case letter(String)

    /// Whether it can answer (moving the cursor and leaving can't).
    var answers: Bool {
        switch self {
        case .choose, .submit, .digit, .letter: true
        case .up, .down, .left, .right, .leave: false
        }
    }

    init?(_ press: KeyPress) {
        let plain = press.modifiers.isEmpty
        switch press.key {
        case "Enter" where press.modifiers == [.command]: self = .submit
        case "Enter" where plain, " " where plain: self = .choose
        case "ArrowUp" where plain: self = .up
        case "ArrowDown" where plain: self = .down
        case "ArrowLeft" where plain: self = .left
        case "ArrowRight" where plain: self = .right
        case "Tab" where plain: self = .down
        case "Tab" where press.modifiers == [.shift]: self = .up
        case "Escape" where plain: self = .leave
        case let key? where plain:
            if let digit = Int(key), (1...9).contains(digit) {
                self = .digit(digit)
            } else if key.count == 1, key.first?.isLetter == true {
                self = .letter(key)
            } else {
                return nil
            }
        default:
            return nil
        }
    }
}

/// A key pressed in a message box while its session waits on a prompt and the box is empty
/// (decision L): Return approves, Esc denies, a digit picks that numbered choice. Only for a
/// permission prompt or a numbered picker the host can answer; a question dialog, a gate or a
/// trust screen keeps its own keys, and with words in the box every key is the box's.
enum PlainAnswer: Equatable {
    case approve
    case deny
    case choose(AskDTO.ScreenOption)

    init?(key: String, modifiers: KeyPress.Modifiers, ask: AskDTO?, answerable: Bool, boxEmpty: Bool) {
        guard boxEmpty, modifiers.isEmpty, let ask, (ask.questions ?? []).isEmpty, ask.dialog == nil, ask.gate == nil, ask.trust == nil else { return nil }
        switch key {
        case "Enter" where answerable: self = .approve
        case "Escape" where answerable: self = .deny
        default:
            guard let option = ask.options?.first(where: { $0.key == key }) else { return nil }
            self = .choose(option)
        }
    }
}
