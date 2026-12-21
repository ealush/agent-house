import { useContext } from 'react';
import { showError } from './ask.tsx';
import { Icon } from './icons.tsx';
import { openPullReview, pullOf, reviewable, useReviewRepos } from './pullLinks.ts';
import { ReviewContext } from './reviewContext.ts';
import { webUrl } from './safeUrl.ts';

/**
 * A pull request's link that opens its review here on a plain click, as its chips in a
 * conversation do (the review starts if there isn't one); a modified or middle click is still
 * the link to GitHub. A repository this host doesn't review stays a plain link to GitHub.
 * `from`: the session it's shown in, which the review is made from.
 */
export function PullAnchor({ url, number, className, label, from, children }: { url: string; number: number; className?: string; label?: string; from?: string; children: React.ReactNode }) {
  const review = useContext(ReviewContext);
  const repos = useReviewRepos();
  const pull = pullOf(url);
  if (!webUrl(url)) return <span className={className}>{children}</span>;
  if (!review || !reviewable(repos, pull))
    return (
      <a className={className} href={url} target="_blank" rel="noreferrer" title={`#${number} on GitHub`}>
        {children}
      </a>
    );
  return (
    <a
      className={className}
      href={url}
      aria-label={label}
      title={`Open #${number} in Review`}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        void openPullReview(pull, review, from).catch((err) => showError(err, "Couldn't open its review"));
      }}
    >
      {children}
    </a>
  );
}

/** GitHub, said: the pull request on github.com, in a tab of its own. */
export function GitHubLink({ url, number, className = 'icon-btn', children }: { url: string; number: number; className?: string; children?: React.ReactNode }) {
  if (!webUrl(url)) return null;
  return (
    <a className={className} href={url} target="_blank" rel="noreferrer" aria-label={`Open #${number} on GitHub`} title={`Open #${number} on GitHub`}>
      {children ?? <Icon name="external" size={13} />}
    </a>
  );
}
