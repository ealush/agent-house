// Rows the palette lists that only it has: it's loaded before it asks for them (CommandPalette.tsx).
import { waitForWindow, type HostApi, type State, type Win } from './api.ts';
import { showError } from './ask.tsx';
import type { PaletteNode } from './paletteProviders.ts';
import { removeQueued, takeQueued } from './queueActs.ts';
import { placeOf } from './requeue.ts';

/** Run in project: each project, then what to start there. `more`: New session, with its options. */
export async function projectRows({ state, client, refresh, fromHere, open, more }: { state: State; client: HostApi; refresh: (host: string) => ReturnType<Parameters<typeof waitForWindow>[0]>; fromHere: () => () => boolean; open: (uid: string) => void; more: (at: { cwd: string; host: string }) => void }): Promise<PaletteNode[]> {
  const host = state.hostname;
  const projects = await client.projects().catch(() => [] as string[]);
  const presets = state.presets.filter((p) => p.available !== false && !p.hidden);
  return projects.slice(0, 30).map((path) => ({
    key: `project:${path}`,
    label: path.replace(/\/$/, '').split('/').pop() || path,
    icon: 'files' as const,
    detail: path,
    children: [
      ...presets.map((p) => ({
        key: `run:${p.id}`,
        label: `New ${p.name}`,
        agent: p.id === 'shell' ? null : p.id,
        detail: 'Starts at once with its defaults',
        run: () => {
          const still = fromHere();
          void client
            .create({ preset: p.id, cwd: path, session: state.defaultSession, label: '', resume: false })
            .then(async (out) => {
              await waitForWindow(() => refresh(host), { id: out.id, uid: out.uid });
              if (still()) open(out.uid);
            })
            .catch((e) => showError(e, `Couldn't start ${p.name}`));
        },
      })),
      { key: 'custom', label: 'New session with options…', icon: 'plus' as const, run: () => more({ cwd: path, host }) },
    ],
  }));
}

/** Turn and queue: each queued message, with what you can do to it. `toBox`: its box on the page, for one taken out to edit. */
export async function queueRows({ client, w, undo, refresh, onToast, toBox }: { client: HostApi; w: Win; undo: boolean; refresh: () => void; onToast: (msg: string) => void; toBox: () => void }): Promise<PaletteNode[]> {
  const items = await client.queue(w.uid);
  const failed = (e: unknown) => showError(e, "Couldn't change the queue");
  return items.map((item, n) => {
    const first = item.text.split('\n')[0];
    return {
      key: `queued:${item.id}`,
      label: first.length > 70 ? `${first.slice(0, 69)}…` : first,
      icon: 'queue' as const,
      detail: n === 0 ? 'Queued · next' : `Queued · #${n + 1}`,
      children: [
        { key: 'send', label: 'Send now', icon: 'send' as const, detail: 'Stop the current turn and deliver this now', run: () => void client.sendNow(w.uid, item.id).then(() => (onToast('Sent'), refresh()), failed) },
        {
          key: 'edit',
          label: 'Edit',
          icon: 'edit' as const,
          detail: 'Take it out of the queue and into the composer',
          run: () => void (async () => {
            // Its box on the page first: it takes the words, and their place in the queue.
            toBox();
            if (!(await takeQueued(client, w.uid, item, placeOf(items, item.id), w.runsOn?.id))) return refresh();
            onToast('Back in the composer');
            refresh();
          })().catch(failed),
        },
        { key: 'cancel', label: 'Cancel', icon: 'close' as const, detail: 'Drop this message', run: () => void removeQueued(client, undo, w.uid, item.id, refresh).then((said) => (said || onToast('Cancelled'), refresh()), failed) },
      ],
    };
  });
}
