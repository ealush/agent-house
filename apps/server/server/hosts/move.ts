// Moving a session to another machine of its House (docs/spec/20-one-house.md, HSE-8). The hub
// drives: the conversation goes from the host it's on to the one it's to run on, through the
// hub, with the checks server/migrate makes between two independent hosts. It keeps its uid, so
// its Space, Chief, tasks and mail stay its own. Until the destination has it whole and can
// resume it, nothing about where it runs changes; a move that fails leaves it where it was.
import type { Readable } from 'node:stream';
import { confirmFirst, hasWork, sized, stateOf, statesOf, unaccepted, type Manifest, type Preflight, type Requirement, type WorkSaid } from '../migrate/manifest.ts';
import type { KeptSaid, KeptShown } from '../migrate/kept.ts';
import { staying } from '../migrate/stays.ts';
import type { Bring } from '../migrate/pack.ts';
import type { SessionRecord } from '../registry.ts';
import type { WindowView } from '../sessions.ts';
import { DomainError } from '../errors.ts';
import { leftSaid } from '../migrate/prepare.ts';
import { HostError } from './store.ts';

/** One host's part in a move: this machine's own, or a joined host's asked over its connection. */
export type End = {
  name: string;
  /** Refused unless the session is at rest, as its own machine finds it now: just before it's stopped. */
  atRest: (uid: string) => Promise<void>;
  /** `commits`: with its commits the origin doesn't have, for a folder the move made (#780). */
  manifest: (uid: string, id: string, running: boolean, commits?: boolean, bring?: Bring) => Promise<Manifest>;
  read: (id: string, file: string) => Promise<Readable>;
  /** `prepare`: as it will be once what it proposes is made (#780). */
  preflight: (m: Manifest, cwd: string | null, uid: string, prepare?: boolean) => Promise<Preflight>;
  /** Makes what its plan proposed (a checkout, a worktree, a folder) while the session still runs where it is. */
  prepare: (m: Manifest) => Promise<{ cwd: string; token: string }>;
  /** Takes back what prepare made, for a move that didn't happen. The folders that stay, with something of somebody's in them by now. */
  unprepare: (token: string) => Promise<string[]>;
  /** `accepted`: the warnings the person agreed to, by their marks: refused if it finds another there now. Absent from a hub before it. */
  receive: (m: Manifest, cwd: string | null, accepted?: string[]) => Promise<void>;
  stage: (id: string, file: Manifest['files'][number], body: Readable) => Promise<void>;
  /** The conversation put in its agent's own store there; its folder. Nothing names the session yet. */
  commit: (id: string, uid: string, work?: boolean) => Promise<{ cwd: string }>;
  verify: (id: string) => Promise<boolean>;
  /** The session is that host's from here on, ended and resumable. */
  arrive: (id: string) => Promise<void>;
  /** It was stopped there at `at` for a move that was cut off, too long ago to start it unasked: its person is told, and can. Absent from an ah before it. */
  cutOff?: (uid: string, at: number) => Promise<void>;
  /** Takes back what a move that failed put there, or had made there for it. */
  undo: (id: string) => Promise<void>;
  /** A move of it didn't happen: what was packed for that goes. */
  drop?: (uid: string) => Promise<void>;
  /**
   * It runs elsewhere now: its transcript is put away (kept, out of the agent's own list), so nothing
   * starts it twice. `copy`: which one, by the move that brought it (null: it began there). One that
   * came since is left alone: this can be heard long after it was asked.
   */
  leave: (uid: string, harness: string, harnessId: string, copy: string | null) => Promise<void>;
  /** The work kept there of sessions that left it (server/migrate/kept.ts): all, one with what's in it, one gone. */
  kept?: () => Promise<KeptSaid[]>;
  keptOne?: (id: string) => Promise<KeptShown | null>;
  dropKept?: (id: string) => Promise<boolean>;
};

/** It was running, and was stopped for a move that isn't over (`{at}`, in seconds): written before it's stopped, and gone once it runs (registry.ts), moves, or its person has done something else with it. */
export const HALTED = 'ah.halted';
/** For so long after that, starting it again is what its person asked for. Later it's theirs to ask. */
export const HALTED_FOR = 3600;

export type MoveDeps = {
  self: () => string;
  /** `to`: it's asked to take a session, which one that's draining doesn't. */
  end: (hostId: string, to?: boolean) => End;
  record: (uid: string) => SessionRecord | undefined;
  window: (uid: string) => Promise<WindowView | undefined>;
  queued: (uid: string) => number;
  /** The other sessions at work in `root` on that machine, by name. */
  sharing?: (uid: string, hostId: string, root: string) => string[];
  /** Its machine was asked something by scheduled work, and hasn't said yet that it did it. */
  unanswered?: (uid: string) => Promise<boolean>;
  stop: (uid: string) => Promise<void>;
  /** Started where it is now, though it's still held for the move. */
  resume: (uid: string) => Promise<{ id?: string }>;
  /** Whether its person has done something else with it since `at`: continued or forked it, or removed its Space. */
  taken: (uid: string, at: number) => boolean;
  /**
   * Writes down that it runs on `hostId` now, in `cwd`, and `meta` in the same write: which copies
   * are still to be put away, and the folder it was in on each host. Resolves once it's in the database; rejects with nothing changed.
   */
  place: (uid: string, hostId: string, cwd: string, m: Manifest, meta: { 'ah.leaving': Left[]; 'ah.moving': Arriving[] | undefined; [HALTED]: undefined; 'ah.movedIn': string; 'ah.was': Record<string, string> }) => Promise<void>;
  /** What's told once it has moved (the list, the pages reading it): each on its own, and none of them can undo the move. */
  told: Array<(uid: string) => unknown>;
  /** Where the project at `cwd` on host `from` was last on another, when that one can't tell by itself. */
  folder: (cwd: string, from: string, hostId: string) => Promise<string | null>;
  setMeta: (uid: string, key: string, value: unknown) => void;
  /** Resolves once what was set is in the database; rejects when it can't be. */
  written: (uid: string) => Promise<void>;
  /** Every session with a copy to be put away, or taken back, on a host that was gone then. */
  leaving: () => SessionRecord[];
  freshId: () => string;
};

/** `prepare`: what the other machine would make for it, with no folder named (#780); asked for with `prepare: true`. `notes`: what's only said, with nothing to agree to. */
export type MovePlan = { ok: boolean; hostId: string; host: string; cwd: string | null; requirements: Requirement[]; notes: string[]; prepare: Preflight['prepare'] | null; /** Asked to bring its unfinished work: what would go, to tick; null when none can. */ work?: Omit<WorkSaid, 'mark' | 'clash' | 'cant'> | null };
export type Moved = { uid: string; hostId: string; cwd: string; resumed: boolean; id?: string; problem?: string; /** Its unfinished work went with it: how many files, and how many of them look like a secret. */ brought?: { files: number; secrets: number } };

/** A copy a session left behind on a host. */
export type Left = { hostId: string; harness: string; harnessId: string; copy?: string | null };
/** A copy on its way to a host, or a folder made there for it, written down before it's sent or asked for: whatever ends the move, or this ah, it's taken back. */
export type Arriving = { hostId: string; id: string };

/** Refused while it works, asks something or has messages waiting: stopped then, it would lose them. */
export function mustRest(w: Pick<WindowView, 'status' | 'queued'> | undefined, queued: number, typing = false): void {
  if (w && w.status !== 'idle' && w.status !== 'attention') throw new HostError(409, w.status === 'waiting' ? 'it’s waiting for an answer: answer it first, then move it' : 'it’s working: wait until it’s done, or stop it, then move it', 'session_busy');
  if (w?.queued || queued) throw new HostError(409, 'messages are still queued for it: send or remove them first', 'session_busy');
  if (typing) throw new HostError(409, 'a message is still on its way into it: wait a moment, then move it', 'session_busy');
}

const STOP_MS = 20_000;
const seconds = () => Math.floor(Date.now() / 1000);
const blocking = (p: Preflight) => p.requirements.filter((r) => r.blocking);
/** A mark made here, of a warning's words: its host is from before it gave one. */
const WORDS = '~words';
const byWords = (r: Requirement) => r.state === stateOf(r.code, WORDS, r.message);
/** Warnings about the folder itself, which nobody can give before a move has made it. */
const OF_A_FOLDER = new Set(['not_a_repository', 'commit_missing', 'commit_differs', 'branch_differs', 'checkout_dirty', 'branches_there']);
/** As long as what a move found in the folder it made is told by the plan of the next. */
const FOUND_MS = 30 * 60_000;

const said = ({ mark: _m, clash: _c, cant: _x, ...w }: WorkSaid) => w;
const few = (l: string[], n = l.length) => (n > 3 ? `${l.slice(0, 3).join(', ')} and ${n - 3} more` : l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : l[0]);
/** From here on its size is said by itself. */
const LARGE = 200_000_000;
const files = (n: number) => `${n} file${n === 1 ? '' : 's'}`;

/** What to know of bringing its unfinished work before agreeing to it: each a warning of its own, with a mark of what it names. */
function bringing(m: Manifest, pre: Preflight, bring: Bring, to: string, sharing: string[] = []): Requirement[] {
  const w = m.project.work;
  const on = m.from.host;
  const out: Requirement[] = [];
  const warn = (code: string, message: string, ...facts: unknown[]) => void out.push({ code, blocking: false, message, state: stateOf(code, ...facts) });
  // Nothing to bring: it moves as one always did.
  if (w && !w.cant && !hasWork(m.project)) return out;
  const why = !w ? `ah there doesn’t send it: it’s an older one, or that’s turned off` : w.cant ? w.cant.message : !pre.takesWork ? `${to} puts it only in a new checkout of its repository, and can’t make one, as in a folder you name or with an older ah` : null;
  if (why) {
    warn('work_stays', `Its unfinished work stays on ${on}, in ${m.session.cwd}: ${why}`, w?.mark ?? null, why);
    return out;
  }
  const going = w!;
  const ticked = new Set(bring.secrets);
  const stay = going.secrets.filter((x) => !ticked.has(x.path)).map((x) => x.path);
  const n = going.n - stay.length;
  if (n > 0) warn('work_travels', `${files(n)} of unfinished work ${n === 1 ? 'goes' : 'go'} with it. The folder on ${on} stays as it is, and so does a copy for 30 days`, going.mark);
  if (going.bytes > LARGE) warn('work_large', `It’s ${sized(going.bytes)}: it takes a while over a slow connection, and the session is stopped until it’s there`);
  if (sharing.length) warn('work_shared', `${few(sharing)} ${sharing.length === 1 ? 'works' : 'work'} in the same folder: what ${sharing.length === 1 ? 'it' : 'they'} changed there goes too, and stays there as well`, sharing);
  const go = going.secrets.filter((x) => ticked.has(x.path)).map((x) => x.path);
  if (stay.length) warn('secrets_stay', `${few(stay)} ${stay.length === 1 ? 'looks like a secret, and stays' : 'look like secrets, and stay'} on ${on}`, stay);
  if (go.length) warn('secrets_travel', `${few(go)} ${go.length === 1 ? 'looks like a secret, and goes' : 'look like secrets, and go'} to ${to}: you ticked ${go.length === 1 ? 'it' : 'them'}`, go);
  if (going.committed.length) warn('secrets_committed', `Commits that aren’t pushed have what looks like a secret in ${few(going.committed)}. It goes with them, as it can’t be left out, and it’s in the copy ${on} keeps for 30 days`, going.committed);
  if (going.branches?.length) warn('branches_travel', `The local ${going.branches.length === 1 ? 'branch' : 'branches'} ${few(going.branches)}, on the same unpushed commits, ${going.branches.length === 1 ? 'goes' : 'go'} with it, where ${to} has none by that name`, going.branches);
  if (going.branchesStay) warn('branches_stay', `The local ${going.branchesStay.n === 1 ? 'branch' : 'branches'} ${few(going.branchesStay.some, going.branchesStay.n)} ${going.branchesStay.n === 1 ? 'stays' : 'stay'} on ${on}: ${going.branchesStay.n === 1 ? 'it has' : 'they have'} what looks like a secret, or can’t be sent`, going.branchesStay.mark);
  if (going.partly) warn('work_partly_read', `${files(going.partly.n)} ${going.partly.n === 1 ? 'was' : 'were'} too long to be looked through for secrets to the end: ${few(going.partly.some)}`, going.partly.mark);
  return out;
}

/** What may go, of what was on the plan: secrets only when a person ticked them, or agreed to the commits they're in. Anything that turns up later is in none of these, and stops the packing. */
function agreedTo(w: WorkSaid | undefined, pre: Preflight, ticked: string[], person: boolean): Bring | undefined {
  if (!w || w.cant || !pre.takesWork) return undefined;
  const secrets = w.secrets.map((x) => x.path).filter((p) => ticked.includes(p));
  if (!person && (ticked.length || w.committed.length)) throw new HostError(403, 'only you, signed in on a device of yours, can send what looks like a secret to another machine. It can be moved from here without its unfinished work', 'owner_only');
  return { secrets, leave: w.secrets.map((x) => x.path).filter((p) => !ticked.includes(p)), committed: w.committed, branches: w.branches ?? [] };
}

export class Moves {
  private d: MoveDeps;
  /** Held for a move, until it runs where that left it. */
  private active = new Set<string>();
  /** What a session left behind being cleared up, one at a time for each. A move waits for it. */
  private tidying = new Map<string, Promise<void>>();
  /** Hosts that came back during a session's move: cleared up after it. */
  private later = new Map<string, Set<string>>();
  /**
   * What a move found only in the folder it had made (its origin no longer has the commit, say), and
   * went no further for: the next plan there says it, or it would be found, and refused, every time.
   */
  private found = new Map<string, { hostId: string; at: number; warnings: Requirement[] }>();

  constructor(deps: MoveDeps) {
    this.d = deps;
  }

  /** It's between machines now: nothing may be sent to it, or start it. */
  moving(uid: string): boolean {
    return this.active.has(uid);
  }

  private async looked(uid: string, hostId: string, cwd: string | null, running: boolean, prepare = false, commits = false, bring?: Bring): Promise<{ from: End; to: End; m: Manifest; pre: Preflight; cwd: string | null }> {
    const rec = this.d.record(uid);
    if (!rec) throw new HostError(404, 'session not found', 'session_not_found');
    const from = this.d.end(rec.hostId ?? this.d.self());
    const to = this.d.end(hostId, true);
    const m = await from.manifest(uid, this.d.freshId(), running, commits, bring);
    let pre = await to.preflight(m, cwd, uid, prepare);
    // No folder it can tell is this project: the one it was in there before, or you last used for it there.
    for (const known of [() => this.was(uid)[hostId], () => this.d.folder(rec.cwd, rec.hostId ?? this.d.self(), hostId)]) {
      if (cwd || pre.takesWork || (pre.destCwd && pre.resolvedBy !== 'prepared')) break;
      const at = await known();
      const again = at && (await to.preflight(m, at, uid));
      if (again && again.destCwd) [pre, cwd] = [again, at];
    }
    const requirements = pre.requirements.map((r) => (r.blocking || r.state ? r : { ...r, state: stateOf(r.code, WORDS, r.message) }));
    const found = this.found.get(uid);
    if (found?.hostId === hostId && pre.resolvedBy === 'prepared' && found.at > Date.now() - FOUND_MS) requirements.push(...found.warnings.filter((f) => !requirements.some((r) => r.code === f.code)));
    // What stays where it is, said here: the machine it goes to can be on an ah from before that.
    const { warnings, notes } = staying(m);
    requirements.push(...warnings.filter((r) => !(bring && pre.takesWork && m.project.work && !m.project.work.cant && (r.code === 'hidden_changes' || r.code === 'branches_stay'))));
    if (bring) requirements.push(...bringing(m, pre, bring, to.name, m.project.root ? (this.d.sharing?.(uid, rec.hostId ?? this.d.self(), m.project.root) ?? []) : []));
    pre = { ...pre, requirements, notes };
    return { from, to, m, pre, cwd };
  }

  private already(uid: string, hostId: string): boolean {
    return (this.d.record(uid)?.hostId ?? this.d.self()) === hostId;
  }

  /** `prepare`: as it will be once what the other machine proposes is made. */
  async preview(uid: string, hostId: string, cwd: string | null, prepare = false, bring?: Bring): Promise<MovePlan> {
    if (this.active.has(uid)) throw new HostError(409, 'it’s already being moved', 'session_moving');
    if (this.already(uid, hostId)) throw new HostError(400, 'that session already runs there', 'same_host');
    const { to, pre, m, cwd: at } = await this.looked(uid, hostId, cwd, true, prepare, false, bring);
    // A folder known from before is used as it is: nothing is made then.
    const offer = at ? null : (pre.prepare ?? null);
    return { ok: pre.ok, hostId, host: to.name, cwd: pre.destCwd, requirements: pre.requirements, notes: pre.notes ?? [], prepare: offer, ...(bring ? { work: m.project.work && !m.project.work.cant && (pre.takesWork || !hasWork(m.project)) ? said(m.project.work) : null } : {}) };
  }

  /**
   * `prepare`: the other machine makes what it proposed first (a checkout, a worktree, a folder), and it's taken back if the move doesn't happen.
   * `accepted`: the warnings that were shown, by their marks. Without it (a client from before it),
   * accepting is taken to be of those there are as it's asked.
   */
  async move(uid: string, hostId: string, o: { cwd: string | null; acceptWarnings: boolean; accepted?: string[]; prepare?: boolean; bring?: { secrets: string[] }; /** A signed-in person asked for it themselves (`byPerson`, http.ts). */ person?: boolean }): Promise<Moved> {
    if (this.active.has(uid)) throw new HostError(409, 'it’s already being moved', 'session_moving');
    this.active.add(uid);
    try {
      await this.tidying.get(uid);
      const rec = this.d.record(uid);
      if (!rec) throw new HostError(404, 'session not found', 'session_not_found');
      // Asked again after an answer that was lost: done, not an error.
      if (this.already(uid, hostId)) {
        const w = await this.d.window(uid);
        return { uid, hostId, cwd: w?.cwd ?? rec.cwd, resumed: !!w, ...(w ? { id: w.id } : {}) };
      }
      const w = await this.d.window(uid);
      // Asked to go as one that has ended: an earlier move of it that was cut off is settled by that.
      if (!w && rec.lifecycle === 'ended') this.d.setMeta(uid, HALTED, undefined);
      mustRest(w, this.d.queued(uid));
      // Asked again after the move, the other machine wouldn't know it was done already.
      if (await this.d.unanswered?.(uid)) throw new HostError(409, 'scheduled work is waiting to hear whether it got its message: try again in a moment', 'session_busy');
      // A copy it left there the last time goes first: this one is newer.
      await this.putAway(uid, hostId);
      // Everything that can be refused is, before it's stopped.
      let bring: Bring | undefined = o.bring ? { secrets: o.bring.secrets } : undefined;
      let plan = await this.looked(uid, hostId, o.cwd, !!w, o.prepare === true, false, bring);
      const refuse = (pre: Preflight, to: End) => {
        const no = blocking(pre);
        if (no.length || !pre.ok) throw new HostError(409, no.map((r) => r.message).join(' ') || `${to.name} can't take it`, no[0]?.code ?? 'destination_refused');
      };
      refuse(plan.pre, plan.to);
      // Agreed to is what was shown, and nothing that turns up after: looked at again each time it's read.
      const accepted = o.acceptWarnings ? (o.accepted ?? statesOf(plan.pre.requirements)) : [];
      const agreed = ({ pre, m }: { pre: Preflight; m: Manifest }, made = false) => {
        const unseen = unaccepted(pre.requirements, accepted).filter((r) => {
          // A host from before the marks words the same thing otherwise once the folder is made, and
          // calls commits missing that are on their way with it.
          if (!made || !byWords(r)) return true;
          return !(r.code === 'commit_missing' && m.files.some((f) => f.name === 'commits')) && !accepted.some((a) => a.startsWith(`${r.code}:`));
        });
        if (unseen.length) throw new HostError(409, confirmFirst(unseen), 'needs_confirmation', { requirements: pre.requirements });
      };
      agreed(plan);
      if (bring && o.prepare) bring = agreedTo(plan.m.project?.work, plan.pre, o.bring!.secrets, o.person === true);
      else bring = undefined;
      // What the other machine proposed is made now, while it still runs here (#780): a clone can
      // take a while. From here on a move that doesn't happen takes it back.
      let made: { cwd: string; token: string } | null = null;
      let asked: Arriving | null = null;
      const unmade = async (): Promise<string> => {
        if (!asked) return '';
        // Its answer was lost, or it took back itself what it couldn't finish.
        if (!made) return (await this.takeBack(uid, asked), '');
        const left = await plan.to.unprepare(made.token).catch((err) => console.warn(`what a move made on ${plan.to.name} is still there:`, (err as Error).message));
        // Not told: it's asked again when that machine is back.
        if (!left) return '';
        this.cleared(uid, asked);
        return left.length ? ` On ${plan.to.name}, ${leftSaid(left)}.` : '';
      };
      try {
        if (o.prepare && plan.pre.resolvedBy === 'prepared') {
          const { to, m } = plan;
          this.d.setMeta(uid, 'ah.moving', [...this.arriving(uid), { hostId, id: m.id }]);
          await this.d.written(uid);
          asked = { hostId, id: m.id };
          made = await to.prepare(m);
          plan = await this.looked(uid, hostId, made.cwd, !!w, false, true, bring);
          refuse(plan.pre, plan.to);
          const warnings = unaccepted(plan.pre.requirements, accepted).filter((r) => OF_A_FOLDER.has(r.code));
          if (warnings.length) this.found.set(uid, { hostId, at: Date.now(), warnings });
          agreed(plan, true);
        }
        // What's known of it here can be from before a message it was just sent. One that ended can
        // have messages waiting there too.
        await plan.from.atRest(uid);
        mustRest(undefined, this.d.queued(uid));
      } catch (err) {
        const left = await unmade();
        if (!left || !(err instanceof DomainError)) throw err;
        throw new HostError(err.status, `${err.message}${left}`, err.code, err.more);
      }
      let cwd: string;
      let sent: string | null = null;
      try {
        if (w) {
          // An ah stopped from here on finds it when it's back, and so does its machine.
          this.d.setMeta(uid, HALTED, { at: seconds() });
          await this.d.written(uid);
          await this.stopped(uid);
        }
        // Read again: it has said its last word where it was.
        const now = plan.m.files.length && !w ? plan : await this.looked(uid, hostId, plan.cwd, false, false, !!made, made ? bring : undefined);
        const { from, to, m } = now;
        refuse(now.pre, to);
        agreed(now, !!made);
        // Ending it let go of what it never took.
        if (w) m.session.kept = plan.m.session.kept;
        this.d.setMeta(uid, 'ah.moving', [...this.arriving(uid), { hostId, id: m.id }]);
        await this.d.written(uid);
        sent = m.id;
        await to.receive(m, plan.cwd, accepted);
        for (const f of m.files) await to.stage(m.id, f, await from.read(m.id, f.name));
        ({ cwd } = await to.commit(m.id, uid, !!m.project?.packed));
        if (!(await to.verify(m.id))) throw new HostError(502, `${to.name} has the conversation but can't resume it`, 'move_failed');
        await to.arrive(m.id);
        // From this write on it's the other machine's, so it's the last thing that can fail the
        // move: nothing goes after it in this block, whose failures take back what's there. Until
        // then what's here is the only one, so nothing here is put away first; from then on, what's
        // to be put away is written with it.
        const was = { hostId: rec.hostId ?? this.d.self(), harness: plan.m.session.harness, harnessId: plan.m.session.harnessId, copy: this.copy(uid) };
        const arriving = this.arriving(uid).filter((a) => a.hostId !== hostId);
        await this.d.place(uid, hostId, cwd, m, { 'ah.leaving': [...this.left(uid).filter((l) => l.hostId !== was.hostId && l.hostId !== hostId), was], 'ah.moving': arriving.length ? arriving : undefined, [HALTED]: undefined, 'ah.movedIn': m.id, 'ah.was': { ...this.was(uid), [was.hostId]: rec.cwd } });
      } catch (err) {
        if (bring) await this.drop(uid);
        if (sent) await this.takeBack(uid, { hostId, id: sent });
        const left = await unmade();
        const back = w ? await this.backWhereItWas(uid) : '';
        const why = err instanceof DomainError ? err : new HostError(502, (err as Error).message, 'move_failed');
        throw new HostError(why.status === 500 ? 502 : why.status, `It wasn't moved: ${why.message.replace(/([^.!?])$/, '$1.')}${back}${left}`, why.code ?? 'move_failed', why.more);
      }
      this.found.delete(uid);
      for (const tell of this.d.told) {
        try {
          await tell(uid);
        } catch (err) {
          console.warn(`${uid} moved, and not all of ah has caught up yet:`, (err as Error).message);
        }
      }
      // Where it was: put away now, or when that host is back.
      await this.putAway(uid);
      const brought = bring ? { brought: { files: plan.m.project.work!.n - bring.leave!.length, secrets: bring.secrets!.length } } : {};
      if (!w) return { uid, hostId, cwd, resumed: false, ...brought };
      return await this.d.resume(uid).then(
        (r) => ({ uid, hostId, cwd, resumed: true, ...(r.id ? { id: r.id } : {}), ...brought }),
        (err) => ({ uid, hostId, cwd, resumed: false, problem: `It moved, and didn't start there: ${(err as Error).message}. Resume it from its menu.`, ...brought }),
      );
    } finally {
      this.release(uid);
    }
  }

  private release(uid: string): void {
    this.active.delete(uid);
    const back = this.later.get(uid);
    this.later.delete(uid);
    for (const host of back ?? []) void this.tidy(uid, host);
  }

  private async stopped(uid: string): Promise<void> {
    await this.d.stop(uid);
    const end = Date.now() + STOP_MS;
    while ((await this.d.window(uid)) || this.d.record(uid)?.lifecycle === 'live') {
      if (Date.now() > end) throw new HostError(504, 'it didn’t stop', 'move_failed');
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  private async backWhereItWas(uid: string): Promise<string> {
    return this.d.resume(uid).then(
      () => (this.d.setMeta(uid, HALTED, undefined), ' It runs where it was.'),
      (err) => {
        // Its machine doesn't answer: looked at again once that's back. Anything else is said, and not tried again.
        const lost = [503, 504].includes((err as HostError).status);
        if (!lost) this.d.setMeta(uid, HALTED, undefined);
        return ` It may have stopped where it was, and couldn't be started again${lost ? ' yet' : ''}: ${(err as Error).message}`;
      },
    );
  }

  /** Which copy it runs from now: the move that brought it, or null for the one it began as. */
  private copy(uid: string): string | null {
    const id = this.d.record(uid)?.meta['ah.movedIn'];
    return typeof id === 'string' ? id : null;
  }

  private arriving(uid: string): Arriving[] {
    const at = this.d.record(uid)?.meta['ah.moving'];
    return Array.isArray(at) ? (at as Arriving[]) : [];
  }

  /** What was packed of its work, on the machine it runs on: a move of it didn't happen. An ah from before that has none. */
  private async drop(uid: string): Promise<void> {
    await Promise.resolve()
      .then(() => this.d.end(this.d.record(uid)?.hostId ?? this.d.self()).drop?.(uid))
      .catch((err) => console.warn(`${uid}: what was packed for its move may still be there:`, (err as Error).message));
  }

  /** A copy that was on its way when its move ended: off that host now, or when it's back. */
  private async takeBack(uid: string, a: Arriving): Promise<void> {
    const gone = await Promise.resolve()
      .then(() => this.d.end(a.hostId).undo(a.id))
      .then(() => true, (err) => (err as HostError).status === 404 || (console.warn(`move ${a.id}: what it left on ${a.hostId}:`, (err as Error).message), false));
    if (gone) this.cleared(uid, a);
  }

  /** Nothing of `a` is there any more. */
  private cleared(uid: string, a: Arriving): void {
    const rest = this.arriving(uid).filter((x) => x.id !== a.id);
    this.d.setMeta(uid, 'ah.moving', rest.length ? rest : undefined);
  }

  private left(uid: string): Left[] {
    const at = this.d.record(uid)?.meta['ah.leaving'];
    return Array.isArray(at) ? (at as Left[]) : [];
  }

  /** The folder it was in on each host it has been on. */
  private was(uid: string): Record<string, string> {
    return (this.d.record(uid)?.meta['ah.was'] ?? {}) as Record<string, string>;
  }

  /** The copies on hosts it left (only on `hostId`, when that's given): each put away, or kept on the list until it can be. */
  private async putAway(uid: string, hostId?: string): Promise<void> {
    for (const at of this.left(uid)) {
      if (hostId ? at.hostId !== hostId : this.already(uid, at.hostId)) continue;
      const gone = await Promise.resolve()
        .then(() => this.d.end(at.hostId).leave(uid, at.harness, at.harnessId, at.copy ?? null))
        .then(() => true, (err) => (console.warn(`${uid} moved, and its copy is still on the host it left:`, (err as Error).message), false));
      if (!gone) continue;
      const rest = this.left(uid).filter((l) => l.hostId !== at.hostId);
      this.d.setMeta(uid, 'ah.leaving', rest.length ? rest : undefined);
    }
  }

  /** A host is back: the copies of what moved off it while it couldn't be told, and of moves there that never finished. */
  async settle(hostId: string): Promise<void> {
    for (const r of this.d.leaving()) {
      // A move of it from there was cut off with this ah, before it was the other machine's: what was packed for it goes.
      if (this.arriving(r.id).length && !this.active.has(r.id) && this.already(r.id, hostId)) await this.drop(r.id);
      if (r.meta[HALTED] && !this.active.has(r.id) && this.already(r.id, hostId)) await this.halted(r.id);
      if (!this.left(r.id).some((l) => l.hostId === hostId) && !this.arriving(r.id).some((a) => a.hostId === hostId)) continue;
      if (this.active.has(r.id)) this.later.set(r.id, (this.later.get(r.id) ?? new Set()).add(hostId));
      else await this.tidy(r.id, hostId);
    }
  }

  /** A move of it was cut off once it had been stopped, and where it runs is back: started again there, or its person is asked. */
  private async halted(uid: string): Promise<void> {
    // Held meanwhile: a move that started now would take it for one that had ended.
    this.active.add(uid);
    try {
      const at = Number((this.d.record(uid)!.meta[HALTED] as { at?: unknown } | null)?.at) || 0;
      if (this.d.taken(uid, at)) return this.d.setMeta(uid, HALTED, undefined);
      if (seconds() - at <= HALTED_FOR) return console.log(`${uid}: its move was cut off.${await this.backWhereItWas(uid)}`);
      await this.d.end(this.d.record(uid)!.hostId ?? this.d.self()).cutOff?.(uid, at);
      this.d.setMeta(uid, HALTED, undefined);
    } catch (err) {
      console.warn(`${uid}: its move was cut off, and nobody was told:`, (err as Error).message);
      if (![503, 504].includes((err as HostError).status)) this.d.setMeta(uid, HALTED, undefined);
    } finally {
      this.release(uid);
    }
  }

  private tidy(uid: string, hostId: string): Promise<void> {
    const task = (this.tidying.get(uid) ?? Promise.resolve()).then(async () => {
      // Moved since it was asked: after that.
      if (this.active.has(uid)) return void this.later.set(uid, (this.later.get(uid) ?? new Set()).add(hostId));
      if (this.already(uid, hostId)) return;
      for (const a of this.arriving(uid)) if (a.hostId === hostId) await this.takeBack(uid, a);
      await this.putAway(uid, hostId);
    }).catch((err) => console.error(`${uid}: what it left on ${hostId}:`, err)).finally(() => {
      if (this.tidying.get(uid) === task) this.tidying.delete(uid);
    });
    this.tidying.set(uid, task);
    return task;
  }
}
