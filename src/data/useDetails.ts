import { useEffect, useState } from 'react';
import { DataFrame, TimeRange } from '@grafana/data';
import { inSameGroup, restartEvents, ServiceEvent, versionEvents } from '../model/events';
import { Exception, groupExceptions, servicesOf } from '../model/exceptions';
import { Row } from '../model/graph';
import { jobOf, LOGS_APP } from '../model/links';
import { label, Names, namesOf } from '../model/names';
import { both, identitySelectors, latency, sumRate } from '../model/promql';
import { causeText, errorCauses } from '../model/spanMetrics';
import { Service } from '../types';
import { anySpan, Attributes, attributesOf } from '../model/traceql';
import {
  errorText,
  hasApp,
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

export function useGraphs(source: Source, range: TimeRange, metadata: Metadata, own: string[], virtual: boolean) {
  const { p95, ...exprs } = graphQueries(metadata, own, virtual);
  return useAsync<Graphs>(JSON.stringify([source, exprs, p95, range.from.valueOf(), range.to.valueOf()]), async () => {
    const points = { points: 120 };
    // The other graphs are also useful when the data source does not support the latency query.
    const [counts, times] = await Promise.all([
      query(source, range, exprs, points),
      query(source, range, { p95 }, points).catch(() => ({ p95: [] })),
    ]);
    return { ...counts, ...times };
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

export interface Logs {
  names: Names;
  /** Without the app Logs Drilldown, the link opens Explore. */
  drilldown: boolean;
}
export function useLogs(logs: Source | undefined, range: TimeRange): Logs | undefined {
  const { value } = useAsync(JSON.stringify([logs, range.from.valueOf(), range.to.valueOf()]), async () => {
    const [names, drilldown] = logs ? await Promise.all([logLabelNames(logs, range), hasApp(LOGS_APP)]) : [[], false];
    return { names: namesOf(names), drilldown };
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
