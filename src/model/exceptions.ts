export interface Exception {
  type: string;
  message: string;
  stacktrace: string;
  /** The message is the status message of a span without an exception. */
  status?: boolean;
  /** The number of traces with this exception in the traces that the search returned. */
  count: number;
  /** The last span with this exception. */
  traceId: string;
  time: number;
  trace: TraceInfo;
}

/** The facts about a trace that a search for its logs needs. */
export interface TraceInfo {
  id: string;
  /** The span that the search found. */
  span?: string;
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
      spans?: Array<{
        spanID?: string;
        name?: string;
        startTimeUnixNano: string;
        durationNanos?: string;
        attributes?: Attribute[];
      }>;
    }>;
  }>;
}

export const infoOf = (
  trace: NonNullable<TraceSearch['traces']>[number],
  span: { spanID?: string; startTimeUnixNano: string }
): TraceInfo => ({
  id: trace.traceID,
  span: span.spanID,
  time: Number(span.startTimeUnixNano) / 1e6,
  duration: trace.durationMs ?? 0,
  services: Object.keys(trace.serviceStats ?? {}),
});

/** The latest span in the result of a search. */
export const latestOf = (result: TraceSearch): TraceInfo | undefined =>
  (result.traces ?? [])
    .flatMap((t) => (t.spanSets ?? []).flatMap((set) => (set.spans ?? []).map((span) => infoOf(t, span))))
    .reduce<TraceInfo | undefined>((a, b) => (a && a.time >= b.time ? a : b), undefined);

/** Two messages that differ only in numbers, IDs, and the text values of JSON are the same exception. */
export const VARIABLE_TEXT = /(?<=":\s?")[^"]*|[0-9a-f]{8,}|\d+/gi;
const same = (message: string) => message.replace(VARIABLE_TEXT, '#');

/**
 * The errors by type and message. A span without an exception has only a status message. Each service in a trace can
 * report the same error again, so the count is the number of traces.
 */
export function groupExceptions(result: TraceSearch): Exception[] {
  const groups = new Map<string, { latest: Exception; traces: Set<string> }>();
  const add = (key: string, x: Exception) => {
    const old = groups.get(key);
    const latest = old && old.latest.time > x.time ? old.latest : x;
    groups.set(key, {
      latest: { ...latest, type: latest.type || x.type || (old?.latest.type ?? '') },
      traces: (old?.traces ?? new Set()).add(x.traceId),
    });
  };
  const found = (result.traces ?? []).flatMap((trace) =>
    (trace.spanSets ?? [])
      .flatMap((set) => set.spans ?? [])
      .map((span) => {
        const value = (name: string) => {
          const text = span.attributes?.find((a) => a.key === name)?.value?.stringValue;
          // Tempo can return the text "nil" for an attribute that the span does not have.
          return text && text !== 'nil' ? text : '';
        };
        const [type, message] = [value('exception.type'), value('exception.message')];
        const status = !type && !message;
        return {
          type: status ? value('error.type') : type,
          message: status ? value('statusMessage') : message,
          stacktrace: value('exception.stacktrace'),
          ...(status ? { status } : {}),
          count: 1,
          traceId: trace.traceID,
          time: Number(span.startTimeUnixNano) / 1e6,
          trace: infoOf(trace, span),
        };
      })
  );
  // An SDK often copies the exception to the status message of the parent spans, with or without the type.
  const exceptions = new Map<string, string>();
  found
    .filter((x) => !x.status)
    .forEach((x) => {
      const key = JSON.stringify([x.type, same(x.message)]);
      add(key, x);
      [x.message, `${x.type}: ${x.message}`, `${x.type.split('.').pop()}: ${x.message}`]
        .filter((text) => x.message && !exceptions.has(same(text)))
        .forEach((text) => exceptions.set(same(text), key));
    });
  found
    .filter((x) => x.status && x.message)
    .forEach((x) => {
      const key = exceptions.get(same(x.message));
      if (key) {
        groups.get(key)!.traces.add(x.traceId);
      } else {
        add(JSON.stringify([same(x.message)]), x);
      }
    });
  return [...groups.values()]
    .map(({ latest, traces }) => ({ ...latest, count: traces.size }))
    .sort((a, b) => b.count - a.count || b.time - a.time);
}

/** The services in the traces. Undefined when the Tempo version does not report them. */
export function servicesOf(result: TraceSearch): Set<string> | undefined {
  const names = (result.traces ?? []).flatMap((t) => Object.keys(t.serviceStats ?? {}));
  return names.length ? new Set(names) : undefined;
}
