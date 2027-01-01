// HTTP sub-router for cross-session coordination under /api/fleet:
// asynchronous mailbox (/api/fleet/mailbox) and durable task ledger (/api/fleet/tasks).
import type { IncomingMessage, ServerResponse } from 'node:http';
import { actorUid, HttpError, ownerAsks, readJson, send, sessionAsking } from '../http.ts';
import { yoursOnly } from '../hosts/decision.ts';
import { checkMailSend, hierarchyRelation, isAncestor, PERSON_ONLY, siblingGroupOf, type SupervisionGraph } from '../supervision.ts';
import type { MailboxStore } from './mailbox.ts';
import { mayManageTask, type TaskStore } from './tasks.ts';
import { ahSays, unknownSender, type Sender } from '../envelope.ts';
import { claimedIcon, claimedName } from '../names.ts';
import { avatarPath, claimedIntent, claimedType } from '../avatars.ts';

/** How much of a mail its wake-up note carries: the rest is a command away. */
const MAIL_PREVIEW = 600;
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

type Audit = (req: IncomingMessage, event: string, detail?: Record<string, unknown>) => void;

const MAIL = '(mb-[0-9a-f]{8})';
const TASK = '(tk-[0-9a-f]{8})';

const ASSIGNEE_ALLOWED_PATCH_KEYS = new Set(['status', 'result', 'description']);

function checkTaskAssign(
  actor: string,
  assignedUid: string,
  g: SupervisionGraph,
  spaceOf?: (uid: string) => string | null,
): void {
  const rel = hierarchyRelation(actor, assignedUid, g);
  if (rel === 'upward') {
    throw new HttpError(403, `unidirectional control: session ${actor} cannot assign tasks to supervisor/chief ${assignedUid}`, 'upward_control_denied');
  }
  if (rel === 'sibling') {
    throw new HttpError(403, `supervised session ${actor} cannot assign tasks directly to sibling ${assignedUid}`, 'lateral_control_denied');
  }
  const actorSup = g.get(actor);
  if (rel === 'peer') {
    if (actorSup?.managedBy && actorSup.role !== 'chief') {
      throw new HttpError(403, `supervised session ${actor} cannot assign tasks outside its subtree`, 'lateral_control_denied');
    }
    const targetSup = g.get(assignedUid);
    if (targetSup?.managedBy) {
      throw new HttpError(403, `session ${assignedUid} is supervised by ${targetSup.managedBy}, not ${actor}`, 'not_managed_by_caller');
    }
    if (actorSup?.role !== 'chief') {
      throw new HttpError(403, `session ${actor} cannot assign tasks to peer ${assignedUid}`, 'not_managed_by_caller');
    }
    if (actorSup.space && spaceOf) {
      const targetSpace = spaceOf(assignedUid);
      if (targetSpace !== actorSup.space) {
        throw new HttpError(403, `chief ${actor} is scoped to Space "${actorSup.space}", not "${targetSpace ?? 'none'}"`, 'not_managed_by_caller');
      }
    }
  }
}

export async function fleetApi(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  path: string,
  o: {
    mailbox: MailboxStore;
    tasks: TaskStore;
    graph?: () => SupervisionGraph;
    spaceOf?: (uid: string) => string | null;
    /** What a Space is called now, by any name it had. */
    spaceNow?: (name: string) => string;
    wake?: (uid: string, text: string, actorUid: string | null, from: Sender) => Promise<void>;
    /** A claimed name checked against this host's sessions (Core.claimedSender). */
    allowClaim?: (name?: string) => Promise<void>;
    claimed?: (from: unknown, icon: unknown, type?: unknown, intent?: unknown) => Sender;
    audit: Audit;
  },
): Promise<void> {
  const method = req.method ?? 'GET';
  const route = (verb: string, re: string) => (method === verb ? path.match(new RegExp(`^/api/fleet${re}$`)) : null);
  const actor = actorUid(req);
  const supGraph = () => o.graph?.() ?? new Map();
  let m: RegExpMatchArray | null;

  // ---------- mailbox
  if (route('GET', '/mailbox')) {
    const g = supGraph();
    const requestedTo = url.searchParams.get('to') ?? undefined;
    // Privacy: a session can only inspect its own inbox or its descendants' inboxes.
    const to = actor && !requestedTo ? actor : requestedTo;
    if (actor && to) {
      const ownGroup = siblingGroupOf(actor, g);
      const allowed =
        to === actor ||
        to === '*' ||
        (ownGroup !== null && to === ownGroup) ||
        to === `siblings:${actor}` ||
        (to.startsWith('siblings:') && isAncestor(actor, to.slice('siblings:'.length), g)) ||
        (!to.startsWith('siblings:') && isAncestor(actor, to, g));
      if (!allowed) {
        throw new HttpError(403, `session ${actor} cannot read mailbox addressed to ${to}`, 'upward_control_denied');
      }
    }
    const siblingGroup = to && to !== '*' && !to.startsWith('siblings:') ? siblingGroupOf(to, g) : null;
    const messages = await o.mailbox.list({
      toUid: to,
      siblingGroup,
      fromUid: url.searchParams.get('from') ?? undefined,
      threadId: url.searchParams.get('thread') ?? undefined,
      unread: url.searchParams.get('unread') === '1',
      includeBroadcast: url.searchParams.get('broadcast') !== '0',
      limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : undefined,
    });
    return send(res, 200, { messages });
  }
  if (route('POST', '/mailbox')) {
    const body = await readJson(req, 256 * 1024);
    const g = supGraph();
    // The sender is what the call shows, never what its body says: a session that names itself, or you
    // signed in. A body's `fromUid` without either is kept as a claim.
    const fromUid = sessionAsking(req);
    const you = !actor && ownerAsks(req);
    const claimedAny = body.from !== undefined || body.icon !== undefined || body.type !== undefined || body.intent !== undefined;
    if (claimedAny && (fromUid || you)) throw new HttpError(400, 'from is only for a sender without a session: a session, and you signed in, already have a name', 'invalid_sender');
    if (body.icon !== undefined && body.from === undefined) throw new HttpError(400, 'icon stands beside a name: give from too, or leave both out', 'invalid_sender');
    if (body.type !== undefined && body.from === undefined) throw new HttpError(400, 'type stands beside a name: give from too, or leave both out', 'invalid_sender');
    if (body.intent !== undefined && body.type === undefined) throw new HttpError(400, 'intent stands beside a type: give type too, or leave both out', 'invalid_sender');
    const said = claimedAny
      ? o.claimed
        ? o.claimed(body.from, body.icon, body.type, body.intent)
        : unknownSender('', {
            ...(body.from !== undefined ? { claims: claimedName(body.from) } : {}),
            ...(body.icon !== undefined ? { icon: claimedIcon(body.icon) } : {}),
            ...(body.type !== undefined
              ? { type: claimedType(body.type), intent: body.intent !== undefined ? claimedIntent(body.intent) : 'idle', ...(body.icon === undefined ? { avatar: avatarPath(claimedType(body.type), body.intent !== undefined ? claimedIntent(body.intent) : 'idle') } : {}) }
              : {}),
          })
      : null;
    const claimed = said?.claims ?? (fromUid || you ? '' : (actor ?? (typeof body.fromUid === 'string' ? body.fromUid.trim() : '')));
    if (!said && claimed && !/^[\w-]{1,40}$/.test(claimed)) throw new HttpError(400, 'invalid fromUid', 'invalid_sender');
    // Nobody ah can name sends only where claimed senders are allowed: a nameless mail is
    // still an outside sender, so the switch is asked even with no name to check.
    if (!fromUid && !you) await o.allowClaim?.(claimed || undefined);
    const rawTo = String(body.toUid ?? '');
    const kind = typeof body.kind === 'string' ? body.kind : undefined;
    const targetSpace = rawTo && rawTo !== '*' && !rawTo.startsWith('siblings') ? o.spaceOf?.(rawTo) : undefined;
    const check = checkMailSend({ actorUid: actor, toUid: rawTo, kind, graph: g, targetSpace });
    if (!check.ok) throw new HttpError(check.status, check.message, check.code);
    const msg = await o.mailbox.send({
      fromUid,
      you,
      ...(claimed ? { claimed } : {}),
      ...(said?.icon ? { icon: said.icon } : {}),
      ...(said?.type ? { type: said.type, intent: said.intent, ...(said.avatar ? { avatar: said.avatar } : {}) } : {}),
      toUid: check.resolvedTo,
      threadId: typeof body.threadId === 'string' ? body.threadId : null,
      kind,
      subject: typeof body.subject === 'string' ? body.subject : undefined,
      body: typeof body.body === 'string' ? body.body : '',
      meta: body.meta && typeof body.meta === 'object' && !Array.isArray(body.meta) ? (body.meta as Record<string, unknown>) : undefined,
    });
    o.audit(req, 'fleet.mail.send', { id: msg.id, sender: msg.fromUid ?? msg.sender, ...(claimed ? { claimed } : {}), to: msg.toUid, kind: msg.kind });
    if (body.wake === true && check.allowWake && o.wake) {
      // From a session: the note is that session's mail (server/envelope.ts), its words. The tag
      // carries its subject, and the command that reads it whole (`read`) when it's cut short.
      const note = msg.fromUid
        ? msg.body.length > MAIL_PREVIEW
          ? `${clip(msg.body, MAIL_PREVIEW)}\n\n(It goes on: ah mail show ${msg.id})`
          : msg.body || `(No words: ah mail show ${msg.id})`
        : `You have mail${said?.claims ? `, the sender says it is ${said.claims}` : msg.sender === 'unknown' ? ', sender unknown' : ''}${msg.subject ? `: ${msg.subject}` : ''}. Read it with: ah mail show ${msg.id}`;
      const from: Sender = msg.fromUid ? { kind: 'mail', session: msg.fromUid, mail: msg.id, ...(msg.subject ? { subject: msg.subject } : {}) } : said ? { ...unknownSender(msg.toUid, said), mail: msg.id, ...(msg.subject ? { subject: msg.subject } : {}) } : ahSays(msg.toUid, { kind: 'event', event: 'mail', mail: msg.id, ...(msg.subject ? { subject: msg.subject } : {}) });
      try {
        await o.wake(msg.toUid, note, actor, from);
        if (msg.fromUid && msg.body.length <= MAIL_PREVIEW && /^[\w-]{1,40}$/.test(msg.toUid)) {
          const count = await o.mailbox.read([msg.id], msg.toUid, siblingGroupOf(msg.toUid, g));
          if (count) o.audit(req, 'fleet.mail.read', { count, recipient: msg.toUid });
        }
      } catch {} // A wake that failed has not handed the mail to its recipient.
    }
    return send(res, 201, msg);
  }
  if ((m = route('GET', `/mailbox/${MAIL}`))) {
    const existing = await o.mailbox.get(m[1], actor);
    if (actor) {
      const g = supGraph();
      const ownGroup = siblingGroupOf(actor, g);
      const canRead =
        existing.fromUid === actor ||
        existing.toUid === actor ||
        existing.toUid === '*' ||
        (ownGroup !== null && existing.toUid === ownGroup) ||
        existing.toUid === `siblings:${actor}` ||
        (existing.toUid.startsWith('siblings:') && isAncestor(actor, existing.toUid.slice('siblings:'.length), g)) ||
        (!existing.toUid.startsWith('siblings:') && isAncestor(actor, existing.toUid, g)) ||
        (existing.fromUid !== null && isAncestor(actor, existing.fromUid, g));
      if (!canRead) {
        throw new HttpError(403, `session ${actor} cannot read mail belonging to ${existing.toUid}`, 'upward_control_denied');
      }
    }
    if (actor && await o.mailbox.read([existing.id], actor, siblingGroupOf(actor, supGraph()))) o.audit(req, 'fleet.mail.read', { count: 1, recipient: actor });
    return send(res, 200, existing);
  }
  if ((m = route('POST', `/mailbox/${MAIL}/ack`))) {
    if (actor) {
      const existing = await o.mailbox.get(m[1], actor);
      const g = supGraph();
      const ownGroup = siblingGroupOf(actor, g);
      const canAck =
        existing.toUid === actor ||
        existing.toUid === '*' ||
        (ownGroup !== null && existing.toUid === ownGroup) ||
        isAncestor(actor, existing.toUid, g);
      if (!canAck) {
        throw new HttpError(403, `session ${actor} cannot acknowledge mail addressed to ${existing.toUid}`, 'upward_control_denied');
      }
    }
    const msg = await o.mailbox.ack(m[1], actor);
    o.audit(req, 'fleet.mail.ack', { id: msg.id });
    return send(res, 200, msg);
  }
  if ((m = route('DELETE', `/mailbox/${MAIL}`))) {
    if (actor) {
      const existing = await o.mailbox.get(m[1], actor);
      const g = supGraph();
      const canDelete =
        existing.fromUid === actor ||
        existing.toUid === actor ||
        isAncestor(actor, existing.toUid, g) ||
        (existing.fromUid !== null && isAncestor(actor, existing.fromUid, g));
      if (!canDelete) {
        throw new HttpError(403, `session ${actor} cannot delete mail belonging to ${existing.toUid}`, 'upward_control_denied');
      }
    }
    await o.mailbox.remove(m[1]);
    o.audit(req, 'fleet.mail.delete', { id: m[1] });
    return send(res, 200, { ok: true });
  }

  // ---------- tasks
  if (route('GET', '/tasks')) {
    const asked = url.searchParams.get('space');
    let spaceFilter = asked ? (o.spaceNow?.(asked) ?? asked) : (asked ?? undefined);
    if (actor) {
      const g = supGraph();
      const actorSup = g.get(actor);
      const actorSpace = actorSup?.space ?? (actorSup?.managedBy ? o.spaceOf?.(actor) ?? undefined : undefined);
      if (actorSpace) {
        if (spaceFilter && spaceFilter !== actorSpace) {
          throw new HttpError(403, `session ${actor} is scoped to Space "${actorSpace}", not "${spaceFilter}"`, 'not_managed_by_caller');
        }
        spaceFilter = actorSpace;
      }
    }
    const tasks = await o.tasks.list({
      status: url.searchParams.get('status') ?? undefined,
      assignedUid: url.searchParams.get('assigned') ?? undefined,
      ownerUid: url.searchParams.get('owner') ?? undefined,
      space: spaceFilter,
      limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : undefined,
    });
    return send(res, 200, { tasks });
  }
  if (route('POST', '/tasks')) {
    const body = await readJson(req, 256 * 1024);
    const g = supGraph();
    const assignedUid = typeof body.assignedUid === 'string' && body.assignedUid.trim() ? body.assignedUid.trim() : null;
    const named = typeof body.space === 'string' && body.space.trim() ? body.space.trim() : null;
    const requestedSpace = named ? (o.spaceNow?.(named) ?? named) : null;
    if (actor) {
      const actorSup = g.get(actor);
      if (actorSup?.role === 'chief' && actorSup.space && requestedSpace && requestedSpace !== actorSup.space) {
        throw new HttpError(403, `chief ${actor} is scoped to Space "${actorSup.space}", not "${requestedSpace}"`, 'not_managed_by_caller');
      }
      if (assignedUid) checkTaskAssign(actor, assignedUid, g, o.spaceOf);
    }
    // Whose it is, as a mail's sender: the session that asks, or whom you name. Anyone else's word for it is a claim.
    const forWhom = typeof body.ownerUid === 'string' && body.ownerUid.trim() ? body.ownerUid.trim() : null;
    const owner = sessionAsking(req);
    const ownerUid = owner ?? (ownerAsks(req) ? forWhom : null);
    const claimedOwner = ownerUid ? null : (actor ?? forWhom);
    if (!owner && !ownerAsks(req)) await o.allowClaim?.(claimedOwner || undefined);
    const space = requestedSpace ?? (actor ? g.get(actor)?.space ?? o.spaceOf?.(actor) ?? null : null);
    const task = await o.tasks.create({
      title: typeof body.title === 'string' ? body.title : '',
      description: typeof body.description === 'string' ? body.description : undefined,
      status: typeof body.status === 'string' ? body.status : undefined,
      priority: typeof body.priority === 'number' ? body.priority : undefined,
      ownerUid,
      claimedOwner,
      assignedUid,
      space,
      checkoutId: typeof body.checkoutId === 'string' ? body.checkoutId : null,
      dependsOn: Array.isArray(body.dependsOn) ? (body.dependsOn as string[]) : undefined,
      verifyCmd: typeof body.verifyCmd === 'string' ? body.verifyCmd : null,
    });
    o.audit(req, 'fleet.task.create', { id: task.id, assigned: task.assignedUid, space: task.space });
    return send(res, 201, task);
  }
  if ((m = route('GET', `/tasks/${TASK}`))) {
    const task = await o.tasks.get(m[1]);
    if (actor) {
      const g = supGraph();
      const actorSup = g.get(actor);
      const actorSpace = actorSup?.space ?? (actorSup?.managedBy ? o.spaceOf?.(actor) ?? undefined : undefined);
      if (actorSpace && task.space && task.space !== actorSpace && task.assignedUid !== actor && task.ownerUid !== actor) {
        throw new HttpError(403, `session ${actor} is scoped to Space "${actorSpace}" and cannot read task in "${task.space}"`, 'not_managed_by_caller');
      }
    }
    return send(res, 200, task);
  }
  if ((m = route('PATCH', `/tasks/${TASK}`))) {
    if (!sessionAsking(req) && !ownerAsks(req)) await o.allowClaim?.();
    const body = await readJson(req, 256 * 1024);
    if (actor) {
      const existing = await o.tasks.get(m[1]);
      const g = supGraph();
      const actorSup = g.get(actor);
      const ownsOrSupervises = mayManageTask(actor, existing, g);
      const isAssignee = existing.assignedUid === actor;
      if (!ownsOrSupervises && !isAssignee) {
        throw new HttpError(403, `session ${actor} cannot modify task ${existing.id} it does not own or supervise`, 'upward_control_denied');
      }
      if (!ownsOrSupervises && isAssignee) {
        // Assignees can only update progress (`status`, `result`, `description`), never verification commands/records or assignment.
        const forbidden = Object.keys(body).filter((k) => !ASSIGNEE_ALLOWED_PATCH_KEYS.has(k));
        if (forbidden.length) {
          throw new HttpError(
            403,
            `assignee ${actor} cannot modify ${forbidden.join(', ')} on a supervisor's task (only status, result, description)`,
            'upward_control_denied',
          );
        }
      }
      if (actorSup?.role === 'chief' && actorSup.space && typeof body.space === 'string' && body.space.trim() && body.space.trim() !== actorSup.space) {
        throw new HttpError(403, `chief ${actor} is scoped to Space "${actorSup.space}", not "${body.space.trim()}"`, 'not_managed_by_caller');
      }
      if (typeof body.assignedUid === 'string' && body.assignedUid.trim()) {
        checkTaskAssign(actor, body.assignedUid.trim(), g, o.spaceOf);
      }
    }
    // Nor is it handed to another by a word: a session gives it to itself or to one it supervises.
    if (body.ownerUid !== undefined && body.ownerUid !== null && !ownerAsks(req)) {
      const to = String(body.ownerUid).trim();
      if (!actor || (to !== actor && !isAncestor(actor, to, supGraph()))) throw new HttpError(403, yoursOnly('make a task another session’s'), PERSON_ONLY);
    }
    delete body.claimedOwner;
    const task = await o.tasks.update(m[1], body as never);
    o.audit(req, 'fleet.task.update', { id: task.id, status: task.status, assigned: task.assignedUid });
    return send(res, 200, task);
  }
  // Deleting a task, and its Undo: whoever may do the one may do the other.
  const restoring = route('POST', `/tasks/${TASK}/restore`);
  if ((m = restoring ?? route('DELETE', `/tasks/${TASK}`))) {
    if (!sessionAsking(req) && !ownerAsks(req)) await o.allowClaim?.();
    if (actor) {
      const existing = restoring ? o.tasks.justRemoved(m[1]) : await o.tasks.get(m[1]);
      const g = supGraph();
      const actorSup = g.get(actor);
      const canDelete =
        existing.ownerUid === actor ||
        (existing.ownerUid !== null && isAncestor(actor, existing.ownerUid, g)) ||
        (actorSup?.role === 'chief' && (!actorSup.space || existing.space === actorSup.space) && existing.ownerUid === null);
      if (!canDelete) {
        throw new HttpError(403, `unidirectional control: session ${actor} cannot ${restoring ? 'restore' : 'delete'} task ${existing.id}`, 'upward_control_denied');
      }
    }
    if (restoring) {
      const task = await o.tasks.restore(m[1]);
      o.audit(req, 'fleet.task.restore', { id: m[1] });
      return send(res, 200, task);
    }
    await o.tasks.remove(m[1]);
    o.audit(req, 'fleet.task.delete', { id: m[1] });
    return send(res, 200, { ok: true });
  }

  throw new HttpError(404, 'not found');
}
