import { Change, Stats } from '../types';
import { infoOf, TraceInfo, TraceSearch, VARIABLE_TEXT } from './exceptions';
import { Limits, slowLevel } from './graph';

export interface SlowOperation {
  name: string;
  /** The query of a database call, or the route of an HTTP call when the name does not contain it. */
  detail: string;
  count: number;
  /** A call can be slow and fail, for example after a timeout. */
  failed: number;
  /** Seconds. */
  median: number;
  max: number;
  /** The trace with the slowest call. */
  traceId: string;
  trace: TraceInfo;
}

/** Above this number of seconds, a call counts as slow. Without an earlier period, the slowest 5 % of the calls count. */
export function slowLimit(s: Stats & { change?: Change; average?: Stats }, limits: Limits): number | undefined {
  const before = s.change?.earlier?.p95;
  return slowLevel(s, limits) > 1 && before ? before * limits.slow : (s.p95 ?? s.average?.p95 ?? undefined);
}

export function groupSlow(result: TraceSearch): SlowOperation[] {
  const groups = new Map<string, SlowOperation & { times: number[] }>();
  (result.traces ?? []).forEach((trace) =>
    (trace.spanSets ?? [])
      .flatMap((set) => set.spans ?? [])
      .forEach((span) => {
        const value = (...names: string[]) => {
          const found = names.map((n) => span.attributes?.find((a) => a.key === n)?.value?.stringValue);
          // Tempo returns the text "nil" for an attribute that the span does not have.
          return found.find((v) => v && v !== 'nil') ?? '';
        };
        const seconds = Number(span.durationNanos) / 1e9;
        const name = span.name || value('name') || 'Call';
        const query = value('db.query.summary', 'db.query.text', 'db.statement');
        const route = [value('http.request.method'), value('http.route')].filter(Boolean).join(' ');
        const detail = [query || route].find((x) => x && !name.includes(x)) ?? '';
        if (!Number.isFinite(seconds)) {
          return;
        }
        const key = JSON.stringify([name, detail].map((x) => x.replace(VARIABLE_TEXT, '#')));
        const old = groups.get(key) ?? {
          name,
          detail,
          count: 0,
          failed: 0,
          median: 0,
          max: -1,
          traceId: '',
          trace: { id: '', time: 0, duration: 0, services: [] },
          times: [],
        };
        groups.set(key, {
          ...old,
          count: old.count + 1,
          failed: old.failed + (value('status') === 'error' ? 1 : 0),
          times: [...old.times, seconds],
          ...(seconds > old.max ? { max: seconds, traceId: trace.traceID, trace: infoOf(trace, span) } : {}),
        });
      })
  );
  return [...groups.values()]
    .map(({ times, ...rest }) => ({ ...rest, median: times.sort((a, b) => a - b)[Math.floor(times.length / 2)] }))
    .sort((a, b) => b.count * b.median - a.count * a.median);
}
