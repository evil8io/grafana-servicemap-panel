import { Filter, Identity } from '../types';
import { Row, Tables } from './graph';
import { label, Names, normal } from './names';
import { both, onSide, parseMatchers, Window } from './promql';
import { metricSelector, serviceLabel } from './spanMetrics';

/**
 * Tempo connects the producer of a message with its consumer. Its relation from the producer to the message broker then
 * contains only the messages that no consumer received. The spans of the producers contain all messages.
 */
export interface Producers {
  /** The metric with the number of spans. */
  metric: string;
  names: Names;
  /** The labels that can contain the name of the broker. The first label with a value counts, as in Tempo. */
  brokerLabels: string[];
  /** The matchers of the panel and the toolbar. Each item is an alternative. */
  matchers: string[];
}

const SYSTEMS = ['messaging_system_name', 'messaging_system'];
const positive = (f: Filter) => f.operator === '=' || f.operator === '=~';
const matcher = (names: Names, name: string, operator: string, value: string) =>
  `${label(names, name)}${operator}${JSON.stringify(value)}`;

/** The broker does not have the labels of a callee, so a filter compares its value with an empty text. */
function acceptsEmpty({ operator, value }: Filter): boolean {
  if (operator === '=' || operator === '!=') {
    return (value === '') === (operator === '=');
  }
  try {
    return new RegExp(`^(?:${value})$`).test('') === (operator === '=~');
  } catch {
    return false;
  }
}

const ofProducer = (names: Names, filters: Filter[]) =>
  filters
    .map((f) => matcher(names, f.label === 'service' ? serviceLabel(names) : f.label, f.operator, f.value))
    .join(', ');

function ofBroker(names: Names, labels: string[], filters: Filter[]): string[] {
  if (!filters.every((f) => f.label === 'service' || acceptsEmpty(f))) {
    return [];
  }
  const own = filters.filter((f) => f.label === 'service');
  return own.length
    ? labels.map((l, i) =>
        [
          ...labels.slice(0, i).map((earlier) => matcher(names, earlier, '=', '')),
          matcher(names, l, '!=', ''),
          ...own.map((f) => matcher(names, l, f.operator, f.value)),
        ].join(', ')
      )
    : [''];
}

/** The filters have the same effect as in the service graph metrics. The result is undefined without producer spans. */
export function producersOf(
  metric: string | undefined,
  names: Names,
  peerAttributes: string[],
  filters: Filter[],
  extra: string
): Producers | undefined {
  const system = SYSTEMS.find((l) => names.has(l));
  if (!metric || !system || !names.has('span_kind')) {
    return undefined;
  }
  const peers = peerAttributes.map(normal).filter((l) => names.has(l) && !l.startsWith('db_'));
  const brokerLabels = [...new Set([...peers, system])];
  const side = (prefix: 'client' | 'server') =>
    parseMatchers(extra)
      .filter((f) => f.label === prefix || f.label.startsWith(`${prefix}_`))
      .map((f) => ({ ...f, label: f.label === prefix ? 'service' : f.label.slice(prefix.length + 1) }));
  const common = parseMatchers(extra).filter((f) => !/^(client|server)(_|$)/.test(f.label));
  const negative = filters.filter((f) => !positive(f));
  const wanted = filters.filter(positive);
  const kind = [matcher(names, 'span_kind', '=', 'SPAN_KIND_PRODUCER'), matcher(names, system, '!=', '')];
  const always = [...kind, ofProducer(names, [...common, ...side('client'), ...negative])].filter(Boolean).join(', ');
  const alternatives = wanted.length ? [ofProducer(names, wanted), ...ofBroker(names, brokerLabels, wanted)] : [''];
  const matchers = both(both([always], alternatives), ofBroker(names, brokerLabels, [...side('server'), ...negative]));
  return matchers.length ? { metric, names, brokerLabels, matchers } : undefined;
}

function sumSpans(p: Producers, matchers: string[], { range, offset }: Window, by: string[] = [], failed = false) {
  const error = failed ? [matcher(p.names, 'status_code', '=', 'STATUS_CODE_ERROR')] : [];
  const series = matchers.map(
    (m) => `rate(${metricSelector(p.metric, [m, ...error])}[${range}]${offset ? ` offset ${offset}` : ''})`
  );
  return `sum${by.length ? ` by (${by.join(', ')})` : ''} (${series.join(' or ')})`;
}

const sideLabels = (groupBy: string[]) => [...new Set(['service_namespace', ...groupBy])];

/** The messages of each producer to each broker. */
export function producerQueries(p: Producers, groupBy: string[], window: Window) {
  const own = [serviceLabel(p.names), ...sideLabels(groupBy).filter((l) => p.names.has(l))];
  const by = [...new Set([...own, ...p.brokerLabels])].map((l) => label(p.names, l));
  return {
    sent: `${sumSpans(p, p.matchers, window, by)} > 0`,
    notSent: `${sumSpans(p, p.matchers, window, by, true)} > 0`,
  };
}

/** The throughput and the errors of a broker, for all producers or for one producer. */
export function brokerQueries(p: Producers, broker: Identity[], producer: Identity[] | undefined, interval: string) {
  const names = onSide(broker, 'server').flatMap((b) =>
    ofBroker(p.names, p.brokerLabels, [{ label: 'service', operator: '=', value: b.name }])
  );
  const callers = producer?.map((i) =>
    [
      matcher(p.names, serviceLabel(p.names), '=', i.name),
      // The span metrics can be without a label of the service graph metrics.
      ...Object.entries(i.labels)
        .filter(([l]) => p.names.has(l))
        .map(([l, value]) => matcher(p.names, l, '=', value)),
    ].join(', ')
  ) ?? [''];
  const matchers = both(both(p.matchers, names), callers);
  const rate = sumSpans(p, matchers, { range: interval });
  const failed = sumSpans(p, matchers, { range: interval }, [], true);
  return { rate, errors: `100 * (${failed} or ${rate} * 0) / ${rate}` };
}

const text = (x: Row[string]) => (x === null || x === undefined ? '' : String(x));

/**
 * The services that only get answers of a broker. The eBPF instrumentation can count such an answer as a message from the
 * broker to its client. The client is then not a broker.
 */
function clientsOfBrokers(relations: Row[]): Set<string> {
  const received = new Map<string, Map<string, number>>();
  relations.forEach((row) => {
    const [client, server] = [text(row.client), text(row.server)];
    if (client !== server) {
      const producers = received.get(server) ?? new Map<string, number>();
      received.set(server, producers.set(client, (producers.get(client) ?? 0) + (Number(row.value) || 0)));
    }
  });
  const isClient = (name: string) =>
    [...received.get(name)!].every(([producer, answers]) =>
      [...(received.get(producer) ?? [])].some(([other, messages]) => other !== name || messages > answers)
    );
  return new Set([...received.keys()].filter(isClient));
}

/**
 * Replaces the relations from the producers to the brokers with the messages of the producer spans. Another relation to the
 * same name stays, for example from a consumer that asks the broker for messages.
 */
export function withProducers(tables: Tables, p: Producers, groupBy: string[], sent: Row[], notSent: Row[]): Tables {
  const labels = sideLabels(groupBy);
  const missing = labels.filter((l) => !p.names.has(l));
  const sideOf = (row: Row, side: string) => [side, ...labels.map((l) => `${side}_${l}`)].map((l) => text(row[l]));
  const services = missing.length
    ? [
        ...new Map(
          tables.total
            .flatMap((row) => [sideOf(row, 'client'), sideOf(row, 'server')])
            .map((s): [string, string[]] => [JSON.stringify(s), s])
        ).values(),
      ]
    : [];
  // Without all labels in the span metrics, the service graph metrics show in which group the producer is.
  const producer = (row: Row): string[] | undefined => {
    const own = [serviceLabel(p.names), ...labels].map((l) => (missing.includes(l) ? undefined : text(row[l])));
    if (!missing.length) {
      return own as string[];
    }
    const found = services.filter((s) => s.every((value, i) => own[i] === undefined || own[i] === value));
    return found.length === 1 ? found[0] : undefined;
  };
  const toRelations = (rows: Row[]) =>
    rows.flatMap((row): Row[] => {
      const client = producer(row);
      const server = p.brokerLabels.map((l) => text(row[l])).find(Boolean);
      return client && server
        ? [
            {
              client: client[0],
              ...Object.fromEntries(labels.map((l, i) => [`client_${l}`, client[i + 1]])),
              server,
              connection_type: 'messaging_system',
              producer_spans: 'true',
              value: row.value,
            },
          ]
        : [];
    });
  const all = toRelations(sent);
  if (!all.length) {
    return tables;
  }
  const clients = clientsOfBrokers(all);
  const isMessage = (row: Row) => !clients.has(text(row.server));
  const relations = all.filter(isMessage);
  const pair = (row: Row) => JSON.stringify([...sideOf(row, 'client'), text(row.server)]);
  const [pairs, answers] = [relations, all.filter((row) => !isMessage(row))].map((rows) => new Set(rows.map(pair)));
  const brokers = new Set(relations.map((row) => text(row.server)));
  const databases = tables.total.filter((row) => row.connection_type === 'database');
  const databasePairs = new Set(databases.map(pair));
  const databaseNames = new Set(databases.map((row) => text(row.server)));
  const withoutSpans = (row: Row) =>
    sideOf(row, 'server')
      .slice(1)
      .every((value) => !value) &&
    ['virtual_node', 'messaging_system'].includes(text(row.connection_type)) &&
    !databasePairs.has(pair(row));
  const isBroker = (row: Row) => brokers.has(text(row.server)) && withoutSpans(row);
  const others = (rows: Row[]) =>
    rows
      .filter((row) => !withoutSpans(row) || !(pairs.has(pair(row)) || answers.has(pair(row))))
      .map((row) => (isBroker(row) ? { ...row, connection_type: 'messaging_system' } : row));
  return {
    total: [...others(tables.total), ...relations],
    failed: [...others(tables.failed), ...toRelations(notSent)],
    serverP95: others(tables.serverP95),
    clientP95: others(tables.clientP95),
    serviceP95: tables.serviceP95,
    // This latency is only from the messages without a consumer.
    calleeP95: tables.calleeP95.filter((row) => !brokers.has(text(row.server)) || databaseNames.has(text(row.server))),
  };
}
