export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

/** Local calendar date as YYYY-MM-DD. */
export function ymd(date: Date): string {
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${m}-${d}`;
}

/** The Monday (local time) of the week that contains `ts`, as YYYY-MM-DD. */
export function weekStart(ts: number): string {
  const d = new Date(ts);
  const sinceMonday = (d.getDay() + 6) % 7;
  return ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() - sinceMonday));
}

/** The Monday one week after `weekKey` (a YYYY-MM-DD Monday). DST-safe. */
export function nextWeek(weekKey: string): string {
  const [y, m, d] = weekKey.split('-').map(Number) as [number, number, number];
  return ymd(new Date(y, m - 1, d + 7));
}

/** Local midnight `days` calendar days before `ts`. DST-safe. */
export function daysBefore(ts: number, days: number): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - days).getTime();
}

/**
 * WakaTime-style active time: add every gap between consecutive events that is
 * at most `timeoutMs`. Longer gaps count as a break. Each gap is credited to the
 * key of its earlier event.
 */
export function activeMsByKey(
  timestamps: readonly number[],
  timeoutMs: number,
  keyOf: (ts: number) => string,
): Map<string, number> {
  const sorted = [...timestamps].sort((a, b) => a - b);
  const result = new Map<string, number>();
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!;
    const gap = sorted[i]! - prev;
    if (gap > 0 && gap <= timeoutMs) {
      const key = keyOf(prev);
      result.set(key, (result.get(key) ?? 0) + gap);
    }
  }
  return result;
}

/** Linear-interpolated percentile, p in [0, 1]. Null for an empty list. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (idx - lo);
}
