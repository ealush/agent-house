import { Icon } from './icons.tsx';
import { webUrl } from './safeUrl.ts';

/** GitHub, said: the pull request on github.com, in a tab of its own. */
export function GitHubLink({ url, number, className = 'icon-btn', children }: { url: string; number: number; className?: string; children?: React.ReactNode }) {
  if (!webUrl(url)) return null;
  return (
    <a className={className} href={url} target="_blank" rel="noreferrer" aria-label={`Open #${number} on GitHub`} title={`Open #${number} on GitHub`}>
      {children ?? <Icon name="external" size={13} />}
    </a>
  );
}
