/**
 * The mark drawn before a link's words, for where it goes: GitHub's for anything on github.com
 * (an issue, a repository, a pull request in a repository this host doesn't review), a globe for
 * the rest of the web, an envelope for a mail address. Chips carry their own (a pull request's arrows, a review's stack, a
 * session's agent, a file's page). The app's `LinkMarks.swift` says the same.
 */
export type LinkMark = 'github' | 'globe' | 'mail';

const GITHUB = /^(?:[\w-]+\.)?github\.com$/i;

/** What a link to `href` is marked with, or nothing (a path, a page's own anchor). */
export function linkMark(href: string): LinkMark | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol === 'mailto:') return 'mail';
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  return GITHUB.test(url.hostname) || /\.githubusercontent\.com$/i.test(url.hostname) ? 'github' : 'globe';
}
