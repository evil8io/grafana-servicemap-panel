import { attributeTitle, COMPARED_VALUES, differences, TraceSeries, withoutTexts } from './compare';
import { attributesOf, compareCalls, compareRelation, slowRelation } from './traceql';
import { Service } from '../types';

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
      { attribute: 'span.http.route', value: '/tape', slow: 0.3, other: 0, atMost: false, same: [] },
      { attribute: 'span.error.type', value: 'timeout', slow: 0.15, other: 0, atMost: false, same: [] },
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

  it('limits the share of a value that Tempo did not return', () => {
    const others = Object.fromEntries(Array.from({ length: COMPARED_VALUES }, (_, i) => [`pod-${i}`, 192]));
    const series = answer({ 'resource.k8s.pod.name': [{ rare: 200 }, others] });
    expect(differences(series, '')).toMatchObject([{ value: 'rare', other: 0, atMost: false }]);
    // The total has 80 more calls than the values in the answer.
    const cut = series.map((s) => (s.value === 1920 ? { ...s, value: 2000 } : s));
    expect(differences(cut, '')).toMatchObject([{ value: 'rare', other: 0.04, atMost: true }]);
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

  it('removes the texts for the Assistant', () => {
    const shares = { slow: 0.5, other: 0, atMost: false };
    const text = { attribute: 'span.db.query.text', value: 'SELECT 1' };
    const table = { attribute: 'span.db.collection.name', value: 'orders' };
    const list = [
      { ...text, ...shares, same: [table] },
      { attribute: 'statusMessage', value: 'secret', ...shares, same: [] },
    ];
    expect(withoutTexts(list, 'withoutExceptions')).toEqual([{ ...table, ...shares, same: [] }]);
    expect(withoutTexts(list, 'on')).toBe(list);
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
      '{ resource.service.name = "api" && (kind = server || kind = consumer) } | compare({ duration > 40000us }, 10)'
    );
    expect(compareCalls(db, 0.01, ['server.address'], attributes)).toBe(
      '{ (kind = client || kind = producer) && (span.server.address = "db") } | compare({ duration > 10000us }, 10)'
    );
    expect(compareRelation(web, api, 0.03, [], attributes)).toBe(
      '{ resource.service.name = "web" && (kind = client || kind = producer) } > ' +
        '{ resource.service.name = "api" && (kind = server || kind = consumer) } | compare({ duration > 30000us }, 10)'
    );
    expect(compareCalls(service('user', 'client'), 1, [], attributes)).toBe('');
  });

  it('keeps the search for the slow calls of a relation', () => {
    expect(slowRelation(web, api, 0.03, [], attributes)).toMatch(
      /^\{ .*"web".* \} > \{ .*"api".* && duration > 30000us \} \| select\(/
    );
  });
});
