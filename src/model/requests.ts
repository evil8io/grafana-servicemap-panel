import { Call, Group, Service, ServiceGraph, Stats } from '../types';
import { buildServiceGraph, NO_TABLES, Row } from './graph';
import { label, Names } from './names';
import { Window } from './promql';
import { failed, metricSelector, REQUEST_KINDS, serviceLabel } from './spanMetrics';

/**
 * Tempo adds a relation only for a client span with a server span. Some proxies, for example nginx, create only a server
 * span. The service behind the proxy then has requests, but the service graph metrics do not contain them.
 */
const withSpans = (graph: ServiceGraph) => [...graph.services.values()].filter((s) => s.kind === 'service');
/** A longer list makes the query too large. Then the query reads all services. */
const MAX_SERVICES = 200;

const escape = (v: string) => v.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/** The requests that the services record themselves, from the span metrics. */
export function requestQueries(graph: ServiceGraph, metric: string, names: Names, { range, offset }: Window) {
  const all = withSpans(graph);
  const services = [...new Set(all.map((s) => s.name))].sort();
  if (!services.length || !names.has('span_kind')) {
    return undefined;
  }
  const labels = Object.keys(all[0].identities[0].labels).filter((l) => names.has(l));
  const by = [serviceLabel(names), ...labels].map((l) => label(names, l)).join(', ');
  const matchers = [
    ...(services.length <= MAX_SERVICES
      ? [`${label(names, serviceLabel(names))}=~${JSON.stringify(services.map(escape).join('|'))}`]
      : []),
    `${label(names, 'span_kind')}${REQUEST_KINDS}`,
  ];
  const sum = (list: string[]) =>
    `sum by (${by}) (rate(${metricSelector(metric, list)}[${range}]${offset ? ` offset ${offset}` : ''})) > 0`;
  return { requests: sum(matchers), failedRequests: sum([...matchers, failed(names)]) };
}

/**
 * A service without callers gets its requests and its errors from the span metrics. For the other services, only the share
 * of errors is from there. In the service graph metrics, a call also fails when only the caller reports an error. For a
 * caller, HTTP 404 and 409 are errors. For the called service, they are normal answers.
 */
export function withRequests(graph: ServiceGraph, names: Names, requests: Row[], failedRequests: Row[]): ServiceGraph {
  const sumOf = (s: Service, rows: Row[]) =>
    rows
      .filter((row) =>
        s.identities.some(
          (i) =>
            row[serviceLabel(names)] === i.name &&
            Object.entries(i.labels).every(([l, value]) => !names.has(l) || (row[l] ?? '') === value)
        )
      )
      .reduce((sum, row) => sum + (Number(row.value) || 0), 0);
  const services = new Map(graph.services);
  // Without the status of the spans, the number of failed requests is not known.
  const hasStatus = names.has('status_code');
  withSpans(graph).forEach((s) => {
    const rate = sumOf(s, requests);
    if (!rate) {
      return;
    }
    const failed = sumOf(s, failedRequests);
    if (s.rate === null) {
      services.set(s.id, { ...s, rate, failed, requestSpans: true });
    } else if (hasStatus) {
      services.set(s.id, { ...s, failed: s.rate * Math.min(1, failed / rate), ownErrors: true });
    }
  });
  return { ...graph, services };
}

/** The rows have the same labels as the service graph metrics. A relation that is on the map does not change. */
export function addRelations(graph: ServiceGraph, rows: Row[], failedRows: Row[], groupBy: string[]): ServiceGraph {
  const found = buildServiceGraph({ ...NO_TABLES, total: rows, failed: failedRows }, groupBy);
  const pair = (c: Call) => JSON.stringify([c.source, c.target]);
  const known = new Set(graph.calls.map(pair));
  const added = found.calls.filter((c) => !known.has(pair(c)));
  if (!added.length) {
    return graph;
  }
  const ids = new Set(added.flatMap((c) => [c.source, c.target]));
  const extra = [...found.services.values()].filter((s) => ids.has(s.id) && !graph.services.has(s.id));
  return extend(
    graph,
    found.groups,
    extra.map((s) => ({ ...s, requestSpans: true })),
    added.map((c) => ({ ...c, fromTraces: true }))
  );
}

/** The groups of the other graph contain the added services. */
function extend(graph: ServiceGraph, others: Map<string, Group>, added: Service[], calls: Call[]): ServiceGraph {
  const services = new Map([...graph.services, ...added.map((s): [string, Service] => [s.id, s])]);
  const groups = new Map(graph.groups);
  const union = (a: string[], b: string[]) => [...new Set([...a, ...b])];
  const path = new Set(added.flatMap((s) => s.path));
  const own = new Set(added.map((s) => s.id));
  others.forEach((g, id) => {
    if (!path.has(id)) {
      return;
    }
    const old: Group = groups.get(id) ?? { ...g, groups: [], services: [] };
    groups.set(id, {
      ...old,
      groups: union(
        old.groups,
        g.groups.filter((x) => path.has(x))
      ),
      services: union(
        old.services,
        g.services.filter((x) => own.has(x))
      ),
    });
  });
  return { services, groups, calls: [...graph.calls, ...calls] };
}

const NOTHING: Stats = { rate: 0, failed: 0, p95: null, long: false };

/**
 * Adds the consumers of an earlier period that did not receive messages in the complete time range. Otherwise, a consumer
 * that failed long ago is not on the map. A producer with a new consumer probably has a replacement for the old one.
 */
export function addMissingConsumers(graph: ServiceGraph, earlier: ServiceGraph): ServiceGraph {
  const pair = (c: Call) => JSON.stringify([c.source, c.target]);
  const consumers = (g: ServiceGraph) => new Map(g.calls.filter((c) => c.messages).map((c) => [pair(c), c]));
  const [now, before] = [consumers(graph), consumers(earlier)];
  const replaced = new Set([...now].filter(([key]) => !before.has(key)).map(([, c]) => c.source));
  const missing = [...before]
    .filter(([key, c]) => !now.has(key) && graph.services.has(c.source) && !replaced.has(c.source) && c.rate)
    .map(([, c]): Call => ({ ...c, ...NOTHING, callerP95: null, average: { ...NOTHING, rate: c.rate } }));
  if (!missing.length) {
    return graph;
  }
  const targets = new Set(missing.map((c) => c.target));
  const added = [...earlier.services.values()]
    .filter((s) => targets.has(s.id) && !graph.services.has(s.id))
    .map((s): Service => ({ ...s, ...NOTHING, out: 0, average: { ...NOTHING, rate: s.rate } }));
  return extend(graph, earlier.groups, added, missing);
}
