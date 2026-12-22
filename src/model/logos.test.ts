import { buildServiceGraph, NO_TABLES, Row } from './graph';
import { logosOf } from './logos';

const call = (server: string, type: string, more: Row = {}): Row => ({
  client: 'web',
  client_service_namespace: 'shop',
  client_k8s_cluster_name: 'eu',
  server,
  connection_type: type,
  value: 1,
  ...more,
});
const total = [
  call('cart', '', { server_service_namespace: 'shop', server_k8s_cluster_name: 'eu' }),
  call('users-db.shop.svc.cluster.local', 'database'),
  call('redis-sessions', 'database'),
  call('orders', 'messaging_system'),
  call('api.stripe.com', 'virtual_node'),
  call('example.com', 'virtual_node'),
];
const info = (provider: string) => [
  { job: 'shop/cart', k8s_cluster_name: 'eu', telemetry_sdk_language: 'java', cloud_provider: provider, value: 1 },
  { job: 'shop/web', k8s_cluster_name: 'eu', telemetry_sdk_language: 'something', value: 1 },
];
const systems = [
  { system: 'mysql', server_address: 'users-db.shop.svc.cluster.local', value: 1 },
  { system: 'kafka', server_address: 'orders', value: 1 },
];
const logos = (groupBy: string[], rows: Row[]) => {
  const graph = buildServiceGraph({ ...NO_TABLES, total }, groupBy);
  const found = logosOf(graph, rows, systems);
  const named = [...graph.services.values(), ...[...graph.groups.values()].map((g) => ({ id: g.id, name: g.title }))];
  return Object.fromEntries(named.flatMap(({ id, name }) => (found.has(id) ? [[name, found.get(id)]] : [])));
};

describe('logosOf', () => {
  it('finds the languages, the databases, and the external systems', () => {
    expect(logos(['k8s_cluster_name'], info('gcp'))).toEqual({
      cart: 'java',
      'users-db': 'mysql',
      'redis-sessions': 'redis',
      orders: 'apachekafka',
      'api.stripe.com': 'stripe',
      eu: 'googlecloud',
    });
  });

  it('uses the database type of most spans, also for a database that sends spans itself', () => {
    const rows = [call('main', 'database'), { client: 'main', server: 'backup', value: 0.1 }];
    const graph = buildServiceGraph({ ...NO_TABLES, total: rows }, []);
    const main = [...graph.services.values()].find((s) => s.name === 'main')!;
    expect(main).toMatchObject({ kind: 'service', calledAsDatabase: true });
    // The instrumentation can detect a wrong type for a single call.
    const types = [
      { system: 'couchbase', server_address: 'main', value: 1 },
      { system: 'postgresql', server_address: 'main', value: 9 },
    ];
    const languages = [{ job: 'shop/main', telemetry_sdk_language: 'python', value: 1 }];
    expect(logosOf(graph, languages, types).get(main.id)).toBe('postgresql');
  });

  it('shows a text for a cloud without a free logo, and Kubernetes for a cluster without a cloud', () => {
    expect(logos(['k8s_cluster_name'], info('aws')).eu).toBe('AWS');
    expect(logos(['k8s_cluster_name'], []).eu).toBe('kubernetes');
    expect(logos(['service_namespace'], info('gcp'))).not.toHaveProperty('shop');
  });
});
