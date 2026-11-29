import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

/// A host whose Voice settings take what they're given, with a Groq and a Claude subscription.
private final class SettingsHost: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    var subscriptions: [[String: Any]] = [
        ["id": "s1", "name": "Claude", "baseUrl": "https://api.anthropic.com/v1", "model": "claude-sonnet-5-5", "hasKey": true, "keyHint": "sk-…x", "isDefault": true, "envName": NSNull()],
        ["id": "s2", "name": "Groq", "baseUrl": "https://api.groq.com/openai/v1", "model": "openai/gpt-oss-120b", "hasKey": true, "keyHint": "gsk…y", "isDefault": false, "envName": NSNull()],
    ]
    var speechModels: [String: [String]] = ["s1": [], "s2": ["whisper-large-v3", "whisper-large-v3-turbo"]]
    private var settings: [String: Any] = ["speech": NSNull(), "cleanup": NSNull(), "style": "clean", "language": "auto", "vocabulary": []]
    private(set) var puts: [[String: Any]] = []
    /// The host refuses a Read By change (its subscription went away meanwhile).
    var refusesReading = false

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let url = request.url!
        let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        func answer(_ object: Any, _ status: Int = 200) -> (Data, HTTPURLResponse) {
            (try! JSONSerialization.data(withJSONObject: object), HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!)
        }
        return lock.withLock {
            switch (request.httpMethod ?? "GET", url.path) {
            case ("GET", "/api/voice"): return answer(settings)
            case ("PUT", "/api/voice") where refusesReading && body["reading"] != nil:
                return answer(["error": "subscription not found", "code": "subscription_not_found"], 404)
            case ("PUT", "/api/voice"):
                puts.append(body)
                for (k, v) in body {
                    if let pick = v as? [String: Any], let id = pick["subscriptionId"] as? String {
                        let sub = subscriptions.first { $0["id"] as? String == id }!
                        let model = (pick["model"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? sub["model"] as! String
                        settings[k] = ["subscriptionId": id, "name": sub["name"]!, "model": model]
                        if k == "reading" {
                            settings[k] = ["subscriptionId": id, "name": sub["name"]!, "model": model, "voice": pick["voice"]!, "maxChars": model.contains("orpheus") ? 200 : 4096, "languages": model.contains("orpheus") ? ["en"] : []]
                        }
                    } else {
                        settings[k] = v
                    }
                }
                return answer(settings)
            case ("GET", "/api/subscriptions"): return answer(subscriptions)
            case ("POST", "/api/voice/models") where body["kind"] as? String == "reading":
                return body["subscriptionId"] as? String == "s2"
                    ? answer(["models": ["canopylabs/orpheus-v1-english", "gpt-4o-mini-tts"], "voices": ["canopylabs/orpheus-v1-english": ["diana", "hannah", "troy"], "gpt-4o-mini-tts": ["marin", "cedar", "diana"]]])
                    : answer(["models": [], "voices": [:]])
            case ("POST", "/api/voice/models"): return answer(["models": speechModels[body["subscriptionId"] as? String ?? ""] ?? []])
            case ("POST", "/api/subscriptions/models"): return answer(["models": ["claude-haiku-5-5", "claude-sonnet-5-5"]])
            default: return answer(["error": "no"], 404)
            }
        }
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { fatalError("not used") }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

@MainActor
private func voicePage(_ host: SettingsHost) -> VoiceSettingsModel {
    VoiceSettingsModel(api: APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c")))
}

@Test func aSpeechSubscriptionStartsOnItsFastestWhisper() {
    #expect(VoiceSettingsModel.preferredSpeechModel(["whisper-large-v3", "whisper-large-v3-turbo"]) == "whisper-large-v3-turbo")
    #expect(VoiceSettingsModel.preferredSpeechModel(["whisper-1", "gpt-4o-transcribe", "gpt-4o-mini-transcribe"]) == "gpt-4o-mini-transcribe")
    #expect(VoiceSettingsModel.preferredSpeechModel(["parakeet-x"]) == "parakeet-x")
    #expect(VoiceSettingsModel.preferredSpeechModel([]) == nil)
    #expect(VoiceSettingsModel.languages(including: "auto").first == "en")
    #expect(VoiceSettingsModel.languages(including: "sw").last == "sw", "a language set elsewhere stays pickable")
}

@MainActor
@Test func theVoicePageSavesEachChoiceAsItIsMade() async throws {
    let host = SettingsHost()
    let page = voicePage(host)
    await page.load(hostDoesVoice: nil)
    #expect(!page.loaded && page.settings == nil, "not asked before the host's state says it does voice")
    await page.load(hostDoesVoice: true)
    #expect(page.settings?.speech == nil)
    #expect(page.subscriptions.map(\.name) == ["Claude", "Groq"])

    await page.hearWith("s2")
    #expect(page.settings?.speech == .init(subscriptionId: "s2", name: "Groq", model: "whisper-large-v3-turbo"))
    #expect(page.speechModels == ["whisper-large-v3", "whisper-large-v3-turbo"])

    await page.hearWith("s1")
    #expect(page.error == "Claude lists no speech models. Groq and OpenAI keys can hear you.")
    #expect(page.settings?.speech?.name == "Groq", "nothing saved for a provider that can't hear")

    await page.tidyWith("s1")
    #expect(page.settings?.cleanup == .init(subscriptionId: "s1", name: "Claude", model: "claude-sonnet-5-5"))
    #expect(page.chatModels == ["claude-haiku-5-5", "claude-sonnet-5-5"])
    await page.setCleanupModel("claude-haiku-5-5")
    await page.setStyle(.structured)
    await page.addWord(" SwiftUI ")
    await page.addWord("swiftui")
    await page.addWord("GRDB")
    #expect(page.settings?.vocabulary == ["SwiftUI", "GRDB"], "trimmed; the same word twice is one")
    await page.removeWord("SwiftUI")
    await page.hearWith(nil)
    #expect(page.settings?.speech == nil, "back to this device")
    #expect(host.puts.last?["speech"] is NSNull, "off is said, not left out")
    #expect(page.settings?.cleanup?.model == "claude-haiku-5-5")
    #expect(page.settings?.style == .structured)
}

@MainActor
@Test func aKeyAddedFromTheVoicePageHearsYouAtOnce() async {
    let host = SettingsHost()
    host.subscriptions.removeLast()
    let page = voicePage(host)
    await page.load(hostDoesVoice: true)
    host.subscriptions.append(["id": "s3", "name": "Groq", "baseUrl": "https://api.groq.com/openai/v1", "model": "openai/gpt-oss-120b", "hasKey": true, "keyHint": "gsk…", "isDefault": false, "envName": NSNull()])
    host.speechModels["s3"] = ["whisper-large-v3-turbo"]
    await page.added()
    #expect(page.settings?.speech?.subscriptionId == "s3")
}

@MainActor
@Test func aHostWithoutVoiceIsNotAsked() async {
    let host = SettingsHost()
    let page = voicePage(host)
    await page.load(hostDoesVoice: false)
    #expect(page.loaded)
    #expect(page.settings == nil)
    #expect(host.puts.isEmpty)
}

@MainActor
@Test func aReadingSubscriptionStartsOnOrpheusInItsBestVoiceAndKeepsAVoiceTheNextModelHas() async {
    let host = SettingsHost()
    let page = voicePage(host)
    await page.load(hostDoesVoice: true, hostReadsAloud: true)
    #expect(page.hostReadsAloud)
    #expect(page.settings?.reading == nil)

    await page.readWith("s1")
    #expect(page.error == "Claude lists no text-to-speech models. A Groq or OpenAI key can read aloud.")
    #expect(page.settings?.reading == nil, "nothing saved for a provider that can't read")

    await page.readWith("s2")
    #expect(page.settings?.reading == .init(subscriptionId: "s2", name: "Groq", model: "canopylabs/orpheus-v1-english", voice: "diana", maxChars: 200, languages: ["en"]))
    #expect(page.readingModels.models == ["canopylabs/orpheus-v1-english", "gpt-4o-mini-tts"])
    await page.setReadingVoice("hannah")
    await page.setReadingModel("gpt-4o-mini-tts")
    #expect(page.settings?.reading?.voice == "marin", "hannah isn't one of its voices: its best instead")
    await page.setReadingVoice("diana")
    await page.setReadingModel("canopylabs/orpheus-v1-english")
    #expect(page.settings?.reading?.voice == "diana", "a voice both have stays")
    #expect(page.settings?.reading?.speaks("en") == true && page.settings?.reading?.speaks("he") == false)

    // A change the host refuses keeps what was reading, and its models.
    host.refusesReading = true
    await page.readWith("s2")
    #expect(page.error == "subscription not found")
    #expect(page.settings?.reading?.model == "canopylabs/orpheus-v1-english")
    #expect(page.readingModels.models == ["canopylabs/orpheus-v1-english", "gpt-4o-mini-tts"])
    #expect(!page.changingReader, "the picker is back once the change is over")
    host.refusesReading = false

    await page.readWith(nil)
    #expect(page.settings?.reading == nil)
    #expect(host.puts.last?["reading"] is NSNull, "off is said, not left out")
}

@Test func readingSettingsDecodeFromAnOlderHostAndForAnyLanguage() throws {
    let older = try JSONDecoder().decode(VoiceSettings.self, from: Data(#"{"speech":null,"cleanup":null,"style":"clean","language":"auto","vocabulary":[],"maxBytes":10}"#.utf8))
    #expect(older.reading == nil)
    let any = try JSONDecoder().decode(VoiceSettings.Reading.self, from: Data(#"{"subscriptionId":"s","name":"OpenAI","model":"gpt-4o-mini-tts","voice":"marin"}"#.utf8))
    #expect(any.speaks("he") && any.maxChars == 200)
    #expect(VoiceSettingsModel.voice(for: "someone-tts", in: ReadingModels(models: ["someone-tts"], voices: [:]), keeping: "nova") == "nova", "a model whose voices aren't known keeps any name")
    #expect(VoiceSettingsModel.preferredReadingModel(["tts-1", "gpt-4o-mini-tts"]) == "gpt-4o-mini-tts")
    #expect(VoiceSettings.Reading.retryAfter("reading provider: Rate limit reached for model `x`. Please try again in 6.5s. Need more?") == 6.5)
    #expect(VoiceSettings.Reading.retryAfter("Please try again in 450ms.") == 0.45)
    #expect(VoiceSettings.Reading.retryAfter("Limit 100, Used 100, Requested 1. Please try again in 14m24s. Need more?") == 864, "a day's limit, in minutes")
    #expect(VoiceSettings.Reading.retryAfter("Please try again in 1h2m3.5s.") == 3723.5)
    #expect(VoiceSettings.Reading.retryAfter("Please try again in 5m.") == 300)
    #expect(VoiceSettings.Reading.retryAfter("try again in 90s") == 90)
    #expect(VoiceSettings.Reading.retryAfter("try again in a moment") == nil)
    #expect(VoiceSettings.Reading.limitReached(by: "Groq", wait: 864) == "Groq’s limit is reached: try again in 15 minutes")
    #expect(VoiceSettings.Reading.limitReached(by: "Groq", wait: 39.2) == "Groq’s limit is reached: try again in 40 seconds")
    #expect(VoiceSettings.Reading.limitReached(by: "Groq", wait: 7200) == "Groq’s limit is reached: try again in 2 hours")
    let day = "reading provider: Rate limit reached for model `canopylabs/orpheus-v1-english` in organization `org_x` service tier `on_demand` on tokens per day (TPD): Limit 3600, Used 3581, Requested 94. Please try again in 30m0s. Need more tokens?"
    #expect(VoiceSettings.Reading.retryAfter(day) == 1800)
    #expect(VoiceSettings.Reading.isDaily(day) && !VoiceSettings.Reading.isDaily("Please try again in 6s."))
    #expect(VoiceSettings.Reading.limitReached(by: "Groq", wait: 1800, daily: true) == "Groq’s daily limit is reached: try again in 30 minutes")
    #expect(VoiceSettings.Reading.retryAfter("too much being read aloud at once") == nil)
}

@Test func aShippedSampleIsFoundForGroqsEnglishVoicesInTheirNarrationsOnly() throws {
    let reading = VoiceSettings.Reading(subscriptionId: "g", name: "Groq", model: "canopylabs/orpheus-v1-english", voice: "troy", maxChars: 193, languages: ["en"], narration: "calm", narrations: ["warm", "calm"])
    #expect(ReadAloudSamples.name(for: reading) == "troy-calm")
    let plain = VoiceSettings.Reading(subscriptionId: "g", name: "Groq", model: "canopylabs/orpheus-v1-english", voice: "troy", maxChars: 200, languages: ["en"])
    #expect(ReadAloudSamples.name(for: plain) == nil, "none was made without a narration")
    let openAI = VoiceSettings.Reading(subscriptionId: "o", name: "OpenAI", model: "gpt-4o-mini-tts", voice: "marin", maxChars: 4096, languages: [], narration: "warm")
    #expect(ReadAloudSamples.name(for: openAI) == nil)
    #expect(ReadAloudSamples.label("professionally") == "Professional" && ReadAloudSamples.label("warm") == "Warm")
    // As the samples script names them, every one shipped.
    let shipped = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../App/ReadAloudSamples").standardized
    for voice in ReadAloudSamples.voices {
        for narration in ReadAloudSamples.narrations {
            #expect(FileManager.default.fileExists(atPath: shipped.appending(path: "\(voice)-\(narration).m4a").path), "\(voice)-\(narration)")
        }
    }
}

@Test func aNarrationPickedIsSentAndOneLeftOutIsKept() throws {
    let pick = VoiceChange.ReadingPick(subscriptionId: "g", model: "m", voice: "diana", narration: .some("calm"))
    #expect(String(decoding: try JSONEncoder().encode(pick), as: UTF8.self).contains(#""narration":"calm""#))
    let none = VoiceChange.ReadingPick(subscriptionId: "g", model: "m", voice: "diana", narration: .some(nil))
    #expect(String(decoding: try JSONEncoder().encode(none), as: UTF8.self).contains(#""narration":null"#))
    let kept = VoiceChange.ReadingPick(subscriptionId: "g", model: "m", voice: "diana")
    #expect(!String(decoding: try JSONEncoder().encode(kept), as: UTF8.self).contains("narration"))
    let decoded = try JSONDecoder().decode(VoiceSettings.Reading.self, from: Data(#"{"subscriptionId":"g","name":"Groq","model":"m","voice":"diana","maxChars":193,"languages":["en"],"narration":"warm","narrations":["warm","calm"]}"#.utf8))
    #expect(decoded.narration == "warm" && decoded.narrations == ["warm", "calm"])
}
