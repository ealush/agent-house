// Checkouts (docs/spec/18-checkouts.md): repository-level concurrency, overlaps,
// integration compatibility checks, pinning, recreation, and automatic reclamation.
import type { AttachedTerminals } from '../attachedTerminal.ts';
import { expandHome } from '../config.ts';
import type { Core } from '../core.ts';
import { shortPath } from '../sessions.ts';
import { assertOwner, assertOwnerKnown, HttpError, ownerKnown, personDevice, readJson, send, str } from '../http.ts';
import type { CheckoutsService } from '../checkouts/service.ts';
import { withoutValues, type CheckoutSetups } from '../checkouts/setup.ts';
import { route, type Audit, type Route } from './router.ts';

export type CheckoutsRouteDeps = {
  audit: Audit;
  core: Core;
  terminals: AttachedTerminals;
  checkouts: CheckoutsService;
  setups: CheckoutSetups;
};

/** A folder of this machine, by its whole path or from the home folder. */
function folder(v: unknown): string {
  const dir = expandHome(str(v, 'cwd', 1024).trim());
  if (!dir.startsWith('/')) throw new HttpError(400, 'cwd must be a whole path', 'invalid_path');
  return dir;
}
const names = (v: unknown, field: string): string[] => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > 200 || !v.every((x) => typeof x === 'string' && x.length <= 1024)) throw new HttpError(400, `${field} must be a list of names`);
  return v;
};

export function checkoutsRoutes({ audit, core, terminals, checkouts, setups }: CheckoutsRouteDeps): Route[] {
  return [
    // What's run and copied in a new session's checkout of the project `cwd` is in (checkouts/setup.ts).
    // Anybody may see it, names and never what's in a file or a variable; those are a person's to see, and what it does is
    // theirs to say, as it runs as them.
    route('GET', /^\/api\/checkouts\/setup$/, async ({ req, res, url }) => {
      const v = await setups.view(folder(url.searchParams.get('cwd') ?? ''));
      return send(res, 200, ownerKnown(req) ? v : withoutValues(v));
    }),
    route('PUT', /^\/api\/checkouts\/setup$/, async ({ req, res, caller }) => {
      assertOwnerKnown(req, 'say how a new session’s checkout is set up');
      const body = await readJson(req);
      const command = body.command === null || body.command === undefined ? null : str(body.command, 'command', 64 * 1024);
      const proposal = body.proposal === null || body.proposal === undefined ? null : str(body.proposal, 'proposal', 64);
      const env = body.env === null || body.env === undefined ? null : str(body.env, 'env', 64);
      if (body.at !== undefined && body.at !== null && !Number.isInteger(body.at)) throw new HttpError(400, 'at must be the time of the answer you were shown');
      const out = await setups.set(folder(body.cwd), { command, files: names(body.files, 'files'), secrets: names(body.secrets, 'secrets'), proposal, env, at: body.at as number | null | undefined, by: personDevice(req, caller) });
      // Not its words: a line can hold a key.
      audit(req, 'checkout.setup', { project: out.project?.path, command: out.command !== null, files: out.files.length, secrets: out.files.filter((f) => f.secret).length });
      return send(res, 200, out);
    }),
    // What a session's own setup said when it failed. For a person: it can hold a key.
    route('GET', /^\/api\/sessions\/([\w-]{1,40})\/setup$/, async ({ req, res, m }) => {
      assertOwner(req, 'see what a setup said');
      const said = await core.setupSaid(m[1]);
      const at = await checkouts.ofSetup(m[1]);
      const { command, env, why } = at.top !== null ? await setups.lineNow(at.main) : { command: null, env: null, why: at.why };
      return send(res, 200, { ...said, now: { command, env, why, root: at.top && shortPath(at.top), project: at.main && shortPath(at.main) } });
    }),
    // Runs the setup once more, in the session's terminal: the line you agree to now and the variables with it, and they're named, so they're ones you've seen.
    route('POST', /^\/api\/sessions\/([\w-]{1,40})\/setup$/, async ({ req, res, m }) => {
      const uid = m[1];
      assertOwner(req, 'run a checkout’s setup again');
      // Where it was given, and looked at again each time before anything goes on.
      const its = async () => {
        const now = await checkouts.ofSetup(uid);
        if (now.top === null) throw new HttpError(409, `${now.why} Nothing was run.`, 'setup_nowhere');
        return now;
      };
      if (!(await core.setupSaid(uid)).command) throw new HttpError(404, 'This session has no setup to run again.');
      const at = await its();
      const body = await readJson(req);
      const line = str(body.command, 'command', 4000);
      const env = body.env === null || body.env === undefined ? null : str(body.env, 'env', 64);
      const agreed = async () => {
        if ((await its()).top !== at.top) throw new HttpError(409, 'It has another checkout by now. Nothing was run.', 'setup_nowhere');
        const now = await setups.lineNow(at.main);
        if (now.command !== line || (now.env?.id ?? null) !== env) throw new HttpError(409, `${now.why ?? 'You agreed to another command, or to other variables with it, since.'} Nothing was run.`, 'setup_changed');
        return now.vars;
      };
      await core.setUpAgain(uid, line, at.top, agreed, async (type) => terminals.open(uid, line, true, { env: await at.env(await agreed()), cwd: at.top, type }));
      audit(req, 'checkout.setup-again', { uid });
      return send(res, 200, { ok: true });
    }),
    route('GET', /^\/api\/checkouts$/, async ({ res, url }) => {
      const repo = url.searchParams.get('repo')?.trim() || undefined;
      return send(res, 200, await checkouts.list(repo));
    }),
    route('POST', /^\/api\/checkouts\/gc$/, async ({ req, res }) => {
      const body = await readJson(req);
      const dryRun = body.dryRun === true;
      const out = await checkouts.runGc({ dryRun });
      audit(req, 'checkouts.gc', { dryRun, reclaimed: out.reclaimed.length, reclaimedBytes: out.reclaimedBytes });
      return send(res, 200, out);
    }),
    route('GET', /^\/api\/checkouts\/(ck-[\w-]{1,32})$/, async ({ res, m }) => {
      return send(res, 200, await checkouts.get(m[1]));
    }),
    route('POST', /^\/api\/checkouts\/(ck-[\w-]{1,32})\/pin$/, async ({ req, res, m }) => {
      const body = await readJson(req);
      if (typeof body.pinned !== 'boolean') throw new HttpError(400, 'pinned must be true or false');
      const out = await checkouts.setPinned(m[1], body.pinned);
      audit(req, 'checkout.pin', { id: m[1], pinned: body.pinned });
      return send(res, 200, out);
    }),
    route('POST', /^\/api\/checkouts\/(ck-[\w-]{1,32})\/check$/, async ({ req, res, m }) => {
      const out = await checkouts.checkIntegration(m[1]);
      audit(req, 'checkout.check', { id: m[1], clean: out.integration?.clean ?? null });
      return send(res, 200, out);
    }),
    route('POST', /^\/api\/checkouts\/(ck-[\w-]{1,32})\/recreate$/, async ({ req, res, m }) => {
      const out = await checkouts.recreate(m[1]);
      audit(req, 'checkout.recreate', { id: m[1], path: out.path });
      return send(res, 200, out);
    }),
    route('DELETE', /^\/api\/checkouts\/(ck-[\w-]{1,32})$/, async ({ req, res, url, m }) => {
      const body = await readJson(req);
      const force = url.searchParams.get('force') === '1' || body.force === true;
      const out = await checkouts.remove(m[1], force);
      audit(req, 'checkout.remove', { id: m[1], path: out.path, force, reclaimedBytes: out.reclaimedBytes });
      return send(res, 200, out);
    }),
  ];
}
