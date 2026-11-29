import Foundation

/// The Read Aloud samples the app ships (`App/ReadAloudSamples`, made once by
/// `scripts/read-aloud-samples.mjs` through Groq): one sentence in each of Groq's English
/// Orpheus voices and each of its narrations, so Settings plays a voice as it's picked without
/// asking the host or spending its provider's quota. Anything else is asked of the host.
enum ReadAloudSamples {
    /// What every sample says, and what the host is asked to read for one that isn't shipped.
    static let sentence = "The tests pass, and the fix is on its branch. Want me to open the pull request, or keep going?"

    static let model = "canopylabs/orpheus-v1-english"
    static let voices = ["diana", "hannah", "autumn", "troy", "austin", "daniel"]
    static let narrations = ["warm", "friendly", "calm", "professionally"]

    /// The shipped sample's resource name for a reading, as `scripts/read-aloud-samples.mjs`
    /// names it ("diana-warm"); nil when none was made for it.
    static func name(for reading: VoiceSettings.Reading) -> String? {
        guard reading.model == model, voices.contains(reading.voice), let narration = reading.narration, narrations.contains(narration) else { return nil }
        return "\(reading.voice)-\(narration)"
    }

    /// A narration as Settings lists it: "Professional", not the direction's "professionally".
    static func label(_ narration: String) -> String {
        narration == "professionally" ? "Professional" : narration.prefix(1).uppercased() + narration.dropFirst()
    }
}
