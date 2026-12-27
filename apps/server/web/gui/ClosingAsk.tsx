import { useSyncExternalStore } from 'react';
import { boxSays, onBoxSays } from '../boxSays.ts';
import { closingAsks } from '../closingAsk.ts';
import { haptic } from '../haptic.ts';
import { Icon } from '../icons.tsx';
import { words, type MdNode } from '../points.ts';
import { quotes } from '../quotesLater.ts';

/** A remark plugin for the last reply of a turn that's over: where it ends in a question with its answers in it, they stand under it as buttons. */
export function remarkClosingAsk() {
  return (tree: MdNode) => {
    const [ask, ...more] = closingAsks(tree);
    // Several at once stay words.
    if (!ask || more.length || ask.item !== undefined) return;
    const last = tree.children![ask.block];
    if (words(last).replace(/\s+/g, ' ').trim() === ask.question) last.data = { ...last.data, hProperties: { ...last.data?.hProperties, className: ['asks'] } };
    tree.children!.push({ type: 'paragraph', children: [], data: { hName: 'closing-ask', hProperties: { question: ask.question, answers: JSON.stringify(ask.answers) } } });
  };
}

/** Its answers. One pressed is written into the message box under the question, to send or to change; nothing is sent by it. */
export function ClosingAsk({ uid, question, answers }: { uid: string; question: string; answers: string[] }) {
  const picked = useSyncExternalStore(onBoxSays, () => (boxSays(uid) && quotes()?.answerIn(boxSays(uid), question, answers)) || null);
  return (
    <div className="closing-ask" role="group" aria-label={question}>
      {answers.map((pick) => (
        <button key={pick} type="button" className="closing-answer" dir="auto" aria-pressed={pick === picked} onClick={() => {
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
