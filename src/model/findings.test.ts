import type { Series } from '../data/api';
import { Service, ServiceGraph } from '../types';
import { findings, onset } from './findings';
import { groupSlow, slowLimit } from './slow';

const MINUTE = 60000;
const limits = { warning: 1, critical: 5, slow: 1.5, verySlow: 3 };
const series = (values: Array<number | null>): Series => ({
  labels: {},
  times: values.map((_, i) => i * MINUTE),
  values,
});
const stats = (rate: number, failed: number, p95: number) => ({ rate, failed, p95, long: false });
const service = (now: ReturnType<typeof stats>, change: Partial<Service['change']>) =>
  ({
    id: 'cart',
    name: 'cart',
    kind: 'service',
    ...now,
    change: { isNew: false, errors: false, slower: 1, ...change },
  }) as Service;
const graph = { calls: [], services: new Map(), groups: new Map() } as ServiceGraph;
const text = { clock: (time: number) => `minute ${time / MINUTE}`, seconds: (x: number) => `${x} s` };

describe('onset', () => {
  it('finds the start of a lasting change', () => {
    expect(onset(series([1, 1, 9, 1, 1, 9, 9, null, 9, 9]), 5)).toBe(5 * MINUTE);
    expect(onset(series([9, 9, 9, 9, 9, 9]), 5)).toBe('before');
    expect(onset(series([1, 9, 9, 9, 1, 1, 1]), 5)).toBeUndefined();
    expect(onset(undefined, 5)).toBeUndefined();
  });
});

describe('findings', () => {
  it('explains a slow service', () => {
    const slow = service(stats(10, 0, 4), { slower: 400, earlier: stats(10, 0, 0.01) });
    const evidence = { p95: series([0.01, 0.01, 0.01, 4, 4, 4, 4]), p50: series([0.005, 0.005, 0.005, 2, 2, 2, 2]) };
    expect(findings(slow, graph, { origin: { kind: 'latency' } }, limits, evidence, text)).toEqual([
      'The slowdown likely starts here, not in a service it calls.',
      'More than 100× slower since minute 3.',
      'Most calls are slow: p50 is 2 s.',
      'Throughput is about the same as before, so extra load is unlikely to be the cause.',
    ]);
  });

  it('explains a service that fails and is slow after a rollout', () => {
    const both = service(stats(30, 9, 1), { errors: true, slower: 2, earlier: stats(10, 0, 0.5) });
    const events = [{ time: 2 * MINUTE, kind: 'version' as const, text: 'Version 2' }];
    const evidence = { errors: series([0, 0, 0, 30, 30, 30]), p95: series([0.5, 0.5, 0.5, 1, 1, 1]), events };
    expect(findings(both, graph, undefined, limits, evidence, text)).toEqual([
      'More errors since minute 3, right after the rollout of version 2 at minute 2.',
      '2.0× slower since minute 3, right after the rollout of version 2 at minute 2.',
      'Throughput is 3.0× higher than before, so extra load may be the cause.',
    ]);
  });

  it('does not explain a healthy service', () => {
    expect(findings(service(stats(10, 0, 1), {}), graph, undefined, limits, {}, text)).toEqual([]);
  });
});

describe('slow operations', () => {
  it('groups the spans by their operation', () => {
    const span = (name: string, seconds: number, more: Record<string, string> = {}) => ({
      name,
      startTimeUnixNano: '1',
      durationNanos: String(seconds * 1e9),
      attributes: Object.entries(more).map(([key, stringValue]) => ({ key, value: { stringValue } })),
    });
    const query = (id: number) => ({ 'db.query.text': `SELECT * FROM users WHERE id = ${id}`, 'http.route': 'nil' });
    const traces = [
      { traceID: 'a', spanSets: [{ spans: [span('SELECT', 1, query(1)), span('GET /', 1, { 'http.route': '/' })] }] },
      { traceID: 'b', spanSets: [{ spans: [span('SELECT', 3, { ...query(22), status: 'error' })] }] },
    ];
    expect(groupSlow({ traces })).toMatchObject([
      { name: 'SELECT', detail: 'SELECT * FROM users WHERE id = 1', count: 2, failed: 1, max: 3, traceId: 'b' },
      { name: 'GET /', detail: '', count: 1, failed: 0, median: 1 },
    ]);
    expect(groupSlow({})).toEqual([]);
  });

  it('uses the earlier latency as the limit', () => {
    expect(slowLimit(service(stats(1, 0, 4), { slower: 4, earlier: stats(1, 0, 1) }), limits)).toBe(1.5);
    expect(slowLimit(service(stats(1, 0, 4), {}), limits)).toBe(4);
  });
});
