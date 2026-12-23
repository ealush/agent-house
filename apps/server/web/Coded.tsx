import { codeSpans } from './codeSpans.ts';

/** An agent's words with what it set in `backticks` drawn as code: a question's title, its text and its answers never show the ticks. */
export function Coded({ text }: { text: string }) {
  return codeSpans(text).map((p, i) =>
    typeof p === 'string' ? (
      p
    ) : (
      <code key={i} className={p.block ? 'coded block' : 'coded'} dir="ltr">
        {p.code}
      </code>
    ),
  );
}
