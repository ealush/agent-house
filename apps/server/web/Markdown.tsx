import { useEffect, useState } from 'react';
import type { MarkdownProps } from './MarkdownView.tsx';
import { loadMarkdown, markdownView, waiting } from './markdownLoad.ts';

/** How soon a renderer that didn't come is asked for again (and at once when the device is back online). */
const RETRY_MS = 5000;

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
    if (markdownView()) return;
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
    if (markdownView()) done();
    else attempt();
    addEventListener('online', attempt);
    return () => {
      stopped = true;
      clearTimeout(retry);
      waiting.delete(done);
      removeEventListener('online', attempt);
    };
  }, []);
  const View = markdownView();
  return View ? <View {...props} /> : <div className="md md-loading">{props.text}</div>;
}
