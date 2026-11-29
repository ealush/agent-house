import Foundation

// Voice dictation's shapes (`apps/server/server/voice.ts`, `docs/spec/14-voice.md`).
// Read leniently: a host from before a field was added still decodes.

/// How a dictation's words are tidied before they go into the box.
enum VoiceStyle: String, Codable, CaseIterable, Sendable, Identifiable {
    /// The words as said.
    case verbatim
    /// Fillers, false starts and repeats out; punctuation fixed.
    case clean
    /// Clean, and a long message in paragraphs and lists.
    case structured

    var id: String { rawValue }
    var title: String {
        switch self {
        case .verbatim: "As Said"
        case .clean: "Clean"
        case .structured: "Structured"
        }
    }
    var summary: String {
        switch self {
        case .verbatim: "Your words exactly as the speech model heard them."
        case .clean: "Fillers and false starts out, punctuation fixed, your meaning kept."
        case .structured: "Clean, and a long message in paragraphs and lists."
        }
    }
}

/// The host's Voice settings (`GET /api/voice`).
struct VoiceSettings: Codable, Equatable, Sendable {
    /// A subscription doing one of voice's jobs, by the name it has now.
    struct Pick: Codable, Equatable, Sendable {
        let subscriptionId: String
        let name: String
        let model: String
    }
    /// Who reads messages aloud for this device, when the host does (`voice` 2).
    struct Reading: Codable, Equatable, Sendable {
        let subscriptionId: String
        let name: String
        let model: String
        let voice: String
        /// The most one `speak` may hold.
        let maxChars: Int
        /// The languages its model speaks (ISO 639-1); empty for any.
        let languages: [String]
        /// How its voice reads: a direction sent before each piece ("warm"); nil for none, and
        /// from a host before `voice` 3.
        let narration: String?
        /// The narrations offered for its model; empty when it takes none.
        let narrations: [String]

        init(subscriptionId: String, name: String, model: String, voice: String, maxChars: Int, languages: [String], narration: String? = nil, narrations: [String] = []) {
            self.subscriptionId = subscriptionId
            self.name = name
            self.model = model
            self.voice = voice
            self.maxChars = maxChars
            self.languages = languages
            self.narration = narration
            self.narrations = narrations
        }

        init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            subscriptionId = try c.decode(String.self, forKey: .subscriptionId)
            name = try c.decode(String.self, forKey: .name)
            model = try c.decode(String.self, forKey: .model)
            voice = try c.decode(String.self, forKey: .voice)
            maxChars = max(1, try c.decodeIfPresent(Int.self, forKey: .maxChars) ?? 200)
            languages = try c.decodeIfPresent([String].self, forKey: .languages) ?? []
            narration = try c.decodeIfPresent(String.self, forKey: .narration)
            narrations = try c.decodeIfPresent([String].self, forKey: .narrations) ?? []
        }

        /// Whether it reads a passage in this language.
        func speaks(_ language: String) -> Bool { languages.isEmpty || languages.contains(language) }

        /// How long a provider's limit asks to wait, in seconds: "try again in 6.5s", "in 450ms",
        /// or a day's limit's "in 14m24s"; nil when it doesn't say.
        static func retryAfter(_ message: String) -> Double? {
            guard let match = message.firstMatch(of: /try again in (?:([0-9]+)h)?(?:([0-9]+)m(?!s))?(?:([0-9]+(?:\.[0-9]+)?)(ms|s))?\b/) else { return nil }
            let (_, hours, minutes, amount, unit) = match.output
            guard hours != nil || minutes != nil || amount != nil else { return nil }
            let rest = amount.flatMap { Double($0) }.map { unit == "ms" ? $0 / 1000 : $0 } ?? 0
            return max(0.2, (hours.flatMap { Double($0) } ?? 0) * 3600 + (minutes.flatMap { Double($0) } ?? 0) * 60 + rest)
        }

        /// Whether a provider's limit is the day's (Groq: "tokens per day (TPD)").
        static func isDaily(_ message: String) -> Bool { message.localizedCaseInsensitiveContains("per day") }

        /// A message stopped by its provider's limit, and when to try again: "Groq’s daily limit
        /// is reached: try again in 30 minutes".
        static func limitReached(by name: String, wait seconds: Double, daily: Bool = false) -> String {
            let when = switch seconds {
            case ..<60: "\(Int(seconds.rounded(.up))) seconds"
            case ..<5400: "\(Int((seconds / 60).rounded(.up))) minutes"
            default: "\(Int((seconds / 3600).rounded(.up))) hours"
            }
            return "\(name)’s \(daily ? "daily " : "")limit is reached: try again in \(when)"
        }
    }
    var speech: Pick?
    var cleanup: Pick?
    var reading: Reading?
    var style: VoiceStyle
    /// `auto`, or an ISO 639-1 code (`en`, `he`).
    var language: String
    var vocabulary: [String]
    var maxBytes: Int

    init(speech: Pick? = nil, cleanup: Pick? = nil, reading: Reading? = nil, style: VoiceStyle = .clean, language: String = "auto", vocabulary: [String] = [], maxBytes: Int = 25 * 1024 * 1024) {
        self.speech = speech
        self.cleanup = cleanup
        self.reading = reading
        self.style = style
        self.language = language
        self.vocabulary = vocabulary
        self.maxBytes = maxBytes
    }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        speech = try c.decodeIfPresent(Pick.self, forKey: .speech)
        cleanup = try c.decodeIfPresent(Pick.self, forKey: .cleanup)
        reading = try c.decodeIfPresent(Reading.self, forKey: .reading)
        style = (try? c.decodeIfPresent(VoiceStyle.self, forKey: .style)) ?? .clean
        language = try c.decodeIfPresent(String.self, forKey: .language) ?? "auto"
        vocabulary = try c.decodeIfPresent([String].self, forKey: .vocabulary) ?? []
        maxBytes = try c.decodeIfPresent(Int.self, forKey: .maxBytes) ?? 25 * 1024 * 1024
    }

    /// The language to listen for on this device: the host's choice, else the device's own.
    var locale: Locale { language == "auto" ? .current : Locale(identifier: language) }
}

/// A change to the Voice settings (`PUT /api/voice`): only what's set is sent. For `speech`,
/// `cleanup` and `reading`, `.some(nil)` turns that job off.
struct VoiceChange: Encodable, Equatable, Sendable {
    struct Pick: Encodable, Equatable, Sendable {
        let subscriptionId: String
        let model: String
    }
    struct ReadingPick: Encodable, Equatable, Sendable {
        let subscriptionId: String
        let model: String
        let voice: String
        /// Left out: the host keeps the one it had; `.some(nil)`: none.
        var narration: String?? = nil

        private enum CodingKeys: String, CodingKey { case subscriptionId, model, voice, narration }

        func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(subscriptionId, forKey: .subscriptionId)
            try c.encode(model, forKey: .model)
            try c.encode(voice, forKey: .voice)
            if let narration { if let narration { try c.encode(narration, forKey: .narration) } else { try c.encodeNil(forKey: .narration) } }
        }
    }
    var speech: Pick??
    var cleanup: Pick??
    var reading: ReadingPick??
    var style: VoiceStyle?
    var language: String?
    var vocabulary: [String]?

    init(speech: Pick?? = nil, cleanup: Pick?? = nil, reading: ReadingPick?? = nil, style: VoiceStyle? = nil, language: String? = nil, vocabulary: [String]? = nil) {
        self.speech = speech
        self.cleanup = cleanup
        self.reading = reading
        self.style = style
        self.language = language
        self.vocabulary = vocabulary
    }

    private enum CodingKeys: String, CodingKey { case speech, cleanup, reading, style, language, vocabulary }

    func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        if let speech { if let speech { try c.encode(speech, forKey: .speech) } else { try c.encodeNil(forKey: .speech) } }
        if let cleanup { if let cleanup { try c.encode(cleanup, forKey: .cleanup) } else { try c.encodeNil(forKey: .cleanup) } }
        if let reading { if let reading { try c.encode(reading, forKey: .reading) } else { try c.encodeNil(forKey: .reading) } }
        try c.encodeIfPresent(style, forKey: .style)
        try c.encodeIfPresent(language, forKey: .language)
        try c.encodeIfPresent(vocabulary, forKey: .vocabulary)
    }
}

/// The text-to-speech models a subscription's endpoint lists, and each one's voices, best
/// first (`POST /api/voice/models` with `kind: reading`). No voices: any name is taken.
struct ReadingModels: Decodable, Equatable, Sendable {
    let models: [String]
    let voices: [String: [String]]

    init(models: [String], voices: [String: [String]]) {
        self.models = models
        self.voices = voices
    }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        models = try c.decodeIfPresent([String].self, forKey: .models) ?? []
        voices = try c.decodeIfPresent([String: [String]].self, forKey: .voices) ?? [:]
    }

    private enum CodingKeys: String, CodingKey { case models, voices }
}

/// What the host heard in a recording (`POST /api/voice/dictate`).
struct DictationResult: Decodable, Equatable, Sendable {
    /// What the speech model heard.
    let raw: String
    /// What goes into the box: `raw` tidied, or `raw` itself.
    let text: String
    /// The speech subscription's name.
    let speech: String?
    /// The cleanup subscription's name; nil when nothing tidied it.
    let cleanedBy: String?
    /// Why a cleanup that was asked for didn't happen (`text` is then `raw`).
    let cleanupError: String?
    let seconds: Double?
}

/// Text written on the device, tidied by the host (`POST /api/voice/refine`).
struct RefinedText: Decodable, Equatable, Sendable {
    let text: String
    let cleanedBy: String
}
