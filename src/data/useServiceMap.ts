import { useEffect, useState } from 'react';
import { dateTime, TimeRange } from '@grafana/data';
import {
  buildServiceGraph,
  compareGraphs,
  LOCATION,
  normalOf,
  NO_TABLES,
  Row,
  Tables,
  withRecent,
} from '../model/graph';
import { producerQueries, Producers, producersOf, withProducers } from '../model/brokers';
import { withUsualMessages } from '../model/consumers';
import { candidates as hostCandidates, hostsOfJobs, hostsOfServices, KnownHosts } from '../model/hosts';
import { focusTarget } from '../model/scope';
import { byJob, withDevices, withoutCallers } from '../model/marks';
import { label, Names, namesOf } from '../model/names';
import { requestQueries, withRequests } from '../model/requests';
import { both, latency, Latency, PREFIX, selectors, sideLabels, sumRate, Window } from '../model/promql';
import { candidates, metricSelector } from '../model/spanMetrics';
import { Compare, Focus, ServiceGraph, ServiceMapOptions, View } from '../types';
import { groupLabels, infoSelector, jobSelector, loadVersions } from './useMarks';
import { cached } from './cache';
import { errorText, labelNames, labelValues, query, Source, toRows, toSeries } from './api';

export interface Metadata {
  /** The labels that exist for the caller and for the callee, without the prefix. The keys are the normal form. */
  labels: Map<string, string>;
  /** The label names of the service graph metrics. */
  names: Names;
  latency: Latency;
  /** The metric with the number of spans. */
  spans?: string;
  /** The matchers of the panel and the toolbar. */
  filter: string[];
  spanNames: Names;
  producers?: Producers;
}

export const rangeSeconds = (range: TimeRange) =>
  Math.max(60, Math.round((range.to.valueOf() - range.from.valueOf()) / 1000));

const HOUR = 3600;
/** An average of a longer time range reads all its samples, which can take minutes in a large system. */
export const averageSeconds = (range: TimeRange) => Math.min(HOUR, rangeSeconds(range));

const SEARCH_SECONDS = 900;
/** The last part of the time range for the search in traces and logs. These searches read all data of the time range. */
export function searchRange(range: TimeRange): TimeRange {
  const start = dateTime(range.to.valueOf() - SEARCH_SECONDS * 1000);
  return start.valueOf() > range.from.valueOf()
    ? { from: start, to: range.to, raw: { from: start, to: range.to } }
    : range;
}

async function loadMetadata(
  source: Source,
  range: TimeRange,
  options: ServiceMapOptions
): Promise<Omit<Metadata, 'filter'>> {
  const server = `${PREFIX}_server`;
  const presets = candidates(options.spanSource, options.spanNamespace);
  const wanted = ['_seconds', '_seconds_bucket', '', '_bucket'].map((suffix) => server + suffix);
  const regex = [...wanted, ...presets].map((n) => n.replaceAll('.', '[.]')).join('|');
  const [all, metrics] = await Promise.all([
    labelNames(source, range, `${PREFIX}_total`),
    labelValues(source, range, `{__name__=~"${regex}"}`, '__name__'),
  ]);
  // A metric store that does not change the OpenTelemetry names does not add the unit to the name.
  const suffix =
    metrics.includes(server) || metrics.includes(`${server}_bucket`)
      ? metrics.some((m) => m.startsWith(`${server}_seconds`))
        ? '_seconds'
        : ''
      : '_seconds';
  const classic = metrics.includes(`${server}${suffix}_bucket`);
  const native =
    options.histograms === 'native' ||
    (options.histograms === 'auto' && (metrics.includes(`${server}${suffix}`) || !classic));
  const limit = options.ignoreLongerThan || 0;
  const spans = presets.find((s) => metrics.includes(s));
  const [buckets, spanLabels] = await Promise.all([
    native || !limit ? [] : labelValues(source, range, `${server}${suffix}_bucket`, 'le'),
    spans ? labelNames(source, range, metricSelector(spans, [])) : [],
  ]);
  const names = namesOf(all);
  const labels = [...names]
    .filter(([name]) => name.startsWith('client_') && names.has(name.replace('client_', 'server_')))
    .map(([name, real]): [string, string] => [name.slice('client_'.length), real.slice('client_'.length)])
    .sort(([x], [y]) => x.localeCompare(y));
  return {
    labels: new Map(labels),
    names,
    latency: { native, suffix, limit, buckets },
    spans,
    spanNames: namesOf(spanLabels),
  };
}

async function loadTables(
  source: Source,
  range: TimeRange,
  groupBy: string[],
  matchers: string[],
  window: Window,
  metadata: Metadata
) {
  const { server, both } = sideLabels(metadata.names, groupBy);
  const l = metadata.latency;
  const counts = query(source, range, {
    total: `${sumRate('total', matchers, window, both)} > 0`,
    failed: `${sumRate('failed_total', matchers, window, both)} > 0`,
  });
  // The map is also useful without latency, for example when the data source does not support a function of the query.
  const latencies = query(source, range, {
    serverP95: latency('server', matchers, window, both, l),
    clientP95: latency('client', matchers, window, both, l),
    serviceP95: latency('server', matchers, window, server, l),
    calleeP95: latency('client', matchers, window, ['server'], l),
  }).catch((e) => ({ error: errorText(e) }));
  // Without this result, the map shows the brokers of the service graph metrics.
  const { producers } = metadata;
  const messages = producers
    ? query(source, range, producerQueries(producers, groupBy, window)).catch(() => undefined)
    : undefined;
  const [a, b, c] = await Promise.all([counts, latencies, messages]);
  const tables: Tables = { ...NO_TABLES, total: toRows(a.total), failed: toRows(a.failed) };
  if (!('error' in b)) {
    tables.serverP95 = toRows(b.serverP95);
    tables.clientP95 = toRows(b.clientP95);
    tables.serviceP95 = toRows(b.serviceP95);
    tables.calleeP95 = toRows(b.calleeP95);
  }
  return {
    tables: producers && c ? withProducers(tables, producers, groupBy, toRows(c.sent), toRows(c.notSent)) : tables,
    notice: 'error' in b ? `The latency is not available: ${b.error}` : '',
  };
}

const quoted = (list: string[]) =>
  JSON.stringify([...new Set(list)].map((x) => x.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')).join('|'));

/** The hosts on the map that are services in Kubernetes. One of the two metrics is sufficient. */
async function loadHosts(source: Source, range: TimeRange, rows: Row[], groupBy: string[]): Promise<KnownHosts[]> {
  const { services, addresses } = hostCandidates(rows);
  if (!services.length && !addresses.length) {
    return [];
  }
  const places = groupBy.filter((l) => LOCATION.test(l) && !l.includes('namespace'));
  const last = (selector: string) => `last_over_time(${selector}[${averageSeconds(range)}s])`;
  const find = async (by: string[], selectors: string[], toHosts: (rows: Row[], location: string[]) => KnownHosts) => {
    const names = namesOf(await labelNames(source, range, selectors[0]));
    const location = places.filter((l) => names.has(l));
    const labels = [...by, ...location.map((l) => label(names, l))].join(', ');
    const { found } = await query(source, range, {
      found: `group by (${labels}) (${selectors.map(last).join(' or ')})`,
    });
    return [toHosts(toRows(found), location)];
  };
  const load = async () => {
    const names = quoted(services.map((s) => s.name));
    const namespaces = quoted(services.map((s) => s.namespace));
    const jobs = services.map((s) => `${s.namespace}/${s.name}`);
    const kubernetes = [
      ...(services.length ? [`kube_service_info{namespace=~${namespaces}, service=~${names}}`] : []),
      ...(addresses.length ? [`kube_service_info{cluster_ip=~${quoted(addresses)}}`] : []),
    ];
    const none = (): KnownHosts[] => [];
    const found = await Promise.all([
      find(['namespace', 'service', 'cluster_ip'], kubernetes, hostsOfServices).catch(none),
      jobs.length ? find(['job'], [jobSelector(jobs)], hostsOfJobs).catch(none) : [],
    ]);
    return found.flat();
  };
  return cached(['hosts', source, services, addresses, places], range, load);
}

/** The length of the last part of the time range with "recent" values. A short time range does not have such a part. */
const RECENT_SECONDS = 300;
export const recentSeconds = (range: TimeRange) =>
  rangeSeconds(range) >= 2 * RECENT_SECONDS ? RECENT_SECONDS : undefined;

export const COMPARE_TEXT: Record<Exclude<Compare, 'off'>, string> = {
  auto: 'the previous period and 1 day earlier',
  previous: 'the previous period',
  '1h': '1 hour earlier',
  '1d': '1 day earlier',
  '7d': '1 week earlier',
  version: 'the time before the last new version',
};

const DAY = 86400;
/** The first minutes of the data of the last day. New metrics do not have data of the day before. */
async function startOfData(source: Source, range: TimeRange, matchers: string[]): Promise<Period | undefined> {
  const { total } = await query(
    source,
    { ...range, from: dateTime(range.to.valueOf() - DAY * 1000) },
    { total: sumRate('total', matchers, { range: `${RECENT_SECONDS}s` }) },
    { points: DAY / RECENT_SECONDS }
  );
  const [series] = toSeries(total);
  const first = series?.times.find((_, i) => (series.values[i] ?? 0) > 0);
  const offset = first === undefined ? 0 : Math.round((range.to.valueOf() - first) / 1000) - RECENT_SECONDS;
  return offset >= 2 * RECENT_SECONDS ? { seconds: RECENT_SECONDS, offset } : undefined;
}

const CONSUMER_STEP = 600;
/** The messages of each consumer in the last day show the consumers that stopped, also long before the time range. */
async function withStopped(
  graph: ServiceGraph,
  source: Source,
  range: TimeRange,
  matchers: string[],
  groupBy: string[],
  names: Names
): Promise<ServiceGraph> {
  const load = async () => {
    const messages = both(matchers, ['connection_type="messaging_system"']);
    const { received } = await query(
      source,
      { ...range, from: dateTime(range.to.valueOf() - DAY * 1000) },
      {
        received: `${sumRate('total', messages, { range: `${CONSUMER_STEP}s` }, sideLabels(names, groupBy).both)} > 0`,
      },
      { points: DAY / CONSUMER_STEP }
    );
    return toSeries(received);
  };
  const series = await cached(['consumers', source, matchers, groupBy], range, load).catch(() => []);
  const consumers = series.filter(
    (s) => s.labels.server_service_namespace || groupBy.some((l) => s.labels[`server_${l}`])
  );
  return withUsualMessages(graph, consumers, groupBy, CONSUMER_STEP * 1000);
}

const DEVICE_FACTS = ['telemetry_sdk_language', 'os_name'];
/** Without this result, a browser or a mobile app is a service in the group of its namespace. */
async function markDevices(graph: ServiceGraph, source: Source, range: TimeRange): Promise<ServiceGraph> {
  const jobs = withoutCallers(graph);
  if (!jobs.size) {
    return graph;
  }
  const load = async () => {
    const selector = infoSelector(jobs);
    const names = namesOf(await labelNames(source, range, selector));
    const facts = DEVICE_FACTS.filter((l) => names.has(l)).map((l) => label(names, l));
    if (!facts.length) {
      return [];
    }
    const by = ['job', ...facts, ...groupLabels(jobs, names)].join(', ');
    const last = `last_over_time(${selector}[${averageSeconds(range)}s])`;
    return toRows((await query(source, range, { info: `count by (${by}) (${last})` })).info);
  };
  const info = await cached(['devices', source, [...jobs.keys()].sort()], range, load).catch(() => []);
  return withDevices(graph, info);
}

interface Period {
  seconds: number;
  /** Seconds between the end of the period and the end of the time range. */
  offset: number;
}

/** The last new version of a service in the focus, or of all services. */
async function lastVersion(source: Source, range: TimeRange, graph: ServiceGraph, focus?: Focus | null) {
  const versions = await loadVersions(source, range, byJob(graph));
  const ids = focus && focusTarget(graph, focus).ids;
  const list = [...versions]
    .filter(([id]) => !ids || ids.includes(id))
    .flatMap(([id, events]) => events.map((e) => ({ ...e, service: graph.services.get(id)!.name })));
  return list.sort((a, b) => b.time - a.time)[0];
}

export interface ServiceMapData {
  graph?: ServiceGraph;
  metadata?: Metadata;
  /** The groups and the filters of the graph. The graph of a new selection arrives later than the selection. */
  scope: string;
  loading: boolean;
  error: string;
  notices: string[];
  /** The earlier period in words, for example "the previous period". */
  comparedWith: string;
}

export function useServiceMap(
  source: Source | undefined,
  options: ServiceMapOptions,
  view: View,
  filter: string,
  range: TimeRange,
  refresh: number
): ServiceMapData {
  const [data, setData] = useState<Omit<ServiceMapData, 'loading'> & { key: string }>({
    key: '',
    scope: '',
    error: '',
    notices: [],
    comparedWith: '',
  });
  const { groupBy, filters, compare, values } = view;
  const focus = compare === 'version' ? view.focus : undefined;
  const key = JSON.stringify([
    source,
    groupBy,
    filters,
    compare,
    values,
    focus,
    filter,
    options.histograms,
    options.ignoreLongerThan,
    options.spanSource,
    options.spanNamespace,
    options.peerAttributes,
    range.from.valueOf(),
    range.to.valueOf(),
    refresh,
  ]);

  useEffect(() => {
    let current = true;
    const load = async () => {
      if (!source) {
        throw new Error('Select a Prometheus data source in the panel options.');
      }
      const loaded = await loadMetadata(source, range, options);
      const seconds = averageSeconds(range);
      const length = rangeSeconds(range);
      const matchers = selectors(loaded.names, filters, filter);
      const producers = producersOf(loaded.spans, loaded.spanNames, options.peerAttributes ?? [], filters, filter);
      const metadata: Metadata = { ...loaded, filter: matchers, producers };
      const complete = loadTables(source, range, groupBy, matchers, { range: `${seconds}s` }, metadata);
      const load = async (window?: Window) => {
        const [{ tables, notice }, all] = await Promise.all([
          window ? loadTables(source, range, groupBy, matchers, window, metadata) : complete,
          complete,
        ]);
        const hosts = await loadHosts(source, range, [...new Set([...all.tables.total, ...tables.total])], groupBy);
        const graph = buildServiceGraph(tables, groupBy, hosts, all.tables.total);
        const { spans, spanNames } = loaded;
        const exprs = spans && requestQueries(graph, spans, spanNames, window ?? { range: `${seconds}s` });
        const rows = exprs && (await query(source, range, exprs).catch(() => undefined));
        const requests = rows && ([toRows(rows.requests), toRows(rows.failedRequests)] as const);
        return { graph: requests ? withRequests(graph, spanNames, ...requests) : graph, notice };
      };
      const before = async (period: Period) => {
        const window = { range: `${period.seconds}s`, offset: `${period.offset}s` };
        const result = await cached(
          ['before', source, groupBy, matchers, producers?.matchers, window, metadata.latency],
          range,
          () => load(window)
        ).catch(() => undefined);
        return result?.graph.calls.length ? { graph: result.graph, seconds: period.seconds } : undefined;
      };
      const last = values === 'recent' ? recentSeconds(range) : undefined;
      const previous: Period = { seconds, offset: length };
      // An incident can be longer than the previous period, so the automatic comparison also uses the day before.
      const fixed: Record<Compare, Period[]> = {
        auto: length < DAY ? [previous, { seconds, offset: DAY }] : [previous],
        previous: [previous],
        '1h': [{ seconds, offset: 3600 }],
        '1d': [{ seconds, offset: DAY }],
        '7d': [{ seconds, offset: 7 * DAY }],
        version: [],
        off: [],
      };
      const [a, recent, ...earlier] = await Promise.all([
        load(),
        last ? load({ range: `${last}s` }).catch(() => undefined) : undefined,
        ...fixed[compare].map(before),
      ]);
      const loadedGraph = recent ? withRecent(a.graph, recent.graph) : a.graph;
      let periods = earlier;
      let comparedWith = compare === 'off' ? '' : COMPARE_TEXT[compare];
      let noVersion = false;
      if (compare === 'auto' && loadedGraph.calls.length && periods.some((p) => !p)) {
        const start = await cached(['start', source, matchers], range, () =>
          startOfData(source, range, matchers)
        ).catch(() => undefined);
        periods = [periods[0], start && (await before(start))];
        comparedWith = [periods[0] && 'the previous period', periods[1] && 'the start of the data']
          .filter(Boolean)
          .join(' and ');
      }
      if (compare === 'version') {
        const version = await lastVersion(source, range, loadedGraph, focus).catch(() => undefined);
        // One minute of distance, because the calls at the time of the change belong to both versions.
        const offset = version && Math.ceil((range.to.valueOf() - version.time) / 1000) + 60;
        periods = [offset ? await before({ seconds, offset }) : undefined];
        noVersion = !version;
        comparedWith = version ? `the time before ${version.text.toLowerCase()} of ${version.service}` : '';
      }
      const found = periods.filter((p) => p !== undefined);
      const old = found.length ? normalOf(found) : undefined;
      const graph = loadedGraph.calls.length
        ? await markDevices(
            await withStopped(loadedGraph, source, range, matchers, groupBy, loaded.names),
            source,
            range
          )
        : loadedGraph;
      const missing = compare !== 'off' && !noVersion && !old && graph.calls.length > 0;
      return {
        graph: old ? compareGraphs(graph, old, recent && last ? last : seconds) : graph,
        metadata,
        scope: JSON.stringify([groupBy, filters, filter]),
        comparedWith: old ? comparedWith : '',
        notices: [
          a.notice,
          noVersion ? 'The time range does not contain a new version, so the map does not show changes.' : '',
          // Without an explicit selection, a new installation does not have earlier data and does not need a message.
          missing && compare !== options.compare
            ? 'The earlier period does not contain calls, so the map does not show changes.'
            : '',
        ].filter(Boolean),
      };
    };
    // One refresh of the dashboard can change the time range and also send an event. The delay makes one load of it.
    const timer = setTimeout(
      () =>
        load().then(
          (next) => current && setData({ ...next, key, error: '' }),
          (e) => current && setData((old) => ({ ...old, key, error: errorText(e) }))
        ),
      20
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // The key contains each value that changes the queries.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return { ...data, loading: data.key !== key };
}
