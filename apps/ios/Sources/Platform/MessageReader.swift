import AVFoundation
import NaturalLanguage
import Observation

/// Read Aloud: an agent's message spoken aloud. By the host's reading subscription when it has
/// one (`voice` 2: a voice like Groq's Orpheus, a piece at a time, the next fetched while one
/// plays), for the passages in a language it speaks; by this device's own voices
/// (`AVSpeechSynthesizer`) for the rest, and for all of it when the host can't. One for the
/// app, so starting a message stops the one before; other audio ducks while it speaks, and a
/// call, dictation or a video stops it.
@MainActor @Observable
final class MessageReader {
    static let shared = MessageReader()

    /// The message being read, by the id it was started with; nil when quiet.
    private(set) var reading: String?

    /// A host that may read for this device; its Voice settings say whether it does.
    struct Host: Sendable {
        let api: APIClient
    }

    @ObservationIgnored private let synthesizer = AVSpeechSynthesizer()
    @ObservationIgnored private let delegate = Delegate()
    @ObservationIgnored private let playerDelegate = PlayerDelegate()
    /// The message being read, passage by passage.
    @ObservationIgnored private var run: Task<Void, Never>?
    /// What's being said now, on the device or from the host, and the wait for its end.
    @ObservationIgnored private var utterance: AVSpeechUtterance?
    @ObservationIgnored private var player: AVAudioPlayer?
    /// Resumed with whether it was said (host audio that couldn't play wasn't).
    @ObservationIgnored private var said: CheckedContinuation<Bool, Never>?
    /// The host's pieces being fetched for the message being read, cancelled with it.
    @ObservationIgnored private var fetches: [Task<Data, any Error>] = []
    @ObservationIgnored private var interruption: (any NSObjectProtocol)?
    /// The audio session is active for reading, and is ours to give back.
    @ObservationIgnored private var holdsSession = false

    private init() {
        synthesizer.delegate = delegate
        delegate.ended = { [weak self] utterance in self?.ended(utterance) }
        playerDelegate.ended = { [weak self] player, played in self?.ended(player, played: played) }
        interruption = NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { note in
            guard (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init(rawValue:)) == .began else { return }
            MainActor.assumeIsolated { MessageReader.shared.stop() }
        }
    }

    /// Reads a message's passages (`Spoken`) from the start, or stops it if it's the one being
    /// read. False when it can't start: dictation is listening.
    @discardableResult
    func toggle(_ passages: [String], id: String, preferences: DevicePreferences.ReadAloud, host: Host? = nil, fellBack: @escaping @MainActor (String) -> Void = { _ in }) -> Bool {
        if reading == id {
            stop()
            return true
        }
        return read(passages, id: id, preferences: preferences, host: host, fellBack: fellBack)
    }

    /// False, and nothing changed, while dictation listens in any window: the session is its,
    /// and a playback one would take its microphone away. `fellBack`: the host's reading failed
    /// partway, and this device reads the rest; it's told why.
    @discardableResult
    func read(_ passages: [String], id: String, preferences: DevicePreferences.ReadAloud, host: Host? = nil, fellBack: @escaping @MainActor (String) -> Void = { _ in }) -> Bool {
        guard !VoiceCapture.isListening else { return false }
        halt()
        guard !passages.isEmpty else {
            stop()
            return true
        }
        let session = AVAudioSession.sharedInstance()
        // Heard with the ringer switch off, as a message you asked to hear is; a podcast
        // pauses and music ducks under it.
        try? session.setCategory(.playback, mode: .spokenAudio, options: [.duckOthers, .interruptSpokenAudioAndMixWithOthers])
        try? session.setActive(true)
        holdsSession = true
        reading = id
        run = Task { [weak self] in
            await self?.perform(passages, preferences: preferences, host: host, fellBack: fellBack)
            // Stopped, or another message took over: that one's own.
            guard let self, !Task.isCancelled else { return }
            reading = nil
            run = nil
            fetches = []
            release()
        }
        return true
    }

    /// `handingOver`: something else (dictation, a video) is taking the audio session, and
    /// gives it back itself; ours mustn't end theirs when the cancelled passage reports in.
    func stop(handingOver: Bool = false) {
        reading = nil
        if handingOver { holdsSession = false }
        let speaking = synthesizer.isSpeaking
        halt()
        // A passage cut off reports in after this; the session goes back once it has.
        if !speaking { release() }
    }

    /// Whatever is being said ends now, and the message after it isn't read.
    private func halt() {
        run?.cancel()
        run = nil
        for task in fetches { task.cancel() }
        fetches = []
        player?.stop()
        player = nil
        utterance = nil
        synthesizer.stopSpeaking(at: .immediate)
        finish()
    }

    // MARK: Reading a message

    private struct Piece {
        let text: String
        let language: String
        /// For the host's reading subscription.
        let host: Bool
    }

    private func perform(_ passages: [String], preferences: DevicePreferences.ReadAloud, host: Host?, fellBack: @MainActor (String) -> Void) async {
        let language = Self.language(of: passages.joined(separator: "\n"))
        // Asked each time, so a change in Settings counts from the next message on.
        var reader: (api: APIClient, reading: VoiceSettings.Reading)?
        if let host {
            do {
                if let reading = try await host.api.voiceSettings().reading { reader = (host.api, reading) }
            } catch {
                // A host that reads nothing is said nothing about; one that couldn't answer is.
                guard !Task.isCancelled else { return }
                if let message = APIError.shown(error) { fellBack(message) }
            }
        }
        guard !Task.isCancelled else { return }
        // Passages the host reads, one after another, go together: a few sentences a request,
        // not one request a heading (its provider may take only ten a minute).
        var pieces: [Piece] = []
        var together: [String] = []
        func send() {
            pieces += Spoken.pieces(Spoken.joined(together), max: reader?.reading.maxChars ?? 200).map { Piece(text: $0, language: language, host: true) }
            together = []
        }
        for passage in passages {
            let spoken = Self.language(of: passage, else: language)
            if let reader, reader.reading.speaks(spoken) {
                together.append(passage)
            } else {
                send()
                pieces.append(Piece(text: passage, language: spoken, host: false))
            }
        }
        send()
        var fetching: [Int: Task<Data, any Error>] = [:]
        defer { for task in fetching.values { task.cancel() } }
        var hostReads = reader != nil
        for (i, piece) in pieces.enumerated() {
            guard !Task.isCancelled else { return }
            if hostReads, piece.host, let reader {
                // This piece and the next two the host reads, so each is in before it's due.
                for j in pieces.indices[i...].filter({ pieces[$0].host }).prefix(3) where fetching[j] == nil {
                    let task = Self.fetch(pieces[j].text, from: reader.api)
                    fetching[j] = task
                    fetches.append(task)
                }
                do {
                    let audio = try await fetching[i]!.value
                    fetching[i] = nil
                    try await play(audio, speed: preferences.speed)
                    continue
                } catch {
                    guard !Task.isCancelled else { return }
                    // The rest is read here, without asking again piece by piece.
                    hostReads = false
                    for task in fetching.values { task.cancel() }
                    fetching = [:]
                    fellBack(error is Unplayable ? "its audio couldn’t be played" : APIError.wrap(error).message)
                }
            }
            await say(piece.text, language: piece.language, preferences: preferences)
        }
    }

    /// A piece read by the host. Its provider's own limit (Groq's free plan takes ten a minute)
    /// is waited out a few times, as long as it says, before the device takes over.
    private nonisolated static func fetch(_ text: String, from api: APIClient) -> Task<Data, any Error> {
        Task {
            var waited = 0
            while true {
                do {
                    return try await api.speak(text)
                } catch APIError.tooManyAttempts(let message) where waited < 3 {
                    waited += 1
                    try await Task.sleep(for: .seconds(VoiceSettings.Reading.retryAfter(message) ?? Double(waited * 2)))
                }
            }
        }
    }

    /// A passage said by this device's own voice.
    private func say(_ text: String, language: String, preferences: DevicePreferences.ReadAloud) async {
        guard !Task.isCancelled else { return }
        let u = AVSpeechUtterance(string: text)
        u.voice = Self.voice(for: language, chosen: preferences.voices)
        u.rate = Self.rate(preferences.speed)
        u.postUtteranceDelay = 0.15
        utterance = u
        _ = await withCheckedContinuation { (c: CheckedContinuation<Bool, Never>) in
            said = c
            synthesizer.speak(u)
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
        let played = await withCheckedContinuation { (c: CheckedContinuation<Bool, Never>) in
            said = c
            if !p.play() { finish(said: false) }
        }
        if player === p { player = nil }
        if !played, !Task.isCancelled { throw Unplayable() }
    }

    /// What's being said is over: the message goes on (or, `said` false, is read here instead).
    private func finish(said ok: Bool = true) {
        let c = said
        said = nil
        c?.resume(returning: ok)
    }

    private func ended(_ u: AVSpeechUtterance) {
        if u === utterance {
            utterance = nil
            finish()
        }
        // A passage cut off reports in after a new message has started: leave that be.
        if reading == nil, !synthesizer.isSpeaking { release() }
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
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    // MARK: Voices

    /// Speeds as the synthesizer takes them (0…1, its default 0.5).
    static func rate(_ speed: DevicePreferences.ReadAloud.Speed) -> Float {
        switch speed {
        case .slower: 0.42
        case .normal: AVSpeechUtteranceDefaultSpeechRate
        case .faster: 0.56
        case .fastest: 0.62
        }
    }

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
            // A base code (`zh`, not `zh-Hans`), as voices and Settings know languages.
            return Locale(identifier: found.rawValue).language.languageCode?.identifier ?? found.rawValue
        }
        return fallback ?? Locale.current.language.languageCode?.identifier ?? "en"
    }

    /// The voice chosen for a language, or the best installed: Premium over Enhanced over
    /// the default, the device's own region first, never a novelty voice.
    static func voice(for language: String, chosen: [String: String]) -> AVSpeechSynthesisVoice? {
        if let id = chosen[language], let voice = AVSpeechSynthesisVoice(identifier: id) { return voice }
        return voices(for: language).first
    }

    /// The voices that speak a language here, best first.
    static func voices(for language: String) -> [AVSpeechSynthesisVoice] {
        let region = Locale.current.region?.identifier
        return AVSpeechSynthesisVoice.speechVoices()
            .filter { Locale(identifier: $0.language).language.languageCode?.identifier == language }
            .filter { !$0.voiceTraits.contains(.isNoveltyVoice) && !$0.voiceTraits.contains(.isPersonalVoice) }
            .sorted { a, b in
                if a.quality != b.quality { return a.quality.rawValue > b.quality.rawValue }
                let ah = Locale(identifier: a.language).region?.identifier == region, bh = Locale(identifier: b.language).region?.identifier == region
                if ah != bh { return ah }
                return a.name < b.name
            }
    }

    /// The synthesizer's callbacks, which come on its own queue.
    private final class Delegate: NSObject, AVSpeechSynthesizerDelegate, @unchecked Sendable {
        @MainActor var ended: (AVSpeechUtterance) -> Void = { _ in }

        func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) { end(utterance) }
        func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) { end(utterance) }

        private func end(_ utterance: AVSpeechUtterance) {
            let ended = Ended(utterance)
            Task { @MainActor in self.ended(ended.value) }
        }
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

    /// What's been said, taken to the main actor and only compared there.
    private struct Ended<Value>: @unchecked Sendable {
        let value: Value
        init(_ value: Value) { self.value = value }
    }
}
