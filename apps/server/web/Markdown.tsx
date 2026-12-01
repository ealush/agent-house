import { useEffect, useState, type ComponentType } from 'react';
import type { MarkdownProps } from './MarkdownView.tsx';

let View: ComponentType<MarkdownProps> | null = null;
let loading: Promise<void> | null = null;
/** Markdown still showing its words as written, told when the renderer is here. */
const waiting = new Set<() => void>();
/** How soon a renderer that didn't come is asked for again (and at once when the device is back online). */
const RETRY_MS = 5000;

/**
 * Loads the renderer (MarkdownView.tsx), once; main.tsx asks for it when the page is idle.
 * A load that fails (offline, Tailscale reconnecting, a deploy that took the chunk away, which
 * main.tsx's `vite:preloadError` reload doesn't repeat within 30 s) is forgotten, so the next
 * ask tries again: a failure kept would leave markdown unrendered until a reload.
 */
export function loadMarkdown(): Promise<void> {
  loading ??= import('./MarkdownView.tsx')
    .then((m) => {
      // A failure main.tsx took over (to reload the page) arrives as nothing at all.
      if (!m?.MarkdownView) throw new Error("the markdown renderer didn't load");
      View = m.MarkdownView;
      for (const done of waiting) done();
    })
    .catch((e) => {
      loading = null;
      throw e;
    });
  return loading;
}

/**
 * Model markdown: GFM tables, links, lists and code come free. Raw HTML is
 * never rendered (react-markdown's default) and unsafe URLs are dropped.
 * Pass resolveHref to route links somewhere custom (the GUI opens repo paths
 * through the files API); returning null renders the text without a link.
 *
 * The renderer is half the page's script and the first screen (the inbox) has no markdown:
 * it loads on its own, and until it's here the text shows as it was written. Not React.lazy:
 * a lazy component keeps a failed load, and throws it to the page's one error boundary.
 */
export function Markdown(props: MarkdownProps) {
  const [, loaded] = useState(0);
  useEffect(() => {
    if (View) return;
    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const done = () => !stopped && loaded((n) => n + 1);
    const attempt = () => {
      clearTimeout(retry);
      void loadMarkdown().catch(() => {
        if (!stopped) retry = setTimeout(attempt, RETRY_MS);
      });
    };
    waiting.add(done);
    // Loaded while this one was mounting.
    if (View) done();
    else attempt();
    addEventListener('online', attempt);
    return () => {
      stopped = true;
      clearTimeout(retry);
      waiting.delete(done);
      removeEventListener('online', attempt);
    };
  }, []);
  return View ? <View {...props} /> : <div className="md md-loading">{props.text}</div>;
}
