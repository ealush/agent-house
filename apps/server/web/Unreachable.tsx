import { useEffect, useState } from 'react';
import { AhMark } from './icons.tsx';

/** Asked again this often while it's in front; at once when the device is back online. */
const AGAIN_MS = 5000;

/** What this device calls the host: its machine name, the first part of its address. */
export const hostLabel = () => location.hostname.split('.')[0] || 'the host';

/**
 * A launch with the host out of reach (Tailscale down, the machine asleep or off): ah's own
 * screen, from the page the service worker kept, instead of the browser's error. Nothing of
 * what the host said is shown (none of it is kept on the device). It keeps asking, and ah
 * opens where it was as soon as the host answers.
 */
export function Unreachable({ onRetry }: { onRetry: () => void }) {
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
        <h1>Can't reach {hostLabel()}</h1>
        <p className="hint">{online ? 'Check that this device is on your tailnet and the host is awake. ah opens as soon as it answers.' : "This device is offline. ah opens as soon as it's back and the host answers."}</p>
        <button className="btn primary big" onClick={onRetry}>
          Try again
        </button>
      </div>
    </div>
  );
}
