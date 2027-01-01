// Sessions coming and going: starting one (in a new project or worktree), resuming,
// forking, ordering, pinning and forgetting. Launch rules are launch.ts's and core.ts's.
import * as t from '../tmux.ts';
import { withCatalog } from '../catalog.ts';
import { expandHome } from '../config.ts';
import { defaultName, resolveDir } from '../core.ts';
import { DomainError } from '../errors.ts';
import { acceptedOf } from '../migrate/manifest.ts';
import { carriesWork } from '../features.ts';
import { bringOf } from '../hosts/moveEnds.ts';
import { mayManageTask, type TaskStore } from '../fleet/tasks.ts';
import { dirStatus, makeDir } from '../files.ts';
import { initRepo, projectId } from '../git.ts';
import { repoIdentity } from '../checkouts/git.ts';
import type { CheckoutsService } from '../checkouts/service.ts';
import { actorUid, byPerson, HttpError, MESSAGE_BODY, MESSAGE_MAX, ownerAsks, readJson, saysWho, send, str } from '../http.ts';
import { sessionName } from '../names.ts';
import { buildLaunch, loosens, resolvePermissionMode, plainArgs } from '../launch.ts';
import { canonicalProjectDir, projectOf, shortPath } from '../sessions.ts';
import { givesControl, houseRole, resolveSpawnSupervision, supervisionOf, PERSON_ONLY } from '../supervision.ts';
import { spaceName } from '../spaces/model.ts';
import type { AttachedTerminals } from '../attachedTerminal.ts';
import type { Config, Preset } from '../config.ts';
import type { Core } from '../core.ts';
import type { SpacesService } from '../spaces/service.ts';
import { decision, namedByHub, yoursOnly } from '../hosts/decision.ts';
import type { Elsewhere } from '../hosts/elsewhere.ts';
import type { Moves } from '../hosts/move.ts';
import type { Places } from '../hosts/places.ts';
import { fingerprint, NotAsked, type Launches, type LaunchRow } from '../hosts/launches.ts';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { route, type Audit, type Route } from './router.ts';
import { markYours, withYoursMeta } from '../yours.ts';
import { isUnknown } from '../envelope.ts';

/** `hidden`: removed Spaces' folders (server/spaces), short paths. */
export async function projectSuggestions(config: Config, windowPaths: string[], hidden: Set<string> = new Set()): Promise<string[]> {
  // A window can outlive its folder (deleted under the shell): nothing to start a session in.
  // Never offer ephemeral cache dirs or managed worktree folders.
  const out = new Set<string>(
    windowPaths
      .map(canonicalProjectDir)
      .filter((p) => !p.includes('/.cache/') && existsSync(expandHome(p))),
  );
  // The Spaces folder is a project root: each plain Space is a folder in it.
  for (const root of [...config.projectRoots, ...(config.spaces ? [config.spaces.root] : [])]) {
    const dir = expandHome(root);
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (e.isDirectory() && !e.name.startsWith('.')) out.add(shortPath(join(dir, e.name)));
    }
  }
  out.add('~');
  return [...out].filter((p) => !hidden.has(p));
}

export type LifecycleRouteDeps = {
  audit: Audit;
  checkouts: CheckoutsService;
  config: Config;
  core: Core;
  elsewhere: Elsewhere;
  places: Places;
  moves: Moves;
  launches: Launches;
  fleetTasks: TaskStore;
  /** How a start this ah wrote down and then stopped in the middle of ended. */
  settleHere: (row: LaunchRow) => Promise<Record<string, unknown>>;
  spaces: SpacesService;
  terminals: AttachedTerminals;
  external: import('../external/service.ts').ExternalRegistry;
  /** Auto-subscribes a newly started Chief of Staff to Space worker events (waiting / finished). */
  subscribeChief?: (o: { uid: string; space: string | null }) => Promise<void>;
};

/** What a client calls this start or fork, to ask about it again when its answer is lost. */
function requestIdOf(body: Record<string, unknown>): string | null {
  if (body.requestId === undefined) return null;
  const id = str(body.requestId, 'requestId', 64);
  if (!/^[\w-]{8,64}$/.test(id)) throw new HttpError(400, 'invalid requestId');
  return id;
}

/** Writes what a start did to the audit log, for the route that was asked. */
type Log = (event: string, detail: Record<string, unknown>) => void;
type ReserveTask = (space: string | null) => Promise<void>;

/**
 * Where a session is asked to run: a host's id, or null for this one. Constraints ah can't
 * keep yet are refused: ignored, the session would run somewhere it was told not to.
 */
function placementOf(body: Record<string, unknown>): string | null {
  for (const k of ['source', 'requires']) if (body[k] !== undefined) throw new HttpError(400, `${k} isn't supported yet`, 'placement_unsupported');
  const p = body.placement;
  if (p === undefined || p === null) return null;
  if (typeof p !== 'object' || Array.isArray(p)) throw new HttpError(400, 'placement must be an object');
  const { hostId, ...others } = p as Record<string, unknown>;
  if (Object.keys(others).length) throw new HttpError(400, `placement.${Object.keys(others)[0]} isn't supported yet`, 'placement_unsupported');
  const id = str(hostId, 'placement.hostId', 64).trim();
  // Nowhere in particular isn't "here".
  if (!id) throw new HttpError(400, 'placement.hostId required');
  return id;
}

export function lifecycleRoutes({ audit, checkouts, config, core, elsewhere, places, moves, launches, fleetTasks, settleHere, spaces, terminals, subscribeChief, external }: LifecycleRouteDeps): Route[] {
  /** Starts a session on this machine: what `POST /api/windows` answers. */
  const start = async (req: IncomingMessage, body: Record<string, unknown>, uid: string, log: Log, reserveTask?: ReserveTask, person = false): Promise<Record<string, unknown>> => {
    const preset = await withCatalog(core.preset(str(body.preset, 'preset', 40)));
    const asked = str(body.cwd ?? '~', 'cwd', 1024).trim() || '~';
    // A new project: one new folder inside an existing one, within the file roots.
    let created = false;
    if (body.create && (await dirStatus(asked)) === 'new') {
      const dir = await makeDir(asked);
      created = true;
      if (body.git) await initRepo(dir);
      log('project.create', { path: dir, git: !!body.git });
    }
    const cwd = await resolveDir(asked);
    const session = t.sanitizeSessionName(str(body.session || config.defaultSession, 'session', 64));
    if (!session) throw new HttpError(400, 'invalid session');
    const name = sessionName(body.label ?? '', 'label', ownerAsks(req)) || defaultName(preset, cwd);
    // Structured launch options (F42): mode/model ids plus a free-form tail.
    const mode = body.mode === undefined ? undefined : str(body.mode, 'mode', 40);
    const model = body.model === undefined ? undefined : str(body.model, 'model', 80);
    const effort = body.effort === undefined ? undefined : str(body.effort, 'effort', 20);
    const extraArgs = body.extraArgs === undefined ? undefined : str(body.extraArgs, 'extraArgs', 2048);
    const actor = actorUid(req);
    if (actor) refuseForAgent(actor, preset, body, core.registry.hostId);
    const resumingInPlace = !!(body.resume && preset.resume);
    // Automatic isolation & atomic exclusive writer ownership (docs/spec/18-checkouts.md).
    const explicitSpace =
      typeof body.space === 'string' && body.space.trim()
        ? spaces.nameNow(spaceName(body.space.trim()))
        : undefined;
    if (explicitSpace && !(await spaces.has(explicitSpace))) throw new HttpError(404, `no Space called ${explicitSpace} on this host`, 'space_not_found');
    const requestedSup = body.supervision && typeof body.supervision === 'object' && !Array.isArray(body.supervision)
      ? (body.supervision as Record<string, unknown>)
      : null;
    // '' puts it in no Space, even when its project is attached to one.
    const noSpace = body.space === '';
    const effectiveTargetSpace = noSpace ? null : (explicitSpace ?? core.spaceOfDir(cwd));
    const supervision = resolveSpawnSupervision({
      // Asked by the hub: whose it is, the hub keeps.
      actorUid: decision.getStore() ? null : actor,
      targetUid: uid,
      requested: requestedSup,
      graph: core.supervisionGraph(),
      targetSpace: effectiveTargetSpace,
    });
    const assignedSpace = explicitSpace ?? (supervision?.space && supervision.space !== effectiveTargetSpace ? supervision.space : undefined);
    const spaceLookup = assignedSpace ?? effectiveTargetSpace;
    if (reserveTask) await reserveTask(spaceLookup);
    const explicitWorktree = typeof body.worktree === 'boolean' ? body.worktree : undefined;
    const acquired = await checkouts.acquireForLaunch({
      uid,
      preset,
      cwd,
      name,
      creatingDir: created,
      resumingInPlace,
      explicitWorktree,
    });
    // Prepare Space context snapshot, canonical AH_SPACE* env vars, and harness-native CLI flags
    // (e.g. `--add-dir <contextDir>` / `--append-system-prompt` / `--rules`) before launching.
    const preparedSpace = spaceLookup
      ? await spaces.prepareSessionContext(spaceLookup, acquired.cwd, { explicit: true }).catch(() => null)
      : null;
    const spaceContextEnv: Record<string, string> = preparedSpace
      ? { ...preparedSpace.env }
      : assignedSpace
        ? { AH_SPACE: assignedSpace }
        : {};
    // Asked by the hub: what it says this session is, for its agent to know.
    const house = decision.getStore() ? houseRole(body.house) : null;
    const launchPointer = core.composeLaunchPointer({
      spacePointer: preparedSpace?.shouldInjectPrompt ? preparedSpace.pointer : core.housePointer({ 'ah.house': house }),
      supervision: house ?? supervision,
      spaceName: spaceLookup,
      hasMcp: !!preset.mcp,
    });
    const launchMcp = core.mcpLaunchOptions(preset);
    const plan = buildLaunch(preset, {
      mode,
      model,
      effort,
      extraArgs,
      resume: resumingInPlace ? true : undefined,
      ...(preparedSpace?.shouldAddDir || launchPointer
        ? {
            spaceContext: {
              ...(preparedSpace?.shouldAddDir ? { addDir: preparedSpace.contextDir } : {}),
              ...(launchPointer ? { pointer: launchPointer } : {}),
            },
          }
        : {}),
      ...(launchMcp ? { mcp: launchMcp } : {}),
    });
    const command = plan.command;
    const launchMeta = { ...plan.meta };
    const order = core.nextOrder();
    let out: { uid: string; windowId: string };
    try {
      out = await core.launch({
        uid,
        preset,
        cwd: acquired.cwd,
        session,
        name,
        command,
        env: { ...acquired.env, ...spaceContextEnv },
        addedSpace: preparedSpace?.added,
        // "Trust the folder automatically": ah accepts the agent's folder-trust prompt, in a project you've trusted, and Claude Code's about the Space's folder in a Space you have (Core.acceptTrust, acceptSpace).
        meta: withYoursMeta(person, {
          ...launchMeta,
          ...(acquired.worktree ? { 'ah.worktree': acquired.worktree } : {}),
          ...(acquired.checkoutId ? { 'ah.checkoutId': acquired.checkoutId } : {}),
          ...(body.trust === true && preset.trust ? { 'ah.launch.trust': true } : {}),
          ...(supervision ? { 'ah.supervision': supervision } : {}),
          ...(house ? { 'ah.house': house } : {}),
          ...(reserveTask ? { 'ah.space': spaceLookup ?? '' } : assignedSpace ? { 'ah.space': assignedSpace } : noSpace ? { 'ah.space': '' } : {}),
          'ah.order': order,
        }),
        setup: acquired.setup,
      });
    } catch (err) {
      await acquired.rollback();
      throw err;
    }
    log('session.create', { window: out.windowId, uid: out.uid, preset: preset.id, cwd: acquired.cwd, branch: acquired.worktree?.branch, checkoutId: acquired.checkoutId, ...(body.trust === true && preset.trust ? { trust: true } : {}) });
    if (supervision?.role === 'chief' && body.autoSubscribe !== false && subscribeChief) {
      await subscribeChief({ uid: out.uid, space: supervision.space ?? assignedSpace ?? null }).catch((err) =>
        console.warn(`chief auto-subscribe (${out.uid}):`, err),
      );
    }
    await core.refreshTmuxPath();
    return {
      id: out.windowId,
      uid: out.uid,
      ...(acquired.checkoutId ? { checkoutId: acquired.checkoutId } : {}),
      ...(acquired.worktree ? { worktree: acquired.worktree.path, branch: acquired.worktree.branch } : {}),
    };
  };

  /** On another host of this House (server/hosts): what's decided here is, then that host starts it. */
  const startElsewhere = async (req: IncomingMessage, hostId: string, requestId: string, body: Record<string, unknown>, log: Log, reserveTask?: ReserveTask, person = false) => {
    const actor = actorUid(req);
    const presetId = str(body.preset, 'preset', 40);
    const requested = body.supervision && typeof body.supervision === 'object' && !Array.isArray(body.supervision) ? (body.supervision as Record<string, unknown>) : null;
    if (actor) refuseForAgent(actor, config.presets.find((p) => p.id === presetId) ?? null, body, hostId);
    const space = typeof body.space === 'string' && body.space.trim() ? spaces.nameNow(spaceName(body.space.trim())) : null;
    if (space && !(await spaces.has(space))) throw new HttpError(404, `no Space called ${space} on this host`, 'space_not_found');
    const { taskId: _, startEarly: _early, ...there } = body;
    return elsewhere.start({
      log,
      hostId,
      requestId,
      fingerprint: fingerprint(body),
      actor,
      person,
      body: { ...there, preset: presetId, cwd: str(body.cwd ?? '~', 'cwd', 1024).trim() || '~' },
      ...(reserveTask ? { beforeStart: (meta) => reserveTask(typeof meta['ah.space'] === 'string' ? meta['ah.space'] || null : null) } : {}),
      meta: (uid) => {
        // In no Space unless it's put in one: its folder says nothing about the projects here.
        const supervision = resolveSpawnSupervision({ actorUid: actor, targetUid: uid, requested, graph: core.supervisionGraph(), targetSpace: space });
        const inSpace = space ?? supervision?.space ?? null;
        const chief = presetId !== 'shell' && !supervision?.managedBy ? core.chiefOwning(inSpace) : null;
        const owned = chief ? { ...supervision, managedBy: chief } : supervision;
        return withYoursMeta(person, { 'ah.order': core.nextOrder(), 'ah.space': inSpace ?? '', ...(owned ? { 'ah.supervision': owned } : {}) });
      },
    });
  };

  /** Who controls whom is a person's to say, or a session's among its own (supervision.ts): not a caller's nobody can name, which could make any session the one that answers another. */
  const handsControl = (req: IncomingMessage, uid: string | null, patch: unknown) => {
    const current = uid ? supervisionOf(core.registry.get(uid)?.meta as Record<string, unknown> | undefined) : null;
    if (patch && typeof patch === 'object' && !actorUid(req) && !ownerAsks(req) && !decision.getStore() && givesControl(current, patch as Record<string, unknown>))
      throw new HttpError(403, yoursOnly('say which session supervises another'), PERSON_ONLY);
  };

  /** What a session may not give one it starts: permissions only you decide. */
  const refuseForAgent = (actor: string, preset: Preset | null, body: Record<string, unknown>, hostId: string | null) => {
    if (body.preset === 'shell' && !decision.getStore()) core.assertShellAt(actor, hostId);
    const mode = typeof body.mode === 'string' ? body.mode : undefined;
    const resolvedMode = preset && resolvePermissionMode(preset, mode);
    if (resolvedMode?.dangerous) {
      throw new HttpError(403, 'only the human user may launch a session in a dangerous/bypass permission mode', 'upward_control_denied');
    }
    // The folder's last conversation, whoever's it is: one it may take up, it resumes by its id.
    if (body.resume) throw new HttpError(403, yoursOnly('go on with a folder’s last conversation'), PERSON_ONLY);
    const actorSup = core.supervisionGraph().get(actor);
    if (body.trust === true && actorSup?.managedBy && actorSup.role !== 'chief') {
      throw new HttpError(403, 'supervised worker sessions cannot auto-accept folder trust prompts', 'upward_control_denied');
    }
  };

  return [
    route('GET', /^\/api\/projects$/, async ({ res }) => {
      const state = await core.current();
      return send(res, 200, await projectSuggestions(config, [...new Set(state.windows.map((w) => w.projectPath))], spaces.hiddenPaths()));
    }),
    // The new-session form asks before it offers to create a folder.
    route('GET', /^\/api\/dir$/, async ({ res, url }) => {
      const path = (url.searchParams.get('path') ?? '').trim().slice(0, 1024) || '~';
      const state = await dirStatus(path);
      const repo = state === 'dir' ? await repoIdentity(expandHome(path)) : null;
      // "No repository" would be a guess, and a new session's checkout and its setup hang on it.
      if (repo?.unread) throw new HttpError(503, 'Git didn’t answer for this folder just now. Try again.', 'git_unanswered');
      return send(res, 200, {
        state,
        root: shortPath(expandHome(config.projectRoots[0] ?? '~')),
        git: repo?.isGit ?? false,
        hasHead: repo?.hasHead ?? false,
        // Whether a session starts in a checkout of its own here unless it's told otherwise: what the switch shows untouched.
        isolates: config.checkouts.autoIsolate,
        // Which project it is, as any other machine's ah would say it (hosts/places.ts).
        project: state === 'dir' ? await projectId(expandHome(path)) : null,
      });
    }),
    route('POST', /^\/api\/windows$/, async ({ req, res, caller }) => {
      const body = await readJson(req);
      const taskId = body.taskId;
      const startEarly = body.startEarly;
      if (startEarly !== undefined && typeof startEarly !== 'boolean') throw new HttpError(400, 'startEarly must be a boolean', 'invalid_task');
      if (startEarly && taskId === undefined) throw new HttpError(400, 'startEarly requires a taskId', 'invalid_task');
      if (taskId !== undefined) {
        if (typeof taskId !== 'string' || !/^tk-[0-9a-f]{8}$/.test(taskId)) {
          throw new HttpError(400, 'taskId must be a task id (tk-xxxxxxxx)', 'invalid_task');
        }
        if (body.create) throw new HttpError(400, 'start a session for this task in an existing folder', 'task_with_new_folder');
      }
      handsControl(req, null, body.supervision);
      // An agent takes its first message, a conversation, its settings as arguments: free ones are the owner's.
      if (body.extraArgs !== undefined && !ownerAsks(req)) {
        const preset = config.presets.find((p) => p.id === body.preset);
        const plain = preset && plainArgs(preset, str(body.extraArgs, 'extraArgs', 2048));
        if (!plain) throw new HttpError(403, yoursOnly('start an agent with arguments of your own'), PERSON_ONLY);
        delete body.extraArgs;
        Object.assign(body, plain);
      }
      // Going on with a conversation from here in a looser mode than its agent's own.
      if (body.resume && typeof body.mode === 'string' && !ownerAsks(req)) {
        const preset = config.presets.find((p) => p.id === body.preset);
        if (loosens(preset ?? { id: String(body.preset), modes: [] }, null, (preset && resolvePermissionMode(preset, body.mode)?.id) ?? body.mode)) throw new HttpError(403, yoursOnly('let a session do more without asking'), PERSON_ONLY);
      }
      let hostId = placementOf(body);
      // A session that names no host means its own machine, wherever this is answered.
      const actor = actorUid(req);
      const by = hostId ? undefined : core.registry.get(actor ?? '');
      if (by && !core.registry.isLocal(by)) {
        hostId = by.hostId!;
        body.cwd ??= by.cwd;
      }
      const requestId = requestIdOf(body) ?? randomUUID();
      const reserveTask: ReserveTask | undefined = taskId === undefined ? undefined : async (space) => {
        await fleetTasks.reserveForLaunch({
          id: taskId,
          requestId,
          space,
          startEarly,
          isLive: (uid) => {
            const lifecycle = core.registry.get(uid)?.lifecycle;
            return lifecycle === 'live' || lifecycle === 'starting';
          },
          authorize: (task) => {
            if (actor && !mayManageTask(actor, task, core.supervisionGraph())) {
              throw new HttpError(403, 'you cannot assign a task you do not own or supervise', 'upward_control_denied');
            }
          },
        }).catch((err) => {
          // No host was asked. Retry under the same id, checking permissions and predecessors again.
          if (err instanceof DomainError && err.code === 'task_waiting') throw new NotAsked(err.status, err.message, err.code);
          throw err;
        });
        // Keep the early-start decision even if the host's answer is lost.
        if (startEarly) audit(req, 'fleet.task.start_early', { taskId, requestId });
      };
      // From this host's hub: it named the session, and has decided about its Space and supervision.
      const named = namedByHub(body).uid ?? null;
      const log: Log = (event, detail) => audit(req, event, taskId && event === 'session.create'
        ? { ...detail, taskId, ...(startEarly ? { startEarly, requestId } : {}) }
        : detail);
      // Yours only: where an agent starts its workers says nothing about where you work.
      const started = async (out: Record<string, unknown>) => {
        if (!actor && !decision.getStore()) await places.used(hostId ?? core.registry.hostId ?? '', shortPath(expandHome(String(body.cwd ?? '~')))).catch((err) => console.error('hosts: where this started:', err));
        return send(res, 201, out);
      };
      if (hostId && hostId !== core.registry.hostId) return await started(await startElsewhere(req, hostId, requestId, body, log, reserveTask, byPerson(req, caller)));
      const uid = named ?? core.registry.freshId();
      // One without a name of its own gets one: a stop finishes what's under way, its worktree too.
      return await started(await launches.once({ requestId, uid, hostId: core.registry.hostId ?? '', fingerprint: fingerprint(body) }, () => start(req, body, uid, log, reserveTask, byPerson(req, caller)), settleHere));
    }),
    // Sessions are addressed by registry id, or `harness:harnessId` for discovered history.
    route('POST', /^\/api\/sessions\/([\w:.-]{1,80})\/resume$/, async ({ req, res, m, caller }) => {
      core.assertControl(actorUid(req), m[1], 'resume');
      const out = await core.resume(m[1], { inPlace: true });
      if (out.resumed && byPerson(req, caller)) markYours(core.registry, out.uid);
      if (out.resumed) audit(req, 'session.resume', { ref: m[1], window: out.windowId, ...(out.left ? { left: out.left } : {}) });
      return send(res, out.resumed ? 201 : 200, { id: out.windowId, uid: out.uid, resumed: out.resumed, ...(out.left ? { left: out.left } : {}) });
    }),
    // Fork (F36): what the dialog needs, then the fork itself.
    route('GET', /^\/api\/sessions\/([\w:.-]{1,80})\/fork-info$/, async ({ res, m }) => {
      return send(res, 200, await core.forkInfo(m[1]));
    }),
    route('POST', /^\/api\/sessions\/([\w:.-]{1,80})\/fork$/, async ({ req, res, m, caller }) => {
      const actor = actorUid(req);
      core.assertControl(actor, m[1], 'fork');
      const body = await readJson(req, MESSAGE_BODY);
      const opt = (k: string, max: number) => (body[k] === undefined ? undefined : str(body[k], k, max).trim() || undefined);
      const mode = opt('mode', 40);
      if (actor && mode) {
        const info = await core.forkInfo(m[1]).catch(() => null);
        const preset = info?.harness ? config.presets.find((p) => p.id === info.harness) : undefined;
        if (preset && resolvePermissionMode(preset, mode)?.dangerous) {
          throw new HttpError(403, 'only the human user may fork a session into a dangerous/bypass permission mode', 'upward_control_denied');
        }
      }
      if (opt('prompt', MESSAGE_MAX) && isUnknown(saysWho(req))) await external.allowClaim();
      const requestId = requestIdOf(body);
      const uid = namedByHub(body).uid ?? core.registry.freshId();
      const fork = async () => {
        const out = await core.fork(m[1], { name: body.name === undefined ? undefined : sessionName(body.name, 'name', ownerAsks(req)) || undefined, prompt: opt('prompt', MESSAGE_MAX), by: saysWho(req), model: opt('model', 80), effort: opt('effort', 20), mode, owner: ownerAsks(req), person: byPerson(req, caller), ...namedByHub(body), uid });
        audit(req, 'session.fork', { ref: m[1], uid: out.uid, window: out.id, branch: out.branch });
        return out;
      };
      // Refused, nothing was made: asking again is a first time.
      const once = () => fork().catch((err) => { throw err instanceof DomainError ? new NotAsked(err.status, err.message, err.code) : err; });
      return send(res, 201, await launches.once({ requestId: `fork:${m[1]}:${requestId ?? randomUUID()}`, uid, hostId: core.registry.hostId ?? '', fingerprint: fingerprint(body) }, once, settleHere));
    }),
    // To another host of this House, under its own uid (server/hosts/move.ts).
    route('POST', /^\/api\/sessions\/([\w-]{1,40})\/move$/, async ({ req, res, m, caller }) => {
      core.assertControl(actorUid(req), m[1], 'move');
      const body = await readJson(req);
      const hostId = str(body.hostId, 'hostId', 64).trim();
      const cwd = body.cwd === undefined || body.cwd === null ? null : str(body.cwd, 'cwd', 1024).trim() || null;
      // `prepare`: the other machine makes the folder it proposed for it (movePrepare).
      // `accepted`: the warnings that were shown, by their `state` (moveAccepted).
      const prepare = body.prepare === true;
      // `bring`: with its unfinished work, and of what looks like a secret only the files `secrets`
      // names, and only when a person ticked them (moveWork).
      const asked = carriesWork() && body.bring && typeof body.bring === 'object' ? { secrets: bringOf(body.bring)!.secrets ?? [] } : undefined;
      if (body.preview === true) return send(res, 200, await moves.preview(m[1], hostId, cwd, prepare, asked, byPerson(req, caller)));
      const out = await moves.move(m[1], hostId, { cwd, acceptWarnings: body.acceptWarnings === true, accepted: acceptedOf(body.accepted), prepare, bring: asked, person: byPerson(req, caller) });
      audit(req, 'session.move', { uid: m[1], host: hostId, cwd: out.cwd, resumed: out.resumed, ...(out.brought ? { brought: out.brought } : {}) });
      return send(res, 200, out);
    }),
    route('POST', /^\/api\/sessions\/([\w-]{1,40})\/pin$/, async ({ req, res, m }) => {
      core.assertControl(actorUid(req), m[1], 'pin');
      core.setPinned(m[1], (await readJson(req)).pinned !== false);
      return send(res, 200, { ok: true });
    }),
    // Supervision role, owner, alert muting & tags (server/supervision.ts).
    route('PUT', /^\/api\/sessions\/([\w-]{1,40})\/supervision$/, async ({ req, res, m }) => {
      const body = await readJson(req);
      handsControl(req, m[1], body);
      const supervision = core.setSupervision(m[1], body, actorUid(req));
      audit(req, 'session.supervision', { uid: m[1], role: supervision?.role ?? null, managedBy: supervision?.managedBy ?? null, muteAlerts: supervision?.muteAlerts ?? null });
      return send(res, 200, { uid: m[1], supervision });
    }),
    // Which Space a session is in (docs/spec/17-spaces.md): a Space's name; '' none; null its project's.
    route('PUT', /^\/api\/sessions\/([\w-]{1,40})\/space$/, async ({ req, res, m }) => {
      const body = await readJson(req);
      const raw = body.space;
      const next = raw === null || raw === undefined ? null : raw === '' ? '' : str(raw, 'space', 64);
      const space = await core.setSessionSpace(m[1], next, actorUid(req));
      audit(req, 'session.space', { uid: m[1], space });
      return send(res, 200, { uid: m[1], space });
    }),
    // Manual sidebar order (F43): sparse key, persisted in the registry, synced to every device over SSE.
    route('POST', /^\/api\/sessions\/([\w-]{1,40})\/order$/, async ({ req, res, m }) => {
      core.assertControl(actorUid(req), m[1], 'order');
      const body = await readJson(req);
      const order = Number(body.order);
      if (!Number.isFinite(order)) throw new HttpError(400, 'invalid order');
      await core.setOrder(m[1], order);
      return send(res, 200, { ok: true });
    }),
    route('DELETE', /^\/api\/sessions\/([\w:.-]{1,80})$/, async ({ req, res, m }) => {
      core.assertControl(actorUid(req), m[1], 'forget');
      const rec = core.registry.get(m[1]);
      if (rec && !core.registry.isLocal(rec)) void elsewhere.ask(rec.id, 'terminal.close').catch(() => {});
      await core.forget(m[1]);
      await terminals.close(m[1]);
      audit(req, 'session.forget', { ref: m[1] });
      return send(res, 200, { ok: true });
    }),
  ];
}
