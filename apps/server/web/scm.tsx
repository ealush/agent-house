import type { Scm } from './api.ts';
import { Icon } from './icons.tsx';

/** Where a session's checkout stands, in words: for the mark's tooltip and a screen reader. */
export function scmWords(scm: Scm | null | undefined): string {
  if (!scm) return '';
  const words: string[] = [];
  if (scm.dirty > 0) words.push(`${scm.dirty} uncommitted file${scm.dirty === 1 ? '' : 's'}`);
  const p = scm.pull;
  if (p && p.state !== 'closed') {
    const what = p.state === 'merged' ? 'merged' : p.state === 'draft' ? 'draft' : 'open';
    words.push(`PR #${p.number} ${what}${p.state !== 'merged' && p.checks === 'fail' ? ', checks failing' : ''}`);
  }
  return words.join(' · ');
}

/**
 * A session's pull request at a glance, faint beside its other marks: its glyph (open, draft,
 * failing checks, merged). Uncommitted changes are said in words where you can act on them (the
 * session's branch and diff), not as a dot in a list nobody can read.
 */
/** The pull request a list shows: not one that was closed. */
export const shownPull = (scm: Scm | null | undefined) => (scm?.pull && scm.pull.state !== 'closed' ? scm.pull : null);
export function ScmMark({ scm, size = 13 }: { scm: Scm | null | undefined; size?: number }) {
  const p = shownPull(scm);
  if (!p) return null;
  const words = scmWords(scm);
  const tone = p.state === 'merged' ? 'merged' : p.checks === 'fail' ? 'fail' : p.state;
  return (
    <span className="scm-mark" title={words} aria-label={words} role="img">
      <span className={`scm-pull ${tone}`}>
        <Icon name={p.state === 'merged' ? 'merge' : p.state === 'draft' ? 'pull-draft' : 'pull'} size={size} />
      </span>
    </span>
  );
}
