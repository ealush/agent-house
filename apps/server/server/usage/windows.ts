// The small part of a plan report that can leave the host. A provider may report
// several windows of the same length, including ones with nothing used yet.
import { providerOf } from './prices.ts';

export type UsageWindow = {
  harness: string;
  provider: string;
  window: string;
  usedPercent: number | null;
  windowMinutes: number | null;
  resetsAt: number | null;
  source: string;
  observedAt: number;
};

export function limitName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  return name && name.length <= 80 && !/[\p{Cc}\p{Cf}]/u.test(name) ? name : null;
}

function observation(ms: unknown): number | null {
  return typeof ms === 'number' && Number.isSafeInteger(ms) && ms > 0 ? Math.floor(ms / 1000) : null;
}

function report(harness: string, source: string, observedAt: number) {
  const windows = new Map<string, UsageWindow>();
  // Claude's whole and down, as its own /usage shows it: 100 is only said once it's reached. Over it, it's reached too.
  function add(window: string, windowMinutes: number | null, percent: unknown, reset: unknown) {
    if (windows.has(window) || typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0) return;
    const resetsAt = reset == null || reset === '' ? null : typeof reset === 'string' ? Math.floor(Date.parse(reset) / 1000) : NaN;
    if (resetsAt !== null && !Number.isFinite(resetsAt)) return;
    windows.set(window, { harness, provider: providerOf('', harness), window, usedPercent: Math.min(100, harness === 'claude' ? Math.floor(percent) : percent), windowMinutes, resetsAt, source, observedAt });
  }
  return { add, windows };
}

const periods = {
  weekly: ['Weekly', 10080],
  seven_day: ['Weekly', 10080],
  five_hour: ['Session', 300],
  session: ['Session', 300],
  daily: ['Daily', 1440],
  monthly: ['Monthly', null],
} as const;

/** Claude Code caches the answer behind /usage. The display percent is
 * already out of 100. is_active can be false for an unused model like Fable. */
export function claudeWindows(profile: any): UsageWindow[] {
  const cache = profile?.cachedUsageUtilization;
  const observedAt = observation(cache?.fetchedAtMs);
  const usage = cache?.utilization;
  if (!observedAt || !usage || (cache.accountUuid && cache.accountUuid !== profile.oauthAccount?.accountUuid)) return [];
  const { add, windows } = report('claude', 'provider_telemetry', observedAt);
  for (const item of Array.isArray(usage.limits) ? usage.limits : []) {
    const kind = limitName(item?.kind);
    const period = kind?.replace(/_(all|scoped)$/, '');
    if (!period || !Object.hasOwn(periods, period)) continue;
    const [span, minutes] = periods[period as keyof typeof periods];
    const { model, surface } = item.scope ?? {};
    const scope = [model, surface].map((s) => limitName(s?.display_name) ?? limitName(s?.id) ?? limitName(s)).filter(Boolean).join(' · ') || limitName(item.scope_key);
    if (!scope && (model || surface || kind?.endsWith('_scoped'))) continue;
    add(`${span} (${scope || 'all models'})`, minutes, item.percent, item.resets_at);
  }
  // Older versions have just the flat buckets. A current report can also
  // carry the same weekly allowance in both shapes.
  for (const [key, label] of [
    ['five_hour', 'Session (all models)'],
    ['seven_day', 'Weekly (all models)'],
    ['seven_day_opus', 'Weekly (Opus)'],
    ['seven_day_sonnet', 'Weekly (Sonnet)'],
    ['seven_day_fable', 'Weekly (Fable)'],
  ]) {
    const bucket = usage[key];
    if (bucket) add(label, key === 'five_hour' ? 300 : 10080, bucket.utilization, bucket.resets_at);
  }
  return [...windows.values()];
}

/** Omarchy's current agent panel snapshot, when installed. Unlike the
 * harnesses themselves, the panel records fractions in [0, 1]. */
export function panelWindows(id: string, data: any): UsageWindow[] {
  const observedAt = observation(data?.limitsFetchedAt);
  if (!observedAt || data.schemaVersion !== 1 || data.id !== id || data.ready !== true || data.limitsStale || !Array.isArray(data.limits)) return [];
  const { add, windows } = report(id === 'agy' ? 'gemini' : id, 'omarchy', observedAt);
  for (const item of data.limits) {
    const label = limitName(item?.title) ?? limitName(item?.label);
    if (!label || typeof item.percent !== 'number' || item.percent < 0 || item.percent > 1) continue;
    const minutes = /\bweekly\b/i.test(label) ? 10080 : /\bsession\b/i.test(label) ? 300 : null;
    add(id === 'claude' ? claudePanelLabel(label) : label, minutes, Math.round(item.percent * 10000) / 100, item.resetsAt);
  }
  return [...windows.values()];
}

function claudePanelLabel(label: string): string {
  if (label === 'Session (5-hour)' || label === 'Session') return 'Session (all models)';
  if (label === 'Weekly (7-day)' || label === 'Weekly') return 'Weekly (all models)';
  return label.replace(/^(.+) (Weekly|Session|Monthly)$/, '$2 ($1)');
}

/** Only use the panel to refresh a Claude window if it names the same
 * signed-in account. Never return account information with a window. */
export function latestClaudeWindows(profile: any, panel: any): UsageWindow[] {
  const windows = new Map(claudeWindows(profile).map((w) => [w.window, w]));
  const account = profile?.oauthAccount?.emailAddress;
  if (typeof account === 'string' && account && account === panel?.accountName) {
    for (const w of panelWindows('claude', panel)) {
      if (w.observedAt > (windows.get(w.window)?.observedAt ?? 0)) windows.set(w.window, w);
    }
  }
  return [...windows.values()];
}
