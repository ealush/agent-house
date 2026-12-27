// What tokens would cost at a provider's API list prices: an estimate, never a bill.
// A subscription plan bills differently (or not per token at all), so every estimate
// says what it's based on, and a model ah has no price for is `unknown`, not zero.
//
// Built in: Anthropic's published list prices as of 2026-12-27, OpenAI's as of 2026-12-12 (USD
// per million tokens). An Anthropic cache write costs 1.25x input for five minutes and 2x for an
// hour; OpenAI charges no cache write fee. Configured prices (`usage.prices` in config)
// replace these by model id.

export type Price = { input: number; output: number; cacheRead: number; /** Kept for five minutes. */ cacheWrite: number; /** Kept for an hour. */ cacheWrite1h: number };
export type PriceBasis = 'list_price' | 'configured';

export const LIST_PRICES_AS_OF = '2026-12-27';

const P = (input: number, output: number, cacheRead: number): Price => ({ input, output, cacheRead, cacheWrite: input * 1.25, cacheWrite1h: input * 2 });
const O = (input: number, output: number, cacheRead: number): Price => ({ input, output, cacheRead, cacheWrite: 0, cacheWrite1h: 0 });

export const LIST_PRICES: Record<string, Price> = {
  // Anthropic
  'claude-fable-5-2': P(8, 40, 0.2),
  'claude-mythos-5-2': P(8, 40, 0.2),
  'claude-fable-5-1': P(10, 50, 0.25),
  'claude-mythos-5-1': P(10, 50, 0.25),
  'claude-fable-5': P(10, 50, 1),
  'claude-opus-5-6': P(4, 20, 0.2),
  'claude-opus-5-5': P(4, 20, 0.2),
  'claude-opus-5': P(5, 25, 0.5),
  'claude-opus-4-8': P(5, 25, 0.5),
  'claude-opus-4-7': P(5, 25, 0.5),
  'claude-opus-4-6': P(5, 25, 0.5),
  'claude-sonnet-5-6': P(2, 10, 0.1),
  'claude-sonnet-5-5': P(2, 10, 0.1),
  'claude-sonnet-5': P(2, 10, 0.2),
  'claude-sonnet-4-6': P(3, 15, 0.3),
  // Prompts up to 100K tokens; past that it's $0.50 / $2.50, which a daily total can't tell apart.
  'claude-haiku-5-5': P(0.1, 0.5, 0.01),
  'claude-haiku-4-5': P(1, 5, 0.1),
  // OpenAI (standard context rates; requests >272K tokens carry higher tiered pricing)
  'gpt-6.3-astra': O(8, 40, 0.4),
  'gpt-6.2-astra': O(8, 40, 0.4),
  'gpt-6.2-sol': O(2, 10, 0.1),
  'gpt-6.1-sol': O(2, 10, 0.1),
  'gpt-6.1-terra': O(1, 5, 0.05),
  'gpt-6-luna': O(0.1, 0.5, 0.01),
};

/** Which provider a model id belongs to, for grouping (not for billing). */
export function providerOf(model: string, harness: string): string {
  const m = model.toLowerCase();
  if (m.startsWith('claude') || harness === 'claude') return 'anthropic';
  if (/^(gpt|o\d|codex)/.test(m) || harness === 'codex') return 'openai';
  if (m.startsWith('gemini') || harness === 'gemini') return 'google';
  if (m.startsWith('grok') || harness === 'grok') return 'xai';
  return 'unknown';
}

/** A dated id ("claude-opus-4-8-20260101") or a 1M-context suffix still names its model. */
function baseId(model: string): string {
  return model.toLowerCase().replace(/\[.*\]$/, '').replace(/-\d{8}$/, '');
}

export function priceOf(model: string, configured: Record<string, Partial<Price>> = {}): { price: Price; basis: PriceBasis } | null {
  const id = baseId(model);
  const c = configured[model] ?? configured[id];
  if (c && typeof c.input === 'number' && typeof c.output === 'number') {
    return { price: { input: c.input, output: c.output, cacheRead: c.cacheRead ?? c.input, cacheWrite: c.cacheWrite ?? c.input, cacheWrite1h: c.cacheWrite1h ?? c.cacheWrite ?? c.input }, basis: 'configured' };
  }
  const list = LIST_PRICES[id];
  return list ? { price: list, basis: 'list_price' } : null;
}

export type Tokens = { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; /** Of those, the ones kept for an hour. */ cacheWrite1hTokens?: number };

/** USD at the price given, or null when there's no price to apply. */
export function estimate(t: Tokens, p: { price: Price } | null): number | null {
  if (!p) return null;
  const { price } = p;
  const hour = t.cacheWrite1hTokens ?? 0;
  return (t.inputTokens * price.input + t.outputTokens * price.output + t.cacheReadTokens * price.cacheRead + (t.cacheWriteTokens - hour) * price.cacheWrite + hour * price.cacheWrite1h) / 1_000_000;
}
