import SwiftUI

extension EnvironmentValues {
    /// What an answer's card stands among: another one that comes or goes there may move it under a finger. So to its
    /// door it's another request then, though it asks the same.
    @Entry var stands = ""
}

extension View {
    /// Takes no tap for the first moment it stands, nor when `request` becomes another one. An answer
    /// acts at once, and the next request takes the place of the one just answered: the second tap of
    /// two would answer what nobody has read. (A key has its own rule, `AnswerGate`.)
    /// `door`: the one its answers ask as they're given, which is what decides. This is the first line only.
    /// `shown`: the session's request it is, which stands longer as the next one after your answer (`YourAnswers`).
    func settles(as request: String, by door: AnswerDoor? = nil, of shown: AskOnCard? = nil) -> some View {
        // Over it, not a hit test turned off: the tap would go on to what's behind the card.
        overlay { SettlingGround(request: request, door: door, shown: shown).accessibilityHidden(true) }
    }

    /// Tells a door what this shows and when that's on screen, and lies over nothing: a dialog's list scrolls at once.
    func shows(_ request: String, to door: AnswerDoor, moment: TimeInterval? = nil) -> some View {
        background { ShownReport(request: request, door: door, moment: moment).accessibilityHidden(true) }
    }
}

extension AnswerDoor {
    /// Another request is held from its first frame, and its moment starts when that has gone to the screen.
    func shows(_ request: String, moment: TimeInterval? = nil, of shown: AskOnCard? = nil) {
        guard asks(request, moment: moment, of: shown) else { return }
        // After Core Animation's own turn (2,000,000), once. It keeps the door: whoever told it may be gone by then,
        // and one never told would be shut for good.
        let drawn = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeWaiting.rawValue, false, 2_000_001) { _, _ in
            MainActor.assumeIsolated { self.drawn(at: CACurrentMediaTime()) }
        }
        if let drawn { CFRunLoopAddObserver(CFRunLoopGetMain(), drawn, .commonModes) }
    }
}

extension PressesDown {
    /// An event on its way into a window, before anything in it hears of it. Every window with something to press says so.
    func saw(_ event: UIEvent, in window: UIWindow) {
        let now = CACurrentMediaTime()
        if let event = event as? UIPressesEvent {
            for press in event.allPresses {
                guard let pressed = press.key?.keyCode else { continue }
                let code = pressed.rawValue
                if KeyPress.modifierUsages.contains(code) {
                    let isCommand = pressed == .keyboardLeftGUI || pressed == .keyboardRightGUI
                    if isCommand, press.phase == .ended || press.phase == .cancelled { commandUp(at: now) }
                    continue
                }
                switch press.phase {
                case .began: key(code, at: PressTime.came(press.timestamp, now: now))
                case .ended, .cancelled: keyUp(code, at: now)
                default: break
                }
            }
        } else if event.type == .touches {
            // An event goes to each window it has a finger in: each says its own.
            for touch in event.allTouches ?? [] where touch.window === window {
                let id = ObjectIdentifier(touch).hashValue
                switch touch.phase {
                case .began: finger(id, at: PressTime.came(touch.timestamp, now: now))
                case .ended: lifted(id, at: now)
                case .cancelled: cancelled(id)
                default: break
                }
            }
        }
    }
}

private struct ShownReport: UIViewRepresentable {
    let request: String
    let door: AnswerDoor
    let moment: TimeInterval?

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.isUserInteractionEnabled = false
        return view
    }

    func updateUIView(_ view: UIView, context: Context) { door.shows(request, moment: moment) }
}

#if DEBUG
/// `-AHNoGrounds`: nothing lies over an answer, as when a finger gets past it. For the test that the door alone holds.
let answersLieBare = ProcessInfo.processInfo.arguments.contains("-AHNoGrounds")
#else
let answersLieBare = false
#endif

private struct SettlingGround: UIViewRepresentable {
    let request: String
    let door: AnswerDoor?
    let shown: AskOnCard?

    func makeUIView(context: Context) -> SettlingGroundView { SettlingGroundView(frame: .zero, door: door) }
    func updateUIView(_ view: SettlingGroundView, context: Context) { view.asks(request, of: shown) }
}

/// Over a card: it takes a finger itself that came down before the card had stood for a moment (`CardStanding`),
/// and lets any other through.
final class SettlingGroundView: UIView {
    static let moment = AnswerDoor.usual

    private let door: AnswerDoor

    init(frame: CGRect, door: AnswerDoor? = nil) {
        self.door = door ?? AnswerDoor()
        super.init(frame: frame)
        isAccessibilityElement = false
        accessibilityElementsHidden = true
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:)") }

    func asks(_ request: String, of shown: AskOnCard? = nil) { door.shows(request, of: shown) }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard bounds.contains(point), event?.isPress != false, !answersLieBare else { return nil }
        return door.takes(at: event?.came ?? CACurrentMediaTime()) ? nil : self
    }
}
