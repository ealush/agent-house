import { copyText } from './selection.ts';
import { toast } from './toast.tsx';
import { useBriefly } from './useBriefly.ts';

/** Copies `text` and says so in its own place: its word changes for a moment, its width doesn't. Read out, too. */
export function CopyButton({ text, word = 'Copy', label, className = 'btn' }: { text: string; word?: string; label?: string; className?: string }) {
  const [said, setSaid] = useBriefly<'Copied'>(2000);
  const copy = async () => {
    if (await copyText(text)) setSaid('Copied');
    else toast({ text: "Couldn't copy. Select the text and copy it yourself.", tone: 'error' });
  };
  return (
    <>
      <button type="button" className={className} aria-label={label} data-room={word.length > 6 ? word : 'Copied'} onClick={() => void copy()}>
        {said ?? word}
      </button>
      <span className="sr-only" role="status">{said}</span>
    </>
  );
}
