import type { clientLog } from './clientLog.ts';

/** This device's developer log (clientLog.ts), where it's on. Off, as it is unless you turn it on in Settings → System, none of it is fetched. */
export const devLog: { it?: typeof clientLog } = {};
