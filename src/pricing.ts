/**
 * API-equivalent prices in USD per million tokens.
 *
 * Source: Anthropic model table, cached 2026-11-03 (claude-api skill). On a
 * subscription plan you do not pay these prices: the number shows what the same
 * work would cost on the API. Update this table when prices change.
 *
 * Cache writes: 1.25x input (5-minute TTL), 2x input (1-hour TTL).
 * Cache reads are per model (0.1x input on older models, less on newer ones).
 */
export interface Price {
  input: number;
  output: number;
  cacheRead: number;
}

const PRICES: Record<string, Price> = {
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2 },
  'claude-mythos-5-2': { input: 8, output: 40, cacheRead: 0.2 },
  'claude-fable-5-1': { input: 10, output: 50, cacheRead: 0.25 },
  'claude-mythos-5-1': { input: 10, output: 50, cacheRead: 0.25 },
  'claude-fable-5': { input: 10, output: 50, cacheRead: 1 },
  'claude-mythos-5': { input: 10, output: 50, cacheRead: 1 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5 },
  'claude-opus-4-8': { input: 5, output: 25, cacheRead: 0.5 },
  'claude-opus-4-7': { input: 5, output: 25, cacheRead: 0.5 },
  'claude-opus-4-6': { input: 5, output: 25, cacheRead: 0.5 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2 },
  'claude-sonnet-4-6': { input: 3, output: 15, cacheRead: 0.3 },
  // Haiku 5.5: prompts up to 100K tokens. Longer prompts use HAIKU_5_5_LONG.
  // Cache-read price not published in the source table: assumed 0.1x input.
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01 },
  'claude-haiku-4-5': { input: 1, output: 5, cacheRead: 0.1 },
};

const HAIKU_5_5_LONG: Price = { input: 0.5, output: 2.5, cacheRead: 0.05 };

/** Fast mode costs 2x standard on the models that offer it. */
const FAST_MULTIPLIER = 2;

export interface Usage {
  input: number;
  output: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
}

export function emptyUsage(): Usage {
  return { input: 0, output: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0 };
}

export function totalTokens(u: Usage): number {
  return u.input + u.output + u.cacheWrite5m + u.cacheWrite1h + u.cacheRead;
}

/** Strips a date suffix such as -20251001 so dated ids match the table. */
export function normalizeModel(model: string): string {
  return model.replace(/-\d{8}$/, '').replace(/\[.*\]$/, '');
}

export function priceOf(model: string): Price | undefined {
  return PRICES[normalizeModel(model)];
}

/** Cost in USD, or null when the model is not in the price table. */
export function costOf(model: string, usage: Usage, fast = false): number | null {
  const id = normalizeModel(model);
  let price = PRICES[id];
  if (!price) return null;
  const promptTokens = usage.input + usage.cacheWrite5m + usage.cacheWrite1h + usage.cacheRead;
  if (id === 'claude-haiku-5-5' && promptTokens > 100_000) price = HAIKU_5_5_LONG;
  const usd =
    (usage.input * price.input +
      usage.cacheWrite5m * price.input * 1.25 +
      usage.cacheWrite1h * price.input * 2 +
      usage.cacheRead * price.cacheRead +
      usage.output * price.output) /
    1_000_000;
  return fast ? usd * FAST_MULTIPLIER : usd;
}
