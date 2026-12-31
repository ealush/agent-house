/** Every feature's version added up. A feature is never taken back and its version only rises (AGENTS.md), so an older ah has less. */
export const featureSum = (features: Record<string, number>): number => Object.values(features).reduce((n, version) => n + version, 0);

/**
 * Whether the server running this page is older than it (the checkout was rebuilt, the server not
 * restarted). `api` can't tell (it never moves, AGENTS.md); what each announces can
 * (server/features.ts). The page has only the sum of what it was built with: the names would be
 * half a kilobyte of its first load.
 */
export function hostBehind(running: Record<string, number> | undefined): boolean {
  return !!running && typeof __AH_FEATURE_SUM__ !== 'undefined' && featureSum(running) < __AH_FEATURE_SUM__;
}
