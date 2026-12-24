import { webHref } from '../webHref.ts';

/** Where a link in GitHub's words goes from this page, or null when that's nowhere: a path is GitHub's (/owner/repo/pull/1), not ah's. */
export const gitHubHref = (href: string): string | null => (/^\/(?!\/)/.test(href) ? `https://github.com${href}` : webHref(href));
