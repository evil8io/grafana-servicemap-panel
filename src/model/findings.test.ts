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
const stats = (rate: number, failed: number, p95: number | null) => ({ rate, failed, p95, long: false });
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
  it('explains a consumer that stopped', () => {
    const worker = { ...service(stats(0, 0, 0.1), {}), id: 'worker', name: 'worker', stopped: true };
    const call = {
      source: 'cart',
      target: 'worker',
      ...stats(0, 0, 0),
      callerP95: null,
      messages: true,
      stopped: true,
    };
    const average = { rate: 1.1, failed: 0, p95: null, long: false };
    const services = new Map([['cart', service(stats(5, 0, 0.1), {})]]);
    const lines = findings(worker, { ...graph, services, calls: [{ ...call, average }] }, undefined, limits, {}, text);
    expect(lines[0]).toBe(
      'worker does not receive messages now, but cart still sends them. Before, it received 1.1 per second.'
    );
    const usual = { rate: 2, last: 5 * MINUTE };
    const calls = [{ ...call, average, usual }];
    expect(findings(worker, { ...graph, services, calls }, undefined, limits, {}, text)[0]).toBe(
      'worker does not receive messages since about minute 5, but cart still sends them. Before, it received 2.0 per second.'
    );
  });

  it('explains the errors that only the callers see', () => {
    const healthy = { ...service(stats(10, 0, 0.1), {}), ownErrors: true };
    const call = { source: 'web', target: 'cart', ...stats(10, 2, 0.1), callerP95: null };
    expect(findings(healthy, { ...graph, calls: [call] }, undefined, limits, {}, text)).toEqual([
      'The callers see 20.0 % errors, but cart reports 0.0 %. For a caller, a timeout and HTTP 4xx are also errors.',
    ]);
  });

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

  it('compares the callers of a database', () => {
    const database = {
      ...service(stats(10, 0, 4), { slower: 400, earlier: stats(10, 0, 0.01) }),
      kind: 'database' as const,
    };
    const caller = (id: string, p95: number) => ({
      ...stats(1, 0, p95),
      source: id,
      target: 'cart',
      callerP95: null,
      change: { isNew: false, errors: false, slower: 1, earlier: stats(1, 0, 0.01) },
    });
    const linesOf = (own: Service, ...calls: Array<ReturnType<typeof caller>>) => {
      const services = new Map(calls.map((c) => [c.source, { id: c.source, name: c.source } as Service]));
      return findings(own, { ...graph, calls, services }, { origin: { kind: 'latency' } }, limits, {}, text).slice(
        0,
        2
      );
    };
    const lines = (...calls: Array<ReturnType<typeof caller>>) => linesOf(database, ...calls);
    const withSpans = { ...database, kind: 'service' as const, calledAsDatabase: true };
    const first = 'The callers of cart measured these values, not cart itself.';
    expect(linesOf(withSpans, caller('a', 4))[0]).toBe(first);
    expect(lines(caller('a', 4), caller('b', 3))).toEqual([
      first,
      'All 2 callers see the problem, which points to cart.',
    ]);
    expect(lines(caller('a', 4), caller('b', 0.01))).toEqual([
      first,
      'Only a of 2 callers sees the problem, which points to it and not to cart.',
    ]);
    expect(lines(caller('a', 4))).toEqual([
      first,
      'The cause can be cart, the network, or the connection pool of a caller.',
    ]);
  });

  it('compares the callers of a database with constant errors', () => {
    const before = { isNew: false, errors: false, slower: 1 };
    const database = {
      ...service(stats(10, 0.4, 1), { earlier: stats(10, 0.4, 1) }),
      kind: 'database' as const,
    };
    const calls = [4, 0].map((failed, i) => ({
      ...stats(5, failed / 10, 1),
      source: `caller ${i}`,
      target: 'cart',
      callerP95: null,
      change: { ...before, earlier: stats(5, failed / 10, 1) },
    }));
    const services = new Map(calls.map((c) => [c.source, { id: c.source, name: c.source } as Service]));
    expect(findings(database, { ...graph, calls, services }, undefined, limits, {}, text)).toEqual([
      'The callers of cart measured these values, not cart itself.',
      'Only caller 0 of 2 callers sees the problem, which points to it and not to cart.',
    ]);
  });

  it('does not blame a service when the calls to its callees explain most of its errors', () => {
    const failing = service(stats(40, 1, 0.1), {});
    const linesOf = (own: Service, ...failed: number[]) => {
      const calls = failed.map((x, i) => ({
        ...stats(20, x, 0.1),
        source: 'cart',
        target: `callee ${i}`,
        callerP95: null,
      }));
      const services = new Map(calls.map((c) => [c.target, { id: c.target, name: c.target } as Service]));
      return findings(own, { ...graph, calls, services }, { origin: { kind: 'errors' } }, limits, {}, text);
    };
    const lines = (...failed: number[]) => linesOf(failing, ...failed);
    const here = 'The errors likely start here, not in a service it calls.';
    expect(lines()).toEqual([here]);
    expect(lines(0.2, 0.1)).toEqual([here]);
    expect(lines(0.15, 0, 0.5)).toEqual([
      'The calls to callee 2 and callee 0 also fail, 0.65 per second. This can explain most of the 1.0 errors per second here.',
    ]);
    // A retry of the service itself is not a failed callee. Failed callees do not explain a slow service.
    const loop = { ...stats(20, 1, 0.1), source: 'cart', target: 'cart', callerP95: null };
    const own = new Map([['cart', failing]]);
    expect(
      findings(failing, { ...graph, calls: [loop], services: own }, { origin: { kind: 'errors' } }, limits, {}, text)
    ).toEqual([here]);
    const callee = { ...loop, target: 'stock' };
    const two = new Map([...own, ['stock', { id: 'stock', name: 'stock' } as Service]]);
    expect(
      findings(failing, { ...graph, calls: [callee], services: two }, { origin: { kind: 'latency' } }, limits, {}, text)
    ).toEqual(['The slowdown likely starts here, not in a service it calls.']);
    // Only the callers of the service see the errors.
    expect(linesOf(service(stats(40, 0, 0.1), {}), 4)).toEqual([here]);
    expect(linesOf(service(stats(0.004, 0.004, 0.1), {}), 0.004)[0]).toContain('fail, <0.01 per second');
  });

  it('explains the limits of the pods, also for a service without errors', () => {
    const pods = [{ container: 'cart', memory: 1000, memoryShare: 0.95 }];
    expect(findings(service(stats(10, 0, 1), {}), graph, undefined, limits, { pods }, text)).toEqual([
      'The container cart uses 95 % of its memory limit. Above the limit, it restarts.',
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
    const quiet = { ...service(stats(0, 0, null), {}), average: stats(1, 0, 2) };
    expect(slowLimit(quiet, limits)).toBe(2);
  });
});
