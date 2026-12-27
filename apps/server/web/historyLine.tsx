import type { ReactNode } from 'react';
import type { HistoryItem } from './api.ts';
import { look, shortModel } from './agents.ts';
import { machineNote } from './machines.ts';
import { type Where, join } from './sessionLine.tsx';

/** A past conversation's line: which agent and model, where, and that it ended. */
export function historyLine(h: HistoryItem, where: Where = {}): ReactNode {
  return join([
    machineNote(h, !!where.host),
    where.project ? h.project : null,
    look(h.harness).name,
    shortModel(h.model),
    h.moving ? `moving to ${h.moving.to}…` : h.interrupted ? (h.interrupted.midTurn ? 'interrupted mid-turn' : 'interrupted') : h.kind === 'ended' ? 'ended' : null,
    h.worktree ? '⎇ worktree' : null,
    h.fork ? `⑂ fork of ${h.fork.parentTitle}` : null,
    h.continued?.kind === 'migration' ? `↪ from ${h.continued.fromHost ?? 'another host'}` : h.continued && h.continued.kind !== 'fork' ? `↪ from ${look(h.continued.fromHarness).name}` : null,
    h.moved ? `→ moved to ${h.moved.host}` : null,
  ]);
}
