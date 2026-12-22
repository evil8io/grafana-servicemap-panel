import { withUsualMessages } from './consumers';
import {
  buildServiceGraph,
  buildVisibleGraph,
  comparedCallers,
  compareGraphs,
  errorShare,
  markStopped,
  NO_TABLES,
  problemOrigins,
  Row,
  withRecent,
} from './graph';
import { hostsOfJobs } from './hosts';
import { graphSelectors } from '../data/useDetails';
import { namesOf } from './names';
import { addRelations, requestQueries, withRequests } from './requests';
import { choiceOfTarget, focusChoices, focusTarget, labelsOf, searchesOf, servicesOfJob } from './scope';
import { attributesOf, relationExceptions, relationQuery, slowRelation } from './traceql';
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

describe('calls without a span of the callee', () => {
  const [web, viaAttribute] = ['page', 'web'].map((name) => ({
    ...row(name, 'api', 1, { server_service_namespace: '', server_cluster: '', connection_type: 'virtual_node' }),
  }));
  const linked = [row('gateway', 'api', 10), row('web', 'api', 10)];
  const peers = [hostsOfJobs([{ job: 'shop/api' }], [])];
  const latency = (value: number, ...rows: Row[]) => rows.map((x) => ({ ...x, value }));
  const build = (total: Row[], reference = total) =>
    buildServiceGraph(
      {
        ...NO_TABLES,
        total,
        clientP95: latency(0.5, web, viaAttribute),
        serverP95: [...latency(0, web, viaAttribute), ...latency(0.2, ...linked)],
        serviceP95: latency(0.2, ...total),
      },
      groupBy,
      peers,
      reference
    );
  const callOf = (g: typeof graph, source: string) => g.calls.find((c) => c.source === named(g, source).id)!;

  it('uses the spans of the caller', () => {
    const found = build([...linked, web]);
    const call = callOf(found, 'page');
    expect(call).toMatchObject({ onlyCaller: true, p95: 0.5 });
    expect(callOf(found, 'gateway')).toMatchObject({ p95: 0.2 });
    expect(callOf(found, 'gateway').onlyCaller).toBeUndefined();
    const [page, api] = [named(found, 'page'), named(found, 'api')];
    expect(api).toMatchObject({ kind: 'service', p95: 0.2 });
    const attributes = attributesOf([]);
    const calls = 'resource.service.name = "page"';
    for (const query of [
      relationQuery(page, api, false, ['peer.service'], attributes, undefined, call),
      relationQuery(page, api, true, ['peer.service'], attributes, undefined, call),
      relationExceptions(page, api, ['peer.service'], attributes, call),
      slowRelation(page, api, 1, ['peer.service'], attributes, call),
    ]) {
      expect(query).toContain(calls);
      expect(query).toContain('span.peer.service = "api"');
      expect(query).not.toContain('resource.service.name = "api"');
    }
  });

  it('uses the spans of the callee when it has a span for a part of the calls, in each period', () => {
    const all = [...linked, viaAttribute];
    expect(callOf(build(all), 'web')).toMatchObject({ p95: 0.2 });
    expect(callOf(build(all), 'web').onlyCaller).toBeUndefined();
    expect(callOf(build([viaAttribute], all), 'web').onlyCaller).toBeUndefined();
  });

  it('does not have a latency for a service without a span', () => {
    const out = row('api', 'stock', 1);
    expect(named(build([web, out]), 'api')).toMatchObject({ kind: 'service', rate: 1, p95: null });
  });

  it('uses the spans of a consumer that a broker without spans calls', () => {
    const consumer = row('queue', 'api', 1, { ...user, connection_type: 'virtual_node' });
    const mark = (first: Row) => build([first, row('api', 'stock', 1)]).calls[0].onlyCaller;
    expect(mark(consumer)).toBeUndefined();
    expect(mark({ ...web, virtual_node: 'server' })).toBe(true);
    expect(mark({ ...web, virtual_node: 'client' })).toBeUndefined();
  });
});

describe('a database that sends its own traces', () => {
  // The database also starts a call, so it counts as a service with spans.
  const total = [row('api', 'orders', 10, virtual), row('orders', 'backup', 0.01)];
  const failed = [row('api', 'orders', 2, virtual), row('api', 'orders', 2)];
  const own = [request(10, { service_name: 'orders' })];
  const orders = [hostsOfJobs([{ job: 'shop/orders' }], [])];
  const errorsOf = (more: Row[] = []) => {
    const [one, two] = [[...total, ...more], [...more, ...total].reverse()].map((rows) => {
      const called = buildServiceGraph({ ...NO_TABLES, total: rows, failed }, groupBy, orders);
      return named(withRequests(called, names, own, []), 'orders');
    });
    // The order of the rows does not matter.
    expect([one.kind, one.failed, one.ownErrors]).toEqual([two.kind, two.failed, two.ownErrors]);
    return one;
  };

  it('has the errors that its callers measure', () => {
    expect(errorsOf()).toMatchObject({ kind: 'service', rate: 10, failed: 2 });
    expect(errorsOf().ownErrors).toBeUndefined();
  });

  it('has its own errors when most calls from other services are not database calls', () => {
    expect(errorsOf([row('web', 'orders', 20)])).toMatchObject({ rate: 30, failed: 0, ownErrors: true });
  });

  it('counts a call with a database span and an HTTP span one time', () => {
    expect(errorsOf([row('api', 'orders', 10)])).toMatchObject({ rate: 10, failed: 2 });
  });

  it('counts its root spans and the spans of its callers as the same calls', () => {
    expect(errorsOf([row('user', 'orders', 9, user)])).toMatchObject({ rate: 10, failed: 2, calledAsDatabase: true });
    // A client without spans does not measure errors, so it does not show that the database is healthy.
    const called = buildServiceGraph(
      { ...NO_TABLES, total: [...total, row('user', 'orders', 9, user)], failed },
      groupBy,
      orders
    );
    const limits = { warning: 1, critical: 5, slow: 1.5, verySlow: 3 };
    const callers = comparedCallers(named(called, 'orders'), called, limits, { errors: true, slow: false });
    expect(callers.map((c) => [c.service.name, c.affected, c.share])).toEqual([['api', true, 1]]);
  });

  it('has the share of errors of its callers when it gets more root spans', () => {
    const rows = [row('api', 'orders', 50, virtual), row('user', 'orders', 500, user)];
    const errors = [row('api', 'orders', 0.12, virtual)];
    const share = (list: Row[], failing: Row[]) => {
      const found = buildServiceGraph({ ...NO_TABLES, total: list, failed: failing }, groupBy, orders, rows);
      return errorShare(named(found, 'orders'));
    };
    expect(share(rows, errors)).toBeCloseTo(0.24);
    // Without calls of other services in a period, only the root spans show the errors.
    expect(share([rows[1]], [row('user', 'orders', 5, user)])).toBeCloseTo(1);
  });

  it('does not get the blame when only one of its callers has errors', () => {
    const called = [row('api', 'orders', 10, virtual), row('cart', 'orders', 10, virtual), row('orders', 'backup', 1)];
    const found = buildServiceGraph({ ...NO_TABLES, total: called, failed }, groupBy, orders);
    const origins = problemOrigins(found, { warning: 1, critical: 5, slow: 1.5, verySlow: 3 });
    expect(origins.map((o) => [o.service.name, o.kind])).toEqual([['api', 'errors']]);
  });

  it('has the latency of its own callers when another database has the same host name', () => {
    const host = 'orders.shop.svc.cluster.local';
    const us = { client_cluster: 'us' };
    const called = [
      row('api', 'orders', 1),
      row('api', host, 10, virtual),
      row('api', host, 10, { ...virtual, ...us }),
    ];
    const found = buildServiceGraph(
      {
        ...NO_TABLES,
        total: called,
        clientP95: [
          { ...called[1], value: 0.05 },
          { ...called[2], value: 0.4 },
        ],
        calleeP95: [{ server: host, value: 0.3 }],
      },
      groupBy,
      orders
    );
    const databases = [...found.services.values()].filter((s) => s.name !== 'api');
    expect(databases.map((s) => [!!s.calledAsDatabase, s.p95])).toEqual([
      [true, 0.05],
      [false, 0.4],
    ]);
  });

  it('is in the last column, as each other database', () => {
    const web = { client_service_namespace: 'web' };
    const called = [
      row('api', 'orders.shop.svc.cluster.local', 10, { ...virtual, ...web }),
      row('api', 'cart', 1, { ...web, server_service_namespace: 'web' }),
      row('user', 'orders', 9, user),
    ];
    const found = buildServiceGraph({ ...NO_TABLES, total: called }, groupBy, orders);
    const visible = buildVisibleGraph(found, new Map(), 100, { warning: 1, critical: 5, slow: 1.5, verySlow: 3 });
    expect(named(found, 'orders')).toMatchObject({ kind: 'service', calledAsDatabase: true });
    expect(visible.last).toEqual([named(found, 'orders').id]);
  });

  it('shows only the calls of its callers in the graphs', () => {
    const labels = namesOf(['client', 'server', 'server_service_namespace', 'server_cluster']);
    const selectors = (rows: Row[]) =>
      graphSelectors(labels, named(buildServiceGraph({ ...NO_TABLES, total: rows }, groupBy, orders), 'orders'));
    const called = [row('api', 'orders', 10, virtual), row('user', 'orders', 9, user)];
    expect(selectors(called).length).toBeGreaterThan(0);
    expect(selectors(called).every((s) => s.endsWith(', client!="user"'))).toBe(true);
    expect(selectors([row('api', 'orders', 10), called[1]]).some((s) => s.includes('client'))).toBe(false);
  });

  it('is a database in a period without labels that contains only its root spans', () => {
    const plain = (client: string, server: string, connection_type = ''): Row => ({
      client,
      server,
      connection_type,
      value: 1,
    });
    const root = plain('user', 'orders', 'virtual_node');
    const reference = [plain('web', 'api'), plain('api', 'orders', 'database'), root];
    const found = buildServiceGraph({ ...NO_TABLES, total: [root] }, [], [], reference);
    expect(named(found, 'orders').calledAsDatabase).toBe(true);
  });

  it('is at the same location in a period that contains only its HTTP spans', () => {
    const [database, http] = ['database', 'virtual_node'].map((connection_type) =>
      row('api', 'search.example.com', 1, { ...virtual, connection_type })
    );
    const idOf = (rows: Row[], reference?: Row[]) =>
      named(buildServiceGraph({ ...NO_TABLES, total: rows }, groupBy, [], reference), 'search.example.com').id;
    expect(idOf([http], [database, http])).toBe(idOf([database, http]));
  });

  it('is an application when it calls a database with its own name, or gets many other calls from one caller', () => {
    for (const more of [row('orders', 'orders', 3, virtual), row('api', 'orders', 1000)]) {
      const app = errorsOf([more]);
      expect(app.calledAsDatabase).toBeUndefined();
      expect(app.ownErrors).toBe(true);
    }
    // Then the database calls and the other calls are different calls.
    const all = [...total, row('api', 'orders', 1000)];
    const found = buildServiceGraph({ ...NO_TABLES, total: all, failed }, groupBy, orders);
    expect(found.calls.find((c) => c.target === named(found, 'orders').id)).toMatchObject({ rate: 1010, failed: 4 });
  });

  it('is a database when its nodes call each other, or when it rarely calls itself', () => {
    for (const more of [row('orders', 'orders', 20), row('orders', 'orders', 0.1, virtual)]) {
      expect(errorsOf([more])).toMatchObject({ failed: 2, calledAsDatabase: true });
    }
  });

  it('does not use the latency of its root spans', () => {
    const latency = (client: Row, value: number) => ({ ...client, value });
    const found = buildServiceGraph(
      {
        ...NO_TABLES,
        total: [...total, row('user', 'orders', 30, user)],
        clientP95: [latency(total[0], 0.05), latency(row('user', 'orders', 0, user), 0.0001)],
        serverP95: [latency(row('user', 'orders', 0, user), 30)],
        calleeP95: [{ server: 'orders', value: 0.0001 }],
      },
      groupBy,
      orders
    );
    expect(named(found, 'orders').p95).toBe(0.05);
  });

  it('does not change because of a rare other call in one of the periods', () => {
    const p95 = (value: number, more: Row = {}) => [{ ...row('api', 'orders', 0, virtual), value, ...more }];
    const load = (more: Row[]) =>
      withRequests(
        buildServiceGraph(
          {
            ...NO_TABLES,
            total: [...more, ...total],
            failed,
            clientP95: p95(0.05),
            serviceP95: [{ ...row('api', 'orders', 0), value: 0.002 }],
            calleeP95: [{ server: 'orders', value: 0.05 }],
          },
          groupBy,
          orders,
          total
        ),
        names,
        own,
        []
      );
    const probe = [row('probe', 'orders', 1 / 3600)];
    for (const [now, earlier] of [
      [[], probe],
      [probe, []],
    ]) {
      const orders = named(compareGraphs(load(now), load(earlier), 3600), 'orders');
      expect(orders.p95).toBe(0.05);
      expect(orders.change).toMatchObject({ slower: 1, errors: false });
    }
  });

  it('does not use its own spans for a period without calls from other services', () => {
    const quiet = buildServiceGraph({ ...NO_TABLES, total: [total[1]] }, groupBy, orders, total);
    expect(named(withRequests(quiet, names, own, own), 'orders')).toMatchObject({ rate: null, failed: 0 });
  });

  it('keeps the latency when its host name is not the name of the service', () => {
    const host = 'orders.shop.svc.cluster.local';
    const calls = [row('api', host, 10, virtual), row('orders', 'backup', 0.01)];
    const found = buildServiceGraph(
      { ...NO_TABLES, total: calls, calleeP95: [{ server: host, value: 0.2 }] },
      groupBy,
      orders
    );
    expect(named(found, 'orders')).toMatchObject({ kind: 'service', calledAsDatabase: true, p95: 0.2 });
  });

  it('shows its own spans for the calls of a client without spans and of a proxy', () => {
    const called = buildServiceGraph(
      { ...NO_TABLES, total: [...total, row('user', 'orders', 9, user)] },
      groupBy,
      orders
    );
    const [api, client, target] = ['api', 'user', 'orders'].map((name) => named(called, name));
    const attributes = attributesOf([]);
    const own = 'resource.service.name = "orders"';
    expect(relationExceptions(api, target, ['db.name'], attributes)).not.toContain(own);
    expect(relationExceptions(client, target, ['db.name'], attributes)).toContain(own);
    expect(relationExceptions(api, target, ['db.name'], attributes, { fromTraces: true })).toContain(own);
    expect(slowRelation(api, target, 1, ['db.name'], attributes, { fromTraces: true })).toContain(own);
  });

  it('is in the focus with the traces of its callers', () => {
    const called = buildServiceGraph({ ...NO_TABLES, total }, groupBy, orders);
    const focus: Focus = { id: named(called, 'orders').id, steps: 0 };
    const attributes = attributesOf([]);
    const searches = searchesOf(called, focus, focusTarget(called, focus), ['db.name'], attributes);
    expect(searches).toHaveLength(1);
    expect(searches[0]).toContain('span.db.name = "orders"');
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
