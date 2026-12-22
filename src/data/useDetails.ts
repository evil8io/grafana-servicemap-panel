import { useEffect, useState } from 'react';
import { DataFrame, dateTime, TimeRange } from '@grafana/data';
import { inSameGroup, restartEvents, ServiceEvent, versionEvents } from '../model/events';
import { Exception, groupExceptions, latestOf, servicesOf, TraceInfo } from '../model/exceptions';
import { brokerQueries } from '../model/brokers';
import { Difference, differences } from '../model/compare';
import { measuredByCallers, Row } from '../model/graph';
import { jobOf, logLabels, LOGS_APP, logql, traceLogql } from '../model/links';
import { label, Names, namesOf } from '../model/names';
import { ownGroups, PodList, podMatchers, podsOf } from '../model/pods';
import { UNKNOWN_CALLER } from '../model/hosts';
import { both, identitySelectors, latency, relationSelectors, sumRate, timeSpent } from '../model/promql';
import { groupSlow, SlowOperation } from '../model/slow';
import { causeAttributes, causeText, errorCauses, errorsByVersion, incomingQueries } from '../model/spanMetrics';
import { Identity, Service, ServiceGraph } from '../types';
import { Attributes, attributesOf, hostsInTraces, proxyQueries } from '../model/traceql';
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
  traceMetrics,
  traceRates,
} from './api';
import { averageSeconds, Metadata, rangeSeconds, searchRange } from './useServiceMap';
import { cached } from './cache';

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
  /** The span attributes of the failed requests. */
  attributes: Array<[string, string]>;
  rate: number;
}
export interface Label {
  name: string;
  values: string[];
}

export function useAsync<T>(key: string, load: () => Promise<T>) {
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
  s.rate === null || s.requestSpans
    ? { side: 'client' as const, matchers: identitySelectors(names, 'client', s.identities) }
    : { side: 'server' as const, matchers: identitySelectors(names, 'server', s.identities) };

/** The root spans of a database and the spans of its callers are the same calls, so the graphs show only the callers. */
export const graphSelectors = (names: Names, s: Service) => {
  const { matchers } = serviceSelectors(names, s);
  return s.calledAsDatabase && s.rate !== null ? both(matchers, [`client!="${UNKNOWN_CALLER}"`]) : matchers;
};

interface Queries {
  rate: string;
  errors: string;
  p95?: string;
}
/** The part of the map that is from the span metrics: a broker with one or all of its producers, or a service. */
export type FromSpans = { broker: Identity[]; producer?: Identity[] } | { service: Identity };
export const fromSpans = (s: Service, producer?: Service): FromSpans | undefined =>
  s.producerSpans
    ? { broker: s.identities, producer: producer?.identities }
    : s.requestSpans && !producer
      ? { service: s.identities[0] }
      : undefined;

/** The queries for the throughput, the error share, and the latency of a service or a relation. */
export function graphQueries(
  metadata: Metadata,
  own: string[],
  virtual: boolean,
  found?: FromSpans,
  interval = '$__rate_interval',
  service?: Service
): Queries {
  if (found && 'service' in found && metadata.spans) {
    return incomingQueries(metadata.spans, metadata.spanNames, found.service.name, found.service.labels, interval);
  }
  if (found && 'broker' in found && metadata.producers) {
    return brokerQueries(metadata.producers, found.broker, found.producer, interval);
  }
  const matchers = both(own, metadata.filter);
  const window = { range: interval };
  const total = sumRate('total', matchers, window);
  const failed = sumRate('failed_total', matchers, window);
  return {
    rate: total,
    errors:
      service?.ownErrors && metadata.spans
        ? incomingQueries(
            metadata.spans,
            metadata.spanNames,
            service.identities[0].name,
            service.identities[0].labels,
            interval
          ).errors
        : `100 * (${failed} or ${total} * 0) / ${total}`,
    p95: latency(virtual ? 'client' : 'server', matchers, window, [], metadata.latency),
  };
}

export function useGraphs(
  source: Source,
  range: TimeRange,
  metadata: Metadata,
  own: string[],
  virtual: boolean,
  more: { caller?: boolean; service?: Service; found?: FromSpans } = {}
) {
  const { p95, ...exprs } = graphQueries(metadata, own, virtual, more.found, '$__rate_interval', more.service);
  const times: Record<string, string> = p95 ? { p95 } : {};
  if (more.caller && !virtual) {
    times.callerP95 = graphQueries(metadata, own, true).p95!;
  }
  if (more.service && p95) {
    const matchers = both(own, metadata.filter);
    const window = { range: '$__rate_interval' };
    times.p50 = latency(virtual ? 'client' : 'server', matchers, window, [], metadata.latency, 0.5);
  }
  const byVersion =
    more.service && !measuredByCallers(more.service) && metadata.spans
      ? errorsByVersion(metadata.spans, metadata.spanNames, more.service.name, more.service.identities[0].labels)
      : '';
  const key = JSON.stringify([source, exprs, times, byVersion, range.from.valueOf(), range.to.valueOf()]);
  return useAsync<Graphs>(key, async () => {
    const points = { points: 120 };
    const none = (): Record<string, DataFrame[]> => ({});
    // The other graphs are also useful when the data source does not support the latency query.
    const [counts, latencies, versions] = await Promise.all([
      query(source, range, exprs, points),
      p95 ? query(source, range, times, points).catch(none) : none(),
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
    service && !measuredByCallers(service) && metadata.spans && service.failed
      ? errorCauses(
          metadata.spans,
          metadata.spanNames,
          service.name,
          service.identities[0].labels,
          `${averageSeconds(range)}s`
        )
      : '';
  return useAsync<Cause[]>(JSON.stringify([source, expr, range.from.valueOf(), range.to.valueOf()]), async () => {
    const rows = expr ? toRows((await query(source, range, { causes: expr })).causes) : [];
    return rows
      .map((row) => ({
        text: causeText(row),
        attributes: causeAttributes(row, metadata.spanNames),
        rate: Number(row.value),
      }))
      .sort((a, b) => b.rate - a.rate);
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
/** A pod without a value in this time does not count as a running pod. */
const RUNNING_SECONDS = 300;

const infoSelector = (service: Service) =>
  `{__name__=~"target_info|traces_target_info", job=${JSON.stringify(jobOf(service))}}`;

export interface ServiceInfo {
  labels: Label[];
  /** The pods of the service in the time range, for its events. */
  pods: PodList[];
  /** The same pods, but a long list keeps the pods that run at the end of the time range. */
  running: PodList[];
}

/** The labels of a service, from the service graph metrics and from target_info. */
export function useInfo(source: Source, range: TimeRange, metadata: Metadata, service: Service) {
  const key = JSON.stringify([source, service.id, [...metadata.labels], range.from.valueOf(), range.to.valueOf()]);
  return useAsync<ServiceInfo>(key, async () => {
    if (service.kind !== 'service') {
      return { labels: [], pods: [], running: [] };
    }
    const { side, matchers } = serviceSelectors(metadata.names, service);
    const seconds = `${rangeSeconds(range)}s`;
    const by = [...metadata.labels.keys()].map((l) => label(metadata.names, `${side}_${l}`));
    const result = await query(source, range, {
      graph: sumRate('total', matchers, { range: seconds }, by),
      info: `last_over_time(${infoSelector(service)}[${seconds}])`,
      recent: `last_over_time(${infoSelector(service)}[${Math.min(RUNNING_SECONDS, rangeSeconds(range))}s])`,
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
    const [rows, recent] = [result.info, result.recent].map((frames) =>
      toRows(frames).filter((row) => inSameGroup(row, service.identities[0].labels))
    );
    rows.forEach((row) => add(row, ''));
    return {
      labels: [...found]
        .map(([name, values]) => ({ name, values: [...values].sort() }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      pods: podsOf(rows),
      running: podsOf(rows, recent),
    };
  });
}

/** The label names of kube-state-metrics. Without kube-state-metrics, the metric does not have labels. */
export const kubeLabels = async (source: Source, range: TimeRange, pods: string[]) =>
  namesOf(pods.length ? await labelNames(source, range, `${RESTARTS}{${pods[0]}}`) : []);

/** The new versions, the restarts, and the out-of-memory restarts of a service in the time range. */
export function useEvents(source: Source, range: TimeRange, service: Service, info?: ServiceInfo) {
  const key = JSON.stringify([source, service.id, info?.pods, range.from.valueOf(), range.to.valueOf()]);
  return useAsync<ServiceEvent[]>(key, async () => {
    if (service.kind !== 'service' || !info) {
      return [];
    }
    const own = service.identities[0].labels;
    const pods = podMatchers(info.pods);
    const [infoNames, kubeNames] = await Promise.all([
      labelNames(source, range, infoSelector(service)).then(namesOf),
      kubeLabels(source, range, pods),
    ]);
    const groups = (names: Names) => ownGroups(names, own).map((l) => label(names, l));
    const exprs: Record<string, string> = {};
    if (infoNames.has('service_version')) {
      const by = [label(infoNames, 'service_version'), ...groups(infoNames)];
      exprs.versions = `count by (${by.join(', ')}) (${infoSelector(service)})`;
    }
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
/** The value is undefined while Tempo did not answer, so that a search does not start with the wrong attributes. */
export function useAttributes(traces?: Source): Attributes | undefined {
  const key = JSON.stringify(traces ?? null);
  const { key: done, value, error } = useAsync(key, async () => attributesOf(traces ? await resourceTags(traces) : []));
  return done !== key ? undefined : error ? NO_ATTRIBUTES : value;
}

interface Result<V> {
  /** The value is undefined while a new search runs. After a refresh, the previous value stays until the search is done. */
  value?: V;
  error?: string;
  /** The panel cannot make a query, for example for a database without peer attributes. */
  impossible?: boolean;
}
export type Found<T> = Result<T[]>;

/** The query is undefined when the search does not start yet, and empty when the search is not possible. */
function useSearch<V>(
  name: string,
  traces: Source | undefined,
  { range, id }: { range: TimeRange; id: string },
  traceql: string | undefined,
  load: (traces: Source, range: TimeRange, traceql: string) => Promise<V>
): Result<V> {
  const search = JSON.stringify([traces, traceql, id]);
  const key = JSON.stringify([name, search, range.from.valueOf(), range.to.valueOf()]);
  const { value } = useAsync<{ search: string } & Result<V>>(key, async () => {
    if (!traces || !traceql) {
      return { search };
    }
    // The error belongs to one search, so a new search does not show it.
    return load(traces, range, traceql).then(
      (value) => ({ search, value }),
      (e) => ({ search, error: errorText(e) })
    );
  });
  return traceql === '' ? { impossible: true } : value?.search === search ? value : {};
}

type SearchPeriod = Parameters<typeof useSearch>[2];
export const useExceptions = (traces: Source | undefined, period: SearchPeriod, traceql?: string): Found<Exception> =>
  useSearch('exceptions', traces, period, traceql, (...search) => searchTraces(...search).then(groupExceptions));

/** The latest trace that a search finds. */
export function useLatest(traces: Source, range: TimeRange, traceql: string) {
  const key = JSON.stringify(['latest', traces, traceql, range.from.valueOf(), range.to.valueOf()]);
  return useAsync(key, async () => ({ trace: latestOf(await searchTraces(traces, range, traceql, 20, 1)) }));
}

export const useSlow = (traces: Source | undefined, period: SearchPeriod, traceql?: string): Found<SlowOperation> =>
  useSearch('slow', traces, period, traceql, (...search) => searchTraces(...search).then(groupSlow));

/** What the slow calls have in common. The value is empty when there are not enough calls for a comparison. */
export const useDifferences = (traces: Source | undefined, period: SearchPeriod, traceql?: string) =>
  useSearch<{ rows?: Difference[] }>('compare', traces, period, traceql, async (source, range, q) => ({
    rows: differences(await traceMetrics(source, range, q), q),
  }));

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
  const { value } = useAsync<ServiceLogs | undefined>(key, async () =>
    logs && service.kind !== 'client'
      ? cached(['logs', logs, service.id], range, () => loadLogs(logs, searchRange(range), service))
      : undefined
  );
  return value;
}

async function loadLogs(logs: Source, range: TimeRange, service: Service): Promise<ServiceLogs | undefined> {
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
}

/** The query for the logs of a trace. It is undefined when Loki does not have the names of the services. */
export function useTraceLogs(logs: Source | undefined, range: TimeRange, trace: TraceInfo): string | undefined {
  const { value } = useAsync(JSON.stringify(['log names', logs, range.to.valueOf()]), async () =>
    logs ? cached(['log names', logs], range, () => logLabelNames(logs, searchRange(range))) : []
  );
  const names = namesOf(value ?? []);
  return trace.services.length && names.has('service_name') ? traceLogql(names, trace.services, trace.id) : undefined;
}

/** True when the app is on, undefined while the answer is not there. */
export const useApp = (id: string) => useAsync(id, () => hasApp(id)).value;

export interface Relations {
  total: Row[];
  failed: Row[];
}
const NO_RELATIONS: Relations = { total: [], failed: [] };

/**
 * The relations of a service that are not in the service graph metrics, because the caller does not create client spans.
 * Without TraceQL metrics in Tempo, the result is empty.
 */
export function useProxyRelations(
  traces: Source | undefined,
  range: TimeRange,
  groupBy: string[],
  service?: Service
): Relations {
  const attributes = useAttributes(service ? traces : undefined);
  const labels = [...new Set(['service_namespace', ...groupBy])];
  const queries =
    traces && service?.kind === 'service' && attributes?.has('service_name')
      ? proxyQueries(service, labels, attributes)
      : undefined;
  const key = JSON.stringify(['proxy', traces, queries, range.from.valueOf(), range.to.valueOf()]);
  const { value } = useAsync(key, async () => {
    if (!queries || !service) {
      return { id: '', ...NO_RELATIONS };
    }
    const none = () => [];
    const [callees, callers] = await Promise.all([
      traceRates(traces!, searchRange(range), queries.callees).catch(none),
      traceRates(traces!, searchRange(range), queries.callers).catch(none),
    ]);
    const { name, labels: own } = service.identities[0];
    const side = (prefix: string, of: string, row: Row): Row => ({
      [prefix]: of,
      ...Object.fromEntries(labels.map((l) => [`${prefix}_${l}`, row[l] ?? ''])),
    });
    const relation = (row: Row, caller: boolean): Row => {
      const other = side(caller ? 'client' : 'server', String(row.service_name), row);
      return { ...other, ...side(caller ? 'server' : 'client', name, own), connection_type: '', value: row.value };
    };
    const rows = [
      ...callees.map((row) => ({ row, relation: relation(row, false) })),
      ...callers.map((row) => ({ row, relation: relation(row, true) })),
    ].filter(({ row }) => row.service_name && row.value);
    // The sum of all statuses is the total. One relation has one row for each status.
    return {
      id: service.id,
      total: rows.map((x) => x.relation),
      failed: rows.filter(({ row }) => row.status === 'error').map((x) => x.relation),
    };
  });
  return value && value.id === service?.id ? value : NO_RELATIONS;
}

const until = (range: TimeRange, time: number): TimeRange => {
  const [from, to] = [dateTime(0), dateTime(Math.min(time, range.to.valueOf()))];
  return { from, to, raw: { from, to } };
};

/** The services in the same traces as the focus. The value is undefined while the search runs. */
export function useSameTraces(
  traces: Source | undefined,
  range: TimeRange,
  peers: string[],
  /** The searches for the traces of the focus. It is undefined when the map does not need them. */
  searches: ((attributes: Attributes) => string[]) | undefined,
  /** The time of the last messages, for a consumer that stopped. It does not have newer traces. */
  stopped?: number
) {
  const on = traces && searches;
  const attributes = useAttributes(on ? traces : undefined);
  const queries = on && attributes ? searches(attributes) : [];
  const q = [...queries, stopped ?? ''].join();
  const key = JSON.stringify([traces, q, range.from.valueOf(), range.to.valueOf()]);
  const { key: done, value } = useAsync(key, async () => {
    const last = searchRange(stopped === undefined ? range : until(range, stopped));
    const [results, rates] = await Promise.all([
      Promise.all(queries.map((query) => searchTraces(traces!, last, query, 300, 1))),
      // Without TraceQL metrics, the hosts without spans stay on the map.
      peers.length
        ? Promise.all(
            queries.flatMap((query) => hostsInTraces(query, peers)).map((query) => traceRates(traces!, last, query))
          ).catch(() => undefined)
        : undefined,
    ]);
    const hosts =
      rates && new Set(rates.flat().flatMap(({ value, ...row }) => Object.values(row).map((x) => String(x ?? ''))));
    return { q, names: servicesOf({ traces: results.flatMap((r) => r.traces ?? []) }), hosts };
  });
  // After a refresh, the services of the previous search stay until the new search is done.
  const found = value?.q === q ? value : undefined;
  const searching = on ? !attributes || (queries.length > 0 && done !== key && !found) : false;
  return { searching, names: found?.names, hosts: found?.hosts };
}
