import type { ComponentType } from 'react';
import type { MarkdownProps } from './MarkdownView.tsx';

let View: ComponentType<MarkdownProps> | null = null;
let loading: Promise<void> | null = null;
/** Markdown still showing its words as written, told when the renderer is here. */
export const waiting = new Set<() => void>();
/** The renderer, once it's here. */
export const markdownView = () => View;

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
