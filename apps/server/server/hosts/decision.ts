// On a joined host: that the request being answered comes from its hub, which has already
// decided who may (supervision is the hub's; the asking session isn't known here). Set around
// the request by main.ts, read by Core.assertControl. The guardrails on answering a prompt
// (server/agentgate.ts) still run here, against the prompt on this host's screen.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Decided } from './operations.ts';

export const decision = new AsyncLocalStorage<Decided>();
