// The mark before a link's words: loaded with what draws links, not with the page.
import { memo } from 'react';
import { PATHS } from './icons.tsx';

/** GitHub's mark (the Invertocat), filled in the text colour: a link that goes to GitHub. */
const GITHUB_MARK =
  'M16 .4a16 16 0 0 0-5.06 31.18c.8.15 1.1-.35 1.1-.77s0-1.64 0-3c-4.45 1-5.39-1.89-5.39-1.89a4.2 4.2 0 0 0-1.8-2.32c-1.46-1 .11-1 .11-1a3.36 3.36 0 0 1 2.45 1.65 3.41 3.41 0 0 0 4.65 1.33 3.42 3.42 0 0 1 1-2.14c-3.55-.41-7.29-1.78-7.29-7.91a6.23 6.23 0 0 1 1.65-4.3A5.75 5.75 0 0 1 7.59 7S8.94 6.6 12 8.67a15.12 15.12 0 0 1 8 0C23.06 6.6 24.4 7 24.4 7a5.72 5.72 0 0 1 .16 4.23 6.19 6.19 0 0 1 1.65 4.3c0 6.14-3.75 7.5-7.31 7.89a3.81 3.81 0 0 1 1.09 3c0 2.14 0 3.86 0 4.39s.29.92 1.1.77A16 16 0 0 0 16 .4z';

/**
 * The mark before a link's words, for where it goes (web/linkMarks.ts): GitHub's, a globe, an
 * envelope, or a file on the host. Sized in em, so it's the size of the words it leads, in a heading as in a
 * footnote.
 */
export const LinkMarkIcon = memo(function LinkMarkIcon({ mark }: { mark: 'github' | 'globe' | 'mail' | 'file' | 'picture' }) {
  return (
    <span className="link-lead">
      {mark === 'github' ? (
        <svg className="link-mark" data-mark="github" viewBox="0 0 32 32" fill="currentColor" aria-hidden>
          <path fillRule="evenodd" d={GITHUB_MARK} />
        </svg>
      ) : (
        <svg className="link-mark" data-mark={mark} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d={PATHS[mark]} />
        </svg>
      )}
    </span>
  );
});
