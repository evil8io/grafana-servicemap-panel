import { buildServiceGraph, NO_TABLES } from './graph';
import { alertsOfServices, byJob, restartsOfServices, versionsOfServices } from './marks';

const call = (cluster: string) => ({
  client: 'web',
  client_service_namespace: 'shop',
  client_cluster: cluster,
  server: 'cart',
  server_service_namespace: 'shop',
  server_cluster: cluster,
  connection_type: '',
  value: 1,
});
const graph = buildServiceGraph({ ...NO_TABLES, total: [call('eu'), call('us')] }, ['cluster', 'service_namespace']);
const jobs = byJob(graph);
const placeOf = (id: string) => {
  const s = graph.services.get(id)!;
  return `${s.identities[0].labels.cluster}/${s.name}`;
};

describe('marks', () => {
  it('finds the new version in the cluster of the service', () => {
    const series = (cluster: string, version: string, values: Array<number | null>) => ({
      labels: { job: 'shop/cart', cluster, service_version: version },
      times: [1, 2, 3],
      values,
    });
    const versions = versionsOfServices(jobs, [
      series('eu', '1', [1, 1, 1]),
      series('us', '1', [1, 1, null]),
      series('us', '10', [null, null, 1]),
      series('us', '2', [null, 1, 1]),
    ]);
    expect([...versions].map(([id, list]) => [placeOf(id), list])).toEqual([
      [
        'us/cart',
        [
          { time: 2, kind: 'version', text: 'Version 2' },
          { time: 3, kind: 'version', text: 'Version 10' },
        ],
      ],
    ]);
  });

  it('finds the service of a pod that restarted', () => {
    const pod = { k8s_pod_name: 'cart-1', k8s_namespace_name: 'k8s-shop', job: 'shop/cart', cluster: 'eu' };
    const series = (values: number[], more = {}) => ({
      labels: { namespace: 'k8s-shop', pod: 'cart-1', container: 'app', ...more },
      times: [1, 2, 3],
      values,
    });
    const restarts = [series([4, 4, 6]), series([0, 1, 1], { cluster: 'us' })];
    const events = restartsOfServices(jobs, [{ ...pod, value: 1 }], restarts, [series([0, 0, 1])]);
    expect([...events].map(([id, list]) => [placeOf(id), list])).toEqual([
      ['eu/cart', [{ time: 3, kind: 'oom', text: 'Out of memory: app in cart-1' }]],
    ]);
  });

  it('finds the service of an alert by its labels', () => {
    const places = (row: Record<string, string>) =>
      [...alertsOfServices(graph, [{ alertname: 'Slow', value: 1, ...row }]).keys()].map(placeOf);
    expect(places({ service_name: 'cart', cluster: 'eu' })).toEqual(['eu/cart']);
    expect(places({ job: 'shop/cart' })).toEqual(['eu/cart', 'us/cart']);
    expect(places({ service_name: 'cart', service_namespace: 'other' })).toEqual([]);
    expect(places({ server: 'cart', server_service_namespace: 'shop', server_cluster: 'us' })).toEqual(['us/cart']);
    expect(places({ instance: 'x' })).toEqual([]);
  });
});
