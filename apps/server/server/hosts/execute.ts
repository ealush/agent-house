// What a joined host does for its hub (docs/spec/20-one-house.md, HSE-3), by name. Most of it
// is this ah's own routes, asked over loopback for one of its own sessions: the same code, the
// same checks and the same guardrails as a request made here. The hub has no other way in.
import { createReadStream } from 'node:fs';
import { readdir, realpath } from 'node:fs/promises';
import { request } from 'node:http';
import { dirname, join, resolve, sep } from 'node:path';
import { WebSocket } from 'ws';
import { expandHome } from '../config.ts';
import { DomainError } from '../errors.ts';
import type { MessageFrom } from '../envelope.ts';
import { pullRequest } from '../git.ts';
import { githubNames } from '../review/git.ts';
import type { Transcript } from '../review/service.ts';
import type { Registry, SessionRecord } from '../registry.ts';
import { dial, type Listener } from '../procs.ts';
import { shortPath } from '../sessions.ts';
import { changeContext, repoToolEnv, runRepoTool } from '../sidechat.ts';
import { houseRole } from '../supervision.ts';
import { parseBriefingRequest, type BriefingPage, type BriefingPageRequest } from './briefingProtocol.ts';
import { decision } from './decision.ts';
import type { End } from './move.ts';
import { moveFile, moveOp } from './moveEnds.ts';
import type { Launches, LaunchRow } from './launches.ts';
import { decidedBy, headerText, hostRoute, opArgs, OPERATIONS, routeOf, type Decided } from './operations.ts';
import { drawn, fromResponse, joinPort, pour } from './pipe.ts';
import type { OwnAsk } from '../jobs/turn.ts';
import type { Said } from './protocol.ts';
import type { Op } from './runner.ts';
import type { SearchParams, SearchResponse } from '../search.ts';
import { HostError } from './store.ts';
import type { Updater } from '../api/system.ts';
import { COMMIT } from '../update.ts';
import type { HostLastUpdate } from './protocol.ts';

/** Characters of a conversation in one answer: well inside a frame (protocol.ts FRAME_MAX), whatever they take as bytes. */
const TRANSCRIPT_MAX = 600_000;

export type ExecuteDeps = {
  /** This ah's own address, and what makes a request count as its hub's (main.ts). */
  local: () => { origin: string; headers: Record<string, string> };
  roots: string[];
  registry: Registry;
  launches: Launches;
  /** How a launch this host wrote down ended, when it stopped in between. */
  settleLaunch: (row: LaunchRow) => Promise<Record<string, unknown>>;
  say: (uid: string, text: string, o: { enter: boolean; id?: string; prompt?: string; sessions?: string[]; actor: string | null; said: MessageFrom | null; person: boolean; open: boolean; device: string | null; unattended: boolean }) => Promise<unknown>;
  /** Its window now, if it still runs, and the tmux server that's in. */
  windowOf: (uid: string) => Promise<{ id: string; epoch: string; cwd: string } | null>;
  /** Its attached shell's window (attachedTerminal.ts), and the tmux server that's in. */
  shellOf: (uid: string) => Promise<{ id: string; epoch: string } | null>;
  /** What its processes listen on there, less this ah's own; null when it isn't running. */
  listensOn: (uid: string) => Promise<Listener[] | null>;
  /** Its conversation as text (review/service.ts). */
  transcript: (uid: string) => Promise<Transcript | null>;
  /** What was said in its conversation after that byte, and what came of the message `own`; null when it has none. */
  said: (uid: string, from: number, own?: OwnAsk) => Promise<Said | null>;
  /** A file a session here is giving the hub, by the name it was offered under. */
  offered: (offer: string) => string | null;
  /** Through these conversations; with `lineage`, only those of it. */
  search: (params: SearchParams, lineage: string | null) => Promise<SearchResponse>;
  briefing: (request: BriefingPageRequest) => Promise<BriefingPage>;
  /** The ref of that session's subagent with this id; null when it has none. */
  subagentOf: (rec: SessionRecord, id: string) => Promise<string | null>;
  attach: (ws: WebSocket, windowId: string, o: { cols: number; rows: number; device: string; client: string | null }) => Promise<void>;
  /** This host's end of a move (move.ts). */
  move: End;
  /** A socket to the hub for one stream it asked for. */
  open: (stream: string) => WebSocket;
  /**
   * This machine's own update (api/system.ts), whether its config lets its hub ask for one, and
   * what it runs and how its last update went now (its hello says so only as it connects).
   */
  update: { apply: Updater['apply']; allowed: () => boolean; now: () => Promise<{ commit: string | null; lastUpdate: HostLastUpdate | null }> };
};

/** The fields of a start that cross: what the new-session form has, and nothing this ah would take from its own clients only. */
const START = ['preset', 'cwd', 'label', 'session', 'mode', 'model', 'effort', 'extraArgs', 'worktree', 'trust', 'create', 'git', 'resume'] as const;

/** Whether `path` is one of the folders, or in one, links followed. A folder not made yet counts by its parent. */
export async function within(path: string, roots: string[]): Promise<boolean> {
  const typed = expandHome(path);
  // `link/..`, as typed, is up from where the link goes; shortened first, it's the link's own
  // folder. Who uses the path may do either, so both have to be inside.
  return (await inside(resolve(typed), roots)) && (await inside(typed.startsWith(sep) ? typed : process.cwd() + sep + typed, roots));
}

async function inside(path: string, roots: string[]): Promise<boolean> {
  let at = path;
  const rest: string[] = [];
  let real: string | null = null;
  while (real === null) {
    real = await realpath(at).catch(() => null);
    if (real !== null) break;
    if (dirname(at) === at) return false;
    rest.unshift(at.slice(dirname(at).length).replace(/^[\\/]/, ''));
    at = dirname(at);
  }
  // Up from a folder that isn't there yet: nobody can say from where.
  if (rest.includes('..')) return false;
  const full = join(real, ...rest);
  for (const r of roots) {
    const root = await realpath(resolve(expandHome(r))).catch(() => null);
    if (root && (full === root || full.startsWith(root === sep ? root : root + sep))) return true;
  }
  return false;
}

const FROM = ['session', 'title', 'agent', 'role', 'space', 'event', 'subject', 'mail', 'question', 'run', 'claims', 'icon', 'type', 'intent', 'avatar'] as const;

/** Who the hub says a message is from, as this ah writes it on the message; null for you. */
/** The message a run of the hub's asks about. */
function ownAsked(v: unknown): OwnAsk | undefined {
  const { id, want, at, words, gone } = (v ?? {}) as Record<string, unknown>;
  if (typeof id !== 'string' || !(want === null || typeof want === 'string')) return undefined;
  return { id, want, ...(Number.isInteger(at) && (at as number) >= 0 ? { at: at as number } : {}), ...(words === true ? { words } : {}), ...(Number.isInteger(gone) && (gone as number) >= 0 ? { gone: gone as number } : {}) };
}

function saidBy(v: unknown): MessageFrom | null {
  const f = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  if (!['event', 'message', 'mail', 'answer'].includes(String(f.kind)) || typeof f.session !== 'string' || !/^[\w-]{1,40}$/.test(f.session)) return null;
  const unknown = f.kind === 'message' && f.event === 'unknown';
  return { kind: f.kind, ...(f.by === 'ah' ? { by: 'ah' } : {}), ...Object.fromEntries(FROM.filter((k) => typeof f[k] === 'string' && (unknown || !['claims', 'icon', 'type', 'intent', 'avatar'].includes(k))).map((k) => [k, (f[k] as string).slice(0, k === 'claims' ? 40 : 300)])) } as MessageFrom;
}

export function operations(d: ExecuteDeps): Record<string, Op> {
  const ask = async (method: string, path: string, body: string | null, by: Decided, signal?: AbortSignal, more: Record<string, string> = {}) => {
    const { origin, headers } = d.local();
    return fetch(origin + path, {
      method,
      headers: { ...more, ...headers, 'x-ah-hub-mode': by.mode, ...(by.person ? { 'x-ah-hub-person': '1', ...(by.device ? { 'x-ah-hub-device': headerText(by.device) } : {}) } : {}), ...(by.open ? { 'x-ah-hub-open': '1' } : {}), ...(by.actor ? { 'x-ah-session': by.actor } : {}), 'accept-encoding': 'identity', ...(method === 'GET' ? {} : { 'content-type': 'application/json', 'x-ah': '1', origin }) },
      body: method === 'GET' ? undefined : (body ?? '{}'),
      signal,
    });
  };
  const reply = async (res: Response) => ({ status: res.status, body: (res.headers.get('content-type') ?? '').includes('json') ? await res.json() : await res.text() });
  const bad = () => new HostError(400, 'that host got a request it can’t read');
  const known = (uid: unknown) => {
    const rec = typeof uid === 'string' ? d.registry.get(uid) : undefined;
    if (!rec) throw new HostError(404, "that host doesn't know this session", 'session_not_found');
    return rec;
  };
  /** What its hub says it is now: what its agent is told of itself when it's next started. */
  const told = (uid: string, v: unknown) => {
    if (v === undefined) return;
    const house = houseRole(v);
    if (JSON.stringify(house) !== JSON.stringify(d.registry.get(uid)?.meta['ah.house'] ?? null)) d.registry.setMeta(uid, 'ah.house', house ?? undefined);
  };

  const opened = async (ws: WebSocket) => {
    await new Promise<void>((ok, no) => {
      // Held until whoever runs it listens: what comes right behind the opening isn't lost.
      ws.once('open', () => (ws.pause(), ok()));
      ws.once('error', no);
      ws.once('close', () => no(new Error('closed')));
    });
  };
  /** Answered at once, so the hub waits for the socket; what it carries is run when it's open. */
  const stream = (id: string, run: (ws: WebSocket, gone: AbortSignal) => Promise<void>) => {
    const ws = d.open(id);
    const gone = new AbortController();
    ws.on('error', () => {});
    ws.on('close', () => gone.abort());
    void opened(ws)
      .then(() => {
        const running = run(ws, gone.signal);
        ws.resume();
        return running;
      })
      .catch((err) => {
        if (!gone.signal.aborted) console.error('a stream for the hub failed:', err);
        if (ws.readyState === WebSocket.OPEN) ws.close(1011);
      });
    return { status: 200, body: { ok: true } };
  };

  /** A file from the hub, into this ah's own upload routes as it arrives; then what they said. */
  const take = (path: string, size: number | null, ws: WebSocket): Promise<void> =>
    new Promise((done) => {
      const { origin, headers } = d.local();
      const say = (said: { status: number; body: unknown }) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(said), () => ws.close(1000));
        done();
      };
      const req = request(origin + path, { method: 'POST', headers: { ...headers, 'x-ah-hub-mode': 'control', 'content-type': 'application/octet-stream', 'x-ah': '1', origin, ...(size === null ? {} : { 'content-length': String(size) }) } }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (text += c));
        res.on('end', () => {
          let body: unknown = null;
          try {
            body = JSON.parse(text);
          } catch {}
          say({ status: res.statusCode ?? 502, body });
        });
      });
      req.on('error', () => say({ status: 502, body: { error: 'it couldn’t be written there' } }));
      // Cut off on the way, so is this: half a file is never one.
      const from = drawn(ws, true);
      from.on('error', () => req.destroy());
      from.pipe(req);
    });

  /** Starts being set up, before this ah has written them down: not "never heard of". */
  const arriving = new Set<string>();

  return {
    ping: async () => ({ status: 200, body: { ok: true } }),

    start: async (a) => {
      const by = decidedBy(a);
      const body = a.body as Record<string, unknown> | null;
      if (!by || typeof a.uid !== 'string' || typeof a.requestId !== 'string' || !body || typeof body !== 'object') throw bad();
      const { uid, requestId } = a;
      arriving.add(requestId);
      try {
        // Inside the folders given at `ah join --root`, whoever asks: the very path that's started in.
        const cwd = typeof body.cwd === 'string' ? body.cwd.trim() : '';
        if (!cwd || !(await within(cwd, d.roots))) throw new HostError(403, `sessions on this host start in ${d.roots.join(', ')}`, 'outside_roots');
        const crossing = Object.fromEntries(START.filter((k) => body[k] !== undefined).map((k) => [k, body[k]]));
        return await reply(await ask('POST', '/api/windows', JSON.stringify({ ...crossing, cwd, space: '', uid, requestId, house: a.house }), by));
      } finally {
        arriving.delete(requestId);
      }
    },

    receipt: async (a) => {
      if (typeof a.requestId !== 'string') throw bad();
      if (arriving.has(a.requestId)) return { status: 200, body: { state: 'pending' } };
      const row = await d.launches.get(a.requestId);
      if (!row) return { status: 200, body: { state: 'none' } };
      if (row.state === 'started' || row.state === 'failed') return { status: 200, body: { state: row.state, status: row.status, result: row.result } };
      if (d.launches.inFlight(row.requestId)) return { status: 200, body: { state: 'pending' } };
      // This host stopped in between, and is back: its windows say how it ended.
      return await d.settleLaunch(row).then(
        (result) => ({ status: 200, body: { state: 'started', result } }),
        (err) => ({ status: 200, body: { state: 'failed', status: err instanceof DomainError ? err.status : 500, result: { error: err instanceof DomainError ? err.message : "it didn't start", ...(err instanceof DomainError && err.code ? { code: err.code } : {}) } } }),
      );
    },

    say: async (a) => {
      const by = decidedBy(a);
      const rec = known(a.uid);
      if (!by || typeof a.text !== 'string' || typeof a.enter !== 'boolean' || !(a.id === null || typeof a.id === 'string') || !(a.prompt === undefined || typeof a.prompt === 'string')) throw bad();
      told(rec.id, a.house);
      const out = await decision.run(by, () => d.say(rec.id, a.text as string, { enter: a.enter as boolean, ...(a.id ? { id: a.id as string } : {}), ...(a.prompt ? { prompt: a.prompt as string } : {}), ...(Array.isArray(a.sessions) ? { sessions: a.sessions.filter((s): s is string => typeof s === 'string') } : {}), actor: by.actor, said: saidBy(a.from), person: by.person === true, open: by.open === true, device: by.device ?? null, unattended: a.unattended === true }));
      return { status: 200, body: out };
    },

    // Its folders, for the new-session form: those sessions may start in, and what's inside them.
    look: async (a) => {
      const q = new URLSearchParams(typeof a.query === 'string' ? a.query : '');
      const owner: Decided = { actor: null, mode: 'control' };
      const roots = d.roots.map((r) => shortPath(resolve(expandHome(r))));
      if (a.what === 'projects') {
        const found = await Promise.all(d.roots.map(async (r) => {
          const dir = resolve(expandHome(r));
          const inside = await readdir(dir, { withFileTypes: true }).catch(() => []);
          return inside.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => shortPath(join(dir, e.name)));
        }));
        return { status: 200, body: [...new Set(found.flat())] };
      }
      const what = a.what === 'dir' ? { key: 'path', path: '/api/dir' } : a.what === 'list' ? { key: 'path', path: '/api/fs/list' } : a.what === 'complete' ? { key: 'dir', path: '/api/fs/complete' } : null;
      if (!what) throw bad();
      if (!q.get(what.key)) q.set(what.key, roots[0]);
      if (!(await within(q.get(what.key)!, d.roots))) throw new HostError(403, `sessions on this host start in ${roots.join(', ')}`, 'outside_roots');
      const out = await reply(await ask('GET', `${what.path}?${q}`, null, owner));
      const told = out.status !== 200 ? {} : a.what === 'dir' ? { root: roots[0] } : a.what === 'list' ? { roots } : {};
      return Array.isArray(out.body) ? out : { ...out, body: { ...(out.body as object), ...told } };
    },

    move: moveOp(d.move, (cwd) => within(cwd, d.roots)),

    // One that makes another session: what it makes has the name and the place in the House the hub gave.
    make: async (a) => {
      const args = opArgs(a);
      const op = OPERATIONS.find((o) => o.name === a.op);
      const route = args && op?.makes ? routeOf(op.name, args) : null;
      if (!args || !route || typeof a.as !== 'string' || d.registry.get(a.as)) throw bad();
      known(args.uid);
      told(args.uid, a.house);
      let body: unknown;
      try {
        body = JSON.parse(args.body || '{}');
      } catch {}
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HostError(400, 'invalid JSON body');
      // Written down under that name: the hub asks by it when the answer is lost.
      const { as } = a as { as: string };
      const { requestId: _, ...rest } = body as Record<string, unknown>;
      let out: Awaited<ReturnType<typeof reply>> | undefined;
      arriving.add(as);
      try {
        const result = await d.launches.once(
          { requestId: as, uid: as, hostId: d.registry.hostId ?? '', fingerprint: '' },
          async () => {
            out = await reply(await ask(route.method, route.path, JSON.stringify({ ...rest, uid: as, house: a.made }), args));
            const b = (out.body ?? {}) as Record<string, unknown>;
            if (out.status >= 400) throw new DomainError(out.status, String(b.error ?? "it didn't start"), typeof b.code === 'string' ? b.code : undefined);
            return b;
          },
          d.settleLaunch,
        );
        return out ?? { status: 200, body: result };
      } finally {
        arriving.delete(as);
      }
    },

    // Its own update, to the commit its hub moved to (#763): fetched from this machine's own
    // GitHub, built here, restarted under its own watchdog. A request, never code: the commit
    // has to be on main as this host fetches it, and its config can refuse the hub.
    update: async (a) => {
      if (typeof a.to !== 'string' || !COMMIT.test(a.to)) throw bad();
      if (!d.update.allowed()) throw new HostError(403, "This host's own config keeps its hub from updating it (updatesFromHub: false): update it there by hand.", 'updates_refused');
      const to = a.to;
      const out = await d.update.apply({}, { to, started: () => console.log(`update: its hub asked for ${to.slice(0, 8)}`) });
      return 'error' in out ? { status: 500, body: out } : { status: 200, body: out };
    },

    // What it runs and how its last update went, now: its watchdog decides after it reconnected.
    lastUpdate: async () => ({ status: 200, body: await d.update.now() }),

    // This machine's own routes, asked by you through the hub (HOST_ROUTES).
    host: async (a) => {
      const r = typeof a.method === 'string' && typeof a.path === 'string' ? hostRoute(a.method, a.path) : null;
      if (!r || r.stream || typeof a.query !== 'string' || !(a.body === null || typeof a.body === 'string')) throw bad();
      const by = decidedBy({ actor: null, mode: 'control', ...(r.who ? { person: a.person, device: a.device, open: a.open } : {}) })!;
      const res = await reply(await ask(r.method, `${a.path}?${a.query}`, a.body, by));
      return r.leaves ? { ...res, body: r.leaves(res.body) } : res;
    },

    // Whether a scheduled message arrived, and what came of it (jobs/scheduler.ts): the latest of it.
    said: async (a) => {
      const from = typeof a.from === 'number' && a.from >= 0 ? a.from : 0;
      const got = await d.said(known(a.uid).id, from, ownAsked(a.own));
      const cut = (t: string) => t.slice(0, 40_000);
      const own = got?.own;
      return { status: 200, body: got && { size: got.size, user: got.user.slice(-50).map(cut), replies: got.replies.slice(-3).map((r) => ({ ...r, text: cut(r.text) })), ...(own === undefined ? {} : { own: own?.reply ? { ...own, reply: { ...own.reply, text: cut(own.reply.text) } } : own }), ...(got.gone ? { gone: true } : {}), ...(got.went ? { went: got.went } : {}) } };
    },

    // The hub's sessions here, by what was said in them: it names which are its own.
    search: async (a) => {
      const p = (a.params ?? {}) as Record<string, unknown>;
      const str = (k: string) => (typeof p[k] === 'string' ? (p[k] as string).slice(0, 1000) : undefined);
      const num = (k: string) => (typeof p[k] === 'number' && Number.isFinite(p[k]) ? (p[k] as number) : undefined);
      if (!Array.isArray(p.refs) || !p.refs.every((r) => typeof r === 'string')) throw bad();
      const params: SearchParams = { q: str('q') ?? '', scope: 'transcripts', role: str('role'), project: str('project'), model: str('model'), from: num('from'), to: num('to'), limit: num('limit'), offset: num('offset'), order: p.order === 'recent' ? 'recent' : undefined, scored: p.scored === true, refs: p.refs.slice(0, 2000) as string[] };
      return { status: 200, body: await d.search(params, typeof a.lineage === 'string' ? a.lineage : null) };
    },

    briefing: async (a) => {
      const request = parseBriefingRequest(a);
      if (!request) throw bad();
      return { status: 200, body: await d.briefing(request) };
    },

    ports: async (a) => {
      const all = await d.listensOn(known(a.uid).id);
      return { status: 200, body: { ports: (all ?? []).map((l) => l.port), live: !!all } };
    },

    // The conversation as text, for the hub's reviewer: the latest of it, as much as one answer carries.
    transcript: async (a) => {
      const t = await d.transcript(known(a.uid).id);
      let room = TRANSCRIPT_MAX;
      const last = <T extends { text: string }>(all: T[]) => {
        let i = all.length;
        while (i > 0 && (room -= all[i - 1].text.length + 60) > 0) i--;
        return all.slice(i);
      };
      return { status: 200, body: t && { prompts: last(t.prompts), entries: last(t.entries) } };
    },

    // Its repository, for the side chat the hub holds: the change, then read-only questions about it.
    repo: async (a) => {
      const rec = known(a.uid);
      const now = await d.windowOf(rec.id);
      if (a.names === true) return { status: 200, body: { names: await githubNames(now?.cwd ?? expandHome(rec.cwd)) } };
      if (!now) throw new HostError(404, "the session isn't running", 'not_running');
      const pr = typeof a.pr === 'number' && Number.isSafeInteger(a.pr) ? a.pr : null;
      const branch = typeof a.branch === 'string' ? a.branch.slice(0, 200) : null;
      if (a.tool !== undefined) {
        const env = typeof a.tool === 'string' ? await repoToolEnv(now.cwd, pr, branch) : null;
        if (!env) throw bad();
        return { status: 200, body: { text: await runRepoTool(env, a.tool as string, a.args) } };
      }
      const [change, pull] = await Promise.all([changeContext(now.cwd).catch(() => null), pullRequest(now.cwd).catch(() => null)]);
      return { status: 200, body: { branch: change?.branch ?? null, pr: pull?.number ?? null, diff: change?.diff ?? '', tools: !!change } };
    },

    session: async (a) => {
      const args = opArgs(a);
      const route = args && routeOf(String(a.op), args);
      const op = OPERATIONS.find((o) => o.name === a.op);
      if (!args || !route || op?.stream || op?.makes) throw bad();
      known(args.uid);
      told(args.uid, a.house);
      return reply(await ask(route.method, route.path, args.body, args));
    },

    open: async (a) => {
      if (typeof a.stream !== 'string') throw bad();
      if (a.kind === 'move') return stream(a.stream, (ws) => moveFile(d.move, a, ws));
      if (a.kind === 'terminal') {
        const rec = known(a.uid);
        const now = [await d.windowOf(rec.id), await d.shellOf(rec.id)].find((w) => w && w.id === a.window);
        // The window the hub means, in the tmux it means, still this session's or its shell's: or none.
        if (!now || now.epoch !== a.epoch) throw new HostError(404, 'window not found', 'not_running');
        const cell = (v: unknown) => (typeof v === 'number' ? v : NaN);
        return stream(a.stream, (ws) => d.attach(ws, now.id, { cols: cell(a.cols), rows: cell(a.rows), device: String(a.device ?? '').slice(0, 24), client: typeof a.client === 'string' ? a.client : null }));
      }
      if (a.kind === 'host') {
        const r = typeof a.method === 'string' && typeof a.path === 'string' ? hostRoute(a.method, a.path) : null;
        if (!r?.stream || typeof a.query !== 'string') throw bad();
        const path = `${a.path}?${a.query}`;
        if (r.stream === 'in') return stream(a.stream, (ws) => take(path, typeof a.size === 'number' ? a.size : null, ws));
        const range = typeof a.range === 'string' ? a.range.slice(0, 100) : null;
        return stream(a.stream, async (ws, gone) => fromResponse(await ask('GET', path, null, { actor: null, mode: 'control' }, gone, range ? { range } : {}), ws));
      }
      if (a.kind === 'offer') {
        const file = typeof a.offer === 'string' ? d.offered(a.offer) : null;
        if (!file) throw new HostError(404, 'no such file was offered', 'not_found');
        return stream(a.stream, async (ws) => (await pour(createReadStream(file), ws), ws.close(1000)));
      }
      if (a.kind === 'port') {
        const { id } = known(a.uid);
        const { port } = a;
        // Only a port that session itself listens on, as it is now, and there: not the rest of what this machine does.
        const own = typeof port === 'number' && (await d.listensOn(id))?.find((l) => l.port === port);
        if (!own) throw new HostError(404, `nothing of that session listens on port ${String(port).slice(0, 8)}`, 'not_listening');
        return stream(a.stream, (ws) => joinPort(dial(own.port, own.at), ws));
      }
      const args = opArgs(a);
      const op = OPERATIONS.find((o) => o.name === a.op);
      const rec = args && known(args.uid);
      const route = args && op?.stream ? routeOf(op.name, args, op.child && rec ? await d.subagentOf(rec, args.parts[0] ?? '') : null) : null;
      if (!args || !route) throw bad();
      return stream(a.stream, async (ws, gone) => fromResponse(await ask(route.method, route.path, args.body, args, gone), ws));
    },
  };
}
