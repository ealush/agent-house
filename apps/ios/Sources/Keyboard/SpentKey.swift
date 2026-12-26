import Foundation

/// Return and Escape do one thing after another: they send, answer or close something, and in an empty
/// box they stop the agent (Escape) or send the next queued message at once, which stops it too
/// (Return). Pressed twice, or held, the second would undo what the first was for. So neither does that
/// within a moment of a key that did something, wherever that was. The web's rule (`web/spentKey.ts`).
///
/// Not asked by the terminal: its keys are the program's.
@MainActor
final class SpentKey {
    static let shared = SpentKey()
    /// How soon after a key that did something Return or Escape is still its second press: as long as Stop
    /// waits after a message is sent.
    static let moment: Duration = .milliseconds(700)
    /// A key still down comes again sooner than this. One that comes later was let go unseen (with Command
    /// held, macOS doesn't say) and is pressed anew.
    private static let repeatsWithin: Duration = .seconds(2)

    private struct Press {
        let code: Int
        var at: ContinuousClock.Instant
        var isDown = true
        var repeats = false
        var didNothing = false
    }

    private var press: Press?
    /// When a key last did something, before the one being pressed. A held key does until it's let go.
    private var did: ContinuousClock.Instant?

    /// A key that does something went down, or is still down and comes again.
    func down(_ code: Int, at now: ContinuousClock.Instant = .now) {
        if let press, press.isDown, press.code == code, now - press.at < Self.repeatsWithin {
            self.press?.at = now
            self.press?.repeats = true
            return
        }
        if let press, !press.didNothing { acted(at: press.at) }
        press = Press(code: code, at: now)
    }

    func up(_ code: Int) {
        if press?.code == code { press?.isDown = false }
    }

    /// Something was done by a key that isn't told here by itself: a shortcut's, or a digit that answered.
    func acted(at now: ContinuousClock.Instant = .now) {
        did = max(did ?? now, now)
    }

    /// Whether the key being pressed may stop the agent. If not, it does nothing at all, so the next one's
    /// moment doesn't count from it.
    func mayStop() -> Bool {
        guard let press else { return true }
        guard !press.repeats else { return false }
        if let did, press.at - did < Self.moment {
            self.press?.didNothing = true
            return false
        }
        return true
    }

    /// Away from the app, a key can come up unseen.
    func forget() { press?.isDown = false }
}

extension KeyPress {
    /// Letters only write in a text box and in a terminal; anywhere else they answer, open or move something.
    func acts(in scope: KeyScope) -> Bool {
        guard let key else { return false }
        return key == "Enter" || key == "Escape" || (key.count == 1 && scope != .field && scope != .terminal)
    }
}
