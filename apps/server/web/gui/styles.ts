import href from './gui.css?url';

// The conversation's styles (gui.css), for whatever draws a piece of one: the conversation itself, a
// file's preview, a note's pictures. Not in the page's first load: nothing on it needs them.

let ready: Promise<void> | null = null;

/**
 * Loads them once. Ahead of the page's own stylesheet, where they stood when all of it was one file:
 * styles.css and site-theme.css go on winning a tie with them, whenever they arrive.
 */
export function guiStyles(): Promise<void> {
  return (ready ??= new Promise<void>((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.onload = () => resolve();
    link.onerror = () => {
      link.remove();
      ready = null;
      // The words of a missing chunk, so a deploy that took the file loads the new build (newBuild.ts).
      reject(new Error(`Unable to preload CSS for ${href}`));
    };
    document.head.insertBefore(link, document.head.querySelector('link[rel="stylesheet"], style'));
  }));
}

/** A part of the page together with these styles, asked for at once: neither shows without the other. */
export const withGuiStyles = <M>(part: Promise<M>): Promise<M> => Promise.all([part, guiStyles()]).then(([m]) => m);
