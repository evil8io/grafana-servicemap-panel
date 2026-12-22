import {
  buildServiceGraph,
  buildVisibleGraph,
  compareGraphs,
  groupStates,
  levelOf,
  markQuiet,
  markStopped,
  normalOf,
  NO_TABLES,
  problemOrigins,
  Row,
  Tables,
  toggleGroup,
  withRecent,
} from './graph';
import { candidates, hostsOfJobs, hostsOfServices } from './hosts';
import { askAboutMap, askAboutService } from './explain';
import { namesOf } from './names';
import { identitySelectors } from './promql';
import {
  contextOf,
  focusOn,
  foldClients,
  inNamespace,
  inTraces,
  matches,
  onlyProblems,
  onlySearch,
  searchNames,
  simpleRegex,
} from './scope';

const limits = { warning: 1, critical: 5, slow: 1.5, verySlow: 3 };
const row = (client: string, server: string, value: number, more: Row = {}): Row => {
  const side = (name: string, x: string) => {
    const [ns, service] = x.includes('/') ? x.split('/') : ['', x];
    return { [name]: service, [`${name}_service_namespace`]: ns, [`${name}_cluster`]: ns ? 'eu' : '' };
  };
  return { ...side('client', client), ...side('server', server), connection_type: '', value, ...more };
};
const tables = (total: Row[], more: Partial<Tables> = {}): Tables => ({ ...NO_TABLES, total, ...more });
const build = (total: Row[], more: Partial<Tables> = {}) =>
  buildServiceGraph(tables(total, more), ['cluster', 'service_namespace']);
const named = (graph: ReturnType<typeof build>, name: string) =>
  [...graph.services.values()].find((s) => s.name === name)!;

describe('buildServiceGraph', () => {
  it('adds the rates and the errors of all callers', () => {
    const total = [row('shop/web', 'shop/cart', 3), row('shop/mobile', 'shop/cart', 1)];
    const graph = build(total, { failed: [row('shop/web', 'shop/cart', 0.4)] });
    expect(named(graph, 'cart')).toMatchObject({ rate: 4, failed: 0.4, kind: 'service' });
    expect(named(graph, 'web')).toMatchObject({ rate: null, out: 3 });
    expect(graph.calls).toHaveLength(2);
  });

  it('puts a host with a short name in the namespace of its caller only when it is a service there', () => {
    const database = { connection_type: 'database' };
    const total = [
      row('shop/cart', 'postgres', 1, database),
      row('blog/api', 'postgres', 2, database),
      row('shop/cart', 'db.example.com', 1, database),
      row('shop/cart', 'kafka', 1, { connection_type: 'messaging_system' }),
    ];
    const graph = buildServiceGraph(
      tables(total),
      ['cluster', 'service_namespace'],
      [hostsOfJobs([{ job: 'shop/postgres' }], [])]
    );
    const found = [...graph.services.values()].filter((s) => s.name === 'postgres');
    const titles = (s: (typeof found)[0]) => s.path.map((id) => graph.groups.get(id)!.title);
    expect(found.map((s) => [titles(s), s.kind, s.rate, s.identities[0].other?.service_namespace])).toEqual([
      [['eu', 'shop'], 'database', 1, 'shop'],
      [['Databases'], 'database', 2, undefined],
    ]);
  });

  it('nests the groups in the order of the labels', () => {
    const graph = build([row('shop/web', 'shop/cart', 1)]);
    const path = named(graph, 'cart').path.map((id) => graph.groups.get(id)!.title);
    expect(path).toEqual(['eu', 'shop']);
  });

  it('gives the same service in two clusters two cards', () => {
    const graph = build([
      row('shop/web', 'shop/cart', 1),
      row('shop/web', 'shop/cart', 1, { client_cluster: 'us', server_cluster: 'us' }),
    ]);
    expect([...graph.services.values()].filter((s) => s.name === 'cart')).toHaveLength(2);
  });

  it('counts a database call with an HTTP span once', () => {
    const graph = build([
      row('shop/cart', 'clickhouse', 5, { connection_type: 'database' }),
      row('shop/cart', 'clickhouse', 4, { connection_type: 'virtual_node' }),
    ]);
    expect(named(graph, 'clickhouse')).toMatchObject({ kind: 'database', rate: 5 });
    expect(graph.calls).toHaveLength(1);
  });

  it('puts a Kubernetes host name in the namespace of the host and the cluster of the caller', () => {
    const graph = build([
      row('shop/cart', 'pricing.catalog.svc.cluster.local.', 1, { connection_type: 'virtual_node' }),
    ]);
    const host = named(graph, 'pricing');
    expect(host).toMatchObject({ kind: 'host', namespace: 'catalog' });
    expect(host.path.map((id) => graph.groups.get(id)!.title)).toEqual(['eu', 'catalog']);
    expect(host.identities[0].name).toBe('pricing.catalog.svc.cluster.local.');
  });

  it('knows callers without spans, brokers, and external hosts', () => {
    const graph = build([
      row('user', 'shop/web', 1, { connection_type: 'virtual_node' }),
      row('shop/web', 'kafka', 1, { connection_type: 'messaging_system' }),
      row('shop/web', 'api.example.com', 1, { connection_type: 'virtual_node' }),
    ]);
    expect(named(graph, 'user').kind).toBe('client');
    expect(named(graph, 'kafka').kind).toBe('broker');
    expect(named(graph, 'api.example.com').kind).toBe('external');
  });

  it('does not split a service when the metrics do not have labels', () => {
    const plain = (client: string, server: string, type = '') => ({ client, server, connection_type: type, value: 1 });
    const total = [
      plain('user', 'web', 'virtual_node'),
      plain('web', 'cart'),
      plain('cart', 'orders', 'database'),
      plain('cart', 'api.example.com', 'virtual_node'),
      plain('cart', 'kafka', 'messaging_system'),
    ];
    for (const groupBy of [[], ['service_namespace']]) {
      const graph = buildServiceGraph(tables(total), groupBy);
      expect([...graph.services.values()].map((s) => [s.name, s.kind])).toEqual([
        ['user', 'client'],
        ['web', 'service'],
        ['cart', 'service'],
        ['orders', 'database'],
        ['api.example.com', 'external'],
        ['kafka', 'broker'],
      ]);
    }
  });

  it('finds a service by its address and by its name with the namespace', () => {
    const database = { connection_type: 'database' };
    const total = [
      row('shop/cart', 'mongodb.data.svc.cluster.local', 1, database),
      row('shop/jobs', '10.0.0.7', 2, database),
      row('shop/web', '10.0.0.7:27017', 4, database),
      row('shop/web', '10.0.0.8', 1, database),
      row('shop/web', 'github.com', 1, { connection_type: 'virtual_node' }),
    ];
    expect(candidates(total)).toEqual({
      services: [{ name: 'github', namespace: 'com' }],
      addresses: ['10.0.0.7', '10.0.0.8'],
    });
    const service = (name: string, ip: string) => ({ cluster: 'eu', namespace: 'data', service: name, cluster_ip: ip });
    // The metrics contain two services for the second address.
    const rows = [service('mongodb', '10.0.0.7'), service('a', '10.0.0.8'), service('b', '10.0.0.8')];
    const hosts = [hostsOfServices(rows, ['cluster'])];
    const graph = buildServiceGraph(tables(total), ['cluster', 'service_namespace'], hosts);
    expect([...graph.services.values()].filter((s) => s.kind !== 'service').map((s) => [s.name, s.rate])).toEqual([
      ['mongodb', 7],
      ['10.0.0.8', 1],
      ['github.com', 1],
    ]);
  });

  it('finds the service of an address in the cluster of the caller', () => {
    const type = { connection_type: 'database' };
    const total = ['eu', 'us', 'asia'].map((cluster) =>
      row('shop/cart', '10.0.0.7', 1, { ...type, client_cluster: cluster })
    );
    const service = (cluster: string, namespace: string, name: string) => ({
      cluster,
      namespace,
      service: name,
      cluster_ip: '10.0.0.7',
    });
    const hosts = [hostsOfServices([service('eu', 'data', 'mongodb'), service('us', 'cache', 'redis')], ['cluster'])];
    const graph = buildServiceGraph(tables(total), ['cluster', 'service_namespace'], hosts);
    const found = [...graph.services.values()].filter((s) => s.kind === 'database');
    expect(found.map((s) => [s.name, ...s.path.map((id) => graph.groups.get(id)!.title)])).toEqual([
      ['mongodb', 'eu', 'data'],
      ['redis', 'us', 'cache'],
      ['10.0.0.7', 'Databases'],
    ]);
  });

  it('does not use the addresses of a cluster for a caller outside Kubernetes', () => {
    const type = { connection_type: 'database', client_cluster: '' };
    const total = [row('shop/vm', '10.0.0.7', 1, type), row('shop/vm', 'postgres', 1, type)];
    const services = [
      { cluster: 'eu', namespace: 'data', service: 'mongodb', cluster_ip: '10.0.0.7' },
      { cluster: 'eu', namespace: 'shop', service: 'postgres', cluster_ip: '10.0.0.8' },
    ];
    const names = (groupBy: string[], location: string[]) =>
      [...buildServiceGraph(tables(total), groupBy, [hostsOfServices(services, location)]).services.values()]
        .filter((s) => s.kind === 'database')
        .map((s) => [s.name, s.namespace]);
    expect(names(['cluster', 'service_namespace'], ['cluster'])).toEqual([
      ['10.0.0.7', ''],
      ['postgres', ''],
    ]);
    // Without a group for the cluster, the panel cannot see where the caller is.
    expect(names(['service_namespace'], [])[0]).toEqual(['10.0.0.7', '']);
  });

  it('shows a message broker one time when its own spans contain its name as the caller', () => {
    const virtual = { connection_type: 'virtual_node' };
    const total = [row('shop/cart', 'shop/kafka', 5), row('kafka', 'shop/kafka', 40, virtual)];
    const hosts = [hostsOfJobs([{ job: 'shop/kafka' }], [])];
    const graph = buildServiceGraph(tables(total), ['cluster', 'service_namespace'], hosts);
    expect([...graph.services.values()].map((s) => s.name).sort()).toEqual(['cart', 'kafka']);
    // An HTTP server can also have its own address in its spans. That address does not show who calls it.
    const web = [row('shop/cart', 'shop/web', 5), row('web', 'shop/web', 40, virtual)];
    const other = buildServiceGraph(
      tables(web),
      ['cluster', 'service_namespace'],
      [hostsOfJobs([{ job: 'shop/web' }], [])]
    );
    expect(other.calls.filter((c) => c.source === c.target)).toEqual([]);
  });

  it('shows a message broker with spans of its own one time, in its namespace', () => {
    const total = [
      row('user', 'shop/nats', 1, { connection_type: 'virtual_node' }),
      row('shop/cart', 'nats', 5, { connection_type: 'messaging_system' }),
      row('blog/api', 'nats.shop.svc.cluster.local', 2, { connection_type: 'messaging_system' }),
    ];
    const graph = buildServiceGraph(
      tables(total),
      ['cluster', 'service_namespace'],
      [hostsOfJobs([{ job: 'shop/nats' }], [])]
    );
    const found = [...graph.services.values()].filter((s) => s.name === 'nats');
    expect(found.map((s) => [s.kind, s.rate, ...s.path.map((id) => graph.groups.get(id)!.title)])).toEqual([
      ['broker', 8, 'eu', 'shop'],
    ]);
  });

  it('shows a broker one time when its consumers name it without a namespace', () => {
    const virtual = { connection_type: 'virtual_node' };
    const total = [
      row('nats', 'shop/worker', 3, virtual),
      row('shop/cart', 'nats', 5, { connection_type: 'messaging_system' }),
      row('user', 'shop/nats', 1, virtual),
      row('nats', 'blog/worker', 2, virtual),
    ];
    expect(candidates(total).services).toEqual([
      { name: 'nats', namespace: 'blog' },
      { name: 'nats', namespace: 'shop' },
    ]);
    const hosts = [hostsOfJobs([{ job: 'shop/nats' }], [])];
    const graph = buildServiceGraph(tables(total), ['cluster', 'service_namespace'], hosts);
    const found = [...graph.services.values()].filter((s) => s.name === 'nats');
    expect(found.map((s) => [s.kind, s.rate, s.out, ...s.path.map((id) => graph.groups.get(id)!.title)])).toEqual([
      ['broker', 6, 3, 'eu', 'shop'],
      ['broker', null, 2, 'Message brokers'],
    ]);
    // The labels of the cluster come first, because they limit the queries.
    const other = { cluster: 'eu', service_namespace: 'shop' };
    expect(found[0].identities.map((i) => [i.labels.cluster, i.side, i.other])).toEqual([
      ['eu', undefined, undefined],
      ['', 'client', other],
      ['', 'server', other],
    ]);
    const names = namesOf([]);
    expect(identitySelectors(names, 'client', found[0].identities)[1]).toContain(
      'server_service_namespace="shop", server_cluster="eu"'
    );
    expect(identitySelectors(names, 'server', found[0].identities)).toHaveLength(2);
  });

  it('does not turn the address of a service into a call to itself', () => {
    const virtual = { connection_type: 'virtual_node' };
    const total = [row('cart.shop.svc.cluster.local', 'shop/cart', 4, virtual), row('web', 'shop/web', 9, virtual)];
    const hosts = [hostsOfJobs([{ job: 'shop/web' }, { job: 'shop/cart' }], [])];
    const graph = buildServiceGraph(tables(total), ['cluster', 'service_namespace'], hosts);
    expect(graph.calls.some((c) => c.source === c.target)).toBe(false);
    expect([...graph.services.values()].filter((s) => s.kind === 'client').map((s) => [s.name, s.out])).toEqual([
      ['cart.shop.svc.cluster.local', 4],
      ['web', 9],
    ]);
  });

  it('uses the latency of all calls for a host that also calls a service', () => {
    const virtual = { connection_type: 'virtual_node' };
    const total = [
      row('shop/web', 'billing', 100, virtual),
      row('shop/cron', 'billing', 0.01, virtual),
      row('billing', 'shop/cart', 1, virtual),
    ];
    const clientP95 = [row('shop/web', 'billing', 0.05, virtual), row('shop/cron', 'billing', 5, virtual)];
    const calleeP95 = [{ server: 'billing', value: 0.06 }];
    const hosts = [hostsOfServices([{ namespace: 'shop', service: 'billing', cluster_ip: '10.0.0.9' }], [])];
    const graph = buildServiceGraph(tables(total, { clientP95, calleeP95 }), ['cluster', 'service_namespace'], hosts);
    expect(named(graph, 'billing')).toMatchObject({ kind: 'host', p95: 0.06, out: 1 });
  });

  it('adds the calls without a namespace to the service with all labels', () => {
    const incomplete = { server_service_namespace: '' };
    const total = [
      row('shop/web', 'shop/cart', 1, incomplete),
      row('shop/web', 'shop/cart', 5),
      row('shop/web', 'shop/mail', 2, incomplete),
      row('shop/web', 'shop/api', 3),
      row('shop/web', 'blog/api', 4),
      row('shop/web', 'shop/api', 1, incomplete),
    ];
    const p95 = [row('shop/web', 'shop/cart', 0, incomplete), row('shop/web', 'shop/cart', 0.2)];
    const graph = build(total, { serviceP95: p95, serverP95: p95, clientP95: p95 });
    const [call] = graph.calls;
    expect([named(graph, 'cart').p95, call.p95, call.callerP95]).toEqual([0.2, 0.2, 0.2]);
    const found = [...graph.services.values()].filter((s) => s.name !== 'web');
    expect(found.map((s) => [s.name, s.namespace, s.rate])).toEqual([
      ['cart', 'shop', 6],
      ['mail', '', 2],
      ['api', 'shop', 3],
      ['api', 'blog', 4],
      ['api', '', 1],
    ]);
    expect(found[0].identities.map((i) => i.labels.service_namespace)).toEqual(['shop', '']);
  });

  it('adds the calls without a namespace to the same service in each period', () => {
    const loose = row('shop/web', 'shop/api', 5, { server_service_namespace: '' });
    const average = [row('shop/web', 'shop/api', 10), row('shop/web', 'test/api', 1), loose];
    const rates = (total: Row[]) =>
      [...buildServiceGraph(tables(total), ['cluster', 'service_namespace'], [], average).services.values()]
        .filter((s) => s.name === 'api')
        .map((s) => [s.namespace, s.rate]);
    expect(rates([average[0], loose])).toEqual([
      ['shop', 10],
      ['', 5],
    ]);
    const plain = { client_cluster: '', server_cluster: '', client_service_namespace: '' };
    const graph = buildServiceGraph(tables([row('shop/web', 'shop/api', 2), { ...loose, ...plain }]), [
      'service_namespace',
    ]);
    expect([...graph.services.values()].map((s) => [s.name, s.namespace, s.rate])).toEqual([
      ['web', 'shop', null],
      ['api', 'shop', 7],
    ]);
  });

  it('keeps a service with only long calls when a part of its calls is without a namespace', () => {
    const loose = { server_service_namespace: '' };
    const total = [row('shop/web', 'shop/api', 5), row('shop/web', 'shop/api', 0.1, loose)];
    const serviceP95 = [row('shop/web', 'shop/api', 0.01, loose), row('shop/web', 'shop/api', NaN)];
    expect(named(build(total, { serviceP95 }), 'api')).toMatchObject({ p95: null, long: true });
  });

  it('shows an unnamed database for each namespace', () => {
    const database = { connection_type: 'database' };
    const graph = build([
      row('shop/cart', 'postgresql', 1, database),
      row('shop/jobs', 'postgresql', 2, database),
      row('blog/api', 'postgresql', 4, database),
      row('shop/cart', 'orders', 8, database),
      row('shop/cart', 'mssql', 16, { ...database, client_cluster: 'us' }),
    ]);
    const databases = [...graph.services.values()].filter((s) => s.kind === 'database');
    expect(databases.map((s) => [s.name, s.rate, s.path.map((id) => graph.groups.get(id)!.title).join('/')])).toEqual([
      ['postgresql', 3, 'eu/shop'],
      ['postgresql', 4, 'eu/blog'],
      ['orders', 8, 'Databases'],
      ['mssql', 16, 'us/shop'],
    ]);
    expect(identitySelectors(namesOf([]), 'server', databases[0].identities)[0]).toContain(
      'client_service_namespace="shop", client_cluster="eu"'
    );
  });

  it('puts a database in Kubernetes in the cluster of its caller', () => {
    const name = 'redis.platform.svc.cluster.local';
    const type = { connection_type: 'database' };
    const graph = build([row('shop/web', name, 1, type), row('shop/web', name, 2, { ...type, client_cluster: 'us' })]);
    const databases = [...graph.services.values()].filter((s) => s.kind === 'database');
    expect(databases.map((s) => [s.name, s.rate, ...s.path.map((id) => graph.groups.get(id)!.title)])).toEqual([
      ['redis', 1, 'eu', 'platform'],
      ['redis', 2, 'us', 'platform'],
    ]);
  });

  it('uses the latency of the side that sends spans', () => {
    const external = { connection_type: 'virtual_node' };
    const total = [row('shop/web', 'api.example.com', 1, external), row('user', 'shop/web', 1, external)];
    const at = (values: number[]) => total.map((r, i) => ({ ...r, value: values[i] }));
    const graph = build(total, {
      serverP95: at([0, 0.3]),
      clientP95: at([0.2, 0]),
      serviceP95: at([0, 0.3]),
      calleeP95: [{ server: 'api.example.com', value: 0.2 }],
    });
    expect(graph.calls.map((c) => c.p95)).toEqual([0.2, 0.3]);
    expect(named(graph, 'api.example.com').p95).toBe(0.2);
    expect(named(graph, 'web').p95).toBe(0.3);
  });

  it('marks a relation with only long calls', () => {
    const total = [row('shop/web', 'shop/stream', 1), row('shop/web', 'shop/cart', 1)];
    const graph = build(total, { serverP95: [row('shop/web', 'shop/stream', NaN), row('shop/web', 'shop/cart', 0.2)] });
    expect(graph.calls.map((c) => [c.p95, c.long])).toEqual([
      [null, true],
      [0.2, false],
    ]);
  });

  it('works without groups', () => {
    const graph = buildServiceGraph(tables([row('shop/web', 'shop/cart', 1)]), []);
    const visible = buildVisibleGraph(graph, new Map(), 25, limits);
    expect([...visible.cards.values()].map((c) => c.title)).toEqual(['web', 'cart']);
    expect(visible.edges).toHaveLength(1);
  });
});

describe('compareGraphs', () => {
  it('marks new relations, more errors, and higher latency', () => {
    const total = [row('shop/web', 'shop/cart', 10), row('shop/web', 'shop/new', 1)];
    const latency = (value: number) => [row('shop/web', 'shop/cart', value)];
    const now = build(total, { failed: [row('shop/web', 'shop/cart', 1)], serverP95: latency(0.5) });
    const earlier = build([total[0]], { failed: [row('shop/web', 'shop/cart', 0.1)], serverP95: latency(0.1) });
    const [cart, added] = compareGraphs(now, earlier, 60).calls;
    expect(cart.change).toMatchObject({ isNew: false, errors: true, slower: 5 });
    expect(added.change).toMatchObject({ isNew: true, errors: false, slower: 1 });
  });

  it('does not mark anything without earlier data', () => {
    const now = build([row('shop/web', 'shop/cart', 10)]);
    expect(compareGraphs(now, build([]), 60).calls[0].change).toBeUndefined();
  });

  it('counts normal errors one level less than new errors', () => {
    const total = [row('shop/web', 'shop/cart', 10), row('shop/web', 'shop/pay', 10)];
    const failed = (cart: number, pay: number) => ({
      failed: [row('shop/web', 'shop/cart', cart), row('shop/web', 'shop/pay', pay)],
    });
    const graph = compareGraphs(build(total, failed(0.8, 0.8)), build(total, failed(0.01, 0.8)), 60);
    expect(graph.calls.map((c) => levelOf(c, limits))).toEqual([3, 2]);
    expect(problemOrigins(graph, limits).map((o) => [o.service.name, o.isNew])).toEqual([['cart', true]]);
  });

  it('ignores a difference that chance explains', () => {
    const call = (value: number) => [row('shop/web', 'shop/cart', value)];
    const errors = (rate: number, share: number, old: number) =>
      compareGraphs(
        build(call(rate), { failed: call(rate * share) }),
        build(call(rate), { failed: call(rate * old) }),
        300
      ).calls[0].change?.errors;
    expect(errors(1.3, 0.028, 0.01)).toBe(false);
    expect(errors(50, 0.028, 0.01)).toBe(true);
    expect(errors(1.3, 0.35, 0.01)).toBe(true);
  });

  it('ignores a difference that a few calls cause', () => {
    const call = (value: number) => [row('shop/web', 'shop/cart', value)];
    const now = build(call(0.05), { failed: call(0.02), serverP95: call(2) });
    const change = compareGraphs(now, build(call(0.05), { serverP95: call(0.1) }), 60).calls[0].change;
    expect(change).toMatchObject({ errors: false, slower: 1 });
  });

  it('takes the best values of the earlier periods as normal', () => {
    const period = (failed: number, p95: number, rate = 10) => ({
      graph: build([row('shop/web', 'shop/cart', rate)], {
        failed: [row('shop/web', 'shop/cart', failed)],
        serverP95: [row('shop/web', 'shop/cart', p95)],
      }),
      seconds: 60,
    });
    expect(normalOf([period(4, 0.1), period(0.1, 3)]).calls).toMatchObject([{ rate: 10, failed: 0.1, p95: 0.1 }]);
    // A period with a few calls does not show the normal state.
    expect(normalOf([period(4, 3), period(0, 0.001, 0.01)]).calls).toMatchObject([{ failed: 4, p95: 3 }]);
    // The calls of a period with many errors fail fast, which is not the normal latency.
    expect(normalOf([period(0.1, 0.03), period(9, 0.002)]).calls).toMatchObject([{ failed: 0.1, p95: 0.03 }]);
    expect(normalOf([period(9, 0.002)]).calls).toMatchObject([{ p95: null }]);
  });

  it('shows the last minutes and keeps the average', () => {
    const total = [row('shop/web', 'shop/cart', 10), row('shop/web', 'shop/old', 1)];
    const recent = build([row('shop/web', 'shop/cart', 4)], { failed: [row('shop/web', 'shop/cart', 2)] });
    const graph = withRecent(build(total), recent);
    expect(named(graph, 'cart')).toMatchObject({ rate: 4, failed: 2, average: { rate: 10, failed: 0 } });
    expect(named(graph, 'old')).toMatchObject({ rate: 0, average: { rate: 1 } });
    expect(named(graph, 'web')).toMatchObject({ rate: null, out: 4 });
  });
});

describe('markStopped', () => {
  const broker = { connection_type: 'messaging_system', producer_spans: 'true' };
  const messages = { connection_type: 'messaging_system' };
  const average = [
    row('shop/api', 'nats', 2, broker),
    row('shop/api', 'shop/worker', 1, messages),
    row('shop/api', 'shop/audit', 0.01, messages),
  ];
  const stopped = (recent: Row[]) => {
    const graph = markStopped(withRecent(build(average), build(recent)), 300);
    return {
      names: [...graph.services.values()].filter((s) => s.stopped).map((s) => s.name),
      origins: problemOrigins(graph, limits).map((o) => [o.service.name, o.kind]),
    };
  };

  it('marks a consumer without messages while the producer still sends', () => {
    // "audit" receives only a few messages, so their absence does not show a problem.
    expect(stopped([row('shop/api', 'nats', 2, broker)])).toEqual({
      names: ['worker'],
      origins: [['worker', 'traffic']],
    });
  });

  it('does not mark a consumer when the producer also stopped or when messages arrive', () => {
    expect(stopped([]).names).toEqual([]);
    expect(stopped([row('shop/api', 'nats', 0.5, broker)]).names).toEqual([]);
    const arriving = [row('shop/api', 'nats', 2, broker), row('shop/api', 'shop/worker', 0.3, messages)];
    expect(stopped(arriving).names).toEqual([]);
  });
});

describe('problemOrigins', () => {
  const origins = (calls: Array<[string, string]>) => {
    const total = calls.map(([a, b]) => row(`a/${a}`, `a/${b}`, 10));
    const graph = build(total, {
      failed: calls.map(([a, b], i) => row(`a/${a}`, `a/${b}`, 2 + i)),
    });
    return problemOrigins(graph, limits).map((o) => o.service.name);
  };

  it('finds the deepest service with a problem', () => {
    expect(
      origins([
        ['web', 'api'],
        ['api', 'db'],
        ['web', 'mail'],
      ])
    ).toEqual(['mail', 'db']);
  });

  it('shows only the causes in a part of the map', () => {
    const total = ['db', 'mail', 'cache'].map((x) => row('a/web', `a/${x}`, 10));
    const graph = build(total, { failed: [row('a/web', 'a/db', 5), row('a/web', 'a/cache', 0.2)] });
    const only = (...list: string[]) =>
      problemOrigins(graph, limits, new Set(list.map((x) => named(graph, x).id))).map((o) => o.service.name);
    expect(problemOrigins(graph, limits).map((o) => o.service.name)).toEqual(['db']);
    expect(only('db', 'mail')).toEqual(['db']);
    // The critical problem of the other service does not hide the warning.
    expect(only('cache')).toEqual(['cache']);
    // The database causes the problem of the caller, so the caller is not a cause.
    expect(only('web', 'mail')).toEqual([]);
  });

  it('reports a slowdown when only the callers of a slow service see errors', () => {
    const total = [row('a/web', 'a/api', 10)];
    const p95 = (value: number) => ({ serviceP95: [row('a/web', 'a/api', value)] });
    const now = build(total, { failed: [row('a/web', 'a/api', 2)], ...p95(5) });
    const api = named(now, 'api');
    now.services.set(api.id, { ...api, failed: 0, ownErrors: true });
    const [origin] = problemOrigins(compareGraphs(now, build(total, p95(0.1)), 300), limits);
    expect([origin.service.name, origin.kind]).toEqual(['api', 'latency']);
  });

  it('ignores services with few requests', () => {
    const total = [...Array(20).keys()].map((x) => row(`a/web${x}`, 'a/busy', 0.06));
    total.push(row('a/web0', 'a/rare', 0.05));
    const graph = build(total, { failed: total });
    const names = (rate: number) => problemOrigins(markQuiet(graph, rate, 300), limits).map((o) => o.service.name);
    expect(names(0)).toEqual(['busy', 'rare']);
    // The callers of "busy" have few calls each, but the service has many.
    expect(names(0.1)).toEqual(['busy']);
    expect(levelOf(named(markQuiet(graph, 0.1, 300), 'rare'), limits)).toBe(1);
  });

  it('marks a service with few requests when most of them fail', () => {
    const total = [row('a/web', 'a/worker', 0.9)];
    const level = (failed: number, seconds = 300) => {
      const graph = build(total, { failed: [{ ...total[0], value: failed }] });
      return levelOf(named(markQuiet(graph, 1, seconds), 'worker'), limits);
    };
    expect(level(0.9)).toBe(3);
    expect(level(0.3)).toBe(1);
    // In a short time, only a few requests failed.
    expect(level(0.9, 15)).toBe(1);
  });

  it('does not mix critical problems with warnings', () => {
    const total = ['a', 'b', 'c', 'd', 'e'].map((x) => row('s/web', `s/${x}`, 100));
    const failed = total.map((r, i) => ({ ...r, value: [2, 10, 30, 20, 40][i] }));
    const graph = build(total, { failed });
    expect(problemOrigins(graph, limits).map((o) => o.service.name)).toEqual(['e', 'c', 'd']);
  });

  it('takes one service of a loop', () => {
    expect(
      origins([
        ['web', 'price'],
        ['stock', 'price'],
        ['price', 'stock'],
      ])
    ).toEqual(['price']);
  });

  it('ignores a single failed call of a new relation', () => {
    const total = [row('a/web', 'a/api', 10), row('a/api', 'a/db', 10)];
    const failed = total.map((r) => ({ ...r, value: 1 }));
    const rare = row('a/web', 'a/rare', 2 / 300);
    const now = build([...total, rare], { failed: [...failed, { ...rare, value: 1 / 300 }] });
    const graph = compareGraphs(now, build(total, { failed }), 300);
    expect(problemOrigins(graph, limits).map((o) => [o.service.name, o.isNew])).toEqual([['db', false]]);
  });

  it('finds the caller when the other callers of a database do not have errors', () => {
    const total = [
      row('a/web', 'a/bid', 10),
      row('a/bid', 'db', 10, { connection_type: 'database' }),
      row('a/price', 'db', 10, { connection_type: 'database' }),
    ];
    const names = (...values: number[]) => {
      const failed = total.map((r, i) => ({ ...r, value: values[i] }));
      return problemOrigins(build(total, { failed }), limits).map((o) => o.service.name);
    };
    expect(names(2, 2, 0)).toEqual(['bid']);
    expect(names(2, 2, 2)).toEqual(['db']);
    // Almost all calls are from one caller, so the other caller does not show that the database is healthy.
    total[2].value = 0.1;
    expect(names(2, 2, 0)).toEqual(['db']);
  });

  it('finds a slow database below slow services', () => {
    const total = [row('a/web', 'a/api', 10), row('a/api', 'users', 10, { connection_type: 'database' })];
    const at = (x: number, y: number) => ({
      serverP95: [{ ...total[0], value: x }],
      clientP95: [{ ...total[1], value: y }],
      serviceP95: [{ ...total[0], value: x }],
      calleeP95: [{ server: 'users', value: y }],
    });
    const graph = compareGraphs(build(total, at(3, 2.9)), build(total, at(0.1, 0.01)), 300);
    expect(problemOrigins(graph, limits)).toMatchObject([{ service: { name: 'users' }, kind: 'latency', isNew: true }]);
  });
});

describe('buildVisibleGraph', () => {
  const total = [
    row('shop/web', 'shop/cart', 1),
    row('shop/web', 'catalog/search', 2),
    row('shop/cart', 'catalog/search', 3),
    row('shop/cart', 'catalog/items', 4),
  ];

  it('combines the relations of closed groups', () => {
    const graph = build(total, { failed: [row('shop/cart', 'catalog/items', 0.4)] });
    const visible = buildVisibleGraph(graph, new Map(), 3, limits);
    expect([...visible.cards.values()].map((c) => [c.title, c.size, c.failing])).toEqual([
      ['shop', 2, 0],
      ['catalog', 2, 1],
    ]);
    expect(visible.edges).toHaveLength(1);
    expect(visible.edges[0]).toMatchObject({ rate: 9, level: 3 });
    expect([...visible.cards.values()][1].slow).toBe(0);
    expect(visible.edges[0].calls).toHaveLength(3);
  });

  it('gives each card the names of its groups for the search', () => {
    const visible = buildVisibleGraph(build(total), new Map(), 3, limits);
    expect(matches([...visible.cards.values()][1].names, 'CATALOG')).toBe(true);
    expect(matches([...visible.cards.values()][1].names, 'eu')).toBe(true);
    expect(matches([...visible.cards.values()][1].names, 'shop')).toBe(false);
  });

  it('keeps the groups that the user opened', () => {
    const graph = build(total);
    const catalog = [...graph.groups.values()].find((g) => g.title === 'catalog')!;
    const visible = buildVisibleGraph(graph, new Map([[catalog.id, true]]), 3, limits);
    expect([...visible.cards.values()].map((c) => c.title)).toEqual(['shop', 'search', 'items']);
  });

  it('stores the open groups by their titles', () => {
    const graph = build(total);
    const catalog = [...graph.groups.values()].find((g) => g.title === 'catalog')!;
    const open = toggleGroup(graph, { open: [], closed: [['eu', 'shop']] }, catalog.id, true);
    expect(open).toEqual({ open: [['eu', 'catalog']], closed: [['eu', 'shop']] });
    expect(groupStates(graph, open).get(catalog.id)).toBe(true);
    expect(toggleGroup(graph, open, catalog.id, false).open).toEqual([]);
    expect([...groupStates(graph, { all: false, open: [], closed: [] }).values()]).toEqual([true, false, false]);
  });
});

describe('scope', () => {
  const graph = build(
    [
      row('a/one', 'a/two', 1),
      row('a/two', 'a/three', 1),
      row('a/three', 'a/four', 1),
      row('a/other', 'a/three', 1),
      row('a/two', 'a/one', 1),
    ],
    { failed: [row('a/three', 'a/four', 0.5)] }
  );
  const names = (g: typeof graph) => [...g.services.values()].map((s) => s.name).sort();

  it('shows the callers and the callees within the steps', () => {
    expect(names(focusOn(graph, [named(graph, 'three').id], 1))).toEqual(['four', 'other', 'three', 'two']);
    expect(names(focusOn(graph, [named(graph, 'four').id], 2))).toEqual(['four', 'other', 'three', 'two']);
    expect(names(focusOn(graph, [named(graph, 'four').id], 0))).toEqual(['four', 'one', 'other', 'three', 'two']);
  });

  it('shows the services of a namespace in one cluster', () => {
    const us = { client_cluster: 'us', server_cluster: 'us' };
    const shop = build([
      row('shop/web', 'shop/cart', 1),
      row('shop/cart', 'catalog/items', 1),
      row('catalog/items', 'catalog/stock', 1),
      row('shop/mobile', 'shop/cart', 1, us),
    ]);
    const ids = inNamespace(shop, named(shop, 'web'));
    expect(ids).toHaveLength(2);
    expect(names(focusOn(shop, ids, 1))).toEqual(['cart', 'items', 'web']);
  });

  it('removes the services that are not in the same traces', () => {
    const shared = build([
      row('user', 'a/gateway', 1, { connection_type: 'virtual_node' }),
      row('a/scraper', 'a/gateway', 1),
      row('a/gateway', 'a/report', 1),
      row('a/gateway', 'a/grafana', 1),
      row('a/report', 'orders', 1, { connection_type: 'database' }),
    ]);
    const report = named(shared, 'report').id;
    expect(names(focusOn(shared, [report], 0))).toEqual(['gateway', 'orders', 'report', 'scraper', 'user']);
    expect(names(focusOn(inTraces(shared, [report], new Set(['report'])), [report], 0))).toEqual([
      'gateway',
      'orders',
      'report',
      'user',
    ]);
  });

  it('removes the hosts that are not in the same traces', () => {
    const virtual = { connection_type: 'virtual_node' };
    const shared = build([
      row('a/grafana', 'a/gateway', 1),
      row('a/gateway', 'profiles.example.com', 1, virtual),
      row('a/gateway', 'shop.example.com', 1, virtual),
      row('a/gateway', '10.0.0.9', 1, { connection_type: 'database' }),
      row('a/grafana', 'mail.example.com', 1, virtual),
    ]);
    const focus = [named(shared, 'grafana').id];
    const left = (hosts?: Set<string>) =>
      names(focusOn(inTraces(shared, focus, new Set(['grafana', 'gateway']), hosts), focus, 0));
    expect(left(new Set(['profiles.example.com']))).toEqual([
      '10.0.0.9',
      'gateway',
      'grafana',
      'mail.example.com',
      'profiles.example.com',
    ]);
    expect(left()).toContain('shop.example.com');
  });

  it('gives the Assistant the deepest services with errors', () => {
    const total = [row('a/web', 'a/api', 10), row('a/api', 'a/db-proxy', 10), row('a/api', 'a/cache', 10)];
    const failed = [row('a/web', 'a/api', 2), row('a/api', 'a/db-proxy', 3)];
    const shop = build(total, { failed });
    expect(askAboutMap(shop, limits, [], { from: 0, to: 60000 }, problemOrigins(shop, limits)).data).toMatchObject({
      probableCausesWithTheMostProbableFirst: [{ name: 'a/db-proxy', problem: 'errors', errorPercent: 30 }],
    });
    const node = { attribute: 'resource.k8s.node.name', value: 'node-1' };
    const pod = {
      attribute: 'resource.k8s.pod.name',
      value: 'api-1',
      slow: 0.8,
      other: 0.25,
      atLeast: false,
      atMost: true,
      same: [node],
    };
    const { data } = askAboutService(shop, named(shop, 'api'), { from: 0, to: 60000, differences: [pod] });
    expect(data).toMatchObject({
      attributesThatAreMoreFrequentInTheSlowCalls: [
        {
          attribute: 'resource.k8s.pod.name',
          value: 'api-1',
          percentOfTheSlowCalls: 80,
          percentOfTheOtherCallsAtMost: 25,
          attributesWithTheSameShares: ['resource.k8s.node.name'],
        },
      ],
      service: { name: 'api', errorPercent: 20 },
      callers: [{ from: 'a/web', to: 'a/api' }],
      callees: [{ to: 'a/db-proxy', errorPercent: 30 }, { to: 'a/cache' }],
      timeRange: { from: '1970-01-01T00:00:00.000Z' },
    });
  });

  it('keeps only the relations with problems', () => {
    expect(names(onlyProblems(graph, limits))).toEqual(['four', 'three']);
  });

  it('follows one direction', () => {
    const three = [named(graph, 'three').id];
    expect(names(focusOn(graph, three, 1, 'callers'))).toEqual(['other', 'three', 'two']);
    expect(names(focusOn(graph, three, 1, 'callees'))).toEqual(['four', 'three']);
  });

  it('keeps the matches of the search and their neighbours', () => {
    const only = onlySearch(graph, 'four');
    expect(names(only)).toEqual(['four', 'three']);
    expect(contextOf(only, [], 'four')).toEqual([named(graph, 'three').id]);
    expect(searchNames(graph, named(graph, 'four'))).toEqual(['four', 'eu', 'a']);
  });

  it('knows which services match a filter', () => {
    const filter = (label: string, operator: '=' | '=~' | '!=', value: string) =>
      contextOf(graph, [{ label, operator, value }], '').length;
    expect(filter('service', '=', 'one')).toBe(4);
    expect(filter('service', '=~', 'o.*')).toBe(3);
    expect(filter('service', '!=', 'one')).toBe(0);
    expect(filter('team', '=', 'x')).toBe(0);
  });

  it('uses the group on the map for a filter when the metrics do not contain the namespace of a database', () => {
    const total = [row('shop/cart', 'postgres', 1, { connection_type: 'database' })];
    const contextIn = (groupBy: string[], label: string, value: string) => {
      const found = buildServiceGraph(tables(total), groupBy, [hostsOfJobs([{ job: 'shop/postgres' }], [])]);
      return contextOf(found, [{ label, operator: '=', value }], '').map((id) => found.services.get(id)!.name);
    };
    const context = (label: string, value: string) => contextIn(['cluster', 'service_namespace'], label, value);
    expect(contextIn(['cluster'], 'service_namespace', 'shop')).toEqual([]);
    expect(context('service_namespace', 'shop')).toEqual([]);
    expect(context('cluster', 'eu')).toEqual([]);
    expect(context('service_namespace', 'blog').sort()).toEqual(['cart', 'postgres']);
  });

  it('keeps a database that sends its own traces and is in the traces of its callers', () => {
    const total = [
      row('a/api', 'a/worker', 1),
      row('a/worker', 'orders', 1, { connection_type: 'database' }),
      row('orders', 'a/backup', 0.01),
    ];
    const found = build(total);
    const focus = [named(found, 'api').id];
    const list = (hosts?: string[]) =>
      names(focusOn(inTraces(found, focus, new Set(['api', 'worker']), hosts && new Set(hosts)), focus, 0));
    expect(named(found, 'orders').kind).toBe('service');
    expect(list(['orders'])).toContain('orders');
    expect(list([])).not.toContain('orders');
    // Without the hosts in the traces, the panel does not know which databases to hide.
    expect(list()).toContain('orders');
    // A service with the name of a database is not in the traces because of the database.
    const other = build([row('a/api', 'a/worker', 1), row('a/worker', 'a/cart', 1), row('a/cart', 'b/orders', 1)]);
    const api = [named(other, 'api').id];
    const kept = inTraces(other, api, new Set(['api', 'worker', 'cart']), new Set(['orders']));
    expect(names(focusOn(kept, api, 0))).not.toContain('orders');
    // One service calls the database and the service.
    const both = build([
      row('a/api', 'a/worker', 1),
      row('a/worker', 'orders', 1, { connection_type: 'database' }),
      row('a/worker', 'b/orders', 1),
    ]);
    expect([...both.services.values()].filter((s) => s.calledAsDatabase)).toEqual([]);
  });

  it('runs only simple regular expressions', () => {
    expect(simpleRegex('cart|web.*', 'web-1')).toBe(true);
    expect(simpleRegex('cart|web.*', 'my-web')).toBe(false);
    expect(simpleRegex('.*web.*', 'my-web-1')).toBe(true);
    expect(simpleRegex('(a\\.b|c)', 'a.b')).toBe(true);
    expect(simpleRegex('a.b', 'a.b')).toBeUndefined();
    expect(simpleRegex('(.*.*.*.*)*x|.*', 'checkout-service')).toBeUndefined();
  });

  it('replaces the lines of a client with many calls by marks', () => {
    const virtual = { connection_type: 'virtual_node' };
    const many = build(['a', 'b', 'c', 'd', 'e', 'f'].map((x) => row('user', `a/${x}`, 2, virtual)));
    const user = named(many, 'user').id;
    const folded = foldClients(many, []);
    expect(folded).toMatchObject({ removed: 1 });
    expect(folded.graph.services.size).toBe(6);
    expect([...folded.entry.values()]).toEqual([2, 2, 2, 2, 2, 2]);
    expect(foldClients(many, [user]).removed).toBe(0);
    expect(foldClients(graph, []).graph).toBe(graph);
  });
});
