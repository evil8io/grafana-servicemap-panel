import { Call, FiringAlert, Marks, Origin, ProblemKind, Service, ServiceGraph, Stats } from '../types';
import { Difference } from './compare';
import { ServiceEvent } from './events';
import { Exception } from './exceptions';
import { ContainerUse } from './pods';
import { SlowOperation } from './slow';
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
  /** The seconds at the end of the time range that the values are from. */
  recent?: number;
  /** Queries with the names of the labels in the metric store, so that the Assistant does not need to find them. */
  queries?: Record<string, string>;
  errors?: Array<{ text: string; rate: number }>;
  exceptions?: Exception[];
  events?: ServiceEvent[];
  labels?: Array<{ name: string; values: string[] }>;
  origin?: ProblemKind;
  alerts?: FiringAlert[];
  slowOperations?: SlowOperation[];
  /** What the slow calls have in common. */
  differences?: Difference[];
  timeShares?: Array<{ name: string; share: number; perCall: number }>;
  findings?: string[];
  pods?: ContainerUse[];
}

const MAX_RELATIONS = 20;
const MAX_STACK = 2000;
const round = (x: number | null) => (x === null ? null : Number(x.toPrecision(3)));
const iso = (time: number) => new Date(time).toISOString();
const nameOf = (s: Service) => (s.namespace ? `${s.namespace}/${s.name}` : s.name);

const values = (s: Stats & Pick<Service, 'change' | 'average'>) => ({
  requestsPerSecond: round(s.rate),
  errorPercent: round(errorShare(s)),
  p95Seconds: s.long ? 'all calls are longer than the limit of the panel' : round(s.p95),
  ...(s.average
    ? {
        averageOfTheTimeRange: {
          requestsPerSecond: round(s.average.rate),
          errorPercent: round(errorShare(s.average)),
          p95Seconds: round(s.average.p95),
        },
      }
    : {}),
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
  ...(s.change?.errors ? { moreErrorsThanInTheEarlierPeriod: true } : {}),
  ...(s.stopped ? { stoppedReceivingMessagesWhileTheProducerStillSends: true } : {}),
  ...((s.change?.slower ?? 1) > 1
    ? { timesTheEarlierLatency: Number.isFinite(s.change!.slower) ? round(s.change!.slower) : 'above the limit' }
    : {}),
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

const container = (x: ContainerUse) => {
  const percent = (share?: number) => (share === undefined ? undefined : round(100 * share));
  return {
    container: x.container,
    memoryBytes: round(x.memory),
    memoryPercentOfTheLimit: x.noMemoryLimit ? 'no limit' : percent(x.memoryShare),
    cpuCores: round(x.cpu ?? null),
    cpuPercentOfTheRequest: x.noCpuRequest ? 'no request' : percent(x.cpuShare),
    percentOfTheCpuPeriodsThrottledByTheCpuLimit: percent(x.throttled),
    percentOfTheTimeWaitingForCpu: percent(x.waiting),
  };
};

const details = (f: Facts) => ({
  timeRange: { from: iso(f.from), to: iso(f.to) },
  ...(f.recent
    ? {
        values: `The values are from the last ${f.recent / 60} minutes of the time range. A problem can be over, so compare them with averageOfTheTimeRange.`,
      }
    : {}),
  whereToFindEvents: EVENT_METRICS,
  ...(f.errors?.length ? { mostFrequentErrors: f.errors.map((e) => ({ text: e.text, rate: round(e.rate) })) } : {}),
  ...(f.exceptions?.length
    ? {
        errorsInTheLatest100Traces: f.exceptions.slice(0, 5).map((e) => ({
          type: e.type,
          message: e.message,
          stacktrace: e.stacktrace.slice(0, MAX_STACK),
          traces: e.count,
          latestTraceId: e.traceId,
        })),
      }
    : {}),
  ...(f.events?.length ? { events: f.events.map((e) => ({ time: iso(e.time), text: e.text })) } : {}),
  ...(f.labels?.length
    ? { labels: Object.fromEntries(f.labels.filter((l) => l.values.length <= 3).map((l) => [l.name, l.values])) }
    : {}),
  ...(f.findings?.length ? { findingsOfThePanel: f.findings } : {}),
  ...(f.pods?.length ? { highestUseOfAllPodsInTheLast5Minutes: f.pods.map(container) } : {}),
  ...(f.slowOperations?.length
    ? {
        slowestOperationsInTheLatest100Traces: f.slowOperations.slice(0, 5).map((x) => ({
          name: x.name,
          ...(x.detail ? { detail: x.detail.slice(0, MAX_STACK) } : {}),
          calls: x.count,
          failedCalls: x.failed,
          medianSeconds: round(x.median),
          maxSeconds: round(x.max),
          slowestTraceId: x.traceId,
        })),
      }
    : {}),
  ...(f.differences?.length
    ? {
        attributesThatAreMoreFrequentInTheSlowCalls: f.differences.map((x) => ({
          attribute: x.attribute,
          ...(x.value ? { value: x.value.slice(0, MAX_STACK) } : {}),
          [x.atLeast ? 'percentOfTheSlowCallsAtLeast' : 'percentOfTheSlowCalls']: round(100 * x.slow),
          [x.atMost ? 'percentOfTheOtherCallsAtMost' : 'percentOfTheOtherCalls']: round(100 * x.other),
          ...(x.same.length ? { attributesWithTheSameShares: x.same.map((y) => y.attribute) } : {}),
        })),
      }
    : {}),
  ...(f.timeShares?.length
    ? {
        timeThatTheServiceWaitsForItsCallees: f.timeShares.map((x) => ({
          callee: x.name,
          percentOfTheTime: round(100 * x.share),
          secondsInEachCall: round(x.perCall),
        })),
      }
    : {}),
  ...(f.alerts?.length ? { firingAlerts: f.alerts } : {}),
  ...(f.origin ? { thePanelFoundThatTheProblemStartsHere: f.origin } : {}),
  ...(f.queries ? { queries: f.queries } : {}),
});

const TASK =
  'Find the most probable root cause. Follow the relations to the deepest service with a problem, because its callers often show only the effect. ' +
  'Report a change from the earlier period first, because errors at the same level as before are normal. ' +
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

export function askAboutMap(
  graph: ServiceGraph,
  limits: Limits,
  filters: string[],
  facts: Facts,
  /** The services where a problem starts. They can be outside of the visible part of the map. */
  origins: Origin[],
  marks: Map<string, Marks> = new Map(),
  comparedWith = ''
): Question {
  const versions = [...marks].flatMap(([id, m]) =>
    (m.events ?? []).map((e) => ({ service: nameOf(graph.services.get(id)!), time: iso(e.time), text: e.text }))
  );
  const failing = graph.calls.filter((c) => severity(c, limits) > 1);
  const changed = graph.calls.filter((c) => c.change && (c.change.isNew || c.change.errors || c.change.slower > 1));
  return {
    title: 'Service map',
    prompt: `What is wrong with the services in the time range? ${TASK}`,
    data: {
      services: graph.services.size,
      relations: graph.calls.length,
      ...(filters.length ? { filters } : {}),
      ...(comparedWith ? { earlierPeriod: comparedWith } : {}),
      probableCausesWithTheMostProbableFirst: origins.map(({ service, kind, isNew }) => ({
        name: nameOf(service),
        problem: kind,
        ...(isNew === undefined ? {} : { newSinceTheEarlierPeriod: isNew }),
        ...values(service),
      })),
      ...(versions.length ? { newVersionsAndRestarts: versions.slice(0, MAX_RELATIONS) } : {}),
      relationsWithErrors: worst(failing).map((c) => relation(graph, c)),
      slowestRelations: [...graph.calls]
        .sort((a, b) => (b.p95 ?? 0) - (a.p95 ?? 0))
        .slice(0, 10)
        .map((c) => relation(graph, c)),
      ...(changed.length ? { changedRelations: worst(changed).map((c) => relation(graph, c)) } : {}),
      ...details(facts),
    },
  };
}
