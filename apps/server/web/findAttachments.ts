import { onHost, type HostApi } from './api.ts';
import { moveAttachments, type Attachment, type EditAttachments } from './attachments.tsx';

/** Whether a file is on the client's machine; null when that can't be told now (it's away). */
async function holds(client: Pick<HostApi, 'fs'>, path: string): Promise<boolean | null> {
  const res = await fetch(client.fs.url(path)).catch(() => null);
  void res?.body?.cancel().catch(() => {});
  return res?.ok ? true : res && [400, 403, 404].includes(res.status) ? false : null;
}

/**
 * A draft keeps its files' paths and not which machine they're on, and its session may have moved since:
 * one that isn't on the session's machine is looked for on `others`, and put there from the one that has it.
 */
export async function findAttachments(client: HostApi, files: Attachment[], others: string[], edit: EditAttachments): Promise<void> {
  await Promise.all(
    files.map(async (f) => {
      if (!f.path || (await holds(client, f.path)) !== false) return;
      for (const on of others) {
        if (on === client.machine || !(await holds(onHost(client, on), f.path))) continue;
        // Taken out, or on its way to yet another machine meanwhile: that stands.
        let still = false;
        edit((l) => ((still = l.some((x) => x.id === f.id && x.path === f.path && x.on === client.machine)), l));
        return still ? moveAttachments(client, [{ ...f, on }], edit) : undefined;
      }
    }),
  );
}
