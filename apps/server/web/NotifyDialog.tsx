import { useEffect, useState } from 'react';
import { chosen, pushSupport, type PushChoice } from './notify.ts';
import { disablePush, enablePush, pushState, testPush, type PushFailed } from './pushSetup.ts';
import { age } from './agents.ts';
import { useNow } from './clock.ts';
import { errorText } from './errors.ts';

// Per-device notification opt-in (F25), rendered flat wherever it is needed.
// Push arrives even when ah isn't open. When it's off for a reason other than your choice (the
// browser blocks ah's notifications, or the subscription was lost), it says so, as the app's
// "Notifications are off" banner does.

/** Why alerts don't reach this device though it chose them, or null when nothing's wrong. */
function offBecause(choice: PushChoice | null, active: boolean): { text: string; again?: string } | null {
  const permission = typeof Notification === 'undefined' ? 'default' : Notification.permission;
  if (permission === 'denied') return { text: "Notifications are blocked for ah in this browser. Allow them in the browser's settings for this site, then come back here." };
  if (!choice || active) return null;
  if (permission === 'default') return { text: 'Alerts stopped: this browser no longer has permission to show them.', again: 'Allow Again' };
  return { text: "Alerts stopped: this device's subscription was lost (the browser or the host dropped it).", again: 'Turn On Again' };
}

function whyFailed({ at, status }: PushFailed, now: number): string {
  const when = age(at / 1000, now);
  const said = when === 'now' ? 'just now' : /^\d+[mh]$/.test(when) ? `${when} ago` : /:/.test(when) ? `at ${when}` : when;
  // Answered late or not at all, it may well be here.
  return status === null
    ? `The last alert may not have got here, ${said}: this browser's push service didn't answer in time.`
    : `The last alert didn't get here, ${said}: this browser's push service turned it down (${status}).`;
}

export function NotifySettings({ onChange }: { onChange: (active: boolean) => void }) {
  const support = pushSupport();
  const [choice, setChoice] = useState<PushChoice>({ waiting: false, done: false, preview: 'full' });
  const [active, setActive] = useState(false);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failed, setFailed] = useState<PushFailed | null>(null);
  /** How a test goes. */
  const [test, setTest] = useState<'sending' | 'sent' | null>(null);
  const now = useNow();

  const look = () =>
    pushState().then((s) => {
      if (s) setChoice({ ...s.events, preview: s.preview });
      setActive(!!s);
      setFailed(s?.failed ?? null);
    });
  useEffect(() => {
    if (support !== 'ok') return;
    look()
      .catch(() => {})
      .finally(() => setChecked(true));
  }, []);

  async function sendTest() {
    setBusy(true);
    setError(null);
    setTest('sending');
    try {
      setTest((await testPush()) ? 'sent' : null);
      await look();
    } catch (e) {
      setTest((t) => (t === 'sending' ? null : t));
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function save(next: PushChoice) {
    setBusy(true);
    setError(null);
    try {
      if (next.waiting || next.done) await enablePush(next);
      else await disablePush();
      setChoice(next);
      setActive(next.waiting || next.done);
      onChange(next.waiting || next.done);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const off = support === 'ok' && checked ? offBecause(chosen(), active) : null;
  const blocked = !!off && !off.again;
  return (
    <>
      {support === 'insecure' && (
        <p className="hint">Push needs HTTPS. Open ah through <code>pnpm serve</code> (your *.ts.net address) to enable it.</p>
      )}
      {support === 'unsupported' && (
        <p className="hint">This browser can't receive push. On iPhone/iPad, use Share → Add to Home Screen and open ah from there.</p>
      )}
      {off && (
        <div className="warn notify-off" role="status">
          <span>{off.text}</span>
          {off.again && (
            <button type="button" className="btn small" disabled={busy} onClick={() => save(chosen()!)}>
              {off.again}
            </button>
          )}
        </div>
      )}
      {active && !off && failed && (
        <div className="warn notify-off" role="status">
          <span>{whyFailed(failed, now)}</span>
        </div>
      )}
      {support === 'ok' && (
        <>
          <label className="check">
            <input type="checkbox" switch="" disabled={busy || blocked} checked={choice.waiting} onChange={(e) => save({ ...choice, waiting: e.target.checked })} />
            <span>
              Needs you <small>An agent waits for an answer or permission.</small>
            </span>
          </label>
          <label className="check">
            <input type="checkbox" switch="" disabled={busy || blocked} checked={choice.done} onChange={(e) => save({ ...choice, done: e.target.checked })} />
            <span>
              Finished <small>An agent completed a turn.</small>
            </span>
          </label>
          <label className="check">
            <input
              type="checkbox"
              switch=""
              disabled={busy || blocked || !active}
              checked={choice.preview === 'private'}
              onChange={(e) => save({ ...choice, preview: e.target.checked ? 'private' : 'full' })}
            />
            <span>
              Hide what they say <small>A lock screen shows only that a session needs you or finished.</small>
            </span>
          </label>
        </>
      )}
      {active && !off && (
        <div className="notify-test">
          <button type="button" className="btn small" aria-disabled={busy} onClick={() => void (busy || sendTest())}>
            Send a Test
          </button>
          <span role="status">
            {test === 'sending' && 'Sending…'}
            {test === 'sent' && "Sent. It should show here in a moment. If it doesn't, this device may be holding back the browser's notifications."}
          </span>
        </div>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
    </>
  );
}
