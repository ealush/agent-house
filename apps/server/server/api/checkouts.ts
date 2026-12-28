// Checkouts (docs/spec/18-checkouts.md): repository-level concurrency, overlaps,
// integration compatibility checks, pinning, recreation, and automatic reclamation.
import { expandHome } from '../config.ts';
import { assertOwnerKnown, HttpError, ownerKnown, personDevice, readJson, send, str } from '../http.ts';
import type { CheckoutsService } from '../checkouts/service.ts';
import { withoutValues, type CheckoutSetups } from '../checkouts/setup.ts';
import { route, type Audit, type Route } from './router.ts';

export type CheckoutsRouteDeps = {
  audit: Audit;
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

export function checkoutsRoutes({ audit, checkouts, setups }: CheckoutsRouteDeps): Route[] {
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
      const out = await setups.set(folder(body.cwd), { command, files: names(body.files, 'files'), secrets: names(body.secrets, 'secrets'), proposal, env, by: personDevice(req, caller) });
      // Not its words: a line can hold a key.
      audit(req, 'checkout.setup', { project: out.project?.path, command: out.command !== null, files: out.files.length, secrets: out.files.filter((f) => f.secret).length });
      return send(res, 200, out);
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
