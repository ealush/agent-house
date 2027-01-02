import { createContext, useContext } from 'react';
import type { HostApi } from '../api.ts';
import type { SessionChipInfo } from '../mentions.ts';
import type { PullRef } from '../pullLinks.ts';
import type { ReviewRef } from '../reviewLinks.ts';

/** What renderers may do back to the session. Everything goes through the same
 *  send path as the terminal, so the agent sees it as text it can reason about. */
export type GuiActions = {
  /** Send a message as the user (queued if the agent is busy). */
  reply: (text: string) => void;
  /** URL for a file on the session's host, via the files API (confined to its roots); '' where the host can't reach it. */
  fileUrl: (path: string) => string;
  /** Where the session's host is addressed from this page ('' for this host, '/h/<peer>' through it):
   *  a claimed sender's picture is a path on that host, drawn as sent. */
  hostBase?: string;
  /** Absolute form of a path the agent wrote relative to its cwd or ~. */
  resolvePath: (path: string) => string;
  /** A path as a person reads it: relative to the project when it is inside it. */
  displayPath: (path: string) => string;
  /** Run in Terminal on code in a live agent's reply: a shell in the session's folder runs it
   *  (`web/runInShell.ts`). `place` says where: "ah · main". */
  snippetRun?: { place: string; run: (snippet: string, run?: boolean) => void; canType?: boolean };
  /** To where a quote in one of your messages is from (useQuoteGo.ts); `byKey`: by its button, so the keyboard goes along. */
  goToQuote?: (quote: HTMLElement, byKey: boolean) => void;
  /** Open the subagent a Delegate card's call spawned, by the call's id (server/subagents). */
  openSubagent?: (callId: string) => void;
  /** "@path" in a message: where to look for its file, and opening it (web/mentions.ts). */
  mentions?: { fs: HostApi['fs']; cwd: string; open: (path: string) => void };
  /** A link to a picture, video or sound on the host: its stream, and opening it in the viewer.
   *  Absent when the host doesn't stream media (feature `media`). */
  /** `from`: what was pressed, for a video to open out of it (SES-12). */
  media?: { url: (path: string) => string; open: (path: string, from?: HTMLElement) => void };
  /** Session chips (`#<uid>`, `<uid>`, or session URL): resolves live session name and opens it. */
  sessions?: { lookup: Map<string, SessionChipInfo>; open: (uid: string) => void };
  /** A link to a pull request in a repository this host reviews: a chip that opens its review (web/pullLinks.ts).
   *  `repos`: null until the host has said which those are.
   *  `home`: the session's own repository, where a bare "#<n>" names a pull request, as on GitHub.
   *  `known`: the host says which "#<n>" are pull requests there (`reviewKnownPulls`), so only those are chips.
   *  `stands`: it says how one stands now too (`reviewPullStates`): on its point and its chip (Points.tsx). */
  pulls?: { repos: Set<string> | null; open: (pull: PullRef) => void; home?: string | null; known?: boolean; stands?: boolean };
  /** A link to a review on this page's host (`origin`): a chip with its stack's title that opens it (web/reviewLinks.ts). */
  reviews?: { origin: string; label: (ref: ReviewRef) => string; open: (ref: ReviewRef) => void };
};

export const GuiContext = createContext<GuiActions>({ reply: () => {}, fileUrl: () => '#', resolvePath: (p) => p, displayPath: (p) => p });
export const useGui = () => useContext(GuiContext);
