/**
 * An error as a person reads it. A request that never reached the host fails
 * with the browser's own words ("Failed to fetch" in Chrome, "Load failed" in
 * Safari, "NetworkError when attempting to fetch resource." in Firefox), which
 * say nothing about what happened or what ah does next.
 */
export function isNetworkError(e: unknown): boolean {
  return e instanceof TypeError && /failed to fetch|load failed|networkerror|network request failed/i.test(e.message);
}

export function errorText(e: unknown): string {
  if (isNetworkError(e)) return "The host can't be reached right now. ah keeps trying to reconnect.";
  return e instanceof Error ? e.message : String(e || 'Unknown error');
}

/**
 * A part of the page that couldn't be loaded, in the words of Chrome, Firefox, Safari (two of them)
 * and Vite's own for a stylesheet. Not any error from what ran once it had loaded.
 */
export function isMissingChunk(e: unknown): boolean {
  return e instanceof Error && /dynamically imported module|importing a module script failed|not a valid javascript mime type|unable to preload css/i.test(e.message);
}

/** Not the host: the browser's other ah tabs hold every connection it keeps to it (web/otherTabs.ts). */
export const CROWDED = 'The browser has no connection left for this tab. Close another ah tab, or a pane in one.';

/** Where a failure stands, in the page's own words. A closed list (copyDetails.ts says each). */
export type FailureWhere = 'message' | 'notice';

/**
 * What a failure is, for "Copy details" (copyDetails.ts): where it stands, when, and the
 * host's status and code where it answered with them. Never its words.
 */
export type Failure = { where: FailureWhere; at: number; status?: number; code?: string };

/** Cut off, in a few words: what the sidebar's and the empty page's say. */
export const cutOff = (error: string, host: string) => (error === CROWDED ? CROWDED : `Can't reach ${host}: ${error}`);

/** Why the live state stopped arriving, for the sidebar. */
export function reachText(e: unknown): string {
  return isNetworkError(e) ? "Can't reach the host. Reconnecting…" : `Can't reach server: ${errorText(e)}`;
}
