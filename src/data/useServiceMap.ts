import { useEffect, useState } from 'react';
import { TimeRange } from '@grafana/data';
import { compareGraphs, buildServiceGraph, NO_TABLES, Tables } from '../model/graph';
import { Names, namesOf } from '../model/names';
import { latency, Latency, PREFIX, selectors, sideLabels, sumRate, Window } from '../model/promql';
import { candidates, metricSelector } from '../model/spanMetrics';
import { Compare, ServiceGraph, ServiceMapOptions, View } from '../types';
import { errorText, labelNames, labelValues, query, Source, toRows } from './api';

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
}

export const rangeSeconds = (range: TimeRange) =>
  Math.max(60, Math.round((range.to.valueOf() - range.from.valueOf()) / 1000));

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
  const [a, b] = await Promise.all([counts, latencies]);
  const tables: Tables = { ...NO_TABLES, total: toRows(a.total), failed: toRows(a.failed) };
  if ('error' in b) {
    return { tables, notice: `The latency is not available: ${b.error}` };
  }
  return {
    tables: {
      ...tables,
      serverP95: toRows(b.serverP95),
      clientP95: toRows(b.clientP95),
      serviceP95: toRows(b.serviceP95),
      calleeP95: toRows(b.calleeP95),
    },
    notice: '',
  };
}

const offsetOf = (compare: Compare, seconds: number) => (compare === 'previous' ? `${seconds}s` : compare);

export interface ServiceMapData {
  graph?: ServiceGraph;
  metadata?: Metadata;
  /** The groups and the filters of the graph. The graph of a new selection arrives later than the selection. */
  scope: string;
  loading: boolean;
  error: string;
  notices: string[];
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
  });
  const { groupBy, filters, compare } = view;
  const key = JSON.stringify([
    source,
    groupBy,
    filters,
    compare,
    filter,
    options.histograms,
    options.ignoreLongerThan,
    options.spanSource,
    options.spanNamespace,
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
      const seconds = rangeSeconds(range);
      const matchers = selectors(loaded.names, filters, filter);
      const metadata: Metadata = { ...loaded, filter: matchers };
      const now = loadTables(source, range, groupBy, matchers, { range: `${seconds}s` }, metadata);
      const earlier =
        compare === 'off'
          ? undefined
          : loadTables(
              source,
              range,
              groupBy,
              matchers,
              { range: `${seconds}s`, offset: offsetOf(compare, seconds) },
              metadata
            ).catch(() => undefined);
      const [a, b] = await Promise.all([now, earlier]);
      const graph = buildServiceGraph(a.tables, groupBy);
      const before = b && buildServiceGraph(b.tables, groupBy);
      const missing = compare !== 'off' && !before?.calls.length && graph.calls.length > 0;
      return {
        graph: before ? compareGraphs(graph, before) : graph,
        metadata,
        scope: JSON.stringify([groupBy, filters]),
        notices: [
          a.notice,
          missing ? 'The earlier period does not contain calls, so the map does not show changes.' : '',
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
