/**
 * What the page was built to use that the server running it doesn't announce: the server is older
 * than the page it serves (the checkout was rebuilt, the server not restarted). `api` can't tell
 * (it never moves, AGENTS.md); each feature's version can (server/features.ts). Empty: in step.
 */
export function hostBehind(running: Record<string, number> | undefined): string[] {
  if (!running) return [];
  const built = typeof __AH_FEATURES__ === 'undefined' ? {} : __AH_FEATURES__;
  return Object.entries(built)
    .filter(([name, version]) => (running[name] ?? 0) < version)
    .map(([name]) => name);
}
