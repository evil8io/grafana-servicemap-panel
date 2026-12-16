import { Call, CardData, Change, EdgeData, Group, Kind, Service, ServiceGraph, Stats, VisibleGraph } from '../types';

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
  warning: number;
  critical: number;
}

const KIND_GROUP: Partial<Record<Kind, string>> = {
  client: 'Clients',
  database: 'Databases',
  broker: 'Message brokers',
  external: 'External hosts',
};
const KIND_WORDS: Partial<Record<Kind, string>> = {
  client: 'clients',
  database: 'databases',
  broker: 'brokers',
  external: 'hosts',
};
const KUBERNETES_HOST = /^([^.]+)\.([^.]+)\.svc(?:\.[^:]+)?(?::\d+)?$/;
/** A host without spans is in the same location as its caller, but it can belong to another team. */
const LOCATION = /cluster|cloud|region|zone|environment/;
/** The map closes more levels of groups until it has at most this number of cards. */
const MAX_CARDS = 80;

const text = (x: string | number | null | undefined) => (x === null || x === undefined ? '' : String(x));
const keyOf = (source: string, target: string) => JSON.stringify([source, target]);

export const errorShare = (s: Stats) =>
  s.rate === null ? null : s.rate ? Math.min(100, (100 * s.failed) / s.rate) : 0;
export const severity = (s: Stats, limits: Limits) => {
  const share = errorShare(s);
  return share === null ? 0 : share >= limits.critical ? 3 : share >= limits.warning ? 2 : 1;
};

export function buildServiceGraph(tables: Tables, groupBy: string[]): ServiceGraph {
  const services = new Map<string, Service>();
  const groups = new Map<string, Group>();

  const addGroups = (path: Array<{ label: string; value: string }>) => {
    let parent: string | null = null;
    return path.map(({ label, value }, depth) => {
      const id: string = JSON.stringify([parent, label, value]);
      if (!groups.has(id)) {
        groups.set(id, { id, title: value, label, depth, parent, groups: [], services: [] });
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
  const databases = new Set(tables.total.filter((r) => r.connection_type === 'database').map(pair));

  // Without the labels of the caller and the callee, only the type of the relation shows which side sends spans.
  const hasLabels = (row: Row, side: 'client' | 'server') =>
    ['service_namespace', ...groupBy].some((l) => text(row[`${side}_${l}`]));
  const instrumented = new Set<string>();
  tables.total.forEach((row) => {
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
      return known;
    }
    if (side === 'client') {
      return { ...known, kind: 'client' as Kind };
    }
    const type = text(row.connection_type);
    const kind: Kind =
      type === 'database' || databases.has(pair(row))
        ? 'database'
        : type === 'messaging_system'
          ? 'broker'
          : 'external';
    const host = raw.replace(/\.$/, '').match(KUBERNETES_HOST);
    if (host && kind !== 'broker') {
      // The DNS name of a Kubernetes Service contains the namespace.
      const own = labels.map(({ label }) => ({
        label,
        value: label.includes('namespace') ? host[2] : LOCATION.test(label) ? text(row[`client_${label}`]) : '',
      }));
      return {
        ...known,
        name: host[1],
        namespace: host[2],
        labels: own,
        kind: kind === 'database' ? kind : ('host' as Kind),
      };
    }
    return { ...known, kind };
  };

  const serviceOf = (row: Row, side: 'client' | 'server'): Service => {
    const d = describe(row, side);
    const title = KIND_GROUP[d.kind];
    const own = d.labels.filter((l) => l.value);
    const path = title && !own.length ? [{ label: '', value: title }] : own;
    const id = JSON.stringify([
      ...path.map((p) => [p.label, p.value]),
      path.some((p) => p.label === 'service_namespace') ? '' : d.namespace,
      d.name,
    ]);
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
    if (service.kind === 'host' && d.kind === 'service') {
      service.kind = 'service';
    }
    const identity = JSON.stringify(d.identity);
    if (!service.identities.some((i) => JSON.stringify(i) === identity)) {
      service.identities.push(d.identity);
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
        const type = sides[1].kind === 'database' ? text(row.connection_type) : '';
        sum.types.set(type, (sum.types.get(type) ?? 0) + (row.value as number));
        sums.set(key, sum);
      }
    });
    sums.forEach(({ s, t, types }) => apply(s, t, Math.max(...types.values())));
  };

  const calls = new Map<string, Call>();
  add(
    tables.total,
    (row) => [serviceOf(row, 'client'), serviceOf(row, 'server')],
    (s, t, value) => {
      calls.set(keyOf(s.id, t.id), { source: s.id, target: t.id, rate: value, failed: 0, p95: null, long: false });
      t.rate = (t.rate ?? 0) + value;
      s.out += value;
    }
  );
  // The other tables add values to the relations of the first table. They do not add a relation.
  const lookup = new Map<string, [Service, Service]>();
  tables.total.forEach((row) => {
    lookup.set(rowKey(row, groupBy), [serviceOf(row, 'client'), serviceOf(row, 'server')]);
  });
  const existing = (row: Row) => lookup.get(rowKey(row, groupBy));
  add(tables.failed, existing, (s, t, value) => {
    calls.get(keyOf(s.id, t.id))!.failed += value;
    t.failed += value;
  });
  const addLatency = (stats: Stats | undefined, value: Row['value']) => {
    if (!stats || stats.p95 !== null || typeof value !== 'number') {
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
  const isVirtual = (x: Service) => x.kind !== 'service';
  const callLatency = (table: Row[], virtual: boolean) =>
    table.forEach((row) => {
      const sides = existing(row);
      if (sides && isVirtual(sides[1]) === virtual) {
        addLatency(calls.get(keyOf(sides[0].id, sides[1].id)), row.value);
      }
    });
  callLatency(tables.serverP95, false);
  callLatency(tables.clientP95, true);
  const targets = new Map(tables.total.map((row) => [serverKey(row, groupBy), serviceOf(row, 'server')]));
  tables.serviceP95.forEach((row) => {
    const target = targets.get(serverKey(row, groupBy));
    addLatency(target && !isVirtual(target) ? target : undefined, row.value);
  });
  const virtual = [...services.values()].filter((x) => isVirtual(x) && x.rate !== null);
  const latencies = new Map(tables.calleeP95.map((row) => [text(row.server), row.value]));
  virtual.forEach((x) => {
    const shared = virtual.filter((y) => y.identities[0].name === x.identities[0].name).length > 1;
    if (!shared && x.identities.length === 1) {
      addLatency(x, latencies.get(x.identities[0].name));
      return;
    }
    // The same host name in two groups is two hosts. The metrics do not separate them, so the slowest relation counts.
    const own = [...calls.values()].filter((c) => c.target === x.id);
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

/** Adds the difference to the same services and relations in an earlier period. */
export function compareGraphs(now: ServiceGraph, earlier: ServiceGraph): ServiceGraph {
  if (!earlier.calls.length) {
    return now;
  }
  const before = new Map(earlier.calls.map((c) => [keyOf(c.source, c.target), c]));
  const change = (s: Stats, old: Stats | undefined): Change => {
    const share = errorShare(s) ?? 0;
    const oldShare = old ? (errorShare(old) ?? 0) : 0;
    return {
      isNew: !old,
      errors: !!old && share - oldShare >= 1 && share >= 2 * oldShare,
      latency: !!old && s.p95 !== null && old.p95 !== null && s.p95 >= 1.5 * old.p95 && s.p95 - old.p95 >= 0.02,
      earlier: old,
    };
  };
  return {
    ...now,
    services: new Map([...now.services].map(([id, s]) => [id, { ...s, change: change(s, earlier.services.get(id)) }])),
    calls: now.calls.map((c) => ({ ...c, change: change(c, before.get(keyOf(c.source, c.target))) })),
  };
}

export function members(graph: ServiceGraph, id: string): string[] {
  const group = graph.groups.get(id)!;
  return [...group.services, ...group.groups.flatMap((g) => members(graph, g))];
}

/** The depth from which the groups are closed. Infinity keeps all groups open. */
function closedDepth(graph: ServiceGraph, collapseAbove: number): number {
  if (graph.services.size <= collapseAbove) {
    return Infinity;
  }
  const sizes = new Map([...graph.groups.keys()].map((id) => [id, members(graph, id).length]));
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
  limits: Limits
): VisibleGraph {
  const closedFrom = closedDepth(graph, collapseAbove);
  const cards = new Map<string, CardData>();
  const cardOf = new Map<string, string>();
  const open = new Map<string, number>();

  // The search also finds the names of the groups.
  const titles = (s: Service) => s.path.map((id) => graph.groups.get(id)!.title);
  const addCard = (id: string, parent: string) => {
    const s = graph.services.get(id)!;
    cards.set(id, {
      ...s,
      title: s.name,
      subtitle: s.namespace,
      parent,
      size: 1,
      failing: 0,
      level: severity(s, limits),
      words: '',
      ids: [id],
      names: [s.name, ...titles(s)],
    });
    cardOf.set(id, id);
  };
  const visit = (group: Group) => {
    const ids = members(graph, group.id);
    if (!ids.length) {
      return;
    }
    const innermost = !group.groups.length && closedFrom !== Infinity;
    const isOpen = ids.length === 1 || (state.get(group.id) ?? !(innermost || group.depth >= closedFrom));
    if (isOpen) {
      open.set(group.id, ids.length);
      group.services.forEach((id) => addCard(id, group.id));
      group.groups.forEach((g) => visit(graph.groups.get(g)!));
      return;
    }
    const all = ids.map((id) => graph.services.get(id)!);
    cards.set(group.id, {
      id: group.id,
      title: group.title,
      subtitle: group.label,
      kind: 'group',
      parent: group.parent ?? '',
      rate: null,
      failed: 0,
      p95: null,
      long: false,
      out: 0,
      size: ids.length,
      failing: all.filter((s) => severity(s, limits) > 1).length,
      level: Math.max(...all.map((s) => severity(s, limits))),
      words: (!group.label && KIND_WORDS[all[0].kind]) || 'services',
      ids,
      names: all.flatMap((s) => [s.name, ...titles(s)]),
    });
    ids.forEach((id) => cardOf.set(id, group.id));
  };
  [...graph.groups.values()].filter((g) => !g.parent).forEach(visit);
  graph.services.forEach((s) => !s.path.length && addCard(s.id, ''));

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
    edge.level = Math.max(edge.level, severity(call, limits));
    edges.set(id, edge);
  });
  edges.forEach((e) => {
    e.long = e.p95 === null && e.calls.some((c) => c.long);
    const changes = e.calls.flatMap((c) => (c.change ? [c.change] : []));
    if (changes.length) {
      e.change = {
        isNew: changes.length === e.calls.length && changes.every((c) => c.isNew),
        errors: changes.some((c) => c.errors),
        latency: changes.some((c) => c.latency),
        earlier: e.calls.length === 1 ? changes[0].earlier : undefined,
      };
    }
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
  return { cards, edges: [...edges.values()], open };
}
