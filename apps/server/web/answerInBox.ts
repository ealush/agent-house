// The answer to a question a reply ends in (gui/ClosingAsk.tsx), in the message box: the question as a quote, the answer
// under it, both yours to change before you send. With quotes, so not the first screen's (quotes.ts).
import { change } from './boxEdit.ts';
import { removeQuote, type Message, type Writing } from './message.ts';
import { asMessage, caretAt, show } from './quotesInBox.ts';

/** `pick`: the one pressed. */
export type Answer = { question: string; answers: string[]; pick: string };

/** Which stretch of words stands under the question; 0: it isn't quoted. */
const under = (m: Message, question: string) => m.findIndex((x) => typeof x !== 'string' && x.quote === question) + 1;
/** The answer those words begin with. */
const begins = (said: string, answers: string[]) =>
  answers.toSorted((a, b) => b.length - a.length).find((a) => said.trimStart().startsWith(a) && !/^[\p{L}\p{N}]/u.test(said.trimStart().slice(a.length))) ?? null;

/** What a box's text answers to the question, if one of these. */
export function answerIn(text: string, question: string, answers: string[]): string | null {
  const m = asMessage(text);
  const i = under(m, question);
  return i ? begins(m[i] as string, answers) : null;
}

/** With `pick` under its question: in the place of the answer that stood there, what you wrote after that kept. Pressed again it goes, and its question, unless you wrote more. */
export function answered(m: Message, { question, answers, pick }: Answer): Writing {
  const i = under(m, question);
  if (!i) {
    const over = (m.at(-1) as string).trimEnd();
    return { message: [...m.slice(0, -1), over, { quote: question }, pick], caret: [m.length + 1, pick.length] };
  }
  const said = (m[i] as string).trimStart();
  const was = begins(said, answers);
  const rest = was ? said.slice(was.length) : said && `\n${said}`;
  if (was !== pick) return { message: m.with(i, pick + rest), caret: [i, pick.length] };
  return rest.trim() ? { message: m, caret: [i, pick.length] } : removeQuote({ message: m.with(i, rest.trim()) }, i - 1);
}

/** `quietly`: without the keyboard, where it isn't up. */
export function answer(el: HTMLTextAreaElement, a: Answer, quietly: boolean, put: (text: string) => void) {
  const { message, caret } = answered(asMessage(el.value), a);
  if (quietly && document.activeElement !== el) put(show(message));
  else change(el, show(message), caretAt(message, caret), put);
}
