import AVFoundation
import NaturalLanguage
import Observation

/// Read Aloud: an agent's message read aloud by the host's reading subscription (`voice` 2: a
/// voice like Groq's Orpheus), a piece at a time. Only the piece being played and the next are
/// asked for, so a message stopped partway costs no more than that. Never this device's own
/// voices: they read a technical message too badly to be worth hearing. One for the app, so
/// starting a message stops the one before; other audio ducks while it plays, and a call,
/// dictation or a video stops it.
@MainActor @Observable
final class MessageReader {
    static let shared = MessageReader()

    /// The message being read, by the id it was started with; nil when quiet.
    private(set) var reading: String?
    /// What the message being read is doing now.
    private(set) var phase: Phase = .loading

    enum Phase: Equatable, Sendable {
        /// Its next piece is being made by the host's provider.
        case loading
        case playing
        /// Its provider's own limit is being waited out (Groq's free plan reads 1,200
        /// characters a minute), by the provider's name.
        case waiting(String)
    }

    /// The host that reads for this device; its Voice settings say with what.
    struct Host: Sendable {
        let api: APIClient
    }

    /// What the reader tells the person: why it stopped or what it skipped.
    struct Notice: Sendable {
        let text: String
        let error: Bool
    }

    @ObservationIgnored private let playerDelegate = PlayerDelegate()
    /// The message being read, piece by piece.
    @ObservationIgnored private var run: Task<Void, Never>?
    @ObservationIgnored private var player: AVAudioPlayer?
    /// Resumed with whether the piece was played to its end.
    @ObservationIgnored private var said: CheckedContinuation<Bool, Never>?
    /// The pieces being fetched for the message being read, cancelled with it.
    @ObservationIgnored private var fetches: [Task<Data, any Error>] = []
    @ObservationIgnored private var interruption: (any NSObjectProtocol)?
    /// The audio session is active for reading, and is ours to give back.
    @ObservationIgnored private var holdsSession = false

    /// The longest a provider's limit is waited out before the message stops; Groq's per-minute
    /// one asks for a few seconds, its daily one for many minutes.
    static let longestWait: Double = 20

    private init() {
        playerDelegate.ended = { [weak self] player, played in self?.ended(player, played: played) }
        #if !targetEnvironment(macCatalyst)
        interruption = NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { note in
            guard (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init(rawValue:)) == .began else { return }
            MainActor.assumeIsolated { MessageReader.shared.stop() }
        }
        #endif
    }

    /// Reads a message's passages (`Spoken`) from the start, or stops it if it's the one being
    /// read. False when it can't start: dictation is listening.
    @discardableResult
    func toggle(_ passages: [String], id: String, preferences: DevicePreferences.ReadAloud, host: Host, told: @escaping @MainActor (Notice) -> Void = { _ in }) -> Bool {
        if reading == id {
            stop()
            return true
        }
        return read(passages, id: id, preferences: preferences, host: host, told: told)
    }

    /// False, and nothing changed, while dictation listens in any window: the session is its,
    /// and a playback one would take its microphone away. `told`: why it stopped short, or what
    /// it left out.
    @discardableResult
    func read(_ passages: [String], id: String, preferences: DevicePreferences.ReadAloud, host: Host, told: @escaping @MainActor (Notice) -> Void = { _ in }) -> Bool {
        guard !VoiceCapture.isListening else { return false }
        halt()
        guard !passages.isEmpty else {
            stop()
            return true
        }
        begin(id) { [weak self] in await self?.perform(passages, preferences: preferences, host: host, told: told) }
        return true
    }

    /// Plays a sample the app ships (`ReadAloudSamples`), as a message is read: the pill, Stop,
    /// the speed. False while dictation listens.
    @discardableResult
    func play(sample url: URL, id: String, preferences: DevicePreferences.ReadAloud, told: @escaping @MainActor (Notice) -> Void = { _ in }) -> Bool {
        guard !VoiceCapture.isListening else { return false }
        halt()
        begin(id) { [weak self] in
            do {
                try await self?.play(Data(contentsOf: url), speed: preferences.speed)
            } catch {
                if !Task.isCancelled { told(Notice(text: "The sample couldn’t be played", error: true)) }
            }
        }
        return true
    }

    private func begin(_ id: String, _ work: @escaping @MainActor () async -> Void) {
        #if !targetEnvironment(macCatalyst)
        let session = AVAudioSession.sharedInstance()
        // Heard with the ringer switch off, as a message you asked to hear is; a podcast
        // pauses and music ducks under it.
        try? session.setCategory(.playback, mode: .spokenAudio, options: [.duckOthers, .interruptSpokenAudioAndMixWithOthers])
        try? session.setActive(true)
        holdsSession = true
        #endif
        reading = id
        phase = .loading
        run = Task { [weak self] in
            await work()
            // Stopped, or another message took over: that one's own.
            guard let self, !Task.isCancelled else { return }
            reading = nil
            run = nil
            fetches = []
            release()
        }
    }

    /// `handingOver`: something else (dictation, a video) is taking the audio session, and
    /// gives it back itself.
    func stop(handingOver: Bool = false) {
        reading = nil
        if handingOver { holdsSession = false }
        halt()
        release()
    }

    /// Whatever is being played ends now, and nothing after it is asked for.
    private func halt() {
        run?.cancel()
        run = nil
        for task in fetches { task.cancel() }
        fetches = []
        player?.stop()
        player = nil
        finish(said: false)
    }

    // MARK: Reading a message

    private func perform(_ passages: [String], preferences: DevicePreferences.ReadAloud, host: Host, told: @MainActor (Notice) -> Void) async {
        // Asked each time, so a change in Settings counts from the next message on.
        let reading: VoiceSettings.Reading
        do {
            guard let found = try await host.api.voiceSettings().reading else {
                if !Task.isCancelled { told(Notice(text: "Pick a voice to read aloud in Settings → Voice", error: true)) }
                return
            }
            reading = found
        } catch {
            if let message = APIError.shown(error), !Task.isCancelled { told(Notice(text: message, error: true)) }
            return
        }
        guard !Task.isCancelled else { return }
        // Only what its voice speaks: Orpheus reads English, and anything else in it is noise.
        let language = Self.language(of: passages.joined(separator: "\n"))
        let read = passages.filter { reading.speaks(Self.language(of: $0, else: language)) }
        if read.count < passages.count {
            let spoken = Self.languageNames(reading.languages)
            told(Notice(text: read.isEmpty ? "\(reading.name)’s voice reads only \(spoken)" : "Left out what isn’t in \(spoken): \(reading.name)’s voice reads only that", error: read.isEmpty))
            guard !read.isEmpty else { return }
        }
        // Passages go together as sentences: a few a request, not one request a heading (its
        // provider may take only a hundred a day).
        let pieces = Spoken.pieces(Spoken.joined(read), max: reading.maxChars)
        var fetching: [Int: Task<Data, any Error>] = [:]
        defer { for task in fetching.values { task.cancel() } }
        func ask(_ j: Int) {
            let task = Self.fetch(pieces[j], from: host.api)
            fetching[j] = task
            fetches.append(task)
        }
        for i in pieces.indices {
            guard !Task.isCancelled else { return }
            // This piece and the next, so the next is in by the time this one ends, and no
            // more than that is paid for if it's stopped.
            for j in i...min(i + 1, pieces.count - 1) where fetching[j] == nil { ask(j) }
            // Between pieces, only a wait you'd notice says it's loading.
            let loading = Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(300))
                if !Task.isCancelled { self?.phase = .loading }
            }
            defer { loading.cancel() }
            do {
                var waits = 0
                var audio: Data?
                while audio == nil {
                    do {
                        audio = try await fetching[i]!.value
                    } catch let limit as Limited where limit.seconds <= Self.longestWait && waits < 3 {
                        waits += 1
                        loading.cancel()
                        phase = .waiting(reading.name)
                        try await Task.sleep(for: .seconds(limit.seconds))
                        phase = .loading
                        ask(i)
                    }
                }
                loading.cancel()
                fetching[i] = nil
                try await play(audio!, speed: preferences.speed)
            } catch {
                guard !Task.isCancelled else { return }
                told(Notice(text: Self.reason(error, by: reading.name), error: true))
                return
            }
        }
    }

    /// Why a message stopped partway, as said in its toast.
    private static func reason(_ error: any Error, by name: String) -> String {
        switch error {
        case let limit as Limited: VoiceSettings.Reading.limitReached(by: name, wait: limit.seconds, daily: limit.daily)
        case is Unplayable: "Stopped: \(name)’s audio couldn’t be played"
        default: "Stopped: " + APIError.wrap(error).message
        }
    }

    /// The provider's own limit, and how long it asks to wait (Groq says "try again in 6s", or
    /// for its free plan's 3,600 characters a day, "in 30m0s").
    private struct Limited: Error {
        let seconds: Double
        let daily: Bool
    }

    /// A piece read by the host.
    private nonisolated static func fetch(_ text: String, from api: APIClient) -> Task<Data, any Error> {
        Task {
            do {
                return try await api.speak(text)
            } catch APIError.tooManyAttempts(let message) {
                throw Limited(seconds: VoiceSettings.Reading.retryAfter(message) ?? 2, daily: VoiceSettings.Reading.isDaily(message))
            }
        }
    }

    /// Host audio that wouldn't start, or stopped short.
    private struct Unplayable: Error {}

    /// A piece of the host's audio played; `Unplayable` when it wouldn't start or stopped short.
    private func play(_ audio: Data, speed: DevicePreferences.ReadAloud.Speed) async throws {
        guard !Task.isCancelled else { return }
        let p = try AVAudioPlayer(data: audio)
        p.delegate = playerDelegate
        p.enableRate = true
        p.rate = Self.playbackRate(speed)
        player = p
        phase = .playing
        let played = await withCheckedContinuation { (c: CheckedContinuation<Bool, Never>) in
            said = c
            if !p.play() { finish(said: false) }
        }
        if player === p { player = nil }
        if !played, !Task.isCancelled { throw Unplayable() }
    }

    /// The piece being played is over: the message goes on, or (`said` false) stops.
    private func finish(said ok: Bool = true) {
        let c = said
        said = nil
        c?.resume(returning: ok)
    }

    private func ended(_ p: AVAudioPlayer, played: Bool) {
        guard p === player else { return }
        player = nil
        finish(said: played)
    }

    /// Other audio comes back.
    private func release() {
        guard holdsSession else { return }
        holdsSession = false
        #if !targetEnvironment(macCatalyst)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        #endif
    }

    // MARK: Languages and speeds

    /// Speeds for the host's audio, played faster or slower at its own pitch.
    static func playbackRate(_ speed: DevicePreferences.ReadAloud.Speed) -> Float {
        switch speed {
        case .slower: 0.85
        case .normal: 1
        case .faster: 1.2
        case .fastest: 1.4
        }
    }

    /// The language a passage is in, by its words: a short one ("Done.") is too little to
    /// tell, and reads in the message's language.
    static func language(of text: String, else fallback: String? = nil) -> String {
        let recognizer = NLLanguageRecognizer()
        recognizer.processString(text)
        if let (found, likely) = recognizer.languageHypotheses(withMaximum: 1).first, likely > 0.8, text.count >= 24 || fallback == nil {
            // A base code (`zh`, not `zh-Hans`), as Settings knows languages.
            return Locale(identifier: found.rawValue).language.languageCode?.identifier ?? found.rawValue
        }
        return fallback ?? Locale.current.language.languageCode?.identifier ?? "en"
    }

    /// "English", "English and Arabic": the languages a voice reads, by their names here.
    static func languageNames(_ codes: [String]) -> String {
        let names = codes.map { Locale.current.localizedString(forLanguageCode: $0) ?? $0 }
        return names.isEmpty ? "its languages" : ListFormatter.localizedString(byJoining: names)
    }

    /// The host's audio's callbacks (a piece played to its end, or one that couldn't be).
    private final class PlayerDelegate: NSObject, AVAudioPlayerDelegate, @unchecked Sendable {
        @MainActor var ended: (AVAudioPlayer, Bool) -> Void = { _, _ in }

        func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) { end(player, flag) }
        func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: (any Error)?) { end(player, false) }

        private func end(_ player: AVAudioPlayer, _ played: Bool) {
            let ended = Ended(player)
            Task { @MainActor in self.ended(ended.value, played) }
        }
    }

    /// What's been played, taken to the main actor and only compared there.
    private struct Ended<Value>: @unchecked Sendable {
        let value: Value
        init(_ value: Value) { self.value = value }
    }
}
