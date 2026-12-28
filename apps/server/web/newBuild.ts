import { isMissingChunk } from './errors.ts';
import { hostUp, reloadComing } from './hostReach.ts';
import { RELOADED, reloadWhenKept, row } from './reloadWhenKept.ts';

/** This page's build (vite.config.ts names it in index.html); null in dev, where Vite serves what's on disk. */
const BUILD = typeof document === 'undefined' ? null : (document.querySelector<HTMLMetaElement>('meta[name="ah-build"]')?.content ?? null);

/** The other build the host serves now; none while that can't be read (offline, mid-deploy, dev). */
export async function otherBuild(): Promise<string | false> {
  try {
    const res = await fetch('/', { cache: 'no-cache', signal: AbortSignal.timeout(8000) });
    const served = res.ok && /<meta name="ah-build" content="([^"]+)"/.exec(await res.text())?.[1];
    return !!BUILD && !!served && served !== BUILD && served;
  } catch {
    return false;
  }
}

/**
 * Loading the page once more brings something: another build, or this one with the file whole again (half a minute on:
 * Chromium 153 keeps the failure). Once for each: a slow host's page is the kept one (sw.js), and a file can be there and
 * what it needs not. And three times in a row at most for a build, whatever this goes by.
 */
async function changed(error: Error, last: number): Promise<boolean> {
  const other = await otherBuild();
  if (other && !row.builds.includes(other)) {
    row.loads = 0;
    return !!row.builds.push(other);
  }
  const file = Date.now() - last > 30_000 && /http\S+js/.exec(error.message)?.[0];
  if (!file || row.loads > 2 || row.builds.includes(`${BUILD}+`)) return false;
  try {
    const res = await fetch(file, { signal: AbortSignal.timeout(8000) });
    await res.arrayBuffer();
    return res.ok && !!row.builds.push(`${BUILD}+`);
  } catch {
    return false;
  }
}

/**
 * A deploy replaced the build this tab loaded, and a chunk it asked for is gone: loads the new
 * build. False when it's another failure, or a chunk missing in a page that was itself loaded for
 * one, or in the first half minute after: that's a real fault, and shows, unless something changed
 * meanwhile. With the host out of reach the chunk isn't gone, the host is: no reload (it would land
 * on "Can't reach" and lose the page).
 * Never over words only this page has (unsent.ts): it waits until they're sent or gone, and the
 * part that was asked for shows its placeholder meanwhile.
 */
export function loadNewBuild(error: unknown): boolean {
  if (!isMissingChunk(error)) return false;
  let last: number;
  try {
    last = Number(sessionStorage.getItem(RELOADED) ?? 0);
  } catch {
    return false;
  }
  const look = row.again || Date.now() - last < 30_000;
  if (!reloadComing.now) {
    reloadComing.now = look ? changed(error as Error, last) : hostUp();
    void reloadComing.now.then((yes) => {
      if (yes) void reloadWhenKept();
      else reloadComing.now = null;
    });
  }
  return !look;
}
