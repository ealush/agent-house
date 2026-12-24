/**
 * Where a link in a pull request's words goes from this page, or null when that's nowhere. A
 * path is GitHub's (/owner/repo/pull/1), not ah's. What only means something beside the text it
 * was written in (docs/guide.md, ../x, nodejs.org, #checked) would open ah's own address, which
 * shows ah's page: it's plain words instead, as in the app.
 */
export function gitHubHref(href: string): string | null {
  if (href.startsWith('/')) return href.startsWith('//') ? href : `https://github.com${href}`;
  return /^[a-z][a-z\d+.-]*:/i.test(href) ? href : null;
}
