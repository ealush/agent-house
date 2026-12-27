import { memo, useEffect, useState } from 'react';
import { CROWDED } from './errors.ts';
import { watchFull, type Full } from './otherTabs.ts';

/**
 * The host stopped answering an open page (`error`, from its state stream, useHosts.ts), or the
 * device went offline: said where the toast shows, on every layout, over what the page last
 * showed (still there, as it was). Gone once the host answers again; the stream reconnects by
 * itself. Or the host is there and the browser has no connection left for a request: the page
 * looks alive, and nothing sent from it goes out. Nothing is kept on the device for this: it's what's on screen.
 */
export const Reach = memo(function Reach({ error, host }: { error: string | null; host: string | null }) {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(navigator.onLine);
    window.addEventListener('online', on);
    window.addEventListener('offline', on);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', on);
    };
  }, []);
  const [full, setFull] = useState<Full>(null);
  useEffect(() => watchFull(setFull), []);
  // Cut off for a reason of its own (the device, the host) comes first: closing a pane wouldn't help.
  const crowded = online && (!error || error === CROWDED) ? (error ? 'tab' : full) : null;
  const away = !online || !!error || !!crowded;
  return (
    <div role="status">
      {away && (
        <div className="top-pill reach">
          <span className="dot offline" aria-hidden />
          <span className="words">
            {crowded === 'tab' ? 'No connection left for this tab' : crowded ? "Nothing can be sent: the browser's connections are used up" : online ? `Can't reach ${host ?? 'the host'}` : 'This device is offline'}
            <small>{crowded === 'here' ? 'Close a pane' : crowded === 'tabs' ? 'Close a pane, or another ah tab' : crowded ? 'Close another ah tab, or a pane in one' : 'Showing what it last said · reconnecting'}</small>
          </span>
        </div>
      )}
    </div>
  );
});
