// A session's branch in its header: the pill, and its pull request. What opens from them, and the
// changes and worktrees beside it, is Git.tsx: not in the page's first load, but fetched as soon as
// the page is idle, so the first opening doesn't wait.
import { Suspense, useEffect, useState } from 'react';
import type { HostApi, Win } from './api.ts';
import { Icon } from './icons.tsx';
import { Popover } from './ModelPicker.tsx';
import { lazyPage } from './hostReach.ts';
import { whenIdle } from './idle.ts';
import { every } from './poll.ts';

const git = () => import('./Git.tsx');
const BranchMenu = lazyPage(() => git().then((m) => ({ default: m.BranchMenu })));
export const BranchSheet = lazyPage(() => git().then((m) => ({ default: m.BranchSheet })));
export const ChangesPanel = lazyPage(() => git().then((m) => ({ default: m.ChangesPanel })));
export const WorktreesDialog = lazyPage(() => git().then((m) => ({ default: m.WorktreesDialog })));
if (typeof window !== 'undefined') whenIdle(() => [BranchMenu, BranchSheet, ChangesPanel, WorktreesDialog].forEach((v) => v.fetch()));

export function BranchPicker({ client, uid, current, onSwitched }: { client: HostApi; uid: string; current: string; onSwitched: () => void }) {
  const [dirty, setDirty] = useState(0);
  useEffect(() => {
    let dead = false;
    const load = () => {
      client.branches(uid).then((l) => {
        if (!dead) setDirty(l.dirty ?? 0);
      }).catch(() => {});
    };
    load();
    const stop = every(10_000, load);
    return () => {
      dead = true;
      stop();
    };
  }, [client, uid, current]);
  const title = dirty > 0 ? `Switch branch · ${dirty.toLocaleString()} uncommitted change${dirty === 1 ? '' : 's'}` : 'Switch branch';
  return (
    <Popover up={false} className="pill mono" title={title} name={`Switch branch, now ${current}`} label={<><Icon name="branch" size={13} /> <span className="branch-name">{current}</span>{dirty > 0 && <span className="dirty-marker" aria-hidden="true" title={`${dirty.toLocaleString()} uncommitted change${dirty === 1 ? '' : 's'}`}>*</span>}</>}>
      {(close) => (
        <Suspense fallback={<div className="picker branch-picker"><div className="picker-title">Switch branch</div><p className="panel-msg">Loading branches…</p></div>}>
          <BranchMenu client={client} uid={uid} close={close} onSwitched={onSwitched} />
        </Suspense>
      )}
    </Popover>
  );
}

type Pull = { number: number; url: string };
/** What the host last answered for a session's branch. */
const answers = new Map<string, Pull | null>();

/**
 * The open pull request of a session's branch, from the first frame wherever it's known: the state lists it
 * (server/scm.ts), or the host has answered for it before. Else asked for, and here once the host has found one.
 */
export function usePull(client: HostApi, w: Pick<Win, 'key' | 'uid' | 'branch' | 'scm'>): Pull | null {
  const { uid } = w;
  const at = w.branch ? `${w.key} ${w.branch}` : null;
  const listed = w.scm?.pull;
  const open = listed?.state === 'open' || listed?.state === 'draft';
  const [, answered] = useState(0);
  useEffect(() => {
    if (!at || open) return;
    let live = true;
    client
      .pull(uid)
      .then((p) => {
        answers.set(at, p.number && p.url ? { number: p.number, url: p.url } : null);
        if (live) answered((n) => n + 1);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [client, uid, at, open]);
  if (!at) return null;
  if (listed && open) return listed;
  const last = answers.get(at);
  // The list knows when that one was merged or closed.
  return last && last.number !== listed?.number ? last : null;
}
