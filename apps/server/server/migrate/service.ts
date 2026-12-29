import type { UploadCollect } from '../uploadScan.ts';
import { uploadJson } from '../uploadReferences.ts';
// Moving a stopped session to another host (docs/spec/13-conductor.md, CND-3).
//
// The source drives; the destination checks, stages, restores and verifies. Each
// step is idempotent and its progress durable (the Migration table, on both
// ends), so a failure or a restart picks up where it stopped: a file already
// staged with the right hash isn't sent again, a restore that already happened is
// recognised byte for byte. The source's conversation is never touched: it stays
// resumable on the source, marked as moved, until you remove it yourself.
//
// Outgoing:  planned → transferring → committing → verifying → completed
// Incoming:  receiving → committed → verified
// Either:    failed (retry resumes) · cancelled (the destination's restore rolled back)
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { chmod, copyFile, mkdir, open, readdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import type { PrismaClient, Migration as Row } from '../../generated/prisma/client.ts';
import { expandHome, type Preset } from '../config.ts';
import type { SessionRecord } from '../registry.ts';
import type { Peer } from '../peers.ts';
import { peerFetch } from '../peers.ts';
import { REHOME, nativeFile, writeNative, realFolder } from '../fork.ts';
import { bundleUnpushed, commitsBetween, hasCommit, headInfo, mainRepo, onRemote, remoteUrl, toplevel } from '../git.ts';
import { resumeSelection } from '../launch.ts';
import { outOfRoom, streamToFile, type UploadLimits } from '../uploads.ts';
import { conversationId } from '../portable/extract.ts';
import type { PortableConversation } from '../portable/schema.ts';
import type { PortableStore } from '../portable/store.ts';
import type { Resolved } from '../portable/service.ts';
import { MANIFEST_VERSION, ManifestError, NAMES_SOME, confirmFirst, hasWork, sized, stateOf, unaccepted, validManifest, type Manifest, type ManifestFile, type PackedSaid, type Preflight, type Requirement } from './manifest.ts';
import { branchesTaken } from './branchNames.ts';
import { ABOUT, dropKept, listKept, MOVE_ID, showKept, sweepKept, type KeptSaid, type KeptShown, type KeptWork } from './kept.ts';
import { branchRef, HEAD_REF, packWork, sayWork, type Agreed, type Bring, type Bundle, type Inside, type Packed } from './pack.ts';
import { staying, survey } from './stays.ts';
import { openWork, placeWork } from './unpack.ts';
import { resolveDestination, sameRemote, type PathRule } from './paths.ts';
import { addBranches, applyCommits, branchesOf, branchHead, described, fetchFor, hasBranch, leftSaid, make, propose, real as realPath, unmake, type Made, type Prepare } from './prepare.ts';
import { DomainError } from '../errors.ts';
import { lifeOf } from '../ending.ts';
import { carriesWork } from '../features.ts';

export class MigrateError extends DomainError {
  declare readonly code: string;
  constructor(status: number, code: string, message: string, more?: Record<string, unknown>) {
    super(status, message, code, more);
  }
}

export type MigrateDeps = {
  host: () => string;
  home: () => string;
  stateDir: string;
  uploadsDir: string;
  limits: () => UploadLimits;
  peer: (name: string) => Peer | undefined;
  resolve: (ref: string) => Promise<Resolved | null>;
  record: (uid: string) => SessionRecord | undefined;
  restoreRecord: (r: SessionRecord) => boolean;
  removeRecord: (uid: string) => void;
  setMeta: (uid: string, key: string, value: unknown) => void;
  freshUid: () => string;
  presets: () => Preset[];
  available: (id: string) => boolean;
  keepDoc: (ref: string) => Promise<{ doc: PortableConversation; path: string }>;
  portable: PortableStore;
  envNames: () => Promise<string[]>;
  /** The harness's transcript for a conversation on this host, scanned fresh. */
  findTranscript: (harness: string, harnessId: string) => Promise<{ file: string } | null>;
  isLive: (uid: string) => boolean;
  rules: () => PathRule[];
  roots: () => string[];
  changed: () => void;
  /** Resolves once clients are told all that has changed so far. */
  shown?: () => Promise<unknown>;
  /** A conversation's file is no longer where its agent keeps them. */
  gone?: (file: string) => void;
  /** A transcript restored here from another host: its history's usage was counted there. */
  copied?: (file: string) => void;
};

const now = () => Math.floor(Date.now() / 1000);
/** How long what a move made counts as the move's (prepare.ts): longer than any move takes. */
const MADE_MS = 3 * 60 * 60_000;
/** How long it's known what a move made: a hub that was away can still ask for it back. */
const KNOWN_MS = 30 * 24 * 60 * 60_000;
const MOVABLE = new Set(Object.keys(REHOME));
/** How long a move waits to be in the list of the host it went to: a pass takes a moment, a loaded machine's a few seconds. */
const SHOWN_MS = 10_000;
/** What stays free on a disk that takes a session's work. */
const ROOM = 1024 ** 3;

async function sha256File(path: string): Promise<{ sha256: string; bytes: number }> {
  const h = createHash('sha256');
  let bytes = 0;
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.alloc(1 << 20);
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, null);
      if (!bytesRead) break;
      h.update(buf.subarray(0, bytesRead));
      bytes += bytesRead;
    }
  } finally {
    await fh.close();
  }
  return { sha256: h.digest('hex'), bytes };
}

const parse = <T>(s: string, d: T): T => {
  try {
    return JSON.parse(s) as T;
  } catch {
    return d;
  }
};

export type MigrationView = {
  id: string;
  role: 'outgoing' | 'incoming';
  state: string;
  peer: string;
  sourceUid: string | null;
  destUid: string | null;
  harness: string;
  title: string;
  sourceCwd: string;
  destCwd: string | null;
  preflight: Preflight | null;
  progress: Record<string, { bytes: number; sent: boolean }>;
  error: string | null;
  createdAt: number;
  updatedAt: number;
};

function view(r: Row): MigrationView {
  const pre = parse<Preflight | Record<string, never>>(r.preflightJson, {});
  return {
    id: r.id,
    role: r.role as 'outgoing' | 'incoming',
    state: r.state,
    peer: r.peer,
    sourceUid: r.sourceUid,
    destUid: r.destUid,
    harness: r.harness,
    title: r.title,
    sourceCwd: r.sourceCwd,
    destCwd: r.destCwd,
    preflight: 'ok' in pre ? (pre as Preflight) : null,
    progress: parse(r.progressJson, {}),
    error: r.error,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export class MigrationService {
  private db: PrismaClient;
  private deps: MigrateDeps;
  /**
   * What prepare made here, by the move it was for: taken back if that doesn't happen. Each is a file
   * in ah's state (`made/`) too, written before anything is made, so a restart in between forgets nothing.
   */
  private made = new Map<string, Prepared>();
  private madeRead: Promise<void> | null = null;
  /** What's being made now: taking it back waits for it. */
  private making = new Map<string, Promise<unknown>>();
  /** Outgoing migrations being driven now (one driver each). */
  private running = new Map<string, Promise<void>>();

  constructor(db: PrismaClient, deps: MigrateDeps) {
    this.db = db;
    this.deps = deps;
  }

  private staging(id: string): string {
    return join(this.deps.stateDir, 'migrations', id);
  }

  private async update(id: string, data: Partial<Row>): Promise<Row> {
    return this.db.migration.update({ where: { id }, data: { ...data, updatedAt: now() } });
  }

  async get(id: string): Promise<MigrationView> {
    const r = await this.db.migration.findUnique({ where: { id } });
    if (!r) throw new MigrateError(404, 'not_found', 'no such migration');
    return view(r);
  }

  async list(): Promise<MigrationView[]> {
    return (await this.db.migration.findMany({ orderBy: { createdAt: 'desc' }, take: 50 })).map(view);
  }

  /** Failed moves are retryable; offered manifests may be read before a move has a database row. */
  async uploadContent(keep?: UploadCollect): Promise<unknown[]> {
    const content: unknown[] = [];
    const emit = keep ?? ((values: unknown[]) => { content.push(...values); });
    for (let after = ''; ;) {
      const rows = await this.db.migration.findMany({
        where: { id: { gt: after }, state: { notIn: ['completed', 'verified', 'cancelled'] } },
        orderBy: { id: 'asc' }, take: 100,
        select: { id: true, manifestJson: true, sourceCwd: true, destCwd: true },
      });
      // A move names its files one by one. Its record also says where the uploads were (`from.uploadsDir`), in every
      // move: that is no word about the folder, so a move never keeps all of it (a failed one stays on record for good).
      emit(rows.flatMap((r) => [r.sourceCwd, r.destCwd, uploadJson(r.manifestJson, 'unfinished moves')]));
      if (rows.length < 100) break;
      after = rows.at(-1)!.id;
      await new Promise<void>((done) => setImmediate(done));
    }
    return [...content, ...this.currentUploadContent()];
  }

  currentUploadContent(): unknown[] { return [...this.offers.values()].flatMap((paths) => [...paths.values()]); }

  // ---------- source side

  private peerOr(name: string): Peer {
    if (name === this.deps.host()) throw new MigrateError(400, 'same_host', 'that session is already on this host');
    const peer = this.deps.peer(name);
    if (!peer) throw new MigrateError(502, 'destination_unreachable', `${name} isn't online as a host this one trusts (Settings → Hosts; \`ah peers trust\`)`);
    return peer;
  }

  /** What moves, and what it needs. Reads only. */
  /** `commits`: with its commits the origin doesn't have, as a git bundle, when there are any (a folder the move makes, #780). */
  /** `bring`: lists its unfinished work; with what a person agreed to, and the session stopped (`commits`, not `running`), packs it. */
  private async manifest(ref: string, id: string, running = false, commits = false, bring?: Bring): Promise<{ manifest: Manifest; paths: Map<string, string>; r: Resolved }> {
    if (!carriesWork()) bring = undefined;
    const r = await this.deps.resolve(ref);
    if (!r) throw new MigrateError(404, 'not_found', 'session not found');
    if (r.harness === 'shell' || !r.harnessId) throw new MigrateError(422, 'no_conversation', 'only an agent session with a conversation can move');
    if (r.live && !running) throw new MigrateError(409, 'source_running', 'end the session first: a running session stays where it is (only stopped sessions move)');
    if (!MOVABLE.has(r.harness)) throw new MigrateError(422, 'unsupported_harness', `${r.harness} conversations can't move between hosts yet (Claude Code, Codex and Muse can)`);
    if (!r.file) throw new MigrateError(422, 'no_transcript', 'the conversation has no transcript on this host');
    const paths = new Map<string, string>();
    const files: ManifestFile[] = [];
    const add = async (name: string, role: ManifestFile['role'], path: string, sourcePath?: string) => {
      const h = await sha256File(path);
      if (h.bytes > this.deps.limits().maxBytes) throw new MigrateError(413, 'too_large', `${name} is larger than the upload limit`);
      files.push({ name, role, ...h, ...(sourcePath ? { sourcePath } : {}) });
      paths.set(name, path);
    };
    await add('transcript', 'transcript', r.file);
    const { doc, path: docPath } = await this.deps.keepDoc(ref);
    await add('doc', 'doc', docPath);
    let n = 0;
    for (const a of doc.attachments) {
      if (a.kind !== 'file' || !a.path || !a.path.startsWith(this.deps.uploadsDir + '/')) continue;
      if (!(await stat(a.path).catch(() => null))?.isFile()) continue;
      await add(`att-${++n}`, 'attachment', a.path, a.path);
    }
    const { parents, children } = await this.deps.portable.edges(doc.id);
    const lineage = [];
    for (const l of [...parents, ...children]) {
      const parentDoc = typeof l.detail.parentDoc === 'string' && (await stat(l.detail.parentDoc).catch(() => null)) ? (l.detail.parentDoc as string) : null;
      if (parentDoc && !paths.has(`ldoc-${l.id}`)) await add(`ldoc-${l.id}`, 'lineage-doc', parentDoc);
      lineage.push({ id: l.id, kind: l.kind, strategy: l.strategy, parentId: l.parentId, childId: l.childId, parentUid: l.parentUid, childUid: l.childUid, fromHarness: l.fromHarness, toHarness: l.toHarness, fromHost: l.fromHost, toHost: l.toHost, checkpoint: l.checkpoint, limitations: l.limitations, parentDoc: parentDoc ? `ldoc-${l.id}` : null, createdAt: l.createdAt });
    }
    const rec = r.uid ? this.deps.record(r.uid) : undefined;
    const root = await toplevel(r.cwd).catch(() => null);
    const head = root ? await headInfo(root).catch(() => null) : null;
    const unfinished = await survey(r.cwd, root, head?.branch ?? null);
    const manifest: Manifest = {
      version: MANIFEST_VERSION,
      id,
      from: { host: this.deps.host(), home: this.deps.home(), uploadsDir: this.deps.uploadsDir },
      session: {
        uid: r.uid ?? '',
        harness: r.harness,
        harnessId: r.harnessId,
        conversationId: conversationId(r.harness, r.harnessId),
        title: r.title,
        cwd: r.cwd,
        model: r.model,
        launch: rec ? resumeSelection(rec.meta as Record<string, unknown>) : {},
        createdAt: rec?.createdAt ?? 0,
      },
      project: {
        root,
        rel: root ? relative(root, r.cwd) || '.' : '.',
        branch: head?.branch ?? null,
        head: head?.head || null,
        remote: root ? await remoteUrl(root) : null,
        dirty: unfinished.dirty,
        worktree: !!rec?.meta['ah.worktree'],
        pushed: root && head?.head ? await onRemote(root, head.head) : null,
        bundles: true,
        ...(unfinished.changes ? { changes: unfinished.changes } : {}),
        ...(Object.keys(unfinished.stays).length ? { stays: unfinished.stays } : {}),
      },
      transcriptName: basename(r.file),
      files,
      lineage,
      env: await this.deps.envNames().catch(() => []),
    };
    if (bring && root) {
      manifest.project.work = await sayWork(root);
      // While it still runs, what's coming is only said: it's packed once it can't change any more.
      if (commits && running && !manifest.project.work.cant) return { manifest, paths, r };
      if (commits && !manifest.project.work.cant) {
        const packed = await this.packed(root, id, bring, r.uid ?? '', r.cwd);
        const { commits: its, work, ...said } = packed;
        manifest.project.packed = said;
        for (const [name, b] of [['work-commits', its], ['work-files', work]] as const) if (b) await add(name, 'work', b.path);
        return { manifest, paths, r };
      }
    }
    // Its commits the origin doesn't have go with it as a bundle; one too large to send stays, and the plan said so.
    if (commits && root && manifest.project.pushed === false) {
      const out = join(this.deps.stateDir, 'outgoing', `${id}.bundle`);
      await mkdir(join(this.deps.stateDir, 'outgoing'), { recursive: true, mode: 0o700 });
      const made = await bundleUnpushed(root, out).then(() => true, (err) => (console.warn(`its commits can't go with it: ${(err as Error).message}`), false));
      if (made && (await stat(out)).size <= this.deps.limits().maxBytes) await add('commits', 'commits', out);
      else await rm(out, { force: true });
    }
    return { manifest, paths, r };
  }

  private outgoing(id: string): string {
    return join(this.deps.stateDir, 'outgoing', `${id}.work`);
  }

  /** Its unfinished work as two bundles in ah's state, read by this user only; refused when one is larger than what's sent. */
  private async packed(root: string, id: string, agreed: Agreed, uid: string, cwd: string): Promise<Packed> {
    const dir = this.outgoing(id);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true, mode: 0o700 });
    try {
      let inside: Inside | undefined;
      const tell = (what: Inside) => void (inside = what);
      const packed = await packWork(root, join(dir, 'sent'), agreed, tell);
      if ([packed.commits, packed.work].some((b) => b && b.size > this.deps.limits().maxBytes)) throw new MigrateError(413, 'work_too_large', 'its unfinished work is larger than the upload limit');
      // What's kept here for a while has none of the secrets that were ticked: it's packed without them.
      const without = agreed.secrets ?? [];
      const keep = without.length ? await packWork(root, join(dir, 'keep'), { ...agreed, secrets: [], leave: [...(agreed.leave ?? []), ...without] }, tell) : packed;
      const { commits, work, ...said } = keep;
      const about: KeptWork = { id, uid, cwd, root, at: Date.now(), without, committed: agreed.committed ?? [], inside, files: [commits && 'commits', work && 'work'].filter((f): f is string => !!f), packed: said };
      await writeFile(join(dir, ABOUT), JSON.stringify(about), { mode: 0o600 });
      return packed;
    } catch (err) {
      const why = await this.full(err, this.deps.stateDir);
      await rm(dir, { recursive: true, force: true });
      throw why;
    }
  }

  /** What was packed for moves of `uid` and is still here, by its folder: read off the disk, so a restart in between loses none. */
  private async packedFor(uid: string): Promise<Array<{ dir: string; about: KeptWork }>> {
    const out = join(this.deps.stateDir, 'outgoing');
    const found: Array<{ dir: string; about: KeptWork }> = [];
    for (const f of await readdir(out).catch(() => [] as string[])) {
      const about = f.endsWith('.work') ? parse<KeptWork | null>(await readFile(join(out, f, ABOUT), 'utf8').catch(() => ''), null) : null;
      if (about?.uid === uid) found.push({ dir: join(out, f), about });
    }
    return found.sort((a, b) => b.about.at - a.about.at);
  }

  /**
   * It has moved: what was packed for that stays here for a while (KEPT_MS), without the secrets that
   * were ticked, in case the folder it left is changed or deleted. Asked again, there's nothing left to do.
   */
  async keepWork(uid: string): Promise<void> {
    const [last, ...older] = await this.packedFor(uid);
    const from = last && join(last.dir, last.about.without.length ? 'keep' : 'sent');
    // Not there: ah was stopped once it had been put away, before the rest of it went.
    if (from && last.about.files.length && existsSync(from)) {
      await writeFile(join(from, ABOUT), JSON.stringify({ ...last.about, at: Date.now() }), { mode: 0o600 });
      await mkdir(this.keptDir, { recursive: true, mode: 0o700 });
      const to = join(this.keptDir, last.about.id);
      await rm(to, { recursive: true, force: true });
      await rename(from, to);
    }
    for (const x of [last, ...older]) if (x) await rm(x.dir, { recursive: true, force: true });
    await this.dropBundle(uid);
  }

  private get keptDir(): string {
    return join(this.deps.stateDir, 'kept');
  }
  kept = (): Promise<KeptSaid[]> => listKept(this.keptDir);
  keptOne = (id: string): Promise<KeptShown | null> => showKept(this.keptDir, id);
  dropKept = (id: string): Promise<boolean> => dropKept(this.keptDir, id);

  // ---------- one host's part in a move inside its House (server/hosts/move.ts), which keeps the uid

  /** The files of the manifests made last, by manifest: what `offered` may read, and nothing else. */
  private offers = new Map<string, Map<string, string>>();
  /** The bundle of its commits offered last, by session (#780): gone once it's moved, or offered again. */
  private bundles = new Map<string, string>();

  async dropBundle(uid: string): Promise<void> {
    const path = this.bundles.get(uid);
    this.bundles.delete(uid);
    if (path) await rm(path, { force: true }).catch(() => {});
    for (const x of await this.packedFor(uid)) await rm(x.dir, { recursive: true, force: true }).catch(() => {});
  }

  /** What would move, read now. `running`: only to say what it needs; it's read again once stopped. */
  async offer(uid: string, id: string, running: boolean, commits = false, bring?: Bring): Promise<Manifest> {
    const { manifest, paths } = await this.manifest(uid, id, running, commits, bring);
    const meta = this.deps.record(uid)?.meta ?? {};
    const [delivered, unsent, recover] = [meta['ah.delivered'], meta['ah.unsent'], meta['ah.recovery.auto']];
    manifest.session.kept = {
      ...(Array.isArray(delivered) ? { delivered: delivered.filter((x) => typeof x === 'string') } : {}),
      ...(Array.isArray(unsent) ? { unsent } : {}),
      ...(typeof recover === 'boolean' ? { recover } : {}),
    };
    this.offers.set(id, paths);
    // One bundle of its commits at a time: the one read last is the one sent.
    const bundle = paths.get('commits');
    if (bundle) {
      await this.dropBundle(uid);
      this.bundles.set(uid, bundle);
    }
    // Another plan being looked at doesn't take a move's files from it: what's packed goes by itself (dropBundle).
    for (const old of [...this.offers].flatMap(([k, files]) => (files.has('work-files') || files.has('work-commits') ? [] : [k])).slice(0, -20)) {
      if (this.offers.get(old)?.has('commits')) await rm(this.offers.get(old)!.get('commits')!, { force: true }).catch(() => {});
      this.offers.delete(old);
    }
    return manifest;
  }

  offered(id: string, file: string): string {
    const path = this.offers.get(id)?.get(file);
    if (!path) throw new MigrateError(404, 'not_found', `${file} wasn't offered`);
    return path;
  }

  /** As preflight, where what an earlier move of this session left here and nothing used is no conflict: it goes when the next one is received. Reads only. */
  async preflightFor(m: Manifest, cwd: string | null, uid: string, prepare = false): Promise<Preflight> {
    return this.preflight(m, cwd && expandHome(cwd), await this.leftovers(m.session.harnessId, uid), { prepare });
  }

  /** Copies of moves here that never became the session's. Only its House moves it, one at a time, so any there is while it runs elsewhere. */
  private async leftovers(harnessId: string, uid: string): Promise<Row[]> {
    const rows = await this.db.migration.findMany({ where: { role: 'incoming', harnessId, destUid: uid, state: { in: ['receiving', 'committed', 'verified'] } } });
    return rows.filter(ofHouse);
  }

  /** What a session of its House brought with it, for its record here: marks in its conversation are of the file here. */
  async carried(id: string): Promise<Record<string, unknown>> {
    const { row, manifest: m } = await this.incoming(id);
    const { file = null, size = 0 } = parse<{ file?: string; size?: number }>(row.progressJson, {});
    const { delivered, unsent, recover } = m.session.kept ?? {};
    const here = (unsent ?? []).flatMap((u) => {
      const { item, mark } = (u ?? {}) as { item?: unknown; mark?: object };
      return item && mark ? [{ item, mark: { ...mark, file, size } }] : [];
    });
    return { ...(delivered?.length ? { 'ah.delivered': delivered } : {}), ...(here.length ? { 'ah.unsent': here } : {}), ...(recover === undefined ? {} : { 'ah.recovery.auto': recover }) };
  }

  /**
   * Its transcript out of its agent's own list, kept beside ah's state: the session runs on another
   * host now. `copy`: the move that brought it here, null when it began here. When what's here came
   * by another move, that one is newer, and stays.
   */
  async putAway(harness: string, harnessId: string, copy: string | null): Promise<void> {
    const rows = (await this.db.migration.findMany({ where: { role: 'incoming', harnessId, state: { in: ['receiving', 'committed', 'verified'] } } })).filter(ofHouse);
    if (rows.some((r) => r.id !== copy)) return;
    await this.setAside(harness, harnessId);
    if (rows.length) await this.update(rows[0].id, { state: 'completed' });
  }

  private async setAside(harness: string, harnessId: string): Promise<void> {
    const t = await this.deps.findTranscript(harness, harnessId);
    if (!t) return;
    const dir = join(this.deps.stateDir, 'moved');
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const to = join(dir, `${harness}-${harnessId}.jsonl`);
    await rename(t.file, to).catch(async (err) => {
      // Another disk: copied whole before the original goes.
      if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
      await copyFile(t.file, to);
      await rm(t.file);
    });
    await chmod(to, 0o600);
    this.deps.gone?.(t.file);
    this.deps.changed();
  }

  /** The other host's verdict, with what stays on this one, which it needn't know to say (it can be older). */
  private async verdict(peer: Peer, manifest: Manifest, cwd: string | null): Promise<Preflight> {
    const pre = await this.call<Preflight>(peer, '/api/migrations/incoming/preflight', { manifest, cwd });
    const { warnings, notes } = staying(manifest);
    return { ...pre, requirements: [...pre.requirements, ...warnings], notes };
  }

  /** What moving `ref` to `to` would need: the destination's verdict, nothing moved. */
  async preview(ref: string, to: string, cwd: string | null): Promise<{ manifest: Omit<Manifest, 'files'> & { files: Array<Omit<ManifestFile, 'sourcePath'>> }; preflight: Preflight }> {
    const peer = this.peerOr(to);
    const { manifest } = await this.manifest(ref, `mg-${randomUUID().replace(/-/g, '').slice(0, 8)}`);
    const preflight = await this.verdict(peer, manifest, cwd);
    return { manifest: { ...manifest, files: manifest.files.map(({ sourcePath: _s, ...f }) => f) }, preflight };
  }

  /** Starts moving `ref` to `to`. Refused before anything moves if the destination can't take it. */
  async start(ref: string, o: { to: string; cwd?: string | null; acceptWarnings?: boolean; idempotencyKey?: string }): Promise<{ migration: MigrationView; existed: boolean }> {
    if (o.idempotencyKey) {
      const prior = await this.db.migration.findUnique({ where: { idempotencyKey: o.idempotencyKey } });
      if (prior) return { migration: view(prior), existed: true };
    }
    const peer = this.peerOr(o.to);
    const id = `mg-${randomUUID().replace(/-/g, '').slice(0, 8)}`;
    const { manifest, r } = await this.manifest(ref, id);
    const preflight = await this.verdict(peer, manifest, o.cwd ?? null);
    const blocking = preflight.requirements.filter((q) => q.blocking);
    if (!preflight.ok || blocking.length) throw new MigrateError(409, blocking[0]?.code ?? 'destination_refused', blocking.map((q) => q.message).join(' ') || `${o.to} can't take it`);
    const warnings = preflight.requirements.filter((q) => !q.blocking);
    if (warnings.length && !o.acceptWarnings) throw new MigrateError(409, 'needs_confirmation', `Confirm first: ${warnings.map((q) => q.message).join(' ')}`);
    try {
      await this.db.migration.create({
        data: { id, role: 'outgoing', state: 'planned', peer: o.to, sourceUid: r.uid, harness: r.harness, harnessId: r.harnessId!, title: r.title, sourceCwd: r.cwd, destCwd: preflight.destCwd, manifestJson: JSON.stringify(manifest), preflightJson: JSON.stringify(preflight), idempotencyKey: o.idempotencyKey ?? null, createdAt: now(), updatedAt: now() },
      });
    } catch (err) {
      if (o.idempotencyKey && (err as { code?: string }).code === 'P2002') {
        const prior = await this.db.migration.findUnique({ where: { idempotencyKey: o.idempotencyKey } });
        if (prior) return { migration: view(prior), existed: true };
      }
      throw err;
    }
    this.drive(id);
    return { migration: await this.get(id), existed: false };
  }

  /** Runs (or resumes) an outgoing migration in the background; one driver per migration. */
  private drive(id: string): Promise<void> {
    const prior = this.running.get(id);
    if (prior) return prior;
    const task = this.run(id)
      .catch(async (err) => {
        const message = err instanceof MigrateError ? err.message : `${(err as Error).message}`;
        console.warn(`migration ${id} failed:`, message);
        await this.update(id, { state: 'failed', error: message }).catch(() => {});
      })
      .finally(() => {
        this.running.delete(id);
        this.deps.changed();
      });
    this.running.set(id, task);
    return task;
  }

  /** Resolves once a migration's background driver (if any) is done. Tests. */
  settled(id: string): Promise<void> {
    return this.running.get(id) ?? Promise.resolve();
  }

  private async run(id: string): Promise<void> {
    let row = await this.db.migration.findUniqueOrThrow({ where: { id } });
    const manifest = JSON.parse(row.manifestJson) as Manifest;
    const peer = this.peerOr(row.peer);
    // The destination keeps its own record (idempotent by id).
    await this.call(peer, '/api/migrations/incoming', { manifest, cwd: row.destCwd });
    row = await this.update(id, { state: 'transferring', error: null });
    const progress = parse<Record<string, { bytes: number; sent: boolean }>>(row.progressJson, {});
    const source = new Map<string, string>();
    for (const f of manifest.files) {
      // Where it is here: the transcript and documents are found again (a restart may sit between).
      source.set(f.name, f.role === 'attachment' && f.sourcePath ? f.sourcePath : '');
    }
    const r = await this.deps.resolve(row.sourceUid ?? `${row.harness}:${row.harnessId}`);
    if (r?.file) source.set('transcript', r.file);
    const conv = await this.deps.portable.conversation(manifest.session.conversationId);
    if (conv?.docPath) source.set('doc', conv.docPath);
    for (const l of manifest.lineage) {
      if (!l.parentDoc) continue;
      const link = await this.deps.portable.link(l.id);
      if (typeof link?.detail.parentDoc === 'string') source.set(l.parentDoc, link.detail.parentDoc);
    }
    for (const f of manifest.files) {
      if (progress[f.name]?.sent) continue;
      const path = source.get(f.name);
      if (!path) throw new MigrateError(409, 'source_changed', `${f.name} is no longer on this host`);
      // The file must still be what the destination agreed to take.
      const h = await sha256File(path);
      if (f.role === 'transcript' && h.sha256 !== f.sha256) throw new MigrateError(409, 'source_changed', 'the conversation changed since the move was planned (was it resumed?); start the move again');
      if (h.sha256 !== f.sha256) throw new MigrateError(409, 'source_changed', `${f.name} changed since the move was planned`);
      const res = await peerFetch(peer, `/api/migrations/incoming/${id}/files/${f.name}`, { method: 'PUT', body: createReadStream(path), length: f.bytes, headers: { 'x-ah-sha256': f.sha256 }, timeoutMs: 30 * 60_000 });
      if (!res.ok) throw new MigrateError(502, 'transfer_failed', `sending ${f.name} failed: ${await errorOf(res)}`);
      progress[f.name] = { bytes: f.bytes, sent: true };
      await this.update(id, { progressJson: JSON.stringify(progress) });
    }
    await this.update(id, { state: 'committing' });
    const committed = await this.call<{ uid: string; cwd: string }>(peer, `/api/migrations/incoming/${id}/commit`, {});
    await this.update(id, { state: 'verifying', destUid: committed.uid, destCwd: committed.cwd });
    const verified = await this.call<{ resumable: boolean; uid: string }>(peer, `/api/migrations/incoming/${id}/verify`, {});
    if (!verified.resumable) throw new MigrateError(502, 'not_resumable', `${row.peer} restored the conversation but can't resume it`);
    // Cutover: the source stays as it was, marked as moved (and still resumable here).
    if (row.sourceUid && this.deps.record(row.sourceUid)) this.deps.setMeta(row.sourceUid, 'ah.movedTo', { host: row.peer, uid: verified.uid, id, at: now(), life: lifeOf(this.deps.record(row.sourceUid)) });
    await this.deps.portable
      .createLink({ kind: 'migration', strategy: 'transfer', state: 'linked', parentId: manifest.session.conversationId, childId: manifest.session.conversationId, parentUid: row.sourceUid, childUid: verified.uid, fromHarness: row.harness, toHarness: row.harness, fromHost: this.deps.host(), toHost: row.peer, checkpoint: null, limitations: [], detail: { migration: id }, idempotencyKey: `migration:${id}` })
      .catch(() => {});
    await this.update(id, { state: 'completed', error: null });
  }

  async retry(id: string): Promise<MigrationView> {
    const row = await this.db.migration.findUnique({ where: { id } });
    if (!row || row.role !== 'outgoing') throw new MigrateError(404, 'not_found', 'no such outgoing migration');
    if (row.state === 'completed' || row.state === 'cancelled') throw new MigrateError(409, 'finished', `it is ${row.state}`);
    if (!this.running.has(id)) this.drive(id);
    return this.get(id);
  }

  /** Stops a migration and rolls the destination back (refused if it was resumed there). */
  async cancel(id: string): Promise<MigrationView> {
    const row = await this.db.migration.findUnique({ where: { id } });
    if (!row || row.role !== 'outgoing') throw new MigrateError(404, 'not_found', 'no such outgoing migration');
    if (row.state === 'cancelled') return view(row);
    await this.running.get(id)?.catch(() => {});
    const peer = this.peerOr(row.peer);
    const res = await peerFetch(peer, `/api/migrations/incoming/${id}`, { method: 'DELETE' });
    if (!res.ok && res.status !== 404) throw new MigrateError(res.status === 409 ? 409 : 502, 'rollback_refused', await errorOf(res));
    if (row.sourceUid && (this.deps.record(row.sourceUid)?.meta['ah.movedTo'] as { id?: string } | undefined)?.id === id) this.deps.setMeta(row.sourceUid, 'ah.movedTo', undefined);
    return view(await this.update(id, { state: 'cancelled' }));
  }

  /** At start: outgoing migrations a restart interrupted carry on (each step is idempotent). */
  async recover(): Promise<number> {
    const rows = await this.db.migration.findMany({ where: { role: 'outgoing', state: { in: ['planned', 'transferring', 'committing', 'verifying'] } } });
    for (const r of rows) this.drive(r.id);
    return rows.length;
  }

  private async call<T>(peer: Peer, path: string, json: unknown): Promise<T> {
    let res: Response;
    try {
      res = await peerFetch(peer, path, { json, timeoutMs: 60_000 });
    } catch (err) {
      throw new MigrateError(502, 'destination_unreachable', `${peer.name} didn't answer: ${(err as Error).message}`);
    }
    if (res.status === 401 || res.status === 403) throw new MigrateError(502, 'destination_refused', `${peer.name} refused this host (${res.status}): trust it with a token from ${peer.name} (\`ah auth token\` there, \`ah peers trust\` here)`);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new MigrateError(res.status === 409 || res.status === 422 ? res.status : 502, body.code ?? 'destination_error', `${peer.name}: ${body.error ?? res.statusText}`);
    }
    return (await res.json()) as T;
  }

  // ---------- destination side

  /** Can this host take it, and where would it go? No side effects. */
  /** What would be made here for it, with no folder named (prepare.ts): its project is found as resolveDestination found it. */
  private async proposal(m: Manifest, dest: { cwd: string | null; repoRoot: string | null }): Promise<Prepare | null> {
    const repo = dest.cwd ? await toplevel(dest.cwd).catch(() => null) : null;
    const branch = repo ? ((await headInfo(repo).catch(() => null))?.branch ?? null) : null;
    return propose(m, { cwd: dest.cwd, repoRoot: repo, branch, beside: repo && carriesWork() && hasWork(m.project) ? await this.sameProject(m, repo) : null }, { roots: this.deps.roots().map(expandHome), home: this.deps.home() });
  }

  /** The checkout that `repo` (it, or a worktree of it) belongs to, if it's the session's own repository: a folder by the same path can be another one. */
  private async sameProject(m: Manifest, repo: string): Promise<string | null> {
    const main = await mainRepo(repo).catch(() => null);
    if (!main) return null;
    return sameRemote(await remoteUrl(main), m.project.remote) || (!!m.project.head && (await hasCommit(main, m.project.head))) ? main : null;
  }

  /** Makes what the plan proposed here, before the session stops where it is; `token` takes it back. */
  async prepare(input: unknown): Promise<{ cwd: string; token: string }> {
    const m = this.checked(input);
    const dest = await resolveDestination(m, null, { home: this.deps.home(), roots: this.deps.roots(), rules: this.deps.rules(), remoteOf: (d) => remoteUrl(d) });
    const offer = await this.proposal(m, dest);
    if (!offer) throw new MigrateError(409, 'nothing_to_prepare', `nothing needs to be made on ${this.deps.host()} for it`);
    await this.knowMade();
    if (this.made.has(m.id)) throw new MigrateError(409, 'id_in_use', 'that move has made its folder already');
    const roots = await Promise.all(this.deps.roots().map((r) => realPath(expandHome(r))));
    const since = Date.now();
    const task = make(offer, async (p) => roots.some((r) => p === r || p.startsWith(r.replace(/\/?$/, '/'))), (now) => this.noteMade(m.id, { ...now, since }));
    this.making.set(m.id, task.catch(() => {}));
    try {
      return { cwd: (await task).cwd, token: m.id };
    } catch (err) {
      // It took back what it had made.
      await this.forgetMade(m.id);
      throw new MigrateError(502, 'prepare_failed', `${this.deps.host()} couldn't make it a folder: ${(err as Error).message}`);
    } finally {
      this.making.delete(m.id);
    }
  }

  private madeFile(id: string): string {
    return join(this.deps.stateDir, 'made', `${id}.json`);
  }

  /** Reads what moves made here before this ah started, once. */
  private knowMade(): Promise<void> {
    return (this.madeRead ??= (async () => {
      const dir = join(this.deps.stateDir, 'made');
      for (const f of await readdir(dir).catch(() => [] as string[])) {
        const id = f.replace(/\.json$/, '');
        if (!MOVE_ID.test(id) || !f.endsWith('.json')) continue;
        const was = parse<Prepared | null>(await readFile(join(dir, f), 'utf8').catch(() => ''), null);
        if (was?.cwd && Array.isArray(was.folders)) this.made.set(id, was);
      }
    })());
  }

  /** On the disk before it's done: what's written here is what a restart finds. */
  private async noteMade(id: string, made: Prepared): Promise<void> {
    this.made.set(id, made);
    const file = this.madeFile(id);
    await mkdir(join(this.deps.stateDir, 'made'), { recursive: true, mode: 0o700 });
    const fh = await open(`${file}.part`, 'w', 0o600);
    try {
      await fh.writeFile(JSON.stringify(made));
      await fh.sync();
    } finally {
      await fh.close();
    }
    await rename(`${file}.part`, file);
  }

  private async forgetMade(id: string): Promise<void> {
    this.made.delete(id);
    await rm(this.madeFile(id), { force: true });
  }

  /** Whether a folder was made here for that move, and not taken back. */
  async hasMade(id: string): Promise<boolean> {
    await this.knowMade();
    return this.made.has(id);
  }

  /** Takes back what prepare made for a move that didn't happen. The folders that stay, for what somebody has put in them since. */
  async unprepare(token: string): Promise<string[]> {
    await this.knowMade();
    await this.making.get(token);
    const made = this.made.get(token);
    if (!made) return [];
    const left = await unmake(made);
    if (left.length) console.warn(`move ${token}: ${leftSaid(left)}`);
    await this.forgetMade(token);
    return left;
  }

  /** What a move that ended before it was done left here: the copy of its conversation, or the folder made for it. */
  async undo(id: string): Promise<void> {
    if (await this.hasMade(id)) return void (await this.unprepare(id));
    await this.rollback(id);
  }

  /** `prepare`: as it will be once what's proposed here is made (the move asked for it). */
  async preflight(input: unknown, cwd: string | null, leftovers: Row[] = [], o: { prepare?: boolean } = {}): Promise<Preflight> {
    const m = this.checked(input);
    const reqs: Requirement[] = [];
    // `facts`: what it's about, which is what's accepted; the words alone can stay the same.
    const warn = (code: string, message: string, ...facts: unknown[]) => void reqs.push({ code, blocking: false, message, state: stateOf(code, ...facts) });
    const preset = this.deps.presets().find((p) => p.id === m.session.harness);
    if (!MOVABLE.has(m.session.harness)) reqs.push({ code: 'unsupported_harness', blocking: true, message: `${this.deps.host()} can't take ${m.session.harness} conversations` });
    else if (!preset) reqs.push({ code: 'missing_harness', blocking: true, message: `${this.deps.host()} has no ${m.session.harness} agent set up: add it there first (Settings → Agents)` });
    else if (!this.deps.available(preset.id)) reqs.push({ code: 'missing_harness', blocking: true, message: `${preset.name} isn't installed on ${this.deps.host()}: install it there first` });
    const dest = await resolveDestination(m, cwd, { home: this.deps.home(), roots: this.deps.roots(), rules: this.deps.rules(), remoteOf: (d) => remoteUrl(d) });
    // What it would make here (#780): only when no folder was named.
    const offer = cwd ? null : await this.proposal(m, dest);
    const preparing = !!offer && o.prepare === true;
    if (offer && preparing) {
      warn('will_prepare', described(offer, this.deps.host()), described(offer, this.deps.host()));
      const has = offer.kind === 'worktree' ? !!m.project.head && (await hasCommit(offer.repo, m.project.head)) : m.project.pushed !== false;
      // Its commits go with it into a checkout this makes (a clone, or a worktree on a branch it makes), from a source that sends them.
      const travel = m.project.bundles === true && m.project.pushed === false && (offer.kind === 'clone' || (offer.kind === 'worktree' && !(await hasBranch(offer.repo, offer.worktree.branch))));
      if (offer.kind !== 'folder' && m.project.head && !has) {
        if (travel) warn('commits_travel', `The commits on ${m.project.branch ?? 'its branch'} that aren't on ${m.project.remote ?? 'its origin'} go with it, and nothing is pushed`, m.project.head);
        // Pushed, and its work goes: fetched before that's put there, or it doesn't move.
        else if (!(offer.kind === 'worktree' && offer.beside && m.project.pushed)) warn('commit_missing', `Commit ${m.project.head.slice(0, 7)} isn't on ${m.project.remote ?? 'its remote'}: push it from ${m.from.host} first, or the agent will see older files`, m.project.head);
      }
      // A worktree is made on its branch as that is here already, wherever that stands (addWorktree).
      if (offer.kind === 'worktree' && m.project.head && has) {
        const at = await branchHead(offer.repo, offer.worktree.branch);
        if (at && at !== m.project.head) warn('commit_differs', `${offer.worktree.branch} in ${offer.repo} here is at ${await this.apart(offer.repo, m.project.head, at)}`, m.project.head, at);
      }
    } else if (!dest.cwd) {
      reqs.push({ code: 'missing_project', blocking: true, message: cwd ? `${cwd} isn't a folder inside ${this.deps.host()}'s project folders` : offer ? `No folder for it on ${this.deps.host()} yet: ${described(offer, this.deps.host())}, or name a folder` : `No checkout of ${m.project.remote ?? 'the project'} in ${this.deps.host()}'s project folders (and ${m.session.cwd} isn't there): clone it, or name the folder` });
    } else if (m.project.head || m.project.branch) {
      const root = await toplevel(dest.cwd).catch(() => null);
      if (!root) warn('not_a_repository', `${dest.cwd} isn't a git checkout here; the files won't match what the conversation saw`, dest.cwd);
      else {
        const has = !m.project.head || (await hasCommit(root, m.project.head));
        // Its own, on the branch the plan named.
        const own = carriesWork() && !!m.project.work && !m.project.work.cant && !!(await this.madeAt(dest.cwd))?.[1].owns;
        // On its way with the conversation, into the checkout this move made: nothing is missing.
        const coming = !has && (m.files.some((f) => f.name === 'commits' || f.name === 'work-commits') || (!!m.project.work && !m.project.work.cant)) && !!(await this.madeAt(dest.cwd))?.[1].owns;
        if (!has && !coming) warn('commit_missing', `Commit ${m.project.head!.slice(0, 7)} isn't in ${root} here: push it from ${m.from.host} and pull, or the agent will see older files`, m.project.head);
        const here = await headInfo(root).catch(() => null);
        // Having the commit isn't being at it. A different branch at the very commit the session left
        // is the same files (an ah worktree branch nothing was committed on): nothing to confirm.
        const same = !!m.project.head && here?.head === m.project.head;
        if (m.project.branch && here?.branch && here.branch !== m.project.branch && !same && !own) warn('branch_differs', `${root} here is on ${here.branch}; the session worked on ${m.project.branch}`, m.project.branch, here.branch, here.head);
        else if (m.project.head && here?.head && has && !same) warn('commit_differs', `${root} here is at ${await this.apart(root, m.project.head, here.head)}`, m.project.head, here.head);
        if (here?.dirty) warn('checkout_dirty', `${root} here has ${here.dirty} uncommitted change${here.dirty === 1 ? '' : 's'} the session never saw: the agent will work on top of ${here.dirty === 1 ? 'it' : 'them'}`, root, here.changes);
      }
    }
    // Its unfinished work: with the conversation, into a checkout this makes and nowhere else (unpack.ts).
    const takes = !carriesWork() ? false : preparing ? offer!.kind === 'clone' || (offer!.kind === 'worktree' && !(await hasBranch(offer!.repo, offer!.worktree.branch))) : !!dest.cwd && !!(await this.madeAt(dest.cwd))?.[1].owns;
    const work = m.project.work && !m.project.work.cant && takes ? m.project.work : null;
    if (m.project.packed && !takes) reqs.push({ code: 'work_no_checkout', blocking: true, message: `${this.deps.host()} takes unfinished work only into a checkout the move makes` });
    if (work) {
      if (this.foldsNames() && work.clash) reqs.push({ code: 'work_names_clash', blocking: true, message: `${work.clash[0]} and ${work.clash[1]} are one and the same on ${this.deps.host()}'s disk: rename one, or move without the unfinished work` });
      const max = this.deps.limits().maxBytes;
      if (work.bytes > max) reqs.push({ code: 'work_too_large', blocking: true, message: `Its unfinished work is larger than ${this.deps.host()} takes (${sized(max)})` });
      const free = await this.freeAt(preparing ? offer!.cwd : dest.cwd!);
      // Arriving, opened and in place, it's there three times for a moment.
      if (free !== null && free - 3 * work.bytes < ROOM) reqs.push({ code: 'work_no_room', blocking: true, message: `${this.deps.host()} has ${sized(free)} free: too little to take ${sized(work.bytes)} of unfinished work` });
    }
    // By name only where there's none of that name: a branch that's here is never moved.
    const names = m.project.packed ? (m.project.packed.branches ?? []).map((b) => b.name) : (work?.branches ?? []);
    if (takes && names.length) {
      const taken = branchesTaken(names, await this.branchesAt(preparing ? offer! : dest.cwd!), this.foldsNames());
      if (taken.length) warn('branches_there', `${this.deps.host()} has ${taken.length === 1 ? 'a branch' : 'branches'} by the name of ${taken.slice(0, NAMES_SOME).join(', ')}${taken.length > NAMES_SOME ? ` and ${taken.length - NAMES_SOME} more` : ''} already. ${taken.length === 1 ? 'It stays' : 'They stay'} as ${taken.length === 1 ? 'it is' : 'they are'}, and ${m.from.host} keeps its own`, taken);
    }
    if (m.project.dirty > 0 && !work && !m.project.packed) warn('uncommitted_changes', `${m.project.dirty} uncommitted change${m.project.dirty === 1 ? '' : 's'} on ${m.from.host} ${m.project.dirty === 1 ? 'stays' : 'stay'} there`, m.project.changes ?? m.project.dirty);
    if (m.env.length) {
      const here = new Set(await this.deps.envNames().catch(() => []));
      const missing = m.env.filter((n) => !here.has(n));
      if (missing.length) warn('env_missing', `Variables set on ${m.from.host} but not on ${this.deps.host()}: ${missing.join(', ')}. Set them there in Settings → Environment`, [...missing].sort());
    }
    // Already here: this very migration, restored before (a retry), or something else
    // under that id, which is never overwritten.
    const found = await this.deps.findTranscript(m.session.harness, m.session.harnessId);
    let existing: Preflight['existing'] = 'none';
    const size = found && leftovers.length ? (await stat(found.file).catch(() => null))?.size : undefined;
    if (found && !leftovers.some((r) => size !== undefined && untouched(r, found.file, size))) {
      const same = await this.db.migration.findUnique({ where: { id: m.id } });
      existing = same?.role === 'incoming' && (same.state === 'committed' || same.state === 'verified') ? 'identical' : 'conflict';
      if (existing === 'conflict') reqs.push({ code: 'conflict', blocking: true, message: `${this.deps.host()} already has this conversation (${found.file}); nothing is overwritten. Remove that copy first to move this one over it.` });
    }
    return { ok: !reqs.some((r) => r.blocking), destCwd: preparing ? offer!.cwd : dest.cwd, resolvedBy: preparing ? 'prepared' : dest.by, requirements: reqs, existing, host: this.deps.host(), ...(takes ? { takesWork: true } : {}), prepare: offer && { kind: offer.kind, cwd: offer.cwd, message: described(offer, this.deps.host()) } };
  }

  /** Whether this machine's disk takes two spellings of a name for one. */
  /** The branches where a move's checkout is, or would be made, its own among them. */
  private async branchesAt(where: string | Prepare): Promise<string[]> {
    if (typeof where === 'string') return branchesOf(where);
    if (where.kind === 'worktree') return [...(await branchesOf(where.repo)), where.worktree.branch];
    // What else a clone comes with is known once it's made.
    const own = where.kind === 'clone' ? (where.worktree?.branch ?? where.branch?.name) : null;
    return own ? [own] : [];
  }

  private foldsNames(): boolean {
    return process.platform === 'darwin';
  }

  /** `err`, or that the disk is full when that's what it comes to: git only says that it failed. */
  private async full(err: unknown, path: string): Promise<unknown> {
    const free = outOfRoom(err) ? 0 : await this.freeAt(path);
    return free !== null && free < 50_000_000 ? new MigrateError(507, 'disk_full', `${this.deps.host()} has no room left for its unfinished work`) : err;
  }

  /** What's free on the disk `path` is on, or would be; null when it can't be told. */
  private async freeAt(path: string): Promise<number | null> {
    let at = path;
    while (!(await stat(at).catch(() => null)) && dirname(at) !== at) at = dirname(at);
    return statfs(at).then((s) => s.bavail * s.bsize, () => null);
  }

  /** Where a checkout stands against the commit the session left, in words: "abc1234, 2 commits behind def5678, …". */
  private async apart(dir: string, left: string, here: string): Promise<string> {
    const n = await commitsBetween(dir, left, here);
    const commits = (k: number) => `${k} commit${k === 1 ? '' : 's'}`;
    const how = !n ? 'not' : n.behind && n.ahead ? `${commits(n.behind)} behind and ${commits(n.ahead)} past` : n.behind ? `${commits(n.behind)} behind` : `${commits(n.ahead)} past`;
    return `${here.slice(0, 7)}, ${how} ${left.slice(0, 7)}, where the session left it: the agent will see other files`;
  }

  private checked(input: unknown): Manifest {
    try {
      const m = validManifest(input, this.deps.limits().maxBytes);
      if (carriesWork()) return m;
      // As an ah from before it reads it: files it doesn't know, and words it doesn't look at.
      const file = m.files.find((f) => f.role === 'work');
      if (file) throw new ManifestError(`invalid manifest: file name ${file.name}`);
      const { work: _work, packed: _packed, ...project } = m.project;
      return { ...m, project };
    } catch (err) {
      if (err instanceof ManifestError) throw new MigrateError(400, 'invalid_manifest', err.message);
      throw err;
    }
  }

  /** What a move of this last while made for `cwd` here, whose commits haven't been put in it yet. */
  private async madeAt(cwd: string): Promise<[string, Prepared] | undefined> {
    await this.knowMade();
    const here = await realPath(cwd);
    return (await Promise.all([...this.made].map(async ([id, x]): Promise<[string, Prepared] | null> => (!x.applied && x.since > Date.now() - MADE_MS && (await realPath(x.cwd)) === here ? [id, x] : null)))).find((x) => !!x) ?? undefined;
  }

  /** The source opens (or re-opens) its migration here. `accepted`: the marks of the warnings the person agreed to; one that isn't among them refuses it. */
  async receive(input: unknown, cwd: string | null, from: string, accepted?: string[]): Promise<MigrationView> {
    const m = this.checked(input);
    const prior = await this.db.migration.findUnique({ where: { id: m.id } });
    if (prior) {
      if (prior.role !== 'incoming') throw new MigrateError(409, 'id_in_use', 'that migration id is in use here');
      return view(prior);
    }
    if (from === HOUSE) for (const r of await this.leftovers(m.session.harnessId, m.session.uid)) await this.rollback(r.id);
    const pre = await this.preflight(m, cwd && expandHome(cwd));
    if (!pre.ok) throw new MigrateError(409, pre.requirements.find((r) => r.blocking)?.code ?? 'refused', pre.requirements.filter((r) => r.blocking).map((r) => r.message).join(' '));
    const unseen = accepted ? unaccepted(pre.requirements, accepted) : [];
    if (unseen.length) throw new MigrateError(409, 'needs_confirmation', confirmFirst(unseen), { requirements: pre.requirements });
    await mkdir(this.staging(m.id), { recursive: true, mode: 0o700 });
    const row = await this.db.migration.create({
      data: { id: m.id, role: 'incoming', state: 'receiving', peer: m.from.host, sourceUid: m.session.uid || null, ...(from === HOUSE ? { destUid: m.session.uid } : {}), harness: m.session.harness, harnessId: m.session.harnessId, title: m.session.title, sourceCwd: m.session.cwd, destCwd: pre.destCwd, manifestJson: JSON.stringify(m), preflightJson: JSON.stringify({ ...pre, from }), createdAt: now(), updatedAt: now() },
    });
    return view(row);
  }

  async incoming(id: string): Promise<{ row: Row; manifest: Manifest }> {
    if (!MOVE_ID.test(id)) throw new MigrateError(400, 'invalid_id', 'invalid migration id');
    const row = await this.db.migration.findUnique({ where: { id } });
    if (!row || row.role !== 'incoming') throw new MigrateError(404, 'not_found', 'no such incoming migration');
    return { row, manifest: JSON.parse(row.manifestJson) as Manifest };
  }

  /** One file, streamed into staging and checked against the manifest's hash. */
  async stage(id: string, name: string, body: import('node:stream').Readable, declaredSha: string | undefined): Promise<{ bytes: number; sha256: string }> {
    const { row, manifest } = await this.incoming(id);
    if (row.state !== 'receiving') throw new MigrateError(409, 'not_receiving', `it is ${row.state}`);
    const f = manifest.files.find((x) => x.name === name);
    if (!f) throw new MigrateError(400, 'unknown_file', `${name} isn't in the manifest`);
    if (declaredSha && declaredSha !== f.sha256) throw new MigrateError(400, 'hash_mismatch', `${name}: the hash sent doesn't match the manifest`);
    const target = join(this.staging(id), name);
    const have = await stat(target).catch(() => null);
    if (have && (await sha256File(target)).sha256 === f.sha256) {
      body.resume();
      return { bytes: have.size, sha256: f.sha256 };
    }
    await rm(target, { force: true });
    const limits = { ...this.deps.limits(), maxBytes: f.bytes };
    await streamToFile(body, target, limits, { declared: f.bytes });
    const got = await sha256File(target);
    if (got.sha256 !== f.sha256) {
      await rm(target, { force: true });
      throw new MigrateError(400, 'hash_mismatch', `${name} arrived damaged (sha256 differs); send it again`);
    }
    return got;
  }

  /** Restores the conversation into this host's own stores. Idempotent. `as`: it stays the session it is, named by whoever moves it (server/hosts). */
  async commit(id: string, as?: string): Promise<{ uid: string; cwd: string; file: string }> {
    const { row, manifest: m } = await this.incoming(id);
    if (row.state === 'committed' || row.state === 'verified') {
      const done = parse<{ uid?: string; file?: string }>(row.progressJson, {});
      return { uid: row.destUid!, cwd: row.destCwd!, file: done.file ?? '' };
    }
    if (row.state !== 'receiving') throw new MigrateError(409, 'not_receiving', `it is ${row.state}`);
    for (const f of m.files) {
      const p = join(this.staging(id), f.name);
      if ((await sha256File(p).catch(() => null))?.sha256 !== f.sha256) throw new MigrateError(409, 'incomplete', `${f.name} hasn't arrived whole yet`);
    }
    const cwd = row.destCwd!;
    // Its commits the origin doesn't have, in the checkout this move made for it (#780); never in one that was here.
    if (m.files.some((f) => f.name === 'commits') && m.project.head) {
      const [of, made] = (await this.madeAt(cwd)) ?? [];
      if (of && made) {
        await applyCommits(made, join(this.staging(id), 'commits'), m.project.head, () => this.noteMade(of, made)).catch((err) => {
          throw new MigrateError(409, 'commits_failed', `its commits couldn't go with it: ${(err as Error).message}`);
        });
        made.applied = true;
        await this.noteMade(of, made);
      }
    }
    if (m.project.packed) await this.placed(id, m, cwd).catch(async (err) => { throw await this.full(err, cwd); });
    // Attachments the conversation names by their source path land in this host's uploads.
    const moved: string[] = [];
    let text = await readFile(join(this.staging(id), 'transcript'), 'utf8');
    for (const f of m.files.filter((x) => x.role === 'attachment' && x.sourcePath)) {
      await mkdir(this.deps.uploadsDir, { recursive: true, mode: 0o700 });
      let dest = join(this.deps.uploadsDir, basename(f.sourcePath!));
      const there = await stat(dest).catch(() => null);
      if (there && (await sha256File(dest)).sha256 !== f.sha256) dest = join(this.deps.uploadsDir, `${id}-${basename(f.sourcePath!)}`);
      if (!(await stat(dest).catch(() => null))) {
        await copyFile(join(this.staging(id), f.name), dest);
        moved.push(dest);
      }
      text = text.split(f.sourcePath!).join(dest);
    }
    const real = await realFolder(cwd);
    text = REHOME[m.session.harness](text, m.session.harnessId, real);
    const file = nativeFile(m.session.harness, m.session.harnessId, real, m.transcriptName);
    const exists = await stat(file).catch(() => null);
    if (exists) {
      if ((await readFile(file, 'utf8')) !== text) throw new MigrateError(409, 'conflict', 'this host already has a different conversation under that id; nothing was overwritten');
    } else {
      // Said before it's done: whatever stops the rest, taking this back finds what was put here.
      await this.update(id, { progressJson: JSON.stringify({ file, size: Buffer.byteLength(text), moved, ...(as ? { house: true } : {}) }) });
      try {
        await writeNative(file, text);
      } catch (err) {
        // Someone else's, there since the look above.
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') await this.update(id, { progressJson: '{}' });
        for (const p of moved) await rm(p, { force: true });
        throw err;
      }
      this.deps.copied?.(file);
    }
    // Its portable record and its lineage, with documents at this host's paths.
    const docs = new Map<string, string>();
    for (const f of m.files.filter((x) => x.role === 'doc' || x.role === 'lineage-doc')) {
      const doc = JSON.parse(await readFile(join(this.staging(id), f.name), 'utf8')) as PortableConversation;
      if (doc?.format !== 'ah.portable-conversation') continue;
      const path = await this.deps.portable.writeDoc(doc);
      docs.set(f.name, path);
      if (f.role === 'doc') await this.deps.portable.upsertConversation({ ...doc, source: { ...doc.source, host: this.deps.host(), file } }, path);
    }
    for (const l of m.lineage) {
      if (await this.deps.portable.link(l.id)) continue;
      await this.deps.portable.importLink({ ...l, detail: { ...(l.parentDoc && docs.has(l.parentDoc) ? { parentDoc: docs.get(l.parentDoc) } : {}), importedFrom: m.from.host } }).catch(() => {});
    }
    const uid = as ?? this.deps.freshUid();
    if (!as) this.deps.restoreRecord({
      id: uid,
      host: this.deps.host(),
      harness: m.session.harness,
      harnessId: m.session.harnessId,
      cwd,
      model: m.session.model ?? undefined,
      title: m.session.title,
      status: 'ended',
      lifecycle: 'ended',
      createdAt: m.session.createdAt || now(),
      lastActivityAt: now(),
      endedAt: now(),
      exitCode: null,
      meta: {
        ...(m.session.launch.mode ? { 'ah.launch.mode': m.session.launch.mode } : {}),
        ...(m.session.launch.model ? { 'ah.launch.model': m.session.launch.model } : {}),
        ...(m.session.launch.effort ? { 'ah.launch.effort': m.session.launch.effort } : {}),
        'ah.continued': { linkId: id, fromUid: m.session.uid || null, fromHarness: m.session.harness, fromTitle: m.session.title, fromHost: m.from.host, kind: 'migration', strategy: 'transfer', at: now() },
        'ah.migration': { id, from: m.from.host },
      },
    });
    const committedSize = (await stat(file)).size;
    await this.update(id, { state: 'committed', destUid: uid, progressJson: JSON.stringify({ file, size: committedSize, moved, ...(as ? { house: true } : {}) }) });
    this.deps.changed();
    return { uid, cwd, file };
  }

  /** Its unfinished work, in the checkout this move made for it, and the same as it was sent. */
  private async placed(id: string, m: Manifest, cwd: string): Promise<void> {
    const packed = m.project.packed!;
    const [of, made] = (await this.madeAt(cwd)) ?? [];
    if (!of || !made?.owns) throw new MigrateError(409, 'work_no_checkout', 'there is no checkout this move made to put its work in');
    const bundle = (name: string): Bundle | null => {
      const f = m.files.find((x) => x.name === name);
      return f ? { path: join(this.staging(id), name), size: f.bytes, sha256: f.sha256 } : null;
    };
    const [commits, work] = [bundle('work-commits'), bundle('work-files')];
    // Its repository here can be behind.
    await fetchFor(made.owns, commits?.path ?? null, packed.head).catch((err) => {
      throw new MigrateError(409, 'commits_failed', `its work couldn't go with it: ${(err as Error).message}`);
    });
    const opened = await openWork(made.owns, join(this.staging(id), 'opened'), { ...packed, commits, work }, commits?.path ?? null, work?.path ?? null);
    if ((await headInfo(made.owns)).head !== packed.head)
      await applyCommits(made, commits?.path ?? null, packed.head, () => this.noteMade(of, made), HEAD_REF).catch((err) => {
        throw new MigrateError(409, 'commits_failed', `its commits couldn't go with it: ${(err as Error).message}`);
      });
    const all = packed.branches ?? [];
    const taken = new Set(branchesTaken(all.map((b) => b.name), await branchesOf(made.owns), this.foldsNames()));
    if (commits)
      await addBranches(made, commits.path, all.map((b, i) => ({ ...b, ref: branchRef(i) })).filter((b) => !taken.has(b.name)), () => this.noteMade(of, made)).catch(() => {
        // What git says has their names, and an error is written down.
        throw new MigrateError(409, 'commits_failed', "the branches on its commits couldn't go with it");
      });
    await placeWork(made.owns, opened, async (placing) => {
      made.work = placing;
      await this.noteMade(of, made);
    });
    made.applied = true;
    await this.noteMade(of, made);
  }

  /** Can this host resume it? Its own discovery must find the transcript where the restore put it. */
  async verify(id: string): Promise<{ resumable: boolean; uid: string }> {
    const { row } = await this.incoming(id);
    if (row.state !== 'committed' && row.state !== 'verified') throw new MigrateError(409, 'not_committed', `it is ${row.state}`);
    const done = parse<{ file?: string; house?: boolean }>(row.progressJson, {});
    const found = await this.deps.findTranscript(row.harness, row.harnessId);
    const resumable = !!found && found.file === done.file && (!!done.house || !!this.deps.record(row.destUid!));
    if (resumable) {
      await this.update(id, { state: 'verified' });
      await rm(this.staging(id), { recursive: true, force: true });
      // The source says 'completed' after this, and "it's in History there": so it is by then. Held up for longer, the
      // move is no less done: its record is here.
      if (!done.house) await soon(this.deps.shown?.(), SHOWN_MS);
    }
    return { resumable, uid: row.destUid! };
  }

  /** Undoes a restore that hasn't been used here: refused once the conversation went on here. */
  async rollback(id: string): Promise<{ rolledBack: boolean }> {
    const { row } = await this.incoming(id);
    if (row.state === 'cancelled') return { rolledBack: true };
    const done = parse<{ file?: string; size?: number; moved?: string[]; house?: boolean }>(row.progressJson, {});
    done.house ||= ofHouse(row);
    // Its record is its House's to keep: here it may be the session itself, running where it is.
    if (!done.house && row.destUid && this.deps.isLive(row.destUid)) throw new MigrateError(409, 'in_use', `it is running on ${this.deps.host()}; end it there first`);
    if (done.file) {
      const s = await stat(done.file).catch(() => null);
      if (s && !untouched(row, done.file, s.size)) throw new MigrateError(409, 'diverged', `it has been resumed on ${this.deps.host()} since; remove it there yourself if you mean to`);
      await rm(done.file, { force: true });
      this.deps.gone?.(done.file);
    }
    for (const p of done.moved ?? []) await rm(p, { force: true });
    if (row.destUid && !done.house) this.deps.removeRecord(row.destUid);
    await rm(this.staging(id), { recursive: true, force: true });
    await this.update(id, { state: 'cancelled' });
    this.deps.changed();
    return { rolledBack: true };
  }

  /** Staging a crash left behind (incoming that never finished), after a day. */
  async sweep(): Promise<void> {
    await this.knowMade();
    // Packed for a move whose hub never said how it ended: longer ago than any move takes.
    const out = join(this.deps.stateDir, 'outgoing');
    for (const f of await readdir(out).catch(() => [] as string[])) if (((await stat(join(out, f)).catch(() => null))?.mtimeMs ?? Infinity) < Date.now() - 86_400_000) await rm(join(out, f), { recursive: true, force: true }).catch(() => {});
    // Work kept of sessions that moved: its time is up.
    await sweepKept(this.keptDir);
    // Nobody will ask for it back any more: what's there is the person's.
    for (const [id, x] of [...this.made]) if (x.since < Date.now() - KNOWN_MS) await this.forgetMade(id);
    const stale = await this.db.migration.findMany({ where: { role: 'incoming', state: 'receiving', updatedAt: { lt: now() - 86_400 } } });
    for (const r of stale) {
      // What a commit that was cut off had put in its agent's store goes too.
      await this.rollback(r.id).catch((err) => console.warn(`migration ${r.id}:`, (err as Error).message));
      await this.update(r.id, { state: 'failed', error: 'the source never finished sending' });
    }
  }
}

/** What a move made here, and when. `applied`: its commits are in it. */
type Prepared = Made & { since: number; applied?: boolean };

/** Who a move inside a House is from, where another host's name would be: none can be called this. */
export const HOUSE = '/house';
/** One host's part in a move inside its House (server/hosts/move.ts). */
const ofHouse = (r: Row) => parse<{ from?: string }>(r.preflightJson, {}).from === HOUSE;

/** Whether a file here is the copy `r` put there, as it put it there: cut off while writing, it's shorter. */
function untouched(r: Row, file: string, size: number): boolean {
  const done = parse<{ file?: string; size?: number }>(r.progressJson, {});
  return done.file === file && (r.state === 'receiving' ? size <= (done.size ?? 0) : size === done.size);
}

/** Once `p` is done, however it ends, or after `ms`. */
function soon(p: Promise<unknown> | undefined, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    void Promise.resolve(p).catch(() => {}).then(() => (clearTimeout(timer), resolve()));
  });
}

async function errorOf(res: Response): Promise<string> {
  const text = await res.text().catch(() => '');
  try {
    return JSON.parse(text).error ?? text;
  } catch {
    return text || res.statusText;
  }
}
