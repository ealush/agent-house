// Dictation into a box: what's said lands in it for you to read before it goes. On a host whose
// speech subscription hears you (Settings → Voice), the microphone's audio goes to it in batches cut
// at pauses (hostDictation.ts, loaded at the first press), as the app's does; otherwise the browser's
// own speech recognition writes it down. Where neither can (Firefox on a host that doesn't hear),
// there's no mic button.
import { useEffect, useRef, useState } from 'react';
import type { HostApi } from './api.ts';
import { showNotice } from './ask.tsx';
import { toast } from './toast.tsx';
import type { HostDictation, Phase } from './hostDictation.ts';
import type { VoiceSettings } from './voice.ts';
import { holdAwake } from './wakeLock.ts';

type Recognition = { start(): void; stop(): void; onresult: ((e: any) => void) | null; onend: (() => void) | null; onerror: ((e: any) => void) | null; continuous: boolean; interimResults: boolean; lang: string };
const SpeechRecognition: (new () => Recognition) | undefined = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
const AudioContextClass: typeof AudioContext | undefined = (window as any).AudioContext ?? (window as any).webkitAudioContext;

/** Whether this browser can dictate by itself. */
export const canDictate = !!SpeechRecognition;
/** Whether this browser can record for the host to hear. */
const canRecord = !!AudioContextClass && !!navigator.mediaDevices?.getUserMedia;

/** Text after what's there, with a space between when it needs one. */
export const appendSaid = (text: string, said: string) => `${text}${text && !/\s$/.test(text) ? ' ' : ''}${said.trim()}`;

/** The host a box dictates through: its client, and its `voice` feature (0: the browser hears; not known: asked). */
export type VoiceHost = { client: HostApi; voice?: number };

// Each host's voice settings, as last read: a press knows the way at once (Safari only lets the
// microphone and audio start in the press itself), and each box that shows reads them again.
const known = new Map<string, VoiceSettings | null>();
const listeners = new Set<() => void>();
function refresh(host: VoiceHost) {
  if (host.voice === 0) return;
  host.client.voice().then(
    (s) => {
      known.set(host.client.base, s);
      listeners.forEach((l) => l());
    },
    () => {},
  );
}
const heardBy = (host: VoiceHost | undefined) => (host && host.voice !== 0 && canRecord && known.get(host.client.base)?.speech ? known.get(host.client.base)! : null);

/**
 * Start and stop dictation; what's said goes to `onSaid`. `host`: the box's host, whose speech
 * subscription hears it when it has one. Stops when the view goes.
 */
export function useDictation(onSaid: (said: string) => void, host?: VoiceHost) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [, redraw] = useState(0);
  const recognition = useRef<Recognition | null>(null);
  const dictation = useRef<HostDictation | null>(null);
  /** Pressed again before the microphone was ready: done as soon as it is. */
  const stopSoon = useRef(false);
  const said = useRef(onSaid);
  said.current = onSaid;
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
  // The screen stays on while it listens and writes: a pause to think mustn't put the phone to sleep mid-sentence.
  useEffect(() => (phase !== 'idle' ? holdAwake() : undefined), [phase !== 'idle']);

  function byBrowser() {
    if (!SpeechRecognition) return;
    const r = new SpeechRecognition();
    r.continuous = true;
    r.interimResults = false;
    r.lang = navigator.language || 'en-US';
    r.onresult = (e: any) => {
      let heard = '';
      for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) heard += e.results[i][0].transcript;
      if (heard.trim()) said.current(heard.trim());
    };
    r.onend = () => {
      recognition.current = null;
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

  function byHost(settings: VoiceSettings, client: HostApi) {
    // In the press: Safari starts neither later.
    const ctx = new AudioContextClass!();
    void ctx.resume();
    // The voice as the microphone hears it, as the app records it: the browser's noise suppression and
    // gain would flatten the pauses the batches are cut at (the cutter follows the room's own level).
    const stream = navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false } });
    stopSoon.current = false;
    setPhase('listening');
    Promise.all([stream, import('./hostDictation.ts')]).then(
      ([stream, { hostDictation }]) => {
        dictation.current = hostDictation({
          client,
          settings,
          ctx,
          stream,
          on: {
            phase: (p) => {
              setPhase(p);
              if (p === 'idle') dictation.current = null;
            },
            words: (text) => said.current(text),
            notice: (text, tone, retry) => toast(retry ? { text, tone, action: { label: 'Try Again', run: retry } } : { text, tone }),
          },
        });
        if (stopSoon.current) dictation.current.finish();
      },
      (e) => {
        void ctx.close().catch(() => {});
        setPhase('idle');
        if (e?.name === 'NotAllowedError') showNotice('Microphone blocked', 'Allow microphone access for this site, then try again.');
        else toast({ text: 'Couldn’t start listening', detail: e?.message, tone: 'error' });
      },
    );
  }

  function toggle() {
    if (phase === 'writing') return;
    if (phase === 'listening') {
      if (dictation.current) dictation.current.finish();
      else if (recognition.current) recognition.current.stop();
      else stopSoon.current = true;
      return;
    }
    const settings = heardBy(host);
    if (host) refresh(host);
    if (settings && host) byHost(settings, host.client);
    else byBrowser();
  }

  return { available: canDictate || !!heardBy(host), listening: phase === 'listening', writing: phase === 'writing', toggle };
}
