import { Call, Service, ServiceGraph, Stats } from '../types';
import { ServiceEvent } from './events';
import { Exception } from './exceptions';
import { errorShare, Limits, severity } from './graph';

/** The question and the facts for the Grafana Assistant. */
export interface Question {
  title: string;
  prompt: string;
  data: Record<string, unknown>;
}

export interface Facts {
  from: number;
  to: number;
  /** Queries with the names of the labels in the metric store, so that the Assistant does not need to find them. */
  queries?: Record<string, string>;
  errors?: Array<{ text: string; rate: number }>;
  exceptions?: Exception[];
  events?: ServiceEvent[];
  labels?: Array<{ name: string; values: string[] }>;
}

const MAX_RELATIONS = 20;
const MAX_STACK = 2000;
const round = (x: number | null) => (x === null ? null : Number(x.toPrecision(3)));
const iso = (time: number) => new Date(time).toISOString();
const nameOf = (s: Service) => (s.namespace ? `${s.namespace}/${s.name}` : s.name);

const values = (s: Stats & { change?: Service['change'] }) => ({
  requestsPerSecond: round(s.rate),
  errorPercent: round(errorShare(s)),
  p95Seconds: s.long ? 'all calls are longer than the limit of the panel' : round(s.p95),
  ...(s.change?.earlier
    ? {
        earlierPeriod: {
          requestsPerSecond: round(s.change.earlier.rate),
          errorPercent: round(errorShare(s.change.earlier)),
          p95Seconds: round(s.change.earlier.p95),
        },
      }
    : {}),
  ...(s.change?.isNew ? { newSinceTheEarlierPeriod: true } : {}),
});

const relation = (graph: ServiceGraph, c: Call) => ({
  from: nameOf(graph.services.get(c.source)!),
  to: nameOf(graph.services.get(c.target)!),
  ...values(c),
});

const worst = (calls: Call[]) =>
  [...calls].sort((a, b) => b.failed - a.failed || (b.p95 ?? 0) - (a.p95 ?? 0)).slice(0, MAX_RELATIONS);

/** The Assistant does not search for these metrics without a hint. */
const EVENT_METRICS = {
  newVersions:
    'The metrics target_info and traces_target_info contain the label service_version or service.version for each job. A new value is a new version.',
  restarts: 'An increase of kube_pod_container_status_restarts_total is a restart of a container.',
  outOfMemory:
    'kube_pod_container_status_last_terminated_reason{reason="OOMKilled"} is 1 after an out-of-memory restart.',
};

const details = (f: Facts) => ({
  timeRange: { from: iso(f.from), to: iso(f.to) },
  whereToFindEvents: EVENT_METRICS,
  ...(f.errors?.length ? { mostFrequentErrors: f.errors.map((e) => ({ ...e, rate: round(e.rate) })) } : {}),
  ...(f.exceptions?.length
    ? {
        exceptionsInTheLatest100Traces: f.exceptions.slice(0, 5).map((e) => ({
          type: e.type,
          message: e.message,
          stacktrace: e.stacktrace.slice(0, MAX_STACK),
          spans: e.count,
          latestTraceId: e.traceId,
        })),
      }
    : {}),
  ...(f.events?.length ? { events: f.events.map((e) => ({ time: iso(e.time), text: e.text })) } : {}),
  ...(f.labels?.length
    ? { labels: Object.fromEntries(f.labels.filter((l) => l.values.length <= 3).map((l) => [l.name, l.values])) }
    : {}),
  ...(f.queries ? { queries: f.queries } : {}),
});

const TASK =
  'Find the most probable root cause. Follow the relations to the deepest service with a problem, because its callers often show only the effect. ' +
  'Compare the start of the problem with new versions and restarts. Report separate problems separately, also high latency without errors. Use the data sources in the context. Give the evidence for each statement, and say what you did not check.';

export function askAboutService(graph: ServiceGraph, service: Service, facts: Facts): Question {
  const side = (of: 'source' | 'target') =>
    worst(graph.calls.filter((c) => c[of] === service.id)).map((c) => relation(graph, c));
  return {
    title: service.name,
    prompt: `Explain the errors and the latency of ${nameOf(service)} in the time range. ${TASK}`,
    data: {
      service: { name: service.name, namespace: service.namespace, kind: service.kind, ...values(service) },
      callers: side('target'),
      callees: side('source'),
      ...details(facts),
    },
  };
}

export function askAboutRelation(graph: ServiceGraph, call: Call, facts: Facts): Question {
  const { from, to } = relation(graph, call);
  const callees = worst(graph.calls.filter((c) => c.source === call.target));
  return {
    title: `${from} → ${to}`,
    prompt: `Explain the errors and the latency of the calls from ${from} to ${to} in the time range. ${TASK}`,
    data: {
      relation: relation(graph, call),
      calleesOfTheCallee: callees.map((c) => relation(graph, c)),
      ...details(facts),
    },
  };
}

/** The services with errors that do not call another service with errors. The errors of the other services can be an effect. */
export function deepestProblems(graph: ServiceGraph, limits: Limits): Service[] {
  const failing = graph.calls.filter((c) => c.source !== c.target && severity(c, limits) > 1);
  const callers = new Set(failing.map((c) => c.source));
  const ids = new Set(failing.map((c) => c.target).filter((id) => !callers.has(id)));
  return [...ids].map((id) => graph.services.get(id)!).sort((a, b) => b.failed - a.failed);
}

export function askAboutMap(graph: ServiceGraph, limits: Limits, filters: string[], facts: Facts): Question {
  const failing = graph.calls.filter((c) => severity(c, limits) > 1);
  const changed = graph.calls.filter((c) => c.change && (c.change.isNew || c.change.errors || c.change.latency));
  return {
    title: 'Service map',
    prompt: `What is wrong with the services in the time range? ${TASK}`,
    data: {
      services: graph.services.size,
      relations: graph.calls.length,
      ...(filters.length ? { filters } : {}),
      relationsWithErrors: worst(failing).map((c) => relation(graph, c)),
      deepestServicesWithErrors: deepestProblems(graph, limits).slice(0, MAX_RELATIONS).map(nameOf),
      slowestRelations: [...graph.calls]
        .sort((a, b) => (b.p95 ?? 0) - (a.p95 ?? 0))
        .slice(0, 10)
        .map((c) => relation(graph, c)),
      ...(changed.length ? { changedRelations: worst(changed).map((c) => relation(graph, c)) } : {}),
      ...details(facts),
    },
  };
}
