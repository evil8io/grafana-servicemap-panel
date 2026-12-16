import { TimeRange } from '@grafana/data';

const MAX_AGE = 5 * 60000;
const MAX_ENTRIES = 300;
const entries = new Map<string, { to: number; result: Promise<unknown> }>();

/**
 * A refresh of the dashboard moves the time range by a minute. For a result that changes slowly or costs much, the panel
 * uses the old result for 5 minutes. Another length of the time range is another result.
 */
export function cached<T>(key: unknown, range: TimeRange, load: () => Promise<T>): Promise<T> {
  const [from, to] = [range.from.valueOf(), range.to.valueOf()];
  const id = JSON.stringify([key, Math.round((to - from) / 60000)]);
  const old = entries.get(id);
  if (old && Math.abs(to - old.to) < MAX_AGE) {
    return old.result as Promise<T>;
  }
  const result = load();
  entries.delete(id);
  entries.set(id, { to, result });
  if (entries.size > MAX_ENTRIES) {
    entries.delete(entries.keys().next().value!);
  }
  // An error is not a result, so the next refresh tries again.
  result.catch(() => entries.get(id)?.result === result && entries.delete(id));
  return result;
}
