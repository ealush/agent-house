import { HttpError, send } from '../http.ts';
import type { StorageService } from '../storage/service.ts';
import type { ProjectSummary, StorageKind } from '../storage/model.ts';
import { route, type Route } from './router.ts';

export type StorageRouteDeps = { storage: StorageService };
const page = <T>(items: T[], url: URL) => {
  const offset = Math.max(0, Math.min(1_000_000, Math.floor(Number(url.searchParams.get('offset')) || 0)));
  const limit = Math.max(1, Math.min(100, Math.floor(Number(url.searchParams.get('limit')) || 50)));
  return { items: items.slice(offset, offset + limit), total: items.length };
};

/** Only looking: these routes never change retention, compact a database or remove a file. */
export function storageRoutes({ storage }: StorageRouteDeps): Route[] {
  return [
    route('GET', /^\/api\/storage$/, ({ res }) => {
      const { projects, files: _, ...summary } = storage.view();
      const assignedParts = summary.parts.map((part) => ({ kind: part.kind, bytes: projects.reduce((sum, p) => sum + (p.parts.find((v) => v.kind === part.kind)?.bytes ?? 0), 0) }));
      return send(res, 200, { ...summary, projectCount: projects.length, projectBytes: projects.reduce((sum, p) => sum + p.bytes, 0), assignedParts, automaticCleanup: false });
    }),
    route('GET', /^\/api\/storage\/projects$/, ({ res, url }) => {
      const view = storage.view();
      const q = (url.searchParams.get('q') ?? '').slice(0, 200).toLocaleLowerCase();
      const items: ProjectSummary[] = view.projects.filter((p) => p.name.toLocaleLowerCase().includes(q)).map(({ sessions, ...p }) => ({ ...p, sessionCount: sessions.length }));
      const sort = url.searchParams.get('sort');
      items.sort(sort === 'name' ? (a, b) => a.name.localeCompare(b.name) : sort === 'used' ? (a, b) => b.lastUsedAt - a.lastUsedAt : (a, b) => b.bytes - a.bytes);
      return send(res, 200, { ...page(items, url), countedAt: view.countedAt, state: view.state });
    }),
    route('GET', /^\/api\/storage\/projects\/([\w-]{1,40})$/, ({ res, url, m }) => {
      const view = storage.view();
      const project = view.projects.find((p) => p.id === m[1]);
      if (!project) throw new HttpError(404, 'project is not in this storage count');
      const { sessions, ...info } = project;
      return send(res, 200, { project: { ...info, sessionCount: sessions.length }, ...page(sessions, url), countedAt: view.countedAt, state: view.state });
    }),
    route('GET', /^\/api\/storage\/files\/(archive|copies|attachments|other)$/, ({ res, url, m }) => {
      const view = storage.view();
      const kind = m[1] as StorageKind;
      const q = (url.searchParams.get('q') ?? '').slice(0, 200).toLocaleLowerCase();
      const items = view.files.filter((f) => f.kind === kind && !f.assigned && f.name.toLocaleLowerCase().includes(q)).sort((a, b) => b.bytes - a.bytes);
      return send(res, 200, { ...page(items, url), countedAt: view.countedAt, state: view.state });
    }),
  ];
}
