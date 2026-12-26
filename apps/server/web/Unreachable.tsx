import { useEffect, useState } from 'react';
import { AhMark } from './icons.tsx';

/** Asked again this often while it's in front; at once when the device is back online. */
const AGAIN_MS = 5000;

/** What this device calls the host: its machine name, the first part of its address. */
export const hostLabel = () => location.hostname.split('.')[0] || 'the host';

/** The page is at this machine's own name: there's no tailnet to check, nor a host that sleeps. */
const own = () => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);

/**
 * A launch with the host out of reach (Tailscale down, the machine asleep or off): ah's own
 * screen, from the page the service worker kept, instead of the browser's error. Nothing of
 * what the host said is shown (none of it is kept on the device). It keeps asking, and ah
 * opens where it was as soon as the host answers. `crowded`: the host is there, and the
 * browser's other tabs hold every connection to it.
 */
export function Unreachable({ crowded, onRetry }: { crowded: boolean; onRetry: () => void }) {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const again = () => document.visibilityState === 'visible' && onRetry();
    const up = () => (setOnline(navigator.onLine), again());
    const timer = window.setInterval(again, AGAIN_MS);
    window.addEventListener('online', up);
    window.addEventListener('offline', up);
    document.addEventListener('visibilitychange', again);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', up);
      window.removeEventListener('offline', up);
      document.removeEventListener('visibilitychange', again);
    };
  }, []);
  return (
    <div className="lock">
      <div className="lock-card" role="status">
        <div className="brand">
          <span className="logo">
            <AhMark />
          </span>
          <span className="brand-name">ah</span>
        </div>
        <h1>{crowded ? 'No connection left for this tab' : `Can't reach ${hostLabel()}`}</h1>
        <p className="hint">
          {crowded
            ? "ah is running, but the browser's other ah tabs hold every connection it allows. Close one, or a pane in one, and this tab opens."
            : own()
              ? 'Check that ah is running. If it is open in other tabs, close one, or a pane in one: a browser allows only a few connections. ah opens as soon as it answers.'
              : online
                ? 'Check that this device is on your tailnet and the host is awake. ah opens as soon as it answers.'
                : "This device is offline. ah opens as soon as it's back and the host answers."}
        </p>
        <button className="btn primary big" onClick={onRetry}>
          Try again
        </button>
      </div>
    </div>
  );
}
