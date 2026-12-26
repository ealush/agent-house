// Spaces (docs/spec/17-spaces.md): the list, a new plain Space, its preferences and
// memory, removing and restoring. Thin: the rules are server/spaces.
import { stat } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { basename } from 'node:path';
import { actorUid, assertOwner, HttpError, readBody, send, sessionAsking } from '../http.ts';
import { titleAsSender } from '../names.ts';
import type { Config } from '../config.ts';
import { receive } from '../files.ts';
import { vouched } from '../hosts/asks.ts';
import type { Elsewhere } from '../hosts/elsewhere.ts';
import type { SpacesService } from '../spaces/service.ts';
import { buildChiefBrief, type SupervisionGraph } from '../supervision.ts';
import { route, type Audit, type Route } from './router.ts';

export type SpacesRouteDeps = {
  audit: Audit;
  spaces: SpacesService;
  graph?: () => SupervisionGraph;
  /** Where a session is, told to itself (`you`). */
  whereIs?: (uid: string) => Promise<{ uid: string; title: string; space: string | null; project: string; projectPath: string } | null>;
  /** Writes a renamed Space's new name wherever the old one was kept. */
  renamed?: (from: string, to: string) => Promise<void>;
  /** A file a session on another machine handed over (server/hosts/elsewhere.ts). */
  elsewhere: Pick<Elsewhere, 'file'>;
  config: Pick<Config, 'uploads'>;
  sessionsInSpace?: (spaceName: string) => Promise<Array<{ uid: string; title: string; agent: string | null; status: string }>>;
};

/**
 * Enforces Space write authorization when called by an acting session:
 * - Human callers (no `actorUid`) are always allowed.
 * - Supervised workers/reviewers and unmanaged non-chief sessions cannot rewrite Space
 *   preferences, promote/delete memory, or create/remove Spaces.
 * - Space-scoped Chiefs may write/promote ONLY inside their own Space (never another Space,
 *   and never creating/removing Spaces globally).
 * - Fleet-wide Chiefs (`role === 'chief'` with no `space`) may write to any Space.
 */
function assertSpaceWriteAllowed(
  req: IncomingMessage,
  graph?: () => SupervisionGraph,
  targetSpace?: string | null,
  globalOp = false,
): void {
  const actor = actorUid(req);
  if (!actor || !graph) return;
  const sup = graph().get(actor);
  if (sup?.managedBy && sup.role !== 'chief') {
    throw new HttpError(403, 'supervised worker sessions cannot overwrite Space preferences, remove Spaces, or delete Space memory; propose changes to your Chief of Staff', 'upward_control_denied');
  }
  if (sup?.role !== 'chief') {
    throw new HttpError(403, 'only the user or a Chief of Staff may modify Space preferences, memory, or lifecycle', 'not_managed_by_caller');
  }
  if (sup.space) {
    if (globalOp) {
      throw new HttpError(403, `chief ${actor} is scoped to Space "${sup.space}" and cannot create, remove, or restore Spaces`, 'not_managed_by_caller');
    }
    if (targetSpace && targetSpace.toLowerCase() !== sup.space.toLowerCase()) {
      throw new HttpError(403, `chief ${actor} is scoped to Space "${sup.space}" and cannot modify Space "${targetSpace}"`, 'not_managed_by_caller');
    }
  }
}

function assertSpaceReadAllowed(
  req: IncomingMessage,
  graph?: () => SupervisionGraph,
  targetSpace?: string | null,
): void {
  const actor = actorUid(req);
  if (!actor || !graph || !targetSpace) return;
  const sup = graph().get(actor);
  // Space-scoped sessions (Chiefs or workers explicitly bound to a Space) cannot read another Space's context.
  if (sup?.space && sup.space.toLowerCase() !== targetSpace.toLowerCase()) {
    throw new HttpError(403, `session ${actor} is scoped to Space "${sup.space}" and cannot read Space "${targetSpace}"`, 'not_managed_by_caller');
  }
}

/** A memory file is up to 262 144 characters of any script: a few times that once JSON-escaped. */
const BODY = 2 * 1024 * 1024;

async function json(req: IncomingMessage): Promise<Record<string, unknown>> {
  const body = await readBody(req, BODY);
  try {
    const v = JSON.parse(body.toString() || '{}');
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error();
    return v;
  } catch {
    throw new HttpError(400, 'invalid json');
  }
}

/** A name or a file from the path: percent-encoded (names may hold spaces). */
function decoded(seg: string): string {
  try {
    return decodeURIComponent(seg);
  } catch {
    throw new HttpError(400, 'invalid name');
  }
}

export function spacesRoutes({ audit, spaces, graph, sessionsInSpace, whereIs, renamed, elsewhere, config }: SpacesRouteDeps): Route[] {
  // A session started before a rename asks by the name it was given.
  const named = (seg: string) => spaces.nameNow(decoded(seg));
  /** What every session of a Space reads as the owner's word: theirs, or its own Chief's. */
  const assertRules = async (req: IncomingMessage, space: string) => {
    assertSpaceWriteAllowed(req, graph, space);
    const actor = sessionAsking(req);
    if (!actor) return assertOwner(req, 'change a Space’s rules');
    const own = graph?.().get(actor)?.space ?? (await whereIs?.(actor))?.space;
    if (own?.toLowerCase() !== space.toLowerCase()) throw new HttpError(403, `chief ${actor} isn't this Space's own Chief: only you or its Chief change its rules`, 'not_managed_by_caller');
  };
  /** Its memory is written by a session with its name on it, or by you. */
  const memoryWriter = async (req: IncomingMessage, space: string): Promise<string | null> => {
    assertSpaceWriteAllowed(req, graph, space);
    const actor = sessionAsking(req);
    if (!actor) return assertOwner(req, 'change a Space’s memory'), null;
    const title = (await whereIs?.(actor))?.title;
    return `session ${title ? `"${titleAsSender(title, actor)}" (${actor})` : actor}`;
  };
  return [
    route('GET', /^\/api\/spaces$/, async ({ req, res }) => {
      const actor = actorUid(req);
      const you = actor ? await whereIs?.(actor) : null;
      return send(res, 200, { ...(await spaces.list()), ...(you ? { you } : {}) });
    }),
    route('POST', /^\/api\/spaces$/, async ({ req, res }) => {
      assertSpaceWriteAllowed(req, graph, null, true);
      const body = await json(req);
      if (body.preferences !== undefined && body.preferences !== null && !actorUid(req)) assertOwner(req, 'write a Space’s rules');
      const space = await spaces.create(body.name, body.preferences, body.projects);
      audit(req, 'space.create', { name: space.name, projects: space.projects?.length ?? 0 });
      return send(res, 201, { space });
    }),
    // The projects attached to a Space (spaces 3): sessions started in one are in it.
    route('PUT', /^\/api\/spaces\/([^/]{1,600})\/projects$/, async ({ req, res, m }) => {
      const name = named(m[1]);
      assertSpaceWriteAllowed(req, graph, name);
      const body = await json(req);
      const space = await spaces.setProjects(name, body.projects);
      audit(req, 'space.projects', { name, projects: space.projects ?? [] });
      return send(res, 200, { space });
    }),
    route('PUT', /^\/api\/spaces\/([^/]{1,600})\/name$/, async ({ req, res, m }) => {
      const from = named(m[1]);
      assertSpaceWriteAllowed(req, graph, from, true);
      const body = await json(req);
      const space = await spaces.rename(from, body.name, async (a, b) => renamed?.(a, b));
      audit(req, 'space.rename', { name: from, to: space.name });
      return send(res, 200, { space });
    }),
    route('POST', /^\/api\/spaces\/remove$/, async ({ req, res }) => {
      assertSpaceWriteAllowed(req, graph, null, true);
      const body = await json(req);
      const removed = await spaces.remove(body.name);
      audit(req, 'space.remove', { name: removed.name, kind: removed.kind, archived: removed.archived });
      return send(res, 200, { removed });
    }),
    route('POST', /^\/api\/spaces\/restore$/, async ({ req, res }) => {
      assertSpaceWriteAllowed(req, graph, null, true);
      const body = await json(req);
      const space = await spaces.restore(body.name);
      audit(req, 'space.restore', { name: body.name });
      return send(res, 200, { space });
    }),
    route('GET', /^\/api\/spaces\/([^/]{1,600})\/preferences$/, async ({ req, res, m }) => {
      const name = named(m[1]);
      assertSpaceReadAllowed(req, graph, name);
      return send(res, 200, await spaces.preferences(name));
    }),
    route('PUT', /^\/api\/spaces\/([^/]{1,600})\/preferences$/, async ({ req, res, m }) => {
      const name = named(m[1]);
      await assertRules(req, name);
      const body = await json(req);
      const expected = typeof body.expectedUpdatedAt === 'number' ? body.expectedUpdatedAt : undefined;
      const out = await spaces.setPreferences(name, body.text, expected);
      audit(req, 'space.preferences', { name });
      return send(res, 200, out);
    }),
    route('GET', /^\/api\/spaces\/([^/]{1,600})\/memory$/, async ({ req, res, m }) => {
      const name = named(m[1]);
      assertSpaceReadAllowed(req, graph, name);
      return send(res, 200, await spaces.memory(name));
    }),
    route('PUT', /^\/api\/spaces\/([^/]{1,600})\/memory\/([^/]{1,200})$/, async ({ req, res, m }) => {
      const name = named(m[1]);
      const by = await memoryWriter(req, name);
      const body = await json(req);
      const expected = typeof body.expectedUpdatedAt === 'number' ? body.expectedUpdatedAt : undefined;
      const file = await spaces.setMemory(name, decoded(m[2]), body.text, expected, by);
      audit(req, 'space.memory.save', { name, file: file.name });
      return send(res, 200, file);
    }),
    route('DELETE', /^\/api\/spaces\/([^/]{1,600})\/memory\/([^/]{1,200})$/, async ({ req, res, m }) => {
      const name = named(m[1]);
      await memoryWriter(req, name);
      const file = decoded(m[2]);
      await spaces.deleteMemory(name, file);
      audit(req, 'space.memory.delete', { name, file });
      return send(res, 200, { ok: true });
    }),
    // Promote a note, task outcome, or artifact into Space memory/knowledge and index it in MEMORY.md.
    route('POST', /^\/api\/spaces\/([^/]{1,600})\/knowledge\/promote$/, async ({ req, res, m }) => {
      const name = named(m[1]);
      const by = await memoryWriter(req, name);
      const body = await json(req);
      const out = await spaces.promoteKnowledge(name, {
        title: body.title,
        markdown: body.markdown,
        file: body.file,
        source: body.source,
        by,
      });
      audit(req, 'space.knowledge.promote', { name, file: out.file.name });
      return send(res, 201, out);
    }),
    // Adds a file to the Space's artifacts/: the body, or, from a session on another machine, the file it `offer`s there.
    route('POST', /^\/api\/spaces\/([^/]{1,600})\/artifacts$/, async ({ req, res, url, m }) => {
      const name = named(m[1]);
      assertSpaceReadAllowed(req, graph, name);
      const as = url.searchParams.get('name') ?? '';
      if (!as || as.length > 200 || as.startsWith('.') || /[/\\\x00-\x1f]/.test(as)) throw new HttpError(400, 'invalid artifact filename', 'invalid_name');
      const there = url.searchParams.get('offer');
      const uid = actorUid(req);
      if (there !== null && !(uid && vouched.has(req))) throw new HttpError(400, 'send the file itself');
      const { artifactsDir } = await spaces.context(name, { sync: true });
      const path = await receive(there === null ? req : await elsewhere.file(uid!, there), artifactsDir, as, config.uploads);
      const { size } = await stat(path);
      audit(req, 'space.artifact', { name, file: basename(path), bytes: size });
      await spaces.context(name, { sync: true });
      return send(res, 201, { name: basename(path), path, bytes: size });
    }),
    // Live Space context snapshot for harnesses & CLI (preferences, memory index, artifacts, notes, markdown).
    route('GET', /^\/api\/spaces\/([^/]{1,600})\/context$/, async ({ req, res, m }) => {
      const name = named(m[1]);
      assertSpaceReadAllowed(req, graph, name);
      return send(res, 200, await spaces.context(name, { sync: true }));
    }),
    // Single server-side source of truth for a Space's Chief of Staff opening brief (CLI, Web, iOS).
    route('GET', /^\/api\/spaces\/([^/]{1,600})\/brief$/, async ({ req, res, url, m }) => {
      const name = named(m[1]);
      assertSpaceReadAllowed(req, graph, name);
      const { space } = await spaces.contextDirOf(name);
      const sessions = sessionsInSpace ? await sessionsInSpace(space.name) : [];
      const customInstructions = url.searchParams.get('instructions') ?? undefined;
      const brief = buildChiefBrief({
        spaceName: space.name,
        spacePath: space.path,
        spaceKind: space.kind,
        contextDir: space.contextPath ?? space.path,
        sessions,
        customInstructions,
      });
      return send(res, 200, { brief, space: space.name, contextPath: space.contextPath ?? space.path });
    }),
  ];
}
