import { createContext } from 'react';
import type { JobsState } from './api.ts';

// What a session asked you itself (`ask_user`, `ah ask`): in the Inbox, and in that session's own chat. The state has
// them for the host you opened, as the Inbox does.

/** The opened host's jobs, for the sessions on it. */
export const JobsContext = createContext<{ host: string; jobs?: JobsState } | null>(null);

/** The session whose questions you're on your way to, from its terminal: its chat opens at them, not where you last read. */
let led: string | null = null;
export const leadTo = (key: string): void => void (led = key);
export const isLed = (key: string): boolean => led === key;
export const arrivedAt = (key: string): void => void (led === key && (led = null));
