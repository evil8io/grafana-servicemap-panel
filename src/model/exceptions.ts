export interface Exception {
  type: string;
  message: string;
  stacktrace: string;
  /** The number of spans with this exception in the traces that the search returned. */
  count: number;
  /** The last span with this exception. */
  traceId: string;
  time: number;
  trace: TraceInfo;
}

/** The facts about a trace that a search for its logs needs. */
export interface TraceInfo {
  id: string;
  time: number;
  /** Milliseconds. */
  duration: number;
  services: string[];
}

interface Attribute {
  key: string;
  value?: { stringValue?: string };
}
export interface TraceSearch {
  traces?: Array<{
    traceID: string;
    durationMs?: number;
    serviceStats?: Record<string, unknown>;
    spanSets?: Array<{
      spans?: Array<{ name?: string; startTimeUnixNano: string; durationNanos?: string; attributes?: Attribute[] }>;
    }>;
  }>;
}

export const infoOf = (
  trace: NonNullable<TraceSearch['traces']>[number],
  span: { startTimeUnixNano: string }
): TraceInfo => ({
  id: trace.traceID,
  time: Number(span.startTimeUnixNano) / 1e6,
  duration: trace.durationMs ?? 0,
  services: Object.keys(trace.serviceStats ?? {}),
});

/** Two messages that differ only in numbers and IDs are the same exception. */
export const VARIABLE_TEXT = /[0-9a-f]{8,}|\d+/gi;
const same = (message: string) => message.replace(VARIABLE_TEXT, '#');

export function groupExceptions(result: TraceSearch): Exception[] {
  const groups = new Map<string, Exception>();
  (result.traces ?? []).forEach((trace) =>
    (trace.spanSets ?? [])
      .flatMap((set) => set.spans ?? [])
      .forEach((span) => {
        const value = (name: string) =>
          span.attributes?.find((a) => a.key === `exception.${name}`)?.value?.stringValue ?? '';
        const exception = {
          type: value('type'),
          message: value('message'),
          stacktrace: value('stacktrace'),
          count: 1,
          traceId: trace.traceID,
          time: Number(span.startTimeUnixNano) / 1e6,
          trace: infoOf(trace, span),
        };
        if (!exception.type && !exception.message) {
          return;
        }
        const key = JSON.stringify([exception.type, same(exception.message)]);
        const old = groups.get(key);
        const latest = old && old.time > exception.time ? old : exception;
        groups.set(key, { ...latest, count: (old?.count ?? 0) + 1 });
      })
  );
  return [...groups.values()].sort((a, b) => b.count - a.count || b.time - a.time);
}

/** The services in the traces. Undefined when the Tempo version does not report them. */
export function servicesOf(result: TraceSearch): Set<string> | undefined {
  const names = (result.traces ?? []).flatMap((t) => Object.keys(t.serviceStats ?? {}));
  return names.length ? new Set(names) : undefined;
}
