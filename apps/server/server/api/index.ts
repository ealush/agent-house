// The whole HTTP API, as one ordered table per bounded context. The composition root
// (main.ts) hands in the services; each context's table takes only its own deps (the
// intersection below is just their union). Order matters only where patterns overlap,
// and within a context: the first match answers.
import { externalRoutes, type ExternalDeps } from './external.ts';
import { briefingRoutes, type BriefingRouteDeps } from './briefing.ts';
import { authRoutes, type AuthRouteDeps } from './auth.ts';
import { chatRoutes, type ChatRouteDeps } from './chat.ts';
import { checkoutsRoutes, type CheckoutsRouteDeps } from './checkouts.ts';
import { continuityRoutes, type ContinuityRouteDeps } from './continuity.ts';
import { envRoutes, type EnvRouteDeps } from './env.ts';
import { feedRoutes, type FeedRouteDeps } from './feed.ts';
import { filesRoutes, type FilesRouteDeps } from './files.ts';
import { gitRoutes, type GitRouteDeps } from './git.ts';
import { hostsRoutes, type HostsRouteDeps } from './hosts.ts';
import { inputRoutes, type InputRouteDeps } from './input.ts';
import { keptRoutes, type KeptRouteDeps } from './kept.ts';
import { lifecycleRoutes, type LifecycleRouteDeps } from './lifecycle.ts';
import { noticesRoutes, type NoticesRouteDeps } from './notices.ts';
import { previewsRoutes, type PreviewsRouteDeps } from './previews.ts';
import { pushRoutes, type PushRouteDeps } from './push.ts';
import { queueRoutes, type QueueRouteDeps } from './queue.ts';
import { searchRoutes, type SearchRouteDeps } from './search.ts';
import { snapshotsRoutes, type SnapshotsRouteDeps } from './snapshots.ts';
import { spacesRoutes, type SpacesRouteDeps } from './spaces.ts';
import { stateRoutes, type StateRouteDeps } from './state.ts';
import { subagentRoutes, type SubagentRouteDeps } from './subagents.ts';
import { systemRoutes, type SystemRouteDeps } from './system.ts';
import { storageRoutes, type StorageRouteDeps } from './storage.ts';
import { terminalsRoutes, type TerminalsRouteDeps } from './terminals.ts';
import { trustRoutes, type TrustRouteDeps } from './trust.ts';
import { usageRoutes, type UsageRouteDeps } from './usage.ts';
import { voiceRoutes, type VoiceRouteDeps } from './voice.ts';
import { windowsRoutes, type WindowsRouteDeps } from './windows.ts';
import type { Route } from './router.ts';

export type ApiDeps = AuthRouteDeps & ExternalDeps &
  BriefingRouteDeps &
  ChatRouteDeps &
  CheckoutsRouteDeps &
  ContinuityRouteDeps &
  EnvRouteDeps &
  FeedRouteDeps &
  FilesRouteDeps &
  GitRouteDeps &
  HostsRouteDeps &
  InputRouteDeps &
  KeptRouteDeps &
  LifecycleRouteDeps &
  NoticesRouteDeps &
  PreviewsRouteDeps &
  PushRouteDeps &
  QueueRouteDeps &
  SearchRouteDeps &
  SnapshotsRouteDeps &
  SpacesRouteDeps &
  StateRouteDeps &
  SubagentRouteDeps &
  SystemRouteDeps &
  StorageRouteDeps &
  TerminalsRouteDeps &
  TrustRouteDeps &
  UsageRouteDeps &
  VoiceRouteDeps &
  WindowsRouteDeps;

export function apiRoutes(d: ApiDeps): { auth: Route[]; routes: Route[] } {
  return {
    /** /api/auth/*: the only table with public routes (sign-in itself). */
    auth: authRoutes(d),
    routes: [
    ...stateRoutes(d),
    ...externalRoutes(d),
    ...briefingRoutes(d),
    ...lifecycleRoutes(d),
    ...hostsRoutes(d),
    ...keptRoutes(d),
    ...inputRoutes(d),
    ...queueRoutes(d),
    ...feedRoutes(d),
    ...subagentRoutes(d),
    ...snapshotsRoutes(d),
    ...terminalsRoutes(d),
    ...previewsRoutes(d),
    ...continuityRoutes(d),
    ...usageRoutes(d),
    ...gitRoutes(d),
    ...checkoutsRoutes(d),
    ...windowsRoutes(d),
    ...chatRoutes(d),
    ...voiceRoutes(d),
    ...searchRoutes(d),
    ...spacesRoutes(d),
    ...filesRoutes(d),
    ...pushRoutes(d),
    ...noticesRoutes(d),
    ...envRoutes(d),
    ...systemRoutes(d),
    ...storageRoutes(d),
    ...trustRoutes(d),
    ],
  };
}
