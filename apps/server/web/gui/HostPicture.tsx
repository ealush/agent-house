// A picture from ah that didn't come: asked for again by itself while the connection is the
// trouble, then a box saying so that a press tries again. One that isn't there says that. The
// iPhone app's HostImage says the same.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../icons.tsx';

/** The pauses before it's asked for again, by itself. */
const PAUSES = [1000, 3000, 8000];

type Lost = { is: 'pausing' } | { is: 'unreached' } | { is: 'no'; words: string };

/** Only what ah serves is asked about: one on the web, or inline, is left to the browser. */
const ours = (src: string) => /^\/(?![/\\])/.test(src);

/** Why `src` didn't come, reading no more of it than that takes. Null: it's there after all. */
async function why(src: string): Promise<Lost | null> {
  const giveUp = new AbortController();
  try {
    const res = await fetch(src, { signal: giveUp.signal });
    if (res.status === 404) {
      const body = await res.json().catch(() => null);
      return { is: 'no', words: body?.code === 'upload_removed' && typeof body.error === 'string' ? body.error : 'Picture not found' };
    }
    if (res.ok) return null;
    return res.status >= 500 || res.status === 408 || res.status === 409 || res.status === 429 ? { is: 'unreached' } : { is: 'no', words: 'Can’t show this picture' };
  } catch {
    return { is: 'unreached' };
  } finally {
    giveUp.abort();
  }
}

/**
 * `children` draws the picture: `key` on its image (a new one asks again), `onError` on it too.
 * `onNo`: told when it won't come however often it's asked.
 */
export function HostPicture({ src, name, onNo, children }: { src: string; name: string; onNo?: () => void; children: (key: number, onError: () => void) => ReactNode }) {
  const [asking, setAsking] = useState(0);
  const [lost, setLost] = useState<Lost | null>(null);
  const failures = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const here = useRef(true);
  const now = useRef(lost);
  now.current = lost;

  const again = () => {
    clearTimeout(timer.current);
    setLost(null);
    setAsking((n) => n + 1);
  };
  const onError = () => {
    if (!ours(src)) return;
    void why(src).then((found) => {
      if (!here.current) return;
      if (found?.is === 'no') {
        setLost(found);
        onNo?.();
        return;
      }
      const pause = PAUSES[failures.current++];
      // There, and it still won't draw: not a picture the browser reads.
      if (pause === undefined) return setLost(found ?? { is: 'no', words: 'Can’t show this picture' });
      setLost({ is: 'pausing' });
      timer.current = setTimeout(again, pause);
    });
  };

  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
      clearTimeout(timer.current);
    };
  }, []);
  // Asked for again when the network or the page comes back.
  useEffect(() => {
    const back = () => {
      if (document.visibilityState === 'hidden' || !now.current || now.current.is === 'no') return;
      failures.current = 0;
      again();
    };
    addEventListener('online', back);
    document.addEventListener('visibilitychange', back);
    return () => {
      removeEventListener('online', back);
      document.removeEventListener('visibilitychange', back);
    };
  }, []);

  if (!lost) return <>{children(asking, onError)}</>;
  if (lost.is === 'unreached') {
    return (
      <button type="button" className="picture-notice" title={name} onClick={() => { failures.current = 0; again(); }}>
        <Icon name="reload" size={16} />
        <span><strong>Couldn’t load the picture</strong><small>Try again</small></span>
      </button>
    );
  }
  return (
    <span className="picture-notice" title={name} role="status">
      <Icon name="image" size={16} />
      <span><strong>{lost.is === 'pausing' ? 'Trying again…' : lost.words}</strong><small>{name}</small></span>
    </span>
  );
}
