import { createContext, type ReactNode } from 'react';
import type { Win } from './api.ts';

/**
 * The Inbox beside an open session, in its side panel: what the others need, the Chiefs, the notices, and how many need
 * you. App has what it takes. Null where there's no panel: on a phone.
 */
export type SessionInbox = { draw: (w: Win) => ReactNode; count: (w: Win) => number };
export const SessionInboxContext = createContext<SessionInbox | null>(null);
