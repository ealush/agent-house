import { Briefing } from './briefing.ts';
import { BriefingBackfill, ranOn } from './hosts/briefingSync.ts';
import { SharedSettings } from './sharedSettings.ts';
// ah's HTTP/WebSocket front door.
//
// Invariants, in the order a request meets them:
//   1. ah only listens on loopback. Remote access is Tailscale's job (`tailscale serve`).
//   2. Host must be loopback or this node's ts.net name; via Serve, the caller must be
//      the machine owner's Tailscale identity (gate.ts).
//   3. Writes and WebSockets need a same-site Origin and, for writes, the X-AH header.
//   4. Default deny: every route needs a signed-in device or machine token, except the
//      short PUBLIC list below (sign-in itself).
import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import { readFile, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import { hostName } from './host.ts';
import { basename, dirname, join, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Duplex } from 'node:stream';
import { connect, type AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';
import { loadConfig, expandHome, CONFIG_PATH, type Config } from './config.ts';
import { AttachedTerminals } from './attachedTerminal.ts';
import { compressible, encoded, readStatic } from './compress.ts';
import { COME_BACK_MS } from './push.ts';
import { CoreError, Core, resolveDir, type Sender, type SendResult, type State } from './core.ts';
import { features, setExternalAgentsReady } from './features.ts';
import { devlog, redactedPath } from './devlog.ts';
import { attach, clientId, leadOn, viewers } from './terminal.ts';
import { Drafts } from './drafts.ts';
import { namedSession, titleAmong } from './names.ts';
import { ahSays, isUnknown, jobSession, recallPlain, setEnvelopeKey, type Says } from './envelope.ts';
import { feedPage, feedPrompts } from './feed/stream.ts';
import type { Part } from './feed/schema.ts';
import { afresh, dial, listeners } from './procs.ts';
import { Previews, removeStaleMappings, tailscalePublish } from './preview.ts';
import { randomBytes, randomUUID } from 'node:crypto';
import * as t from './tmux.ts';
import { createWorktree, changes, endUnfinished, leftoverSettled, placeIn, projectId, sameFolderIn } from './git.ts';
import { keepMakingIn, unfinished } from './making.ts';
import { SideChatStore } from './sidechat.ts';
import { VoiceService } from './voice.ts';
import { defaultDbPath, ensureClient, ensureMigrated, getDb } from './db.ts';
import { hostLastUpdate, lastUpdate, updateFailedAtStartup } from './update.ts';
import { HouseUpdate } from './houseUpdate.ts';
import { importLegacyJson } from './migrate.ts';
import { list, setArtifactRoots, setMediaRoots, setRemovedUploadMessage, setRoots, touchMentionedUploads, roots, safePath } from './files.ts';
import { Peers, proxyHttp, proxyWs } from './peers.ts';
import { SearchIndexer } from './search.ts';
import { Auth, type Caller, safeEqual, signedIn } from './auth.ts';
import { Gate, LOOPBACK_BIND, servedAt } from './gate.ts';
import { tailscaleBin } from './tailscale.ts';
import { Apns } from './apns.ts';
import { PushRelay } from './pushRelay.ts';
import { errorReply } from './errors.ts';
import { ExternalLedger } from './external/ledger.ts';
import { ExternalRegistry, claimedSendersOpen, CLAIMED_SENDERS_FLIP_AT } from './external/service.ts';
import { agentFacts, agentApi, registerApi } from './api/external.ts';
import { admitRequest, admitUpgrade } from './admission.ts';
import { SessionGateway } from './sessionGateway.ts';
import { match } from './api/router.ts';
import { apiRoutes } from './api/index.ts';
import { updater } from './api/system.ts';
import { askerOf, byPerson, calledBy, nobodyKnown, personDevice, stranger as unknownSession, MESSAGE_BODY, PING_MS, actorToken, actorUid, HttpError, send, readBody, safeDecode, unreadableActor } from './http.ts';
import { admit, declaredLength, streamToFile, sweepParts, keepUploads } from './uploads.ts';
import { EnvStore } from './env.ts';
import { Harnesses } from './harnesses.ts';
import { ReviewService, readTextFile, type SessionLite, type Transcript } from './review/service.ts';
import { reviewApi } from './review/api.ts';
import { conversationKey, forkMetaOf } from './registry.ts';
import { continuedOf } from './continued.ts';
import { PortableService } from './portable/service.ts';
import { PortableStore } from './portable/store.ts';
import { portableApi } from './portable/api.ts';
import { MigrationService } from './migrate/service.ts';
import { migrateApi } from './migrate/api.ts';
import { Scheduler } from './jobs/scheduler.ts';
import { HeldAlerts } from './heldAlerts.ts';
import { jobsApi } from './jobs/api.ts';
import { NotesStore } from './notes/store.ts';
import { NoticesStore } from './notices/store.ts';
import { KnownProjects, projectsBefore } from './knownProjects.ts';
import { KnownSpaces } from './knownSpaces.ts';
import { Trusted } from './trusted.ts';
import { Handoffs, MaybeArrived } from './notes/handoff.ts';
import { notesApi } from './notes/api.ts';
import { MailboxStore } from './fleet/mailbox.ts';
import { TaskStore } from './fleet/tasks.ts';
import { fleetApi } from './fleet/api.ts';
import { SpacesService } from './spaces/service.ts';
import { nodeSpaceFs } from './spaces/files.ts';
import { Unanswered } from './unanswered.ts';
import { LIVE_MAX_PAYLOAD, serveLive } from './live.ts';
import { CheckoutsService } from './checkouts/service.ts';
import { CheckoutSetups } from './checkouts/setup.ts';
import { setUpInto } from './checkouts/copyIn.ts';
import { setupIn } from './checkouts/setupModel.ts';
import { HostStore } from './hosts/store.ts';
import { answerAsk, crosses, vouched } from './hosts/asks.ts';
import { toResponse } from './hosts/pipe.ts';
import { Places } from './hosts/places.ts';
import type { Past } from './hosts/protocol.ts';
import { HALTED, Moves, mustRest, type End } from './hosts/move.ts';
import { farEnd, localEnd } from './hosts/moveEnds.ts';
import { decision } from './hosts/decision.ts';
import { Elsewhere, HUB_WAITS_MS } from './hosts/elsewhere.ts';
import { Readers } from './hosts/reading.ts';
import { operations } from './hosts/execute.ts';
import { fingerprint, Launches, type LaunchRow } from './hosts/launches.ts';
import { settledWithin } from './stopping.ts';
import { endOnPurpose } from './ending.ts';
import { decidedBy, fromHeader, isAlias } from './hosts/operations.ts';
import { HostLinks } from './hosts/hub.ts';
import { readJoined, type Joined } from './hosts/joined.ts';
import { FRAME_MAX } from './hosts/protocol.ts';
import { Commits } from './hosts/commits.ts';
import { asksNothing, lacking, offersOf, type HostPreset } from './hosts/offers.ts';
import { Runner } from './hosts/runner.ts';
import type { Worktree } from './git.ts';
import { projectOf, repoInfo, shellPromptCommand, shortPath } from './sessions.ts';
import { resolveSpawnSupervision, shouldMuteAlert, siblingGroupOf, supervisionOf } from './supervision.ts';
import { linesAfter, ownAfter, readAfter } from './jobs/transcript.ts';
import type { OwnAsk } from './jobs/turn.ts';
import { RecoveryEngine } from './recovery/engine.ts';
import { DOC_ADAPTERS } from './feed/feed.ts';
import { storeVersion } from './feed/storeVersion.ts';
import { Revival, hasConversation, type ReviveSaved } from './revive.ts';
import { Conformance } from './conformance.ts';
import { Interruptions, interruptedOf, shortWhy } from './interruptions.ts';
import { localWindows } from './usage/local.ts';
import { UsageService } from './usage/service.ts';
import { fileContains } from './portable/extract.ts';
import { discover, forgetTranscript, conversationRoots } from './discovery.ts';
import { gateOf } from './readGate.ts';
import { written } from './uploadReferences.ts';
import { SearchReader } from './searchReader.ts';
import { StorageService } from './storage/service.ts';
import { storageFiles } from './storage/files.ts';
import { UploadAgeService } from './storage/uploadsAge.ts';
import { copyTranscript, removeCopiedTranscript } from './fork.ts';
import { holdState } from './stateLock.ts';

let config: Config;
try {
  config = loadConfig();
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
/** Whether something accepts connections there. */
const answers = (port: number, host: string) =>
  new Promise<boolean>((done) => {
    const s = connect({ port, host, timeout: 2000 });
    const say = (yes: boolean) => (s.destroy(), done(yes));
    s.once('connect', () => say(true)).once('error', () => say(false)).once('timeout', () => say(false));
  });
const PORT = Number(flag('port') ?? process.env.AH_PORT ?? config.port);
const HOST = String(flag('host') ?? process.env.AH_HOST ?? config.host);
// AH_DIST: serve another build of the page (the browser tests build their own, never touching dist/).
const DIST = process.env.AH_DIST ? resolve(process.env.AH_DIST) : fileURLToPath(new URL('../dist', import.meta.url));
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const UPLOAD_DIR = join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'ah', 'uploads');
const STATE_DIR = join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'ah');

// Invariant 1. No flag turns this off: exposure belongs to Tailscale, not to ah.
if (!LOOPBACK_BIND.has(HOST)) {
  console.error(`Refusing to listen on ${HOST}: ah only listens on loopback (127.0.0.1 or ::1).`);
  console.error('Reach it from other devices with `tailscale serve` — run `node bin/ah.js setup tailscale` once.');
  process.exit(1);
}

// An ah listening here already has this state: stop before any of it is touched. A second one that
// failed only once it came to listen had by then replaced the key the `ah` command signs in with
// (every session's was refused until the first restarted) and migrated the database under it.
if (PORT && (await answers(PORT, HOST))) {
  console.error(`Something is listening on ${HOST}:${PORT} already (an ah that's running?). Nothing was started or changed.`);
  process.exit(1);
}
// Nor one that listens somewhere else, or was started at the same moment (server/stateLock.ts).
const taken = await holdState(STATE_DIR);
if (taken) {
  console.error(taken);
  process.exit(1);
}

// The developer log (Settings → System → Developer): off unless turned on there.
devlog.init();
devlog.teeConsole();

let auth: Auth;
try {
  auth = new Auth(config.auth);
} catch (err) {
  // Fail closed: never start without the sign-in data we're supposed to enforce.
  console.error(`Can't read ah's auth state: ${(err as Error).message}`);
  process.exit(1);
}
// A host of another House (server/hosts, docs/spec/20-one-house.md)? Then it runs sessions for
// that hub, and has no peers, pairing or first-device code of its own.
let joined: Joined | null;
try {
  joined = readJoined(STATE_DIR);
} catch (err) {
  console.error(`Can't read what this machine joined: ${(err as Error).message}`);
  process.exit(1);
}
const hosts = new HostStore(getDb());
const hostLinks = new HostLinks(hosts);
/** What a request from this host's hub carries (hosts/execute.ts asks this ah's own routes): known to this process alone. */
const HUB_CALL = randomBytes(24).toString('base64url');
// What ah types for another session is signed with this host's key (server/envelope.ts).
setEnvelopeKey(auth.hostKey('ah-message'));
const core = new Core(config, viewers);
const knownProjects = new KnownProjects(getDb());
const knownSpaces = new KnownSpaces(getDb());
// Checkouts (server/checkouts, docs/spec/18-checkouts.md): automatic worktree isolation,
// atomic exclusive writer ownership, port/temp allocation, overlap & merge-tree checks, GC.
const unanswered = new Unanswered();
const CHECKOUT_TEMP_DIR = join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'ah', 'checkouts');
// What you've agreed to have run and copied in a new checkout of a project you trust.
const setups = new CheckoutSetups(getDb(), { trusted: (dir) => knownProjects.has(dir), another: (dir) => knownProjects.another(dir) });
const checkouts = new CheckoutsService(getDb(), {
  config: () => config.checkouts,
  tempRoot: CHECKOUT_TEMP_DIR,
  liveWindows: async () =>
    (await core.current()).windows.map((w) => ({
      uid: w.uid,
      id: w.id,
      name: w.name,
      title: w.title,
      agent: w.agent,
      status: w.status,
      cwd: expandHome(w.cwd),
    })),
  records: () =>
    core.registry.all().map((r) => ({
      id: r.id,
      title: r.title,
      harness: r.harness,
      harnessId: r.harnessId,
      cwd: expandHome(r.cwd),
      lifecycle: r.lifecycle,
      lastActivityAt: r.lastActivityAt,
      worktree: r.meta['ah.worktree'] as Worktree | undefined,
      ...setupIn(r.meta['ah.setup']),
    })),
  changed: () => void core.tick().catch(() => {}),
  quiet: () => unanswered.quiet(),
  setUp: (main, to) => setUpInto(setups, main, to),
  told: async (setups) => {
    core.registry.setMetaMany('ah.setup', new Map([...setups].map(([uid, setup]) => [uid, setup ?? undefined])));
    for (const uid of setups.keys()) if (core.registry.get(uid)) await core.registry.written(uid);
  },
});
// What every other context needs from sessions, written once (server/sessionGateway.ts).
const sessions = new SessionGateway(core, config, checkouts);
// Native app push: delivered beside Web Push; a sign-in that ends stops its alerts.
const apns = new Apns(config.apns);
// Without an Apple key of this host's own: sealed, through a relay, when one is set.
const relay = new PushRelay(apns.enabled ? null : config.pushRelay);
auth.onSessionEnd = (id, expired) => {
  apns.forgetSession(id);
  relay.forgetSession(id);
  // A browser's too. One whose sign-in ran out is told so, once: its alerts mustn't stop without a word.
  if (expired) core.push.tellStopped();
  else core.push.forgetSession(id);
};
auth.hasAlerts = (id) => apns.alerts(id) || relay.alerts(id);
// A lock screen's live progress ends as before; alerts go on.
auth.onAlertsOnly = (id) => apns.forgetActivities(id);
auth.onAlertsMoved = (from, to) => {
  apns.move(from, to);
  relay.move(from, to);
};
apns.mayAlert = relay.mayAlert = (id) => auth.mayAlert(id);
core.push.holds = (signIn) => !auth.enabled || (!!signIn && auth.stands(signIn));
// A sign-in left unused past its idle limit ends on its own; an app's with alerts on is kept for those.
auth.prune();
apns.retain(auth.sessionIds());
relay.retain(auth.sessionIds());
core.push.tellStopped();
setTimeout(() => core.push.tellStopped(), COME_BACK_MS + 1000).unref();
setInterval(() => (auth.prune(), core.push.tellStopped()), 3600_000).unref();
// Each agent CLI's current modes and efforts, and the host's hidden and added agents.
const harnesses = new Harnesses();
const drafts = new Drafts();
core.draftOf = (uid) => drafts.preview(uid);
const sidechat = new SideChatStore();
const voice = new VoiceService(sidechat);
const envStore = new EnvStore();
const terminals = new AttachedTerminals(core.registry, () => envStore.forLaunch());
const search = new SearchIndexer(getDb(), () => core.searchSources());
/** A conversation of this machine as text (latest 1000 entries): the reviewer's origin tool. */
async function transcriptHere(uid: string): Promise<Transcript | null> {
  const resolve = () => core.feedSource(uid);
  const [prompts, page] = await Promise.all([feedPrompts(resolve), feedPage(resolve, Infinity, 1000)]);
  if (!prompts || !page) return null;
  const text = (p: Part) => (p.type === 'text' || p.type === 'reasoning' ? p.text : p.type === 'tool_call' ? `${p.call.name} ${JSON.stringify(p.call.args).slice(0, 400)}` : p.type === 'tool_result' ? p.result.text.slice(0, 800) : '');
  return { prompts, entries: page.entries.map((e) => ({ role: e.from ? `${e.role} (not the human: from ${e.from.by === 'ah' ? 'Agent House' : isUnknown(e.from) ? 'a sender nobody can name' : namedSession(e.from.title, e.from.session)})` : e.role, at: e.at, text: e.parts.map(text).filter(Boolean).join('\n') })).filter((e) => e.text) };
}

// Stack review (docs/spec/12-review.md): sessions it can send findings to are the live
// windows plus ended conversations that resume.
const review = new ReviewService(getDb(), sidechat, {
  place: (root) => ({ project: projectOf(root).project, space: core.spaceOfDir(root) }),
  sessions: async () => {
    const windows = (await core.current()).windows;
    const live = new Set(windows.map((w) => w.uid));
    const out: SessionLite[] = windows.map((w) => ({ uid: w.uid, key: sidechat.chatKey(w.agent, w.harnessId, w.uid), title: w.title, agent: w.agent, status: w.status, cwd: expandHome(w.cwd), branch: w.branch, live: true, turnSince: w.turnSince ?? null, startedAt: core.registry.get(w.uid)?.createdAt ?? w.createdAt }));
    for (const r of core.registry.all()) {
      if (live.has(r.id) || !r.harnessId || r.harness === 'shell') continue;
      out.push({ uid: r.id, key: conversationKey(r.harness, r.harnessId, r.id), title: r.title || r.harness, agent: r.harness, status: 'ended', cwd: expandHome(r.cwd), branch: null, live: false, startedAt: r.createdAt });
    }
    // Those on other machines: their folders aren't here, so they're known by what their checkouts are clones of.
    const far = new Map((await core.published()).windows.filter((w) => w.host).map((w) => [w.uid, w]));
    for (const r of core.registry.everywhere()) {
      // A shell there is never sent to: what a review sends, a session can ask for.
      if (core.registry.isLocal(r) || r.harness === 'shell') continue;
      const w = far.get(r.id);
      if (!w && !r.harnessId) continue;
      const harnessId = w?.harnessId ?? r.harnessId;
      out.push({ uid: r.id, key: sidechat.chatKey(w?.agent ?? r.harness, harnessId ?? null, r.id), title: w?.title || r.title || r.harness, agent: w?.agent ?? r.harness, status: w?.status ?? 'ended', cwd: '', remotes: () => elsewhere.githubNames(r.id), branch: w?.branch ?? null, live: !!w, turnSince: w?.turnSince ?? null, startedAt: r.createdAt });
    }
    return out;
  },
  send: (uid, text, id, by) => sessions.sendAs(uid, text, id, by),
  maySend: (uid, by) => void core.assertControl(sessionOf(by), uid, 'send'),
  turnFor: (uid, id) => core.turnFor(uid, id),
  messageAt: (uid, id) => core.messageAt(uid, id),
  alert: (p) => core.push.alert(p),
  changed: () => sessions.changed(),
  readPlan: async (path) => readTextFile(await safePath(expandHome(path))),
  launch: async ({ preset, root, label, fromRef, by }) => {
    const uid = core.registry.freshId();
    const out = await sessions.startAgent({ preset, cwd: root, name: label, uid, meta: await startedUnder(sessionOf(by), { uid, preset, cwd: root }), worktree: { fromRef } });
    const wt = out.worktree!;
    await core.tick();
    return { uid: out.uid, key: sidechat.chatKey(out.preset.id, null, out.uid), title: label, agent: out.preset.id, status: 'idle', cwd: wt.path, branch: wt.branch, live: true };
  },
  // The reviewer's origin tool: the session's own transcript, as text (latest 1000 entries).
  transcript: async (uid) => {
    const rec = core.registry.get(uid);
    return rec && !core.registry.isLocal(rec) ? elsewhere.transcript(uid) : transcriptHere(uid);
  },
  roots: async () => {
    const dirs = new Set<string>();
    const listed = await spaces.list().catch(() => ({ spaces: [] }));
    for (const sp of listed.spaces) {
      for (const p of sp.projects ?? []) dirs.add(expandHome(p));
    }
    for (const root of config.projectRoots) {
      const base = expandHome(root);
      if (existsSync(join(base, '.git'))) dirs.add(base);
      const entries = await readdir(base, { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        if (!e.isDirectory() || e.name.startsWith('.')) continue;
        const p = join(base, e.name);
        if (existsSync(join(p, '.git'))) dirs.add(p);
      }
    }
    return [...dirs];
  },
});

// Portable conversations (server/portable): continuing a conversation in another agent,
// with its lineage. Sessions start only from configured agents, through core.launch.
const portable = new PortableService(new PortableStore(getDb()), {
  host: hostName,
  presets: () => core.presets(),
  available: (id) => core.presetAvailable(id),
  resolve: (ref) => sessions.resolveConversation(ref),
  transcripts: () => discover(1000),
  record: (uid) => core.registry.get(uid),
  freshUid: () => core.registry.freshId(),
  launch: async (o) => {
    const out = await sessions.startAgent({ preset: o.preset, selection: o.sel, resume: o.resume, cwd: o.cwd, session: o.session, name: o.name, uid: o.uid, meta: { ...o.meta, ...(await startedUnder(sessionOf(o.by), { uid: o.uid, preset: o.preset, cwd: o.cwd, ...o.sel })) }, worktree: false });
    return { uid: out.uid, windowId: out.windowId };
  },
  send: (uid, text, id, by) => sessions.sendAs(uid, text, id, by, null),
  transcriptHas: async (uid, needle, from) => {
    const rec = core.registry.get(uid);
    const found = rec?.harnessId ? await sessions.findTranscript(rec.harness, rec.harnessId) : null;
    return found ? fileContains(found.file, needle, from) : false;
  },
  copyTranscript: async (harness, file, cwd, upto) => {
    const out = await copyTranscript(harness, file, cwd, upto);
    await usage.copied(out.file).catch(() => {});
    return out;
  },
  removeCopy: (file) => removeCopiedTranscript(file),
  worktree: async (cwd, name, fromRef) => {
    const wt = await createWorktree(cwd, name, fromRef);
    return { ...wt, cwd: await sameFolderIn(wt.path, cwd) };
  },
  checkLaunch: async (id, sel) => void (await sessions.checkLaunch(id, sel)),
  fork: async (ref, o) => {
    const out = await core.fork(ref, { name: o.name, model: o.model, effort: o.effort, mode: o.mode, owner: o.owner, uid: o.uid, house: o.house, by: o.by });
    return { uid: out.uid, harnessId: out.harnessId };
  },
  isDir: (p) => leftoverSettled(p).then(() => sessions.isDir(p)),
  fallbackCwd: (cwd, uid) => sessions.fallbackCwd(cwd, uid),
  recreateWorktree: (repoRoot, targetPath, branch, cwd) => sessions.recreateWorktree(repoRoot, targetPath, branch, cwd),
  uploadDirs: () => [UPLOAD_DIR],
  usingUploads: () => keepUploads(UPLOAD_DIR),
  changed: () => sessions.changed(),
});
core.afterTick.add(() => portable.reconcile());

/** What was said in a session of this machine after that byte of its transcript. */
async function saidHere(uid: string, from: number, own?: OwnAsk) {
  const t = await sessions.transcriptOf(uid);
  if (!own) return t && readAfter(t.file, t.adapter, from);
  // Before it's looked for: what's found is never taken for less than was known.
  const went = core.messageWent(uid, own.id);
  const unread = { size: 0, user: [], replies: [], own: null, went };
  const rec = core.registry.get(uid);
  const adapter = t?.adapter ?? core.presets().find((p) => p.id === rec?.harness)?.feed;
  if (!adapter || !rec?.harnessId) return unread;
  const place = core.messagePlace(uid, own.id);
  // A new session's file is found seconds late: by then it may have gone on in another conversation.
  const into = place === 'typed' ? await core.messageInto(uid, own.id) : null;
  // A cleared conversation has no file until its next message.
  const file = t?.file ?? (place && typeof place === 'object' && basename(place.file).includes(rec.harnessId) ? place.file : null);
  // Asked first: an agent that's gone by now has written all it will.
  const gone = await core.agentGoneFrom(uid);
  const said = (await ownAfter(file, adapter, into?.size ?? from, own, place, into && into.conversation !== rec.harnessId ? into : null, into?.at)) ?? unread;
  return { ...said, went, ...(gone ? { gone } : {}) };
}

/** Whether an agent can be started so; on another host of the House, by what that host says it has. */
async function checkJobLaunch(preset: string, sel: { model?: string; effort?: string; mode?: string }, hostId?: string): Promise<{ dangerous: boolean }> {
  if (!hostId || hostId === core.registry.hostId) return sessions.checkLaunch(preset, sel);
  const host = hosts.get(hostId);
  if (!host || host.revokedAt) throw new HttpError(404, 'no such host', 'host_not_found');
  if (preset === 'shell') throw new HttpError(400, 'a job starts an agent', 'invalid_launch');
  if (!hostLinks.view(host).agents?.includes(preset)) throw new HttpError(400, `${host.name} has no agent called ${preset}`, 'agent_unavailable');
  const offers = host.info?.presets;
  const no = lacking({ name: host.name, agents: host.info?.agents ?? [], presets: offers }, { preset, ...sel }, (await core.current()).presets);
  if (no) throw new HttpError(400, no, 'not_on_host');
  return { dangerous: asksNothing(sel.mode, offers?.find((p) => p.id === preset) ?? core.presets().find((p) => p.id === preset)) };
}

/** The session whose own words these are: what it may reach is checked. */
const sessionOf = (by: Says): string | null => (typeof by === 'string' || by.by === 'ah' || isUnknown(by) ? null : by.session);

/**
 * What a session may start, and under whom, by whatever way it asks (a job, a review, a continuation):
 * as `POST /api/windows` has it. Its supervision and Space, for the new one's record.
 */
async function startedUnder(actor: string | null, o: { uid: string; preset: string; cwd: string; there?: string | null; model?: string; effort?: string; mode?: string }): Promise<Record<string, unknown>> {
  if (!actor) return {};
  if (o.preset === 'shell') core.assertShellAt(actor, o.there ?? core.registry.hostId);
  if ((await checkJobLaunch(o.preset, { model: o.model, effort: o.effort, mode: o.mode }, o.there ?? undefined)).dangerous) throw new HttpError(403, 'only the human user may launch a session in a dangerous/bypass permission mode', 'upward_control_denied');
  // Another machine's folder says nothing about the projects here.
  const sup = resolveSpawnSupervision({ actorUid: actor, targetUid: o.uid, requested: null, graph: core.supervisionGraph(), targetSpace: o.there ? null : core.spaceOfDir(o.cwd) });
  return { ...(sup ? { 'ah.supervision': sup } : {}), ...(sup?.space ? { 'ah.space': sup.space } : {}) };
}

/** Whether what a session raises for you waits for its supervisor first, as a prompt it's at would. */
function alertsMuted(uid: string, since: number): boolean {
  const supervision = supervisionOf(core.registry.get(uid)?.meta);
  const up = supervision?.managedBy ? core.registry.get(supervision.managedBy) : undefined;
  const liveUids = new Set(up && (up.lifecycle === 'live' || up.lifecycle === 'starting') ? [up.id] : []);
  return shouldMuteAlert({ supervision, event: 'waiting', liveUids, waitingSince: since, now: Date.now() / 1000 });
}

/** What every session is called in the lists, as of the last pass: its conversation's title, when its window's name says nothing. */
let titles = new Map<string, string>();
const titleOf = (uid: string) => titles.get(uid);
/** Its title where it says who something is from. */
const senderTitle = (uid: string): string => titleAmong(titleOf(uid) || core.registry.get(uid)?.title || '', uid, titles);

/** Ended for good: not cut off (it comes back), not being started again, moved, or going on in another window. */
function sessionOver(uid: string): boolean {
  const rec = core.registry.get(uid);
  if (!rec) return true;
  if (rec.lifecycle !== 'ended' || core.isRelaunching(uid) || core.moving(uid) || interruptedOf(rec)) return false;
  return !rec.harnessId || !core.registry.everywhere().some((r) => r.id !== uid && r.harness === rec.harness && r.harnessId === rec.harnessId && (r.lifecycle === 'live' || r.lifecycle === 'starting'));
}

/** A session's supervisor hears, as that session's mail, of what it raised with you. */
async function tellSupervisor(uid: string, subject: string, body: string, wake = true): Promise<void> {
  const to = supervisionOf(core.registry.get(uid)?.meta)?.managedBy;
  if (!to) return;
  try {
    const msg = await mailbox.send({ fromUid: uid, toUid: to, kind: 'message', subject, body });
    if (wake && (await core.windowAnywhere(to))) await wakeWithMail(to, body, uid, { kind: 'mail', session: uid, mail: msg.id, subject });
  } catch (err) {
    console.warn(`telling ${to} what ${uid} raised:`, (err as Error).message);
  }
}

/** Never typed into a session that waits on a prompt, nor into a shell, which would run it: the mail is in its inbox all the same. */
async function wakeWithMail(uid: string, text: string, actor: string | null, from: Sender): Promise<void> {
  if (core.registry.get(uid)?.harness === 'shell' || (await core.windowAnywhere(uid))?.status === 'waiting') return;
  await core.send(uid, text, true, undefined, { by: from, actorUid: actor });
}

// Scheduled and conditional work (server/jobs): runs from the core tick, launches only
// configured agents through core.launch, speaks through core.send (queue ids = run ids).
const scheduler = new Scheduler(getDb(), {
  // A job keeps its saved worktree choice; none means in place (never a branch per run).
  launch: async (o) => {
    const there = o.hostId && o.hostId !== core.registry.hostId ? o.hostId : null;
    const cwd = there ? o.cwd : await resolveDir(o.cwd);
    const jobActor = jobSession(o.createdBy);
    const meta = { ...o.meta, ...(await startedUnder(jobActor, { ...o, cwd, there })) };
    if (there) {
      const body = { preset: o.preset, cwd, label: o.name, worktree: o.worktree === true, ...(o.model ? { model: o.model } : {}), ...(o.effort ? { effort: o.effort } : {}), ...(o.mode ? { mode: o.mode } : {}) };
      // The run is the request: asked again, it says what became of it and never starts it twice
      // (even if the job was changed meanwhile, which is for its next run).
      await elsewhere.start({ log: () => {}, hostId: there, requestId: o.id, uid: o.uid, fingerprint: `run:${o.id}`, actor: jobActor, body, meta: () => ({ 'ah.order': core.nextOrder(), 'ah.space': '', ...meta }) });
    } else await sessions.startAgent({ preset: o.preset, selection: { model: o.model, effort: o.effort, mode: o.mode }, cwd, name: o.name, uid: o.uid, meta, worktree: o.worktree ? {} : false });
    // One another session scheduled is that session's word, as its `session_spawn` prompt is.
    await sessions.sendAs(o.uid, o.prompt, o.id, o.by, null);
  },
  send: async (target, text, id, actor, by) => {
    // A run counts on it from here: queued for good, or asked again under the same id.
    const out = await sessions.sendAs(target, text, id, by, actor);
    return { outcome: out.outcome, uid: target };
  },
  resolveTarget: async (ref) => sessions.uidOf(ref),
  checkLaunch: (id, sel, hostId) => checkJobLaunch(id, sel, hostId),
  self: () => core.registry.hostId,
  away: (uid) => {
    const rec = core.registry.get(uid);
    return !!rec && !core.registry.isLocal(rec);
  },
  record: (uid) => core.registry.get(uid),
  freshUid: () => core.registry.freshId(),
  queueIds: (uid) => sessions.queueIds(uid),
  waits: (uid, id) => core.messageWaits(uid, id),
  went: (uid, id) => core.messageWent(uid, id),
  unqueue: (uid, id) => {
    if (!sessions.queueIds(uid).includes(id)) return false;
    void core.clearQueue(uid, id).catch((err) => console.warn(`taking a notice back from ${uid}'s queue:`, (err as Error).message));
    return true;
  },
  unqueueThere: async (uid, id) => void (await elsewhere.ask(uid, 'queue.clear', {}, [id])),
  readTranscript: async (uid, from, own) => {
    const rec = core.registry.get(uid);
    return rec && !core.registry.isLocal(rec) ? elsewhere.said(uid, from, own) : saidHere(uid, from, own);
  },
  agentGone: (w) => core.agentGone(w),
  inputBox: async (uid) => {
    const w = (await core.current()).windows.find((x) => x.uid === uid);
    // One that holds messages may hold the very one that's asked about: nobody can tell.
    return w && !(await t.holding(w.id)) ? core.inputBox(w.id) : null;
  },
  alert: (p) => core.push.alert(p),
  muted: alertsMuted,
  titleOf: senderTitle,
  over: sessionOver,
  asked: (uid, q) => void tellSupervisor(uid, `Asked the user: ${q.title}`.slice(0, 200), [`I asked the user (question ${q.runId}): ${q.title}`, q.options?.length ? `Options: ${q.options.join(' | ')}` : '', q.body.length > 600 ? `${q.body.slice(0, 600)}…` : q.body, 'It is theirs to answer; I carry on with what does not depend on it.'].filter(Boolean).join('\n')),
  changed: () => sessions.changed(),
  limits: () => config.jobs,
  capacity: (harness) => usage.knownLimit(harness),
  harnessOf: (uid) => core.registry.get(uid)?.harness ?? null,
  // Wherever it ran: one that ended elsewhere ended.
  records: () => core.registry.everywhere(),
  hasTranscript: (uid) => {
    const h = core.registry.get(uid)?.harness;
    return !!h && !!core.presets().find((p) => p.id === h)?.feed;
  },
  overlaps: async () => {
    const view = await checkouts.list();
    const seen = new Set<string>();
    const out: Array<{ repoRoot: string; repoName: string; key: string; sessions: string[]; files: string[] }> = [];
    for (const c of view.checkouts) {
      for (const o of c.overlaps) {
        const pair = [c.id, o.checkoutId].sort().join(':');
        if (seen.has(pair)) continue;
        seen.add(pair);
        const sessions = [c.owner?.uid, o.ownerUid].filter((x): x is string => !!x);
        out.push({ repoRoot: c.repoRoot, repoName: c.repoName, key: pair, sessions, files: o.files });
      }
    }
    return out;
  },
  spaceOf: (uid) => core.spaceOf(uid),
  managedByOf: (uid) => supervisionOf(core.registry.get(uid)?.meta as Record<string, unknown>)?.managedBy ?? null,
  roleOf: (uid) => supervisionOf(core.registry.get(uid)?.meta as Record<string, unknown>)?.role ?? null,
});

// Cross-session asynchronous mailbox & durable task ledger (server/fleet).
let fleetRevision = 0;
const bumpFleet = () => {
  fleetRevision++;
  sessions.changed();
};
const mailbox = new MailboxStore(getDb(), bumpFleet);
const storedSettings = new SharedSettings(getDb());
const fleetTasks = new TaskStore(getDb(), bumpFleet);
const launches = new Launches(getDb(), fleetTasks);

// What agents want you to know (server/notices). Its supervisor has it as mail, and is woken only for what's worth your attention.
const notices = new NoticesStore(getDb(), {
  session: (uid) => {
    const rec = core.registry.get(uid);
    return rec ? { title: senderTitle(uid), agent: rec.harness ?? null } : null;
  },
  muted: alertsMuted,
  alert: (a) => core.push.alert(a),
  told: (uid, n) => void tellSupervisor(uid, `Told the user: ${n.text.split('\n')[0]}`.slice(0, 200), `I told the user (${n.level}): ${n.text}`, n.level === 'attention'),
  changed: () => sessions.changed(),
});

// Scratchpads (server/notes): notes the devices write, offline or not, and meet here.
// Handed to an agent through core.send like a typed message (queue ids = hand-off ids).
const notes = new NotesStore(getDb(), () => sessions.changed());
// Spaces (server/spaces): where sessions belong, and plain ones in the Spaces folder.
const spacesStateDir = join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'ah', 'spaces');
const spaces = new SpacesService({
  root: expandHome(config.spaces.root),
  stateFile: join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'ah', 'spaces.json'),
  fs: {
    ...nodeSpaceFs,
    write: async (path, text) => {
      const over = gateOf(defaultDbPath()).trackWrite([text]);
      try { return await nodeSpaceFs.write(path, text); } finally { over(); }
    },
    saveJson: async (path, value) => {
      const over = gateOf(defaultDbPath()).trackWrite([value]);
      try { return await nodeSpaceFs.saveJson(path, value); } finally { over(); }
    },
  },
  current: async () => {
    const s = await core.published();
    return {
      // Each in the Space it's in (Core placed it: its own choice, else its project's Space).
      // (One on another host is only where it was put: its folder isn't one of these.)
      live: s.windows.map((w) => ({ space: w.space ?? null, projectPath: w.host ? null : w.projectPath, at: w.activity })),
      history: s.history.map((h) => ({ space: h.space ?? null, projectPath: h.cwd && !h.host ? projectOf(expandHome(h.cwd)).projectPath : null, at: h.at })),
    };
  },
  isRepo: (path) => !!repoInfo(path),
  projectOf: (path) => projectOf(path).projectPath,
  shortPath,
  expandHome,
  refresh: async () => {
    await core.tick();
  },
  refsIn: (name) => core.historyRefs(name),
  forgetTrust: async (id) => {
    await external.forgetSpace(id);
    await knownSpaces.forget(id);
  },
  notesIn: async (spaceAbsPath, spaceNameIn, roots) => {
    const pathSet = new Set<string>();
    if (spaceAbsPath) pathSet.add(spaceAbsPath.replace(/\/+$/, ''));
    for (const r of roots ?? []) if (r) pathSet.add(r.replace(/\/+$/, ''));
    const wantName = spaceNameIn?.toLowerCase() ?? null;
    if (!pathSet.size && !wantName) return [];
    const host = hostName();
    const { notes: listed } = await notes.list(0);
    return listed
      .filter((n) => {
        if (n.deleted) return false;
        if (n.project?.host && n.project.host !== host) return false;
        if (n.project?.path) {
          const abs = expandHome(n.project.path).replace(/\/+$/, '');
          if (pathSet.has(abs)) return true;
          if (wantName && projectOf(abs).project.toLowerCase() === wantName) return true;
        }
        return false;
      })
      .map((n) => ({ id: n.id, title: n.title || '(untitled)', updatedAt: n.updatedAt }));
  },
});
const handoffs = new Handoffs(getDb(), {
  send: async (target, text, id, by) => {
    // "Queued" only once the queue is on disk (Core.send): one that couldn't be saved may still arrive.
    const out = await core.send(target, text, true, undefined, { id, by }).catch((err) => {
      throw err?.code === 'launch_uncertain' ? new MaybeArrived((err as Error).message) : err;
    });
    return { outcome: out.outcome, resumed: out.resumed, queueId: out.queueId };
  },
  resolve: async (ref) => sessions.uidOf(ref),
  queueIds: (uid) => sessions.queueIds(uid),
});

// Sessions cut off by a tmux server stop, a host restart or a closed window
// (server/interruptions): noticed, said where you'll see it, restored in one step.
const interruptions = new Interruptions({
  record: (uid) => core.registry.get(uid),
  records: () => core.registry.all(),
  setMeta: (uid, key, value) => core.registry.setMeta(uid, key, value),
  server: () => t.serverSeen(),
  file: join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'ah', 'tmux-server.json'),
  queue: { items: (uid) => core.queue(uid), first: (uid, item) => core.queueFirst(uid, item), clear: (uid, id) => core.clearQueue(uid, id) },
  resume: (uid, stillWanted) => core.resume(uid, { stillWanted }),
  transcript: (uid) => sessions.transcriptOf(uid),
  settle: (uid, why) => recovery.settle(uid, why),
  alert: (p) => core.push.alert(p),
  changed: () => sessions.changed(),
  noticed: (incident) => revival.noticed(incident),
  reviving: (incident) => revival.reviving(incident),
  keepHours: () => config.interruptions.keepHours,
});
// The server the last ah saw: if its socket went while ah was down, it's asked back, not replaced.
t.rememberServer(interruptions.lastServer());
// An agent CLI's new version is run through the conformance suite, and a failure is an alert
// (server/conformance.ts, conformance/run.mjs).
const conformanceDir = join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'ah', 'conformance');
const conformance = new Conformance({
  file: join(conformanceDir, 'versions.json'),
  reports: conformanceDir,
  config: () => config.conformance,
  alert: (p) => core.push.alert({ url: '/', ...p }),
});
core.onAgentVersions = (v) => conformance.versions(v);

// …and brought back by themselves after a tmux stop or a host restart (server/revive.ts).
const reviveFile = join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'ah', 'revive.json');
const revival = new Revival({
  config: () => config.interruptions,
  list: () => interruptions.list(),
  restore: (uid, incident) => interruptions.restore(uid, { by: 'ah', incident }),
  hasConversation: async (uid) => {
    const r = core.registry.get(uid);
    if (!r) return false;
    const feed = !!core.presets().find((p) => p.id === r.harness)?.feed;
    return hasConversation({ feed, found: !!(await sessions.transcriptOf(uid)), createdAt: r.createdAt, now: Math.floor(Date.now() / 1000) });
  },
  tmux: async () => {
    const how = await t.bringServerBack();
    // The server its sessions ran in answers again (its socket was made anew): a look now finds
    // them running, so none is brought back beside itself.
    if (how === 'reconnected') await core.tick().catch(() => {});
    return how !== 'failed';
  },
  // Up and staying up: its agent seen (or something other than the shell running) a few seconds
  // running. Still at the shell after half a minute, it didn't start.
  started: async (uid) => {
    // null: its window isn't in the state yet (or is gone): can't tell.
    const running = async () => {
      const w = (await core.current()).windows.find((x) => x.uid === uid);
      return w ? !!w.agent || !shellPromptCommand(basename(w.command)) : null;
    };
    for (let i = 0, up = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      up = (await running()) ? up + 1 : 0;
      if (up >= 3) return true;
    }
    return (await running()) !== false;
  },
  notStarted: async (s, windowId, error) => {
    // Its window was ah's own, just made: it goes, and the session is interrupted again.
    await t.killWindow(windowId).catch(() => {});
    await core.tick().catch(() => {});
    interruptions.notStarted(s.uid, s, error);
  },
  failed: (uid, error) => interruptions.failed(uid, error),
  alert: (p) => core.push.alert(p),
  changed: () => sessions.changed(),
  store: {
    load: () => {
      try {
        return JSON.parse(readFileSync(reviveFile, 'utf8')) as Partial<ReviveSaved>;
      } catch {
        return null;
      }
    },
    save: (st) => {
      mkdirSync(dirname(reviveFile), { recursive: true });
      writeFileSync(reviveFile + '.tmp', JSON.stringify(st));
      renameSync(reviveFile + '.tmp', reviveFile);
    },
  },
});
apns.goneAs = (uid) => {
  const r = core.registry.get(uid);
  const i = r ? interruptedOf(r) : null;
  return i ? { phase: 'interrupted', detail: shortWhy(i) } : null;
};

// Keeping agents going through temporary failures (server/recovery): evidence from
// transcripts, screens and sessions that died mid-turn; actions only when it's on.
const recovery = new RecoveryEngine(getDb(), {
  config: () => config.recovery,
  record: (uid) => core.registry.get(uid),
  here: (r) => core.registry.isLocal(r),
  keepGoing: (uid) => core.registry.setMeta(uid, 'ah.recovery.auto', true),
  transcript: (uid) => sessions.transcriptOf(uid),
  readLines: (file, from) => linesAfter(file, from),
  entries: async (file, adapter) => (await DOC_ADAPTERS[adapter]?.(file)) ?? null,
  version: storeVersion,
  fresh: async (file, seconds) => {
    const s = await stat(file).catch(() => null);
    return !!s && Date.now() - s.mtimeMs < seconds * 1000;
  },
  // An interrupted session (server/interruptions) comes back through its restore: told first
  // what happened (under the attempt's id), its queued prompts after.
  // One that wasn't in the middle of anything has nothing to be told of that: it's told to go on.
  send: async (uid, text, id) =>
    interruptions.pending(uid) && (await interruptions.restore(uid, { id, by: 'recovery' })).noted ? { outcome: 'queued' } : sessions.sendAs(uid, text, id, ahSays(uid, { kind: 'event', event: 'continue' })),
  resume: async (uid) => void (interruptions.pending(uid) ? await interruptions.restore(uid, { by: 'recovery' }) : await core.resume(uid)),
  keepModel: (uid) => core.keepModel(uid),
  restartInPlace: (uid) =>
    core.resume(uid, { inPlace: true, alone: true }).then((out) => out.resumed).catch((err) => {
      if (err instanceof CoreError && err.code === 'window_not_free') return err.message;
      throw err;
    }),
  queueIds: (uid) => sessions.queueIds(uid),
  alert: (p) => core.push.alert(p),
  changed: () => sessions.changed(),
});

// Usage (server/usage): tokens from the agents' own transcripts, limits they reported.
const usage = new UsageService(getDb(), {
  host: hostName,
  transcripts: async () => (await discover()).map((x) => ({ harness: x.harness, harnessId: x.harnessId, file: x.file, updatedAt: x.updatedAt })),
  uidOf: (harness, harnessId) => core.registry.all().find((r) => r.harness === harness && r.harnessId === harnessId)?.id ?? null,
  config: () => config.usage,
  localWindows: () => localWindows(),
  liveLimits: () => {
    const out: Array<{ harness: string; uid: string; resetsAt: number | null; source: 'screen' | 'transcript'; text: string }> = [];
    for (const r of recovery.listNow()) if (r.reason === 'rate_limit' && r.harness) out.push({ harness: r.harness, uid: r.uid, resetsAt: r.resetsAt, source: r.source === 'screen' ? 'screen' : 'transcript', text: r.evidence });
    return out;
  },
});
core.afterTick.add(() => interruptions.tick());
// What an ah restart cut short of bringing sessions back, after its first look (server/revive.ts).
let reviveStarted = false;
core.afterTick.add(() => {
  if (reviveStarted) return;
  reviveStarted = true;
  revival.start();
});
// The tmux server gone while ah runs: one again within seconds, the unit's (server/tmux.ts),
// whether or not any session was cut off with it.
let reviving: Promise<unknown> | null = null;
let triedAt = 0;
core.afterTick.add(() => {
  // At most every 5 s: a server that won't come back isn't asked for on every pass.
  if (!t.serverSeen().gone || reviving || Date.now() - triedAt < 5000) return;
  triedAt = Date.now();
  reviving = t
    .bringServerBack()
    .then((how) => {
      if (how === 'up') return;
      console.warn(`tmux: the server was gone; ${how === 'failed' ? 'no new one could be started' : how === 'reconnected' ? 'it was still running, its socket made again' : `a new one is up (${how === 'unit' ? 'its unit started it' : 'ah started it'})`}`);
    })
    .catch(() => {})
    .finally(() => (reviving = null));
});
core.afterTick.add((state) => recovery.tick(state.windows));
// A Chief running when ah starts kept the wake subscriptions an older ah made it (they're made
// when a Chief starts, resumes or is promoted): brought up to date once, on the first look.
let chiefsChecked = false;
core.afterTick.add((state) => {
  if (chiefsChecked) return;
  chiefsChecked = true;
  const graph = core.supervisionGraph();
  for (const w of state.windows) {
    const sup = graph.get(w.uid);
    if (sup?.role === 'chief') void ensureChiefSubscriptions({ uid: w.uid, space: sup.space ?? core.spaceOf(w.uid) }).catch((err) => console.warn(`chief subscriptions for ${w.uid}: ${(err as Error).message}`));
  }
});
// Sessions on this House's other hosts too: a Chief here hears of a worker there.
core.afterTick.add((state) => void (titles = new Map([...state.windows, ...elsewhere.views().windows].map((w) => [w.uid, w.title]))));
core.afterTick.add((state) => scheduler.tick([...state.windows, ...elsewhere.views().windows]));
// What a muted session raised, told once its supervisor has had its time with it (server/heldAlerts.ts).
const heldAlerts = new HeldAlerts({ sources: [() => scheduler.heldAlerts(), () => notices.heldAlerts()], muted: alertsMuted, alert: (a) => core.push.alert(a) });
core.afterTick.add(() => void heldAlerts.pass().catch((err) => console.error('held alerts:', err)));
core.afterTick.add(() => checkouts.tick());

// Moving stopped sessions between hosts (server/migrate): the source pushes to a peer with
// the token that peer issued it; the destination restores into its own stores.
const migrations = new MigrationService(getDb(), {
  host: () => joined?.name || hostName(),
  home: () => homedir(),
  stateDir: STATE_DIR,
  uploadsDir: UPLOAD_DIR,
  limits: () => config.uploads,
  peer: (name) => peers.get(name),
  resolve: (ref) => sessions.resolveConversation(ref),
  record: (uid) => core.registry.get(uid),
  restoreRecord: (r) => core.registry.restore(r),
  removeRecord: (uid) => core.registry.remove(uid),
  setMeta: (uid, k, v) => core.registry.setMeta(uid, k, v),
  freshUid: () => core.registry.freshId(),
  presets: () => core.presets(),
  available: (id) => core.presetAvailable(id),
  keepDoc: (ref) => portable.keep(ref),
  portable: portable.store,
  envNames: async () => (await envStore.list()).vars.map((v) => v.name),
  findTranscript: (harness, harnessId) => sessions.findTranscript(harness, harnessId, { fresh: true }),
  isLive: (uid) => !!core.registry.get(uid) && (core.registry.get(uid)!.lifecycle === 'live' || core.registry.get(uid)!.lifecycle === 'starting'),
  rules: () => config.migration.pathMap,
  copied: (file) => void usage.copied(file).catch(() => {}),
  gone: forgetTranscript,
  roots: () => [...new Set((joined ? joined.roots : [...config.projectRoots, ...config.files.roots]).map(expandHome))],
  changed: () => sessions.changed(),
  shown: () => core.tick(),
});
const gate = new Gate();

// Browser previews (server/preview.ts): a session's dev server behind ah's own
// sign-in, each on a port of its own. Tests and setups without Tailscale skip
// publishing (AH_PREVIEW_PUBLISH=0); the loopback port still works locally.
const ahPort = () => (server?.address() as AddressInfo | null)?.port ?? PORT;
const isPreviewPort = (p: number) => p === ahPort() || (p >= config.preview.ports[0] && p <= config.preview.ports[1]);
/** What a session's processes listen on, on this machine; null when it isn't running here. */
const listensOn = afresh(async (uid) => {
  const pids = await core.sessionPids(uid);
  return pids && (await listeners(pids)).filter((l) => !isPreviewPort(l.port));
});
const previews = new Previews({
  at: (uid) => {
    const rec = core.registry.get(uid);
    const away = !!rec && !core.registry.isLocal(rec);
    return {
      host: rec?.hostId ?? '',
      away,
      reach: async (port) => {
        if (away) return elsewhere.reach(uid, port);
        const own = (await listensOn(uid))?.find((l) => l.port === port);
        // One you typed may be something else's here (a container's).
        return dial(port, own?.at ?? ['127.0.0.1', '::1']);
      },
    };
  },
  authorize: (req) => {
    const verdict = gate.check(req);
    if (!verdict.ok) return { status: verdict.status, reason: verdict.reason };
    return auth.identify(req) ? null : { status: 401, reason: 'sign in required' };
  },
  track: (req, conn) => {
    const caller = auth.identify(req);
    if (caller) return auth.track(caller, conn);
    conn.close();
    return () => {};
  },
  frameAncestors: () => [...(gate.tailnet ? [`https://${gate.tailnet.dnsName}`] : []), `http://localhost:${ahPort()}`, `http://127.0.0.1:${ahPort()}`],
  publish: process.env.AH_PREVIEW_PUBLISH === '0' ? null : { add: (p) => (gate.tailnet ? tailscalePublish.add(p) : Promise.reject(new Error('no tailnet'))), remove: tailscalePublish.remove },
  range: config.preview.ports,
});

/** Keeps previews in step with sessions: back after a restart or a resume, gone with the session. */
async function syncPreviews() {
  const running = new Set(previews.list().map((p) => p.uid));
  for (const rec of core.registry.everywhere()) {
    const want = (rec.meta['ah.preview'] as { target?: number } | undefined)?.target;
    if (!running.has(rec.id) && !want) continue;
    // One elsewhere stays while its host is away: it's back with it.
    const there = !core.registry.isLocal(rec);
    const live = there ? rec.lifecycle === 'live' : await core.sessionPids(rec.id);
    if (want && live && !running.has(rec.id)) await previews.start(rec.id, want).catch((err) => console.warn(`preview for ${rec.id}: ${(err as Error).message}`));
    if (running.has(rec.id) && !live) await previews.stop(rec.id);
    running.delete(rec.id);
  }
  // Gone under another name (relaunched there), or forgotten.
  for (const uid of running) await previews.stop(uid);
}
async function ensureChiefSubscriptions({ uid, space }: { uid: string; space: string | null }) {
  const owner = `system:chief:${uid}`;
  const existing = (await scheduler.list()).filter((j) => j.createdBy === owner && ['scheduled', 'waiting', 'paused'].includes(j.state));
  // Verify exact expected triggers (scope, excludeRoles: ['chief'], managedBy on idle) so upgrades
  // from older subscriptions cleanly replace stale triggers that could cause Chief-to-Chief loops,
  // and ones from before events said whom they're about (`about`) are made again.
  const wantSpace = space ?? null;
  const hasWaiting = existing.some(
    (j) =>
      j.trigger.kind === 'session' &&
      j.trigger.on === 'waiting' &&
      j.action.kind === 'send' &&
      !!j.action.about &&
      (j.trigger.space ?? null) === wantSpace &&
      j.trigger.managedBy === uid &&
      j.policy.waitIfBusy === true &&
      Array.isArray(j.trigger.excludeRoles) &&
      j.trigger.excludeRoles.includes('chief'),
  );
  const hasIdle = existing.some(
    (j) =>
      j.trigger.kind === 'session' &&
      j.trigger.on === 'idle' &&
      j.action.kind === 'send' &&
      !!j.action.about &&
      (j.trigger.space ?? null) === wantSpace &&
      j.trigger.managedBy === uid &&
      j.policy.waitIfBusy === true &&
      Array.isArray(j.trigger.excludeRoles) &&
      j.trigger.excludeRoles.includes('chief'),
  );
  if (existing.length === 2 && hasWaiting && hasIdle) return;
  if (existing.length) await scheduler.cancelByOwner(owner);
  const scopeLabel = space ? ` (${space})` : '';
  const trigScope = space ? { space } : {};
  await scheduler.create({
    name: `Chief watch waiting${scopeLabel}`,
    action: {
      kind: 'send',
      target: uid,
      text: 'Waiting for input:\n{{trigger.ask}}\n\nInspect with `session_read` / `ah show {{trigger.session}}`. Approve routine safe actions (`session_answer`) or escalate risky/sign-in/product decisions to the user (`session_forward`).',
      about: '{{trigger.session}}',
      event: 'waiting',
    },
    // Its own workers only: another Chief's are that Chief's to answer, and a session nobody
    // supervises asks its person. Told once the Chief can take it, never dropped for its being at work.
    trigger: { kind: 'session', uid: '*', ...trigScope, managedBy: uid, on: 'waiting', repeat: true, exclude: [uid], excludeRoles: ['chief'] },
    policy: { ifLive: true, waitIfBusy: true, until: 'delivered' },
    createdBy: owner,
  });
  await scheduler.create({
    name: `Chief watch finished${scopeLabel}`,
    action: {
      kind: 'send',
      target: uid,
      text: 'Finished its turn.\nLatest reply: {{trigger.reply}}\n\nReview progress, update Space tasks/memory/artifacts if warranted, or assign the next step.',
      about: '{{trigger.session}}',
      event: 'idle',
    },
    trigger: { kind: 'session', uid: '*', ...trigScope, managedBy: uid, on: 'idle', repeat: true, exclude: [uid], excludeRoles: ['chief'] },
    policy: { ifLive: true, waitIfBusy: true, until: 'delivered' },
    createdBy: owner,
  });
}

const peers = new Peers(joined ? [] : config.peers, PORT);
hostLinks.changed = () => core.republish();
hostLinks.hidden = (agent) => harnesses.hidden(agent);
// Every context exists now: what sessions report about them, and hand to them.
// Sessions on this House's other hosts (server/hosts/elsewhere.ts).
const readers = new Readers();
const elsewhere = new Elsewhere({
  readers,
  db: getDb(),
  hosts,
  links: hostLinks,
  launches,
  registry: core.registry,
  audit,
  assertControl: (actor, uid, action) => core.assertControl(actor, uid, action),
  spaceOf: (uid) => core.spaceOf(uid),
  subagentHere: (ref) => core.hasSubagent(ref),
  linkHere: async (id) => !!(await portable.store.link(id)),
  presets: async () => (await core.current()).presets,
  draftOf: (uid) => core.draftOf?.(uid) ?? null,
  madeFrom: (rec, how) => core.madeFrom(rec, how),
  replaced: (from, to) => core.replaced(from, to),
  chiefUp: (uid, space) => void ensureChiefSubscriptions({ uid, space }).catch((err) => console.warn(`chief subscriptions for ${uid}: ${(err as Error).message}`)),
  interrupted: (incident, list, reviving, host) => interruptions.tell(incident, list, reviving, host),
  changed: () => core.republish(),
});
hostLinks.inventory = (id, said, current) => elsewhere.inventory(id, said, current);
hostLinks.asked = (hostId, ask, signal) => answerAsk({ get: (ref) => core.registry.get(core.registry.uidOf(ref) ?? ref), local: () => ({ origin: `http://127.0.0.1:${ahPort()}`, headers: { authorization: `Bearer ${auth.localToken}`, 'x-ah-host-ask': HUB_CALL } }) }, hostId, ask, signal);
/** Where you last worked on each project, and which project a folder is, asked of the machine it's on. */
const places = new Places(getDb(), async (hostId, cwd) => {
  if (hostId === core.registry.hostId) return projectId(expandHome(cwd));
  const { status, body } = await hostLinks.call(hostId, 'look', { what: 'dir', query: new URLSearchParams({ path: cwd }).toString() }, 3000);
  if (status !== 200) throw new Error(`no answer about its folder (${status})`);
  const said = body as { project?: unknown } | null;
  return typeof said?.project === 'string' ? said.project.slice(0, 2048) : null;
});
const hostTitle = () => joined?.name || hostName();
/** This machine's own end of a move. A joined host names the session itself; here the House's record does (Moves.place). */
const moveEnd = localEnd(hostTitle(), migrations, async (id) => {
  if (!joined) return;
  const { row, manifest: m } = await migrations.incoming(id);
  if (core.registry.get(row.destUid!)?.lifecycle === 'ended') core.registry.remove(row.destUid!);
  const { launch, ...s } = m.session;
  const kept = core.registry.restore({ id: row.destUid!, host: hostName(), harness: s.harness, harnessId: s.harnessId, cwd: row.destCwd!, model: s.model ?? undefined, title: s.title, status: 'ended', lifecycle: 'ended', createdAt: s.createdAt || Math.floor(Date.now() / 1000), lastActivityAt: Math.floor(Date.now() / 1000), endedAt: Math.floor(Date.now() / 1000), exitCode: null, meta: { ...launchMeta(launch), ...(await migrations.carried(id)), 'ah.space': '', 'ah.movedIn': id } });
  core.moved(row.destUid!);
  if (!kept) throw new HttpError(409, 'that session already runs there', 'conflict');
  // The hub takes this answer as kept: it gives the session to this machine on it.
  await core.registry.written(row.destUid!);
}, async (uid) => mustRest((await core.tick()).windows.find((w) => w.uid === uid), core.queue(uid).length, core.typing(uid)), async (uid, at) => interruptions.cutOff(uid, at));
/** A joined host lets go of its own record too: it holds only what runs there. */
const hubEnd: End = {
  ...moveEnd,
  leave: async (uid, harness, harnessId, copy) => {
    if ((await core.tick()).windows.some((w) => w.uid === uid)) throw new HttpError(409, 'it still runs here', 'in_use');
    await moveEnd.leave(uid, harness, harnessId, copy);
  },
};
const joinedEnd: End = {
  ...moveEnd,
  undo: async (id) => {
    // A folder made for a move that never got to sending: there's no copy of anything yet.
    if (await migrations.hasMade(id)) return moveEnd.undo(id);
    const uid = (await migrations.incoming(id)).row.destUid;
    if (uid && core.registry.get(uid)?.meta['ah.movedIn'] === id) core.registry.remove(uid);
    await moveEnd.undo(id);
  },
  leave: async (uid, harness, harnessId, copy) => {
    const rec = core.registry.get(uid);
    // It came back since: what's here is that one.
    if (rec && (rec.meta['ah.movedIn'] ?? null) !== copy) return;
    if (rec && rec.lifecycle !== 'ended') throw new HttpError(409, 'it still runs there', 'in_use');
    await moveEnd.leave(uid, harness, harnessId, copy);
    core.registry.remove(uid);
    core.moved(uid);
    // It starts on the other machine on this answer: by then, no page here still lists it.
    await core.tick().catch((err) => console.warn(`${uid} left, and the lists here haven't caught up yet:`, (err as Error).message));
  },
};
const launchMeta = (l: { mode?: string; model?: string; effort?: string }) => Object.fromEntries((['mode', 'model', 'effort'] as const).flatMap((k) => (l[k] ? [[`ah.launch.${k}`, l[k]]] : [])));

const endOf = (id: string, to?: boolean): End => {
  const h = hosts.get(id);
  if (!h || h.revokedAt) throw new HttpError(404, 'no such host', 'host_not_found');
  if (h.kind === 'local') return hubEnd;
  if (to && h.draining) throw new HttpError(409, `${h.name} is draining: it takes no new sessions`, 'host_draining');
  return farEnd(h.name, h.id, hostLinks);
};
const moves = new Moves({
  self: () => core.registry.hostId!,
  end: endOf,
  record: (uid) => core.registry.get(uid),
  window: (uid) => core.windowAnywhere(uid),
  queued: (uid) => core.queue(uid).length,
  unanswered: (uid) => scheduler.unanswered(uid),
  sharing: (uid, hostId, root) => core.registry.everywhere().filter((r) => r.id !== uid && r.lifecycle === 'live' && (r.hostId ?? core.registry.hostId) === hostId && (r.cwd === root || r.cwd.startsWith(`${root}/`))).map((r) => r.title || r.id).sort(),
  stop: async (uid) => {
    const rec = core.registry.get(uid)!;
    if (!core.registry.isLocal(rec)) return void (await elsewhere.ask(uid, 'terminate', { move: true }));
    const w = (await core.tick()).windows.find((x) => x.uid === uid);
    await endOnPurpose(core.registry, uid, 'move', async () => {
      await terminals.close(uid);
      if (w) await t.killWindow(w.id);
    }, async () => !w || !(await t.windowExists(w.id)));
    await core.tick();
  },
  resume: async (uid) => {
    const rec = core.registry.get(uid)!;
    if (!core.registry.isLocal(rec)) return (await elsewhere.ask(uid, 'resume')) as { id?: string };
    return { id: (await core.resume(uid, { inPlace: true, moved: true })).windowId };
  },
  taken: (uid, at) =>
    spaces.removedWith(uid, at) ||
    core.registry.everywhere().some((r) => {
      const [c, f] = [continuedOf(r), forkMetaOf(r)];
      return (c?.fromUid === uid && c.at >= at) || (f?.parentUid === uid && f.forkedAt >= at);
    }),
  place: async (uid, hostId, cwd, m, meta) => {
    const space = core.spaceOf(uid);
    const h = hosts.get(hostId)!;
    await core.registry.place(uid, { hostId, host: h.name, cwd, meta: { 'ah.space': space ?? '', ...meta, ...(h.kind === 'local' ? { ...launchMeta(m.session.launch), ...(await migrations.carried(m.id)) } : {}) } });
    core.moved(uid);
  },
  onItsWay: () => core.republish(),
  told: [(uid) => void previews.stop(uid), () => core.tick(), () => core.republish(), (uid) => readers.moved(uid)],
  folder: async (cwd, from, hostId) => (await places.of(shortPath(expandHome(cwd)), from, (id) => id === hostId)).folders[hostId] ?? null,
  setMeta: (uid, k, v) => core.registry.setMeta(uid, k, v),
  written: (uid) => core.registry.written(uid),
  leaving: () => core.registry.everywhere().filter((r) => !!r.meta['ah.leaving'] || !!r.meta['ah.moving'] || !!r.meta[HALTED]),
  freshId: () => `mg-${randomBytes(4).toString('hex')}`,
});
core.moving = (uid) => moves.moving(uid);
core.movingTo = (uid) => moves.to(uid);
const briefingRetention = () => ({ days: config.snapshots?.retentionDays ?? 7, turns: config.snapshots?.keepTurns ?? 50 });
const briefing = new Briefing(getDb(), briefingRetention);
const briefingBackfill = new BriefingBackfill({
  db: getDb(),
  ask: (id, request) => hostLinks.call(id, 'briefing', request, 5000),
  owns: (id, uid) => ranOn(core.registry.get(uid), id),
});
hostLinks.connected = (id, current) => {
  void moves.settle(id).catch((err) => console.error('hosts: what moved off one:', err));
  void elsewhere.settleAll(id).catch((err) => console.error('settling launches:', err));
  houseUpdate?.connected(id);
  if ((hosts.get(id)?.info?.features?.briefing ?? 0) >= 2) {
    void briefingBackfill.pull(id, current).catch((err) => console.error('hosts: briefing backfill:', err));
  }
};
// A capture pushed as it happens, from a host new enough to send turns for
// the House. Not waited for here: it queues behind that host's pull, in
// hosts/briefingSync.ts, so frames behind it aren't held up by either.
hostLinks.briefingPush = (id, frame, current, generation) => {
  if ((hosts.get(id)?.info?.features?.briefing ?? 0) < 2) return;
  void briefingBackfill.push(id, frame, current, generation).catch((err) => console.error('hosts: briefing push:', err));
};
// Every inventory also heals a push dropped since the last one (one pull,
// rate-limited in hosts/briefingSync.ts); not waited for, as a pull can take
// pages and the frames behind this inventory shouldn't wait on it.
const hearInventory = hostLinks.inventory;
hostLinks.inventory = async (id, said, current, generation) => {
  await hearInventory(id, said, current, generation);
  if ((hosts.get(id)?.info?.features?.briefing ?? 0) >= 2) {
    void briefingBackfill.inventory(id, current, generation)?.catch((err) => console.error('hosts: briefing heal:', err));
  }
};
const CUT_SHORT = { error: 'ah stopped before this started', code: 'never_started' };
async function neverStarted(row: LaunchRow): Promise<void> {
  await launches.mark(row.requestId, 'failed', 503, CUT_SHORT);
  // The next start may write where this one was to.
  await checkouts.releaseOwner(row.uid).catch((err) => console.error('checkout of a start cut short:', err));
}
/** A start this ah wrote down and stopped in the middle of: its window is here, or it never came to be. */
async function settleHere(row: LaunchRow): Promise<Record<string, unknown>> {
  const w = (await core.tick()).windows.find((x) => x.uid === row.uid);
  const rec = core.registry.get(row.uid);
  if (!w && !rec) {
    await neverStarted(row);
    throw new HttpError(503, CUT_SHORT.error, CUT_SHORT.code);
  }
  // Going on from another conversation: that's an operation of its own.
  const link = await portable.store.linkIntoUid(row.uid);
  const result = { id: w?.id ?? rec?.tmux?.windowId ?? '', uid: row.uid, ...(link ? { operation: await portable.operation(link.id), existed: true } : {}) };
  await launches.mark(row.requestId, 'started', 201, result);
  return result;
}

core.connect({
  setupNow: async (root) => {
    const is = await setups.forStart(root);
    return is.state === 'set' && is.command !== null ? { command: is.command, env: is.env ?? {} } : null;
  },
  sayElsewhere: async (uid, m) => (await elsewhere.say(uid, m)) as SendResult,
  harnesses,
  peers,
  apns,
  relay,
  launchEnv: () => envStore.forLaunch(),
  views: {
    review: () => review.state(),
    jobs: () => scheduler.state(),
    notes: () => notes.state(),
    spaces: () => spaces.state(),
    checkouts: () => checkouts.state(),
    fleet: () => ({ revision: fleetRevision }),
    notices: () => notices.state(),
    executionHosts: () => hostLinks.state(),
    elsewhere: () => elsewhere.views(),
    historyFilter: (live) => spaces.historyFilter(live),
    spaceFor: (chosen, projectPath) => spaces.spaceFor(chosen, projectPath),
    hasSpace: (name) => spaces.has(name),
    spaceNameNow: (name) => spaces.nameNow(name),
    ownSpace: (projectPath) => spaces.ownSpace(projectPath),
    spaceFolder: (name) => spaces.ownFolder(name),
    interruptions: () => interruptions.state(),
    recoveryOf: (s) => recovery.viewOf(s),
    limitedUntil: (w) => recovery.limitedUntil(w),
    wentOn: (uid, notice, at) => recovery.answeredAfter(uid, notice, at),
  },
  projects: knownProjects,
  trustedSpaces: knownSpaces,
  checkouts: {
    acquireForLaunch: (input) => checkouts.acquireForLaunch(input),
    ensureForResume: (input) => checkouts.ensureForResume(input),
    transferOwner: (fromUid, toUid) => checkouts.transferOwner(fromUid, toUid),
  },
  copied: (file) => void usage.copied(file).catch(() => {}),
  ended: (r, last) => {
    interruptions.ended(r, last);
    recovery.sessionEnded(r, last);
    void checkouts.releaseOwner(r.id).catch(() => {});
    if (!core.isRelaunching(r.id)) void scheduler.cancelByOwner(`system:chief:${r.id}`).catch(() => {});
  },
  onRekey: async (oldUid, newUid) => {
    await Promise.all([drafts.rekey(oldUid, newUid), fleetTasks.rekey(oldUid, newUid), mailbox.rekey(oldUid, newUid), scheduler.rekey(oldUid, newUid), notices.rekey(oldUid, newUid), ledger.rekey(oldUid, newUid)]);
  },
  prepareSpaceContext: (name, cwd, opts) => spaces.prepareSessionContext(name, cwd, opts),
  port: () => ahPort(),
  onChiefActive: (o) => ensureChiefSubscriptions(o),
  onWindowLeft: (windowId) => leadOn(windowId),
  onChiefInactive: (uid) => void scheduler.cancelByOwner(`system:chief:${uid}`).catch(() => {}),
});
setRoots([...config.files.roots.map(expandHome), ...(joined?.roots ?? []).map(expandHome), expandHome(config.spaces.root), spacesStateDir]);
setMediaRoots((config.files.media ?? []).map(expandHome));
setArtifactRoots((config.files.artifacts ?? []).map(expandHome));


function audit(req: IncomingMessage, event: string, detail: Record<string, unknown> = {}) {
  const rawActor = req.headers['x-ah-session'];
  const actor = typeof rawActor === 'string' && /^[\w-]{1,40}$/.test(rawActor.trim()) ? rawActor.trim() : undefined;
  // `from` is the network's name for it, and a browser here is as `local` as a shell: `asker` says which it was.
  auth.audit(event, { ...detail, ...(actor ? { actorUid: actor } : {}), asker: namedAsker(req), from: String(req.headers['tailscale-user-login'] ?? 'local') });
}

/** Who asks, as the log keeps it: a session by its name then. */
function namedAsker(req: IncomingMessage) {
  const asker = askerOf(req);
  return asker.kind === 'session' ? { ...asker, title: core.registry.get(asker.uid)?.title || undefined } : asker;
}
/** The request being answered, for what auth.ts writes in the log itself (a code, a sign-in, a token). */
const answering = new AsyncLocalStorage<ReturnType<typeof namedAsker>>();
auth.askedBy = () => answering.getStore();






// ---------- API (reached only after the gate in handle())

/** This server's own update: Settings → Version's, and on a joined host its hub's (hosts/execute.ts). */
const thisUpdate = updater({ root: ROOT, dist: DIST, stateDir: STATE_DIR, dbPath: defaultDbPath(), listening: () => ({ host: HOST, port: (server.address() as AddressInfo).port }) });
/** On a hub, every machine's update: this one first, then its joined hosts to the commit it moved to. */
const houseUpdate = joined
  ? null
  : new HouseUpdate({
      stateDir: STATE_DIR,
      hubLast: () => lastUpdate(STATE_DIR),
      machines: () => hosts.list().filter((h) => h.kind === 'runner' && !h.revokedAt).map((h) => ({ id: h.id, name: h.name, online: hostLinks.online(h.id), info: h.info })),
      call: (id, op, args, ms) => hostLinks.call(id, op, args, ms),
      changed: () => {},
    });
houseUpdate?.resume();

const storageReader = new SearchReader(defaultDbPath(), { leastMs: 0, mostMs: 20, waitedMs: 200, heldMs: 1000 });
const pendingUploads = async (keep: (content: unknown[]) => void) => {
  await checkouts.uploadContent(keep);
  await portable.uploadContent(keep);
  await spaces.uploadContent(keep);
  await envStore.uploadContent(keep);
  await storedSettings.uploadContent(keep);
  await setups.uploadContent(keep);
  await review.uploadContent(keep);
  await notices.uploadContent(keep);
  await notes.uploadContent(keep);
  await fleetTasks.uploadContent(keep);
  await core.pendingUploadContent(keep);
  await scheduler.uploadContent(keep);
  await migrations.uploadContent(keep);
  await mailbox.uploadContent(core.registry.everywhere().map((r) => ({ uid: r.id, group: siblingGroupOf(r.id, core.supervisionGraph()) })), keep);
  // A conversation still being copied to another agent hasn't named all its attachments yet: until it has, nothing goes.
  return { content: [], held: (await portable.usesUploads()) ? { kind: 'copy' as const, title: '' } : null };
};
const currentUploadContent = () => [...drafts.uploadContent((uid) => core.titleOf(uid)), ...core.uploadContent(), ...migrations.currentUploadContent(), ...fleetTasks.currentUploadContent(), ...review.currentUploadContent(), config.presets];
const watchUploadWrites = (add: (content: unknown[]) => void) => gateOf(defaultDbPath()).watchWrites((content) => add(written(content)));

const storage = new StorageService({
  host: () => hostTitle(),
  files: async () => storageFiles(STATE_DIR, UPLOAD_DIR, conversationRoots(), (await portable.storageOwners()).map((o) => ({ ...o, ref: `${o.harness}:${o.harnessId}` }))),
  index: () => storageReader.storage(),
  checkouts: () => checkouts.storageRoots(core.registry.all().map((r) => r.cwd)),
  sessions: () => core.registry.all().map((r) => ({ uid: r.id, ref: r.harnessId ? `${r.harness}:${r.harnessId}` : r.id, title: r.title, cwd: r.cwd, at: Math.max(r.lastActivityAt, r.endedAt ?? 0) * 1000 })),
});
const uploadAge = new UploadAgeService({
  db: getDb(),
  uploadDir: UPLOAD_DIR,
  pendingUploads,
  currentUploadContent,
  watchUploadWrites,
  auditPrune: (detail) => auth.audit('storage.uploads.prune', { ...detail, from: 'local' }),
  onChanged: () => storage.invalidate(),
});
core.onSent = (text) => void touchMentionedUploads(UPLOAD_DIR, text).catch(() => {});
setRemovedUploadMessage((path) => uploadAge.missingMessage(path));

// Each bounded context's routes (server/api/*.ts), handed only the services they use.
// Readers and the web Needs-you approval surface ship with the writer. Still off where
// sign-in is off or on a joined host (register at the hub), and AH_EXTERNAL_AGENTS=0 turns
// it off; announced as 0 where it's off, so the Inbox never asks a host that answers 404.
const externalAgentsReady = process.env.AH_EXTERNAL_AGENTS !== '0';
setExternalAgentsReady(() => externalAgentsReady && auth.enabled && !joined);
const outside = {
  db: getDb(), enabled: () => externalAgentsReady && auth.enabled && !joined, host: () => core.registry.hostId,
  now: () => Math.floor(Date.now() / 1000),
  sessions: () => core.registry.everywhere().map(r => [r.id, r.title] as const),
  spaces: async () => (await spaces.list()).spaces.flatMap(s => s.id && !spaces.removingSpace(s.id) ? [s.id] : []),
  spaceRows: async () => (await spaces.list()).spaces.flatMap(s => s.id && !spaces.removingSpace(s.id) ? [{ id: s.id, name: s.name }] : []),
  claimedSenders: () => claimedSendersOpen(process.env.AH_CLAIMED_SENDERS, Math.floor(Date.now() / 1000)),
  claimedFlipAt: () => process.env.AH_CLAIMED_SENDERS === '0' || process.env.AH_CLAIMED_SENDERS === '1' ? null : CLAIMED_SENDERS_FLIP_AT,
  targets: async () => {
    const byName = new Map((await spaces.list()).spaces.filter(s => s.id && !spaces.removingSpace(s.id)).map(s => [s.name, s.id]));
    return (await core.current()).windows.flatMap(w => {
      const name = core.spaceOf(w.uid);
      const spaceId = name ? byName.get(name) : '';
      if (!w.agent || w.host || spaceId === undefined || core.registry.get(w.uid)?.lifecycle !== 'live') return [];
      return [{ uid: w.uid, title: w.title, agent: w.agent, spaceId, canMessage: core.canReceiveExternal(w) }];
    });
  },
};
const external = new ExternalRegistry(outside);
const ledger = new ExternalLedger(outside);

/**
 * Nobody ah can name asks this: a CLI/API token or a preview, no person signed in,
 * and no session it can check. A session named counts only where ah knows it here
 * and its secret checks out: a made-up, empty or garbled X-AH-Session is still
 * nobody, on a peer's routes and a terminal upgrade too, where answerApi's later
 * check never runs. A hub's call says who it decided for in its headers.
 * With claimed senders off, admission refuses such a caller every write.
 */
function unknownCaller(req: IncomingMessage, caller: Caller | null): boolean {
  if (joined && safeEqual(String(req.headers['x-ah-hub-call'] ?? ''), HUB_CALL))
    return !actorUid(req) && req.headers['x-ah-hub-person'] !== '1' && req.headers['x-ah-hub-open'] !== '1';
  if (!caller || caller.kind === 'open') return false;
  // A session on a joined host proved itself there; that host vouches for it over
  // loopback (x-ah-host-ask, answerApi's condition), so it is named, not nobody.
  if (!joined && actorUid(req) && safeEqual(String(req.headers['x-ah-host-ask'] ?? ''), HUB_CALL)) return false;
  if (req.headers['x-ah-session'] === undefined) return !signedIn(caller);
  const uid = actorUid(req);
  const rec = uid ? core.registry.get(uid) : undefined;
  if (!uid || !rec || !core.registry.isLocal(rec)) return true;
  try { core.verifyActorToken(uid, actorToken(req)); return false; } catch { return true; }
}
const claimedOpen = () => claimedSendersOpen(process.env.AH_CLAIMED_SENDERS, Math.floor(Date.now() / 1000));

/** Admission's gate again at dispatch, where who asks is settled (a hub's decision, a session's secret). */
function refuseUnknownWrite(req: IncomingMessage, unknown: boolean, path = ''): void {
  const hereBootstrap = askerOf(req).kind === 'terminal' && (path === '/api/auth/code' || path === '/api/auth/password');
  if (unknown && !hereBootstrap && !claimedOpen() && req.method !== 'GET' && req.method !== 'HEAD')
    throw new HttpError(403, 'outside senders must register and be approved before they can send', 'agent_unregistered');
}
let drainingOutside = false;
core.afterTick.add(async () => {
  if (!external.enabled() || drainingOutside) return;
  drainingOutside = true;
  try {
    await ledger.drain(item => core.sendExternal(item, () => {
      const name = core.spaceOf(item.uid);
      return item.spaceId ? !spaces.removingSpace(item.spaceId) && spaces.nameOf(item.spaceId) === name : !name;
    }));
  } finally {
    drainingOutside = false;
  }
});
const { auth: authTable, routes } = apiRoutes({
  external, ledger,
  briefing,
  briefingHouse: () => {
    const id = core.registry.hostId;
    if (joined || !id) return null;
    return {
      local: { id, name: hosts.get(id)?.name ?? hostName() },
      runners: hosts.list().filter((h) => h.kind === 'runner').map((h) => ({
        id: h.id, name: h.name, online: hostLinks.online(h.id), lastSeenAt: h.lastSeenAt,
        briefingVersion: h.info ? (h.info.features?.briefing ?? 0) : null,
      })),
      session: (uid) => core.registry.get(uid),
    };
  },
  auth, readers, address: () => serveAddress(), hosts, hostLinks, joinedElsewhere: !!joined, elsewhere, places, moves, endOf, titleOf: (uid) => core.registry.get(uid)?.title || null, launches, settleHere, audit, checkouts, setups, config, core, harnesses, terminals, drafts, previews, isPreviewPort, listensOn,
  notices, interruptions, recovery, usage, sidechat, voice, portable, search, peers, apns, relay, envStore, spaces, hostTitle, fleetTasks, storage, uploadAge,
  // What you agreed to run there goes with your trust in it, and after it: an answer that's being saved sees that it's gone.
  trusted: new Trusted({ projects: { list: () => knownProjects.list(), forget: async (project) => { await knownProjects.forget(project); await setups.forget(project); } }, spaces: knownSpaces, spaceName: (id) => spaces.nameOf(id), shortPath }),
  graph: () => core.supervisionGraph(),
  sessionsInSpace: async (spaceName) => {
    const s = await core.published();
    return s.windows
      .filter((w) => w.space === spaceName)
      .map((w) => ({ uid: w.uid, title: w.title, agent: w.agent, status: w.status }));
  },
  whereIs: async (uid) => {
    const w = (await core.published()).windows.find((x) => x.uid === uid);
    return w ? { uid, title: w.title, space: w.space ?? null, project: w.project, projectPath: w.projectPath } : null;
  },
  renamed: async (from, to) => {
    core.renameSpace(from, to);
    await Promise.all([fleetTasks.renameSpace(from, to), scheduler.renameSpace(from, to)]);
  },
  subscribeChief: (o) => ensureChiefSubscriptions(o),
  uploadDir: UPLOAD_DIR, root: ROOT, dist: DIST, stateDir: STATE_DIR, dbPath: defaultDbPath(),
  pendingUploads,
  currentUploadContent,
  watchUploadWrites,
  listening: () => ({ host: HOST, port: (server.address() as AddressInfo).port }),
  updater: thisUpdate,
  houseUpdate,
  commits: new Commits(ROOT),
  ours: async () => ({ commit: (await thisUpdate.running())?.commit ?? null, features: features(), presets: hostOffers(await core.current()) }),
});

/** Said to be a session, and not readable as one: never taken for you instead. */
function knownActor(req: IncomingMessage): void {
  if (unreadableActor(req)) throw new HttpError(403, 'unknown session', 'invalid_session_token');
}

/**
 * On a joined host, supervision and Spaces are the hub's and unknown here: a session of it can't be
 * told what it may do to another, so it changes nothing by itself: it asks the hub (askHub).
 */
function notFromHere(req: IncomingMessage): void {
  if (joined && actorUid(req) && req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(501, "a session on a joined host can't do that yet", 'unsupported_on_host');
}

/** On a joined host, what a session of it asks of its hub (hosts/asks.ts), answered by the hub. False: this ah answers. */
async function askHub(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const uid = joined ? actorUid(req) : null;
  const method = req.method ?? 'GET';
  if (!uid || !crosses(method, url.pathname)) return false;
  // It speaks for this session there: only once it proved it's that session here.
  if (!core.proves(uid, actorToken(req))) throw new HttpError(403, `session ${uid} isn't one this ah started, or didn't prove it is`, 'invalid_session_token');
  if (/\/artifacts$/.test(url.pathname)) return await artifactToHub(req, res, url, uid);
  const body = method === 'GET' ? null : (await readBody(req, MESSAGE_BODY)).toString() || null;
  const out = await runner!.ask({ uid, method, path: url.pathname + url.search, body });
  if ('ws' in out) await toResponse(out.ws, res);
  else send(res, out.status, out.body);
  return true;
}

/** The session a request is about, by any of its names, but to move it. */
function named(path: string): string | null {
  const ref = path.match(/^\/api\/sessions\/([\w:.-]{1,80})\/(?!move$)/)?.[1];
  if (ref) return core.registry.uidOf(ref);
  const id = path.match(/^\/api\/windows\/(@\d+)(?:\/|$)/)?.[1];
  return (id && core.registry.everywhere().find((r) => r.tmux?.windowId === id)?.id) || null;
}

/** Files sessions here are giving the hub, each under a name made for it and only while it's being fetched. */
const offers = new Map<string, string>();

/** A Space's files are the hub's: what a session here adds to them waits here until the hub has fetched it. */
async function artifactToHub(req: IncomingMessage, res: ServerResponse, url: URL, uid: string): Promise<true> {
  const declared = declaredLength(req);
  await mkdir(UPLOAD_DIR, { recursive: true, mode: 0o700 });
  await admit(UPLOAD_DIR, declared, config.uploads);
  const offer = randomUUID();
  const { path } = await streamToFile(req, join(UPLOAD_DIR, `offer-${offer}`), config.uploads, { declared, quotaDir: UPLOAD_DIR });
  offers.set(offer, path);
  try {
    const query = new URLSearchParams({ name: url.searchParams.get('name') ?? '', offer });
    const out = await runner!.ask({ uid, method: 'POST', path: `${url.pathname}?${query}`, body: null }, 10 * 60_000);
    if ('ws' in out) throw new HttpError(502, 'the hub answered something else');
    send(res, out.status, out.body);
  } finally {
    offers.delete(offer);
    await rm(path, { force: true });
  }
  return true;
}

async function api(req: IncomingMessage, res: ServerResponse, url: URL, path: string, caller: Caller | null) {
  calledBy(req, caller);
  // Signed out, there's no one to name: its entries say where it came from.
  if (caller) return await answering.run(namedAsker(req), () => answerApi(req, res, url, path, caller));
  return await answerApi(req, res, url, path, caller);
}

async function answerApi(req: IncomingMessage, res: ServerResponse, url: URL, path: string, caller: Caller | null) {
  const method = req.method ?? 'GET';
  if (method === 'GET' && path === '/api/hello') return send(res, 200, { ah: true, hostname: hostName(), auth: auth.enabled, features: features(), ...(joined ? { joined: true } : {}) });
  // Signing in answers signed out; managing sign-ins needs a caller.
  if (path.startsWith('/api/auth/')) {
    const hit = match(authTable, method, path);
    if (caller && !hit?.route.public) {
      knownActor(req);
      notFromHere(req);
    }
    if (hit && (hit.route.public || caller)) return await hit.route.run({ req, res, url, m: hit.m, caller });
    if (!caller) throw new HttpError(401, 'sign in required');
    throw new HttpError(404, 'not found');
  }
  if (!caller) throw new HttpError(401, 'sign in required'); // belt and braces; handle() already denied
  knownActor(req);
  // From this host's hub (hosts/execute.ts): it decided who asks, and may.
  const by = joined && safeEqual(String(req.headers['x-ah-hub-call'] ?? ''), HUB_CALL) ? decidedBy({ actor: actorUid(req), mode: req.headers['x-ah-hub-mode'], person: req.headers['x-ah-hub-person'] === '1', open: req.headers['x-ah-hub-open'] === '1', device: fromHeader(req.headers['x-ah-hub-device']) }) : null;
  if (by) {
    refuseUnknownWrite(req, !by.actor && !by.person && !by.open);
    return await decision.run(by, () => dispatch(req, res, url, path, caller));
  }
  const claims = actorUid(req);
  if (claims && !core.registry.get(claims)) unknownSession(req);
  // Verify per-session launch secret whenever a request claims a launched session identity.
  // One on another host proved it to that host, which vouches for it (hosts/asks.ts, over loopback).
  if (!joined && safeEqual(String(req.headers['x-ah-host-ask'] ?? ''), HUB_CALL)) vouched.add(req);
  else core.verifyActorToken(actorUid(req), actorToken(req));
  refuseUnknownWrite(req, nobodyKnown(req) && !(vouched.has(req) && actorUid(req)), path);
  if (await askHub(req, res, url)) return;
  const about = req.method === 'GET' ? null : named(path);
  if (about && moves.moving(about)) throw new HttpError(409, 'it’s being moved to another machine', 'session_moving');
  notFromHere(req);
  if (await elsewhere.atHost(req, res, url, path, (conn) => auth.track(caller, conn), byPerson(req, caller), personDevice(req, caller))) return;
  // A session on another host of this House: asked of that host.
  if (await elsewhere.handle(req, res, url, path, (conn) => auth.track(caller, conn), byPerson(req, caller), personDevice(req, caller))) return;
  return await dispatch(req, res, url, path, caller);
}

/** A caller's request, to whichever context answers it. */
async function dispatch(req: IncomingMessage, res: ServerResponse, url: URL, path: string, caller: Caller) {
  let method = req.method ?? 'GET';

  // A session by its uid, which outlives tmux windows (resume, relaunch, a tmux restart): the
  // window routes, resolved to the window the session has now. Naming the session means a
  // request can't land in a different window that took its place.
  const bySession = path.match(/^\/api\/sessions\/([\w-]{1,40})\/(changes|branches|pull|chat|chat\/subscription|capture|name|terminate)$/);
  if (bySession) {
    const [, uid, what] = bySession;
    const verb = what === 'name' ? 'PUT' : what === 'terminate' ? 'POST' : null;
    if (verb && method !== verb) throw new HttpError(405, 'method not allowed');
    // Side chat is kept here for a session on any host.
    const win = (await (what.startsWith('chat') ? core.published() : core.current())).windows.find((w) => w.uid === uid);
    if (!win) throw new HttpError(404, "the session isn't running");
    path = `/api/windows/${win.id}${verb ? '' : `/${what}`}`;
    if (what === 'name') method = 'PATCH';
    if (what === 'terminate') method = 'DELETE';
  }
  if (path.startsWith('/api/review/')) return reviewApi(req, res, url, path, review, audit);
  if (path.startsWith('/api/portable/')) return portableApi(req, res, url, path, portable, audit, caller);
  if (path === '/api/migrations' || path.startsWith('/api/migrations/')) return migrateApi(req, res, path, caller, migrations, audit);
  if (path === '/api/jobs' || path.startsWith('/api/jobs/')) return jobsApi(req, res, path, scheduler, audit, () => core.supervisionGraph(), (uid) => core.spaceOf(uid), () => external.allowClaim());
  if (path === '/api/fleet' || path.startsWith('/api/fleet/')) return fleetApi(req, res, url, path, {
    mailbox,
    tasks: fleetTasks,
    graph: () => core.supervisionGraph(),
    spaceOf: (uid) => core.spaceOf(uid),
    spaceNow: (name) => spaces.nameNow(name),
    wake: wakeWithMail,
    allowClaim: name => external.allowClaim(name),
    claimed: (from, icon, type, intent) => core.claimedSender(from, icon, type, intent),
    audit,
  });
  if (path === '/api/notes' || path.startsWith('/api/notes/')) return notesApi(req, res, url, path, caller, {
      store: notes,
      handoffs,
      host: hostName,
      audit,
      allowClaim: () => external.allowClaim(),
      session: async (ref) => {
        const uid = sessions.uidOf(ref);
        const rec = uid ? core.registry.get(uid) : undefined;
        if (!uid || !rec) return null;
        return { uid, title: (await core.current()).windows.find((w) => w.uid === uid)?.title ?? rec.title };
      },
    });

  const hit = match(routes, method, path);
  if (hit) return await hit.route.run({ req, res, url, m: hit.m, caller });
  throw new HttpError(404, 'not found');
}


/**
 * The https address Tailscale Serve publishes ah at, re-read at most once a minute:
 * Serve can be set up, or turned off, while ah runs. The only address another device
 * can use: ah listens on loopback, and the gate refuses any other name (its tailnet IP,
 * a LAN address) before sign-in, which passkeys bind to this name anyway.
 */
let served: { at: number; url: Promise<string | null> } | null = null;
function serveAddress(): Promise<string | null> {
  if (!served || Date.now() - served.at > 60_000) served = { at: Date.now(), url: serveStatus((server.address() as AddressInfo).port) };
  return served.url;
}


// ---------- static files

const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  // The page's own microphone for dictation (web/dictation.ts); nothing else, nor any frame.
  'permissions-policy': 'camera=(), microphone=(self), geolocation=(), payment=(), usb=(), serial=(), bluetooth=()',
  // Ignored over plain http (localhost); pins https for the ts.net name.
  'strict-transport-security': 'max-age=31536000',
};

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  // Read Aloud's shipped samples (web/public/voice-samples): Safari won't play octet-stream under nosniff.
  '.m4a': 'audio/mp4',
};

const cspFor = () => [
  "default-src 'self'",
  "connect-src 'self'",
  "img-src 'self' data:",
  // Audio the page made of the host's answer (Read Aloud, a voice's sample): a blob of it.
  "media-src 'self' blob:",
  // Inline style attributes only (React); no third-party origins anywhere.
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "script-src 'self'",
  "frame-ancestors 'none'",
  // Previews: a session's dev server, each on a port of its own (server/preview.ts).
  `frame-src http://localhost:* http://127.0.0.1:*${gate.tailnet ? ` https://${gate.tailnet.dnsName}:*` : ''}`,
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

/** The icons and agents' logos: not hashed, but they rarely change; a day, then checked. */
const ICONS = /^(?:icon[\w.-]*|apple-touch-icon[\w.-]*|logos\/.+)$/;

async function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string) {
  const rel = pathname === '/' ? 'index.html' : safeDecode(pathname).replace(/^\/+/, '');
  let file = resolve(DIST, rel);
  if (!file.startsWith(DIST + '/')) file = join(DIST, 'index.html');
  let read = await readStatic(file);
  // An empty script or style is one a build is still writing (`vite build` by hand): not there yet, never kept.
  if (rel.startsWith('assets/') && !read?.body.length) read = null;
  if (!read && (rel.startsWith('assets/') || extname(rel))) {
    // A file asked for by name that isn't here (a chunk of the build an open tab loaded,
    // before a deploy): a 404 nobody keeps. The page in its place, cached for a year as an
    // asset, would break that chunk in this browser for good (web/main.tsx reloads instead).
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': cspFor() });
    return res.end('Not found');
  }
  if (!read) {
    file = join(DIST, 'index.html');
    read = await readStatic(file);
  }
  if (!read) {
    res.writeHead(503, { 'content-type': 'text/plain', 'content-security-policy': cspFor() });
    return res.end('UI not built. Run `pnpm build`, or use `pnpm dev`.');
  }
  const type = MIME[extname(file)] ?? 'application/octet-stream';
  // Weak: the same bytes, whichever encoding carries them.
  const etag = `W/"${read.hash}"`;
  const headers = {
    'cache-control': rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : ICONS.test(rel) ? 'public, max-age=86400' : 'no-cache',
    'content-security-policy': cspFor(),
    etag,
    ...(compressible(type) ? { vary: 'accept-encoding' } : {}),
  };
  // A return to the page asks whether what it has is still current: it is, so no body.
  // Compared weakly (RFC 9110 §13.1.2): with or without W/, as a client or a proxy sends it back.
  const asked = req.headers['if-none-match'];
  const opaque = (t: string) => t.trim().replace(/^W\//, '');
  if (asked && asked.split(',').some((t) => t.trim() === '*' || opaque(t) === opaque(etag))) {
    res.writeHead(304, headers);
    return res.end();
  }
  const out = await encoded(file, read.body, type, req.headers['accept-encoding'], read.hash);
  res.writeHead(200, {
    'content-type': type,
    ...headers,
    ...(out.encoding ? { 'content-encoding': out.encoding } : {}),
    'content-length': out.body.length,
  });
  res.end(out.body);
}

// ---------- the gate

function deny(res: ServerResponse, status: number, reason: string) {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  res.end(reason);
}

/**
 * RFC 9112 §9.6 lingering half-close for early refusals (413/507): when unread
 * upload bytes sit in the kernel receive buffer, Node's immediate socket.destroy()
 * on Connection: close triggers a TCP RST that can discard the unread error
 * response on the client. Half-close the write side (FIN) and discard incoming
 * bytes until the peer closes or a short timeout elapses.
 */
function lingerClose(req: IncomingMessage) {
  const sock = req.socket;
  if (!sock || sock.destroyed || req.complete) return;
  sock.destroySoon = () => {
    if (sock.destroyed) return;
    req.resume();
    sock.resume();
    sock.end();
    const timer = setTimeout(() => sock.destroy(), 500);
    timer.unref();
    sock.once('end', () => {
      clearTimeout(timer);
      sock.destroy();
    });
    sock.once('close', () => clearTimeout(timer));
  };
}

/** One request in the developer log, once answered: the API's, and anything refused. */
function logRequest(req: IncomingMessage, res: ServerResponse, t0: number, failure: string | undefined) {
  let u: URL;
  try {
    u = new URL(req.url ?? '/', 'http://x');
  } catch {
    return;
  }
  if (!/^\/(api|h)\//.test(u.pathname) && res.statusCode < 400) return;
  const bytesIn = Number(req.headers['content-length']) || 0;
  devlog.event('request', {
    method: req.method,
    path: redactedPath(u.pathname, u.searchParams),
    status: res.statusCode,
    ms: Math.round(performance.now() - t0),
    ...(bytesIn ? { bytesIn } : {}),
    ...(res.writableFinished ? {} : { aborted: true }),
    ...(failure ? { error: failure } : {}),
    ua: String(req.headers['user-agent'] ?? '').slice(0, 100),
  });
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const t0 = performance.now();
  let failure: string | undefined;
  if (devlog.enabled) res.once('close', () => logRequest(req, res, t0, failure));
  unanswered.add(res);
  const verdict = gate.check(req);
  if (!verdict.ok) {
    failure = verdict.reason;
    return deny(res, verdict.status, verdict.reason);
  }
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);

  let url: URL;
  try {
    url = new URL(req.url ?? '/', 'http://x');
  } catch {
    return deny(res, 400, 'bad request');
  }
  const method = req.method ?? 'GET';
  try {
    const credentials = agentFacts(req);
    const caller = credentials.agent ? null : auth.identify(req);
    const decoded = safeDecode(url.pathname);
    const admission = admitRequest({
      ...credentials, externalEnabled: external.enabled(), rawTarget: req.url, registrationToken: caller?.kind === 'token',
      method,
      path: decoded,
      origin: req.headers.origin !== undefined,
      cookie: req.headers.cookie !== undefined,
      sameOrigin: gate.originOk(req),
      csrfHeader: req.headers['x-ah'] === '1',
      signedIn: !!caller,
      native: auth.isNative(caller),
      self: hostName(),
      unknownCaller: unknownCaller(req, caller),
      claimedSenders: claimedOpen(),
      localToken: caller?.kind === 'token' && caller.token.id === 'local' && req.headers['x-ah-session'] === undefined,
    });
    if (admission.kind === 'deny') throw new HttpError(admission.status, admission.reason, admission.code);
    if (admission.kind === 'agent') return await agentApi(req, res, external, ledger);
    if (admission.kind === 'registration') {
      calledBy(req, caller);
      return await registerApi(req, res, caller, { external, audit, ledger });
    }
    if (admission.kind === 'peer') {
      const peer = peers.get(admission.host);
      if (!peer) throw new HttpError(502, `host ${admission.host} is offline`);
      // Claimed-off: refuse before proxyHttp so a forged X-AH-Session never rides the peer token.
      refuseUnknownWrite(req, unknownCaller(req, caller));
      // The peer knows only our token: a sign-in that ends here ends what it reads there from here.
      if (caller) res.once('close', auth.track(caller, { close: () => res.destroy() }));
      return await proxyHttp(peer, admission.path + url.search, req, res);
    }
    // /h/<this host>/… is served here, as if the prefix weren't there.
    const target = admission.path === decoded ? url : new URL(admission.path + url.search, 'http://x');
    if (admission.kind === 'api') return await api(req, res, target, admission.path, caller);
    await serveStatic(req, res, target.pathname);
  } catch (err) {
    const reply = errorReply(err);
    failure = reply.body.code ? `${reply.body.code}: ${reply.body.error}` : reply.body.error;
    if (reply.internal) {
      failure = (err as Error)?.message ?? String(err);
      console.error(err);
    } else if (err instanceof t.UnseenError) console.error(`tmux could not be read: ${(err.cause as Error)?.message ?? err.cause}`);
    // A failure mid-stream (e.g. a download) can't be turned into a JSON error any more.
    if (res.headersSent) return res.destroy();
    if (reply.close) {
      res.setHeader('connection', 'close');
      lingerClose(req);
    }
    send(res, reply.status, reply.body);
  }
}


const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
/** Joined hosts' connections (server/hosts/hub.ts), which keep their own heartbeat. */
const hostWss = new WebSocketServer({ noServer: true, maxPayload: FRAME_MAX });

/**
 * Pages' event streams (server/live.ts). Compressed, as the same streams are over HTTP; one
 * compressor for all of a page's streams, where each has its own there.
 */
const liveWss = new WebSocketServer({ noServer: true, maxPayload: LIVE_MAX_PAYLOAD, perMessageDeflate: { threshold: 512, zlibDeflateOptions: { level: 6, memLevel: 8 } } });

// Heartbeat: a device that went away without closing (slept, lost its network)
// leaves a half-open socket, and its terminal (a tmux client and a viewer that
// marks the window as watched) would live until the window dies. Ping every 30 s;
// a socket that misses two pings in a row is gone. Browsers and the ws client
// (peers) answer pings on their own.
const missed = new WeakMap<WebSocket, number>();
setInterval(() => {
  for (const ws of [...wss.clients, ...liveWss.clients]) {
    const n = (missed.get(ws) ?? 0) + 1;
    if (n > 2) {
      ws.terminate();
      continue;
    }
    missed.set(ws, n);
    ws.ping();
  }
}, 30_000).unref();

function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
  const reject = (status: string) => {
    socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  };
  const verdict = gate.check(req);
  if (!verdict.ok) return reject(`${verdict.status} Forbidden`);
  const credentials = agentFacts(req);
  const caller = credentials.agent || credentials.code ? null : auth.identify(req);
  let url: URL | null = null;
  try {
    url = new URL(req.url ?? '/', 'http://x');
  } catch {}
  const runner = hosts.byToken(req.headers.authorization?.match(/^Bearer (.+)$/)?.[1]);
  const holds = runner && hosts.holding(runner.id);
  const admission = admitUpgrade({
    ...credentials,
    path: url && safeDecode(url.pathname),
    origin: req.headers.origin !== undefined,
    cookie: req.headers.cookie !== undefined,
    sameOrigin: gate.originOk(req),
    signedIn: !!caller,
    native: auth.isNative(caller),
    self: hostName(),
    runner: !!runner,
    unknownCaller: unknownCaller(req, caller),
    claimedSenders: claimedOpen(),
  });
  if (admission.kind === 'runner' && runner && holds) return hostWss.handleUpgrade(req, socket, head, (ws) => {
    ws.on('error', (err) => console.warn(`host ${runner.name}: socket closed on error: ${err.message}`));
    if (admission.stream) hostLinks.acceptStream(ws, runner, admission.stream, holds);
    else hostLinks.accept(ws, runner, holds);
  });
  if (admission.kind === 'live' && caller) {
    // Spelled as it is, not only read so: an escaped or a dotted way to write it is another path.
    if (req.url?.split('?')[0] !== '/ws/live') return reject('404 Not Found');
    // For a person's browser or app, signed in: a session, a token and the app's preview of a page read over HTTP.
    if (req.headers['x-ah-session'] !== undefined || caller.kind === 'token' || (caller.kind === 'session' && caller.session.via === 'native-preview')) return reject('403 Forbidden');
    return liveWss.handleUpgrade(req, socket, head, (ws) => {
      ws.on('pong', () => missed.delete(ws));
      ws.on('error', (err) => console.warn(`event streams closed on error: ${err.message}`));
      // Revoking this device's sign-in closes it, with everything it carries.
      ws.on('close', auth.track(caller, { close: () => ws.close(4401, 'signed out') }));
      serveLive(ws, req, { answer: handle, holds: () => auth.holds(caller), pingMs: PING_MS });
    });
  }
  if (admission.kind !== 'terminal' || !url || !caller) return reject(admission.kind === 'reject' ? admission.status : '400 Bad Request');
  const { host, windowId } = admission;
  const peer = host ? peers.get(host) : null;
  if (host && !peer) return reject('502 Bad Gateway');
  // Enforce supervision on terminal WebSocket upgrades when a session identity is present.
  // A made-up or unverified X-AH-Session is refused here too (local and peer): admitUpgrade
  // already closes unknown callers when claimed senders are off; this still verifies the
  // secret so a forged uid never opens a keyboard when claimed senders are open.
  if (unreadableActor(req)) return reject('403 Forbidden');
  const wsActor = actorUid(req);
  if (joined && wsActor) return reject('403 Forbidden');
  if (wsActor) {
    try {
      const named = core.registry.get(wsActor);
      if (!named || !core.registry.isLocal(named)) return reject('403 Forbidden');
      core.verifyActorToken(wsActor, actorToken(req));
      if (!peer) {
        const rec = core.registry.everywhere().find((r) => r.tmux?.windowId === windowId);
        if (rec) core.assertControl(wsActor, rec.id, 'terminal');
        // One of another host's is a session's there, or nobody's.
        else if (isAlias(windowId)) return reject('403 Forbidden');
      }
    } catch {
      return reject('403 Forbidden');
    }
  }

  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.on('pong', () => missed.delete(ws));
    // Protocol errors (e.g. a frame over maxPayload) must close this socket, not crash ah:
    // ws closes with 1009/1002 itself; an unhandled 'error' event would kill the process.
    ws.on('error', (err) => console.warn(`websocket closed on error: ${err.message}`));
    if (devlog.enabled) {
      const opened = performance.now();
      devlog.event('terminal', { phase: 'open', window: windowId, ...(host ? { host } : {}) });
      ws.on('close', (code, reason) => devlog.event('terminal', { phase: 'close', window: windowId, code, reason: reason.toString().slice(0, 200), sec: Math.round((performance.now() - opened) / 1000) }));
    }
    // Revoking this device's session closes its terminals too.
    ws.on('close', auth.track(caller, { close: () => ws.close(4401, 'signed out') }));
    if (peer) return proxyWs(peer, `/ws/${encodeURIComponent(windowId)}${url.search}`, ws);
    const cols = Number(url.searchParams.get('cols'));
    const rows = Number(url.searchParams.get('rows'));
    const device = (url.searchParams.get('device') ?? '').replace(/[^\w .-]/g, '').slice(0, 24) || 'browser';
    const client = clientId(url.searchParams.get('client'));
    // A window on another host: never one of this machine's, whatever becomes of it.
    (isAlias(windowId) ? elsewhere.terminal(ws, windowId, { cols, rows, device, client }) : attach(ws, windowId, cols, rows, device, client)).catch((err) => {
      console.error(err);
      ws.close(1011, 'attach failed');
    });
  });
}

// ---------- start

/** Read-only: is Tailscale Serve set up to forward to us? (ah never changes it.) */
async function serveStatus(port: number): Promise<string | null> {
  try {
    const { stdout } = await promisify(execFile)(tailscaleBin(), ['serve', 'status', '--json'], { timeout: 5000 });
    return servedAt(JSON.parse(stdout || '{}'), port);
  } catch {}
  return null;
}

// A tmux server for the sessions, its unit's when there is one (a boot where ah-tmux didn't
// start it, or one that died while ah was down): never one in ah's own cgroup if avoidable.
await Promise.all([gate.watch(), t.cleanupViewers(), t.bringServerBack()]);
// SQLite is the durable state now: deploy schema, import any pre-Prisma JSON
// once (idempotent), then seed the in-memory mirrors before the first tick.
// A failure here, after an update, is also said to the update's watchdog, which undoes it
// at once (server/update.ts).
await ensureMigrated().catch((err) => {
  updateFailedAtStartup(STATE_DIR, (err as Error).message);
  throw err;
});
// An update that added tables needs the database client regenerated, which only a
// fresh process loads: exit non-zero so the service manager starts ah again.
if ((await ensureClient().catch((err) => (console.error((err as Error).message), 'current'))) === 'regenerated') {
  console.error('ah updated its database client for the new schema; restarting to load it.');
  devlog.stopping('database client regenerated (exit 75)');
  process.exit(75);
}
// Before any conversation is read: the answers ah passed on in plain words are known by their runs.
recallPlain(await scheduler.toldPlainly().catch((err) => (console.warn('questions told before:', (err as Error).message), [])));
await importLegacyJson(getDb()).then(
  (c) => console.log('imported legacy state:', JSON.stringify(c)),
  (err) => console.error('legacy import failed:', err),
);
// Only now, with the schema current and legacy rows imported, read the
// sessions: fail closed rather than start with an empty registry, which would
// re-register live windows under new ids and orphan their links, queues and meta.
try {
  await core.registry.load();
} catch (err) {
  console.error(`Can't read ah's session registry: ${(err as Error).message}`);
  updateFailedAtStartup(STATE_DIR, `can't read the session registry: ${(err as Error).message}`);
  process.exit(1);
}
// What the last ah was making as it was stopped: the project's hook may still run. A big one takes a while to go;
// which there are is known before anybody can ask for one of them (git.ts, leftoverSettled).
keepMakingIn(join(STATE_DIR, 'making'));
void endUnfinished(await unfinished(), async (path) => {
  for (const w of await t.listWindows()) if ((await placeIn(path, w.path)) !== null) return true;
  return false;
});
// Before the first pass, which would take what the last ah left half started for sessions.
try {
  const never = await core.undoStartsCutShort();
  if (never.length) for (const row of await launches.open(core.registry.hostId ?? '')) if (never.includes(row.uid)) await neverStarted(row);
} catch (err) {
  console.error('starts the last ah was stopped in:', err);
}
await hosts.load();
// Unread, no project is known: agents' trust questions are yours until it can be.
await knownProjects
  .load(() => projectsBefore(core.registry.all(), (agent) => !!config.presets.find((p) => p.id === agent)?.trust))
  .catch((err) => console.error('trusted projects: reading them failed:', err));
await knownSpaces.load().catch((err) => console.error('trusted Spaces: reading them failed:', err));
await core.loadPrompts();
await elsewhere.load();
await notes.load().catch((err) => console.error('notes: reading the cursor failed:', err));
await notices.load().catch((err) => console.error('notices: reading what is open failed:', err));
const pruneNotices = () => notices.prune().catch((err) => console.error('notices: forgetting old ones failed:', err));
await pruneNotices();
setInterval(() => void pruneNotices(), 3600_000).unref();
// The Briefing mirror is kept by this hub's own retention, pruned on its own
// clock: a joined host asleep past its window, or pruning its own snapshots,
// does not take yesterday with it. Revoking a host purges its rows (hosts/store.ts).
if (!joined) {
  const pruneMirror = () => void briefingBackfill.prune(briefingRetention()).catch((err) => console.error('hosts: briefing prune:', err));
  pruneMirror();
  setInterval(pruneMirror, 3600_000).unref();
}
await spaces.load().catch((err) => console.error('spaces: reading spaces.json failed:', err));
// Continuations a restart interrupted: watched again, or marked failed if nothing launched.
await portable.recover().then(
  (r) => (r.resumed || r.failed) && console.log(`portable: ${r.resumed} continuation(s) resumed, ${r.failed} marked failed`),
  (err) => console.error('portable recovery failed:', err),
);
void migrations.recover().then((n) => n && console.log(`migrations: ${n} resumed`)).catch((err) => console.error('migration recovery failed:', err));
void migrations.sweep().catch(() => {});
setInterval(() => void migrations.sweep().catch(() => {}), 6 * 60 * 60_000).unref();
// A move this ah was stopped right after: its copy here is still to be put away.
// Once it's known what runs here: one that was stopped for a move is started again.
void core.tick().then(() => moves.settle(core.registry.hostId!)).catch((err) => console.error('hosts: what moved off this one:', err));
core.start();
// A task reserved by the last process should be assigned or released even if no client retries.
for (const row of await launches.open(core.registry.hostId ?? '').catch((err) => {
  console.error('reading open task launches:', err);
  return [];
})) {
  if (row.taskId) await settleHere(row).catch((err) => {
    if (!(err instanceof HttpError && err.code === CUT_SHORT.code)) console.error('settling task launch:', err);
  });
}
await uploadAge.load().catch(() => {});
checkouts.start();
review.start();
search.start();
uploadAge.start();
peers.start();
if (process.env.AH_USAGE !== '0') usage.start();

const server: Server = createServer(handle);
// No whole-request deadline: a long upload over a phone's link must not be cut at
// five minutes. Small bodies have their own timeout (readBody), uploads an idle one.
server.requestTimeout = 0;
// Whoever calls lets an idle connection go, never ah under them: closed after Node's 5 s, one could
// be closing as the app's next request went out on it, which then failed ("Connection reset by
// peer") and, a POST, wasn't tried again. Longer than callers keep one (curl, under the app on
// Linux, 118 s; Go's proxies, as Tailscale Serve is, 90 s).
server.keepAliveTimeout = 125_000;
await mkdir(UPLOAD_DIR, { recursive: true, mode: 0o700 }).catch(() => {});
void sweepParts(UPLOAD_DIR).catch(() => {});
server.on('upgrade', upgrade);
server.listen(PORT, HOST, async () => {
  const { port } = server.address() as AddressInfo;
  const where = HOST.includes(':') ? `[${HOST}]` : HOST;
  console.log(`ah listening on http://${where}:${port}`);
  void promisify(execFile)('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, timeout: 3000 })
    .then((r) => r.stdout.trim(), () => null)
    .then((commit) => devlog.started({ port, host: HOST, commit, systemd: !!process.env.INVOCATION_ID }));
  if (!auth.enabled) {
    console.warn('⚠ auth is off ("auth": {"mode": "off"}): anyone who can reach this port gets a shell.');
  } else if (!auth.enrolled && !joined) {
    const code = auth.issueCode('startup');
    console.log(`\n  Set up your first device: on this machine, open http://localhost:${port} (by that name: passkeys don't work on 127.0.0.1)\n  and enter this one-time code (valid 10 minutes):\n\n      ${code}\n\n  Need another later? Run \`node bin/ah.js auth code\` on this machine.\n`);
  }
  const exposed = await serveStatus(port);
  console.log(exposed ? `Reachable on your tailnet at ${exposed} (tailscale serve)` : 'Not on your tailnet yet: run `node bin/ah.js setup tailscale` once.');
  console.log(`config: ${CONFIG_PATH}`);
  runner?.start();
  if (process.env.AH_PREVIEW_PUBLISH !== '0') await removeStaleMappings(config.preview.ports);
  await syncPreviews().catch((err) => console.warn('previews:', err));
  setInterval(() => void syncPreviews().catch(() => {}), 15_000).unref();
  // An agent CLI updated since last time shows its new modes and efforts; then hourly
  // (an unchanged version isn't read again). Off in tests: they don't run real CLIs.
  if (process.env.AH_HARNESS_CHECK !== '0') {
    setTimeout(() => void core.checkHarnesses().catch((err) => console.warn('agents:', err)), 3000).unref();
    setInterval(() => void core.checkHarnesses().catch(() => {}), 3600_000).unref();
  }
});

/** This machine's connection to the hub it joined. */
const runner: Runner | null = joined
  ? new Runner({
      joined,
      info: async () => ({
        name: joined.name || hostName(),
        os: process.platform,
        version: await promisify(execFile)('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, timeout: 3000 }).then((r) => r.stdout.trim(), () => null),
        features: features(),
        agents: core.presets().map((p) => ({ id: p.id, name: p.name, available: core.presetAvailable(p.id) })),
        roots: joined.roots.map(shortPath),
        presets: await core.current().then(hostOffers, () => undefined),
        // What runs: the commit this server loaded, as its own Version says (api/system.ts).
        commit: (await thisUpdate.running())?.commit ?? null,
        updates: config.updatesFromHub,
        lastUpdate: hostLastUpdate(STATE_DIR),
      }),
      connected: () => void tellHubNow().catch((err) => console.error('hub:', err)),
      sayState: tellHubNow,
      ops: operations({
        local: () => ({ origin: `http://127.0.0.1:${ahPort()}`, headers: { authorization: `Bearer ${auth.localToken}`, 'x-ah-hub-call': HUB_CALL } }),
        roots: joined.roots,
        registry: core.registry,
        launches,
        settleLaunch: settleHere,
        say: (uid, text, o) => core.send(uid, text, o.enter, undefined, { id: o.id, prompt: o.prompt, sessions: o.sessions, remember: false, actorUid: o.actor, said: o.said, owner: o.person || o.open, person: o.person, device: o.device, unattended: o.unattended }),
        windowOf: async (uid) => {
          const w = (await core.tick()).windows.find((x) => x.uid === uid);
          return w ? { id: w.id, epoch: await tmuxEpoch(), cwd: expandHome(w.cwd) } : null;
        },
        shellOf: async (uid) => {
          const shell = await terminals.get(uid);
          return shell ? { id: shell.id, epoch: await tmuxEpoch() } : null;
        },
        listensOn,
        search: async (params, lineage) => {
          const keys = lineage ? new Set(await portable.lineageKeys(lineage)) : null;
          return search.search({ ...params, refs: keys ? params.refs?.filter((r) => keys.has(r)) : params.refs }, AbortSignal.timeout(HUB_WAITS_MS));
        },
        briefing: (request) => briefing.page(core.registry.hostId!, request),
        said: saidHere,
        transcript: transcriptHere,
        offered: (offer) => offers.get(offer) ?? null,
        subagentOf: async (rec, id) => {
          const ref = rec.harness === 'claude' ? `claude:${rec.harnessId}:${id}` : `${rec.harness}:${id}`;
          const root = await core.rootOfSubagent(ref);
          return root && root === rec.harnessId ? ref : null;
        },
        attach: (ws, id, o) => attach(ws, id, o.cols, o.rows, o.device.replace(/[^\w .-]/g, '') || 'browser', clientId(o.client)),
        move: joinedEnd,
        open: (stream) => runner!.open(stream),
        update: { apply: thisUpdate.apply, allowed: () => config.updatesFromHub, now: async () => ({ commit: (await thisUpdate.running())?.commit ?? null, lastUpdate: hostLastUpdate(STATE_DIR) }) },
      }),
    })
  : null;

/** This tmux server: window numbers start over with the next one. */
async function tmuxEpoch(): Promise<string> {
  return (await t.tmux('display-message', '-p', '#{pid}-#{start_time}')).trim();
}

let telling = Promise.resolve();
let toTell: State | null = null;

/**
 * A pass's state, to the hub this machine joined. One at a time, so an older pass is never said
 * after a newer one; only the latest, when several wait.
 */
function tellHub(state: State): void {
  if (!runner?.connected) return;
  const waiting = toTell !== null;
  toTell = state;
  if (waiting) return;
  telling = telling.then(async () => {
    const { windows, history } = toTell!;
    toTell = null;
    const listed = new Set(windows.map((w) => w.uid));
    // As of that pass: one that came up since is still on its way, not gone.
    const starting = core.registry.all().filter((r) => r.lifecycle === 'starting' || (r.lifecycle === 'live' && !listed.has(r.id))).map((r) => r.id);
    // With no tmux server there are no windows, and no numbers to tell apart. One can hold only shells
    // of sessions that ended (attachedTerminal.ts), which aren't listed.
    const epoch = await tmuxEpoch().catch(() => '');
    const cut = new Map(interruptions.list().map((s) => [s.uid, s]));
    const past: Past[] = history
      .filter((h) => h.kind === 'ended' && !cut.has(h.ref) && (h.worktree || h.fork || h.continued))
      .map((h) => ({ uid: h.ref, worktree: h.worktree, fork: h.fork, continued: h.continued, interrupted: null }));
    for (const { uid, title: _t, harness: _h, cwd: _c, queued, ...i } of cut.values()) {
      const h = history.find((x) => x.ref === uid);
      past.push({ uid, worktree: h?.worktree ?? null, fork: h?.fork ?? null, continued: h?.continued ?? null, interrupted: { ...i, queued, reviving: !i.failed && revival.reviving(i.incident) } });
    }
    runner.tellState({ epoch, windows, starting, ...(past.length ? { past } : {}) });
  }).catch((err) => console.error('hub:', err));
}

/** What runs here as of now, said before this resolves. (A pass tells the hub itself.) */
async function tellHubNow(): Promise<void> {
  await core.tick();
  await telling;
}
// Each capture here, pushed to the hub as it happens: the new turn's row and
// the previous turn's, whose counts it just made known. One session's pushes
// go in capture order, so an older frame can't land after a newer one and
// undo its counts. Not connected, or nothing to show: nothing is queued, and
// the hub's pull on the next connection heals it.
if (runner) {
  const pushing = new Map<string, Promise<void>>();
  core.onSnapshotCaptured = (uid, snapshotId) => {
    const before = pushing.get(uid) ?? Promise.resolve();
    const next = before.catch(() => {}).then(async () => {
      const source = core.registry.hostId;
      if (!source || !runner.connected) return;
      runner.tellBriefing(source, await briefing.captured(uid, snapshotId));
    }).catch((err) => console.error('hub: briefing push:', err));
    pushing.set(uid, next);
    void next.then(() => { if (pushing.get(uid) === next) pushing.delete(uid); });
  };
}
if (runner) core.afterTick.add((state) => tellHub(state));
if (runner) core.afterTick.add((state) => runner.tellOffers(hostOffers(state)));

/** What can be started here, as this machine's hub is told it. */
function hostOffers(state: State): HostPreset[] {
  return offersOf(state.presets, (p) => harnesses.probe(p.id, p.command)?.version ?? null);
}

/**
 * How long a stop waits for a start: most take under a second, one that makes a worktree a few. What
 * comes after it takes 15 s at most (answers 1, typing 6, previews 3, writing down 5). systemd allows 90
 * in all; launchd 20, then it kills.
 */
const START_MS = process.platform === 'darwin' ? 3_000 : 15_000;
let stopping = false;
// Graceful shutdown is part of crash persistence: session records are written
// fire-and-forget during ticks, so exiting in 200ms could truncate the very
// rows a post-restart resume needs. Stop the ticker, then drain them (bounded).
async function shutdown(sig: string) {
  if (stopping) process.exit(1); // second signal: out now
  stopping = true;
  console.log(`ah shutting down (${sig})`);
  devlog.stopping(sig);
  server.close();
  // A start under way is finished and answered: stopped halfway, its agent never comes. While every
  // part still runs, and before the hub's link goes: it may be the one that asked.
  launches.stop();
  core.stopStarting();
  scheduler.stop();
  uploadAge.stop();
  search.stop();
  storageReader.close();
  await settledWithin(() => [...launches.underway(), ...core.starts], START_MS);
  await unanswered.quiet(1000);
  for (const ws of wss.clients) ws.close(1001, 'server shutting down');
  runner?.stop();
  hostLinks.close();
  core.stop();
  // A message halfway into an agent's box is finished first: a paste and its Enter, pressed again
  // when it didn't take, need less than this.
  await core.typingDone(6000);
  checkouts.stop();
  review.stop();
  await drafts.save();
  // Unpublish preview ports; a crash leaves them for removeStaleMappings at the next start.
  await Promise.race([previews.stopAll(), new Promise((r) => setTimeout(r, 3000))]);
  const drain = (async () => {
    await elsewhere.settled();
    core.registry.flush();
    await core.registry.settled();
    // A tick that was already in flight may have dirtied the registry after
    // the first flush; a second round catches its write too.
    core.registry.flush();
    await core.registry.settled();
    // Answered already, perhaps not on disk yet: a Space renamed or removed, a device registered.
    await Promise.all([spaces.flushed(), apns.settled(), relay.settled(), core.push.settled()]);
  })().catch((err) => console.error('shutdown drain failed:', err));
  await Promise.race([drain, new Promise((r) => setTimeout(r, 5000))]);
  process.exit(0);
}

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => void shutdown(sig));
}
