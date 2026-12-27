import Foundation

/// Which finger, click or key what happens now comes from, and when that came down. Told by the app's windows,
/// which see every one before any view does. A button acts as a finger lifts, a key as it goes down.
@MainActor
final class PressesDown {
    static let shared = PressesDown()
    /// How long after it was let go what happens can still be its doing. The button acts as the window hears of the lift;
    /// after this it's somebody else's: VoiceOver's, Switch Control's.
    static let after: TimeInterval = 1
    /// A key still down comes again sooner than this. One that comes later was let go unseen, and is pressed anew.
    private static let repeatsWithin: TimeInterval = 2

    private var fingers: [Int: TimeInterval] = [:]
    private var keys: [Int: (first: TimeInterval, latest: TimeInterval)] = [:]
    /// The finger let go last, or the key pressed last. `up`: nil while a key is held, for as long as that is.
    private var last: (came: TimeInterval, up: TimeInterval?, key: Int?)?

    func finger(_ id: Int, at came: TimeInterval) { fingers[id] = came }

    /// It acts by when it came down itself, whatever other finger rests on the screen.
    func lifted(_ id: Int, at now: TimeInterval) {
        // One nobody saw come down answers nothing: it can have been there before anything on screen.
        let came = fingers.removeValue(forKey: id) ?? 0
        // Two in one go: the one that was there first, so neither passes for the other.
        let other = last.flatMap { $0.key == nil && $0.up == now ? $0.came : nil }
        last = (min(came, other ?? came), now, nil)
    }

    /// A scroll or the system took it: it presses nothing.
    func cancelled(_ id: Int) { fingers[id] = nil }

    /// A held key comes again and again; its time stays the first.
    func key(_ code: Int, at came: TimeInterval) {
        let held = keys[code].flatMap { came - $0.latest < Self.repeatsWithin ? $0.first : nil }
        keys[code] = (held ?? came, came)
        last = (held ?? came, nil, code)
    }

    func keyUp(_ code: Int, at now: TimeInterval) {
        guard let held = keys.removeValue(forKey: code) else { return }
        // Another one since is what acts.
        if last?.key == code { last = (held.first, now, code) }
    }

    /// Command went up. With it held macOS doesn't say when another key does, so none is taken for held any longer:
    /// one that was would refuse VoiceOver, and its own next press, till something else is pressed.
    func commandUp(at now: TimeInterval) {
        keys = [:]
        if let held = last, held.key != nil, held.up == nil { last = (held.came, now, held.key) }
    }

    /// Away from the app a key can come up unseen. A finger can't: the one that brings the app to the front is down.
    func forget() {
        keys = [:]
        if last?.key != nil { last = nil }
    }

    /// When the press behind what happens now came down; nil when no finger, click or key is.
    func came(by now: TimeInterval = ProcessInfo.processInfo.systemUptime) -> TimeInterval? {
        guard let last, last.up.map({ now - $0 <= Self.after }) ?? true else { return nil }
        return last.came
    }

    /// How long ago that was; 0 when what happens has no press behind it.
    func age(by now: TimeInterval = ProcessInfo.processInfo.systemUptime) -> TimeInterval { came(by: now).map { max(0, now - $0) } ?? 0 }
}

/// Every answer of a request goes through its card's door, whichever way it's pressed. Asked by the button's own
/// action, before anything is felt, shown or sent: is what the card asks now on screen for a moment, as of when the
/// press came down? What lies over an answer (`SettlingGroundView`, `SteadyGroundView`) can be passed by: UIKit looks
/// once for what's under a finger, and a button that comes there afterwards still gets its lift.
///
/// VoiceOver, Switch Control and Voice Control press a button without a finger in the window: such a press came now.
/// So it waits for the moment the card needs, never longer.
@MainActor
final class AnswerDoor {
    /// Longer than the two taps of a double tap are apart; a mouse's two clicks may take longer.
    #if targetEnvironment(macCatalyst)
    static let usual: TimeInterval = 0.6
    #else
    static let usual: TimeInterval = AnswerStanding.usual
    #endif

    private var standing: CardStanding
    /// The request of a session it shows, and whether that's what the session asks next after your answer (`YourAnswers`):
    /// then it stands for a second too, by its own name, whatever comes or goes round its card meanwhile.
    private var ask: SessionAsk?
    private var isNext = false
    private var nextStanding = CardStanding(moment: YourAnswers.rest)
    private let presses: PressesDown

    init(moment: TimeInterval = AnswerDoor.usual, presses: PressesDown = .shared) {
        standing = CardStanding(moment: moment)
        self.presses = presses
    }

    /// What it asks now. Whether that's another request, not on screen yet: it's held till it is.
    /// `shown`: the session's request it is, on a card that shows one.
    func asks(_ request: String, moment: TimeInterval? = nil, of shown: AskOnCard? = nil, now: TimeInterval = ProcessInfo.processInfo.systemUptime) -> Bool {
        let isNew = standing.asks(request, moment: moment)
        guard let shown else { return isNew }
        look(at: shown, now: now)
        return nextStanding.asks(shown.ask.name) || isNew
    }

    func drawn(at now: TimeInterval) {
        standing.drawn(at: now)
        nextStanding.drawn(at: now)
    }

    /// Decided once, as it comes.
    private func look(at shown: AskOnCard, now: TimeInterval) {
        guard shown.ask.name != ask?.name || shown.ask.session != ask?.session else { return }
        isNext = shown.yours.isNext(shown.ask, after: ask, at: now)
        ask = shown.ask
    }

    /// A press that came down then.
    func takes(at came: TimeInterval) -> Bool { standing.takes(at: came) && (!isNext || nextStanding.takes(at: came)) }

    /// The press behind what happens now, on an answer to `request`: what the button was drawn for. A button can have the
    /// next one a step before its card says so, and a form that's kept can have the last one. Either is held, and counts
    /// as on screen from now: shut is what a door is that knows nothing, but never for good.
    func takes(_ request: String, of shown: AskOnCard? = nil, now: TimeInterval = ProcessInfo.processInfo.systemUptime) -> Bool {
        standing.pressed(for: request, at: now)
        if let shown {
            look(at: shown, now: now)
            nextStanding.pressed(for: shown.ask.name, at: now)
        }
        return takes(at: presses.came(by: now) ?? now)
    }

    /// Where there's no screen, and so nothing on it to misread. Said by name: a door left out is a shut one.
    static var open: AnswerDoor { AnswerDoor(moment: 0) }
}
