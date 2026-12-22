import { askAboutService } from './explain';
import { namesOf } from './names';
import {
  containerLines,
  containersOf,
  ContainerUse,
  isLimited,
  podFindings,
  podMatchers,
  podQueries,
  podsOf,
  podsNote,
} from './pods';
import { Service, ServiceGraph } from '../types';

const row = (container: string, value: number | null) => ({ container, value });
const cart = (more: Partial<ContainerUse> = {}): ContainerUse => ({ container: 'cart', memory: 2 ** 27, ...more });
const texts = (x: ContainerUse) => containerLines(x).map((l) => `${l.name}: ${l.text}${l.high ? ' (high)' : ''}`);

describe('podsOf', () => {
  const info = (pod: string, namespace = 'shop') => ({ k8s_pod_name: pod, k8s_namespace_name: namespace });
  const old = Array.from({ length: 240 }, (_, i) => info(`cart-5${String(i).padStart(3, '0')}`));

  it('keeps the running pods in a list with many old pods', () => {
    const running = [info('cart-7b'), info('cart-7a')];
    const [{ pods }, ...others] = podsOf([...running, ...old], running);
    expect(others).toEqual([]);
    expect(pods).toHaveLength(200);
    expect(pods.slice(-2)).toEqual(['cart-7a', 'cart-7b']);
  });

  it('returns the same list for a service with few pods, also with a pod that does not send values now', () => {
    const rows = [info('cart-2'), info('web-1', 'a'), info('cart-1'), info('', 'shop')];
    const expected = [
      { namespace: 'a', pods: ['web-1'] },
      { namespace: 'shop', pods: ['cart-1', 'cart-2'] },
    ];
    expect(podsOf(rows)).toEqual(expected);
    expect(podsOf(rows, [info('cart-2')])).toEqual(expected);
  });
});

describe('podQueries', () => {
  const own = { service_namespace: 'shop', k8s_cluster_name: 'eu', team: '' };
  const pods = podMatchers([{ namespace: 'shop', pods: ['cart-1', 'cart-2.a'] }]);

  it('limits each metric to the pods in the group of the service', () => {
    const usage = namesOf(['namespace', 'pod', 'container', 'k8s.cluster.name', 'team']);
    const limits = namesOf(['namespace', 'pod', 'container', 'k8s_cluster_name']);
    const queries = podQueries(pods, own, usage, limits);
    const container =
      'namespace="shop", pod=~"cart-1|cart-2\\\\.a", "k8s.cluster.name"="eu", container!="", container!="POD"';
    expect(queries.waiting).toBe(
      `max by (container) (rate(container_pressure_cpu_waiting_seconds_total{${container}}[5m]))`
    );
    expect(queries.memoryShare).toBe(
      `max by (container) (max by (namespace, pod, container) (container_memory_working_set_bytes{${container}}) / ` +
        'max by (namespace, pod, container) ({__name__=~"kube_pod_container_resource_limits|kube_pod_init_container_resource_limits", ' +
        'namespace="shop", pod=~"cart-1|cart-2\\\\.a", k8s_cluster_name="eu", resource="memory"}))'
    );
    // A sum counts a container twice when the metric has two series for it.
    expect(queries.cpu).toBe(
      `max by (container) (max by (namespace, pod, container) (rate(container_cpu_usage_seconds_total{${container}}[5m])))`
    );
    expect(queries.throttled).toBe(
      'max by (container) (' +
        `sum by (namespace, pod, container) (rate(container_cpu_cfs_throttled_periods_total{${container}}[5m])) / ` +
        `sum by (namespace, pod, container) (rate(container_cpu_cfs_periods_total{${container}}[5m])))`
    );
  });

  it('does not ask for the limits without kube-state-metrics, and reads each namespace', () => {
    const queries = podQueries(['namespace="a"', 'namespace="b"'], own, namesOf(['pod']));
    expect(Object.keys(queries)).toEqual(['memory', 'cpu', 'throttled', 'waiting']);
    expect(queries.memory).toContain('{namespace="a", container!="", container!="POD"} or container_memory');
  });
});

describe('containersOf', () => {
  it('combines the rows of each container', () => {
    const rows = {
      memory: [row('proxy', 1000), row('cart', 2000)],
      memoryShare: [row('cart', 0.95)],
      cpu: [row('cart', 0.5), row('stopped', 1)],
      cpuShare: [row('cart', Infinity), row('proxy', null)],
      throttled: [row('cart', NaN)],
      waiting: [row('cart', 0.001)],
    };
    const [first, second, ...others] = containersOf(rows, true);
    expect(others).toEqual([]);
    expect(first).toMatchObject({ container: 'cart', memoryShare: 0.95, noMemoryLimit: false, noCpuRequest: true });
    expect(first.throttled).toBeUndefined();
    expect(second).toMatchObject({ container: 'proxy', memory: 1000, noMemoryLimit: true, noCpuRequest: false });
  });

  it('does not say that there is no limit without kube-state-metrics', () => {
    const [use] = containersOf({ memory: [row('cart', 2 ** 27)], cpu: [row('cart', 0.25)] }, false);
    expect(texts(use)).toEqual(['Memory: 128 MiB', 'CPU: 0.25 cores']);
  });
});

describe('containerLines', () => {
  it('shows the shares, and the throttling only for a container that has it', () => {
    expect(texts(cart({ memoryShare: 0.112, cpuShare: 0.04, waiting: 0.00006 }))).toEqual([
      'Memory: 11 % of the limit',
      'CPU: 4.0 % of the request',
      'Waits for CPU: <0.1 % of the time',
    ]);
    expect(texts(cart({ memoryShare: 0.9, cpuShare: 2.4, throttled: 0.4, waiting: 0 }))).toEqual([
      'Memory: 90 % of the limit (high)',
      'CPU: 240 % of the request',
      'Throttled by the CPU limit: 40 % of the periods (high)',
      'Waits for CPU: 0 % of the time',
    ]);
  });

  it('shows the amount without a limit or a request', () => {
    expect(texts(cart({ cpu: 0.004, noMemoryLimit: true, noCpuRequest: true }))).toEqual([
      'Memory: 128 MiB, no limit',
      'CPU: <0.01 cores, no request',
    ]);
  });
});

describe('the limits of the panel', () => {
  it('starts at 90 % of the memory limit, and above 25 % of the CPU periods', () => {
    expect([0.899, 0.9].map((memoryShare) => isLimited(cart({ memoryShare })))).toEqual([false, true]);
    expect([0.25, 0.26].map((throttled) => isLimited(cart({ throttled })))).toEqual([false, true]);
    expect(isLimited(cart({ waiting: 1, cpuShare: 5 }))).toBe(false);
  });

  it('explains only the containers with a problem', () => {
    expect(podFindings([cart({ memoryShare: 0.93, throttled: 0.4 }), cart({ memoryShare: 0.5 })])).toEqual([
      'The container cart uses 93 % of its memory limit. Above the limit, it restarts.',
      'The container cart reaches its CPU limit in 40 % of the CPU periods. Then it waits, which can make the service slower.',
    ]);
  });
});

describe('podsNote', () => {
  it('shows the highest share, or the problem', () => {
    const proxy = cart({ container: 'proxy', memory: 2 ** 40, noMemoryLimit: true });
    expect(podsNote([proxy, cart({ memoryShare: 0.11 }), cart({ memoryShare: 0.05 })])).toBe(
      'memory 11 % of the limit'
    );
    expect(podsNote([cart(), proxy])).toBe('memory 1 TiB, no limit');
    expect(podsNote([cart({ memoryShare: 0.5, throttled: 0.3 })])).toBe('CPU throttled in 30 % of the periods');
    expect(podsNote([cart({ memoryShare: 0.95, throttled: 0.3 })])).toBe('memory 95 % of the limit');
  });
});

describe('the facts for the Assistant', () => {
  it('contain the values of the pods', () => {
    const service = { id: 'cart', name: 'cart', kind: 'service', rate: 1, failed: 0, p95: 1 } as Service;
    const graph = { calls: [], services: new Map(), groups: new Map() } as ServiceGraph;
    const pods = [cart({ memoryShare: 0.93456, noCpuRequest: true, throttled: 0.4 })];
    expect(askAboutService(graph, service, { from: 0, to: 1, pods }).data).toMatchObject({
      highestUseOfAllPodsInTheLast5Minutes: [
        {
          container: 'cart',
          memoryPercentOfTheLimit: 93.5,
          cpuPercentOfTheRequest: 'no request',
          percentOfTheCpuPeriodsThrottledByTheCpuLimit: 40,
        },
      ],
    });
  });
});
