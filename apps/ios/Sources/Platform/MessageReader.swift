import AVFoundation
import NaturalLanguage
import Observation

/// Read Aloud: an agent's message spoken by this device's own voices (`AVSpeechSynthesizer`).
/// Nothing leaves the device. One for the app, so starting a message stops the one before;
/// other audio ducks while it speaks, and a call, dictation or a video stops it.
@MainActor @Observable
final class MessageReader {
    static let shared = MessageReader()

    /// The message being read, by the id it was started with; nil when quiet.
    private(set) var reading: String?

    @ObservationIgnored private let synthesizer = AVSpeechSynthesizer()
    @ObservationIgnored private let delegate = Delegate()
    /// The message's last passage: once it's said, the message is done. Held, so a passage
    /// cancelled before it can't come back as a new one at its address.
    @ObservationIgnored private var last: AVSpeechUtterance?
    @ObservationIgnored private var interruption: (any NSObjectProtocol)?
    /// The audio session is active for reading, and is ours to give back.
    @ObservationIgnored private var holdsSession = false

    private init() {
        synthesizer.delegate = delegate
        delegate.ended = { [weak self] utterance in self?.ended(utterance) }
        interruption = NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { note in
            guard (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init(rawValue:)) == .began else { return }
            MainActor.assumeIsolated { MessageReader.shared.stop() }
        }
    }

    /// Reads a message's passages (`Spoken`) from the start, or stops it if it's the one being
    /// read. False when it can't start: dictation is listening.
    @discardableResult
    func toggle(_ passages: [String], id: String, preferences: DevicePreferences.ReadAloud) -> Bool {
        if reading == id {
            stop()
            return true
        }
        return read(passages, id: id, preferences: preferences)
    }

    /// False, and nothing changed, while dictation listens in any window: the session is its,
    /// and a playback one would take its microphone away.
    @discardableResult
    func read(_ passages: [String], id: String, preferences: DevicePreferences.ReadAloud) -> Bool {
        guard !VoiceCapture.isListening else { return false }
        synthesizer.stopSpeaking(at: .immediate)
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
        let language = Self.language(of: passages.joined(separator: "\n"))
        for passage in passages {
            let u = AVSpeechUtterance(string: passage)
            u.voice = Self.voice(for: Self.language(of: passage, else: language), chosen: preferences.voices)
            u.rate = Self.rate(preferences.speed)
            u.postUtteranceDelay = 0.15
            synthesizer.speak(u)
            last = u
        }
        reading = id
        return true
    }

    /// `handingOver`: something else (dictation, a video) is taking the audio session, and
    /// gives it back itself; ours mustn't end theirs when the cancelled passage reports in.
    func stop(handingOver: Bool = false) {
        reading = nil
        last = nil
        if handingOver { holdsSession = false }
        if synthesizer.isSpeaking { synthesizer.stopSpeaking(at: .immediate) } else { release() }
    }

    private func ended(_ utterance: AVSpeechUtterance) {
        if utterance === last {
            reading = nil
            last = nil
        }
        // The cancelled message's own end arrives after a new one has started: leave it be.
        if reading == nil, !synthesizer.isSpeaking { release() }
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
            let ended = Ended(utterance: utterance)
            Task { @MainActor in self.ended(ended.utterance) }
        }
    }

    /// A passage that's been said, taken to the main actor and only compared there.
    private struct Ended: @unchecked Sendable {
        let utterance: AVSpeechUtterance
    }
}
