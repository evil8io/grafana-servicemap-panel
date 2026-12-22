import { Service, ServiceMapOptions } from '../types';
import { groupExceptions, latestOf } from './exceptions';
import { causeAttributes } from './spanMetrics';
import { exploreUrl, logLabels, logql, logsDrilldownUrl, traceLogql, tracesDrilldownUrl } from './links';
import { labelTitles, namesOf } from './names';
import {
  anySpanInGroup,
  attributesOf,
  callsToHosts,
  causeQuery,
  compareRelation,
  exceptionQuery,
  hostsInTraces,
  relationExceptions,
  relationQuery,
  serviceExceptions,
  slowRelation,
  withoutSplitNames,
} from './traceql';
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
    expect(fromParam(JSON.stringify(bad), defaults)).toEqual({ ...defaults, focus: { id: 'x', steps: 0 } });
    expect(fromParam('{"focus":{"group":[5]},"causes":"x","causeLabels":1}', defaults)).toEqual(defaults);
  });

  it('keeps a focus on a group and the choice of the causes', () => {
    const view = {
      ...defaults,
      causes: 'all' as const,
      causeLabels: false,
      focus: { group: ['eu', 'shop'], steps: 0 },
    };
    expect(fromParam(toParam(view, defaults), defaults)).toEqual(view);
  });
});

describe('label titles', () => {
  it('makes the names readable, with and without dots', () => {
    const title = labelTitles(['k8s_cluster_name', 'service_namespace', 'k8s_namespace_name', 'team']);
    expect(['k8s_cluster_name', 'service_namespace', 'k8s.namespace.name', 'team', 'name'].map(title)).toEqual([
      'Kubernetes cluster',
      'Service namespace',
      'Kubernetes namespace',
      'Team',
      'Name',
    ]);
  });

  it('keeps the names of two labels that would look the same', () => {
    const title = labelTitles(['team', 'team_name', 'team.name', 'region']);
    expect(['team', 'team_name', 'region'].map(title)).toEqual(['team', 'team_name', 'Region']);
  });
});

describe('TraceQL', () => {
  const service = (name: string, more: Partial<Service> = {}) =>
    ({ name, namespace: 'shop', kind: 'service', identities: [{ name, labels: {} }], rate: 1, ...more }) as Service;

  const none = attributesOf([]);

  it('splits the query for the hosts, because Tempo groups by at most 5 attributes', () => {
    const queries = hostsInTraces('{ x }', ['a', 'b', 'c', 'd', 'e', 'f']);
    expect(queries.map((q) => q.split(' by ')[1])).toEqual(['(span.a, span.b, span.c, span.d, span.e)', '(span.f)']);
    expect(queries[1]).toBe('{ x } && { (kind = client || kind = producer) && (span.f != nil) } | rate() by (span.f)');
    expect(hostsInTraces('{ x }', [])).toEqual([]);
  });

  it('finds the traces of a group only with the attributes of all its labels', () => {
    const labels = { k8s_cluster_name: 'eu', service_namespace: 'shop' };
    expect(anySpanInGroup(labels, attributesOf(['k8s.cluster.name']))[0]).toBe(
      '{ resource.k8s.cluster.name = "eu" && resource.service.namespace = "shop" && (kind = server || kind = consumer) }'
    );
    expect(anySpanInGroup(labels, none)).toEqual([]);
  });

  it('finds the calls between two services', () => {
    expect(relationQuery(service('web'), service('cart'), false, [], none)).toBe(
      '{ resource.service.name = "web" && resource.service.namespace = "shop" && (kind = client || kind = producer) } &> ' +
        '{ resource.service.name = "cart" && resource.service.namespace = "shop" && (kind = server || kind = consumer) }'
    );
  });

  it('finds the calls to a database with spans in the spans of its callers', () => {
    const host = '10.0.0.7:5432';
    const orders = service('orders', {
      calledAsDatabase: true,
      identities: [
        { name: host, labels: {}, side: 'server' },
        { name: 'orders', labels: { service_namespace: 'shop' } },
      ],
    });
    const [web, user] = [service('web'), service('user', { kind: 'client' })];
    const peers = ['peer.service'];
    const caller = `span.peer.service = "${host}"`;
    const [slow, compared] = [slowRelation, compareRelation].map((query) => query(web, orders, 1, peers, none));
    for (const query of [
      relationQuery(web, orders, true, peers, none),
      relationExceptions(web, orders, peers, none),
      serviceExceptions(orders, peers, none),
      exceptionQuery(orders, { type: 'Timeout', message: '' }, peers, none),
      callsToHosts([orders, web, user], peers)[0],
      slow,
      compared,
    ]) {
      expect(query).toContain(caller);
      expect(query).toContain('span.network.peer.address = "10.0.0.7"');
      expect(query).not.toContain('resource.service.name = "orders"');
    }
    // A client without spans and a proxy do not have a client span.
    expect(relationQuery(user, orders, true, peers, none)).toContain('resource.service.name = "orders"');
    expect(relationQuery(web, orders, true, peers, none, undefined, { fromTraces: true })).toContain(
      'resource.service.name = "orders"'
    );
    const other = service('billing', { kind: 'database' });
    expect(callsToHosts([orders, other], peers)).toEqual(callsToHosts([other, orders], peers));
    expect(callsToHosts([web, user], peers)).toEqual([]);
  });

  it('finds the consumers of a broker with and without spans of its own', () => {
    const loose = { name: 'nats', labels: {}, side: 'client' as const };
    const worker = '{ resource.service.name = "worker" && resource.service.namespace = "shop" && ';
    const silent = relationQuery(
      service('nats', { kind: 'broker', identities: [loose] }),
      service('worker'),
      false,
      [],
      none
    );
    expect(silent).toBe(`${worker}(kind = server || kind = consumer) && nestedSetParent < 0 }`);
    const own = { name: 'nats', labels: { service_namespace: 'shop' } };
    const broker = (...identities: Array<typeof own | typeof loose>) =>
      relationQuery(service('nats', { kind: 'broker', identities }), service('worker'), false, [], none);
    expect(broker(own)).toContain('resource.service.name = "nats"');
    expect(broker(own)).not.toContain('nestedSetParent');
    expect(broker(own, loose)).toBe(`(${broker(own)}) || ${silent}`);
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
    const span = new URL(`http://x${exploreUrl('', { uid: 't', type: 'tempo' }, { query: 'abc' }, 1, 2, 'def')}`);
    expect(JSON.parse(span.searchParams.get('panes')!).map.panelsState).toEqual({
      trace: { spanId: 'def', expandSpan: true },
    });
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
        ` | log_line_contains_trace_id="true" or trace_id="${'0'.repeat(30)}1f"` +
        ' | json | logfmt | drop __error__, __error_details__'
    );
  });

  it('opens the traces of a service with its attributes', () => {
    const url = new URL(
      `http://x${tracesDrilldownUrl('', 'tempo', cart, attributesOf(['service.name', 'service.namespace']), 'errors', 1, 2)}`
    );
    expect(url.searchParams.getAll('var-filters')).toEqual([
      'resource.service.name|=|cart',
      'resource.service.namespace|=|a__gfp__b',
    ]);
    expect(url.searchParams.get('var-metric')).toBe('errors');
    expect(url.searchParams.get('actionView')).toBe('traceList');
    expect(tracesDrilldownUrl('', 'tempo', cart, attributesOf([]), 'duration', 1, 2)).toContain(
      'var-metric=duration&actionView=comparison'
    );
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
    expect(exceptionQuery(cart, first, [], attributesOf([]))).toBe(
      '{ resource.service.name = "cart" && event.exception.type = "TimeoutError" && event.exception.message =~ "(?s)order .* timed out" }'
    );
  });

  const spanOf = (time: number, attributes: Record<string, string>) => ({
    startTimeUnixNano: `${time}000000`,
    attributes: Object.entries(attributes).map(([key, stringValue]) => ({ key, value: { stringValue } })),
  });

  it('shows the status message of a span without an exception and counts each trace once', () => {
    const text = (ms: number) => ({ statusMessage: `read timed out after ${ms} ms` });
    const traces = [
      {
        traceID: 'a',
        spanSets: [{ spans: [spanOf(2, text(250)), spanOf(3, { ...text(250), 'error.type': 'timeout' })] }],
      },
      { traceID: 'b', spanSets: [{ spans: [spanOf(9, text(251)), spanOf(8, { 'error.type': '503' })] }] },
    ];
    const errors = groupExceptions({ traces });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ type: 'timeout', status: true, count: 2, traceId: 'b' });
    const redis = { name: 'redis', namespace: '', kind: 'database', identities: [{ name: 'redis', labels: {} }] };
    expect(exceptionQuery(redis as unknown as Service, errors[0], ['peer.service'], attributesOf([]))).toBe(
      '{ (kind = client || kind = producer) && (span.peer.service = "redis") && status = error && statusMessage =~ "(?s)read timed out after .* ms" }'
    );
  });

  it('finds the last span with an error, so that a link can open it', () => {
    const text = { statusMessage: 'timeout' };
    const spans = [
      { ...spanOf(1, text), spanID: 'server' },
      { ...spanOf(2, { ...text, 'error.type': 'nil' }), spanID: 'client' },
    ];
    expect(groupExceptions({ traces: [{ traceID: 'a', spanSets: [{ spans }] }] })).toMatchObject([
      { type: '', traceId: 'a', trace: { id: 'a', span: 'client' } },
    ]);
    expect(latestOf({ traces: [{ traceID: 'a', spanSets: [{ spans }] }] })).toMatchObject({ id: 'a', span: 'client' });
    expect(latestOf({})).toBeUndefined();
  });

  it('groups messages that differ only in the values of JSON', () => {
    const message = (bidder: string) => `Cannot read {"bidder":"${bidder}","id":"a-b"} at row 1`;
    const spans = ['user-254', '', 'web'].map((x, i) => spanOf(i, { statusMessage: message(x) }));
    const errors = groupExceptions({ traces: spans.map((x, i) => ({ traceID: `${i}`, spanSets: [{ spans: [x] }] })) });
    expect(errors).toMatchObject([{ count: 3 }]);
    // The search of one message also finds the other messages.
    const cart = { name: 'cart', namespace: '', kind: 'service', identities: [] } as unknown as Service;
    for (const status of ['user-254', ''].map((x) => ({ type: '', message: message(x), status: true }))) {
      expect(exceptionQuery(cart, status, [], attributesOf([]))).toContain(
        JSON.stringify('(?s)Cannot read \\{"bidder":".*","id":".*"\\} at row .*')
      );
    }
  });

  it('adds a status message with the text of an exception to the exception', () => {
    const exception = { 'exception.type': 'urllib.error.HTTPError', 'exception.message': 'HTTP Error 500' };
    const traces = [
      { traceID: 'a', spanSets: [{ spans: [spanOf(1, { statusMessage: 'HTTPError: HTTP Error 500' })] }] },
      { traceID: 'b', spanSets: [{ spans: [spanOf(2, { statusMessage: 'HTTP Error 500' }), spanOf(3, exception)] }] },
    ];
    const errors = groupExceptions({ traces });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ type: 'urllib.error.HTTPError', count: 2, traceId: 'b' });
    expect(errors[0].status).toBeUndefined();
  });

  it('finds the calls to a database that has an IP address as its name', () => {
    const database = (name: string, kind = 'database') =>
      serviceExceptions(
        { name, namespace: '', kind, identities: [{ name, labels: {} }] } as unknown as Service,
        ['peer.service'],
        attributesOf([])
      );
    expect(database('10.0.0.7:6379')).toContain(
      '(span.peer.service = "10.0.0.7:6379" || (span.network.peer.address = "10.0.0.7" && ' +
        '(span.network.peer.port = 6379 || span.network.peer.port = "6379") && span.server.address = nil && span.peer.service = nil))'
    );
    expect(database('fd00::7:6379')).toContain('span.network.peer.address = "fd00::7"');
    expect(database('redis.shop')).not.toContain('network.peer.address');
    expect(database('10.0.0.7:6379', 'external')).not.toContain('network.peer.address');
  });

  it('searches the calls of the callers for a service without spans', () => {
    const service = (kind: string) =>
      ({ name: 'db', namespace: '', kind, identities: [{ name: 'db', labels: {} }] }) as unknown as Service;
    expect(serviceExceptions(service('database'), ['peer.service'], attributesOf([]))).toContain(
      '{ (kind = client || kind = producer) && (span.peer.service = "db") && (event:name = "exception" || '
    );
    // Without a condition for the name, the search would return the errors of all services.
    expect(serviceExceptions(service('database'), [], attributesOf([]))).toBe('');
    expect(serviceExceptions(service('client'), ['peer.service'], attributesOf([]))).toBe('');
  });
});

describe('causeQuery', () => {
  it('finds the failed requests with the labels of a row', () => {
    const cart = { name: 'cart', namespace: '', kind: 'service', identities: [] } as unknown as Service;
    const names = namesOf(['error.type', 'http.response.status_code', 'rpc.status_code']);
    const row = { error_type: 'SqlError', http_response_status_code: '503', rpc_status_code: '', value: 1 };
    expect(causeQuery(cart, causeAttributes(row, names), attributesOf([]))).toBe(
      '{ resource.service.name = "cart" && (kind = server || kind = consumer) && status = error && span.error.type = "SqlError" && ' +
        '(span.http.response.status_code = 503 || span.http.response.status_code = "503") }'
    );
    // A row without values is for the requests without these attributes.
    expect(causeQuery(cart, causeAttributes({ value: 1 }, names), attributesOf([]))).toContain(
      'status = error && span.error.type = nil && span.http.response.status_code = nil && span.rpc.status_code = nil }'
    );
  });
});

describe('withoutSplitNames', () => {
  it('moves an attribute at the end of a block to the next block', () => {
    const query = (length: number) => `{ name != "${'a '.repeat(length)}" && span.error.type != "x y" }`;
    for (let length = 480; length < 520; length++) {
      const fixed = withoutSplitNames(query(length));
      const start = fixed.indexOf('span.error.type');
      expect(Math.floor(start / 1024)).toBe(Math.floor((start + 'span.error.type'.length) / 1024));
      expect(fixed.replace(/ +/g, ' ')).toBe(query(length).replace(/ +/g, ' '));
    }
    expect(withoutSplitNames(query(10))).toBe(query(10));
  });
});
