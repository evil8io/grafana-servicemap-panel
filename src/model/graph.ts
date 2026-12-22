import {
  Call,
  CardData,
  Change,
  EdgeData,
  Group,
  GroupState,
  Identity,
  Device,
  Kind,
  Marks,
  Origin,
  ProblemKind,
  Service,
  ServiceGraph,
  Stats,
  VisibleGraph,
} from '../types';
import { findHost, isMessagingSystem, KnownHosts, swapSides, UNKNOWN_CALLER, unnamedDatabase } from './hosts';
import { onSide } from './promql';
import { columnsOf, onlyOuterGroups, withoutRelations } from './placement';

export type Row = Record<string, string | number | null | undefined>;
export interface Tables {
  total: Row[];
  failed: Row[];
  serverP95: Row[];
  clientP95: Row[];
  serviceP95: Row[];
  /** The latency of the callees as their callers see it. A callee without spans has only this latency. */
  calleeP95: Row[];
}
export const NO_TABLES: Tables = { total: [], failed: [], serverP95: [], clientP95: [], serviceP95: [], calleeP95: [] };

export interface Limits {
  /** Percent of the calls. */
  warning: number;
  critical: number;
  /** Times the earlier latency. */
  slow: number;
  verySlow: number;
}

const KIND_GROUP: Partial<Record<Kind, string>> = {
  client: 'Clients',
  database: 'Databases',
  broker: 'Message brokers',
  external: 'External hosts',
};
export const DEVICE_TEXT: Record<Device, string> = { browser: 'Browser', mobile: 'Mobile app' };
const KIND_WORDS: Partial<Record<Kind, string>> = {
  client: 'clients',
  database: 'databases',
  broker: 'brokers',
  external: 'hosts',
};
const KUBERNETES_HOST = /^([^.]+)\.([^.]+)\.svc(?:\.[^:]+)?(?::\d+)?$/;
/** A host without spans is in the same location as its caller, but it can belong to another team. */
export const LOCATION = /cluster|cloud|region|zone|environment/;
/** The map closes more levels of groups until it has at most this number of cards. */
const MAX_CARDS = 80;

const text = (x: string | number | null | undefined) => (x === null || x === undefined ? '' : String(x));
const keyOf = (source: string, target: string) => JSON.stringify([source, target]);

export const errorShare = (s: Stats) =>
  s.rate === null ? null : s.rate ? Math.min(100, (100 * s.failed) / s.rate) : 0;
export const severity = (s: Stats, limits: Limits) => {
  const share = errorShare(s);
  return share === null ? 0 : s.quiet ? 1 : share >= limits.critical ? 3 : share >= limits.warning ? 2 : 1;
};

/** True when only the spans of the callers show the errors and the latency of the service. */
export const measuredByCallers = (s: Service) => s.kind !== 'service' || !!s.calledAsDatabase;
export type SpansOfCall = Pick<Call, 'fromTraces' | 'onlyCaller'>;
/** The same for one relation. A client without spans and a proxy do not have a client span, so the callee measures the call. */
export const relationMeasuredByCaller = (source: Service, target: Service, call: SpansOfCall = {}) =>
  target.kind !== 'service' ||
  ((!!target.calledAsDatabase || !!call.onlyCaller) && source.kind !== 'client' && !call.fromTraces);
/** With a larger share of database calls to itself, a service is an application with the name of its database. */
const MAX_SELF_SHARE = 0.1;

type Changed = Stats & { change?: Change };
export const slowLevel = (s: Changed, limits: Limits) => {
  const x = s.quiet ? 1 : (s.change?.slower ?? 1);
  return x >= limits.verySlow ? 3 : x >= limits.slow ? 2 : 0;
};
/** Errors at the same level as in the earlier period are normal for the service, so they count one level less. */
export const errorLevel = (s: Changed, limits: Limits) => {
  const level = severity(s, limits);
  return level > 1 && s.change?.earlier && !s.change.errors ? level - 1 : level;
};
/** 0 is unknown, 1 is healthy, 2 is a warning, 3 is critical. */
export const levelOf = (s: Changed, limits: Limits) =>
  s.stopped ? 3 : Math.max(errorLevel(s, limits), slowLevel(s, limits));
export const hasProblem = (s: Changed, limits: Limits) => severity(s, limits) > 1 || levelOf(s, limits) > 1;

/** True when the first labels are equal to the second labels, but some of them are absent. */
export const isPartOf = (part: Record<string, string>, all: Record<string, string>) =>
  Object.entries(part).some(([l, value]) => !value && all[l]) &&
  Object.entries(part).every(([l, value]) => !value || value === all[l]);

/**
 * The map puts the known hosts in their namespace. The reference contains the calls of the complete time range. With its
 * own calls, a short period could add the calls without a namespace to another service than the complete time range.
 */
export function buildServiceGraph(
  tables: Tables,
  groupBy: string[],
  hosts: KnownHosts[] = [],
  reference: Row[] = tables.total
): ServiceGraph {
  const services = new Map<string, Service>();
  const groups = new Map<string, Group>();

  const addGroups = (path: Array<{ label: string; value: string; kind?: Kind }>) => {
    let parent: string | null = null;
    return path.map(({ label, value, kind }, depth) => {
      const id: string = JSON.stringify([parent, label, value]);
      if (!groups.has(id)) {
        groups.set(id, { id, title: value, label, kind, depth, parent, groups: [], services: [] });
        if (parent) {
          groups.get(parent)!.groups.push(id);
        }
      }
      parent = id;
      return id;
    });
  };

  // A database client that uses HTTP sends a database span and an HTTP span for one call. Tempo then adds two relations.
  const pair = (row: Row) => JSON.stringify([row.client, row[`client_service_namespace`], row.server]);
  const databases = new Set([...reference, ...tables.total].filter((r) => r.connection_type === 'database').map(pair));

  // Without the labels of the caller and the callee, only the type of the relation shows which side sends spans.
  const hasLabels = (row: Row, side: 'client' | 'server') =>
    ['service_namespace', ...groupBy].some((l) => text(row[`${side}_${l}`]));
  const instrumented = new Set<string>();
  [...reference, ...tables.total].forEach((row) => {
    const type = text(row.connection_type);
    // Tempo gives the name "user" to a caller without spans.
    const virtualClient =
      type === 'virtual_node' && (row.virtual_node === 'client' || row.client === 'user' || hasLabels(row, 'server'));
    if (!virtualClient && !hasLabels(row, 'client')) {
      instrumented.add(text(row.client));
    }
    if ((type === '' || virtualClient) && !hasLabels(row, 'server')) {
      instrumented.add(text(row.server));
    }
  });

  // Tempo also adds a relation for a client span that contains the name of the callee, when the callee does not send a span.
  const hasSpanOfCallee = (row: Row) => {
    const type = text(row.connection_type);
    const named = row.virtual_node ? row.virtual_node === 'server' : hasLabels(row, 'client');
    return type !== 'database' && !(type === 'virtual_node' && named);
  };

  const labelsOfSide = (row: Row, side: 'client' | 'server') =>
    Object.fromEntries(['service_namespace', ...groupBy].map((l) => [l, text(row[`${side}_${l}`])]));
  // Spans can be without a namespace for a short time, for example after the start of a pod or a collector.
  const complete = new Map<string, Map<string, Record<string, string>>>();
  reference.forEach((row) =>
    (['client', 'server'] as const).forEach((side) => {
      const labels = labelsOfSide(row, side);
      if (labels.service_namespace) {
        const name = text(row[side]);
        complete.set(name, (complete.get(name) ?? new Map()).set(JSON.stringify(labels), labels));
      }
    })
  );
  const completeLabels = (row: Row, side: 'client' | 'server') => {
    const own = labelsOfSide(row, side);
    const found = [...(complete.get(text(row[side]))?.values() ?? [])].filter((all) => isPartOf(own, all));
    return !own.service_namespace && found.length === 1 ? found[0] : undefined;
  };

  const describe = (row: Row, side: 'client' | 'server') => {
    const raw = text(row[side]);
    const labels = groupBy.map((label) => ({ label, value: text(row[`${side}_${label}`]) }));
    const namespace = text(row[`${side}_service_namespace`]);
    const identity = {
      name: raw,
      labels: { service_namespace: namespace, ...Object.fromEntries(labels.map((l) => [l.label, l.value])) },
    };
    const known = { name: raw, namespace, labels, identity, kind: 'service' as Kind };
    if (hasLabels(row, side) || instrumented.has(raw)) {
      const all = completeLabels(row, side);
      return all
        ? {
            ...known,
            namespace: all.service_namespace,
            labels: groupBy.map((label) => ({ label, value: all[label] })),
          }
        : known;
    }
    if (side === 'client' && raw === UNKNOWN_CALLER) {
      return { ...known, kind: 'client' as Kind };
    }
    const type = text(row.connection_type);
    const kind: Kind =
      side === 'client'
        ? isMessagingSystem(raw)
          ? 'broker'
          : 'client'
        : type === 'messaging_system'
          ? 'broker'
          : type === 'database' || databases.has(pair(row))
            ? 'database'
            : 'external';
    // A host is a service without spans.
    const found = kind === 'external' || kind === 'client' ? ('host' as Kind) : kind;
    const view = side === 'client' ? swapSides(row) : row;
    const unnamed = kind === 'database' ? unnamedDatabase(view) : undefined;
    // The DNS name of a Kubernetes Service contains the namespace.
    const dns = raw.replace(/\.$/, '').match(KUBERNETES_HOST);
    const own =
      findHost(view, hosts) ?? unnamed ?? (dns ? { name: dns[1], namespace: dns[2], short: false } : undefined);
    // The peer attributes of a server span can contain the address of the service itself, which is not its caller. For a
    // message broker, the eBPF instrumentation counts each request as a message that the broker gets from itself.
    const isCallee =
      kind !== 'broker' &&
      side === 'client' &&
      own?.name === text(row.server) &&
      own.namespace === text(row.server_service_namespace);
    if (!own || isCallee) {
      return { ...known, kind };
    }
    const places = labels.map(({ label }) => {
      const value = text(view[`client_${label}`]);
      return {
        label,
        value:
          own === unnamed ? value : label.includes('namespace') ? own.namespace : LOCATION.test(label) ? value : '',
      };
    });
    const others = Object.fromEntries(places.filter((l) => l.value).map((l) => [l.label, l.value]));
    return {
      ...known,
      name: own.name,
      namespace: own.namespace,
      labels: places,
      kind: found,
      identity: { ...identity, side, ...(own.short ? { other: { service_namespace: own.namespace, ...others } } : {}) },
    };
  };

  const placeOf = (d: ReturnType<typeof describe>) => {
    const title = KIND_GROUP[d.kind];
    const own = d.labels.filter((l) => l.value);
    const path = title && !own.length ? [{ label: '', value: title, kind: d.kind }] : own;
    const id = JSON.stringify([
      ...path.map((p) => [p.label, p.value]),
      path.some((p) => p.label === 'service_namespace') ? '' : d.namespace,
      d.name,
    ]);
    return { id, path };
  };

  // All periods must use the same source for the values of a database, because a comparison of its own spans with the
  // spans of its callers shows a change that did not occur.
  const relations = new Map<
    string,
    { source: string; target: string; database: number; other: number; calleeSpans: boolean }
  >();
  reference.forEach((row) => {
    const [source, target] = (['client', 'server'] as const).map((side) => {
      const d = describe(row, side);
      return { id: placeOf(d).id, kind: d.kind };
    });
    // The root spans of a database do not have a caller, so they do not show how the other services call it.
    if (source.kind !== 'client') {
      const key = keyOf(source.id, target.id);
      const sum = relations.get(key) ?? {
        source: source.id,
        target: target.id,
        database: 0,
        other: 0,
        calleeSpans: false,
      };
      sum[row.connection_type === 'database' ? 'database' : 'other'] += Number(row.value) || 0;
      sum.calleeSpans = sum.calleeSpans || hasSpanOfCallee(row);
      relations.set(key, sum);
    }
  });
  /** The database calls of other services to each service, minus the calls that a database does not get. */
  const databaseCalls = new Map<string, number>();
  relations.forEach(({ source, target, database, other }) => {
    // One call can have a database span and an HTTP span, so only the rest of the HTTP calls are other calls. The nodes of a
    // database rarely send queries to each other, so each such query counts as many other calls.
    const calls = source === target ? -database / MAX_SELF_SHARE : database - Math.max(0, other - database);
    databaseCalls.set(target, (databaseCalls.get(target) ?? 0) + calls);
  });

  const serviceOf = (row: Row, side: 'client' | 'server'): Service => {
    const d = describe(row, side);
    const { id, path } = placeOf(d);
    let service = services.get(id);
    if (!service) {
      service = {
        id,
        name: d.name,
        namespace: d.namespace,
        kind: d.kind,
        rate: null,
        failed: 0,
        p95: null,
        long: false,
        out: 0,
        identities: [],
        path: addGroups(path.length || !groupBy.length ? path : [{ label: '', value: 'Without a group' }]),
      };
      services.set(id, service);
      if (service.path.length) {
        groups.get(service.path[service.path.length - 1])!.services.push(id);
      }
    }
    // A broker can also have spans of its own, for example from eBPF. The messages are more important than these requests.
    if (
      (service.kind === 'host' && ['service', 'broker', 'database'].includes(d.kind)) ||
      (service.kind === 'service' && d.kind === 'broker')
    ) {
      service.kind = d.kind;
    }
    // A database that also sends spans has pods and labels, as a service.
    if (service.kind === 'database' && d.kind === 'service') {
      service.kind = 'service';
    }
    const identity = JSON.stringify(d.identity);
    if (!service.identities.some((i) => JSON.stringify(i) === identity)) {
      const known = (i: Identity) => Object.values(i.labels).filter(Boolean).length;
      // The labels of the first identity limit the queries to one cluster.
      service.identities.push(d.identity);
      service.identities.sort((a, b) => known(b) - known(a));
    }
    return service;
  };

  // The relations of one database can have two types. They are the same calls, so the larger value counts.
  const add = (
    table: Row[],
    relation: (row: Row) => [Service, Service] | undefined,
    apply: (s: Service, t: Service, value: number) => void
  ) => {
    const sums = new Map<string, { s: Service; t: Service; types: Map<string, number> }>();
    table.forEach((row) => {
      const sides = typeof row.value === 'number' && Number.isFinite(row.value) ? relation(row) : undefined;
      if (sides) {
        const key = keyOf(sides[0].id, sides[1].id);
        const sum = sums.get(key) ?? { s: sides[0], t: sides[1], types: new Map() };
        const type = databases.has(pair(row)) ? text(row.connection_type) : '';
        sum.types.set(type, (sum.types.get(type) ?? 0) + (row.value as number));
        sums.set(key, sum);
      }
    });
    sums.forEach(({ s, t, types }) => {
      const values = [...types.values()];
      const isDatabase = t.kind !== 'service' || (databaseCalls.get(t.id) ?? 0) > 0;
      apply(s, t, isDatabase ? Math.max(...values) : values.reduce((sum, value) => sum + value, 0));
    });
  };

  const calls = new Map<string, Call>();
  add(
    tables.total,
    (row) => [serviceOf(row, 'client'), serviceOf(row, 'server')],
    (s, t, value) => {
      calls.set(keyOf(s.id, t.id), {
        source: s.id,
        target: t.id,
        rate: value,
        failed: 0,
        p95: null,
        callerP95: null,
        long: false,
      });
      t.rate = (t.rate ?? 0) + value;
      s.out += value;
    }
  );
  services.forEach((s) => {
    if (s.kind === 'service' && (databaseCalls.get(s.id) ?? 0) > 0) {
      s.calledAsDatabase = true;
    }
  });
  const withCalleeSpans = new Set<string>();
  calls.forEach((c, key) => {
    const target = services.get(c.target)!;
    if (target.kind === 'service' && !target.calledAsDatabase && relations.get(key)?.calleeSpans === false) {
      c.onlyCaller = true;
    } else {
      withCalleeSpans.add(c.target);
    }
  });
  // The other tables add values to the relations of the first table. They do not add a relation.
  const lookup = new Map<string, [Service, Service]>();
  tables.total.forEach((row) => {
    lookup.set(rowKey(row, groupBy), [serviceOf(row, 'client'), serviceOf(row, 'server')]);
  });
  // The relation to the broker and the relation to the consumer contain the same messages.
  const producers = new Set<Service>();
  tables.total
    .filter((row) => row.producer_spans)
    .forEach((row) => {
      const [source, broker] = lookup.get(rowKey(row, groupBy))!;
      producers.add(source);
      broker.producerSpans = true;
    });
  tables.total
    .filter((row) => row.connection_type === 'messaging_system')
    .forEach((row) => {
      const [source, target] = lookup.get(rowKey(row, groupBy))!;
      if (target.kind === 'service') {
        calls.get(keyOf(source.id, target.id))!.messages = true;
      }
      if (producers.has(source) && target.kind === 'service') {
        source.out -= Number(row.value) || 0;
      }
    });
  const existing = (row: Row) => lookup.get(rowKey(row, groupBy));
  add(tables.failed, existing, (s, t, value) => {
    calls.get(keyOf(s.id, t.id))!.failed += value;
    t.failed += value;
  });
  // The root spans of a database and the spans of its callers are the same calls, so the larger rate counts. Its own spans
  // often do not contain the errors, so the share of errors is from the callers.
  const isRoot = (c: Call) => services.get(c.source)!.kind === 'client';
  services.forEach((s) => {
    const own = s.calledAsDatabase ? [...calls.values()].filter((c) => c.target === s.id) : [];
    if (own.some(isRoot)) {
      const [root, called] = [true, false].map((x) => {
        const part = own.filter((c) => isRoot(c) === x);
        return { rate: part.reduce((n, c) => n + (c.rate ?? 0), 0), failed: part.reduce((n, c) => n + c.failed, 0) };
      });
      s.rate = Math.max(root.rate, called.rate);
      s.failed = called.rate ? (s.rate * called.failed) / called.rate : root.failed;
    }
  });
  // Two latencies cannot be added. The calls with all labels are most of the calls of a service, so their value counts.
  const completeFirst = (table: Row[]) => {
    const missing = (row: Row) =>
      (['client', 'server'] as const).flatMap((side) => Object.values(labelsOfSide(row, side))).filter((v) => !v)
        .length;
    return [...table].sort((a, b) => missing(a) - missing(b));
  };
  const addLatency = (stats: Stats | undefined, value: Row['value']) => {
    if (!stats || stats.p95 !== null || stats.long || typeof value !== 'number') {
      return;
    }
    if (Number.isFinite(value)) {
      stats.p95 = value;
      stats.long = false;
    } else if (Number.isNaN(value)) {
      stats.long = true;
    }
  };
  // The side without spans does not have a duration, so its histogram contains only zeros.
  const callLatency = (table: Row[], virtual: boolean) =>
    completeFirst(table).forEach((row) => {
      const sides = existing(row);
      const call = sides && calls.get(keyOf(sides[0].id, sides[1].id));
      if (sides && relationMeasuredByCaller(...sides, call) === virtual) {
        addLatency(call, row.value);
      }
    });
  completeFirst(tables.clientP95).forEach((row) => {
    const sides = existing(row);
    const call = sides && calls.get(keyOf(sides[0].id, sides[1].id));
    if (call && call.callerP95 === null && typeof row.value === 'number' && Number.isFinite(row.value)) {
      call.callerP95 = row.value;
    }
  });
  callLatency(tables.serverP95, false);
  callLatency(tables.clientP95, true);
  const targets = new Map(tables.total.map((row) => [serverKey(row, groupBy), serviceOf(row, 'server')]));
  completeFirst(tables.serviceP95).forEach((row) => {
    const target = targets.get(serverKey(row, groupBy));
    addLatency(target && !measuredByCallers(target) && withCalleeSpans.has(target.id) ? target : undefined, row.value);
  });
  const virtual = [...services.values()].filter((x) => measuredByCallers(x) && x.rate !== null);
  const latencies = new Map(tables.calleeP95.map((row) => [text(row.server), row.value]));
  const calleeNames = (x: Service) => onSide(x.identities, 'server').map((i) => i.name);
  virtual.forEach((x) => {
    const all = calleeNames(x);
    // The identities of a database with spans are the name of the service and the host names in the spans of its callers.
    const names = x.calledAsDatabase ? [...new Set(all)].filter((name) => latencies.has(name)) : all;
    const shared = virtual.filter((y) => calleeNames(y).includes(names[0])).length > 1;
    const incoming = [...calls.values()].filter((c) => c.target === x.id);
    // For the root spans, the latency of the callers contains zeros.
    if (!shared && names.length === 1 && !(x.calledAsDatabase && incoming.some(isRoot))) {
      addLatency(x, latencies.get(names[0]));
      return;
    }
    // The same host name in two groups is two hosts. The metrics do not separate them, so the slowest relation counts.
    const own = x.calledAsDatabase ? incoming.filter((c) => !isRoot(c)) : incoming;
    const known = own.flatMap((c) => (c.p95 === null ? [] : [c.p95]));
    x.p95 = known.length ? Math.max(...known) : null;
    x.long = !known.length && own.some((c) => c.long);
  });
  return { services, calls: [...calls.values()], groups };
}

const serverKey = (row: Row, groupBy: string[]) =>
  JSON.stringify(['server', ...['service_namespace', ...groupBy].map((l) => `server_${l}`)].map((l) => text(row[l])));
const rowKey = (row: Row, groupBy: string[]) =>
  JSON.stringify([
    ...['client', 'connection_type', ...['service_namespace', ...groupBy].map((l) => `client_${l}`)].map((l) =>
      text(row[l])
    ),
    serverKey(row, groupBy),
  ]);

const statsOf = ({ rate, failed, p95, long }: Stats): Stats => ({ rate, failed, p95, long });

/**
 * Replaces the values of the complete time range with the values of its last minutes. A service that did not get calls in
 * these minutes stays on the map.
 */
export function withRecent(average: ServiceGraph, recent: ServiceGraph): ServiceGraph {
  const calls = new Map(recent.calls.map((c) => [keyOf(c.source, c.target), c]));
  const none = (s: Stats): Stats => ({ rate: s.rate === null ? null : 0, failed: 0, p95: null, long: false });
  return {
    ...average,
    services: new Map(
      [...average.services].map(([id, s]) => {
        const own = recent.services.get(id);
        // With requests in the span metrics, a service without a value did not get requests in the last minutes.
        const r = own?.rate === null && s.rate !== null ? { ...own, rate: 0 } : own;
        return [id, { ...s, ...(r ? statsOf(r) : none(s)), out: r?.out ?? 0, average: statsOf(s) }];
      })
    ),
    calls: average.calls.map((c) => {
      const r = calls.get(keyOf(c.source, c.target));
      return { ...c, ...(r ? statsOf(r) : none(c)), callerP95: r?.callerP95 ?? null, average: statsOf(c) };
    }),
  };
}

/** With this share of errors, a service does not work. */
const BROKEN_SHARE = 50;

/**
 * The normal state of each service and each relation: the lowest share of errors and the lowest latency of the periods. A
 * problem that is in one of the periods is then not normal. The seconds are the length of each period.
 */
export function normalOf(periods: Array<{ graph: ServiceGraph; seconds: number }>): ServiceGraph {
  const enough = (s: Stats, seconds: number) => (s.rate ?? 0) * seconds >= MIN_CALLS;
  const best = <T extends Stats>(list: Array<{ s: T; seconds: number }>): T => {
    const usable = list.filter(({ s, seconds }) => enough(s, seconds));
    const all = (usable.length ? usable : list).map(({ s }) => s);
    const share = Math.min(...all.map((s) => errorShare(s) ?? 0));
    // A service that does not work often fails fast. The latency of such a period is not normal.
    const times = all.flatMap((s) => (s.p95 === null || (errorShare(s) ?? 0) >= BROKEN_SHARE ? [] : [s.p95]));
    const [first] = all;
    return {
      ...first,
      failed: ((first.rate ?? 0) * share) / 100,
      p95: times.length ? Math.min(...times) : null,
      long: !times.length && all.some((s) => s.long),
    };
  };
  const services = new Map<string, Array<{ s: Service; seconds: number }>>();
  const calls = new Map<string, Array<{ s: Call; seconds: number }>>();
  periods.forEach(({ graph, seconds }) => {
    graph.services.forEach((s, id) => services.set(id, [...(services.get(id) ?? []), { s, seconds }]));
    graph.calls.forEach((c) => {
      const key = keyOf(c.source, c.target);
      calls.set(key, [...(calls.get(key) ?? []), { s: c, seconds }]);
    });
  });
  return {
    groups: new Map(),
    services: new Map([...services].map(([id, list]) => [id, best(list)])),
    calls: [...calls.values()].map(best),
  };
}

/** A service with few requests has a problem when at least this share and this number of its requests fail. */
const BROKEN_FAILED = 20;

/**
 * Marks the services with fewer requests per second than the limit, in the last minutes or on average. A service where
 * most requests fail is not quiet. A relation follows the callee, because a service can have many callers with a few
 * calls each. The values of the graph are from "seconds" seconds.
 */
export function markQuiet(graph: ServiceGraph, minRate: number, seconds: number): ServiceGraph {
  const isBroken = (s: Service) =>
    (errorShare(s) ?? 0) >= BROKEN_SHARE && Math.round(s.failed * seconds) >= BROKEN_FAILED;
  const isQuiet = (s: Service) =>
    s.rate !== null && Math.min(s.rate, s.average?.rate ?? s.rate) < minRate && !isBroken(s);
  if (!minRate) {
    return graph;
  }
  const services = new Map([...graph.services].map(([id, s]) => [id, { ...s, quiet: isQuiet(s) }]));
  return { ...graph, services, calls: graph.calls.map((c) => ({ ...c, quiet: services.get(c.target)!.quiet })) };
}

/** With fewer calls, one call changes the share of errors or the latency too much. */
const MIN_FAILED = 3;
const MIN_CALLS = 10;

/**
 * Marks the consumers that usually receive messages, but do not receive them in the last minutes, although a producer
 * still sends messages to a broker. Such a consumer does not create spans, so nothing else on the map shows its problem.
 * A callee with HTTP or gRPC does not need this, because its callers see errors.
 */
export function markStopped(graph: ServiceGraph, seconds: number): ServiceGraph {
  const sends = new Set(
    graph.calls
      .filter((c) => graph.services.get(c.target)!.kind === 'broker' && c.rate && c.rate >= (c.average?.rate ?? 0) / 2)
      .map((c) => c.source)
  );
  const missing = (c: Call) =>
    c.rate === 0 && (c.usual?.rate ?? c.average?.rate ?? 0) * seconds >= MIN_CALLS && sends.has(c.source);
  const incoming = graph.calls.filter((c) => c.messages);
  const stopped = new Set(incoming.filter(missing).map((c) => c.target));
  incoming.filter((c) => c.rate).forEach((c) => stopped.delete(c.target));
  if (!stopped.size) {
    return graph;
  }
  // The earlier period can be after the last messages. The consumer is not new then.
  const mark = <T extends Changed>(s: T): T => ({
    ...s,
    stopped: true,
    ...(s.change ? { change: { ...s.change, isNew: false } } : {}),
  });
  return {
    ...graph,
    services: new Map([...graph.services].map(([id, s]) => [id, stopped.has(id) ? mark(s) : s])),
    calls: graph.calls.map((c) => (c.messages && stopped.has(c.target) && missing(c) ? mark(c) : c)),
  };
}

/**
 * True when chance does not explain the higher share of errors. With 400 calls and 1 % errors, a share of 2.5 % occurs by
 * chance. The limit is 3 standard errors of the difference of two shares, with the same number of calls in both periods.
 */
const isSignificant = (share: number, oldShare: number, calls: number) => {
  const mean = (share + oldShare) / 200;
  return (share - oldShare) / 100 > 3 * Math.sqrt((mean * (1 - mean) * 2) / Math.max(1, calls));
};

/** Adds the difference to the same services and relations in an earlier period. The values are from "seconds" seconds. */
export function compareGraphs(now: ServiceGraph, earlier: ServiceGraph, seconds: number): ServiceGraph {
  if (!earlier.calls.length) {
    return now;
  }
  const before = new Map(earlier.calls.map((c) => [keyOf(c.source, c.target), c]));
  const change = (s: Stats, old: Stats | undefined): Change => {
    const share = errorShare(s) ?? 0;
    const oldShare = old ? (errorShare(old) ?? 0) : 0;
    const before = old?.p95 ?? null;
    const enough = (s.rate ?? 0) * seconds >= MIN_CALLS;
    const slower =
      !enough || !before
        ? 1
        : s.long
          ? Infinity
          : s.p95 !== null && s.p95 - before >= 0.02
            ? Math.max(1, s.p95 / before)
            : 1;
    return {
      isNew: !old,
      errors:
        share - oldShare >= 1 &&
        share >= 2 * oldShare &&
        s.failed * seconds >= MIN_FAILED &&
        (!!old || enough) &&
        isSignificant(share, oldShare, (s.rate ?? 0) * seconds),
      slower,
      earlier: old && statsOf(old),
    };
  };
  return {
    ...now,
    services: new Map([...now.services].map(([id, s]) => [id, { ...s, change: change(s, earlier.services.get(id)) }])),
    calls: now.calls.map((c) => ({ ...c, change: change(c, before.get(keyOf(c.source, c.target))) })),
  };
}

/** A healthy caller with a smaller share of the calls does not show that a service is healthy. */
const MIN_SHARE = 0.05;

/**
 * The callers of a service without spans. Only the callers measure such a service, so a problem that only some of them
 * have is probably not a problem of the service.
 */
export function comparedCallers(
  service: Service,
  graph: ServiceGraph,
  limits: Limits,
  problem: { errors: boolean; slow: boolean }
) {
  // A client without spans does not measure its calls.
  const measures = (id: string) => id !== service.id && graph.services.get(id)!.kind !== 'client';
  const calls = graph.calls.filter((c) => c.target === service.id && measures(c.source) && c.rate);
  const total = calls.reduce((sum, c) => sum + c.rate!, 0);
  return (
    calls
      .filter((c) => problem.errors || c.change?.earlier)
      // The errors of a few calls do not show if the caller has the problem.
      .filter((c) => !c.quiet || !c.failed)
      .map((c) => {
        const before = c.change?.earlier?.p95;
        return {
          service: graph.services.get(c.source)!,
          share: c.rate! / total,
          // Each caller can have only a few calls, so the number of calls does not count here.
          affected:
            (problem.errors && severity(c, limits) > 1) ||
            (problem.slow &&
              (slowLevel(c, limits) > 1 || (c.p95 !== null && !!before && c.p95 >= before * limits.slow))),
        };
      })
      .filter((c) => c.affected || c.share >= MIN_SHARE)
  );
}

/** The map marks only the most probable causes. With more marks, a user does not know where to start. */
export const MAX_ORIGINS = 3;

/**
 * The services where a problem starts, with the most probable cause first. Such a service has a problem, but it does not
 * call another service with a problem. New problems are more important than problems that were there before, and critical
 * problems are more important than warnings. The less important problems count only without more important ones. For a
 * database, the problem starts in the caller if the other callers do not have the problem. The calls of all services
 * decide where a problem starts, also when the result contains only the services of a focus.
 */
export function problemOrigins(
  graph: ServiceGraph,
  limits: Limits,
  only?: Pick<ReadonlyMap<string, unknown>, 'has'>
): Origin[] {
  const others = graph.calls.filter((c) => c.source !== c.target);
  const changed = (s: Changed) =>
    !!s.stopped || (!!s.change && (slowLevel(s, limits) > 1 || (s.change.errors && severity(s, limits) > 1)));
  const isNew = (c: Call) => changed(c) && changed(graph.services.get(c.target)!);
  // A new relation with only a few calls does not show a problem.
  const isRare = (c: Call) => !!c.change?.isNew && !c.change.errors;
  const fails = (c: Call, level: number) =>
    !isRare(c) &&
    levelOf(c, limits) >= level &&
    // One caller with a few calls can have more errors by chance, which is not a problem of the service.
    levelOf(graph.services.get(c.target)!, limits) >= level;
  const choices: Array<[boolean, Call[]]> = [
    [true, others.filter((c) => isNew(c) && fails(c, 3))],
    [true, others.filter((c) => isNew(c) && fails(c, 2))],
    [false, others.filter((c) => fails(c, 3))],
    [false, others.filter((c) => fails(c, 2))],
  ];
  const compared = others.some((c) => c.change);
  for (const [fresh, calls] of choices) {
    const origins = originsOf(graph, calls, limits)
      .filter((o) => !only || only.has(o.service.id))
      .slice(0, MAX_ORIGINS)
      .map((o) => ({ ...o, isNew: compared ? fresh : undefined }));
    if (origins.length) {
      return origins;
    }
  }
  return [];
}

/** The services where the problem of these calls starts, with the most probable cause first. */
function originsOf(graph: ServiceGraph, calls: Call[], limits: Limits): Origin[] {
  return deepest(graph, calls)
    .map((id) => {
      const own = calls.filter((c) => c.target === id);
      // The callers of a slow service can report timeouts. The service itself then does not have errors.
      const errors = own.some((c) => errorLevel(c, limits) > 1) && errorLevel(graph.services.get(id)!, limits) > 1;
      const stopped = !!graph.services.get(id)!.stopped;
      const kind: ProblemKind = stopped ? 'traffic' : errors ? 'errors' : 'latency';
      // The number of calls per second with the problem.
      const impact = own.reduce(
        (sum, c) => sum + ((stopped ? (c.usual?.rate ?? c.average?.rate) : errors ? c.failed : c.rate) ?? 0),
        0
      );
      const level = Math.max(...own.map((c) => levelOf(c, limits)));
      const target = graph.services.get(id)!;
      const callers = !measuredByCallers(target)
        ? []
        : comparedCallers(target, graph, limits, { errors, slow: !errors });
      const affected = callers.filter((c) => c.affected);
      const service = affected.length === 1 && callers.length > 1 ? affected[0].service : target;
      return { service, kind, impact, level };
    })
    .sort((a, b) => b.level - a.level || b.impact - a.impact)
    .filter((x, i, all) => all.findIndex((y) => y.service === x.service) === i)
    .map(({ service, kind }) => ({ service, kind }));
}

/** The services at the end of the relations. */
function deepest(graph: ServiceGraph, calls: Call[]): string[] {
  const next = new Map<string, string[]>();
  calls.forEach((c) => next.set(c.source, [...(next.get(c.source) ?? []), c.target]));
  const reach = new Map<string, Set<string>>();
  const reachable = (id: string) => {
    let seen = reach.get(id);
    if (!seen) {
      seen = new Set<string>();
      const todo = [id];
      while (todo.length) {
        (next.get(todo.pop()!) ?? []).forEach((t) => {
          if (!seen!.has(t)) {
            seen!.add(t);
            todo.push(t);
          }
        });
      }
      reach.set(id, seen);
    }
    return seen;
  };
  // Services can call each other in a loop. Then each of them calls a service with a problem, and the worst one counts.
  const rank = (id: string) => graph.services.get(id)!;
  const done = new Set<string>();
  return [...new Set(calls.map((c) => c.target))]
    .filter((id) => [...reachable(id)].every((t) => reachable(t).has(id)))
    .sort((a, b) => rank(b).failed - rank(a).failed || (rank(b).change?.slower ?? 1) - (rank(a).change?.slower ?? 1))
    .filter((id) => {
      const first = !done.has(id);
      [id, ...reachable(id)].forEach((t) => done.add(t));
      return first;
    });
}

/** The groups by their titles. The URL contains the titles, because they are shorter than the IDs. */
export const titlesOf = (graph: ServiceGraph, id: string): string[] => {
  const g = graph.groups.get(id)!;
  return [...(g.parent ? titlesOf(graph, g.parent) : []), g.title];
};
/** The groups from the outer group to the group itself. */
const pathOf = (graph: ServiceGraph, id: string): string[] => {
  const { parent } = graph.groups.get(id)!;
  return [...(parent ? pathOf(graph, parent) : []), id];
};
export const samePath = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export function groupStates(graph: ServiceGraph, state: GroupState): Map<string, boolean> {
  const result = new Map<string, boolean>();
  graph.groups.forEach((g) => {
    const path = titlesOf(graph, g.id);
    if (state.open.some((p) => samePath(p, path))) {
      result.set(g.id, true);
    } else if (state.closed.some((p) => samePath(p, path))) {
      result.set(g.id, false);
    } else if (state.all !== undefined) {
      // "Close all" closes the inner groups, so that the map still shows the outer groups.
      result.set(g.id, state.all || g.groups.length > 0);
    }
  });
  return result;
}

export function toggleGroup(graph: ServiceGraph, state: GroupState, id: string, open: boolean): GroupState {
  const path = titlesOf(graph, id);
  const without = (list: string[][]) => list.filter((p) => !samePath(p, path));
  return {
    ...state,
    open: open ? [...without(state.open), path] : without(state.open),
    closed: open ? without(state.closed) : [...without(state.closed), path],
  };
}

export function members(graph: ServiceGraph, id: string): string[] {
  const group = graph.groups.get(id)!;
  return [...group.services, ...group.groups.flatMap((g) => members(graph, g))];
}

/** The services that the map draws in the box of the group or in its closed card. */
const drawnMembers = (graph: ServiceGraph, id: string) =>
  members(graph, id).filter((s) => !graph.services.get(s)!.device);

/** The card or the box that shows a group. A group with one service does not have a box, so the service shows it. */
export function shownAs(graph: ServiceGraph, visible: VisibleGraph, group: string): string | undefined {
  if (visible.open.has(group) || visible.cards.has(group)) {
    return group;
  }
  const ids = graph.groups.has(group) ? drawnMembers(graph, group) : [];
  return ids.length === 1 && visible.cards.has(ids[0]) ? ids[0] : undefined;
}

/** The depth from which the groups are closed. Infinity keeps all groups open. */
function closedDepth(graph: ServiceGraph, collapseAbove: number): number {
  if (graph.services.size <= collapseAbove) {
    return Infinity;
  }
  const sizes = new Map([...graph.groups.keys()].map((id) => [id, drawnMembers(graph, id).length]));
  const count = (depth: number): number => {
    const visit = (g: Group): number =>
      g.depth >= depth && (sizes.get(g.id) ?? 0) > 1
        ? 1
        : g.services.length + g.groups.reduce((sum, id) => sum + visit(graph.groups.get(id)!), 0);
    return [...graph.groups.values()].filter((g) => !g.parent).reduce((sum, g) => sum + visit(g), 0);
  };
  let depth = Math.max(0, ...[...graph.groups.values()].map((g) => g.depth));
  while (depth > 0 && count(depth) > MAX_CARDS) {
    depth -= 1;
  }
  return depth;
}

/** The state contains the groups that the user opened or closed. The other groups have the default state. */
export function buildVisibleGraph(
  graph: ServiceGraph,
  state: Map<string, boolean>,
  collapseAbove: number,
  limits: Limits,
  marks: Map<string, Marks> = new Map()
): VisibleGraph {
  const closedFrom = closedDepth(graph, collapseAbove);
  // On a large map, the outer groups start closed. The user can close such a group again only when it has a box.
  const onlyOuter = onlyOuterGroups(graph).filter((id) => graph.groups.get(id)!.depth < closedFrom);
  const cards = new Map<string, CardData>();
  const cardOf = new Map<string, string>();
  const open = new Map<string, number>();

  // The search also finds the names of the groups.
  const titles = (s: Service) => s.path.map((id) => graph.groups.get(id)!.title);
  const placeOf = (path: string[], parent: string, name: string) =>
    path
      .slice(path.indexOf(parent) + 1)
      .filter((id) => !onlyOuter.includes(id))
      .map((id) => graph.groups.get(id)!.title)
      .filter((title) => title !== name)
      .join(' / ');
  const placeOfService = (s: Service, parent: string) =>
    [s.device ? DEVICE_TEXT[s.device] : '', placeOf(s.path, parent, s.name)].filter(Boolean).join(', ');
  const addCard = (id: string, parent: string) => {
    const s = graph.services.get(id)!;
    cards.set(id, {
      ...s,
      title: s.name,
      subtitle: s.namespace,
      place: placeOfService(s, parent),
      parent,
      size: 1,
      failing: 0,
      slow: 0,
      level: levelOf(s, limits),
      words: '',
      marks: marks.get(id) ?? {},
      ids: [id],
      names: [s.name, ...titles(s)],
    });
    cardOf.set(id, id);
  };
  const visit = (group: Group, parent: string) => {
    const ids = drawnMembers(graph, group.id);
    if (ids.length < 2) {
      ids.forEach((id) => addCard(id, parent));
      return;
    }
    const innermost = !group.groups.length && closedFrom !== Infinity;
    const isOpen = state.get(group.id) ?? !(innermost || group.depth >= closedFrom);
    if (isOpen) {
      const box = onlyOuter.includes(group.id) ? parent : group.id;
      if (box) {
        open.set(box, ids.length);
      }
      group.services.filter((id) => ids.includes(id)).forEach((id) => addCard(id, box));
      group.groups.forEach((g) => visit(graph.groups.get(g)!, box));
      return;
    }
    const all = ids.map((id) => graph.services.get(id)!);
    const own = ids.flatMap((id) => marks.get(id) ?? []);
    const origins = own.flatMap((m) => m.origin ?? []);
    const entry = own.reduce((sum, m) => sum + (m.entry ?? 0), 0);
    cards.set(group.id, {
      id: group.id,
      title: group.title,
      subtitle: group.label,
      place: '',
      kind: 'group',
      groupKind: all.every((s) => s.kind === all[0].kind) ? all[0].kind : 'service',
      parent,
      rate: entry || null,
      failed: 0,
      p95: null,
      long: false,
      out: 0,
      size: ids.length,
      failing: all.filter((s) => s.stopped || errorLevel(s, limits) > 1).length,
      slow: all.filter((s) => slowLevel(s, limits) > 1).length,
      level: Math.max(...all.map((s) => levelOf(s, limits))),
      marks: {
        origin: origins.sort((a, b) => (a.rank ?? 1) - (b.rank ?? 1))[0],
        events: own.flatMap((m) => m.events ?? []).sort((a, b) => a.time - b.time),
        alerts: own.flatMap((m) => m.alerts ?? []),
        // Clients without calls in the last minutes still call the group.
        entry: own.some((m) => m.entry !== undefined) ? entry : undefined,
        context: own.length === ids.length && own.every((m) => m.context),
      },
      words: (!group.label && KIND_WORDS[all[0].kind]) || 'services',
      ids,
      names: all.flatMap((s) => [s.name, ...titles(s)]),
    });
    ids.forEach((id) => cardOf.set(id, group.id));
  };
  [...graph.groups.values()].filter((g) => !g.parent).forEach((g) => visit(g, ''));
  graph.services.forEach((s) => (s.device || !s.path.length) && addCard(s.id, ''));

  const edges = new Map<string, EdgeData>();
  graph.calls.forEach((call) => {
    const source = cardOf.get(call.source)!;
    const target = cardOf.get(call.target)!;
    if (source === target && (call.source !== call.target || cards.get(source)!.kind === 'group')) {
      return;
    }
    const id = keyOf(source, target);
    const edge = edges.get(id) ?? {
      id,
      source,
      target,
      rate: 0,
      failed: 0,
      p95: null,
      long: false,
      calls: [],
      level: 0,
    };
    edge.rate = (edge.rate ?? 0) + (call.rate ?? 0);
    edge.failed += call.failed;
    // The p95 of more than one relation needs the histograms, so a combined line shows the highest p95.
    edge.p95 = call.p95 === null ? edge.p95 : Math.max(edge.p95 ?? 0, call.p95);
    edge.calls.push(call);
    edge.level = Math.max(edge.level, levelOf(call, limits));
    edges.set(id, edge);
  });
  edges.forEach((e) => {
    e.long = e.p95 === null && e.calls.some((c) => c.long);
    const changes = e.calls.flatMap((c) => (c.change ? [c.change] : []));
    if (changes.length) {
      e.change = {
        isNew: changes.length === e.calls.length && changes.every((c) => c.isNew),
        errors: changes.some((c) => c.errors),
        slower: Math.max(...changes.map((c) => c.slower)),
        earlier: e.calls.length === 1 ? changes[0].earlier : undefined,
      };
    }
    e.average = e.calls.length === 1 ? e.calls[0].average : undefined;
    e.quiet = e.calls.every((c) => c.quiet);
    const source = cards.get(e.source)!;
    const target = cards.get(e.target)!;
    if (target.kind === 'group') {
      target.rate = (target.rate ?? 0) + (e.rate ?? 0);
      target.failed += e.failed;
    }
    if (source.kind === 'group') {
      source.out += e.rate ?? 0;
    }
  });
  const drawn = { cards, edges: [...edges.values()], open };
  const loose = withoutRelations(graph, drawn);
  loose.forEach((id) => {
    const card = cards.get(id);
    if (card) {
      card.parent = '';
      card.place =
        card.kind === 'group'
          ? placeOf(pathOf(graph, id).slice(0, -1), '', card.title)
          : placeOfService(graph.services.get(id)!, '');
    }
  });
  return { ...drawn, onlyOuter, loose, ...columnsOf(graph, drawn) };
}
