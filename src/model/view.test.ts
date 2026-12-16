import { Service, ServiceMapOptions } from '../types';
import { groupExceptions } from './exceptions';
import { exploreUrl, logLabels, logql, logsDrilldownUrl, traceLogql, tracesDrilldownUrl } from './links';
import { namesOf } from './names';
import { attributesOf, exceptionQuery, relationQuery } from './traceql';
import { defaultView, fromParam, toParam } from './urlState';

const defaults = defaultView({ groupBy: ['service_namespace'], direction: 'LR', compare: 'off' } as ServiceMapOptions);

describe('URL', () => {
  it('contains only the changes and reads them again', () => {
    expect(toParam(defaults, defaults)).toBeNull();
    const view = {
      ...defaults,
      onlyErrors: true,
      focus: { id: 'x', steps: 2, direction: 'callers' as const },
      groups: { all: true, open: [], closed: [['eu', 'shop']] },
      filters: [{ label: 'service', operator: '=' as const, value: 'a' }],
    };
    const param = toParam(view, defaults)!;
    expect(Object.keys(JSON.parse(param)).sort()).toEqual(['filters', 'focus', 'groups', 'onlyErrors']);
    expect(fromParam(param, defaults)).toEqual(view);
  });

  it('can remove the focus of the panel options', () => {
    const options = { ...defaults, focus: { job: 'shop/cart', steps: 1 } };
    expect(toParam(options, options)).toBeNull();
    expect(toParam({ ...options, focus: null }, options)).toBe('{"focus":null}');
    expect(fromParam('{"focus":null}', options).focus).toBeNull();
    expect(fromParam('{"onlyErrors":true}', options).focus).toEqual({ job: 'shop/cart', steps: 1 });
    expect(toParam({ ...defaults, focus: null }, defaults)).toBeNull();
  });

  it('ignores values that are not valid', () => {
    for (const param of ['', '{', '[]', '"x"', 'null', undefined]) {
      expect(fromParam(param, defaults)).toEqual(defaults);
    }
    const bad = {
      groupBy: [5],
      direction: 'XX',
      compare: 5,
      filters: [{ label: 'a b', operator: '+', value: '' }],
      focus: { id: 'x', steps: -1, direction: 5 },
      groups: { open: 'x', closed: [[5]] },
    };
    expect(fromParam(JSON.stringify(bad), defaults)).toEqual({ ...defaults, focus: { id: 'x', steps: 1 } });
  });
});

describe('TraceQL', () => {
  const service = (name: string, more: Partial<Service> = {}) =>
    ({ name, namespace: 'shop', kind: 'service', identities: [{ name, labels: {} }], rate: 1, ...more }) as Service;

  const none = attributesOf([]);

  it('finds the calls between two services', () => {
    expect(relationQuery(service('web'), service('cart'), false, [], none)).toBe(
      '{ resource.service.name = "web" && resource.service.namespace = "shop" && (kind = client || kind = producer) } &> ' +
        '{ resource.service.name = "cart" && resource.service.namespace = "shop" && (kind = server || kind = consumer) }'
    );
  });

  it('limits the calls to the group when the attribute is known', () => {
    const eu = {
      identities: [{ name: 'cart', labels: { k8s_cluster_name: 'eu', team: 'a', service_namespace: 'shop' } }],
    };
    expect(
      relationQuery(
        service('user', { kind: 'client' }),
        service('cart', eu),
        false,
        [],
        attributesOf(['k8s.cluster.name'])
      )
    ).toBe(
      '{ resource.service.name = "cart" && resource.service.namespace = "shop" && resource.k8s.cluster.name = "eu" && (kind = server || kind = consumer) && nestedSetParent < 0 }'
    );
  });

  it('finds an error of the caller or the callee', () => {
    const query = relationQuery(service('web'), service('cart'), true, [], none);
    expect(query).toMatch(/^\(.* status = error } &> .*\) \|\| \(.* &> .* status = error }\)$/);
  });

  it('finds a callee without spans with the peer attributes', () => {
    const database = service('orders', { kind: 'database', namespace: '' });
    expect(relationQuery(service('cart'), database, false, ['db.name', 'server.address'], none)).toBe(
      '{ resource.service.name = "cart" && resource.service.namespace = "shop" && (kind = client || kind = producer) && (span.db.name = "orders" || span.server.address = "orders") }'
    );
  });
});

describe('links', () => {
  const cart = {
    name: 'cart',
    kind: 'service',
    rate: 1,
    identities: [{ name: 'cart', labels: { service_namespace: 'a|b', cluster: 'eu' } }],
  } as unknown as Service;

  it('writes the query in the Explore URL', () => {
    const url = new URL(
      `http://x${exploreUrl('/grafana', { uid: 't', type: 'tempo' }, { query: '{ a = "b" }' }, 1, 2)}`
    );
    expect(url.pathname).toBe('/grafana/explore');
    expect(JSON.parse(url.searchParams.get('panes')!).map.queries[0].query).toBe('{ a = "b" }');
  });

  it('opens the logs with the labels that Loki has', () => {
    const names = namesOf(['service_name', 'service_namespace']);
    const labels = logLabels(names, cart)!;
    expect(logql(names, labels)).toBe('{service_name="cart", service_namespace="a|b"}');
    const url = new URL(`http://x${logsDrilldownUrl('', 'loki', labels, 1, 2)}`);
    expect(url.pathname).toBe('/a/grafana-lokiexplore-app/explore/service/cart/logs');
    expect(url.searchParams.getAll('var-filters')).toEqual(['service_name|=|cart', 'service_namespace|=|a__gfp__b']);
    expect(logLabels(namesOf(['job']), cart)).toBeUndefined();
  });

  it('finds the logs of a trace', () => {
    expect(traceLogql(namesOf(['service.name']), ['cart', 'a.b'], '1f')).toBe(
      '{"service.name"=~"cart|a\\\\.b"} | label_format log_line_contains_trace_id=`{{ contains "1f" __line__ }}`' +
        ` | log_line_contains_trace_id="true" or trace_id="${'0'.repeat(30)}1f"`
    );
  });

  it('opens the traces of a service with its attributes', () => {
    const url = new URL(
      `http://x${tracesDrilldownUrl('', 'tempo', cart, attributesOf(['service.name', 'service.namespace']), true, 1, 2)}`
    );
    expect(url.searchParams.getAll('var-filters')).toEqual([
      'resource.service.name|=|cart',
      'resource.service.namespace|=|a__gfp__b',
    ]);
    expect(url.searchParams.get('var-metric')).toBe('errors');
  });
});

describe('exceptions', () => {
  it('groups messages that differ only in numbers', () => {
    const span = (time: number, message: string) => ({
      startTimeUnixNano: `${time}000000`,
      attributes: [
        { key: 'exception.type', value: { stringValue: 'TimeoutError' } },
        { key: 'exception.message', value: { stringValue: message } },
      ],
    });
    const traces = [
      { traceID: 'a', spanSets: [{ spans: [span(5, 'order 17 timed out'), span(1, 'other')] }] },
      { traceID: 'b', spanSets: [{ spans: [span(9, 'order 18 timed out')] }] },
    ];
    const [first, second] = groupExceptions({ traces });
    expect(first).toMatchObject({ message: 'order 18 timed out', count: 2, traceId: 'b', time: 9 });
    expect(second).toMatchObject({ message: 'other', count: 1 });
    expect(groupExceptions({})).toEqual([]);
    const cart = { name: 'cart', namespace: '', kind: 'service', identities: [] } as unknown as Service;
    expect(exceptionQuery(cart, first, attributesOf([]))).toBe(
      '{ resource.service.name = "cart" && event.exception.type = "TimeoutError" && event.exception.message =~ "(?s)order .* timed out" }'
    );
  });
});
