import { useEffect, useState } from 'react';
import { DataFrame, dateTime, TimeRange } from '@grafana/data';
import { inSameGroup, restartEvents, ServiceEvent, versionEvents } from '../model/events';
import { Exception, groupExceptions, servicesOf, TraceInfo } from '../model/exceptions';
import { Row } from '../model/graph';
import { jobOf, logLabels, LOGS_APP, logql, traceLogql } from '../model/links';
import { label, Names, namesOf } from '../model/names';
import { both, identitySelectors, latency, relationSelectors, sumRate, timeSpent } from '../model/promql';
import { groupSlow, SlowOperation } from '../model/slow';
import { causeText, errorCauses, errorsByVersion } from '../model/spanMetrics';
import { Service, ServiceGraph } from '../types';
import { anySpan, Attributes, attributesOf } from '../model/traceql';
import {
  errorText,
  hasApp,
  hasLogs,
  labelNames,
  logLabelNames,
  query,
  resourceTags,
  searchTraces,
  Source,
  toRows,
  toSeries,
} from './api';
import { Metadata, rangeSeconds } from './useServiceMap';

export interface Graphs {
  rate: DataFrame[];
  errors: DataFrame[];
  p95: DataFrame[];
  /** The latency that the caller measures. */
  callerP95: DataFrame[];
  /** The median latency of a service. */
  p50: DataFrame[];
  /** The share of errors of each version. It is empty when the service has one version. */
  versions: DataFrame[];
}
export interface Cause {
  text: string;
  rate: number;
}
export interface Label {
  name: string;
  values: string[];
}

function useAsync<T>(key: string, load: () => Promise<T>) {
  const [state, setState] = useState<{ key: string; value?: T; error?: string }>({ key: '' });
  useEffect(() => {
    let current = true;
    load().then(
      (value) => current && setState({ key, value }),
      (e) => current && setState({ key, error: errorText(e) })
    );
    return () => {
      current = false;
    };
    // The key contains each value that changes the query.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state;
}

/** A service without callers shows its outgoing calls. */
export const serviceSelectors = (names: Names, s: Service) =>
  s.rate === null
    ? { side: 'client' as const, matchers: identitySelectors(names, 'client', s.identities) }
    : { side: 'server' as const, matchers: identitySelectors(names, 'server', s.identities) };

/** The queries for the throughput, the error share, and the latency of a service or a relation. */
export function graphQueries(metadata: Metadata, own: string[], virtual: boolean, interval = '$__rate_interval') {
  const matchers = both(own, metadata.filter);
  const window = { range: interval };
  const total = sumRate('total', matchers, window);
  const failed = sumRate('failed_total', matchers, window);
  return {
    rate: total,
    errors: `100 * (${failed} or ${total} * 0) / ${total}`,
    p95: latency(virtual ? 'client' : 'server', matchers, window, [], metadata.latency),
  };
}

export function useGraphs(
  source: Source,
  range: TimeRange,
  metadata: Metadata,
  own: string[],
  virtual: boolean,
  more: { caller?: boolean; service?: Service } = {}
) {
  const { p95, ...exprs } = graphQueries(metadata, own, virtual);
  const times: Record<string, string> = { p95 };
  if (more.caller && !virtual) {
    times.callerP95 = graphQueries(metadata, own, true).p95;
  }
  if (more.service) {
    const matchers = both(own, metadata.filter);
    const window = { range: '$__rate_interval' };
    times.p50 = latency(virtual ? 'client' : 'server', matchers, window, [], metadata.latency, 0.5);
  }
  const byVersion =
    more.service?.kind === 'service' && metadata.spans
      ? errorsByVersion(metadata.spans, metadata.spanNames, more.service.name, more.service.identities[0].labels)
      : '';
  const key = JSON.stringify([source, exprs, times, byVersion, range.from.valueOf(), range.to.valueOf()]);
  return useAsync<Graphs>(key, async () => {
    const points = { points: 120 };
    const none = (): Record<string, DataFrame[]> => ({});
    // The other graphs are also useful when the data source does not support the latency query.
    const [counts, latencies, versions] = await Promise.all([
      query(source, range, exprs, points),
      query(source, range, times, points).catch(none),
      byVersion ? query(source, range, { versions: byVersion }, points).catch(none) : none(),
    ]);
    const list = versions.versions ?? [];
    return {
      ...counts,
      p95: latencies.p95 ?? [],
      callerP95: latencies.callerP95 ?? [],
      p50: latencies.p50 ?? [],
      versions: list.length > 1 ? list : [],
    };
  });
}

export function useCauses(source: Source, range: TimeRange, metadata: Metadata, service?: Service) {
  const expr =
    service?.kind === 'service' && metadata.spans && service.failed
      ? errorCauses(
          metadata.spans,
          metadata.spanNames,
          service.name,
          service.identities[0].labels,
          `${rangeSeconds(range)}s`
        )
      : '';
  return useAsync<Cause[]>(JSON.stringify([source, expr, range.from.valueOf(), range.to.valueOf()]), async () => {
    const rows = expr ? toRows((await query(source, range, { causes: expr })).causes) : [];
    return rows.map((row) => ({ text: causeText(row), rate: Number(row.value) })).sort((a, b) => b.rate - a.rate);
  });
}

const HIDDEN = new Set([
  'value',
  'Time',
  '__name__',
  'job',
  'instance',
  'client',
  'server',
  'connection_type',
  'service_name',
  'service_namespace',
  'service_instance_id',
]);

const RESTARTS = 'kube_pod_container_status_restarts_total';
const LAST_REASON = 'kube_pod_container_status_last_terminated_reason';
/** A longer list of pods makes the query too large. */
const MAX_PODS = 200;

const infoSelector = (service: Service) =>
  `{__name__=~"target_info|traces_target_info", job=${JSON.stringify(jobOf(service))}}`;

export interface ServiceInfo {
  labels: Label[];
  /** The pods of the service, by namespace. */
  pods: Array<{ namespace: string; pods: string[] }>;
}

/** The labels of a service, from the service graph metrics and from target_info. */
export function useInfo(source: Source, range: TimeRange, metadata: Metadata, service: Service) {
  const key = JSON.stringify([source, service.id, [...metadata.labels], range.from.valueOf(), range.to.valueOf()]);
  return useAsync<ServiceInfo>(key, async () => {
    if (service.kind !== 'service') {
      return { labels: [], pods: [] };
    }
    const { side, matchers } = serviceSelectors(metadata.names, service);
    const seconds = `${rangeSeconds(range)}s`;
    const by = [...metadata.labels.keys()].map((l) => label(metadata.names, `${side}_${l}`));
    const result = await query(source, range, {
      graph: sumRate('total', matchers, { range: seconds }, by),
      info: `last_over_time(${infoSelector(service)}[${seconds}])`,
    });
    const found = new Map<string, Set<string>>();
    const add = (row: Row, prefix: string) =>
      Object.entries(row).forEach(([name, value]) => {
        const own = name.startsWith(prefix) ? name.slice(prefix.length) : name;
        if (value !== '' && value !== null && value !== undefined && !HIDDEN.has(own)) {
          found.set(own, (found.get(own) ?? new Set()).add(String(value)));
        }
      });
    toRows(result.graph).forEach((row) => add(row, `${side}_`));
    // The same service can run in more than one cluster. Its rows in the other clusters are another card on the map.
    const rows = toRows(result.info).filter((row) => inSameGroup(row, service.identities[0].labels));
    rows.forEach((row) => add(row, ''));
    const pods = new Map<string, Set<string>>();
    rows
      .filter((row) => row.k8s_pod_name && row.k8s_namespace_name)
      .forEach((row) => {
        const namespace = String(row.k8s_namespace_name);
        pods.set(namespace, (pods.get(namespace) ?? new Set()).add(String(row.k8s_pod_name)));
      });
    return {
      labels: [...found]
        .map(([name, values]) => ({ name, values: [...values].sort() }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      pods: [...pods].map(([namespace, names]) => ({ namespace, pods: [...names].sort().slice(0, MAX_PODS) })),
    };
  });
}

/** The new versions, the restarts, and the out-of-memory restarts of a service in the time range. */
export function useEvents(source: Source, range: TimeRange, service: Service, info?: ServiceInfo) {
  const key = JSON.stringify([source, service.id, info?.pods, range.from.valueOf(), range.to.valueOf()]);
  return useAsync<ServiceEvent[]>(key, async () => {
    if (service.kind !== 'service' || !info) {
      return [];
    }
    const own = service.identities[0].labels;
    const regex = (pods: string[]) => JSON.stringify(pods.map((p) => p.replace(/[.]/g, '\\.')).join('|'));
    const pods = info.pods.map((p) => `namespace=${JSON.stringify(p.namespace)}, pod=~${regex(p.pods)}`);
    const [infoNames, kubeNames] = await Promise.all([
      labelNames(source, range, infoSelector(service)).then(namesOf),
      pods.length ? labelNames(source, range, `${RESTARTS}{${pods[0]}}`).then(namesOf) : namesOf([]),
    ]);
    const groups = (names: Names) =>
      Object.keys(own)
        .filter((l) => names.has(l))
        .map((l) => label(names, l));
    const exprs: Record<string, string> = {};
    if (infoNames.has('service_version')) {
      const by = [label(infoNames, 'service_version'), ...groups(infoNames)];
      exprs.versions = `count by (${by.join(', ')}) (${infoSelector(service)})`;
    }
    // Without kube-state-metrics, the metric does not have labels.
    if (kubeNames.size) {
      const by = ['pod', 'container', ...groups(kubeNames)].join(', ');
      exprs.restarts = `max by (${by}) (${pods.map((p) => `${RESTARTS}{${p}}`).join(' or ')})`;
      exprs.oom = `max by (${by}) (${pods.map((p) => `${LAST_REASON}{${p}, reason="OOMKilled"}`).join(' or ')})`;
    }
    if (!Object.keys(exprs).length) {
      return [];
    }
    const result = await query(source, range, exprs, { points: 240 });
    const series = (name: string) => toSeries(result[name] ?? []).filter((s) => inSameGroup(s.labels, own));
    return [...versionEvents(series('versions')), ...restartEvents(series('restarts'), series('oom'))].sort(
      (a, b) => a.time - b.time
    );
  });
}

const NO_ATTRIBUTES: Attributes = new Map();
export function useAttributes(traces?: Source): Attributes {
  const { value } = useAsync(JSON.stringify(traces ?? null), async () =>
    attributesOf(traces ? await resourceTags(traces) : [])
  );
  return value ?? NO_ATTRIBUTES;
}

export function useExceptions(traces: Source | undefined, range: TimeRange, traceql: string) {
  const key = JSON.stringify([traces, traceql, range.from.valueOf(), range.to.valueOf()]);
  return useAsync<Exception[]>(key, async () =>
    traces && traceql ? groupExceptions(await searchTraces(traces, range, traceql)) : []
  );
}

export function useSlow(traces: Source | undefined, range: TimeRange, traceql: string) {
  const key = JSON.stringify(['slow', traces, traceql, range.from.valueOf(), range.to.valueOf()]);
  return useAsync<SlowOperation[]>(key, async () =>
    traces && traceql ? groupSlow(await searchTraces(traces, range, traceql)) : []
  );
}

export interface TimeShare {
  id: string;
  name: string;
  /** The part of the time of the service, from 0 to 1. */
  share: number;
  /** Seconds in each call of the service. */
  perCall: number;
}
const MAX_SHARES = 8;

/** The part of the time that a service waits for each callee. The services measure it at the caller. */
export function useTimeShares(
  source: Source,
  range: TimeRange,
  metadata: Metadata,
  graph: ServiceGraph,
  service: Service,
  seconds: number
) {
  // A message broker does not answer, so the service does not wait for it.
  const callees =
    service.kind === 'service' && service.rate
      ? graph.calls
          .filter((c) => c.source === service.id && c.target !== service.id)
          .map((c) => ({ call: c, target: graph.services.get(c.target)! }))
          .filter(({ target }) => target.kind !== 'broker')
          .sort((a, b) => (b.call.rate ?? 0) * (b.call.p95 ?? 0) - (a.call.rate ?? 0) * (a.call.p95 ?? 0))
          .slice(0, MAX_SHARES)
      : [];
  const window = { range: `${seconds}s` };
  const names = metadata.names;
  const exprs: Record<string, string> = callees.length
    ? {
        total: timeSpent('server', identitySelectors(names, 'server', service.identities), window, metadata.latency),
        calls: sumRate('total', identitySelectors(names, 'server', service.identities), window),
      }
    : {};
  callees.forEach(({ target }, i) => {
    const matchers = relationSelectors(names, service.identities, target.identities);
    exprs[`callee${i}`] = timeSpent('client', matchers, window, metadata.latency);
  });
  const key = JSON.stringify([source, exprs, range.to.valueOf()]);
  return useAsync<TimeShare[]>(key, async () => {
    if (!callees.length) {
      return [];
    }
    const result = await query(source, range, exprs);
    const value = (name: string) => Number(toRows(result[name] ?? [])[0]?.value ?? 0);
    const [total, calls] = [value('total'), value('calls')];
    return total > 0 && calls > 0
      ? callees
          .map(({ target }, i) => {
            const time = value(`callee${i}`);
            return { id: target.id, name: target.name, share: time / total, perCall: time / calls };
          })
          .filter((x) => x.share >= 0.005)
          .sort((a, b) => b.share - a.share)
      : [];
  });
}

export interface Logs {
  names: Names;
  /** Without the app Logs Drilldown, the link opens Explore. */
  drilldown: boolean;
}
export interface ServiceLogs extends Logs {
  labels: Array<[string, string]>;
  /** Loki does not have logs of the service in the time range. */
  empty?: boolean;
  /** The number of log lines with the level "error" or a higher level. It is undefined when Loki did not answer. */
  errors?: number;
}

/**
 * The link to the logs of a service is always there, also without logs in the time range. For a database or a host without
 * spans, the value is undefined when Loki does not have its logs.
 */
export function useLogs(logs: Source | undefined, range: TimeRange, service: Service): ServiceLogs | undefined {
  const key = JSON.stringify([logs, service.id, range.from.valueOf(), range.to.valueOf()]);
  const { value } = useAsync<ServiceLogs | undefined>(key, async () => {
    if (!logs || service.kind === 'client') {
      return undefined;
    }
    const names = namesOf(await logLabelNames(logs, range));
    const labels = logLabels(names, service);
    if (!labels) {
      return undefined;
    }
    const exists = await hasLogs(logs, range, logql(names, labels)).catch(() => true);
    if (!exists) {
      return service.kind === 'service' ? { names, labels, drilldown: await hasApp(LOGS_APP), empty: true } : undefined;
    }
    const errors = `sum(count_over_time(${logql(names, labels)} | detected_level=~"error|critical|fatal" [${rangeSeconds(range)}s]))`;
    const [drilldown, result] = await Promise.all([
      hasApp(LOGS_APP),
      query(logs, range, { errors }, undefined, { queryType: 'instant' }).catch(() => undefined),
    ]);
    return { names, labels, drilldown, errors: result && Number(toRows(result.errors)[0]?.value ?? 0) };
  });
  return value;
}

/** A trace is short, and the time of a log line can differ from the time of the span. */
export const aroundTrace = (trace: TraceInfo): TimeRange => {
  const [from, to] = [trace.time - 5 * 60000, trace.time + 10 * 60000].map((x) => dateTime(x));
  return { from, to, raw: { from, to } };
};

/** The query for the logs of a trace and the number of its lines. The value is undefined without logs. */
export function useTraceLogs(logs: Source | undefined, trace: TraceInfo) {
  const { value } = useAsync(JSON.stringify(['trace logs', logs, trace]), async () => {
    if (!logs || !trace.services.length) {
      return undefined;
    }
    const range = aroundTrace(trace);
    const names = namesOf(await logLabelNames(logs, range));
    if (!names.has('service_name')) {
      return undefined;
    }
    const expr = traceLogql(names, trace.services, trace.id);
    const result = await query(
      logs,
      range,
      { lines: `sum(count_over_time(${expr} [${rangeSeconds(range)}s]))` },
      undefined,
      { queryType: 'instant' }
    );
    const lines = Number(toRows(result.lines)[0]?.value ?? 0);
    return lines ? { expr, lines } : undefined;
  });
  return value;
}

/** True when the app is on, undefined while the answer is not there. */
export const useApp = (id: string) => useAsync(id, () => hasApp(id)).value;

/** The services in the same traces as the service. The value is undefined while the search runs. */
export function useSameTraces(
  traces: Source | undefined,
  range: TimeRange,
  peers: string[],
  on: boolean,
  namespace: boolean,
  service?: Service
) {
  const attributes = useAttributes(traces);
  const queries = on && traces && service ? anySpan(service, namespace, peers, attributes) : [];
  const q = queries.join();
  const key = JSON.stringify([traces, q, range.from.valueOf(), range.to.valueOf()]);
  const { key: done, value } = useAsync(key, async () => {
    const results = await Promise.all(queries.map((query) => searchTraces(traces!, range, query, 300, 1)));
    return { q, names: servicesOf({ traces: results.flatMap((r) => r.traces ?? []) }) };
  });
  // After a refresh, the services of the previous search stay until the new search is done.
  return { searching: !!q && done !== key && value?.q !== q, names: value?.q === q ? value.names : undefined };
}
