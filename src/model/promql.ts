import { Filter, Identity } from '../types';
import { label, Names, normal } from './names';

export const PREFIX = 'traces_service_graph_request';
export const NAMESPACE = 'service_namespace';
const QUANTILE = 0.95;

type Side = 'client' | 'server';
const quote = (value: string) => JSON.stringify(value);
const positive = (f: Filter) => f.operator === '=' || f.operator === '=~';
const sideLabel = (names: Names, name: string, side: Side) =>
  label(names, name === 'service' ? side : `${side}_${name}`);

/**
 * A relation stays on the map when one of its sides matches the filters. Example: with the namespace "shop", the map also
 * shows the callers of the shop. A negative filter applies to both sides, so that the excluded service is not on the map.
 */
export function selectors(names: Names, filters: Filter[], extra = ''): string[] {
  const matcher = (f: Filter, side: Side) => `${sideLabel(names, f.label, side)}${f.operator}${quote(f.value)}`;
  const negative = filters.filter((f) => !positive(f)).flatMap((f) => [matcher(f, 'client'), matcher(f, 'server')]);
  const wanted = filters.filter(positive);
  const sides: Side[] = ['client', 'server'];
  const all = wanted.length ? sides.map((side) => wanted.map((f) => matcher(f, side))) : [[]];
  return all.map((list) => [...list, ...negative, extra.trim()].filter(Boolean).join(', '));
}

const MATCHER = /(?:"([^"]+)"|([a-zA-Z_][\w.]*))\s*(=~|!~|!=|=)\s*("(?:[^"\\]|\\.)*")/g;

/** Reads label matchers such as team="a", zone=~"b|c". A matcher that accepts each value is not in the result. */
export function parseMatchers(text: string): Filter[] {
  return [...text.matchAll(MATCHER)].flatMap(([, quoted, plain, operator, raw]) => {
    let value: string;
    try {
      value = JSON.parse(raw);
    } catch {
      return [];
    }
    return operator === '=~' && value === '.*'
      ? []
      : [{ label: normal(quoted ?? plain), operator: operator as Filter['operator'], value }];
  });
}

export function identitySelectors(names: Names, side: Side, identities: Identity[]): string[] {
  // A caller with a short name is not a callee, so its name without a namespace would match other services.
  const callees = identities.filter((i) => !i.calleeNamespace);
  return (side === 'server' && callees.length ? callees : identities).map((i) =>
    [
      `${side}=${quote(i.name)}`,
      ...Object.entries(i.labels).map(([l, v]) => `${sideLabel(names, l, side)}=${quote(v)}`),
      // The metrics do not contain the namespace of a host with a short name.
      ...(side === 'server' && i.callerNamespace
        ? [`${sideLabel(names, NAMESPACE, 'client')}=${quote(i.callerNamespace)}`]
        : []),
      ...(side === 'client' && i.calleeNamespace
        ? [`${sideLabel(names, NAMESPACE, 'server')}=${quote(i.calleeNamespace)}`]
        : []),
    ].join(', ')
  );
}

export const relationSelectors = (names: Names, source: Identity[], target: Identity[]) =>
  identitySelectors(names, 'client', source).flatMap((c) =>
    identitySelectors(names, 'server', target).map((s) => `${c}, ${s}`)
  );

/** The matchers of both lists. Each list contains alternatives. */
export const both = (a: string[], b: string[]) => a.flatMap((x) => b.map((y) => [x, y].filter(Boolean).join(', ')));

export interface Latency {
  native: boolean;
  /** The metric names end with "_seconds", except when the metric store does not add the unit. */
  suffix: string;
  /** Seconds. 0 does not limit the calls. */
  limit: number;
  /** The bucket limits of classic histograms. */
  buckets: string[];
}

export interface Window {
  range: string;
  offset?: string;
}

const rate = (metric: string, matchers: string[], { range, offset }: Window) =>
  matchers.map((m) => `rate(${metric}{${m}}[${range}]${offset ? ` offset ${offset}` : ''})`).join(' or ');

export const sumRate = (metric: string, matchers: string[], window: Window, by: string[] = []) =>
  `sum${by.length ? ` by (${by.join(', ')})` : ''} (${rate(`${PREFIX}_${metric}`, matchers, window)})`;

/** The seconds that all calls take together in one second. */
export const timeSpent = (side: Side, matchers: string[], window: Window, l: Latency) =>
  l.native
    ? `histogram_sum(${sumRate(`${side}${l.suffix}`, matchers, window)})`
    : sumRate(`${side}${l.suffix}_sum`, matchers, window);

export function latency(
  side: Side,
  matchers: string[],
  window: Window,
  by: string[],
  l: Latency,
  quantile = QUANTILE
): string {
  if (l.native) {
    const sum = sumRate(`${side}${l.suffix}`, matchers, window, by);
    // The operator removes the calls above the limit from the histogram.
    return `histogram_quantile(${quantile}, ${sum}${l.limit ? ` </ ${l.limit}` : ''})`;
  }
  const names = [...by, 'le'];
  const metric = `${side}${l.suffix}_bucket`;
  // The limit of a classic histogram is the next bucket limit. Above the last limit, the histogram does not have a value.
  const finite = l.buckets.filter((b) => Number.isFinite(Number(b))).sort((a, b) => Number(a) - Number(b));
  const cut = finite.find((b) => Number(b) >= l.limit);
  if (!l.limit || !cut) {
    return `histogram_quantile(${quantile}, ${sumRate(metric, matchers, window, names)})`;
  }
  // This bucket becomes the last bucket, so the calls above it do not count.
  const allowed = finite.slice(0, finite.indexOf(cut) + 1);
  const only = (le: string) => matchers.map((m) => [m, le].filter(Boolean).join(', '));
  const regex = allowed.map((b) => b.replace(/[.+]/g, '\\$&')).join('|');
  const last = sumRate(metric, only(`le=${quote(cut)}`), window, names);
  return `histogram_quantile(${quantile}, ${sumRate(metric, only(`le=~${quote(regex)}`), window, names)} or label_replace(${last}, "le", "+Inf", "", ""))`;
}

export const sideLabels = (names: Names, labels: string[]) => {
  const all = [...new Set([NAMESPACE, ...labels])];
  const server = ['server', ...all.map((l) => sideLabel(names, l, 'server'))];
  return {
    server,
    both: ['client', ...all.map((l) => sideLabel(names, l, 'client')), ...server, 'connection_type', 'virtual_node'],
  };
};

/** The value of a dashboard variable inside a label matcher, in the same form as in a Prometheus query of Grafana. */
export function matcherValue(value: unknown, variable?: { multi?: boolean; includeAll?: boolean }): string {
  const regex = (v: unknown) =>
    String(v)
      .replace(/\\/g, '\\\\\\\\')
      .replace(/[$^*{}[\]'+?.()|]/g, '\\\\$&')
      .replace(/"/g, '\\"');
  if (Array.isArray(value)) {
    return value.length === 1 ? regex(value[0]) : `(${value.map(regex).join('|')})`;
  }
  return variable?.multi || variable?.includeAll ? regex(value) : String(value).replace(/[\\"]/g, '\\$&');
}
