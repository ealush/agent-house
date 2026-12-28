// Dictation into a box: what's said lands in it for you to read before it goes. On a host whose
// speech subscription hears you (Settings → Voice), the microphone's audio goes to it in batches cut
// at pauses (hostDictation.ts, loaded at the first press), as the app's does; otherwise the browser's
// own speech recognition writes it down. Where neither can (Firefox on a host that doesn't hear),
// there's no mic button. With Words as You Speak (this device's, on unless turned off), each batch
// goes into the box at the caret as soon as it's heard (liveWords.ts).
import { useEffect, useMemo, useRef, useState } from 'react';
import type { HostApi } from './api.ts';
import { showNotice } from './ask.tsx';
import { toast } from './toast.tsx';
import type { HostDictation, Phase } from './hostDictation.ts';
import type { Box, LiveSpan } from './liveWords.ts';
import type { VoiceSettings } from './voice.ts';
import { voiceBus } from './voiceBus.ts';
import { useUnsent } from './unsent.ts';
import { quietly } from './hostReach.ts';

type Recognition = { start(): void; stop(): void; abort(): void; onresult: ((e: any) => void) | null; onend: (() => void) | null; onerror: ((e: any) => void) | null; continuous: boolean; interimResults: boolean; lang: string };
const SpeechRecognition: (new () => Recognition) | undefined = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
const AudioContextClass: typeof AudioContext | undefined = (window as any).AudioContext ?? (window as any).webkitAudioContext;

/** Whether this browser can dictate by itself. */
export const canDictate = !!SpeechRecognition;
/** Whether this browser can record for the host to hear. */
const canRecord = !!AudioContextClass && !!navigator.mediaDevices?.getUserMedia;

/** Words as You Speak (Settings → Voice, this device's): each batch into the box as it's heard. */
export const WORDS_AS_YOU_SPEAK = 'ah.wordsAsYouSpeak';
const live = () => {
  try {
    return localStorage.getItem(WORDS_AS_YOU_SPEAK) !== 'off';
  } catch {
    return true;
  }
};

/** The host a box dictates through: its client, and its `voice` feature (0: the browser hears; not known: asked). */
export type VoiceHost = { client: HostApi; voice?: number };
/**
 * The box words go into: its text, where its caret is, and a way to set both. `empty`: nothing in it
 * (no words, files or chips: ✓ there sends what's said once it's written); `send`: its Send.
 */
export type MicBox = { text: string; caret: () => number; set: (text: string, caret: number) => void; empty?: () => boolean; send?: () => void };
/** The box as dictation reads and writes it, kept current between renders. */
export type BoxAccess = { get: () => Box; set: (b: Box) => void };

// Each host's voice settings, as last read: a press knows the way at once (Safari only lets the
// microphone and audio start in the press itself), and each box that shows reads them again.
const known = new Map<string, VoiceSettings | null>();
const listeners = new Set<() => void>();
function refresh(host: VoiceHost): Promise<VoiceSettings | null> {
  if (host.voice === 0) return Promise.resolve(null);
  return host.client.voice().then(
    (s) => {
      known.set(host.client.base, s);
      listeners.forEach((l) => l());
      return s;
    },
    // A host that can't say (an older one, or down): nobody there hears it, until it can.
    () => (known.has(host.client.base) ? (known.get(host.client.base) ?? null) : (known.set(host.client.base, null), null)),
  );
}
const heardBy = (host: VoiceHost | undefined) => (host && host.voice !== 0 && canRecord && known.get(host.client.base)?.speech ? known.get(host.client.base)! : null);
/** The first press after the page loads, before the host's settings are in: it asks them (3 s at most) rather than guessing. */
const asking = (host: VoiceHost | undefined) => !!host && host.voice !== 0 && canRecord && !known.has(host.client.base);

/** Loudness while listening, about thirty times a second, to whoever draws it (never through React). */
export type Levels = { subscribe(fn: (level: number) => void): () => void };

/**
 * Start, finish and cancel dictation into `box`. `host`: the box's host, whose speech subscription
 * hears it when it has one. `heard`: the browser's words not yet final, while it listens. Stops when the view goes.
 */
export function useDictation(box: MicBox, host?: VoiceHost) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [heard, setHeard] = useState('');
  // Send pressed while the words are still being written (the app's sendWhenWritten): it goes once
  // they're in. `pressed`: you pressed it (✓ in an empty box arms it without), which an edit doesn't undo.
  const whenWritten = useRef<{ pressed: boolean } | null>(null);
  const [armed, setArmed] = useState(false);
  const [sendSoon, setSendSoon] = useState(0);
  const emptyAtStart = useRef(false);
  const [, redraw] = useState(0);
  const recognition = useRef<Recognition | null>(null);
  const dictation = useRef<HostDictation | null>(null);
  const span = useRef<LiveSpan | null>(null);
  /** What went in tidied, for as long as it stands as it was put, and what you said. */
  const tidy = useRef<{ at: LiveSpan; said: string } | null>(null);
  const [tidied, setTidied] = useState(false);
  const keepTidy = (t: typeof tidy.current) => {
    tidy.current = t;
    setTidied(!!t);
  };
  /** Pressed again (or cancelled) before the microphone was ready: done so as soon as it is. */
  const soon = useRef<'finish' | 'cancel' | null>(null);
  const levels = useMemo(() => {
    const fns = new Set<(l: number) => void>();
    return { fns, subscribe: (fn: (l: number) => void) => (fns.add(fn), () => void fns.delete(fn)) };
  }, []);

  // The box, current between renders: what we set is what's there until the next render says otherwise.
  const latest = useRef(box);
  latest.current = box;
  const mine = useRef<string | null>(null);
  const access = useRef<BoxAccess>({
    get: () => ({ text: mine.current ?? latest.current.text, caret: latest.current.caret() }),
    set: (b) => {
      mine.current = b.text;
      latest.current.set(b.text, b.caret);
    },
  }).current;
  // A change that wasn't ours: what went in as you spoke moves with it, or becomes yours.
  const shown = useRef(box.text);
  useEffect(() => {
    const before = shown.current;
    shown.current = box.text;
    if (box.text === mine.current) return void (mine.current = null);
    mine.current = null;
    dictation.current?.follow(before, box.text);
    span.current?.follow(before, box.text);
    tidy.current?.at.follow(before, box.text);
    if (tidy.current?.at.edited) keepTidy(null);
  }, [box.text]);

  const base = host?.client.base;
  useEffect(() => {
    if (!host) return;
    const l = () => redraw((n) => n + 1);
    listeners.add(l);
    refresh(host);
    return () => void listeners.delete(l);
  }, [base, host?.voice]);
  useEffect(
    () => () => {
      recognition.current?.stop();
      dictation.current?.finish();
    },
    [],
  );
  // The words are in (this render has them): Send.
  useEffect(() => void (sendSoon && latest.current.send?.()), [sendSoon]);
  const disarm = () => {
    whenWritten.current = null;
    setArmed(false);
  };

  useEffect(() => {
    if (phase !== 'listening') return;
    voiceBus.listen(1);
    return () => voiceBus.listen(-1);
  }, [phase === 'listening']);

  useUnsent(phase !== 'idle');
  // The screen stays on while it listens and writes: a pause to think mustn't put the phone to sleep mid-sentence.
  useEffect(() => {
    if (phase === 'idle') return;
    let on = true;
    let release = () => {};
    quietly(() => import('./wakeLock.ts')).then((m) => on && (release = m.holdAwake()), () => {});
    return () => ((on = false), release());
  }, [phase !== 'idle']);

  function byBrowser() {
    if (!SpeechRecognition) return;
    const r = new SpeechRecognition();
    r.continuous = true;
    r.interimResults = true;
    r.lang = navigator.language || 'en-US';
    const words = import('./liveWords.ts');
    span.current = null;
    r.onresult = (e: any) => {
      let final = '';
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) (e.results[i].isFinal ? (final += e.results[i][0].transcript) : (interim += e.results[i][0].transcript));
      setHeard(interim.trim());
      if (final.trim())
        void words.then(({ LiveSpan }) => {
          span.current ??= new LiveSpan();
          access.set(span.current.place(access.get(), final.trim()));
        });
    };
    r.onend = () => {
      recognition.current = null;
      setHeard('');
      setPhase('idle');
    };
    r.onerror = (e: any) => {
      setPhase('idle');
      if (e?.error === 'not-allowed') showNotice('Microphone blocked', 'Allow microphone access for this site, then try again.');
    };
    recognition.current = r;
    r.start();
    setPhase('listening');
  }

  function byHost(settings: VoiceSettings | Promise<VoiceSettings | null>, client: HostApi) {
    // In the press: Safari starts neither later.
    const ctx = new AudioContextClass!();
    void ctx.resume();
    // The voice as the microphone hears it, as the app records it: the browser's noise suppression and
    // gain would flatten the pauses the batches are cut at (the cutter follows the room's own level).
    const stream = navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false } });
    soon.current = null;
    setPhase('listening');
    const told = Promise.race([settings, new Promise<null>((r) => setTimeout(() => r(null), 3000))]);
    Promise.all([stream, import('./hostDictation.ts'), told]).then(
      ([stream, { hostDictation }, settings]) => {
        if (!settings?.speech) {
          // Nobody on the host hears it after all: this browser does.
          stream.getTracks().forEach((t) => t.stop());
          void ctx.close().catch(() => {});
          setPhase('idle');
          // Stopped or cancelled while it waited to learn who hears it: it stays stopped, the
          // microphone off. (Nothing was heard yet, so there's nothing to write either way.)
          const stopped = soon.current;
          soon.current = null;
          if (stopped) return;
          return void (canDictate ? byBrowser() : toast({ text: 'Pick who hears you in Settings → Voice', tone: 'error' }));
        }
        dictation.current = hostDictation({
          client,
          settings,
          ctx,
          stream,
          box: access,
          live: live(),
          on: {
            phase: (p) => {
              setPhase(p);
              if (p !== 'idle') return;
              dictation.current = null;
              // Nothing went in (a failure, nothing heard): nothing to send.
              disarm();
            },
            written: (edited) => {
              const w = whenWritten.current;
              disarm();
              if (w && (w.pressed || !edited)) setSendSoon((n) => n + 1);
            },
            tidied: (at, said) => keepTidy({ at, said }),
            level: (l) => levels.fns.forEach((fn) => fn(l)),
            notice: (text, tone, retry) => toast(retry ? { text, tone, action: { label: 'Try Again', run: retry } } : { text, tone }),
          },
        });
        if (soon.current) dictation.current[soon.current]();
      },
      (e) => {
        void ctx.close().catch(() => {});
        setPhase('idle');
        if (e?.name === 'NotAllowedError') showNotice('Microphone blocked', 'Allow microphone access for this site, then try again.');
        else toast({ text: 'Couldn’t start listening', detail: e?.message, tone: 'error' });
      },
    );
  }

  /** Done speaking (✓, the mic again, a held mic let go): the words go in. */
  function finish() {
    if (phase !== 'listening') return;
    // ✓ in a box that was empty: what's said is the message, sent once it's written.
    if (emptyAtStart.current && !whenWritten.current) whenWritten.current = { pressed: false };
    if (dictation.current) dictation.current.finish();
    else if (recognition.current) recognition.current.stop();
    else soon.current = 'finish';
  }

  function toggle() {
    if (phase === 'listening') finish();
    else start();
  }

  function start() {
    if (phase !== 'idle') return;
    voiceBus.stopReading();
    keepTidy(null);
    const settings = heardBy(host);
    emptyAtStart.current = latest.current.empty?.() ?? !latest.current.text.trim();
    disarm();
    const fresh = host ? refresh(host) : null;
    if (settings && host) byHost(settings, host.client);
    else if (asking(host) && fresh) byHost(fresh, host!.client);
    else byBrowser();
  }

  /** Send pressed (or Return) while the words are being written: sent once they're in; pressed again, not. */
  function arm() {
    if (phase !== 'writing') return;
    whenWritten.current = whenWritten.current ? null : { pressed: true };
    setArmed(!!whenWritten.current);
  }

  /** Nothing of this dictation stays in the box. */
  function cancel() {
    disarm();
    if (dictation.current) return dictation.current.cancel();
    const r = recognition.current;
    if (r) {
      r.onresult = null;
      r.abort();
      const gone = span.current?.finish(access.get(), '');
      if (gone) access.set(gone);
    } else soon.current = 'cancel';
    setHeard('');
    setPhase('idle');
  }

  /** Your own words in place of the tidied ones. */
  function asSaid() {
    const back = tidy.current?.at.finish(access.get(), tidy.current.said);
    keepTidy(null);
    if (back) access.set(back);
  }

  return { available: canDictate || !!heardBy(host), listening: phase === 'listening', writing: phase === 'writing', armed, heard, levels: levels as Levels, toggle, start, finish, cancel, arm, tidied, asSaid };
}
