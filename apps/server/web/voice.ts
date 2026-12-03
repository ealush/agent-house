// What the host's voice does for this page, as the app reads it (SettingsModels.swift,
// ReadAloudSamples.swift): the `voice` feature's levels, the model a new pick starts on, its
// voice, and the shipped sample for a reading. Pure, so Settings, dictation and Read Aloud share it.

export type VoiceStyle = 'verbatim' | 'clean' | 'structured';
export type VoicePick = { subscriptionId: string; name: string; model: string };
export type VoiceReading = VoicePick & { voice: string; maxChars: number; languages: string[]; narration?: string | null; narrations?: string[] };
/** GET /api/voice: who hears you, who tidies, who reads aloud, and how. */
export type VoiceSettings = {
  speech: VoicePick | null;
  cleanup: VoicePick | null;
  reading?: VoiceReading | null;
  style: VoiceStyle;
  language: string;
  vocabulary: string[];
  maxBytes: number;
};
/** POST /api/voice/dictate: what the speech subscription heard (`raw`), and as tidied (`text`). */
export type Dictated = { raw: string; text: string; style: VoiceStyle; speech: string; cleanedBy: string | null; language?: string; seconds?: number; cleanupError?: string };
/** PUT /api/voice: what changes; null turns a job off, a field left out stays. */
export type VoiceChange = Partial<{
  speech: { subscriptionId: string; model: string } | null;
  cleanup: { subscriptionId: string; model: string } | null;
  reading: { subscriptionId: string; model: string; voice: string; narration?: string | null } | null;
  style: VoiceStyle;
  language: string;
  vocabulary: string[];
}>;

/** What a host's `voice` feature allows: 1 hears (settings, dictate, refine), 2 reads aloud, 3 says how (narration). */
export function voiceLevel(features: Record<string, number> | undefined) {
  const v = features?.voice ?? 0;
  return { hears: v >= 1, reads: v >= 2, narrates: v >= 3 };
}

/** Whether this browser can write down speech itself (its SpeechRecognition): Chrome, Safari, Edge; not Firefox. */
export const browserHears = () => typeof window !== 'undefined' && !!((window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition);

const first = (listed: string[], wanted: string[]) => wanted.find((w) => listed.includes(w)) ?? listed[0] ?? null;
/** The model a speech subscription starts with: the fastest Whisper where there is one. */
export const preferredSpeechModel = (listed: string[]) => first(listed, ['whisper-large-v3-turbo', 'gpt-4o-mini-transcribe', 'gpt-4o-transcribe', 'whisper-large-v3', 'whisper-1']);
/** The model a reading subscription starts with: Groq's English Orpheus, OpenAI's newest. */
export const preferredReadingModel = (listed: string[]) => first(listed, ['canopylabs/orpheus-v1-english', 'gpt-4o-mini-tts', 'tts-1-hd', 'tts-1']);

/** The voice to read with on `model`: the one kept when it has it, else its first. A model whose voices aren't known keeps any name, starting with OpenAI's first. */
export function readingVoice(model: string, voices: Record<string, string[]>, kept: string | null): string {
  const listed = voices[model] ?? [];
  if (kept && (!listed.length || listed.includes(kept))) return kept;
  return listed[0] ?? 'alloy';
}

export const STYLES: { id: VoiceStyle; label: string; summary: string }[] = [
  { id: 'verbatim', label: 'As Said', summary: 'Your words exactly as the speech model heard them.' },
  { id: 'clean', label: 'Clean', summary: 'Fillers and false starts out, punctuation fixed, your meaning kept.' },
  { id: 'structured', label: 'Structured', summary: 'Clean, and a long message in paragraphs and lists.' },
];

const COMMON = ['en', 'he', 'ar', 'es', 'fr', 'de', 'it', 'pt', 'ru', 'uk', 'pl', 'nl', 'tr', 'hi', 'ja', 'ko', 'zh'];
/** The languages offered for the hint: the common ones, and the one set when it isn't among them. */
export const languages = (code: string) => (code === 'auto' || COMMON.includes(code) ? COMMON : [...COMMON, code]);
/** A language's name, in this page's language ("Hebrew"). */
export function languageName(code: string, locale = typeof navigator === 'undefined' ? 'en' : navigator.language): string {
  try {
    return new Intl.DisplayNames([locale], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}

// The samples the app ships (apps/ios/scripts/read-aloud-samples.mjs makes them), served with the page:
// a voice plays the moment it's picked, without asking the host or spending the provider's quota.
export const SAMPLE_SENTENCE = 'The tests pass, and the fix is on its branch. Want me to open the pull request, or keep going?';
const SAMPLE_MODEL = 'canopylabs/orpheus-v1-english';
export const SAMPLE_VOICES = ['diana', 'hannah', 'autumn', 'troy', 'austin', 'daniel'];
export const SAMPLE_NARRATIONS = ['warm', 'friendly', 'calm', 'professionally'];
/** The shipped sample's path for a reading, or null when none was made for it. */
export function sampleFor(r: { model: string; voice: string; narration?: string | null }): string | null {
  if (r.model !== SAMPLE_MODEL || !SAMPLE_VOICES.includes(r.voice) || !r.narration || !SAMPLE_NARRATIONS.includes(r.narration)) return null;
  return `voice-samples/${r.voice}-${r.narration}.m4a`;
}
/** A narration as Settings lists it: "Professional", not the direction's "professionally". */
export const narrationLabel = (n: string) => (n === 'professionally' ? 'Professional' : n[0].toUpperCase() + n.slice(1));
