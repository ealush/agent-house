import { memo, useEffect, useState } from 'react';

/**
 * The host stopped answering an open page (`error`, from its state stream, useHosts.ts), or the
 * device went offline: said where the toast shows, on every layout, over what the page last
 * showed (still there, as it was). Gone once the host answers again; the stream reconnects by
 * itself. Nothing is kept on the device for this: it's what's on screen.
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
  const away = !online || !!error;
  return (
    <div role="status">
      {away && (
        <div className="top-pill reach">
          <span className="dot offline" aria-hidden />
          <span className="words">
            {online ? `Can't reach ${host ?? 'the host'}` : 'This device is offline'}
            <small>Showing what it last said · reconnecting</small>
          </span>
        </div>
      )}
    </div>
  );
});
