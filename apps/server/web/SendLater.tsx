// Send later: a message to this session at a time you pick, from its menu (the app's Send Later).
// A job under the hood (server/jobs): it shows in Jobs, can be paused, and runs with the page closed.
import { useEffect, useId, useRef, useState } from 'react';
import type { HostApi } from './api.ts';
import { useAhDialog } from './dialog.tsx';
import { errorText } from './errors.ts';
import { SheetBar } from './sheet.tsx';
import { laterChoices, laterInput, sendLaterRequest } from './sendLater.ts';

export function SendLater({ client, uid, title, onClose }: { client: HostApi; uid: string; title: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { dismiss, props } = useAhDialog(dialog, onClose);
  useEffect(() => dialog.current?.showModal(), []);
  const ids = useId();
  const choices = laterChoices(new Date());
  const [text, setText] = useState('');
  const [pick, setPick] = useState(choices[choices.length > 1 ? 1 : 0].id);
  const [custom, setCustom] = useState(laterInput(choices[0].at));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // What's in its box is the message, as it usually is.
  useEffect(() => {
    client.draft(uid).then((d) => d?.text && setText((t) => t || d.text), () => {});
  }, [client, uid]);
  const at = pick === 'custom' ? Math.floor(new Date(custom).getTime() / 1000) : (choices.find((c) => c.id === pick)?.at ?? 0);
  const lack = !text.trim() ? 'Say what to send.' : !(at > Date.now() / 1000) ? 'Choose a time ahead.' : null;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (lack) return;
    setSaving(true);
    setError(null);
    try {
      await client.createJob(sendLaterRequest(uid, title, text, at));
      window.dispatchEvent(new CustomEvent('ah:toast', { detail: `Will send ${new Date(at * 1000).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` }));
      onClose();
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  }

  return (
    <dialog ref={dialog} className="dialog new-session job-editor send-later" aria-label="Send later" {...props}>
      <SheetBar onClose={dismiss} />
      <form onSubmit={(e) => void save(e)}>
        <header className="ns-head">
          <h2>Send later</h2>
          <p className="hint">To {title}. It goes when the time comes, with this page closed.</p>
        </header>
        <div className="field">
          <label htmlFor={`${ids}m`}>Message</label>
          <textarea id={`${ids}m`} value={text} onChange={(e) => setText(e.target.value)} rows={4} placeholder="Pull main and rerun the checks." autoFocus />
        </div>
        <div className="field" role="radiogroup" aria-label="When">
          <div className="send-later-picks">
            {[...choices, { id: 'custom', label: 'Pick a time…', at: 0 }].map((c) => (
              <button key={c.id} type="button" role="radio" aria-checked={pick === c.id} className={`btn ${pick === c.id ? 'primary' : 'ghost'}`} onClick={() => setPick(c.id)}>
                {c.label}
              </button>
            ))}
          </div>
          {pick === 'custom' && <input type="datetime-local" aria-label="Date and time" value={custom} onChange={(e) => setCustom(e.target.value)} />}
          {at > 0 && <small className="hint">{new Date(at * 1000).toLocaleString([], { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</small>}
        </div>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <span className="hint job-missing" role="status">
            {lack ?? ''}
          </span>
          <button type="button" className="btn ghost" onClick={dismiss}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!!lack || saving}>
            Schedule
          </button>
        </div>
      </form>
    </dialog>
  );
}
