import { DataFrame, FieldType, TimeRange } from '@grafana/data';
import { getBackendSrv, getDataSourceSrv, toDataQueryResponse } from '@grafana/runtime';
import { lastValueFrom } from 'rxjs';
import { TraceSeries } from '../model/compare';
import { Row } from '../model/graph';
import { TraceSearch } from '../model/exceptions';
import { inPath, normal } from '../model/names';
import { latest, withoutSplitNames } from '../model/traceql';
import { cached } from './cache';

export interface Source {
  uid: string;
  type: string;
}

export function findSource(name: string): Source | undefined {
  const settings = name ? getDataSourceSrv().getInstanceSettings(name) : undefined;
  return settings && { uid: settings.uid, type: settings.type };
}

const resource = (source: Source, path: string, range: TimeRange, match: string): Promise<string[]> =>
  cached(['resource', source.uid, path, match], range, () => loadResource(source, path, range, match));

async function loadResource(source: Source, path: string, range: TimeRange, match: string): Promise<string[]> {
  const params = new URLSearchParams({
    'match[]': match,
    start: String(Math.floor(range.from.valueOf() / 1000)),
    end: String(Math.ceil(range.to.valueOf() / 1000)),
  });
  const response = await getBackendSrv().get(
    `/api/datasources/uid/${source.uid}/resources/api/v1/${path}?${params}`,
    undefined,
    undefined,
    { showErrorAlert: false }
  );
  return response?.data ?? [];
}

export const labelNames = (source: Source, range: TimeRange, match: string) => resource(source, 'labels', range, match);
export const labelValues = (source: Source, range: TimeRange, match: string, label: string) =>
  resource(source, `label/${inPath(label)}/values`, range, match);

/** Runs PromQL queries. The result contains the data frames of each query, by the name of the query. */
export async function query<K extends string>(
  source: Source,
  range: TimeRange,
  exprs: Record<K, string>,
  graph?: { points: number },
  /** The fields of the query that only the type of the data source has. */
  more: Record<string, unknown> = {}
): Promise<Record<K, DataFrame[]>> {
  const names = Object.keys(exprs) as K[];
  const seconds = (range.to.valueOf() - range.from.valueOf()) / 1000;
  const response = await lastValueFrom(
    getBackendSrv().fetch<any>({
      url: '/api/ds/query',
      method: 'POST',
      showErrorAlert: false,
      data: {
        from: String(range.from.valueOf()),
        to: String(range.to.valueOf()),
        queries: names.map((refId) => ({
          refId,
          expr: exprs[refId],
          instant: !graph,
          range: !!graph,
          format: graph ? 'time_series' : 'table',
          datasource: source,
          intervalMs: graph ? Math.max(1000, Math.ceil((seconds * 1000) / graph.points)) : 15000,
          maxDataPoints: graph?.points ?? 1000,
          ...more,
        })),
      },
    })
  );
  const result = toDataQueryResponse(response);
  const error = result.errors?.[0];
  if (error) {
    throw new Error(error.message ?? 'The query failed.');
  }
  return Object.fromEntries(
    names.map((name) => [name, (result.data as DataFrame[]).filter((f) => f.refId === name)])
  ) as Record<K, DataFrame[]>;
}

/** The rows have the normal form of the label names. */
export function toRows(frames: DataFrame[]): Row[] {
  return frames.flatMap((frame) =>
    Array.from({ length: frame.length }, (_, i) => {
      const row: Row = {};
      frame.fields.forEach((field) => {
        Object.entries(field.labels ?? {}).forEach(([name, value]) => (row[normal(name)] = value));
        if (field.type === FieldType.number) {
          row.value = field.values[i];
        } else if (field.type !== FieldType.time) {
          row[normal(field.name)] = field.values[i];
        }
      });
      return row;
    })
  );
}

export const errorText = (e: any): string => {
  const results = e?.data?.results as Record<string, { error?: string }> | undefined;
  const first = results && Object.values(results).find((r) => r.error)?.error;
  return first ?? e?.data?.message ?? e?.message ?? String(e);
};

const getJson = (url: string) => getBackendSrv().get(url, undefined, undefined, { showErrorAlert: false });

export function searchTraces(
  source: Source,
  range: TimeRange,
  q: string,
  limit = 100,
  spans = 5
): Promise<TraceSearch> {
  const params = new URLSearchParams({
    q: withoutSplitNames(latest(q)),
    start: String(Math.floor(range.from.valueOf() / 1000)),
    end: String(Math.ceil(range.to.valueOf() / 1000)),
    limit: String(limit),
    spss: String(spans),
  });
  return cached(['search', source.uid, q, limit, spans], range, () =>
    getJson(`/api/datasources/proxy/uid/${source.uid}/api/search?${params}`)
  );
}

/** The series of a TraceQL metrics query, with one value for the complete time range. */
export async function traceMetrics(source: Source, range: TimeRange, q: string): Promise<TraceSeries[]> {
  const params = new URLSearchParams({
    q: withoutSplitNames(q),
    start: String(Math.floor(range.from.valueOf() / 1000)),
    end: String(Math.ceil(range.to.valueOf() / 1000)),
  });
  const result = await cached(['rates', source.uid, q], range, () =>
    getJson(`/api/datasources/proxy/uid/${source.uid}/api/metrics/query?${params}`)
  );
  return result?.series ?? [];
}

/** The value of each series of a TraceQL metrics query, with the normal form of the attribute names. */
export async function traceRates(source: Source, range: TimeRange, q: string): Promise<Row[]> {
  return (await traceMetrics(source, range, q)).map((s) => ({
    ...Object.fromEntries(
      (s.labels ?? []).map((l) => [
        normal(l.key.replace(/^resource\./, '').replaceAll('"', '')),
        String(l.value?.stringValue ?? ''),
      ])
    ),
    value: s.value ?? s.samples?.[0]?.value ?? 0,
  }));
}

export async function logLabelNames(source: Source, range: TimeRange): Promise<string[]> {
  const params = new URLSearchParams({
    start: `${range.from.valueOf()}000000`,
    end: `${range.to.valueOf()}000000`,
  });
  return (await getJson(`/api/datasources/uid/${source.uid}/resources/labels?${params}`))?.data ?? [];
}

/** True when Loki has logs with these labels in the time range. */
export async function hasLogs(source: Source, range: TimeRange, selector: string): Promise<boolean> {
  const params = new URLSearchParams({
    'match[]': selector,
    start: `${range.from.valueOf()}000000`,
    end: `${range.to.valueOf()}000000`,
  });
  return ((await getJson(`/api/datasources/uid/${source.uid}/resources/series?${params}`))?.data ?? []).length > 0;
}

export const hasApp = (id: string): Promise<boolean> =>
  getJson(`/api/plugins/${id}/settings`).then(
    (app) => !!app?.enabled,
    () => false
  );

/** The names of the resource attributes in Tempo. Without them, the links search in all groups. */
export async function resourceTags(source: Source): Promise<string[]> {
  const response = await getBackendSrv().get(
    `/api/datasources/proxy/uid/${source.uid}/api/v2/search/tags?scope=resource`,
    undefined,
    undefined,
    { showErrorAlert: false }
  );
  return (response?.scopes ?? []).flatMap((s: { tags?: string[] }) => s.tags ?? []);
}

export interface Series {
  labels: Record<string, string>;
  times: number[];
  values: Array<number | null>;
}

export function toSeries(frames: DataFrame[]): Series[] {
  return frames.flatMap((frame) => {
    const time = frame.fields.find((f) => f.type === FieldType.time);
    return time
      ? frame.fields
          .filter((f) => f.type === FieldType.number)
          .map((f) => ({
            labels: Object.fromEntries(Object.entries(f.labels ?? {}).map(([name, value]) => [normal(name), value])),
            times: Array.from(time.values),
            values: Array.from(f.values),
          }))
      : [];
  });
}
