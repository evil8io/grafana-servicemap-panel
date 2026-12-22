import { brokerQueries, producerQueries, producersOf, withProducers } from './brokers';
import { buildServiceGraph, NO_TABLES, Row } from './graph';
import { namesOf } from './names';

const LABELS = ['service.name', 'service.namespace', 'cluster', 'span.kind', 'status.code', 'messaging.system'];
const producers = (labels = LABELS, filters: Parameters<typeof producersOf>[3] = [], extra = '') =>
  producersOf('calls', namesOf(labels), ['peer.service', 'db.system'], filters, extra);
const PRODUCER = '"span.kind"="SPAN_KIND_PRODUCER", "messaging.system"!=""';

describe('producersOf', () => {
  it('needs the messaging system and the span kind in the span metrics', () => {
    expect(producers(LABELS.filter((l) => l !== 'messaging.system'))).toBeUndefined();
    expect(producers(LABELS.filter((l) => l !== 'span.kind'))).toBeUndefined();
    expect(producersOf(undefined, namesOf(LABELS), [], [], '')).toBeUndefined();
    expect(producers()!.matchers).toEqual([PRODUCER]);
  });

  it('uses the peer attributes in their order for the name of the broker', () => {
    expect(producers([...LABELS, 'peer.service', 'db.system'])!.brokerLabels).toEqual([
      'peer_service',
      'messaging_system',
    ]);
  });

  it('applies a filter to the producer or the broker', () => {
    const name = { label: 'service', operator: '=' as const, value: 'kafka' };
    expect(producers(LABELS, [name])!.matchers).toEqual([
      `${PRODUCER}, "service.name"="kafka"`,
      `${PRODUCER}, "messaging.system"!="", "messaging.system"="kafka"`,
    ]);
    // A broker does not have a cluster, so only the producer can match.
    expect(producers(LABELS, [{ label: 'cluster', operator: '=~', value: 'eu|us' }])!.matchers).toEqual([
      `${PRODUCER}, cluster=~"eu|us"`,
    ]);
  });

  it('applies a negative filter to the producer and the broker', () => {
    expect(producers(LABELS, [{ label: 'service', operator: '!=', value: 'kafka' }])!.matchers).toEqual([
      `${PRODUCER}, "service.name"!="kafka", "messaging.system"!="", "messaging.system"!="kafka"`,
    ]);
  });

  it('applies the query filter of the panel options', () => {
    expect(producers(LABELS, [], 'client_cluster=~"eu"')!.matchers).toEqual([`${PRODUCER}, cluster=~"eu"`]);
    expect(producers(LABELS, [], 'server_cluster=~"eu|"')!.matchers).toEqual([PRODUCER]);
    expect(producers(LABELS, [], 'server_cluster="eu"')).toBeUndefined();
  });
});

it('builds the queries of the map and the side panel', () => {
  const p = producers()!;
  expect(producerQueries(p, ['cluster'], { range: '60s', offset: '5m' }).sent).toBe(
    `sum by ("service.name", "service.namespace", cluster, "messaging.system") (rate(calls{${PRODUCER}}[60s] offset 5m)) > 0`
  );
  const kafka = [{ name: 'kafka', labels: {} }];
  const web = [{ name: 'web', labels: { service_namespace: 'shop', zone: 'a' } }];
  expect(brokerQueries(p, kafka, web, '5m').rate).toBe(
    `sum (rate(calls{${PRODUCER}, "messaging.system"!="", "messaging.system"="kafka", ` +
      '"service.name"="web", "service.namespace"="shop"}[5m]))'
  );
});

describe('withProducers', () => {
  const groupBy = ['cluster', 'service_namespace'];
  const row = (client: string, server: string, type: string, value: number, more: Row = {}): Row => ({
    client,
    client_service_namespace: 'shop',
    client_cluster: 'eu',
    server,
    connection_type: type,
    value,
    ...more,
  });
  const consumer = { server_service_namespace: 'shop', server_cluster: 'eu' };
  const span = (value: number, more: Row = {}): Row => ({
    service_name: 'orders',
    service_namespace: 'shop',
    cluster: 'eu',
    messaging_system: 'kafka',
    value,
    ...more,
  });
  const graphOf = (total: Row[], sent: Row[], notSent: Row[] = [], labels = LABELS) =>
    buildServiceGraph(
      withProducers({ ...NO_TABLES, total, failed: total }, producers(labels)!, groupBy, sent, notSent),
      groupBy
    );
  const services = (graph: ReturnType<typeof graphOf>) =>
    Object.fromEntries([...graph.services.values()].map((s) => [s.name, s]));

  it('replaces the messages without a consumer with all messages of the producer', () => {
    const total = [row('orders', 'mail', 'messaging_system', 9, consumer), row('orders', 'kafka', 'virtual_node', 1)];
    const { kafka, orders, mail } = services(graphOf(total, [span(10)], [span(0.2)]));
    expect(kafka).toMatchObject({ kind: 'broker', rate: 10, failed: 0.2, p95: null, producerSpans: true });
    expect(mail).toMatchObject({ kind: 'service', rate: 9 });
    // The messages to the consumer are the messages to the broker.
    expect(orders.out).toBe(10);
  });

  it('adds a broker that is not in the service graph metrics', () => {
    const { kafka } = services(graphOf([row('orders', 'mail', 'messaging_system', 9, consumer)], [span(9)]));
    expect(kafka).toMatchObject({ kind: 'broker', rate: 9, failed: 0 });
  });

  it('keeps the relation of a consumer that asks the broker for messages', () => {
    const graph = graphOf([row('mail', 'kafka', 'virtual_node', 2)], [span(10)]);
    expect(graph.calls.map((c) => c.rate)).toEqual([2, 10]);
    expect([...graph.services.values()].filter((s) => s.name === 'kafka')).toHaveLength(1);
  });

  it('does not show the client of a broker as a broker because of the answers of the broker', () => {
    const named = (service_name: string, server: string, value: number) =>
      span(value, { service_name, peer_service: server });
    const labels = [...LABELS, 'peer.service'];
    const http = row('web', 'orders', '', 50, consumer);
    const falseRows = [row('kafka', 'orders', 'virtual_node', 1), row('kafka', 'exporter', 'virtual_node', 2)];
    const answers = [named('kafka', 'orders', 1), named('kafka', 'exporter', 2)];
    const load = (...sent: Row[]) => graphOf([http, ...falseRows], [...sent, ...answers], answers, labels);
    for (const sent of [
      [named('orders', 'kafka', 9), named('kafka', 'kafka', 5)],
      [named('orders', 'kafka', 0.5), named('mail', 'kafka', 0.1)],
    ]) {
      const graph = load(...sent);
      const { orders, exporter } = services(graph);
      expect(orders).toMatchObject({ kind: 'service', rate: 50, failed: 50 });
      const brokers = [...graph.services.values()].filter((s) => s.producerSpans);
      expect(brokers.map((s) => s.name)).toEqual(['kafka']);
      expect(exporter).toBeUndefined();
    }
    // A broker that sends messages to another broker does not get messages from it.
    const bridge = [named('orders', 'local', 9), named('local', 'central', 9), named('web', 'central', 1)];
    expect(graphOf([http], bridge, [], labels).calls.map((c) => c.rate)).toEqual([50, 9, 9, 1]);
  });

  it('does not change a database with the same name', () => {
    const graph = graphOf([row('orders', 'redis', 'database', 5)], [span(3, { messaging_system: 'redis' })]);
    expect([...graph.services.values()].filter((s) => s.name === 'redis').map((s) => [s.kind, s.rate])).toEqual([
      ['database', 5],
      ['broker', 3],
    ]);
  });

  it('finds the group of the producer when the span metrics do not have the label', () => {
    const labels = LABELS.filter((l) => l !== 'cluster');
    const own = span(9, { cluster: undefined });
    const eu = row('orders', 'mail', 'messaging_system', 9, consumer);
    expect(services(graphOf([eu], [own], [], labels)).kafka.rate).toBe(9);
    // The same service is in two clusters, so the cluster of the messages is not known.
    const us = { ...eu, client_cluster: 'us' };
    expect(services(graphOf([eu, us], [own], [], labels)).kafka).toBeUndefined();
  });
});
