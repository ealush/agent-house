import { memo, useEffect, useRef, useState } from 'react';
import { Icon } from './icons.tsx';
import { settleDrafts } from './useDraftSync.ts';
import { unsent } from './unsent.ts';

/**
 * A page open for days (the home-screen app, an iPad) outlives the build it loaded: after a
 * deploy it asks for chunks the host no longer has, and talks to a newer server. It finds out
 * by asking for index.html (a 304 while nothing changed) and comparing the build named there
 * (vite.config.ts) with its own: when the host is back after a drop (a deploy restarts it),
 * when the device comes back to the page, and now and then while it's in front. Then it offers
 * Reload, and reloads by itself once put down, never over a draft the host hasn't got or an
 * open dialog, or words only the page has (unsent.ts). A part of the page that's gone from the
 * host waits for those too (reloadWhenKept.ts), and says so here. None in dev, where Vite serves what's on disk.
 */

/** This page's build; null in dev. */
const BUILD = typeof document === 'undefined' ? null : (document.querySelector<HTMLMetaElement>('meta[name="ah-build"]')?.content ?? null);
/** Back to the page more often than this asks only once. */
const SHOW_EVERY_MS = 10_000;
/** In front all along: still asked now and then. */
const POLL_EVERY_MS = 15 * 60_000;

/** The build the host serves now; null when that can't be read (offline, mid-deploy, dev). */
async function servedBuild(): Promise<string | null> {
  try {
    const res = await fetch('/', { cache: 'no-cache', signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    return /<meta name="ah-build" content="([^"]+)"/.exec(await res.text())?.[1] ?? null;
  } catch {
    return null;
  }
}

export const UpdateOffer = memo(function UpdateOffer() {
  const [updated, setUpdated] = useState(false);
  const [later, setLater] = useState(false);
  const [word, setWord] = useState<'saving' | 'unsaved' | 'unsent' | null>(null);
  const updatedRef = useRef(false);

  // A part you asked for is only in the new build, and what you've written holds the reload.
  useEffect(() => {
    const onWaits = () => {
      setLater(false);
      setWord('unsent');
      setUpdated(true);
    };
    window.addEventListener('ah:reload-waits', onWaits);
    return () => window.removeEventListener('ah:reload-waits', onWaits);
  }, []);

  useEffect(() => {
    if (!BUILD) return;
    let asked = 0;
    let asking = false;
    let reloading = false;
    /** Put down with a new build waiting: nobody sees the reload. Not over what only the page holds. */
    const reloadUnseen = async () => {
      if (!updatedRef.current || reloading || document.visibilityState !== 'hidden') return;
      if (document.querySelector('dialog[open]') || unsent()) return;
      reloading = true;
      const saved = await settleDrafts();
      reloading = false;
      if (saved && document.visibilityState === 'hidden' && !document.querySelector('dialog[open]') && !unsent()) location.reload();
    };
    const ask = async (often = false) => {
      if (updatedRef.current || asking || (!often && Date.now() - asked < SHOW_EVERY_MS)) return;
      asking = true;
      asked = Date.now();
      const served = await servedBuild();
      asking = false;
      if (!served || served === BUILD) return;
      updatedRef.current = true;
      setUpdated(true);
      void reloadUnseen();
    };
    const onShow = () => (document.visibilityState === 'visible' ? void ask() : void reloadUnseen());
    const onBack = () => void ask(true);
    const poll = window.setInterval(() => document.visibilityState === 'visible' && void ask(true), POLL_EVERY_MS);
    document.addEventListener('visibilitychange', onShow);
    window.addEventListener('ah:host-back', onBack);
    window.addEventListener('online', onBack);
    return () => {
      clearInterval(poll);
      document.removeEventListener('visibilitychange', onShow);
      window.removeEventListener('ah:host-back', onBack);
      window.removeEventListener('online', onBack);
    };
  }, []);

  const reload = async (anyway = false) => {
    if (!anyway && unsent()) return setWord('unsent');
    setWord('saving');
    if ((await settleDrafts()) || anyway) return location.reload();
    setWord('unsaved');
  };

  // Always there, so the words are spoken when they come (a region born with them may not be).
  return (
    <div role="status" className="update-live">
      {updated && !later && (
        <div className="top-pill update-offer">
          <span className="words">
            ah was updated
            <small>{word === 'unsent' ? "What you've written may not be saved yet" : word === 'unsaved' ? "A draft hasn't reached the host yet" : word === 'saving' ? 'Saving your draft…' : "What you've typed is kept"}</small>
          </span>
          <button className="btn small primary" disabled={word === 'saving'} onClick={() => void reload(word === 'unsaved' || word === 'unsent')}>
            {word === 'unsaved' || word === 'unsent' ? 'Reload anyway' : 'Reload'}
          </button>
          <button className="icon-btn small" aria-label="Later" title="Later" onClick={() => setLater(true)}>
            <Icon name="close" size={12} />
          </button>
        </div>
      )}
    </div>
  );
});
