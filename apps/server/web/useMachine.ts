// What works for a session on the machine it runs on, and whose files are its own (web/machines.ts).
import { useContext } from 'react';
import type { HostApi, RunsOn } from './api.ts';
import { clientOf, worksFor } from './machines.ts';
import { HostFeaturesContext } from './ModelPicker.tsx';

type Placed = { host: string; runsOn?: RunsOn | null } | null | undefined;

/** Whether something works for this session: `multiHostExecution` from `version` on, when it's on a joined host. */
export function useWorks(x: Placed): (version: number) => boolean {
  const features = useContext(HostFeaturesContext)(x?.host ?? '');
  return (version) => worksFor(x, features, version);
}

/** The client for a session: its own machine's files, uploads among them. */
export function useClientOf(client: HostApi, x: Placed): HostApi {
  return clientOf(client, x, useContext(HostFeaturesContext)(x?.host ?? ''));
}
