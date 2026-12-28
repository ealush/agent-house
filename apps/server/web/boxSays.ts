// What a session's message box says while it holds a quote, for the conversation above it: a question picked an answer to
// shows which (gui/ClosingAsk.tsx). Nothing without a quote, so typing tells no one.
const said = new Map<string, string>();
const readers = new Set<() => void>();
export const boxSays = (uid: string) => said.get(uid) ?? '';
export const onBoxSays = (read: () => void) => (readers.add(read), () => void readers.delete(read));
export function sayBox(uid: string, text: string) {
  if (boxSays(uid) === text) return;
  text ? said.set(uid, text) : said.delete(uid);
  for (const read of readers) read();
}
