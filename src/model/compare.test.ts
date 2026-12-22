import { attributeTitle, differences, TraceSeries, withoutTexts } from './compare';
import { askAboutService } from './explain';
import { attributesOf, compareCalls, compareRelation, slowRelation } from './traceql';
import { Service, ServiceGraph } from '../types';

type Counts = Record<string, number>;
const SLOW = 200;
const OTHER = 2000;

/** The answer of Tempo for these numbers of calls. Without a total, each call has the attribute. */
function answer(attributes: Record<string, [slow: Counts, other: Counts, type?: string]>, slow = SLOW, other = OTHER) {
  const all = { name: [{ call: slow }, { call: other }] as [Counts, Counts], ...attributes };
  return Object.entries(all).flatMap(([key, [slowCounts, otherCounts, type = 'stringValue']]) =>
    Object.entries({ selection: slowCounts, baseline: otherCounts }).flatMap(([side, counts]): TraceSeries[] => {
      const series = (meta: string, value: Record<string, unknown>, count: number) => ({
        labels: [
          { key: '__meta_type', value: { stringValue: meta } },
          { key, value },
        ],
        value: count,
      });
      const total = Object.values(counts).reduce((sum, x) => sum + x, 0);
      return [
        ...Object.entries(counts).map(([value, count]) =>
          series(side, { [value === 'nil' ? 'stringValue' : type]: value }, count)
        ),
        ...(total ? [series(`${side}_total`, { stringValue: 'nil' }, total)] : []),
      ];
    })
  );
}
const found = (...args: Parameters<typeof answer>) =>
  differences(answer(...args), '{ kind = server }')?.map((x) => `${x.attribute} = ${x.value}`);

describe('differences', () => {
  it('shows the share of all slow calls, also when only some calls have the attribute', () => {
    const series = answer({
      'span.http.route': [{ '/tape': 60, '/orders': 140 }, { '/orders': 2000 }],
      'span.error.type': [{ timeout: 30 }, {}],
    });
    expect(differences(series, '')).toEqual([
      { attribute: 'span.http.route', value: '/tape', slow: 0.3, other: 0, atLeast: false, atMost: false, same: [] },
      { attribute: 'span.error.type', value: 'timeout', slow: 0.15, other: 0, atLeast: false, atMost: false, same: [] },
    ]);
  });

  it('needs enough slow calls and enough other calls', () => {
    const pods = (slow: number, other: number) =>
      found({ 'resource.k8s.pod.name': [{ a: slow }, { a: other / 10, b: other * 0.9 }] }, slow, other);
    expect(pods(30, 2000)).toEqual(['resource.k8s.pod.name = a']);
    expect(pods(29, 2000)).toBeUndefined();
    expect(pods(2000, 20)).toBeUndefined();
    expect(differences([], '')).toBeUndefined();
  });

  it('ignores a small difference, a frequent value, and a difference that chance explains', () => {
    const version = (slow: number, other: number, calls = SLOW) =>
      found(
        {
          'resource.service.version': [
            { a: slow, b: calls - slow },
            { a: other, b: OTHER - other },
          ],
        },
        calls
      )!.filter((x) => x.endsWith('a'));
    expect(version(18, 0)).toEqual([]);
    expect(version(80, 580)).toEqual([]);
    expect(version(12, 400, 30)).toEqual([]);
    expect(version(80, 400)).toEqual([]);
    expect(version(100, 400)).toHaveLength(1);
    // The limit in the docs: 75 % of the slow calls for 50 % of the other calls.
    expect([version(149, 1000), version(150, 1000)].map((x) => x.length)).toEqual([0, 1]);
  });

  it('leaves out IDs, measurements, and values without a meaning', () => {
    const only = (value: string): [Counts, Counts] => [{ [value]: 150, x: 50 }, { x: 2000 }];
    const number = (value: string): [Counts, Counts, string] => [...only(value), 'intValue'];
    const uuid = 'ce9deee8-e40d-4bc2-a578-9f6489911e9b';
    expect(
      found({
        'span:childCount': number('1'),
        'span.http.response.body.size': number('147'),
        'span.network.peer.port': only('5432'),
        'span.thread.id': number('12'),
        'resource.k8s.replicaset.uid': only(uuid),
        'resource.container_id': only('3f9ad83cc1b24e0f'),
        'span.http.host': only('nil'),
        status: only('unset'),
      })
    ).toEqual([]);
    expect(found({ 'span.customer.id': only(uuid) })).toEqual([`span.customer.id = ${uuid}`]);
    expect(found({ 'span.http.response.status_code': number('503') })).toEqual([
      'span.http.response.status_code = 503',
    ]);
  });

  it('shows one row with the best name for attributes with the same shares', () => {
    const pod = (a: string, b: string, more = 0): [Counts, Counts] => [
      { [a]: 100 + more, [b]: 100 - more },
      { [a]: 200, [b]: 1800 },
    ];
    const series = answer({
      rootName: pod('order', 'other'),
      'resource.service_instance_id': pod('shop.api-1', 'shop.api-2'),
      'resource.k8s_pod_name': pod('api-1', 'api-2', 1),
      'resource.k8s.node.name': pod('node-1', 'node-2'),
    });
    const rows = differences(series, '')!;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ attribute: 'resource.k8s_pod_name', value: 'api-1' });
    expect(rows[0].same.map((x) => x.attribute)).toEqual([
      'resource.k8s.node.name',
      'resource.service_instance_id',
      'rootName',
    ]);
    const code = (value: string): [Counts, Counts] => [{ [value]: 100 }, {}];
    expect(found({ 'span.grpc.status_code': code('10'), 'span.rpc.status_code': code('ABORTED') })).toEqual([
      'span.rpc.status_code = ABORTED',
    ]);
    // Two pods with the same shares are two rows.
    const two = {
      'resource.k8s.pod.name': [
        { a: 80, b: 80, c: 40 },
        { a: 100, b: 100, c: 1800 },
      ] as [Counts, Counts],
    };
    expect(found(two)).toHaveLength(2);
  });

  it('shows at most five rows, with the largest difference first', () => {
    const routes = Object.fromEntries([28, 29, 30, 31, 32, 50].map((count) => [`/${count}`, count]));
    expect(found({ 'span.http.route': [routes, { '/': 2000 }] })).toEqual(
      [50, 32, 31, 30, 29].map((x) => `span.http.route = /${x}`)
    );
  });

  describe('when Tempo did not count all calls', () => {
    /** Tempo adds the three most frequent values of each part of the traces. */
    const merge = (parts: Counts[]) => {
      const counts: Counts = {};
      parts.forEach((part) =>
        Object.entries(part)
          .sort(([, a], [, b]) => b - a)
          .slice(0, 3)
          .forEach(([value, count]) => (counts[value] = (counts[value] ?? 0) + count))
      );
      const total = parts.flatMap((x) => Object.values(x)).reduce((sum, x) => sum + x, 0);
      return { counts, total };
    };
    const compared = (slow: Counts[], other: Counts[]) => {
      const [s, o] = [merge(slow), merge(other)];
      const totals: Record<string, number> = { selection_total: s.total, baseline_total: o.total };
      const pods = answer({ 'resource.k8s.pod.name': [s.counts, o.counts] }, s.total, o.total).map((x) => {
        const total = totals[String(x.labels?.[0].value?.stringValue)];
        return total ? { ...x, value: total } : x;
      });
      return differences(pods, '');
    };

    it('shows a value only when the difference is certain', () => {
      // Tempo reports pod "a" only for the first part: 60 of its 240 other calls.
      const other = [{ a: 60, b: 50, c: 50, d: 40 }, ...Array(3).fill({ a: 60, b: 70, c: 70, d: 70 })];
      const slow = (a: number) => [{ a, b: (200 - a) / 2, c: (200 - a) / 2 }];
      expect(compared(slow(80), other)).toEqual([]);
      const [row] = compared(slow(160), other)!;
      expect(row).toMatchObject({ value: 'a', slow: 0.8, atLeast: false, atMost: true });
      // The exact share is 240 of 1010 calls.
      expect(row.other).toBeGreaterThanOrEqual(240 / 1010);
      expect(row.other).toBeCloseTo((60 + 40 + 180) / 1010);
    });

    it('limits the share of a value that is not in the answer', () => {
      const other = Array(2).fill({ b: 400, c: 300, d: 200, a: 100 });
      expect(compared([{ a: 150, b: 50 }], other)).toMatchObject([
        { value: 'a', slow: 0.75, other: 0.1, atMost: true },
      ]);
    });

    it('has the lowest share of the slow calls', () => {
      const slow = [{ a: 100, b: 40, c: 30, d: 30 }];
      expect(compared(slow, [{ b: 1000, c: 500, d: 500 }])).toMatchObject([
        { value: 'a', slow: 0.5, other: 0, atLeast: true, atMost: false },
      ]);
    });
  });

  it('corrects the attributes that Tempo counts twice', () => {
    // The same span has the value and "nil".
    const twice = answer({
      'resource.service.name': [
        { nil: 200, web: 160, app: 40 },
        { nil: 2000, app: 2000 },
      ],
    });
    expect(differences(twice, '')).toMatchObject([{ value: 'web', slow: 0.8, other: 0 }]);
    // The number is wrong for a part of the spans, so the attribute is not there.
    const query = '{ span.server.address = "db" && span."peer-name" = "span.db.name" }';
    expect(differences(answer({ 'span.server.address': [{ db: 200 }, { other: 2000 }] }), query)).toEqual([]);
  });

  it('sends only the name of an attribute that can contain data', () => {
    const shares = { slow: 0.5, other: 0, atLeast: false, atMost: false };
    const row = (attribute: string, value = 'secret') => ({ attribute, value, ...shares, same: [] });
    const values = (names: string[]) =>
      withoutTexts(
        names.map((x) => row(x)),
        'withoutExceptions'
      )!.map((x) => x.value);
    const withData = [
      'statusMessage',
      'span.graphql.document',
      'span.graphql.source',
      'span.code.stacktrace',
      'span.otel.status_description',
      'span.db.query.text',
      'span.url.path',
      'span.customer.name',
      'span.name',
      'resource.k8s.pod.label.customer_name',
    ];
    expect(values(withData)).toEqual(withData.map(() => ''));
    const withoutData = [
      'name',
      'span.error.type',
      'span.http.route',
      'span.http.request.method',
      'span.rpc.grpc.status_code',
      'resource.service_version',
      'resource.k8s.pod.name',
      'resource.k8s_node_name',
    ];
    expect(values(withoutData)).toEqual(withoutData.map(() => 'secret'));
    expect(withoutTexts([row('statusMessage')], 'on')).toEqual([row('statusMessage')]);
  });

  it('gives the Assistant the name without the value, and the limits of the shares', () => {
    const row = { attribute: 'span.customer.name', value: '', slow: 0.8, other: 0.25, atLeast: true, atMost: true };
    const empty = { calls: [], services: new Map(), groups: new Map() } as unknown as ServiceGraph;
    const api = { name: 'api', rate: 1, failed: 0, p95: 1 } as Service;
    const { data } = askAboutService(empty, api, { from: 0, to: 1, differences: [{ ...row, same: [] }] });
    expect(data.attributesThatAreMoreFrequentInTheSlowCalls).toEqual([
      { attribute: 'span.customer.name', percentOfTheSlowCallsAtLeast: 80, percentOfTheOtherCallsAtMost: 25 },
    ]);
  });

  it('prefers a name that can go to the Assistant', () => {
    const shares = { slow: 0.5, other: 0, atLeast: false, atMost: false };
    const query = { attribute: 'span.db.query.text', value: 'SELECT 1' };
    const table = { attribute: 'span.db.collection.name', value: 'orders' };
    expect(withoutTexts([{ ...query, ...shares, same: [table] }], 'withoutExceptions')).toEqual([
      { ...table, ...shares, same: [{ ...query, value: '' }] },
    ]);
  });

  it('has a readable name for the fields of a span', () => {
    expect(['name', 'span.http.route', 'resource."my label"'].map(attributeTitle)).toEqual([
      'operation',
      'http.route',
      'my label',
    ]);
  });
});

describe('queries for the comparison', () => {
  const service = (name: string, kind: Service['kind'] = 'service') =>
    ({ name, namespace: '', kind, rate: 1, identities: [{ side: 'server', name, labels: {} }] }) as unknown as Service;
  const attributes = attributesOf([]);
  const [web, api, db] = [service('web'), service('api'), service('db', 'database')];

  it('compares the calls of a service, a database, and a relation', () => {
    expect(compareCalls(api, 0.04, [], attributes)).toBe(
      '{ resource.service.name = "api" && (kind = server || kind = consumer) } | compare({ duration > 40000us }, 50)'
    );
    expect(compareCalls(db, 0.01, ['server.address'], attributes)).toBe(
      '{ (kind = client || kind = producer) && (span.server.address = "db") } | compare({ duration > 10000us }, 50)'
    );
    expect(compareRelation(web, api, 0.03, [], attributes)).toBe(
      '{ resource.service.name = "web" && (kind = client || kind = producer) } > ' +
        '{ resource.service.name = "api" && (kind = server || kind = consumer) } | compare({ duration > 30000us }, 50)'
    );
    expect(compareCalls(service('user', 'client'), 1, [], attributes)).toBe('');
  });

  it('keeps the search for the slow calls of a relation', () => {
    expect(slowRelation(web, api, 0.03, [], attributes)).toMatch(
      /^\{ .*"web".* \} > \{ .*"api".* && duration > 30000us \} \| select\(/
    );
  });
});
