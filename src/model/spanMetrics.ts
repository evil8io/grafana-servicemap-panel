import { SpanSource } from '../types';
import { inPromql, label, Names } from './names';

const NAMES: Record<'otelDots' | 'otel' | 'tempo', string> = {
  otelDots: 'traces.span.metrics',
  otel: 'traces_span_metrics',
  tempo: 'traces_spanmetrics',
};

/** The metric names to try, in the order of preference. A metric store can add "_total" to the name or not. */
export function candidates(source: SpanSource, namespace: string): string[] {
  if (source === 'none') {
    return [];
  }
  const presets = source === 'auto' ? (['otelDots', 'otel', 'tempo'] as const) : [source];
  const names = presets.map((p) => namespace || NAMES[p]);
  return [...new Set(names)].flatMap((n) =>
    n.includes('.') ? [`${n}.calls`, `${n}.calls_total`] : [`${n}_calls_total`, `${n}_calls`]
  );
}

/** The labels that describe an error, with their span attributes. */
const ERROR_LABELS: Record<string, string> = {
  error_type: 'error.type',
  http_response_status_code: 'http.response.status_code',
  http_status_code: 'http.status_code',
  rpc_grpc_status_code: 'rpc.grpc.status_code',
  rpc_response_status_code: 'rpc.response.status_code',
  rpc_status_code: 'rpc.status_code',
};

/** A metric name with dots goes inside the braces. */
export const metricSelector = (metric: string, matchers: string[]) =>
  inPromql(metric) === metric ? `${metric}{${matchers.join(', ')}}` : `{${[inPromql(metric), ...matchers].join(', ')}}`;

/** Tempo has the name of the service in the label "service". */
export const serviceLabel = (names: Names) => (names.has('service_name') ? 'service_name' : 'service');
export const REQUEST_KINDS = '=~"SPAN_KIND_SERVER|SPAN_KIND_CONSUMER"';

/** The matchers for the incoming requests of a service. */
export function incoming(names: Names, service: string, labels: Record<string, string>): string[] {
  const escape = (v: string) => v.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  return [
    `${label(names, serviceLabel(names))}=${JSON.stringify(service)}`,
    // Some series can be without the label, so the matcher also accepts an empty value.
    ...Object.entries(labels)
      .filter(([name, value]) => value && names.has(name))
      .map(([name, value]) => `${label(names, name)}=~${JSON.stringify(`|${escape(value)}`)}`),
    `${label(names, 'span_kind')}${REQUEST_KINDS}`,
  ];
}

export const failed = (names: Names) => `${label(names, 'status_code')}="STATUS_CODE_ERROR"`;

/** The throughput and the errors of the incoming requests of a service. */
export function incomingQueries(
  metric: string,
  names: Names,
  service: string,
  labels: Record<string, string>,
  range: string
) {
  const matchers = incoming(names, service, labels);
  const sum = (list: string[]) => `sum (rate(${metricSelector(metric, list)}[${range}]))`;
  const rate = sum(matchers);
  return { rate, errors: `100 * (${sum([...matchers, failed(names)])} or ${rate} * 0) / ${rate}` };
}

/** The percentage of failed requests of each version. It needs the label "service_version" in the span metrics. */
export function errorsByVersion(metric: string, names: Names, service: string, labels: Record<string, string>): string {
  if (!names.has('service_version')) {
    return '';
  }
  const matchers = incoming(names, service, labels);
  const sum = (list: string[]) =>
    `sum by (${label(names, 'service_version')}) (rate(${metricSelector(metric, list)}[$__rate_interval]))`;
  return `100 * (${sum([...matchers, failed(names)])} or ${sum(matchers)} * 0) / ${sum(matchers)}`;
}

/** The most frequent error causes of the incoming requests of a service. */
export function errorCauses(
  metric: string,
  names: Names,
  service: string,
  labels: Record<string, string>,
  range: string
): string {
  const matchers = [...incoming(names, service, labels), failed(names)];
  const by = Object.keys(ERROR_LABELS)
    .filter((l) => names.has(l))
    .map((l) => label(names, l));
  return `topk(5, sum by (${by.join(', ')}) (rate(${metricSelector(metric, matchers)}[${range}])) > 0)`;
}

/** The text of a row of errorCauses. */
export function causeText(row: Record<string, unknown>): string {
  const value = (name: string) => String(row[name] ?? '');
  const type = value('error_type');
  const http = value('http_response_status_code') || value('http_status_code');
  const rpc = value('rpc_grpc_status_code') || value('rpc_response_status_code') || value('rpc_status_code');
  const parts = [type !== http && type !== rpc ? type : '', http && `HTTP ${http}`, rpc && `gRPC ${rpc}`].filter(
    Boolean
  );
  return parts.join(', ') || 'No error attribute';
}

/**
 * The span attributes of a row of errorCauses, with their values. For a row without values, the list contains all
 * attributes that the metrics have, with an empty value.
 */
export function causeAttributes(row: Record<string, unknown>, names: Names): Array<[string, string]> {
  const all = Object.entries(ERROR_LABELS)
    .filter(([name]) => names.has(name))
    .map(([name, attribute]): [string, string] => [attribute, String(row[name] ?? '')]);
  const found = all.filter(([, value]) => value);
  return found.length ? found : all;
}
