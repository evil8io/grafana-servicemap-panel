import { inSameGroup, restartEvents, versionEvents } from './events';

const series = (labels: Record<string, string>, values: Array<number | null>) => ({
  labels,
  values,
  times: values.map((_, i) => i * 60),
});

describe('events', () => {
  it('finds a version that appears in the time range', () => {
    const events = versionEvents([
      series({ service_version: '1.0' }, [2, 2, 1, null]),
      series({ service_version: '1.1' }, [null, null, 1, 2]),
      series({ service_version: '1.1', pod: 'b' }, [null, 1, 1, 1]),
    ]);
    expect(events).toEqual([{ time: 60, kind: 'version', text: 'Version 1.1' }]);
  });

  it('does not report the versions at the start', () => {
    expect(versionEvents([series({ service_version: '1.0' }, [1]), series({ service_version: '2.0' }, [1])])).toEqual(
      []
    );
    expect(versionEvents([])).toEqual([]);
  });

  it('finds restarts and their reason', () => {
    const pod = { pod: 'cart-1', container: 'cart' };
    const restarts = [series(pod, [0, 1, 1, null, 2]), series({ pod: 'cart-2', container: 'cart' }, [3, 3, 4])];
    const oom = [series(pod, [0, 0, 1, 1, 0])];
    expect(restartEvents(restarts, oom)).toEqual([
      { time: 60, kind: 'oom', text: 'Out of memory: cart in cart-1' },
      { time: 240, kind: 'restart', text: 'Restart: cart in cart-1' },
      { time: 120, kind: 'restart', text: 'Restart: cart in cart-2' },
    ]);
  });

  it('keeps only the rows of the same group', () => {
    expect(inSameGroup({ k8s_cluster_name: 'eu' }, { k8s_cluster_name: 'eu', team: 'a' })).toBe(true);
    expect(inSameGroup({ k8s_cluster_name: 'us' }, { k8s_cluster_name: 'eu' })).toBe(false);
  });
});
