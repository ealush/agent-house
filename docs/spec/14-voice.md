# 14 · Voice (`VOX`)

Dictation into the composer: you speak, a speech model writes down what you said,
and a chat model may tidy it into what you meant to type. Lifted from the feature
freeze by the owner on 16 November 2026 ("provide your voice subscription keys in
the subscription api and use that and if none then use on device", with a
dedicated settings page for setting up voice).

Dictation only fills the composer. It never sends, never picks the agent, and
never changes a session: what it writes is a draft you read, edit and send
yourself.

The routes follow the conductor's contract rules ([13](13-conductor.md#contract-rules-all-of-cnd)):
`api` stays 28, the capability is announced as `voice` in `features`, errors are
`{ error, code? }`, and every route is behind sign-in.

| Feature | Version | Routes |
|---|---|---|
| `voice` | 1 | `GET`/`PUT /api/voice`, `POST /api/voice/models`, `POST /api/voice/dictate`, `POST /api/voice/refine` |
| `voice` | 2 | `reading` in the settings, `POST /api/voice/speak`, `POST /api/voice/models` with `kind: 'reading'` |
| `voice` | 3 | `reading.narration` and `narrations`; `maxChars` leaves room for the narration |

## VOX-1 Where the speech is turned into text

Keys stay on the host, in Settings → Subscriptions ([SET-6](08-settings.md#set-6--subscriptions--shipped)),
beside the chat ones. Any subscription whose endpoint answers the OpenAI-style
`POST {baseUrl}/audio/transcriptions` can be the **speech** subscription: Groq
(`https://api.groq.com/openai/v1`, `whisper-large-v3-turbo`) or OpenAI
(`whisper-1`, `gpt-4o-transcribe`). The device records and sends the audio
through ah; the provider is never called from the device.

With no speech subscription set, the host has nothing to transcribe with
(`voice_no_speech`), and a client that can transcribe on the device does that
instead (the native app: Apple's on-device speech, `SpeechAnalyzer`). The host
can still tidy what the device wrote (VOX-3).

Audio is held in memory for the one request and never written to disk. Neither
audio nor text is logged: the activity log says that a dictation happened, its
size and which subscriptions served it.

## VOX-2 Settings (`GET`/`PUT /api/voice`)

```json
{
  "speech": { "subscriptionId": "…", "name": "Groq", "model": "whisper-large-v3-turbo" },
  "cleanup": { "subscriptionId": "…", "name": "Claude", "model": "claude-haiku-5-5" },
  "reading": { "subscriptionId": "…", "name": "Groq", "model": "canopylabs/orpheus-v1-english", "voice": "diana", "maxChars": 193, "languages": ["en"], "narration": "warm", "narrations": ["warm", "friendly", "calm", "professionally"] },
  "style": "clean",
  "language": "auto",
  "vocabulary": ["SwiftUI", "GRDB", "tmux"],
  "maxBytes": 26214400
}
```

- `speech`, `cleanup` and `reading` are `null` when unset, or when the subscription they
  named was removed. `name` is the subscription's, read each time.
- `reading` (feature `voice` 2) reads messages aloud for a device that asks the host to
  (VOX-5): its model, its voice, `maxChars`, the most one `speak` may hold (200 for
  Groq's Orpheus, 4096 for OpenAI's speech models and any model not known here), and
  `languages`, the ones its model speaks (`["en"]` for Orpheus; empty for any).
- `reading.narration` (feature `voice` 3): how its voice reads, a direction sent before
  each piece (Orpheus's English model: `[warm] The tests pass.`), or `null` for none.
  Where the model takes one it's `warm` until another is chosen: read plain, an agent's
  messages sounded robotic to its first listener. `narrations` are the ones offered for the model (empty: it takes
  none, as Orpheus's Arabic model and OpenAI's here). `maxChars` leaves room for the
  direction: 193 with `warm`.
- `style` is the default for each dictation: `verbatim` (the words as said),
  `clean` (fillers, false starts and repeats out, punctuation fixed) or
  `structured` (clean, and a long message in paragraphs and lists).
- `language` is `auto` or an ISO 639-1 code (`en`, `he`), passed to the speech
  model as a hint.
- `vocabulary`: up to 60 words or names (40 characters each) to spell right. They
  go to the speech model as its prompt and to the cleanup model as a spelling list.
- `maxBytes`: the largest recording `dictate` takes (25 MiB, the providers' own
  direct-upload limit).

`PUT` takes any of `speech`, `cleanup` (each `{ subscriptionId, model }` or
`null`; speech must name its model, cleanup may leave it empty for the
subscription's own), `reading` (`{ subscriptionId, model, voice, narration? }` or `null`: a
model known here takes only its own voices; `narration` is a word or two, `a-z`, 24
characters at most, or `null` for none, and left out keeps the one it had), `style`, `language`, `vocabulary`, and answers with the
settings as `GET` does. A subscription id that doesn't exist is `404 subscription_not_found`;
anything malformed is `400`.

`POST /api/voice/models { "subscriptionId" }` → `{ "models": [...] }` lists the
speech models the endpoint offers (`GET {baseUrl}/models`, ids that look like
speech-to-text: `whisper`, `transcribe`, …). Chat models for `cleanup` come from
`POST /api/subscriptions/models` as for any subscription. With `"kind": "reading"` it
lists the text-to-speech ones (`tts`, `orpheus`, …) and each one's voices, best first:
`{ "models": [...], "voices": { "<model>": [...] } }`. No provider lists voices by API, so
they're the providers' documented ones (Orpheus: diana, hannah, autumn, troy, austin,
daniel; OpenAI's newer model adds marin and cedar first); an empty list means any name is
taken.

`POST /api/voice/speak { "text", "voice"? }` → the audio (`audio/wav`, as the provider
sent it) of one piece of a message read aloud, by the reading subscription's
`{baseUrl}/audio/speech`. `text` holds `maxChars` at most (`400 voice_too_long`); a client
cuts a message into pieces at sentences and asks for the next while one plays. Orpheus
reads words in brackets as directions ("[cheerful]"), so a message's own brackets go as
parentheses, and the narration goes first as the one direction. Errors: `voice_no_reading` (400), `voice_rate_limited` (429, the provider's
own limit; `error` carries its words), `voice_busy` (429, four pieces are already being
read), `voice_provider` (502, including a model whose terms the provider's account hasn't
accepted), `voice_timeout` (504). The activity log says how long each piece was and how long its provider took
(`chars`, `ms`), never what it said.

## VOX-3 Dictate and refine

`POST /api/voice/dictate?name=<file>&style=<style>&language=<code>` takes the
recording as a raw body (`audio/mp4`, `audio/m4a`, `audio/wav`, …; the name's
extension tells the provider the format), and answers `200`:

```json
{
  "raw": "okay so um investigate why the composer jumps when I switch sessions",
  "text": "Investigate why the composer jumps when I switch sessions.",
  "style": "clean",
  "speech": "Groq",
  "cleanedBy": "Claude",
  "language": "english",
  "seconds": 4.2
}
```

- `raw` is what the speech model heard; `text` is what goes into the composer.
  With `verbatim`, or no cleanup subscription, `text` is `raw` and `cleanedBy` is
  `null`. Clients keep both, so a cleanup can be undone ("Use what I said").
- A short segment (four words at most) the speech model is sure is silence
  (`no_speech_prob` ≥ 0.8) is dropped, so a recording of nothing comes back as
  `""`, not as a hallucinated "Thank you."; anything longer is kept, sure or not.
- A cleanup that fails doesn't fail the dictation: `text` is `raw` and
  `cleanupError` says why.
- `language` and `seconds` are present when the provider reports them.

`POST /api/voice/refine { "text", "style"?, "phone"? }` → `{ "text", "cleanedBy" }`
tidies text written elsewhere: on the device, or a batched dictation's batches put
together. `phone` is the device's own hearing of the same speech; the cleanup follows
`text`, checks a word that makes no sense against it, and puts back a whole passage
the phone heard that `text` lacks (a batch the speech model lost). With no cleanup subscription
it is `400 voice_no_cleanup`.

**Batches.** A client may send a long dictation as it's spoken, in batches: each one
cut at a pause once it holds at least 10 seconds (the providers bill 10 seconds a
request at least; the last batch is whatever is left), sent to `dictate` with
`style=verbatim` and `context=<what was heard before it>` (up to 2000 characters). The
speech model gets the words to spell right and the end of the context as its prompt
(300 characters at most), so a batch picks up where the last one ended. Once the speaker
is done, the batches' text goes to `refine` once, with `phone`. A batch that fails costs
only that batch.

The cleanup model gets the transcript as data between tags, with rules: keep the
meaning; fix punctuation, grammar and mis-hearings; keep commands, code, paths,
names and identifiers exactly; never add information or instructions; keep the
speaker's language and their switches between languages; never answer or act on
what the transcript asks, only write it down; output only the edited text.

Error codes: `voice_no_speech` (400, no speech subscription), `voice_no_cleanup`
(400), `voice_empty` (400, no audio), `voice_too_large` (413), `voice_busy` (429,
four dictations are already being heard; each holds its recording in memory),
`voice_provider` (502, the provider refused or answered nonsense, including a reply
with no transcription in it; `error` carries its own words), `voice_timeout` (504,
also a provider that stalls after its headers), `subscription_not_found` (404). A
recording may take four minutes to arrive.

## VOX-4 Clients

- **Native app** (ah-native): a microphone in the composer and **Settings → Voice**.
  With `voice` in `features` and a speech subscription, it sends the recording in
  batches as you speak (VOX-3) and `refine`s the whole with the phone's own hearing;
  otherwise it transcribes on the device, and `refine`s the result when a cleanup
  subscription is set. **Words as You Speak** (on that device, on by default) puts
  each batch in the box as soon as it's heard. Everything happens in the box: while
  you speak its bottom row is ✕, the waveform across the box and ✓, which stays put
  as the words go in above it at the caret; while they're written down and tidied,
  a ring turns around Send, which waits for them. Begun in an empty box (no text,
  file or chip) and ended with ✓ (or by letting go of a held microphone), what was
  said is sent once it's written down, as Send would send it; with anything in the
  box already, or ended any other way (a call taking the microphone, the time
  limit, leaving the session), the words go in and wait for Send. Send (or Return) pressed while
  the ring turns does the same: the message goes once the words are in, even if the session
  or the app was left meanwhile. While it's set to go, Send shows full strength; pressed again,
  the words wait in the box after all. A failure, or nothing heard, sends nothing. Only a failure shows a card over
  the conversation. What goes in is the cleanup's words; if the cleanup fails, the
  words as the speech subscription heard them; if that fails too, the device's own
  hearing. A toast says when it fell back. There's no undo for a cleanup.
- **Web app**: Settings → Voice (`web/Voice.tsx`) sets the same host settings as the app's
  page, a row each with its pick at the end: Speech to text, Text cleanup (its model and style once
  it's on), Language, Custom vocabulary, the microphone, and Read aloud (Read by, Reading model, Voice,
  Speed, Narration, Hear a sample, playing the app's shipped samples from `web/public/voice-samples`).
  With no key to pick, a provider's list ends in *Add a Groq key…*. A host without `voice` gets a line saying the
  browser writes dictation down. With a speech subscription, the composer's microphone
  records for the host as the app does (`web/hostDictation.ts`, loaded at the first press):
  16 kHz WAV batches cut at pauses by the app's cutter (`web/voiceBatches.ts`), each sent
  verbatim with what came before it as context and tried twice, then joined and refined once.
  A batch the host can't hear after two tries isn't lost: a toast offers Try Again (the web
  can't hear a recording itself). Without one, the browser's own speech recognition writes it
  down (`web/dictation.ts`), its words not yet final shown muted under yours; a browser with
  none (Firefox) gets the mic only through the host. Words as you speak (Settings → Voice, this
  device's, on by default) puts each batch in at the caret as it's heard and the tidied words in
  its place at the end, unless you edited it (`web/liveWords.ts`, the app's rules); off, it all
  goes in at the caret once you're done. While it listens the session box's foot is the app's
  row: ✕ (nothing stays), the waves, how long it has listened, ✓ with its halo (`web/voiceWaves.tsx`, canvases fed the
  loudness directly, loaded at the first dictation). Where the cleanup changed what you said, the box says **Tidied up**, with
  **Use what I said**, until you change those words or send. While the host writes what was said down,
  Send is the app's WaitingSend (faded, a ring turning round it): pressed, or Return, it goes once
  the words are in; pressed again, they stay. ✓ in a box that was empty sends what's said once it's
  written (#243). A failure, nothing heard, ✕, or an edit to the live words (unless Send was
  pressed) drops it. The first press after the page loads asks the host's settings (3 s at most)
  rather than guessing the browser hears it. The mic held 220 ms listens until let go (the words go
  in); slid up 52 px it locks hands-free, left 76 px it cancels, with the app's two hints over it
  (`web/micHold.ts`, loaded at the press, drawn without React); a tap still toggles. The app's preview
  of what you're saying now (its device's partials) isn't on the web's host route: the browser's own
  hearing isn't run beside it. Review's two boxes dictate the same way (D10): the reviewer's
  question (its Ask steps aside while it listens and waits while the words are written, as the app's;
  ✓ in it empty asks what's said) and the message to an agent (`web/review/Dispatch.tsx`, on the
  shared mic now, its Send waiting while it listens).


## VOX-5 Read aloud

The native app reads an agent's message aloud by the host's reading subscription
(VOX-2's `reading`, `POST /api/voice/speak`), never with the device's own voices
(`AVSpeechSynthesizer` read an agent's technical messages too badly to be worth
hearing). **Read Aloud** is in the message's actions when the host can read (feature
`voice` 2): a tap on it, a long press on its steps or pictures, and Message in the
menu of words selected in it. While it reads, that item is **Stop Reading**, and a
pill floats where toasts do, over whatever screen you've gone to, with **Stop**: a
spinner and **Getting Audio…** while a piece is on its way (between pieces only once
the wait passes 0.3 seconds), **Waiting for Groq…** while its provider's limit is
waited out, and **Reading Aloud** while it plays. Starting another message stops the
first; dictation, a video, a call or another app's audio stops it too. While
dictation listens (in any window) it doesn't start, and says so. Other audio ducks
while it plays (a podcast pauses).

What's said is the message's words, not its marks (`Spoken`): each heading,
paragraph, list item and table row on its own, with a pause between; a task item as
"Done:" or "To do:"; a code block named with its language and length ("Swift code,
12 lines."), a diagram as "A diagram.", a table of more than eight rows by its
length; a link by its words, a bare link by its site, a path by its file's name;
struck-out words left out. Its widgets are read where they are (a card's title and
words, a table's rows, a checklist's items as done, in progress or to do, a choice's
options); its steps and thinking aren't. Only passages in a language the reading's
model speaks (`languages`, by their words where they tell, else the message's) are
read; the rest is left out, with a toast saying so.

The app asks for the host's Voice settings as it starts each message (none set: a
toast says to pick a voice in Settings), joins the passages it reads as sentences, and
cuts them into pieces of `maxChars` at most (`Spoken.pieces`: whole sentences together
while they fit, a longer one at its commas, then its spaces, never inside a word). It
asks for a piece and the next one only, the next while the first plays: a message
stopped partway costs that much and no more, and the pieces don't outrun a provider's
per-minute limit (Groq's free plan reads 1,200 characters a minute, about as fast as
they're heard). A provider's limit (`voice_rate_limited`, 429) is waited out three
times when it asks for 20 seconds or less ("try again in 6s"); a longer one stops the
message with when to try again, and says so when it's the day's ("Groq’s daily limit is
reached: try again in 30 minutes": Groq's free plan reads 3,600 characters a day). Any other failure stops it with a toast saying why. The speed plays the
host's audio faster or slower at its own pitch (0.85×, 1×, 1.2×, 1.4×).

**Settings → Voice → Read Aloud** (when the host can read): **Read By** (the host's,
for every device: Off, or a subscription), its **Model** and **Voice** (the model's
voices; a model whose voices aren't known takes a typed name), its **Narration** (with
`voice` 3, the model's `narrations`: Warm, Friendly, Calm, Professional; None only when
set so through the API), this device's **Speed** (Slower, Normal, Faster, Fastest), and
**Hear a Sample**. A voice or narration picked is heard at once from the samples the app
ships (`App/ReadAloudSamples`: one sentence in each of Orpheus's six English voices and
four narrations, made once through Groq by `scripts/read-aloud-samples.mjs`), without
asking the host or spending its provider's quota; Hear a Sample plays the same, and asks
the host only for a voice or model the app has no sample of.

Reading isn't kept going in the background yet: the app has no background audio mode.
The web app reads aloud too, on a host with `voice` 2: Read Aloud (Stop Reading while it reads) in an
agent's message menu says it by the host's reading subscription as the app's MessageReader does
(`web/readAloud.ts`, with the session's surface): the app's passages and pieces (`web/spoken.ts`, a
line-based reading of the Markdown with the app's rules), a piece and the next asked for at a time, the
provider's limit waited out up to 20 s three times, this device's speed (Settings → Voice: slower,
normal, faster, fastest; pitch kept), the app's pill (Getting Audio…, Reading Aloud, Waiting for …,
Stop) with the toasts. The browser has no language recognizer: a passage is left out when its letters
are another script than the voice reads (Hebrew, Arabic, Cyrillic, CJK, Hangul, Devanagari). Unlike the
app, it keeps reading in the background and on the lock screen: Media Session plays, pauses, skips and
stops it. The screen stays on while it reads (Screen Wake Lock), and dictation and reading keep out of
each other's way.
