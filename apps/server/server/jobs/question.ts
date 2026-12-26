// A decision that asks more than go or stop: one of a few options, or an answer in your own
// words (docs/spec/13-conductor.md, CND-4). Pure: what may be asked, and what an answer means.
import { JobError } from './error.ts';
import { ahSays, type MessageFrom } from '../envelope.ts';

export type Question = {
  /** What you choose from, as short labels. */
  options?: string[];
  /** You may answer in your own words. */
  freeText?: boolean;
  /** Unanswered this many seconds after it was put to you, it expires. */
  expiresSeconds?: number;
};

/** How one was answered, or that it wasn't: a run's `outcome`. */
export type Answered = {
  decision: 'approved' | 'declined' | 'answered' | 'expired';
  /** The option chosen, word for word. */
  choice?: string;
  /** The answer in words: the option, or what you wrote. */
  answer?: string;
  note?: string;
  /** A person signed in decided it. Not there, who did isn't known: sign-in is off, or it's from before ah kept this. */
  person?: true;
};

export type AnswerInput = { approve?: boolean; choice?: string; text?: string; note?: string };

export const OPTION_MAX = 60;
export const ANSWER_MAX = 4000;
const NOTE_MAX = 2000;
/** How many a session may have open at once: more is a list to talk through, not questions. */
export const OPEN_MAX = 10;

/** Whether it's answered with an option or words, rather than go or stop. */
export const isQuestion = (q: Question): boolean => !!q.options?.length || q.freeText === true;

/** Refuses a question that couldn't be shown or answered. */
export function checkQuestion(q: Question): void {
  const bad = (msg: string): never => {
    throw new JobError(400, 'invalid_action', msg);
  };
  if (q.options !== undefined) {
    if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 4) bad('options are 2 to 4 short labels (leave them out for an answer in words)');
    for (const o of q.options) if (typeof o !== 'string' || !o.trim() || o !== o.trim() || o.length > OPTION_MAX || /[\r\n]/.test(o)) bad(`each option is one line of at most ${OPTION_MAX} characters, with no spaces around it`);
    if (new Set(q.options.map((o) => o.toLowerCase())).size !== q.options.length) bad('options must differ from each other');
  }
  if (q.freeText !== undefined && typeof q.freeText !== 'boolean') bad('freeText must be true or false');
  if (q.expiresSeconds !== undefined && (!Number.isInteger(q.expiresSeconds) || q.expiresSeconds < 60 || q.expiresSeconds > 30 * 86_400)) bad('expiresSeconds must be a whole number between 60 and 2592000');
}

/** What you said to it, or why that isn't an answer to it. */
export function answerTo(q: Question, said: AnswerInput): Answered {
  const note = said.note?.trim() ? { note: said.note.slice(0, NOTE_MAX) } : {};
  const given = [said.approve !== undefined, said.choice !== undefined, said.text !== undefined].filter(Boolean).length;
  if (given !== 1) throw new JobError(400, 'invalid_decision', 'answer with one of approve, choice or text');
  if (said.approve === false) return { decision: 'declined', ...note };
  if (!isQuestion(q)) {
    if (said.approve !== true) throw new JobError(400, 'invalid_decision', 'this decision is go ahead or stop: approve must be true or false');
    return { decision: 'approved', ...note };
  }
  const how = [q.options?.length ? `choose one of: ${q.options.join(', ')}` : '', q.freeText ? 'answer in words' : ''].filter(Boolean).join(', or ');
  if (said.choice !== undefined) {
    if (!q.options?.includes(said.choice)) throw new JobError(400, 'unknown_choice', `"${said.choice.slice(0, OPTION_MAX)}" isn't one of its options: ${how}`);
    return { decision: 'answered', choice: said.choice, answer: said.choice, ...note };
  }
  const text = said.text?.trim();
  // An app from before there were options says only go ahead, which answers nothing here.
  if (!text || !q.freeText) throw new JobError(400, 'choice_required', `it needs more than go ahead: ${how}`);
  if (text.length > ANSWER_MAX) throw new JobError(400, 'invalid_decision', `an answer is at most ${ANSWER_MAX} characters`);
  return { decision: 'answered', answer: text, ...note };
}

/** The answer as a follow-up quotes it (`{{answer}}`): what you chose or wrote, and your note. */
export const answerWords = (a: Partial<Answered>): string | null => (a.answer ? [a.answer, a.note].filter(Boolean).join('\n') : null);

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * What the session that asked is told, by ah: typed into it, or queued behind its turn. An answer
 * is your words alone; which question it's to goes in its tag (server/envelope.ts).
 */
export function tellAsker(asker: string, runId: string, title: string, a: Partial<Answered>): { text: string; from: MessageFrom } {
  const about = { question: oneLine(title), run: runId };
  if (a.decision === 'expired') return { text: `Your question "${about.question}" got no answer in the time you gave it. Go on with your best judgment, and say what you assumed.`, from: ahSays(asker, { kind: 'event', event: 'expired', ...about }) };
  const note = a.note ? `\n\nNote: ${a.note}` : '';
  if (a.decision === 'declined') return { text: `Your question "${about.question}" was closed without an answer. Go on with your best judgment, or leave out what depended on it.${note}`, from: ahSays(asker, { kind: 'event', event: 'closed', ...about }) };
  return { text: `${a.answer ?? a.choice ?? ''}${note}`, from: ahSays(asker, a.person ? { kind: 'answer', ...about } : { kind: 'event', event: 'answered', ...about }) };
}

/** One the session took back, or that went with it: nobody is told, so only its conversation on your devices says it. */
export const takenBack = (asker: string, runId: string, title: string): { text: string; from: MessageFrom } => ({
  text: 'It was taken back before you answered.',
  from: ahSays(asker, { kind: 'event', event: 'withdrawn', question: oneLine(title), run: runId }),
});
