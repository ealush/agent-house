// What a new line in the box would take on GitHub's usual runner, from what it took on this one
// (composer-speed.test.ts, the phone at 4× CPU).
//
// Part of a new line is work, which a quicker runner does quicker, and part is waiting for the
// screen's frames, which it isn't. Over 167 runs a new line took about 9 ms and 1.67 plain keys. So on
// a quicker runner than usual only the keys' part is moved to the usual one. Scaled whole, as it was,
// its frames counted as slow work: a key of 7.7 ms and a line of 30 made 73, past the limit, with
// nothing slower. On a slower runner the whole is scaled, as before: the frames are a small part there.

/** A plain key on the phone, ms: the median on GitHub, where the phone's limits were set. */
export const USUAL_KEY = 18.8;
/** How many plain keys' work a new line is. */
const KEYS_IN_A_LINE = 1.67;
/** The most a new line may take there, ms. The slowest of those runs came to 51. */
export const PHONE_NEW_LINE = 56;

export const newLineThere = (line: number, key: number) => (key < USUAL_KEY ? line + KEYS_IN_A_LINE * (USUAL_KEY - key) : (line * USUAL_KEY) / key);
