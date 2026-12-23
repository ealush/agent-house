import { useEffect, useRef, useState } from 'react';
import { api, type Subscription } from './api.ts';
import { showError } from './ask.tsx';
import { errorText } from './errors.ts';
import { Icon } from './icons.tsx';
import { Loading } from './states.tsx';
import {
  languageName,
  languages,
  narrationLabel,
  preferredReadingModel,
  preferredSpeechModel,
  readingVoice,
  SAMPLE_SENTENCE,
  sampleFor,
  STYLES,
  voiceLevel,
  browserHears,
  type VoiceChange,
  type VoiceReading,
  type VoiceSettings,
  type VoiceStyle,
} from './voice.ts';

// Settings → Voice, as the app's (SettingsView.swift's Voice page): who hears you, who tidies
// what's heard, the language, the words to spell right, the microphone, and who reads agents'
// messages aloud. Everything but the microphone is the host's (GET/PUT /api/voice), so the app
// and every browser dictate and read the same way. A host without the `voice` feature hears
// nothing: this browser's own speech recognition writes it down, as before.

const NONE = '';
// One sample at a time: a new pick stops the last.
let sample: HTMLAudioElement | null = null;
function play(src: string) {
  sample?.pause();
  sample = new Audio(src);
  void sample.play().catch(() => {});
}

export function VoicePanel({ features }: { features: Record<string, number> | undefined }) {
  const level = voiceLevel(features);
  const canDictate = browserHears();
  const [settings, setSettings] = useState<VoiceSettings | null>(null);
  const [subs, setSubs] = useState<Subscription[]>([]);
  const [speechModels, setSpeechModels] = useState<string[]>([]);
  const [chatModels, setChatModels] = useState<string[]>([]);
  const [readers, setReaders] = useState<{ models: string[]; voices: Record<string, string[]> }>({ models: [], voices: {} });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function relist(s: VoiceSettings, list: Subscription[]) {
    const [speech, chat, reading] = await Promise.all([
      s.speech ? api.voiceModels(s.speech.subscriptionId).then((r) => r.models, () => []) : [],
      s.cleanup ? (() => {
        const sub = list.find((x) => x.id === s.cleanup!.subscriptionId);
        return sub ? api.subscriptionModels({ baseUrl: sub.baseUrl, id: sub.id }).then((r) => r.models, () => []) : [];
      })() : [],
      level.reads && s.reading ? api.voiceModels(s.reading.subscriptionId, 'reading').then((r) => ({ models: r.models, voices: r.voices ?? {} }), () => ({ models: [], voices: {} })) : { models: [], voices: {} },
    ]);
    setSpeechModels(speech);
    setChatModels(chat);
    setReaders(reading);
  }

  useEffect(() => {
    if (!level.hears) return;
    let live = true;
    Promise.all([api.voice(), api.subscriptions()]).then(
      ([s, list]) => {
        if (!live) return;
        setSettings(s);
        setSubs(list);
        void relist(s, list);
      },
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
      sample?.pause();
    };
  }, [level.hears]);

  /** True when the host took it. */
  async function save(change: VoiceChange, again = false): Promise<boolean> {
    setBusy(true);
    try {
      const s = await api.saveVoice(change);
      setSettings(s);
      setError(null);
      if (again) await relist(s, subs);
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function hearWith(id: string) {
    if (!id) return void save({ speech: null }, true);
    let listed: string[];
    try {
      listed = (await api.voiceModels(id)).models;
    } catch (e) {
      return setError(`Couldn’t list its speech models: ${errorText(e)}`);
    }
    const model = preferredSpeechModel(listed);
    if (!model) return setError(`${subs.find((s) => s.id === id)?.name ?? 'That provider'} lists no speech models. Groq and OpenAI keys can hear you.`);
    setSpeechModels(listed);
    await save({ speech: { subscriptionId: id, model } });
  }

  async function readWith(id: string) {
    if (!id) return void save({ reading: null }, true);
    let listed: { models: string[]; voices: Record<string, string[]> };
    try {
      const r = await api.voiceModels(id, 'reading');
      listed = { models: r.models, voices: r.voices ?? {} };
    } catch (e) {
      return setError(`Couldn’t list its voices: ${errorText(e)}`);
    }
    const model = preferredReadingModel(listed.models);
    if (!model) return setError(`${subs.find((s) => s.id === id)?.name ?? 'That provider'} lists no text-to-speech models. A Groq or OpenAI key can read aloud.`);
    // Its models only once it's the one reading: a refused change keeps the last one's.
    if (await save({ reading: { subscriptionId: id, model, voice: readingVoice(model, listed.voices, null) } })) setReaders(listed);
  }

  /** A voice or narration picked: its shipped sample plays, as the app's does. */
  async function readAs(reading: VoiceReading, change: { model?: string; voice?: string; narration?: string | null }) {
    const model = change.model ?? reading.model;
    const next = { subscriptionId: reading.subscriptionId, model, voice: change.voice ?? readingVoice(model, readers.voices, reading.voice), ...('narration' in change ? { narration: change.narration } : {}) };
    if (!(await save({ reading: next }))) return;
    const src = sampleFor({ ...next, narration: 'narration' in change ? change.narration : reading.narration });
    if (src && (change.voice || 'narration' in change)) play(src);
  }

  async function hear(reading: VoiceReading) {
    const src = sampleFor(reading);
    if (src) return play(src);
    try {
      play(URL.createObjectURL(await api.speak(SAMPLE_SENTENCE)));
    } catch (e) {
      showError(e, 'Couldn’t read the sample');
    }
  }

  if (!level.hears)
    return (
      <section className="sec-card">
        <h2>Voice</h2>
        <p className="hint">
          {canDictate
            ? 'This host’s Agent House can’t hear dictation yet. Until it’s updated, this browser writes down what you say.'
            : 'This host’s Agent House can’t hear dictation yet, and this browser can’t write down what you say. Once the host is updated, a Groq or OpenAI key on it can.'}
        </p>
      </section>
    );
  if (!settings) return <section className="sec-card">{error ? <p className="panel-msg">{error}</p> : <Loading className="panel-msg" />}</section>;

  const s = settings;
  const style = STYLES.find((x) => x.id === s.style) ?? STYLES[1];
  const here = languageName(navigator.language.split('-')[0]);
  const reading = level.reads ? (s.reading ?? null) : null;
  const voices = reading ? (readers.voices[reading.model] ?? []) : [];
  const narrations = reading?.narrations ?? [];
  const hasKey = subs.some((x) => /groq|openai/i.test(x.baseUrl));

  return (
    <div className="system-panels voice-settings">
      {error && (
        <p className="voice-error" role="alert">
          {error}
        </p>
      )}
      <section className="sec-card">
        <h2>Speech to Text</h2>
        <div className="voice-fields">
          <Choice label="Hears You" value={s.speech?.subscriptionId ?? NONE} disabled={busy} onChange={(id) => void hearWith(id)}>
            <option value={NONE}>This Browser</option>
            {subs.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </Choice>
          {s.speech && (
            <Choice label="Model" name="Speech model" value={s.speech.model} disabled={busy} onChange={(m) => m && m !== s.speech!.model && void save({ speech: { subscriptionId: s.speech!.subscriptionId, model: m } })}>
              {withCurrent(speechModels, s.speech.model).map((m) => <option key={m}>{m}</option>)}
            </Choice>
          )}
        </div>
        {!s.speech && !hasKey && (
          <a className="btn" href="#settings/subscriptions">
            <Icon name="plus" size={14} /> Add a Groq Key…
          </a>
        )}
        <p className="hint">
          {s.speech
            ? `Recordings go through your host to ${s.speech.name}. Its key stays on the host.`
            : canDictate
              ? 'This browser writes down what you say: free, and the words show as you speak. A Groq or OpenAI key on the host hears more languages and code words better.'
              : 'This browser can’t write down what you say. A Groq or OpenAI key on the host can.'}
        </p>
      </section>

      <section className="sec-card">
        <h2>Tidy Up</h2>
        <div className="voice-fields">
          <Choice label="Tidied By" value={s.cleanup?.subscriptionId ?? NONE} disabled={busy} onChange={(id) => void save({ cleanup: id ? { subscriptionId: id, model: '' } : null }, true)}>
            <option value={NONE}>Nobody</option>
            {subs.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </Choice>
          {s.cleanup && (
            <>
              <Choice label="Model" name="Tidying model" value={s.cleanup.model} disabled={busy} onChange={(m) => void save({ cleanup: { subscriptionId: s.cleanup!.subscriptionId, model: m } })}>
                <option value="">{subs.find((x) => x.id === s.cleanup!.subscriptionId)?.model ?? 'Its own'}</option>
                {chatModels.filter((m) => m !== subs.find((x) => x.id === s.cleanup!.subscriptionId)?.model).map((m) => <option key={m}>{m}</option>)}
              </Choice>
              <Choice label="Style" value={s.style} disabled={busy} onChange={(v) => void save({ style: v as VoiceStyle })}>
                {STYLES.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
              </Choice>
            </>
          )}
        </div>
        <p className="hint">{s.cleanup && s.style !== 'verbatim' ? `${style.summary} It never adds or answers anything. If it can’t tidy them, your words go in as said.` : 'Your words go in as said.'}</p>
      </section>

      <section className="sec-card">
        <h2>Language</h2>
        <div className="voice-fields">
          <Choice label="Language" quiet value={s.language} disabled={busy} onChange={(code) => void save({ language: code })}>
            <option value="auto">Automatic</option>
            {languages(s.language).map((code) => <option key={code} value={code}>{languageName(code)}</option>)}
          </Choice>
        </div>
        <p className="hint">What the speech model listens for. Automatic hears any language; this browser then listens for {here}.</p>
      </section>

      <Words words={s.vocabulary} disabled={busy} onChange={(vocabulary) => void save({ vocabulary })} />

      <section className="sec-card">
        <h2>On This Device</h2>
        <WordsAsYouSpeak />
        <p className="hint">
          A long dictation is heard in parts of about ten seconds while you speak. On, each goes into the box as soon as it’s heard, and everything is tidied once you’re done; off,
          the words go in when you’re done.
        </p>
        <Microphone />
        <p className="hint">{s.speech ? `This browser writes it down when ${s.speech.name} can’t be reached.` : 'Dictation is written down by this browser’s own speech recognition.'}</p>
      </section>

      {level.reads && (
        <section className="sec-card">
          <h2>Read Aloud</h2>
          <div className="voice-fields">
            <Choice label="Read By" value={reading?.subscriptionId ?? NONE} disabled={busy} onChange={(id) => void readWith(id)}>
              <option value={NONE}>Off</option>
              {subs.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </Choice>
            {reading && (
              <>
                <Choice label="Model" name="Reading model" value={reading.model} disabled={busy} onChange={(m) => m !== reading.model && void readAs(reading, { model: m })}>
                  {withCurrent(readers.models, reading.model).map((m) => <option key={m}>{m}</option>)}
                </Choice>
                {voices.length ? (
                  <Choice label="Voice" value={reading.voice} disabled={busy} onChange={(v) => v !== reading.voice && void readAs(reading, { voice: v })}>
                    {withCurrent(voices, reading.voice).map((v) => <option key={v} value={v}>{v[0].toUpperCase() + v.slice(1)}</option>)}
                  </Choice>
                ) : (
                  <TypedVoice voice={reading.voice} disabled={busy} onChange={(v) => void readAs(reading, { voice: v })} />
                )}
                <ReadingSpeed />
                {level.narrates && narrations.length > 0 && (
                  <Choice label="Narration" value={reading.narration ?? NONE} disabled={busy} onChange={(n) => void readAs(reading, { narration: n || null })}>
                    {!reading.narration && <option value={NONE}>None</option>}
                    {narrations.map((n) => <option key={n} value={n}>{narrationLabel(n)}</option>)}
                  </Choice>
                )}
              </>
            )}
          </div>
          {reading && (
            <button type="button" className="btn" onClick={() => void hear(reading)}>
              <Icon name="speaker" size={14} /> Hear a Sample
            </button>
          )}
          <p className="hint">
            {reading
              ? `Open an agent’s message menu (its ⋯, or a long press), then Read Aloud. The words go through your host to ${reading.name}, a few sentences at a time, each asked for as the one before it plays; its key stays on the host.${reading.languages.length ? ` It reads ${reading.languages.map((l) => languageName(l)).join(', ')} only; the rest is left out.` : ''}${narrations.length ? ' Narration is how the voice reads: warm, friendly, calm or professional.' : ''}`
              : 'Pick a Groq or OpenAI subscription to read agents’ messages aloud. Add one under Hears You.'}
          </p>
        </section>
      )}
    </div>
  );
}

/** A list with the one in use in it, even when the provider's list has dropped it. */
const withCurrent = (listed: string[], current: string) => (current && !listed.includes(current) ? [current, ...listed] : listed);

/** A labelled picker; `quiet` when its card's title already says what it is (its name stays for screen readers). */
function Choice({ label, name = label, quiet = false, value, disabled, onChange, children }: { label: string; name?: string; quiet?: boolean; value: string; disabled?: boolean; onChange: (v: string) => void; children: React.ReactNode }) {
  return (
    <label className="field">
      <span className={quiet ? 'sr-only' : undefined}>{label}</span>
      <select aria-label={name} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        {children}
      </select>
    </label>
  );
}

/** A voice for a model whose voices aren't listed: any name, taken when the field is left. */
function TypedVoice({ voice, disabled, onChange }: { voice: string; disabled: boolean; onChange: (v: string) => void }) {
  const [typed, setTyped] = useState(voice);
  useEffect(() => setTyped(voice), [voice]);
  const done = () => {
    const v = typed.trim();
    if (v && v !== voice) onChange(v);
  };
  return (
    <label className="field">
      <span>Voice</span>
      <input data-saved={voice} value={typed} disabled={disabled} spellCheck={false} autoCapitalize="off" onChange={(e) => setTyped(e.target.value)} onBlur={done} onKeyDown={(e) => e.key === 'Enter' && done()} />
    </label>
  );
}

/** Names and terms dictation should write your way: each once, whatever its case. */
function Words({ words, disabled, onChange }: { words: string[]; disabled: boolean; onChange: (words: string[]) => void }) {
  const [word, setWord] = useState('');
  const add = () => {
    const w = word.trim();
    setWord('');
    if (!w || words.some((x) => x.toLowerCase() === w.toLowerCase())) return;
    onChange([...words, w]);
  };
  return (
    <section className="sec-card">
      <h2>Words to Spell Right</h2>
      {words.length > 0 && (
        <ul className="voice-words">
          {words.map((w) => (
            <li key={w}>
              <span>{w}</span>
              <button type="button" className="icon-btn" aria-label={`Remove ${w}`} title={`Remove ${w}`} disabled={disabled} onClick={() => onChange(words.filter((x) => x !== w))}>
                <Icon name="close" size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <label className="field voice-word">
        <span className="sr-only">Add a Word</span>
        <input
          value={word}
          placeholder="Add a Word"
          aria-label="Add a Word"
          disabled={disabled}
          spellCheck={false}
          autoCapitalize="off"
          enterKeyHint="done"
          onChange={(e) => setWord(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            add();
          }}
        />
      </label>
      <p className="hint">Names and terms dictation should write the way you do, like SwiftUI, GRDB or tmux.</p>
    </section>
  );
}

type Mic = 'granted' | 'prompt' | 'denied' | 'unknown';
/** The microphone, as this browser lets this page have it: Allowed, a button to ask, or where to turn it on. */
function Microphone() {
  const [mic, setMic] = useState<Mic>('unknown');
  const status = useRef<PermissionStatus | null>(null);
  useEffect(() => {
    let live = true;
    navigator.permissions?.query({ name: 'microphone' as PermissionName }).then(
      (p) => {
        if (!live) return;
        status.current = p;
        setMic(p.state as Mic);
        p.onchange = () => setMic(p.state as Mic);
      },
      () => {},
    );
    return () => {
      live = false;
      if (status.current) status.current.onchange = null;
    };
  }, []);
  async function allow() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
      setMic('granted');
    } catch {
      setMic('denied');
    }
  }
  return (
    <div className="voice-row">
      <span className="grow">Microphone</span>
      {mic === 'granted' ? (
        <span className="dim">Allowed</span>
      ) : mic === 'denied' ? (
        <span className="dim">Blocked: allow it in this site’s settings</span>
      ) : (
        <button type="button" className="btn" disabled={!navigator.mediaDevices} onClick={() => void allow()}>
          Allow
        </button>
      )}
    </div>
  );
}

// dictation.ts reads it (WORDS_AS_YOU_SPEAK); not imported, so this page keeps clear of the entry's modules.
const LIVE_KEY = 'ah.wordsAsYouSpeak';
/** Words as You Speak: this device's, on unless turned off. */
function WordsAsYouSpeak() {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem(LIVE_KEY) !== 'off';
    } catch {
      return true;
    }
  });
  return (
    <label className="search-toggle voice-toggle">
      <input
        type="checkbox"
        switch=""
        checked={on}
        onChange={(e) => {
          setOn(e.target.checked);
          try {
            localStorage.setItem(LIVE_KEY, e.target.checked ? 'on' : 'off');
          } catch {}
        }}
      />
      <span>Words as You Speak</span>
    </label>
  );
}

// readAloud.ts reads it (SPEED_KEY); not imported, so Settings keeps clear of the reader.
const SPEED_KEY = 'ah.readAloudSpeed';
const SPEEDS = [
  ['slower', 'Slower'],
  ['normal', 'Normal'],
  ['faster', 'Faster'],
  ['fastest', 'Fastest'],
] as const;
/** How fast messages are read on this device (its playback rate, pitch kept). */
function ReadingSpeed() {
  const [speed, setSpeed] = useState(() => {
    try {
      return localStorage.getItem(SPEED_KEY) ?? 'normal';
    } catch {
      return 'normal';
    }
  });
  return (
    <Choice
      label="Speed"
      value={speed}
      onChange={(v) => {
        setSpeed(v);
        try {
          localStorage.setItem(SPEED_KEY, v);
        } catch {}
      }}
    >
      {SPEEDS.map(([id, label]) => (
        <option key={id} value={id}>
          {label}
        </option>
      ))}
    </Choice>
  );
}
