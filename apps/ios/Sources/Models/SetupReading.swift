import Foundation
import Observation

/// What New session knows of a project's setup (docs/spec/18-checkouts.md, CHK-7), for one folder on one machine: read
/// anew for each, kept while it can't be read just now, and asked again until it can.
@MainActor
@Observable
final class SetupReading {
    /// Nil until it's known, and where there's none to set.
    private(set) var view: CheckoutSetupDTO?
    /// It couldn't be read just now: `view` is what it was the last time, if there was one.
    private(set) var failed = false
    /// The folder itself couldn't be looked at, so whether its project has one isn't known either (`failed` too).
    private(set) var folderUnread = false
    /// It takes a while to find out.
    private(set) var slow = false
    /// Its host has answered: with a setup, or that there's none to set.
    private(set) var known = false
    @ObservationIgnored private var place: String?
    @ObservationIgnored private var ask: (@MainActor () async throws -> CheckoutSetupDTO)?
    /// Looks at the folder anew, while it couldn't be.
    @ObservationIgnored private var lookAtFolder: (@MainActor () async -> Void)?
    @ObservationIgnored private var again: Task<Void, Never>?
    @ObservationIgnored private let every: Duration
    /// How long an answer is waited for.
    static let patience: Duration = .seconds(5)
    @ObservationIgnored private let limit: Duration

    init(every: Duration = .seconds(5), limit: Duration = SetupReading.patience) { (self.every, self.limit) = (every, limit) }

    /// Another folder or machine: nothing of the former one's stays.
    func forget() {
        again?.cancel()
        (place, ask, lookAtFolder, again) = (nil, nil, nil, nil)
        (view, failed, folderUnread, slow, known) = (nil, false, false, false, false)
    }

    /// Returns with the first answer, or the first failure.
    func read(_ place: String, _ ask: @escaping @MainActor () async throws -> CheckoutSetupDTO) async {
        if place != self.place { forget() }
        // The folder has been looked at now: that it couldn't be is over.
        if folderUnread { (failed, folderUnread, lookAtFolder) = (false, false, nil) }
        (self.place, self.ask) = (place, ask)
        let long = known ? nil : Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(400))
            if !Task.isCancelled, let self, self.place == place, !self.known, !self.failed { self.slow = true }
        }
        defer { long?.cancel() }
        await look(place)
    }

    /// The look at the folder failed, before its setup could be asked for: said and asked for again like a setup that can't
    /// be read. `look` looks at the folder anew.
    func folderFailed(_ place: String, look: @escaping @MainActor () async -> Void) {
        if place != self.place { forget() }
        (self.place, lookAtFolder) = (place, look)
        (failed, folderUnread, slow) = (true, true, false)
        askLater()
    }

    /// Asked for by you, or by itself while it can't be read.
    func tryAgain() async {
        again?.cancel()
        again = nil
        if folderUnread { await lookAtFolder?() } else if let place { await look(place) }
    }

    private func askLater() {
        again?.cancel()
        again = Task { [weak self, every] in
            try? await Task.sleep(for: every)
            guard !Task.isCancelled, let self else { return }
            // From here on it's the look itself: the next one begun doesn't call it off, nor its request with it.
            again = nil
            await tryAgain()
        }
    }

    /// What you've just saved, for the place it was saved for.
    func answered(_ now: CheckoutSetupDTO, at place: String) {
        guard place == self.place else { return }
        (view, failed, folderUnread, known) = (now, false, false, true)
    }

    /// An older machine has none to say, which is an answer.
    static func answers(_ said: APIError) -> Bool {
        switch said {
        case .notFound, .server(status: 400, _), .server(status: 501, _): true
        default: false
        }
    }

    private func look(_ place: String) async {
        guard let ask else { return }
        again?.cancel()
        let answer = await InTime.ask(limit, ask, late: { [weak self] now in
            // Said already that it couldn't be read, and it's here after all.
            guard let self, place == self.place, failed, !folderUnread else { return }
            again?.cancel()
            took(now)
        })
        // It was for a folder or a machine since changed.
        guard place == self.place else { return }
        slow = false
        switch answer {
        case .success(let now): took(now)
        case .failure(let error) where Self.answers(APIError.wrap(error)): took(nil)
        case .failure:
            failed = true
            askLater()
        }
    }

    private func took(_ now: CheckoutSetupDTO?) { (view, failed, known) = (now?.project == nil ? nil : now, false, true) }
}
