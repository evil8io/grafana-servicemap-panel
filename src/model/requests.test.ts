import { buildServiceGraph, markStopped, NO_TABLES, Row } from './graph';
import { namesOf } from './names';
import { addMissingConsumers, addRelations, requestQueries, withRequests } from './requests';
import { focusChoices, servicesOfJob } from './scope';

const groupBy = ['cluster', 'service_namespace'];
const row = (client: string, server: string, value: number, more: Row = {}): Row => ({
  client,
  client_service_namespace: 'shop',
  client_cluster: 'eu',
  server,
  server_service_namespace: 'shop',
  server_cluster: 'eu',
  connection_type: '',
  value,
  ...more,
});
const virtual = { server_service_namespace: '', server_cluster: '', connection_type: 'database' };
const user = { client_service_namespace: '', client_cluster: '', connection_type: 'virtual_node' };
// The proxy does not create client spans, so the relation from "proxy" to "api" is missing.
const graph = buildServiceGraph(
  { ...NO_TABLES, total: [row('user', 'proxy', 5, user), row('api', 'orders-db', 9, virtual)] },
  groupBy
);
const named = (g: typeof graph, name: string) => [...g.services.values()].find((s) => s.name === name)!;
const names = namesOf(['service.name', 'service.namespace', 'cluster', 'span.kind', 'status.code']);
const request = (value: number, more: Row = {}): Row => ({
  service_name: 'api',
  service_namespace: 'shop',
  cluster: 'eu',
  value,
  ...more,
});

describe('requests from the span metrics', () => {
  it('asks for the services with spans', () => {
    const queries = requestQueries(graph, 'calls', names, { range: '60s', offset: '5m' })!;
    expect(queries.requests).toBe(
      'sum by ("service.name", "service.namespace", cluster) (rate(calls{"service.name"=~"api|proxy", ' +
        '"span.kind"=~"SPAN_KIND_SERVER|SPAN_KIND_CONSUMER"}[60s] offset 5m)) > 0'
    );
    expect(queries.failedRequests).toContain('"status.code"="STATUS_CODE_ERROR"');
    expect(requestQueries(graph, 'calls', namesOf(['service']), { range: '60s' })).toBeUndefined();
  });

  it('adds the requests of the same group', () => {
    const rows = [request(3), request(1), request(7, { cluster: 'us' })];
    const api = named(withRequests(graph, names, rows, [request(0.5)]), 'api');
    expect(api).toMatchObject({ rate: 4, failed: 0.5, requestSpans: true });
    expect(named(withRequests(graph, names, [], []), 'api').rate).toBeNull();
  });

  it('takes the share of errors of a service with callers from its own spans', () => {
    const total = [row('web', 'api', 10)];
    const called = buildServiceGraph({ ...NO_TABLES, total, failed: [row('web', 'api', 2)] }, groupBy);
    const next = withRequests(called, names, [request(20)], [request(1)]);
    expect(named(next, 'api')).toMatchObject({ rate: 10, failed: 0.5, ownErrors: true });
    expect(next.calls[0].failed).toBe(2);
    // Without spans or without their status, the value of the callers stays.
    expect(named(withRequests(called, names, [], []), 'api').failed).toBe(2);
    const noStatus = namesOf(['service.name', 'service.namespace', 'cluster', 'span.kind']);
    expect(named(withRequests(called, noStatus, [request(20)], []), 'api').failed).toBe(2);
  });
});

describe('addRelations', () => {
  it('adds a missing relation and does not change a known relation', () => {
    const next = addRelations(graph, [row('proxy', 'api', 4)], [row('proxy', 'api', 1)], groupBy);
    const call = next.calls.find((c) => c.target === named(graph, 'api').id)!;
    expect(call).toMatchObject({ source: named(graph, 'proxy').id, rate: 4, failed: 1, fromTraces: true });
    expect(next.services.size).toBe(graph.services.size);
    expect(addRelations(next, [row('proxy', 'api', 9)], [], groupBy)).toBe(next);
  });

  it('adds a service that is not in the service graph metrics', () => {
    const next = addRelations(graph, [row('proxy', 'static', 2)], [], groupBy);
    const added = named(next, 'static');
    expect(added).toMatchObject({ kind: 'service', rate: 2 });
    expect(next.groups.get(added.path[1])!.services).toEqual([
      named(graph, 'proxy').id,
      named(graph, 'api').id,
      added.id,
    ]);
  });
});

describe('addMissingConsumers', () => {
  const messages = { connection_type: 'messaging_system' };
  const build = (total: Row[]) => buildServiceGraph({ ...NO_TABLES, total }, groupBy);
  const broker = row('api', 'nats', 5, { ...virtual, ...messages });
  const earlier = build([broker, row('api', 'worker', 5, messages)]);

  it('adds a consumer that does not receive messages any more', () => {
    const next = addMissingConsumers(build([broker]), earlier);
    expect(named(next, 'worker')).toMatchObject({ rate: 0, average: { rate: 5 } });
    expect(next.groups.get(named(next, 'worker').path[1])!.services).toEqual([
      named(next, 'api').id,
      named(next, 'worker').id,
    ]);
    const stopped = markStopped(next, 300);
    expect([...stopped.services.values()].filter((s) => s.stopped).map((s) => s.name)).toEqual(['worker']);
  });

  it('does not add a consumer that has a replacement', () => {
    const renamed = build([broker, row('api', 'worker-v2', 5, messages)]);
    expect(addMissingConsumers(renamed, earlier)).toBe(renamed);
  });
});

describe('focus', () => {
  it('finds a database by the name of its workload', () => {
    expect(servicesOfJob(graph, 'shop/api').map((s) => s.name)).toEqual(['api']);
    expect(servicesOfJob(graph, 'shop/orders-db').map((s) => s.name)).toEqual(['orders-db']);
    expect(servicesOfJob(graph, 'shop/user')).toEqual([]);
  });

  it('offers all services or one service of each namespace', () => {
    expect(focusChoices(graph, false).map((c) => c.label)).toEqual(['api', 'orders-db', 'proxy', 'user']);
    const api = named(graph, 'api');
    expect(focusChoices(graph, true, api)).toEqual([{ value: api.id, label: 'shop', description: 'eu' }]);
  });
});
