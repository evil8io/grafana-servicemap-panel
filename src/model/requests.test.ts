import { withUsualMessages } from './consumers';
import { buildServiceGraph, compareGraphs, markStopped, NO_TABLES, problemOrigins, Row, withRecent } from './graph';
import { namesOf } from './names';
import { addRelations, requestQueries, withRequests } from './requests';
import { choiceOfTarget, focusChoices, focusTarget, labelsOf, searchesOf, servicesOfJob } from './scope';
import { attributesOf } from './traceql';
import { Focus } from '../types';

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

describe('withUsualMessages', () => {
  const messages = { connection_type: 'messaging_system' };
  const build = (total: Row[]) => buildServiceGraph({ ...NO_TABLES, total }, groupBy);
  const broker = row('api', 'nats', 5, { ...virtual, ...messages });
  const now = build([broker]);
  const STEP = 10;
  const series = (server: string, values: number[]) => {
    const { value, ...labels } = row('api', server, 0, messages);
    return { labels: labels as Record<string, string>, times: values.map((_, i) => i * STEP), values };
  };
  const stopped = (graph: typeof now, ...list: Array<ReturnType<typeof series>>) =>
    [...markStopped(withUsualMessages(graph, list, groupBy, STEP), 300).services.values()]
      .filter((s) => s.stopped)
      .map((s) => s.name);

  it('finds a consumer that stopped before the time range', () => {
    const next = withUsualMessages(now, [series('worker', [0, 4, 6, 0, 0])], groupBy, STEP);
    expect(next.calls.find((c) => c.messages)).toMatchObject({ rate: 0, usual: { rate: 5, last: 20 } });
    expect(next.groups.get(named(next, 'worker').path[1])!.services).toEqual([
      named(next, 'api').id,
      named(next, 'worker').id,
    ]);
    expect(stopped(now, series('worker', [0, 4, 6, 0, 0]))).toEqual(['worker']);
    const marked = markStopped(compareGraphs(next, now, 300), 300);
    expect(named(marked, 'worker').change?.isNew).toBe(false);
    const limits = { warning: 1, critical: 5, slow: 1.5, verySlow: 3 };
    expect(problemOrigins(marked, limits).map((o) => [o.service.name, o.kind])).toEqual([['worker', 'traffic']]);
  });

  it('uses the usual rate when the average is low', () => {
    const recent = build([broker]);
    const average = withRecent(build([broker, row('api', 'worker', 0.01, messages)]), recent);
    expect(stopped(average)).toEqual([]);
    expect(stopped(average, series('worker', [4, 4, 0, 0, 0]))).toEqual(['worker']);
  });

  it('ignores messages that were without a namespace for a short time', () => {
    const incomplete = (values: number[]) => {
      const { labels, ...rest } = series('worker', values);
      return { ...rest, labels: { ...labels, server_service_namespace: '' } };
    };
    const active = build([broker, row('api', 'worker', 5, messages)]);
    expect(stopped(active, series('worker', [5, 5, 5, 5]), incomplete([0, 1, 0, 0]))).toEqual([]);
    expect(stopped(now, series('worker', [5, 5, 0, 0]), incomplete([0, 1, 0, 0]))).toEqual(['worker']);
    // A consumer of another producer is another service.
    const blog = { client_service_namespace: 'blog', server_service_namespace: 'blog' };
    const other = build([broker, row('posts', 'worker', 5, { ...messages, ...blog })]);
    const posts = series('worker', [5, 5, 5, 5]);
    const another = { ...posts, labels: { ...posts.labels, client: 'posts', ...blog } };
    expect(stopped(other, incomplete([5, 5, 0, 0]), another)).toEqual(['worker']);
  });

  it('does not mark a consumer with a replacement', () => {
    const renamed = build([broker, row('api', 'worker-v2', 5, messages)]);
    expect(stopped(renamed, series('worker', [4, 4, 0, 0]), series('worker-v2', [0, 0, 4, 4]))).toEqual([]);
    // A consumer that was there before is not a replacement.
    expect(stopped(renamed, series('worker', [4, 4, 0, 0]), series('worker-v2', [4, 4, 4, 4]))).toEqual(['worker']);
  });
});

describe('focus', () => {
  it('finds a database by the name of its workload', () => {
    expect(servicesOfJob(graph, 'shop/api').map((s) => s.name)).toEqual(['api']);
    expect(servicesOfJob(graph, 'shop/orders-db').map((s) => s.name)).toEqual(['orders-db']);
    expect(servicesOfJob(graph, 'shop/user')).toEqual([]);
  });

  const listOf = (g: typeof graph) => focusChoices(g).map((c) => [c.groupLabel, c.label, c.description]);

  it('offers the groups of each label and then the services', () => {
    expect(listOf(graph).slice(0, 2)).toEqual([
      ['cluster', 'eu', ''],
      ['service_namespace', 'shop', 'eu'],
    ]);
    expect(
      focusChoices(graph)
        .filter((c) => !c.groupLabel)
        .map((c) => c.label)
    ).toEqual(['api', 'orders-db', 'proxy', 'user']);
  });

  it('finds the services of each choice, and the choice of each focus', () => {
    focusChoices(graph).forEach((choice) => {
      const focus = { ...JSON.parse(choice.value), steps: 0 };
      const target = focusTarget(graph, focus);
      expect(target.ids.length).toBeGreaterThan(0);
      expect(choiceOfTarget(graph, focus, target)).toBe(choice.value);
    });
    const api = named(graph, 'api');
    const eu = focusTarget(graph, { group: ['eu'], steps: 0 });
    expect(eu.ids).toContain(api.id);
    const shop = focusTarget(graph, { group: ['eu', 'shop'], steps: 0 });
    expect(labelsOf(graph, shop.group!)).toEqual({ cluster: 'eu', service_namespace: 'shop' });
    expect(focusTarget(graph, { group: ['us'], steps: 0 }).ids).toEqual([]);
  });

  it('selects the group for a focus on the namespace of a service', () => {
    const focus = { id: named(graph, 'api').id, namespace: true, steps: 0 };
    expect(choiceOfTarget(graph, focus, focusTarget(graph, focus))).toBe(
      '{"group":["eu","shop"],"groupLabel":"service_namespace"}'
    );
  });

  it('finds a group when another label has the same value', () => {
    const team = { client_cluster: '', server_cluster: 'shop', client_service_namespace: 'shop' };
    const same = buildServiceGraph(
      { ...NO_TABLES, total: [row('web', 'api', 5, team), row('web', 'cart', 5)] },
      groupBy
    );
    const list = focusChoices(same).filter((c) => c.label === 'shop' && !c.description);
    expect(list.map((c) => c.groupLabel)).toEqual(['cluster', 'service_namespace']);
    const names = list.map((c) =>
      focusTarget(same, { ...JSON.parse(c.value), steps: 0 }).ids.map((id) => same.services.get(id)!.name)
    );
    expect(names).toEqual([['api'], ['web']]);
  });

  it('searches the traces of all services in the focus', () => {
    const attributes = attributesOf(['cluster']);
    const us = { client_cluster: 'us', server_cluster: 'us' };
    const two = buildServiceGraph(
      {
        ...NO_TABLES,
        total: [row('web', 'api', 5), row('web', 'api', 5, us), row('api', 'redis.shop.svc', 9, virtual)],
      },
      groupBy
    );
    const searches = (focus: Partial<Focus>) => {
      const complete = { steps: 0, ...focus };
      return searchesOf(two, complete, focusTarget(two, complete), ['db.name'], attributes);
    };
    expect(searches({ job: 'shop/api' })[0]).not.toContain('cluster');
    expect(searches({ id: named(two, 'api').id })[0]).toContain('resource.cluster = "eu"');
    // The database does not send spans, so its callers show its traces.
    expect(searches({ group: ['eu'], groupLabel: 'cluster' })[2]).toContain('span.db.name = "redis.shop.svc"');
    expect(searches({ group: ['asia'], groupLabel: 'cluster' })).toEqual([]);
  });

  it('offers a namespace that is not a group', () => {
    const flat = buildServiceGraph({ ...NO_TABLES, total: [row('web', 'api', 5)] }, []);
    const [choice] = focusChoices(flat);
    expect(choice).toMatchObject({ label: 'shop', groupLabel: 'service_namespace' });
    const focus = { ...JSON.parse(choice.value), steps: 0 };
    expect(focusTarget(flat, focus).ids).toContain(named(flat, 'api').id);
  });
});
