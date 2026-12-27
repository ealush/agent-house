// Read Aloud on the web, as the app's MessageReader: an agent's message, said by the host's reading
// subscription (Settings → Voice). Its passages are joined as sentences and cut to what the reader
// takes at a time (spoken.ts); each piece is asked for as the one before it plays, so the next is in
// by the time this one ends and no more than that is paid for if it's stopped. A pill with the toasts
// says what it's doing (getting audio, reading, waiting out the provider's limit) and stops it; the
// lock screen and the keyboard's media keys play, pause, skip and stop it (Media Session); the screen
// stays on while it reads. One message at a time: a new one, dictation, or Stop ends it.
import { ApiError, type HostApi } from './api.ts';
import { joined, passages, pieces } from './spoken.ts';
import { toast } from './toast.tsx';
import type { VoiceReading } from './voice.ts';
import { voiceBus } from './voiceBus.ts';
import { holdAwake } from './wakeLock.ts';

/** This device's speed (Settings → Voice): its playback rate, pitch kept. */
export const SPEEDS = { slower: 0.85, normal: 1, faster: 1.2, fastest: 1.4 } as const;
export type Speed = keyof typeof SPEEDS;
export const SPEED_KEY = 'ah.readAloudSpeed';
export function speed(): Speed {
  try {
    const s = localStorage.getItem(SPEED_KEY);
    return s && s in SPEEDS ? (s as Speed) : 'normal';
  } catch {
    return 'normal';
  }
}

/** The longest a provider's limit is waited out before the message stops. */
const LONGEST_WAIT = 20;
/** Between pieces, only a wait you'd notice says it's loading. */
const NOTICEABLE = 300;

/** How long a provider's limit asks to wait, in seconds ("try again in 6.5s", "in 450ms", "in 14m24s"); null when it doesn't say. */
export function retryAfter(message: string): number | null {
  const m = /try again in (?:([0-9]+)h)?(?:([0-9]+)m(?!s))?(?:([0-9]+(?:\.[0-9]+)?)(ms|s))?\b/.exec(message);
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  const rest = m[3] ? Number(m[3]) / (m[4] === 'ms' ? 1000 : 1) : 0;
  return Math.max(0.2, Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + rest);
}
/** "Groq’s daily limit is reached: try again in 30 minutes". */
export function limitReached(name: string, seconds: number, daily: boolean): string {
  const when = seconds < 60 ? `${Math.ceil(seconds)} seconds` : seconds < 5400 ? `${Math.ceil(seconds / 60)} minutes` : `${Math.ceil(seconds / 3600)} hours`;
  return `${name}’s ${daily ? 'daily ' : ''}limit is reached: try again in ${when}`;
}

/** The language a passage is written in, as far as its letters say (a script of its own); null for Latin letters, which read as the message's own. */
export function scriptLanguage(text: string): string | null {
  const count = (re: RegExp) => (text.match(re) ?? []).length;
  const letters = count(/\p{L}/gu);
  if (!letters) return null;
  const scripts: Array<[string, RegExp]> = [
    ['he', /\p{Script=Hebrew}/gu],
    ['ar', /\p{Script=Arabic}/gu],
    ['ru', /\p{Script=Cyrillic}/gu],
    ['ja', /[\p{Script=Hiragana}\p{Script=Katakana}]/gu],
    ['zh', /\p{Script=Han}/gu],
    ['ko', /\p{Script=Hangul}/gu],
    ['hi', /\p{Script=Devanagari}/gu],
  ];
  for (const [code, re] of scripts) if (count(re) / letters > 0.5) return code;
  return null;
}
/** "English", "English and Arabic": the languages a voice reads, by their names here. */
function languageNames(codes: string[]): string {
  if (!codes.length) return 'its languages';
  const names = codes.map((c) => {
    try {
      return new Intl.DisplayNames([navigator.language], { type: 'language' }).of(c) ?? c;
    } catch {
      return c;
    }
  });
  return new Intl.ListFormat([navigator.language], { type: 'conjunction' }).format(names);
}

// A blip of silence, played in the press: Safari then lets this element play the host's audio later.
let silence: string | null = null;
function silent(): string {
  if (silence) return silence;
  const n = 800;
  const b = new DataView(new ArrayBuffer(44 + n * 2));
  const t = (at: number, s: string) => [...s].forEach((c, i) => b.setUint8(at + i, c.charCodeAt(0)));
  t(0, 'RIFF');
  b.setUint32(4, 36 + n * 2, true);
  t(8, 'WAVEfmt ');
  b.setUint32(16, 16, true);
  b.setUint16(20, 1, true);
  b.setUint16(22, 1, true);
  b.setUint32(24, 8000, true);
  b.setUint32(28, 16000, true);
  b.setUint16(32, 2, true);
  b.setUint16(34, 16, true);
  t(36, 'data');
  b.setUint32(40, n * 2, true);
  return (silence = URL.createObjectURL(new Blob([b.buffer], { type: 'audio/wav' })));
}

type Phase = { kind: 'loading' } | { kind: 'playing' } | { kind: 'paused' } | { kind: 'waiting'; name: string };
type Now = {
  id: string;
  audio: HTMLAudioElement;
  stopped: boolean;
  /** Skip to another piece (the media keys): the one playing ends there. */
  jump: number | null;
  release: () => void;
  pill: HTMLElement;
  /** Any request in flight, to cancel with it. */
  abort: AbortController;
};
let now: Now | null = null;
const listeners = new Set<(id: string | null) => void>();
/** Which message is being read (null: none): the menus say Stop Reading for it. */
export const readingId = () => (now && !now.stopped ? now.id : null);
export function onReading(fn: (id: string | null) => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** The pill: what it's doing, and Stop. Drawn with the toasts, without React. */
function pillFor(stop: () => void): HTMLElement {
  const pill = document.createElement('div');
  pill.className = 'reading-pill';
  pill.setAttribute('role', 'status');
  pill.innerHTML = '<span class="reading-pill-icon" aria-hidden="true"></span><span class="reading-pill-text"></span>';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'reading-pill-stop';
  button.textContent = 'Stop';
  button.addEventListener('click', stop);
  pill.append(button);
  document.body.append(pill);
  return pill;
}
const SPEAKER = '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
function show(pill: HTMLElement, phase: Phase) {
  pill.dataset.phase = phase.kind;
  const text = phase.kind === 'loading' ? 'Getting Audio…' : phase.kind === 'waiting' ? `Waiting for ${phase.name}…` : phase.kind === 'paused' ? 'Paused' : 'Reading Aloud';
  pill.querySelector('.reading-pill-text')!.textContent = text;
  pill.querySelector('.reading-pill-icon')!.innerHTML = phase.kind === 'playing' || phase.kind === 'paused' ? SPEAKER : '<span class="spinner"></span>';
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = phase.kind === 'paused' ? 'paused' : 'playing';
}

/** Stops whatever is being read. */
export function stopReading() {
  const n = now;
  if (!n) return;
  now = null;
  n.stopped = true;
  n.abort.abort();
  n.audio.pause();
  n.audio.removeAttribute('src');
  n.audio.load();
  n.release();
  n.pill.classList.add('out');
  setTimeout(() => n.pill.remove(), 200);
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = null;
    navigator.mediaSession.playbackState = 'none';
    for (const a of ['play', 'pause', 'stop', 'nexttrack', 'previoustrack'] as MediaSessionAction[]) navigator.mediaSession.setActionHandler(a, null);
  }
  listeners.forEach((l) => l(null));
}
voiceBus.stopReading = stopReading;

/**
 * Read `markdown` aloud (or stop it, when it's the one being read). Call it in the press: the audio is
 * started there. `title`: what the lock screen calls it (the session).
 */
export function toggleReading({ id, markdown, client, title }: { id: string; markdown: string; client: HostApi; title: string }) {
  if (readingId() === id) return stopReading();
  if (voiceBus.listening()) return void toast({ text: 'Can’t read aloud while you’re dictating', tone: 'error' });
  stopReading();
  const audio = new Audio();
  audio.preload = 'auto';
  audio.src = silent();
  void audio.play().catch(() => {});
  const n: Now = { id, audio, stopped: false, jump: null, release: holdAwake(), pill: pillFor(() => stopReading()), abort: new AbortController() };
  now = n;
  show(n.pill, { kind: 'loading' });
  listeners.forEach((l) => l(id));
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: 'Reading Aloud', artist: title, album: 'Agent House' });
    navigator.mediaSession.setActionHandler('pause', () => (audio.pause(), show(n.pill, { kind: 'paused' })));
    navigator.mediaSession.setActionHandler('play', () => void audio.play().then(() => show(n.pill, { kind: 'playing' }), () => {}));
    navigator.mediaSession.setActionHandler('stop', () => stopReading());
  }
  void read(n, markdown, client).catch((e) => {
    if (n.stopped) return;
    stopReading();
    if (!(e instanceof DOMException && e.name === 'AbortError')) toast({ text: `Stopped: ${e instanceof Error ? e.message : String(e)}`, tone: 'error' });
  });
}

async function read(n: Now, markdown: string, client: HostApi) {
  // Asked each time, so a change in Settings counts from the next message on.
  const settings = await client.voice();
  const reading: VoiceReading | null | undefined = settings.reading;
  if (n.stopped) return;
  if (!reading) {
    stopReading();
    return void toast({ text: 'Pick a voice to read aloud in Settings → Voice', tone: 'error' });
  }
  // Only what its voice speaks: Orpheus reads English, and anything else in it is noise.
  const all = passages(markdown);
  const read = all.filter((p) => {
    const l = scriptLanguage(p);
    return !reading.languages.length || !l || reading.languages.includes(l);
  });
  if (read.length < all.length) {
    const spoken = languageNames(reading.languages);
    toast(read.length ? { text: `Left out what isn’t in ${spoken}: ${reading.name}’s voice reads only that` } : { text: `${reading.name}’s voice reads only ${spoken}`, tone: 'error' });
    if (!read.length) return stopReading();
  }
  const list = pieces(joined(read), reading.maxChars || 200);
  const fetching = new Map<number, Promise<Blob>>();
  const ask = (j: number) => {
    const piece = client.speak(list[j], n.abort.signal);
    // One asked for ahead can fail, or be stopped, before anything waits for it: said when its turn comes, if it does.
    piece.catch(() => {});
    fetching.set(j, piece);
  };
  const rate = SPEEDS[speed()];
  if ('mediaSession' in navigator) {
    navigator.mediaSession.setActionHandler('nexttrack', () => void (n.jump = Math.min(list.length, (index ?? 0) + 1), n.audio.dispatchEvent(new Event('ended'))));
    navigator.mediaSession.setActionHandler('previoustrack', () => void (n.jump = Math.max(0, (index ?? 0) - (n.audio.currentTime < 2 ? 1 : 0)), n.audio.dispatchEvent(new Event('ended'))));
  }
  let index: number | null = null;
  for (let i = 0; i < list.length; i++) {
    if (n.stopped) return;
    index = i;
    // This piece and the next, so the next is in by the time this one ends.
    for (let j = i; j <= Math.min(i + 1, list.length - 1); j++) if (!fetching.has(j)) ask(j);
    const loading = setTimeout(() => !n.stopped && show(n.pill, { kind: 'loading' }), NOTICEABLE);
    let audio: Blob | null = null;
    let waits = 0;
    try {
      while (!audio) {
        try {
          audio = await fetching.get(i)!;
        } catch (e) {
          const wait = e instanceof ApiError && e.status === 429 ? (retryAfter(e.message) ?? 2) : null;
          if (wait === null || n.stopped) throw e;
          if (wait > LONGEST_WAIT || waits >= 3) throw Object.assign(new Error(limitReached(reading.name, wait, /per day/i.test(e instanceof Error ? e.message : ''))), { said: true });
          waits++;
          clearTimeout(loading);
          show(n.pill, { kind: 'waiting', name: reading.name });
          await new Promise((r) => setTimeout(r, wait * 1000));
          show(n.pill, { kind: 'loading' });
          ask(i);
        }
      }
    } catch (e) {
      clearTimeout(loading);
      if (n.stopped) return;
      stopReading();
      return void toast({ text: (e as { said?: boolean }).said ? (e as Error).message : `Stopped: ${e instanceof ApiError ? e.message : (e as Error).message}`, tone: 'error' });
    }
    clearTimeout(loading);
    fetching.delete(i);
    if (n.stopped) return;
    const url = URL.createObjectURL(audio);
    try {
      await playPiece(n, url, rate);
    } catch {
      if (n.stopped) return;
      stopReading();
      return void toast({ text: `Stopped: ${reading.name}’s audio couldn’t be played`, tone: 'error' });
    } finally {
      URL.revokeObjectURL(url);
    }
    if (n.jump !== null) {
      i = n.jump - 1;
      n.jump = null;
    }
  }
  if (!n.stopped) stopReading();
}

/** One piece, played to its end (or skipped past). */
function playPiece(n: Now, url: string, rate: number): Promise<void> {
  const a = n.audio;
  return new Promise((resolve, reject) => {
    const done = () => (cleanup(), resolve());
    const failed = () => (cleanup(), reject(new Error('unplayable')));
    const cleanup = () => {
      a.removeEventListener('ended', done);
      a.removeEventListener('error', failed);
    };
    a.addEventListener('ended', done);
    a.addEventListener('error', failed);
    a.src = url;
    // A new source resets the rate to the default: both, so each piece plays at this device's speed.
    a.defaultPlaybackRate = rate;
    a.playbackRate = rate;
    a.preservesPitch = true;
    a.play().then(
      () => !n.stopped && show(n.pill, { kind: 'playing' }),
      (e) => (n.stopped ? done() : (cleanup(), reject(e))),
    );
  });
}
