import { Service } from '../types';
import { label, Names } from './names';

/** The label "job" of a service in Prometheus. A database or a host without spans has only its name in the metrics. */
export const jobOf = (s: Service) =>
  s.kind === 'service' ? [s.namespace, s.name].filter(Boolean).join('/') : (s.identities[0]?.name ?? s.name);

export const LOGS_APP = 'grafana-lokiexplore-app';

/** The labels of the service that exist in Loki. Without the service name, a link to its logs is not possible. */
export function logLabels(names: Names, service: Service): Array<[string, string]> | undefined {
  if (!names.has('service_name')) {
    return undefined;
  }
  // The metrics do not have labels for a host without spans. Its DNS name can contain the namespace.
  const labels =
    service.kind === 'service' ? (service.identities[0]?.labels ?? {}) : { service_namespace: service.namespace };
  const own = Object.entries(labels).filter(([name, value]) => value && names.has(name));
  return [['service_name', service.name], ...own.map(([name, value]): [string, string] => [names.get(name)!, value])];
}

// Logs Drilldown uses the pipe and the comma as separators.
const escape = (value: string) => value.replaceAll('|', '__gfp__').replaceAll(',', '__gfc__');

export function logsDrilldownUrl(
  subUrl: string,
  dataSource: string,
  labels: Array<[string, string]>,
  from: number,
  to: number
) {
  const params = new URLSearchParams({ 'var-ds': dataSource, from: String(from), to: String(to) });
  labels.forEach(([name, value]) => params.append('var-filters', `${name}|=|${escape(value)}`));
  const service = encodeURIComponent(labels[0][1].replace(/[/\\]/g, '-'));
  return `${subUrl}/a/${LOGS_APP}/explore/service/${service}/logs?${params}`;
}

/** The parsers of Logs Drilldown for logs that can be JSON or logfmt. Explore then shows the fields of each line. */
export const PARSED = ' | json | logfmt | drop __error__, __error_details__';

export const logql = (names: Names, labels: Array<[string, string]>) =>
  `{${labels.map(([name, value]) => `${label(names, name)}=${JSON.stringify(value)}`).join(', ')}}`;

/**
 * The logs of all services in a trace, with the same conditions as the link of a span in Explore: the trace ID is in the
 * text of the log or in the field "trace_id". Tempo removes the zeros at the start of a trace ID.
 */
export function traceLogql(names: Names, services: string[], traceId: string): string {
  const regex = services.map((s) => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')).join('|');
  return (
    `{${label(names, 'service_name')}=~${JSON.stringify(regex)}}` +
    ` | label_format log_line_contains_trace_id=\`{{ contains "${traceId}" __line__ }}\`` +
    ` | log_line_contains_trace_id="true" or trace_id="${traceId.padStart(32, '0')}"` +
    PARSED
  );
}

export function exploreUrl(
  subUrl: string,
  source: { uid: string; type: string },
  query: Record<string, unknown>,
  from: number,
  to: number,
  /** The span to open in the view of a trace. */
  spanId?: string
): string {
  const panes = {
    map: {
      datasource: source.uid,
      queries: [{ refId: 'A', datasource: source, ...query }],
      range: { from: String(from), to: String(to) },
      ...(spanId ? { panelsState: { trace: { spanId, expandSpan: true } } } : {}),
    },
  };
  return `${subUrl}/explore?schemaVersion=1&panes=${encodeURIComponent(JSON.stringify(panes))}`;
}

export const TRACES_APP = 'grafana-exploretraces-app';

/**
 * Traces Drilldown filters single spans. It does not have a filter for the caller of a span. For the duration, it opens
 * the comparison of the slow calls with the others.
 */
export function tracesDrilldownUrl(
  subUrl: string,
  dataSource: string,
  service: Service,
  attributes: Map<string, string>,
  metric: 'rate' | 'errors' | 'duration',
  from: number,
  to: number
) {
  const params = new URLSearchParams({
    'var-ds': dataSource,
    from: String(from),
    to: String(to),
    'var-primarySignal': service.rate === null ? 'true' : 'kind=server',
    'var-metric': metric,
    actionView: metric === 'duration' ? 'comparison' : 'traceList',
  });
  const own = Object.entries(service.identities[0]?.labels ?? {}).filter(
    ([name, value]) => value && attributes.has(name)
  );
  [['service_name', service.name], ...own].forEach(([name, value]) =>
    params.append('var-filters', `resource.${attributes.get(name) ?? 'service.name'}|=|${escape(value)}`)
  );
  return `${subUrl}/a/${TRACES_APP}/explore?${params}`;
}
