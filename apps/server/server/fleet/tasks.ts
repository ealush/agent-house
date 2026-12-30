import { uploadScan, type UploadCollect } from '../uploadScan.ts';
// Durable fleet work ledger (SQLite via PrismaClient port): tracks tasks, assignments,
// dependencies, verification commands and results outside any single agent's context window.
import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient, FleetTask as TaskRow } from '../../generated/prisma/client.ts';
import { FleetError } from './mailbox.ts';
import { Removed } from '../removed.ts';
import { isAncestor, type SupervisionGraph } from '../supervision.ts';

export type TaskStatus = 'todo' | 'in_progress' | 'blocked' | 'in_review' | 'done' | 'cancelled';
export const TASK_STATUSES: readonly TaskStatus[] = ['todo', 'in_progress', 'blocked', 'in_review', 'done', 'cancelled'];

export type VerifyRecord = {
  at: number;
  command: string;
  exitCode: number;
  ok: boolean;
  output?: string;
};

export type TaskView = {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: number;
  ownerUid: string | null;
  /** Whose it was said to be, by a caller ah couldn't name (server/fleet/api.ts): never taken for its owner. */
  claimedOwner?: string;
  assignedUid: string | null;
  space: string | null;
  checkoutId: string | null;
  dependsOn: string[];
  verifyCmd: string | null;
  lastVerify: VerifyRecord | null;
  result: string | null;
  createdAt: number;
  updatedAt: number;
};

export function mayManageTask(actor: string, task: TaskView, graph: SupervisionGraph): boolean {
  const sup = graph.get(actor);
  return task.ownerUid === actor ||
    (task.ownerUid !== null && isAncestor(actor, task.ownerUid, graph)) ||
    (task.assignedUid !== null && isAncestor(actor, task.assignedUid, graph)) ||
    (sup?.role === 'chief' && (!sup.space || task.space === sup.space) && task.ownerUid === null);
}

const now = () => Math.floor(Date.now() / 1000);
const makeId = () => `tk-${randomUUID().replace(/-/g, '').slice(0, 8)}`;

function parseList(raw: string): string[] {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** In a check's record as it's stored: it passed. Without it, it didn't, or doesn't say. (In its output the quotes are escaped.) */
const PASSED = '"ok":true';

function parseVerify(raw: string | null): VerifyRecord | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' ? (v as VerifyRecord) : null;
  } catch {
    return null;
  }
}

function view(r: TaskRow): TaskView {
  return {
    id: r.id,
    title: r.title,
    description: r.description,
    status: (TASK_STATUSES as readonly string[]).includes(r.status) ? (r.status as TaskStatus) : 'todo',
    priority: r.priority,
    ownerUid: r.ownerUid,
    ...(r.claimedOwner ? { claimedOwner: r.claimedOwner } : {}),
    assignedUid: r.assignedUid,
    space: r.space,
    checkoutId: r.checkoutId,
    dependsOn: parseList(r.dependsOnJson),
    verifyCmd: r.verifyCmd,
    lastVerify: parseVerify(r.lastVerifyJson),
    result: r.result,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

function checkUid(val: unknown, field: string): string | null {
  if (val === undefined || val === null || val === '') return null;
  if (typeof val !== 'string' || !/^[\w-]{1,40}$/.test(val.trim())) {
    throw new FleetError(400, 'invalid_task', `${field} must be a valid session uid`);
  }
  return val.trim();
}

function checkPriority(val: unknown): number {
  if (val === undefined) return 2;
  if (typeof val !== 'number' || !Number.isInteger(val) || val < 0 || val > 3) {
    throw new FleetError(400, 'invalid_task', 'priority must be an integer 0..3');
  }
  return val;
}

const MAX_DEPENDENCIES = 50;

function checkDepends(val: unknown): string[] {
  if (val === undefined || val === null) return [];
  if (!Array.isArray(val) || val.length > MAX_DEPENDENCIES || val.some((x) => typeof x !== 'string' || !/^tk-[0-9a-f]{8}$/.test(x))) {
    throw new FleetError(400, 'invalid_task', 'dependsOn must be a list of task ids (tk-xxxxxxxx)');
  }
  return [...new Set(val)];
}

/** Check the proposed edges in the same transaction that saves them. */
async function checkDependencyGraph(tx: Prisma.TransactionClient, id: string, dependsOn: string[]): Promise<void> {
  if (dependsOn.includes(id)) throw new FleetError(400, 'invalid_task', `task ${id} cannot depend on itself`);
  const pending = [...dependsOn];
  // A task reached by two paths only needs visiting once. Keep the first path for the error.
  const parents = new Map(dependsOn.map((predecessor) => [predecessor, id]));
  for (let offset = 0; offset < pending.length;) {
    const batch = pending.slice(offset, offset + MAX_DEPENDENCIES);
    const rows = await tx.fleetTask.findMany({ where: { id: { in: batch } }, select: { id: true, dependsOnJson: true } });
    if (offset === 0 && rows.length !== batch.length) {
      const found = new Set(rows.map((row) => row.id));
      const missing = batch.find((predecessor) => !found.has(predecessor));
      throw new FleetError(400, 'invalid_task', `predecessor task ${missing} does not exist`);
    }
    offset += batch.length;
    for (const row of rows) {
      for (const predecessor of parseList(row.dependsOnJson)) {
        if (predecessor === id) {
          const circle = [id];
          for (let at = row.id; at !== id; at = parents.get(at)!) circle.push(at);
          circle.push(id);
          throw new FleetError(400, 'invalid_task', `task dependency circle: ${circle.reverse().join(' -> ')}`);
        }
        if (parents.has(predecessor)) continue;
        if (pending.length >= 1000) throw new FleetError(400, 'invalid_task', 'task dependencies reach more than 1,000 predecessors');
        parents.set(predecessor, row.id);
        pending.push(predecessor);
      }
    }
  }
}

export class TaskStore {
  private db: PrismaClient;
  private onChange?: () => void;
  private removed = new Removed<TaskRow>();

  constructor(db: PrismaClient, onChange?: () => void) {
    this.db = db;
    this.onChange = onChange;
  }

  async uploadContent(keep?: UploadCollect): Promise<unknown[]> {
    return uploadScan('', (after) => this.db.fleetTask.findMany({ where: { id: { gt: after }, status: { notIn: ['done', 'cancelled'] } }, orderBy: { id: 'asc' }, take: 100, select: { id: true, title: true, description: true, verifyCmd: true, result: true } }), (row) => row.id, keep);
  }

  currentUploadContent(): unknown[] { return this.removed.values(); }

  async create(input: {
    title: string;
    description?: string;
    status?: string;
    priority?: number;
    ownerUid?: string | null;
    claimedOwner?: string | null;
    assignedUid?: string | null;
    space?: string | null;
    checkoutId?: string | null;
    dependsOn?: string[];
    verifyCmd?: string | null;
  }): Promise<TaskView> {
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    if (!title || title.length > 200) throw new FleetError(400, 'invalid_task', 'title is required (at most 200 characters)');
    const description = typeof input.description === 'string' ? input.description.slice(0, 32_768) : '';
    const status = input.status ?? 'todo';
    if (!(TASK_STATUSES as readonly string[]).includes(status)) {
      throw new FleetError(400, 'invalid_task', `status must be one of: ${TASK_STATUSES.join(', ')}`);
    }
    const priority = checkPriority(input.priority);
    const ownerUid = checkUid(input.ownerUid, 'ownerUid');
    const assignedUid = checkUid(input.assignedUid, 'assignedUid');
    const space = typeof input.space === 'string' && input.space.trim() ? input.space.trim().slice(0, 120) : null;
    const checkoutId = typeof input.checkoutId === 'string' && input.checkoutId.trim() ? input.checkoutId.trim().slice(0, 40) : null;
    const dependsOn = checkDepends(input.dependsOn);
    const verifyCmd = typeof input.verifyCmd === 'string' && input.verifyCmd.trim() ? input.verifyCmd.trim().slice(0, 4000) : null;
    const ts = now();
    const data = {
      id: makeId(),
      title,
      description,
      status,
      priority,
      ownerUid,
      claimedOwner: checkUid(input.claimedOwner, 'ownerUid'),
      assignedUid,
      space,
      checkoutId,
      dependsOnJson: JSON.stringify(dependsOn),
      verifyCmd,
      createdAt: ts,
      updatedAt: ts,
    };
    const row = dependsOn.length
      ? await this.db.$transaction(async (tx) => {
          await checkDependencyGraph(tx, data.id, dependsOn);
          return tx.fleetTask.create({ data });
        })
      : await this.db.fleetTask.create({ data });
    this.onChange?.();
    return view(row);
  }

  async list(filter: { status?: string; assignedUid?: string; ownerUid?: string; space?: string; limit?: number } = {}): Promise<TaskView[]> {
    const limit = Math.min(200, Math.max(1, Math.floor(filter.limit ?? 100)));
    const where: Record<string, unknown> = {};
    if (filter.status) where.status = filter.status;
    if (filter.assignedUid) where.assignedUid = filter.assignedUid;
    if (filter.ownerUid) where.ownerUid = filter.ownerUid;
    if (filter.space) where.space = filter.space;
    // By id within a second: one deleted and put back stands where it stood.
    const orderBy = [{ priority: 'asc' as const }, { updatedAt: 'desc' as const }, { id: 'asc' as const }];
    // Those said to be done whose last check failed come first, whatever their priority: they still need
    // somebody, and among many tasks they'd be past the limit, with nothing to say so.
    const failed =
      !filter.status || filter.status === 'done'
        ? await this.db.fleetTask.findMany({ where: { ...where, status: 'done', lastVerifyJson: { not: null }, NOT: { lastVerifyJson: { contains: PASSED } } }, orderBy, take: limit })
        : [];
    const rest = await this.db.fleetTask.findMany({ where: { ...where, id: { notIn: failed.map((r) => r.id) } }, orderBy, take: limit - failed.length });
    return [...failed, ...rest].map(view);
  }

  async get(id: string): Promise<TaskView> {
    const row = await this.db.fleetTask.findUnique({ where: { id } });
    if (!row) throw new FleetError(404, 'task_not_found', 'no such task');
    return view(row);
  }

  /** Reserve on the launch receipt so even a start whose answer was lost holds the task. */
  async reserveForLaunch(o: {
    id: string;
    requestId: string;
    space: string | null;
    startEarly?: boolean;
    isLive: (uid: string) => boolean;
    authorize: (task: TaskView) => void;
  }): Promise<void> {
    await this.db.$transaction(async (tx) => {
      const task = await tx.fleetTask.findUnique({ where: { id: o.id } });
      if (!task) throw new FleetError(404, 'task_not_found', 'no such task');
      if (task.space !== o.space) throw new FleetError(409, 'task_space_mismatch', 'the task must be in the same Space as the new session');
      o.authorize(view(task));
      if (task.status === 'done' || task.status === 'cancelled') throw new FleetError(409, 'task_closed', `this task is ${task.status}`);
      if (task.assignedUid && o.isLive(task.assignedUid)) throw new FleetError(409, 'task_already_assigned', `this task is assigned to live session ${task.assignedUid}`);
      const pending = await tx.launch.findFirst({ where: { taskId: o.id, state: { in: ['pending', 'unknown'] } } });
      if (pending) throw new FleetError(409, 'task_already_assigned', 'a session is already starting for this task');
      const dependsOn = o.startEarly ? [] : parseList(task.dependsOnJson);
      if (dependsOn.length) {
        const rows = await tx.fleetTask.findMany({ where: { id: { in: dependsOn } }, select: { id: true, title: true, status: true } });
        const predecessors = new Map(rows.map((row) => [row.id, row]));
        const waiting = dependsOn.flatMap((id) => {
          const predecessor = predecessors.get(id);
          if (!predecessor) return [`${id} (missing)`];
          return predecessor.status === 'done' ? [] : [`${id} ${JSON.stringify(predecessor.title)} (${predecessor.status})`];
        });
        if (waiting.length) throw new FleetError(409, 'task_waiting', `Waiting on ${waiting.join(', ')}. Start again when the predecessors are done.`);
      }
      await tx.launch.update({ where: { requestId: o.requestId }, data: { taskId: o.id } });
    });
  }

  /** A start and its assignment commit together, including when a lost answer is recovered. */
  async recordStarted(requestId: string, save: (tx: Prisma.TransactionClient) => Promise<unknown>): Promise<void> {
    const assigned = await this.db.$transaction(async (tx) => {
      const launch = await tx.launch.findUnique({ where: { requestId } });
      const task = launch?.taskId && (launch.state === 'pending' || launch.state === 'unknown')
        ? await tx.fleetTask.findUnique({ where: { id: launch.taskId } })
        : null;
      if (task && launch) {
        await tx.fleetTask.update({
          where: { id: task.id },
          data: { assignedUid: launch.uid, ...(task.status === 'todo' ? { status: 'in_progress' } : {}), updatedAt: now() },
        });
      }
      await save(tx);
      return !!task;
    });
    if (assigned) this.onChange?.();
  }

  async update(
    id: string,
    patch: {
      title?: string;
      description?: string;
      status?: string;
      priority?: number;
      ownerUid?: string | null;
      assignedUid?: string | null;
      space?: string | null;
      checkoutId?: string | null;
      dependsOn?: string[];
      verifyCmd?: string | null;
      lastVerify?: VerifyRecord | null;
      result?: string | null;
    },
  ): Promise<TaskView> {
    const write = async (db: Prisma.TransactionClient) => {
      const existing = await db.fleetTask.findUnique({ where: { id } });
      if (!existing) throw new FleetError(404, 'task_not_found', 'no such task');
      const data: Record<string, unknown> = { updatedAt: now() };
      if (patch.title !== undefined) {
        const t = typeof patch.title === 'string' ? patch.title.trim() : '';
        if (!t || t.length > 200) throw new FleetError(400, 'invalid_task', 'title must be 1..200 characters');
        data.title = t;
      }
      if (patch.description !== undefined) data.description = typeof patch.description === 'string' ? patch.description.slice(0, 32_768) : '';
      if (patch.status !== undefined) {
        if (!(TASK_STATUSES as readonly string[]).includes(patch.status)) {
          throw new FleetError(400, 'invalid_task', `status must be one of: ${TASK_STATUSES.join(', ')}`);
        }
        data.status = patch.status;
      }
      if (patch.priority !== undefined) data.priority = checkPriority(patch.priority);
      if ('ownerUid' in patch) data.ownerUid = checkUid(patch.ownerUid, 'ownerUid');
      if ('assignedUid' in patch) data.assignedUid = checkUid(patch.assignedUid, 'assignedUid');
      if ('space' in patch) data.space = typeof patch.space === 'string' && patch.space.trim() ? patch.space.trim().slice(0, 120) : null;
      if ('checkoutId' in patch) data.checkoutId = typeof patch.checkoutId === 'string' && patch.checkoutId.trim() ? patch.checkoutId.trim().slice(0, 40) : null;
      if (patch.dependsOn !== undefined) {
        const dependsOn = checkDepends(patch.dependsOn);
        const serialized = JSON.stringify(dependsOn);
        if (serialized !== JSON.stringify(parseList(existing.dependsOnJson))) {
          await checkDependencyGraph(db, id, dependsOn);
          data.dependsOnJson = serialized;
        }
      }
      if ('verifyCmd' in patch) data.verifyCmd = typeof patch.verifyCmd === 'string' && patch.verifyCmd.trim() ? patch.verifyCmd.trim().slice(0, 4000) : null;
      if ('lastVerify' in patch) data.lastVerifyJson = patch.lastVerify ? JSON.stringify(patch.lastVerify) : null;
      if ('result' in patch) data.result = typeof patch.result === 'string' ? patch.result.slice(0, 32_768) : null;
      const updated = await db.fleetTask.update({ where: { id }, data });
      // An explicit assignment or unassignment takes precedence over an unsettled launch.
      if ('assignedUid' in patch) {
        await db.launch.updateMany({ where: { taskId: id, state: { in: ['pending', 'unknown'] } }, data: { taskId: null } });
      }
      return updated;
    };
    const row = patch.dependsOn !== undefined || 'assignedUid' in patch
      ? await this.db.$transaction(write)
      : await write(this.db);
    this.onChange?.();
    return view(row);
  }

  async remove(id: string): Promise<void> {
    const existing = await this.db.fleetTask.findUnique({ where: { id } });
    if (!existing) throw new FleetError(404, 'task_not_found', 'no such task');
    await this.db.fleetTask.delete({ where: { id } });
    this.removed.keep(id, existing);
    this.onChange?.();
  }

  /** The task deleted as `id`, while an Undo can still have it back. */
  justRemoved(id: string): TaskView {
    const row = this.removed.peek(id);
    if (!row) throw new FleetError(404, 'task_not_found', 'it was deleted too long ago to put back');
    return view(row);
  }

  /** Undo: the task as it was, by its own id. */
  async restore(id: string): Promise<TaskView> {
    this.justRemoved(id);
    const row = await this.removed.back(id, (was) => this.db.fleetTask.create({ data: was }));
    if (!row) throw new FleetError(404, 'task_not_found', 'it was put back already');
    this.onChange?.();
    return view(row);
  }

  /** A renamed Space's tasks stay its own. */
  async renameSpace(from: string, to: string): Promise<void> {
    await this.db.fleetTask.updateMany({ where: { space: from }, data: { space: to } });
    this.onChange?.();
  }

  /** Rebinds task ownership/assignment when a session or Chief is relaunched under a new uid. */
  async rekey(oldUid: string, newUid: string): Promise<void> {
    if (!oldUid || !newUid || oldUid === newUid) return;
    await this.db.fleetTask.updateMany({ where: { ownerUid: oldUid }, data: { ownerUid: newUid } });
    await this.db.fleetTask.updateMany({ where: { assignedUid: oldUid }, data: { assignedUid: newUid } });
    this.onChange?.();
  }
}
