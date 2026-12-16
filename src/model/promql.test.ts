import { latency, matcherValue, parseMatchers, selectors, sideLabels, sumRate } from './promql';
import { inPath, namesOf } from './names';
import { candidates, causeText, errorCauses } from './spanMetrics';

const none = namesOf([]);

describe('selectors', () => {
  it('does not limit the relations without a filter', () => {
    expect(selectors(none, [])).toEqual(['']);
    expect(selectors(none, [], ' client_env="prod" ')).toEqual(['client_env="prod"']);
  });

  it('matches one of the two sides', () => {
    expect(selectors(none, [{ label: 'service_namespace', operator: '=', value: 'shop' }])).toEqual([
      'client_service_namespace="shop"',
      'server_service_namespace="shop"',
    ]);
  });

  it('excludes a service from both sides', () => {
    expect(
      selectors(none, [
        { label: 'service', operator: '!=', value: 'user' },
        { label: 'cluster', operator: '=~', value: 'eu.*' },
      ])
    ).toEqual([
      'client_cluster=~"eu.*", client!="user", server!="user"',
      'server_cluster=~"eu.*", client!="user", server!="user"',
    ]);
  });

  it('escapes the value', () => {
    expect(selectors(none, [{ label: 'service', operator: '!=', value: 'a"} or up{x="' }])[0]).toBe(
      'client!="a\\"} or up{x=\\"", server!="a\\"} or up{x=\\""'
    );
  });
});

describe('latency', () => {
  const window = { range: '60s' };

  it('removes the long calls from native histograms', () => {
    expect(
      latency('server', [''], window, ['server'], { native: true, suffix: '_seconds', limit: 60, buckets: [] })
    ).toBe(
      'histogram_quantile(0.95, sum by (server) (rate(traces_service_graph_request_server_seconds{}[60s])) </ 60)'
    );
  });

  it('uses the next bucket limit as the last bucket', () => {
    const classic = (limit: number) =>
      latency('server', ['a="b"'], window, [], {
        native: false,
        suffix: '_seconds',
        limit,
        buckets: ['10', '+Inf', '0.5', '2.5'],
      });
    expect(classic(2)).toContain('le=~"0\\\\.5|2\\\\.5"');
    expect(classic(2)).toContain('le="2.5"}[60s])), "le", "+Inf", "", "")');
    expect(classic(60)).toBe(
      'histogram_quantile(0.95, sum by (le) (rate(traces_service_graph_request_server_seconds_bucket{a="b"}[60s])))'
    );
  });

  it('writes the values of dashboard variables', () => {
    expect(matcherValue('a.b"c')).toBe('a.b\\"c');
    expect(matcherValue('a.b', { multi: true })).toBe('a\\\\.b');
    expect(matcherValue(['a.b', 'c'], { multi: true })).toBe('(a\\\\.b|c)');
  });

  it('adds the offset of an earlier period', () => {
    expect(sumRate('total', ['a="1"', 'b="1"'], { range: '60s', offset: '1d' }, ['client'])).toBe(
      'sum by (client) (rate(traces_service_graph_request_total{a="1"}[60s] offset 1d) or rate(traces_service_graph_request_total{b="1"}[60s] offset 1d))'
    );
  });
});

describe('span metrics', () => {
  it('knows the metric names of each source', () => {
    expect(candidates('auto', '')).toEqual([
      'traces.span.metrics.calls',
      'traces.span.metrics.calls_total',
      'traces_span_metrics_calls_total',
      'traces_span_metrics_calls',
      'traces_spanmetrics_calls_total',
      'traces_spanmetrics_calls',
    ]);
    expect(candidates('auto', 'span.metrics')).toEqual(['span.metrics.calls', 'span.metrics.calls_total']);
    expect(candidates('none', '')).toEqual([]);
  });

  it('writes the labels of each source', () => {
    const [dots] = candidates('otelDots', '');
    const [tempo] = candidates('tempo', '');
    const dotNames = namesOf(['service.name', 'service.namespace', 'span.kind', 'status.code', 'error.type']);
    expect(errorCauses(dots, dotNames, 'cart', { service_namespace: 'shop', other: 'x' }, '60s')).toBe(
      'topk(5, sum by ("error.type") (rate({"traces.span.metrics.calls", "service.name"="cart", "service.namespace"=~"|shop", ' +
        '"span.kind"=~"SPAN_KIND_SERVER|SPAN_KIND_CONSUMER", "status.code"="STATUS_CODE_ERROR"}[60s])) > 0)'
    );
    const names = namesOf(['service', 'service_namespace', 'cluster', 'span_kind', 'status_code', 'error_type']);
    expect(errorCauses(tempo, names, 'cart', { service_namespace: 'a.b', cluster: 'eu' }, '60s')).toContain(
      'sum by (error_type) (rate(traces_spanmetrics_calls_total{service="cart", service_namespace=~"|a\\\\.b", cluster=~"|eu"'
    );
  });

  it('describes a cause', () => {
    expect(causeText({ error_type: 'TimeoutError', http_response_status_code: '504' })).toBe('TimeoutError, HTTP 504');
    expect(causeText({ error_type: '500', http_response_status_code: '500' })).toBe('HTTP 500');
    expect(causeText({})).toBe('No error attribute');
  });
});

describe('names with dots', () => {
  const names = namesOf([
    'client',
    'server',
    'client_service.namespace',
    'server_service.namespace',
    'client_cloud.provider',
    'server_cloud.provider',
  ]);

  it('uses the names of the metric store', () => {
    expect(selectors(names, [{ label: 'cloud_provider', operator: '=', value: 'aws' }])).toEqual([
      '"client_cloud.provider"="aws"',
      '"server_cloud.provider"="aws"',
    ]);
    expect(sideLabels(names, ['cloud_provider']).server).toEqual([
      'server',
      '"server_service.namespace"',
      '"server_cloud.provider"',
    ]);
  });

  it('escapes a name in the path of the API', () => {
    expect(inPath('service_version')).toBe('service_version');
    expect(inPath('service.version_x')).toBe('U__service_2e_version__x');
  });
});

describe('parseMatchers', () => {
  it('reads the matchers of the service filter', () => {
    expect(
      parseMatchers('team="a b", "k8s.cluster.name"=~"eu|us", zone=~".*", project_name!~"\\\\b(x\\\\.y)"')
    ).toEqual([
      { label: 'team', operator: '=', value: 'a b' },
      { label: 'k8s_cluster_name', operator: '=~', value: 'eu|us' },
      { label: 'project_name', operator: '!~', value: '\\b(x\\.y)' },
    ]);
    expect(parseMatchers('')).toEqual([]);
    expect(parseMatchers('team=a')).toEqual([]);
  });

  it('keeps the value in the query', () => {
    const [filter] = parseMatchers('team=~"a\\\\.b"');
    expect(selectors(namesOf([]), [filter])).toEqual(['client_team=~"a\\\\.b"', 'server_team=~"a\\\\.b"']);
  });
});
