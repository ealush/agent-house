import { shellQuote, type HostApi } from './api.ts';
import { splitUploads } from './uploads.ts';
import { fetched } from './attachments.tsx';

/** Words for a session on another machine: the uploads they name put there, and named where they are then. */
export async function moveUploads(text: string, from: HostApi, to: HostApi): Promise<string> {
  if (from.machine === to.machine) return text;
  let out = text;
  for (const u of splitUploads(text).uploads) {
    const path = await to.upload(await fetched(from, u.path, u.name));
    out = out.replaceAll(shellQuote(u.path), () => shellQuote(path));
  }
  return out;
}
