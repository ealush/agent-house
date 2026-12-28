import { useSyncExternalStore } from 'react';
import { mayAnswer, SETTLE_MS } from '../askGuard.ts';
import { boxSays, onBoxSays } from '../boxSays.ts';
import { closingAsks } from '../closingAsk.ts';
import { haptic } from '../haptic.ts';
import { Icon } from '../icons.tsx';
import { late } from '../motion.ts';
import { words, type MdNode } from '../points.ts';
import { quotes } from '../quotesLater.ts';

/** A remark plugin for the last reply of a turn that's over: where it ends in a question with its answers in it, they stand under it as buttons. */
export const remarkClosingAsk = (uid: string) => () => (tree: MdNode) => {
  const [ask, ...more] = closingAsks(tree);
  // Several at once stay words.
  if (!ask || more.length || ask.item !== undefined) return;
  const last = tree.children![ask.block];
  if (words(last).replace(/\s+/g, ' ').trim() === ask.question) last.data = { ...last.data, hProperties: { ...last.data?.hProperties, className: ['asks'] } };
  tree.children!.push({ type: 'paragraph', children: [], data: { hName: 'closing-ask', hProperties: { uid, question: ask.question, answers: JSON.stringify(ask.answers) } } });
};

/** The one last pressed, and when: pressed again as fast as that it's the same press, and would go out again. Another one is a change of mind, and counts at once.
 *  And where, and where each of them stood then: the box grows as it takes one, and they go up from under the finger. */
let pressed = { pick: '', at: -Infinity, x: Infinity, y: 0, stood: new WeakMap<Element, DOMRect>() };
/** The second press of two comes down this near the first (still.ts has the same). */
const AGAIN_PX = 24;
/** That second press is the first one's, whatever it lands on now: another answer that came there, a message whose menu a tap opens, a link, the quote in the box.
 */
function goesOn(e: MouseEvent): boolean {
  if (e.timeStamp - pressed.at >= SETTLE_MS || Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) > AGAIN_PX) return false;
  const on = e.target as Element;
  // What you may have gone to in that time: Send, and a request's own answers, which have their guard (still.ts).
  if (on.closest('.send-btn, .ask-panel')) return false;
  const answer = on.closest('.closing-answer');
  const was = answer && pressed.stood.get(answer);
  // It stood there already: another answer, pressed near its neighbour. (The same one twice is told below.)
  return !(was && e.clientX >= was.left && e.clientX <= was.right && e.clientY >= was.top && e.clientY <= was.bottom);
}
/** The same one again, as fast as that. */
const again = (pick: string | null, at: number) => pick === pressed.pick && at - pressed.at < SETTLE_MS;
/** Whether what's pressed there does nothing, for either reason: it doesn't light up either (pressLight.ts), or that answer would look taken. */
late.spent = (e, key = false) => (!key && goesOn(e)) || again((e.target as Element).closest('.closing-answer')?.textContent ?? null, e.timeStamp);
/** Only its click and a mouse's going down are heard: a scroll or a long press begun meanwhile goes on. */
function second(e: MouseEvent) {
  // A key's, a screen reader's: it's on what it's on.
  if (e.detail === 0 || !goesOn(e)) return;
  e.preventDefault();
  e.stopPropagation();
}
// The press of a mouse too: two on words select one.
if (typeof window !== 'undefined') for (const type of ['mousedown', 'click'] as const) window.addEventListener(type, second, true);

/** Its answers. One pressed is written into the message box under the question, to send or to change; nothing is sent by it. */
export function ClosingAsk({ uid, question, answers }: { uid: string; question: string; answers: string[] }) {
  const picked = useSyncExternalStore(onBoxSays, () => (boxSays(uid) && quotes()?.answerIn(boxSays(uid), question, answers)) || null);
  return (
    <div className="closing-ask" role="group" aria-label={question}>
      {answers.map((pick) => (
        <button key={pick} type="button" className="closing-answer" dir="auto" aria-pressed={pick === picked} onClick={(e) => {
          if (!mayAnswer(-Infinity) || again(pick, e.timeStamp)) return;
          const all = e.currentTarget.parentElement!.children;
          // A key presses no place.
          pressed = { pick, at: e.timeStamp, x: e.detail ? e.clientX : Infinity, y: e.clientY, stood: new WeakMap([...all].map((a) => [a, a.getBoundingClientRect()])) };
          haptic('selection');
          window.dispatchEvent(new CustomEvent('ah:answer', { detail: { uid, question, answers, pick } }));
        }}>
          <Icon name="check" size={12} />
          {pick}
        </button>
      ))}
    </div>
  );
}
