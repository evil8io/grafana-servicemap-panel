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

const ERROR_LABELS = [
  'error_type',
  'http_response_status_code',
  'http_status_code',
  'rpc_grpc_status_code',
  'rpc_response_status_code',
  'rpc_status_code',
];

/** A metric name with dots goes inside the braces. */
export const metricSelector = (metric: string, matchers: string[]) =>
  inPromql(metric) === metric ? `${metric}{${matchers.join(', ')}}` : `{${[inPromql(metric), ...matchers].join(', ')}}`;

/** The matchers for the incoming requests of a service. */
function incoming(names: Names, service: string, labels: Record<string, string>): string[] {
  const escape = (v: string) => v.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  return [
    // Tempo has the name of the service in the label "service".
    `${label(names, names.has('service_name') ? 'service_name' : 'service')}=${JSON.stringify(service)}`,
    // Some series can be without the label, so the matcher also accepts an empty value.
    ...Object.entries(labels)
      .filter(([name, value]) => value && names.has(name))
      .map(([name, value]) => `${label(names, name)}=~${JSON.stringify(`|${escape(value)}`)}`),
    `${label(names, 'span_kind')}=~"SPAN_KIND_SERVER|SPAN_KIND_CONSUMER"`,
  ];
}

const failed = (names: Names) => `${label(names, 'status_code')}="STATUS_CODE_ERROR"`;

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
  const by = ERROR_LABELS.filter((l) => names.has(l)).map((l) => label(names, l));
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
