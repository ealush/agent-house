// Your own message quoted (the app's ComposerModel.quoteOwn), kept out of snippets.ts so the
// first load doesn't carry it: only the conversation (gui/GuiSurface.tsx, gui/swipeQuote.ts),
// which loads later, quotes your own message.

/**
 * The picture markers the transcript writes ("[Image #3]") say nothing, so they go; only
 * pictures left quote as "Picture". The rest stands as written, empty lines and a code's
 * indents too. A quote in the box carries no source here (its words are found by
 * quoteSource.ts), so there is no "You" to name: the agent reads it as `> ` lines, as an
 * answer's quote.
 */
export function quoteOwn(text: string): string {
  const words = text.replace(/[ \t]*\[Image #\d+\](?=[ \t]*(\n|$))/g, '').replace(/\[Image #\d+\][ \t]*/g, '');
  return words.trim() ? words : 'Picture';
}
