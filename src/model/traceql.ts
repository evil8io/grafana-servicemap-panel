import { Service } from '../types';
import { COMPARED_VALUES } from './compare';
import { Exception, VARIABLE_TEXT } from './exceptions';
import { measuredByCallers, relationMeasuredByCaller, SpansOfCall } from './graph';
import { onSide } from './promql';

const quote = (value: string) => JSON.stringify(value);

/** The resource attribute of each label. The metrics contain "k8s_cluster_name", the traces contain "k8s.cluster.name". */
export type Attributes = Map<string, string>;
export const attributesOf = (tags: string[]): Attributes =>
  new Map(tags.map((tag) => [tag.replace(/[^a-zA-Z0-9_]/g, '_'), tag]));

// A name with a special character needs quotes.
const resource = (tag: string) => (/^[\w.]+$/.test(tag) ? `resource.${tag}` : `resource.${quote(tag)}`);

function own(s: Service, attributes: Attributes, namespace = false): string[] {
  const labels = Object.entries(s.identities[0]?.labels ?? {}).filter(
    ([name, value]) => value && name !== 'service_namespace'
  );
  return [
    ...(namespace ? [] : [`resource.service.name = ${quote(s.name)}`]),
    ...(s.namespace ? [`resource.service.namespace = ${quote(s.namespace)}`] : []),
    ...labels.flatMap(([name, value]) =>
      attributes.has(name) ? [`${resource(attributes.get(name)!)} = ${quote(value)}`] : []
    ),
  ];
}

/** Without this hint, Tempo returns the first traces that it finds, which are often not the latest. */
export const latest = (query: string) => `${query} with (most_recent=true)`;

/** The size of the buffer in the parser of Tempo. */
const BUFFER = 1024;

/**
 * Tempo can return a parse error, or ignore a part of the query, when an attribute or a duration crosses the end of the
 * buffer: https://github.com/grafana/tempo/issues/4321. Spaces before it move it to the next buffer.
 */
export function withoutSplitNames(query: string): string {
  let result = '';
  for (const [part] of query.matchAll(/\s+|(?:"(?:[^"\\]|\\.)*"|\S)+/g)) {
    const free = BUFFER - (result.length % BUFFER);
    result += /^[\s"]/.test(part) || part.length < free ? part : ' '.repeat(free) + part;
  }
  return result;
}

const spans = (conditions: string[]) => `{ ${conditions.filter(Boolean).join(' && ')} }`;
const CALLER = '(kind = client || kind = producer)';
const CALLEE = '(kind = server || kind = consumer)';
/** A proxy without client spans calls the next service from its server span. */
const PROXY = '(kind != client && kind != producer)';
const ERROR = 'status = error';
const duration = (seconds?: number) =>
  seconds === undefined ? '' : `duration > ${Math.max(1, Math.round(seconds * 1e6))}us`;
// A caller without spans does not have a span, so the span of the callee is the root of the trace.
const ROOT = 'nestedSetParent < 0';

/**
 * Tempo names a database without a host name by the address and the port of the connection. Other spans to the same
 * address have a host name, and belong to another service on the map.
 */
function address(name: string): string[] {
  const [, host, port] = /^(.*[.:].*):(\d+)$/.exec(name) ?? [];
  return host
    ? [
        `(span.network.peer.address = ${quote(host)} && (span.network.peer.port = ${port} || span.network.peer.port = ${quote(port)}) && ` +
          'span.server.address = nil && span.peer.service = nil)',
      ]
    : [];
}

const peer = (target: Service, peerAttributes: string[]) => {
  const names = [...new Set(onSide(target.identities, 'server').map((i) => i.name))];
  const system = target.kind === 'broker' ? ['messaging.system'] : [];
  const list = [...new Set([...peerAttributes, ...system])].flatMap((a) => names.map((n) => `span.${a} = ${quote(n)}`));
  const addresses = target.kind === 'database' || target.calledAsDatabase ? names.flatMap(address) : [];
  return list.length || addresses.length ? `(${[...list, ...addresses].join(' || ')})` : '';
};

/** A message broker or a database can also send spans, for example from eBPF. The metrics then contain its labels. */
const sendsSpans = (s: Service) =>
  s.kind === 'service' || s.identities.some((i) => Object.values(i.labels).some(Boolean));
/** The consumers of a broker start a trace of their own when the producer did not send its trace ID. */
const hasLooseCallees = (s: Service) => s.identities.some((i) => i.side === 'client');

/** The TraceQL query for the calls from one service to another service. */
export function relationQuery(
  source: Service,
  target: Service,
  errors: boolean,
  peerAttributes: string[],
  attributes: Attributes,
  slower?: number,
  call: SpansOfCall = {}
): string {
  const error = errors ? ERROR : duration(slower);
  const root = spans([...own(target, attributes), CALLEE, ROOT, error]);
  if (!sendsSpans(source)) {
    return root;
  }
  if (relationMeasuredByCaller(source, target, call)) {
    return spans([...own(source, attributes), CALLER, peer(target, peerAttributes), error]);
  }
  const relation = (caller: string, callee: string) =>
    `${spans([...own(source, attributes), call.fromTraces ? PROXY : CALLER, caller])} &> ${spans([...own(target, attributes), CALLEE, callee])}`;
  // The caller and the callee can report an error independently, for example for a timeout.
  const calls = errors ? `(${relation(ERROR, '')}) || (${relation('', ERROR)})` : relation('', duration(slower));
  return hasLooseCallees(source) ? `(${calls}) || ${root}` : calls;
}

/**
 * The searches for the traces of a service. The incoming and the outgoing calls have their own search, because a service
 * can have many more outgoing calls. Callers without spans do not have a search.
 */
export const anySpan = (s: Service, namespace: boolean, peerAttributes: string[], attributes: Attributes) =>
  !measuredByCallers(s) || namespace
    ? [CALLEE, CALLER].map((kind) => spans([...own(s, attributes, namespace), kind]))
    : s.kind === 'client'
      ? []
      : [serviceQuery(s, false, peerAttributes, attributes)];

/**
 * The searches for the traces of a group. Without the attribute of one of its labels, a search would find the traces of
 * other groups, so there is no search.
 */
export function anySpanInGroup(labels: Record<string, string>, attributes: Attributes): string[] {
  const names = new Map([...attributes, ['service_namespace', 'service.namespace']]);
  const own = Object.entries(labels);
  return own.every(([label]) => names.has(label))
    ? [CALLEE, CALLER].map((kind) => spans([...own.map(([l, v]) => `${resource(names.get(l)!)} = ${quote(v)}`), kind]))
    : [];
}

/** With more hosts, the query is too long. */
const MAX_HOSTS = 10;

/** The search for the calls to the services that are not in the traces of their callers, for example databases. */
export function callsToHosts(services: Service[], peerAttributes: string[]): string[] {
  const hosts = services
    .filter((s) => measuredByCallers(s) && s.kind !== 'client')
    .map((s) => peer(s, peerAttributes))
    .filter(Boolean)
    // The order of the services can change with each refresh. The same services must not start a new search.
    .sort()
    .slice(0, MAX_HOSTS);
  return hosts.length ? [spans([CALLER, `(${hosts.join(' || ')})`])] : [];
}

/** Tempo returns an error for a query with more attributes in "by". */
const MAX_GROUP_BY = 5;

/**
 * The hosts without spans in the traces that the search finds. It reads all traces, because the latest traces do not
 * contain a rare host.
 */
export function hostsInTraces(search: string, peerAttributes: string[]): string[] {
  const names = peerAttributes.map((a) => `span.${a}`);
  const parts = Array.from({ length: Math.ceil(names.length / MAX_GROUP_BY) }, (_, i) =>
    names.slice(i * MAX_GROUP_BY, (i + 1) * MAX_GROUP_BY)
  );
  return parts.map((part) => {
    const named = part.map((a) => `${a} != nil`).join(' || ');
    return `${search} && { (kind = client || kind = producer) && (${named}) } | rate() by (${part.join(', ')})`;
  });
}

export function serviceQuery(
  s: Service,
  errors: boolean,
  peerAttributes: string[],
  attributes: Attributes,
  slower?: number
): string {
  const error = errors ? ERROR : duration(slower);
  if (!measuredByCallers(s)) {
    return spans([...own(s, attributes), s.rate === null ? CALLER : CALLEE, error]);
  }
  return s.kind === 'client' ? spans([CALLEE, ROOT, error]) : spans([CALLER, peer(s, peerAttributes), error]);
}

/**
 * The relations without a client span of a service, as a rate for each caller or callee. The first query returns the
 * callees and the second query returns the callers.
 */
export function proxyQueries(s: Service, labels: string[], attributes: Attributes) {
  const other = `resource.service.name != ${quote(s.name)}`;
  const by = ['service_name', ...labels]
    .flatMap((l) => (attributes.has(l) ? [resource(attributes.get(l)!)] : []))
    .join(', ');
  const rate = ` | rate() by (${by}, status)`;
  return {
    callees: `${spans([...own(s, attributes), PROXY])} > ${spans([other, CALLEE])}${rate}`,
    callers: `${spans([...own(s, attributes), CALLEE])} < ${spans([other, PROXY])}${rate}`,
  };
}

const OPERATION =
  ' | select(name, status, span.db.query.summary, span.db.query.text, span.db.statement, span.http.request.method, span.http.route)';

/** Compares the attributes of the calls that take longer than the limit with the attributes of the other calls. */
const compare = (seconds: number) => ` | compare({ ${duration(seconds)} }, ${COMPARED_VALUES})`;

/** The calls to a service that take longer than the limit, with the facts about the operation. */
export const slowCalls = (s: Service, seconds: number, peerAttributes: string[], attributes: Attributes) =>
  s.kind === 'client' ? '' : serviceQuery(s, false, peerAttributes, attributes, seconds) + OPERATION;
export const compareCalls = (s: Service, seconds: number, peerAttributes: string[], attributes: Attributes) =>
  s.kind === 'client' ? '' : serviceQuery(s, false, peerAttributes, attributes) + compare(seconds);

type Rest = [peerAttributes: string[], attributes: Attributes, call?: SpansOfCall];
export const slowRelation = (source: Service, target: Service, seconds: number, ...more: Rest) =>
  calleeSpans(source, target, seconds, ...more) + OPERATION;
export const compareRelation = (source: Service, target: Service, seconds: number, ...more: Rest) =>
  calleeSpans(source, target, undefined, ...more) + compare(seconds);

/** The calls of a relation as one span for each call. A callee without spans has the span of the caller. */
function calleeSpans(
  source: Service,
  target: Service,
  seconds: number | undefined,
  peerAttributes: string[],
  attributes: Attributes,
  call: SpansOfCall = {}
): string {
  if (!sendsSpans(source) || relationMeasuredByCaller(source, target, call)) {
    return relationQuery(source, target, false, peerAttributes, attributes, seconds, call);
  }
  // This operator returns only the spans of the callee.
  const calls = `${spans([...own(source, attributes), call.fromTraces ? PROXY : CALLER])} > ${spans([...own(target, attributes), CALLEE, duration(seconds)])}`;
  const root = spans([...own(target, attributes), CALLEE, ROOT, duration(seconds)]);
  return hasLooseCallees(source) ? `((${calls}) || ${root})` : calls;
}

// Not every SDK records an exception. A span can have only a status message, for example for a timeout.
const FAILURE = '(event:name = "exception" || (status = error && statusMessage != ""))';
const FIELDS =
  ' | select(event.exception.type, event.exception.message, event.exception.stacktrace, statusMessage, span.error.type)';

/** The calls to a service without spans of its own, for example a database. */
const calls = (s: Service, peerAttributes: string[]) => {
  const target = s.kind === 'client' ? '' : peer(s, peerAttributes);
  return target ? [CALLER, target] : undefined;
};

/** The spans of a service with an exception or a status message. A database has only the spans of its callers. */
export function serviceExceptions(s: Service, peerAttributes: string[], attributes: Attributes): string {
  const conditions = measuredByCallers(s) ? calls(s, peerAttributes) : own(s, attributes);
  return conditions ? spans([...conditions, FAILURE]) + FIELDS : '';
}

/** The exceptions and status messages of the callee during the calls of the caller. A callee without spans has only the span of the caller. */
export function relationExceptions(
  source: Service,
  target: Service,
  peerAttributes: string[],
  attributes: Attributes,
  call: SpansOfCall = {}
): string {
  if (relationMeasuredByCaller(source, target, call)) {
    return sendsSpans(source)
      ? spans([...own(source, attributes), CALLER, peer(target, peerAttributes), FAILURE]) + FIELDS
      : '';
  }
  const callee = own(target, attributes);
  const root = spans([...callee, CALLEE, ROOT]);
  const roots = `${spans([...callee, CALLEE, ROOT, FAILURE])} || (${root} >> ${spans([...callee, FAILURE])})`;
  if (!sendsSpans(source)) {
    return `(${roots})${FIELDS}`;
  }
  const caller = spans([...own(source, attributes), call.fromTraces ? PROXY : CALLER]);
  const calls = `(${caller} > ${spans([...callee, CALLEE, FAILURE])}) || (${caller} > ${spans([...callee, CALLEE])} >> ${spans([...callee, FAILURE])})`;
  return `(${hasLooseCallees(source) ? `${calls} || ${roots}` : calls})${FIELDS}`;
}

/**
 * The failed requests to a service with these span attributes. A status code can be a number or a text in the traces. An
 * empty value means that the span does not have the attribute.
 */
export const causeQuery = (s: Service, values: Array<[string, string]>, attributes: Attributes) =>
  spans([
    ...own(s, attributes),
    CALLEE,
    ERROR,
    ...values.map(([name, value]) =>
      /^\d+$/.test(value)
        ? `(span.${name} = ${value} || span.${name} = ${quote(value)})`
        : `span.${name} = ${value ? quote(value) : 'nil'}`
    ),
  ]);

/** The traces with the same exception of a service. The numbers and IDs in the message can differ. */
export function exceptionQuery(
  s: Service,
  exception: Pick<Exception, 'type' | 'message' | 'status'>,
  peerAttributes: string[],
  attributes: Attributes
): string {
  const start = exception.message.slice(0, 200);
  const regex = start
    .split(VARIABLE_TEXT)
    .map((part) => part.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'))
    .join('.*');
  const text = exception.status ? 'statusMessage' : 'event.exception.message';
  return spans([
    ...(measuredByCallers(s) ? (calls(s, peerAttributes) ?? []) : own(s, attributes)),
    exception.status ? ERROR : exception.type ? `event.exception.type = ${quote(exception.type)}` : '',
    start ? `${text} =~ ${quote(`(?s)${regex}${start === exception.message ? '' : '.*'}`)}` : '',
  ]);
}
