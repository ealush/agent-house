/**
 * The keys that move the caret in a text box, on the computer the test runs on. A Mac has others: Home and End scroll
 * there, Ctrl+A goes to the line's start and Cmd+A takes everything. `takeRtlLine` selects from the caret to the end of
 * a right-to-left line, which on a Mac is its left (Ctrl+Shift+E, the Mac's key for any line's end, is ah's own).
 */
export const CARET =
  process.platform === 'darwin'
    ? { all: 'Meta+a', top: 'Meta+ArrowUp', lineStart: 'Control+a', lineEnd: 'Control+e', takeRtlLine: 'Shift+Meta+ArrowLeft' }
    : { all: 'Control+a', top: 'Control+Home', lineStart: 'Home', lineEnd: 'End', takeRtlLine: 'Shift+End' };
