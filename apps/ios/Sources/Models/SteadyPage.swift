import Foundation
import Observation

/// A list's rows as they stood when a finger came down on it (a pointer moved over it), for as long as it's there
/// and a moment after: nothing comes, goes or moves under it.
@MainActor @Observable
final class UnderFinger<Lists: Sendable> {
    private(set) var held: Lists?
    @ObservationIgnored private var down = false
    @ObservationIgnored private var last = ContinuousClock.now
    @ObservationIgnored private var release: Task<Void, Never>?
    @ObservationIgnored private let rests: Duration

    /// `rests`: how long after the last touch.
    init(rests: Duration = .seconds(4)) { self.rests = rests }

    /// `drawn`: the list as it's on screen.
    func touch(_ drawn: Lists, down: Bool = false) {
        last = .now
        self.down = down
        if held == nil { held = drawn }
        guard release == nil else { return }
        release = Task { [weak self, rests] in
            while !Task.isCancelled {
                guard let left = self?.left(of: rests) else { return }
                if left <= .zero { self?.letGo(); return }
                try? await Task.sleep(for: left)
            }
        }
    }

    private func left(of rests: Duration) -> Duration { down ? rests : rests - (ContinuousClock.now - last) }

    /// The finger is up.
    func lift() {
        guard down else { return }
        down = false
        last = .now
    }

    func letGo() {
        release?.cancel()
        release = nil
        down = false
        if held != nil { held = nil }
    }
}

/// What an Inbox keeps while it's looked at, so that nothing in it moves by itself.
@MainActor @Observable
final class SteadyPage {
    private(set) var older = OlderFold()
    private(set) var pick: StandingPick?
    let still = UnderFinger<InboxSections>()

    /// The page comes to be looked at: opened, back from the background, another Space.
    func open(_ rows: [SessionRow], now: Double = Date().timeIntervalSince1970) {
        still.letGo()
        pick = nil
        settle(rows, now: now)
    }

    /// Which are older, once the host has said how they stand.
    func settle(_ rows: [SessionRow], now: Double = Date().timeIntervalSince1970) {
        let next = OlderFold(rows, now: now)
        if next != older { older = next }
    }

    /// A count tapped: those alone. Tapped again: everything.
    func tap(_ standing: Standing, of sections: InboxSections) {
        pick = pick?.standing == standing ? nil : StandingPick(standing, among: sections.everyone)
    }

    /// Those that have come to the tapped count since.
    func join(_ rows: [SessionRow]) {
        guard var next = pick else { return }
        next.join(rows)
        if next != pick { pick = next }
    }
}
