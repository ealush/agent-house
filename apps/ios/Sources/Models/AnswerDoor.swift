import Foundation

/// Which finger, click or key what happens now comes from, and when that came down. Told by the app's windows,
/// which see every one before any view does. A button acts as a finger lifts, a key as it goes down.
@MainActor
final class PressesDown {
    static let shared = PressesDown()
    /// How long after a window heard of a lift, or of a key, what happens can still be its doing. The button acts in the
    /// same go; after this it's somebody else's: VoiceOver's, Switch Control's.
    static let after: TimeInterval = 1

    private var fingers: [Int: TimeInterval] = [:]
    private var keys: [Int: TimeInterval] = [:]
    /// The finger let go last, or the key heard of last. `heard`: of its going up, or its coming again while it's held.
    private var last: (came: TimeInterval, heard: TimeInterval, key: Int?)?

    func finger(_ id: Int, at came: TimeInterval) { fingers[id] = fingers[id] ?? came }

    /// It acts by when it came down itself, whatever other finger rests on the screen.
    func lifted(_ id: Int, at now: TimeInterval) {
        guard let came = fingers.removeValue(forKey: id) else { return }
        // Two in one go: the one that was there first, so neither passes for the other.
        let other = last.flatMap { $0.key == nil && $0.heard == now ? $0.came : nil }
        last = (min(came, other ?? came), now, nil)
    }

    /// A scroll or the system took it: it presses nothing.
    func cancelled(_ id: Int) { fingers[id] = nil }

    /// A held key comes again and again; its time stays the first. `heard`: when a busy app got round to it.
    func key(_ code: Int, at came: TimeInterval, heard: TimeInterval? = nil) {
        let first = keys[code] ?? came
        keys[code] = first
        // Should its release never come, it isn't what everything after is judged by.
        last = (first, heard ?? came, code)
    }

    func keyUp(_ code: Int, at now: TimeInterval) {
        guard let came = keys.removeValue(forKey: code) else { return }
        // Another one since is what acts.
        if last?.key == code { last = (came, now, code) }
    }

    /// Away from the app, one can come up unseen.
    func forget() {
        fingers = [:]
        keys = [:]
        last = nil
    }

    /// When the press behind what happens now came down; nil when no finger, click or key is.
    func came(by now: TimeInterval = ProcessInfo.processInfo.systemUptime) -> TimeInterval? {
        guard let last, now - last.heard <= Self.after else { return nil }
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
    private let presses: PressesDown

    init(moment: TimeInterval = AnswerDoor.usual, presses: PressesDown = .shared) {
        standing = CardStanding(moment: moment)
        self.presses = presses
    }

    /// What it asks now. Whether that's another request, not on screen yet: it's held till it is.
    func asks(_ request: String, moment: TimeInterval? = nil) -> Bool { standing.asks(request, moment: moment) }
    func drawn(at now: TimeInterval) { standing.drawn(at: now) }

    /// A press that came down then.
    func takes(at came: TimeInterval) -> Bool { standing.takes(at: came) }

    /// The press behind what happens now, on an answer to `request`: what the button was drawn for. A button can have the
    /// next one a step before its card says so, and a form that's kept can have the last one. Either is held, and counts
    /// as on screen from now: shut is what a door is that knows nothing, but never for good.
    func takes(_ request: String, now: TimeInterval = ProcessInfo.processInfo.systemUptime) -> Bool {
        standing.pressed(for: request, at: now)
        return standing.takes(at: presses.came(by: now) ?? now)
    }

    /// Where there's no screen, and so nothing on it to misread. Said by name: a door left out is a shut one.
    static var open: AnswerDoor { AnswerDoor(moment: 0) }
}
