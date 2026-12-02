import { useEffect, useState } from 'react';
import { chosen, disablePush, enablePush, pushState, pushSupport, type PushChoice } from './notify.ts';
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

export function NotifySettings({ onChange }: { onChange: (active: boolean) => void }) {
  const support = pushSupport();
  const [choice, setChoice] = useState<PushChoice>({ waiting: false, done: false, preview: 'full' });
  const [active, setActive] = useState(false);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (support !== 'ok') return;
    pushState()
      .then((s) => {
        if (s) setChoice({ ...s.events, preview: s.preview });
        setActive(!!s);
      })
      .catch(() => {})
      .finally(() => setChecked(true));
  }, []);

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
      {support === 'ok' && (
        <>
          <label className="check">
            <input type="checkbox" switch="" disabled={busy || blocked} checked={choice.waiting} onChange={(e) => save({ ...choice, waiting: e.target.checked })} />
            <span>
              <strong>Needs you</strong> <span className="hint">— an agent is waiting for input or permission</span>
            </span>
          </label>
          <label className="check">
            <input type="checkbox" switch="" disabled={busy || blocked} checked={choice.done} onChange={(e) => save({ ...choice, done: e.target.checked })} />
            <span>
              <strong>Finished</strong> <span className="hint">— an agent completed a turn</span>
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
              <strong>Hide what they say</strong> <span className="hint">— a lock screen shows only that a session needs you or finished</span>
            </span>
          </label>
          <p className="hint">{active ? 'Push is on for this device, even when ah is closed.' : 'Off for this device.'}</p>
        </>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
    </>
  );
}
