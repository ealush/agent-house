import { lazy, Suspense, type ComponentType } from 'react';
import type { MarkdownProps } from './MarkdownView.tsx';

let View: ComponentType<MarkdownProps> | null = null;
let loading: Promise<unknown> | null = null;
/** Loads the renderer (MarkdownView.tsx), once; main.tsx asks for it when the page is idle. */
export const loadMarkdown = () => (loading ??= import('./MarkdownView.tsx').then((m) => (View = m.MarkdownView)));
const Lazy = lazy(() => loadMarkdown().then(() => ({ default: View! })));

/**
 * Model markdown: GFM tables, links, lists and code come free. Raw HTML is
 * never rendered (react-markdown's default) and unsafe URLs are dropped.
 * Pass resolveHref to route links somewhere custom (the GUI opens repo paths
 * through the files API); returning null renders the text without a link.
 *
 * The renderer is half the page's script and the first screen (the inbox) has no markdown:
 * it loads on its own, and until it's here the text shows as it was written.
 */
export function Markdown(props: MarkdownProps) {
  if (View) return <View {...props} />;
  return (
    <Suspense fallback={<div className="md md-loading">{props.text}</div>}>
      <Lazy {...props} />
    </Suspense>
  );
}
