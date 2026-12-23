import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const own = fileURLToPath(new URL('../../dist', import.meta.url));

/**
 * For a test that can only look at the page of the checkout it's in. Handed another build
 * (`AH_UI_DIST`), it stops: its result would be about a page nobody asked about. `dist` of this
 * checkout, as CI and `check.sh` set it, is the same page.
 */
export function ownPageOnly(why: string) {
  const given = process.env.AH_UI_DIST;
  if (given && resolve(given) !== own) throw new Error(`AH_UI_DIST=${given} isn't used here: ${why}. Check out the commit you mean and run this there.`);
}
