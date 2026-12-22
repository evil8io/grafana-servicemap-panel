// Sends synthetic traces of a web shop as OTLP/HTTP JSON. No dependencies.
//
// Settings (environment variables):
//   OTLP_ENDPOINT            default http://collector:4318/v1/traces
//   TRACES_PER_SECOND        default 20, traces of the shop
//   EXTRA_SERVICES           default 0, number of extra random services (load test)
//   EXTRA_TRACES_PER_SECOND  default min(EXTRA_SERVICES, 300), traces through the extra services
import { randomBytes } from 'node:crypto';

const ENDPOINT = process.env.OTLP_ENDPOINT || 'http://collector:4318/v1/traces';
const TPS = Number(process.env.TRACES_PER_SECOND || 20);
const EXTRA = Number(process.env.EXTRA_SERVICES || 0);
const EXTRA_TPS = Number(process.env.EXTRA_TRACES_PER_SECOND ?? Math.min(EXTRA, 300));

const KIND = { SERVER: 2, CLIENT: 3, PRODUCER: 4, CONSUMER: 5 }; // SPAN_KIND_*
const STATUS = { UNSET: 0, OK: 1, ERROR: 2 }; // STATUS_CODE_*

const CLUSTERS = {
  'prod-eu': { provider: 'aws', region: 'eu-west-1' },
  'prod-us': { provider: 'azure', region: 'eastus' },
};

// name, namespace, language, team, cost center, only cluster (optional)
const SERVICES = [
  ['shop-pages', 'storefront', 'webjs', 'team-web', 'cc-1002'],
  ['api-gateway', 'storefront', 'go', 'team-edge', 'cc-1001'],
  ['web-frontend', 'storefront', 'nodejs', 'team-web', 'cc-1002'],
  ['session-service', 'storefront', 'java', 'team-web', 'cc-1002'],
  ['cart-service', 'checkout', 'java', 'team-checkout', 'cc-2001'],
  ['checkout-service', 'checkout', 'java', 'team-checkout', 'cc-2001'],
  ['order-service', 'checkout', 'java', 'team-checkout', 'cc-2001'],
  ['catalog-service', 'catalog', 'go', 'team-catalog', 'cc-3001'],
  ['inventory-service', 'catalog', 'go', 'team-catalog', 'cc-3001'],
  ['pricing-service', 'catalog', 'python', 'team-catalog', 'cc-3001'],
  ['search-service', 'catalog', 'python', 'team-search', 'cc-3002'],
  ['payment-service', 'payments', 'java', 'team-payments', 'cc-4001'],
  ['fraud-service', 'payments', 'python', 'team-payments', 'cc-4001'],
  ['auth-service', 'platform', 'go', 'team-platform', 'cc-5001'],
  ['user-service', 'platform', 'nodejs', 'team-platform', 'cc-5001'],
  ['notification-service', 'platform', 'nodejs', 'team-platform', 'cc-5002'],
  ['email-worker', 'platform', 'python', 'team-platform', 'cc-5002', 'prod-eu'],
  ['recommendation-service', 'analytics', 'python', 'team-data', 'cc-6001', 'prod-eu'],
  ['reporting-service', 'analytics', 'java', 'team-data', 'cc-6001', 'prod-eu'],
];

const rnd = (a, b) => a + Math.random() * (b - a);
// Skewed towards the lower bound, like a latency.
const lat = ([a, b]) => a + (b - a) * Math.pow(Math.random(), 2.2);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const hex = (n) => randomBytes(n).toString('hex');

const instances = {}; // "cluster/name" -> resource info
const byCluster = { 'prod-eu': [], 'prod-us': [] };

const podName = (name, release) => `${name}-${(0x5c7d + release * 4099 + name.length * 257).toString(16)}-x2k9p`;

function addInstance(cluster, name, ns, lang, team, cost) {
  const c = CLUSTERS[cluster];
  const inst = {
    cluster,
    name,
    ns,
    attrs: {
      'service.name': name,
      'service.namespace': ns,
      'service.version': `1.${(name.length * 7) % 10}.${(name.charCodeAt(0) + cluster.length) % 20}`,
      'service.instance.id': podName(name, 0),
      'k8s.pod.name': podName(name, 0),
      'deployment.environment.name': 'production',
      'k8s.cluster.name': cluster,
      'k8s.namespace.name': ns,
      'cloud.provider': c.provider,
      'cloud.region': c.region,
      'telemetry.sdk.language': lang,
      'team.name': team,
      'cost.center': cost,
    },
    spans: [],
    logs: [],
    release: 0,
    restarts: 0,
    oom: 0,
  };
  instances[`${cluster}/${name}`] = inst;
  byCluster[cluster].push(inst);
}

for (const [name, ns, lang, team, cost, only] of SERVICES) {
  for (const cluster of Object.keys(CLUSTERS)) {
    if (!only || only === cluster) {
      addInstance(cluster, name, ns, lang, team, cost);
    }
  }
}

// ---- Dependencies that have no spans ----
const DBS = {
  catalogDb: {
    system: 'postgresql',
    ns: 'catalog',
    host: 'catalog-db.catalog.svc.cluster.local',
    port: 5432,
    op: 'SELECT',
    err: 0.004,
    w: [1, 12],
  },
  inventoryDb: {
    system: 'postgresql',
    ns: 'inventory',
    host: 'inventory-db.catalog.svc.cluster.local',
    port: 5432,
    op: 'SELECT',
    err: 0,
    w: [1, 8],
  },
  ordersDb: {
    system: 'postgresql',
    ns: 'orders',
    host: 'orders-db.checkout.svc.cluster.local',
    port: 5432,
    op: 'INSERT',
    err: 0,
    w: [2, 18],
  },
  paymentsDb: {
    system: 'postgresql',
    ns: 'payments',
    host: 'payments-db.payments.svc.cluster.local',
    port: 5432,
    op: 'INSERT',
    err: 0,
    w: [2, 15],
  },
  usersDb: {
    system: 'mysql',
    ns: 'users',
    host: 'users-db.platform.svc.cluster.local',
    port: 3306,
    op: 'SELECT',
    err: 0,
    w: [1, 9],
  },
  warehouseDb: {
    system: 'postgresql',
    ns: 'warehouse',
    host: 'warehouse-db.analytics.svc.cluster.local',
    port: 5432,
    op: 'SELECT',
    err: 0,
    w: [20, 120],
  },
  opensearch: {
    system: 'opensearch',
    ns: 'products',
    host: 'opensearch.catalog.svc.cluster.local',
    port: 9200,
    op: 'search',
    err: 0,
    w: [3, 40],
  },
  redis: {
    system: 'redis',
    ns: '0',
    host: 'redis.platform.svc.cluster.local',
    port: 6379,
    op: 'GET',
    err: 0,
    w: [0.2, 2],
  },
  // The client does not send an address, so Tempo has only the type as the name.
  memcached: { system: 'memcached', op: 'get', err: 0, w: [0.1, 1] },
};
const EXT = {
  stripe: { host: 'api.stripe.example', method: 'POST', path: '/v1/charges', err: 0.03, w: [60, 260] },
  mailer: { host: 'api.mailer.example', method: 'POST', path: '/v3/send', err: 0.01, w: [40, 180] },
};
const DNS = {
  legacyPricing: {
    host: 'legacy-pricing.catalog.svc.cluster.local',
    method: 'GET',
    path: '/legacy/price',
    port: 80,
    w: [5, 40],
  },
};
const MSG = {
  ordersCreated: { system: 'kafka', topic: 'orders.created', consumer: 'ordersConsume' },
  // The message does not contain the trace ID, so the consumer starts its own trace.
  userLogin: { system: 'nats', topic: 'user.login', consumer: 'loginConsume', broker: 'nats', ns: 'platform' },
};

// ---- Handlers (the server side of a call) ----
// err.rate is the share of failed calls. calls run in order. p is the chance of a call.
// xcluster is the chance that a call in prod-eu goes to the same service in prod-us.
const http = (svc, method, route, o = {}) => ({ svc, proto: 'http', method, route, work: [1, 5], ...o });
const grpc = (svc, rpc, o = {}) => ({ svc, proto: 'grpc', rpc, work: [1, 6], ...o });

const H = {
  gwProducts: http('api-gateway', 'GET', '/api/products', {
    calls: [{ h: 'authValidate', p: 0.5 }, { h: 'catList' }, { h: 'recoList', p: 0.3 }],
  }),
  gwHome: http('api-gateway', 'GET', '/', { calls: [{ h: 'webHome' }] }),
  gwSearch: http('api-gateway', 'GET', '/api/search', { calls: [{ h: 'searchQuery' }] }),
  gwCheckout: http('api-gateway', 'POST', '/api/checkout', { calls: [{ h: 'authValidate' }, { h: 'chkCreate' }] }),
  gwLogin: http('api-gateway', 'POST', '/api/login', { calls: [{ h: 'authLogin' }] }),
  gwReport: http('api-gateway', 'GET', '/api/reports/sales', { calls: [{ h: 'repSales' }] }),
  gwStream: http('api-gateway', 'GET', '/api/events/stream', { calls: [{ h: 'streamServe' }] }),

  webHome: http('web-frontend', 'GET', '/page/home', { work: [5, 25], calls: [{ h: 'sessionGet' }, { h: 'catList' }] }),
  sessionGet: http('session-service', 'GET', '/sessions/{id}', { calls: [{ db: 'redis' }, { db: 'memcached' }] }),

  catList: http('catalog-service', 'GET', '/products', {
    work: [2, 8],
    calls: [{ db: 'catalogDb' }, { h: 'invCheck' }, { h: 'priceList' }],
  }),
  catBatch: http('catalog-service', 'GET', '/products/batch', { calls: [{ db: 'catalogDb' }] }),
  // gRPC relation with about 6 % errors.
  invCheck: grpc('inventory-service', 'shop.inventory.v1.Inventory/CheckStock', {
    work: [2, 8],
    err: { rate: 0.06, grpc: [14, 4] },
    calls: [{ db: 'inventoryDb' }],
  }),
  priceList: http('pricing-service', 'GET', '/prices', {
    work: [2, 10],
    calls: [{ dns: 'legacyPricing' }, { h: 'invLevels', p: 0.5 }],
  }),
  // pricing-service calls inventory-service, which calls pricing-service back.
  invLevels: http('inventory-service', 'GET', '/stock/levels', { calls: [{ h: 'priceReorder', p: 0.5 }] }),
  priceReorder: http('pricing-service', 'GET', '/prices/reorder', { work: [1, 4] }),
  searchQuery: http('search-service', 'GET', '/search', {
    work: [3, 15],
    calls: [{ db: 'memcached' }, { db: 'opensearch' }, { h: 'catBatch', p: 0.6 }],
  }),
  recoList: http('recommendation-service', 'GET', '/recommendations', { work: [5, 30], calls: [{ h: 'catBatch' }] }),
  repSales: http('reporting-service', 'GET', '/reports/sales', { work: [10, 80], calls: [{ db: 'warehouseDb' }] }),

  // checkout-service sends some payments to prod-us.
  chkCreate: http('checkout-service', 'POST', '/checkout', {
    work: [3, 12],
    err: { rate: 0.01, http: [500] },
    abort: true,
    calls: [{ h: 'cartGet' }, { h: 'payCharge', xcluster: 0.1 }, { h: 'orderCreate' }],
  }),
  cartGet: http('cart-service', 'GET', '/cart/{id}', { calls: [{ db: 'redis' }] }),
  // Relation with about 8 % errors.
  payCharge: http('payment-service', 'POST', '/payments/charge', {
    work: [5, 20],
    err: { rate: 0.08, http: [503, 503, 500] },
    calls: [{ h: 'fraudScore' }, { ext: 'stripe' }, { db: 'paymentsDb' }],
  }),
  fraudScore: grpc('fraud-service', 'shop.fraud.v1.FraudService/Score', { work: [4, 25] }),
  // Relation with about 2 % errors.
  orderCreate: http('order-service', 'POST', '/orders', {
    work: [3, 10],
    err: { rate: 0.02, http: [500, 503] },
    calls: [{ db: 'ordersDb' }, { msg: 'ordersCreated' }],
  }),
  ordersConsume: {
    svc: 'notification-service',
    proto: 'consumer',
    topic: 'orders.created',
    work: [3, 15],
    calls: [{ h: 'emailSend' }],
  },
  emailSend: http('email-worker', 'POST', '/emails', { work: [3, 12], calls: [{ ext: 'mailer' }] }),

  authLogin: http('auth-service', 'POST', '/auth/login', {
    work: [5, 20],
    calls: [{ h: 'userGet' }, { h: 'authValidate' }, { msg: 'userLogin' }],
  }),
  loginConsume: {
    svc: 'user-service',
    proto: 'consumer',
    system: 'nats',
    topic: 'user.login',
    broker: 'nats',
    work: [2, 8],
    calls: [{ db: 'usersDb' }],
  },
  // auth-service calls itself.
  authValidate: http('auth-service', 'POST', '/auth/validate', { work: [1, 4], calls: [{ db: 'redis' }] }),
  userGet: http('user-service', 'GET', '/users/{id}', { calls: [{ db: 'usersDb' }] }),

  // Stream of 2 to 4 hours.
  streamServe: http('notification-service', 'GET', '/events/stream', { long: [2 * 3600e3, 4 * 3600e3] }),
};

// ---- Extra random services for a load test ----
const extraByCluster = { 'prod-eu': [], 'prod-us': [] };
const clusterNames = Object.keys(CLUSTERS);
for (let i = 0; i < EXTRA; i++) {
  const cluster = clusterNames[i % 2];
  const name = `extra-svc-${String(i).padStart(4, '0')}`;
  const ns = `extra-ns-${String(Math.floor(i / 10) % 40).padStart(2, '0')}`;
  addInstance(
    cluster,
    name,
    ns,
    pick(['go', 'java', 'python', 'nodejs']),
    `team-extra-${i % 25}`,
    `cc-9${String(i % 50).padStart(3, '0')}`
  );
  extraByCluster[cluster].push(name);
}
function buildExtraHandlers() {
  for (const cluster of clusterNames) {
    const names = extraByCluster[cluster];
    for (const name of names) {
      const calls = [];
      const n = Math.floor(rnd(0, 4));
      for (let k = 0; k < n; k++) {
        calls.push({ h: `x:${pick(names)}`, p: 0.8 });
      }
      if (Math.random() < 0.3) {
        calls.push({ db: 'redis' });
      }
      const err = Math.random() < 0.1 ? { rate: rnd(0.01, 0.1), http: [500, 503] } : undefined;
      H[`x:${name}`] = http(name, 'GET', `/api/${name}`, { work: [1, 15], err, calls });
    }
  }
}
buildExtraHandlers();

// ---- Span building ----
// Times are milliseconds relative to the start of the trace. They are shifted at the end.
const attr = (k, v) => {
  if (typeof v === 'number') {
    return Number.isInteger(v) ? { key: k, value: { intValue: String(v) } } : { key: k, value: { doubleValue: v } };
  }
  return { key: k, value: { stringValue: String(v) } };
};

function addSpan(tr, inst, { name, kind, parent, start, end, attrs, error, errMsg, exception }) {
  const span = {
    traceId: tr.traceId,
    spanId: hex(8),
    ...(parent ? { parentSpanId: parent.spanId } : {}),
    name,
    kind,
    _start: start,
    _end: end,
    attributes: Object.entries(attrs).map(([k, v]) => attr(k, v)),
    status: error ? { code: STATUS.ERROR, message: errMsg || 'error' } : { code: STATUS.UNSET },
  };
  if (exception) {
    const event = {
      'exception.type': exception[0],
      'exception.message': exception[1],
      'exception.stacktrace': stack(inst, exception),
    };
    span.events = [{ name: 'exception', _time: end, attributes: Object.entries(event).map(([k, v]) => attr(k, v)) }];
    inst.logs.push({ traceId: tr.traceId, spanId: span.spanId, text: `${exception[0]}: ${exception[1]}` });
  }
  inst.spans.push(span);
  tr.touched.add(inst);
  return span;
}

const EXCEPTIONS = [
  ['TimeoutError', () => `request timed out after ${1000 + Math.floor(Math.random() * 9000)} ms`],
  ['ConnectionRefusedError', () => 'connect ECONNREFUSED 10.0.12.7:5432'],
  ['ValidationError', () => `order ${10000 + Math.floor(Math.random() * 90000)} does not have a payment method`],
];
const exceptionOf = () => {
  const [type, message] = pick(EXCEPTIONS);
  return [type, message()];
};
const stack = (inst, [type, message]) =>
  [
    `${type}: ${message}`,
    `    at handle (/app/${inst.name}/src/handler.js:42:11)`,
    '    at next (/app/node_modules/router/index.js:118:5)',
    '    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)',
  ].join('\n');

const host = (inst) => `${inst.name}.${inst.ns}.svc.cluster.local`;
const GRPC_NAMES = { 4: 'DEADLINE_EXCEEDED', 14: 'UNAVAILABLE' };

// A server (or consumer) span and everything that it calls. Returns the end time and the result.
function runHandler(tr, parent, inst, h, t0, depth) {
  const failedHere = h.err ? Math.random() < h.err.rate : false;
  const work = lat(h.work);
  let cursor = t0 + work * 0.6;
  let childFailed = false;
  const placeholder = { spanId: hex(8) }; // children need the id before the span exists
  const calls = h.calls && depth < 7 ? (failedHere ? h.calls.slice(0, 1) : h.calls) : [];
  for (const call of calls) {
    if (call.p !== undefined && Math.random() > call.p) {
      continue;
    }
    const res = runCall(tr, placeholder, inst, call, cursor, depth + 1);
    cursor = res.end;
    if (res.failed) {
      childFailed = true;
      if (h.abort) {
        break;
      }
    }
  }
  cursor += work * 0.4;
  if (h.long) {
    cursor = Math.max(cursor, t0 + rnd(h.long[0], h.long[1]));
  }

  const failed = failedHere || (childFailed && Math.random() < 0.5);
  const attrs = {};
  let errMsg;
  let errType;
  if (h.proto === 'http') {
    const code = failed
      ? failedHere
        ? pick(h.err.http)
        : pick([500, 502, 503])
      : pick([200, 200, 200, 200, 201, 204]);
    attrs['http.request.method'] = h.method;
    attrs['http.route'] = h.route;
    attrs['url.scheme'] = 'http';
    attrs['http.response.status_code'] = code;
    if (failed) {
      errType = String(code);
      errMsg = `HTTP ${code}`;
    }
  } else if (h.proto === 'grpc') {
    const [service, method] = h.rpc.split('/');
    const code = failed ? (failedHere ? pick(h.err.grpc) : 14) : 0;
    attrs['rpc.system'] = 'grpc';
    attrs['rpc.service'] = service;
    attrs['rpc.method'] = method;
    attrs['rpc.grpc.status_code'] = code;
    if (failed) {
      errType = GRPC_NAMES[code] || String(code);
      errMsg = errType;
    }
  } else if (h.proto === 'consumer') {
    attrs['messaging.system'] = h.system ?? 'kafka';
    attrs['messaging.destination.name'] = h.topic;
    attrs['messaging.operation.type'] = 'process';
    if (h.broker) {
      attrs['peer.service'] = h.broker;
    }
  }
  if (errType) {
    attrs['error.type'] = errType;
  }
  const name = h.proto === 'grpc' ? h.rpc : h.proto === 'consumer' ? `${h.topic} process` : `${h.method} ${h.route}`;
  const span = addSpan(tr, inst, {
    name,
    kind: h.proto === 'consumer' ? KIND.CONSUMER : KIND.SERVER,
    parent,
    start: t0,
    end: cursor,
    attrs,
    error: failed,
    errMsg,
    exception: failedHere ? exceptionOf() : undefined,
  });
  span.spanId = placeholder.spanId;
  return { end: cursor, failed, attrs };
}

function runCall(tr, parent, inst, call, t, depth) {
  if (call.h) {
    const h = H[call.h];
    let cluster = inst.cluster;
    let cross = false;
    if (call.xcluster && cluster === 'prod-eu' && Math.random() < call.xcluster) {
      cluster = 'prod-us';
      cross = true;
    }
    const callee = instances[`${cluster}/${h.svc}`];
    if (!callee) {
      return { end: t, failed: false };
    }
    const net = cross ? rnd(55, 90) : rnd(0.2, 1.2);
    const clientId = hex(8);
    const res = runHandler(tr, { spanId: clientId }, callee, h, t + net, depth);
    const end = res.end + net;
    const attrs = { 'server.address': host(callee), 'server.port': 8080 };
    if (h.proto === 'grpc') {
      Object.assign(attrs, {
        'rpc.system': 'grpc',
        'rpc.service': h.rpc.split('/')[0],
        'rpc.method': h.rpc.split('/')[1],
        'rpc.grpc.status_code': res.attrs['rpc.grpc.status_code'],
      });
    } else {
      Object.assign(attrs, {
        'http.request.method': h.method,
        'url.full': `http://${host(callee)}:8080${h.route}`,
        'http.response.status_code': res.attrs['http.response.status_code'],
      });
    }
    if (res.failed) {
      attrs['error.type'] = res.attrs['error.type'];
    }
    const span = addSpan(tr, inst, {
      name: h.proto === 'grpc' ? h.rpc : `${h.method} ${h.route}`,
      kind: KIND.CLIENT,
      parent,
      start: t,
      end,
      attrs,
      error: res.failed,
      errMsg: res.attrs['error.type'] ? `error ${res.attrs['error.type']}` : undefined,
    });
    span.spanId = clientId;
    return { end, failed: res.failed };
  }
  if (call.db) {
    const d = DBS[call.db];
    const failed = Math.random() < d.err;
    const end = t + lat(d.w);
    addSpan(tr, inst, {
      name: d.host ? `${d.op} ${d.ns}` : d.op,
      kind: KIND.CLIENT,
      parent,
      start: t,
      end,
      attrs: {
        'db.system.name': d.system,
        'db.operation.name': d.op,
        ...(d.host
          ? {
              'db.namespace': d.ns,
              'db.query.text':
                d.op === 'INSERT' ? `INSERT INTO ${d.ns} VALUES ($1, $2, $3)` : `${d.op} * FROM ${d.ns} WHERE id = $1`,
              'server.address': d.host,
              'server.port': d.port,
            }
          : {}),
        ...(failed ? { 'error.type': 'timeout' } : {}),
      },
      error: failed,
      errMsg: 'timeout',
    });
    return { end, failed };
  }
  if (call.ext || call.dns) {
    const e = call.ext ? EXT[call.ext] : DNS[call.dns];
    const failed = Math.random() < (e.err || 0);
    const code = failed ? pick([500, 503]) : 200;
    const end = t + lat(e.w);
    addSpan(tr, inst, {
      name: `${e.method} ${e.path}`,
      kind: KIND.CLIENT,
      parent,
      start: t,
      end,
      attrs: {
        'http.request.method': e.method,
        'url.full': `${call.ext ? 'https' : 'http'}://${e.host}${e.path}`,
        'server.address': e.host,
        'server.port': e.port || 443,
        'http.response.status_code': code,
        ...(failed ? { 'error.type': String(code) } : {}),
      },
      error: failed,
      errMsg: `HTTP ${code}`,
    });
    return { end, failed };
  }
  if (call.msg) {
    const m = MSG[call.msg];
    const pEnd = t + rnd(1, 6);
    const producer = addSpan(tr, inst, {
      name: `${m.topic} publish`,
      kind: KIND.PRODUCER,
      parent,
      start: t,
      end: pEnd,
      attrs: {
        'messaging.system': m.system,
        'messaging.destination.name': m.topic,
        'messaging.operation.type': 'send',
        ...(m.broker ? { 'server.address': `${m.broker}.${m.ns}.svc.cluster.local`, 'server.port': 4222 } : {}),
      },
    });
    if (m.broker) {
      tr.next.push([inst.cluster, m.consumer]);
      return { end: pEnd, failed: false };
    }
    const h = H[m.consumer];
    const consumer = instances[`${inst.cluster}/${h.svc}`];
    if (consumer) {
      runHandler(tr, producer, consumer, h, pEnd + rnd(5, 60), depth);
    }
    return { end: pEnd, failed: false };
  }
  return { end: t, failed: false };
}

// Builds one trace from a root handler and returns the instances that got spans.
function buildTrace(cluster, rootKey, fromBrowser = false) {
  const inst = instances[`${cluster}/${H[rootKey].svc}`];
  // The traces of the consumers start after this one, because the loop below sets the time of all new spans.
  const tr = { traceId: hex(16), touched: new Set(), next: [] };
  const res = fromBrowser
    ? runCall(tr, null, instances[`${cluster}/shop-pages`], { h: rootKey }, 0, 0)
    : runHandler(tr, null, inst, H[rootKey], 0, 0);
  const now = BigInt(Date.now()) * 1000000n;
  const shift = now - BigInt(Math.round(res.end * 1e6));
  for (const i of tr.touched) {
    for (const s of i.spans) {
      if (s._start === undefined) {
        continue;
      }
      s.startTimeUnixNano = String(shift + BigInt(Math.round(s._start * 1e6)));
      s.endTimeUnixNano = String(shift + BigInt(Math.round(s._end * 1e6)));
      delete s._start;
      delete s._end;
      for (const e of s.events ?? []) {
        e.timeUnixNano = s.endTimeUnixNano;
        delete e._time;
      }
    }
  }
  tr.next.forEach(([c, key]) => buildTrace(c, key));
}

// ---- Traffic ----
const SCENARIOS = [
  ['gwProducts', 25],
  ['gwHome', 15],
  ['gwSearch', 15],
  ['gwCheckout', 15],
  ['gwLogin', 12],
  ['gwReport', 2],
];
const totalWeight = SCENARIOS.reduce((s, [, w]) => s + w, 0);
function pickScenario() {
  let r = Math.random() * totalWeight;
  for (const [k, w] of SCENARIOS) {
    if ((r -= w) < 0) {
      return k;
    }
  }
  return SCENARIOS[0][0];
}
const pickCluster = () => (Math.random() < 0.6 ? 'prod-eu' : 'prod-us');

const extraEntries = {};
function extraTrace(cluster) {
  const names = extraByCluster[cluster];
  if (!names.length) {
    return;
  }
  const target = pick(names);
  const key = `gwx:${target}`;
  extraEntries[key] ||= http('api-gateway', 'GET', '/api/extra', { calls: [{ h: `x:${target}` }] });
  H[key] = extraEntries[key];
  buildTrace(cluster, key);
}

async function send(signal, body) {
  try {
    const res = await fetch(ENDPOINT.replace(/traces$/, signal), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${await res.text()}`);
    }
  } catch (e) {
    const now = Date.now();
    if (now - (send.lastLog || 0) > 10000) {
      console.error(`export of ${signal} failed: ${e.message}`);
      send.lastLog = now;
    }
  }
}

async function flush() {
  const resourceSpans = [];
  for (const inst of Object.values(instances)) {
    if (!inst.spans.length) {
      continue;
    }
    resourceSpans.push({
      resource: { attributes: Object.entries(inst.attrs).map(([k, v]) => attr(k, v)) },
      scopeSpans: [{ scope: { name: 'servicemap-demo-generator' }, spans: inst.spans }],
    });
    inst.spans = [];
  }
  if (!resourceSpans.length) {
    return;
  }
  await send('traces', { resourceSpans });
}

function flushLogs() {
  const time = String(BigInt(Date.now()) * 1000000n);
  const list = Object.values(instances).filter((i) => i.logs.length);
  const resourceLogs = list.map((inst) => {
    const logRecords = inst.logs.map((l) => ({
      timeUnixNano: time,
      severityNumber: 17,
      severityText: 'ERROR',
      body: { stringValue: l.text },
      traceId: l.traceId,
      spanId: l.spanId,
    }));
    inst.logs = [];
    return {
      resource: { attributes: Object.entries(inst.attrs).map(([k, v]) => attr(k, v)) },
      scopeLogs: [{ logRecords }],
    };
  });
  return resourceLogs.length ? send('logs', { resourceLogs }) : undefined;
}

// The same metrics as kube-state-metrics, for the restarts of the pods and the namespace of the message broker.
const started = String(BigInt(Date.now()) * 1000000n);
function flushKubeMetrics() {
  const timeUnixNano = String(BigInt(Date.now()) * 1000000n);
  const point = (inst, value, more = {}) => ({
    asDouble: value,
    timeUnixNano,
    startTimeUnixNano: started,
    attributes: Object.entries({
      namespace: inst.ns,
      pod: inst.attrs['k8s.pod.name'],
      container: inst.name,
      'k8s.cluster.name': inst.cluster,
      ...more,
    }).map(([k, v]) => attr(k, v)),
  });
  const all = Object.values(instances).filter((i) => i.attrs['telemetry.sdk.language'] !== 'webjs');
  const brokers = Object.values(MSG).filter((m) => m.broker);
  const service = (cluster, { broker, ns }) => ({
    asDouble: 1,
    timeUnixNano,
    attributes: Object.entries({
      namespace: ns,
      service: broker,
      cluster_ip: '10.100.0.42',
      'k8s.cluster.name': cluster,
    }).map(([k, v]) => attr(k, v)),
  });
  const metrics = [
    {
      name: 'kube_service_info',
      gauge: { dataPoints: clusterNames.flatMap((c) => brokers.map((m) => service(c, m))) },
    },
    {
      name: 'kube_pod_container_status_restarts_total',
      sum: { aggregationTemporality: 2, isMonotonic: true, dataPoints: all.map((i) => point(i, i.restarts)) },
    },
    {
      name: 'kube_pod_container_status_last_terminated_reason',
      gauge: {
        dataPoints: all.filter((i) => i.restarts).map((i) => point(i, 1, { reason: i.oom ? 'OOMKilled' : 'Error' })),
      },
    },
  ];
  return send('metrics', {
    resourceMetrics: [
      {
        resource: { attributes: [attr('service.name', 'kube-state-metrics')] },
        scopeMetrics: [{ metrics: metrics.filter((m) => (m.sum ?? m.gauge).dataPoints.length) }],
      },
    ],
  });
}

function restart(inst, oom) {
  inst.restarts++;
  inst.oom = oom ? 1 : 0;
}

function release(inst) {
  const [major, minor, patch] = inst.attrs['service.version'].split('.');
  inst.release++;
  inst.attrs['service.version'] = `${major}.${minor}.${Number(patch) + 1}`;
  inst.attrs['k8s.pod.name'] = podName(inst.name, inst.release);
  inst.attrs['service.instance.id'] = inst.attrs['k8s.pod.name'];
  inst.restarts = 0;
  inst.oom = 0;
}

const TICK = 250;
let carry = 0;
let extraCarry = 0;
setInterval(() => {
  carry += (TPS * TICK) / 1000;
  while (carry >= 1) {
    carry--;
    // The other calls are from clients that do not send spans.
    buildTrace(pickCluster(), pickScenario(), Math.random() < 0.5);
  }
  extraCarry += (EXTRA_TPS * TICK) / 1000;
  while (extraCarry >= 1) {
    extraCarry--;
    extraTrace(pickCluster());
  }
  flush();
}, TICK);

// One long stream per cluster every 30 seconds.
setInterval(() => {
  for (const c of clusterNames) {
    buildTrace(c, 'gwStream');
  }
}, 30000);

setInterval(flushLogs, 2000);
setInterval(flushKubeMetrics, 15000);
// Changes in the services, for the events in the graphs.
const MINUTE = 60000;
setInterval(() => release(instances['prod-eu/payment-service']), 11 * MINUTE);
setInterval(() => restart(instances['prod-eu/payment-service'], true), 7 * MINUTE);
setInterval(() => restart(instances['prod-us/catalog-service'], false), 9 * MINUTE);
setTimeout(() => restart(instances['prod-eu/payment-service'], true), 2 * MINUTE);
setTimeout(() => release(instances['prod-eu/payment-service']), 4 * MINUTE);

console.log(
  `generator started: ${Object.keys(instances).length} services, ${TPS} traces/s, ${EXTRA} extra services, endpoint ${ENDPOINT}`
);
