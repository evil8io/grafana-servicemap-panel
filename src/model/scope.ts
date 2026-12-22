import { Call, Filter, Focus, FocusDirection, Group, Marks, Origin, Service, ServiceGraph } from '../types';
import { hasProblem, Limits, measuredByCallers, members, samePath, titlesOf } from './graph';
import { isAddress } from './hosts';
import { jobOf } from './links';
import { anySpan, anySpanInGroup, Attributes, callsToHosts } from './traceql';

function keep(graph: ServiceGraph, calls: Call[], always: string[] = []): ServiceGraph {
  const ids = new Set([...always, ...calls.flatMap((c) => [c.source, c.target])]);
  return {
    services: new Map([...graph.services].filter(([id]) => ids.has(id))),
    calls,
    groups: new Map([...graph.groups].map(([id, g]) => [id, { ...g, services: g.services.filter((s) => ids.has(s)) }])),
  };
}

/** The services in the same namespace. The same namespace in another outer group, for example a cluster, is not the same. */
export function inNamespace(graph: ServiceGraph, service: Service): string[] {
  const outer = (s: Service) => {
    const own = s.path.findIndex((id) => graph.groups.get(id)!.label === 'service_namespace');
    return JSON.stringify(own < 0 ? s.path : s.path.slice(0, own + 1));
  };
  return [...graph.services.values()]
    .filter((s) => s.namespace === service.namespace && outer(s) === outer(service))
    .map((s) => s.id);
}

/**
 * The services with the label "job". A database or a broker does not send spans, so its name on the map does not contain a
 * namespace.
 */
export function servicesOfJob(graph: ServiceGraph, job: string): Service[] {
  const all = [...graph.services.values()];
  const own = all.filter((s) => jobOf(s) === job);
  const name = job.slice(job.lastIndexOf('/') + 1);
  return own.length ? own : all.filter((s) => s.kind !== 'service' && s.kind !== 'client' && s.name === name);
}

export interface FocusTarget {
  /** The services in the focus. */
  ids: string[];
  /** The service in the focus, or the service of the namespace in the focus. */
  center?: Service;
  group?: Group;
}

export function focusTarget(graph: ServiceGraph, focus: Focus): FocusTarget {
  if (focus.group) {
    const group = [...graph.groups.values()].find(
      (g) =>
        samePath(titlesOf(graph, g.id), focus.group!) &&
        (focus.groupLabel === undefined || g.label === focus.groupLabel)
    );
    return { ids: group ? members(graph, group.id) : [], group };
  }
  // The same service can run in more than one cluster.
  const own = focus.id === undefined ? servicesOfJob(graph, focus.job ?? '') : [graph.services.get(focus.id)];
  const services = own.filter((s) => s !== undefined);
  const center = services[0];
  return { ids: center && focus.namespace ? inNamespace(graph, center) : services.map((s) => s.id), center };
}

export interface FocusChoice {
  /** The part of the focus that this choice replaces, as JSON. */
  value: string;
  label: string;
  description?: string;
  /** The label of the groups. It is undefined for a service. */
  groupLabel?: string;
}
const choiceOf = (part: Pick<Focus, 'id' | 'group' | 'groupLabel' | 'namespace'>) => JSON.stringify(part);
const choiceOfGroup = (graph: ServiceGraph, id: string) =>
  choiceOf({ group: titlesOf(graph, id), groupLabel: graph.groups.get(id)!.label });

const namespaceGroup = (graph: ServiceGraph, s: Service) =>
  s.path.find((id) => graph.groups.get(id)!.label === 'service_namespace');

/** The value of the choice for the services in the focus. */
export function choiceOfTarget(graph: ServiceGraph, focus: Focus, { center, group }: FocusTarget) {
  const own = group?.id ?? (center && focus.namespace ? namespaceGroup(graph, center) : undefined);
  if (own) {
    return choiceOfGroup(graph, own);
  }
  return center && choiceOf({ id: center.id, ...(focus.namespace ? { namespace: true } : {}) });
}

/**
 * The choices for the focus: the groups of each label from the outer group to the inner group, the namespaces that are
 * not a group, and the services. The namespace in the focus keeps the service that the user selected.
 */
export function focusChoices(graph: ServiceGraph, center?: Service): FocusChoice[] {
  const titles = (s: Service) => s.path.map((id) => graph.groups.get(id)!.title);
  const services = [...graph.services.values()];
  const groups = [...graph.groups.values()]
    .filter((g) => g.label && members(graph, g.id).length)
    .map((g) => ({
      value: choiceOfGroup(graph, g.id),
      label: g.title,
      description: titlesOf(graph, g.id).slice(0, -1).join(' / '),
      groupLabel: g.label,
    }));
  const namespaces = new Map<string, FocusChoice>();
  [...(center ? [center] : []), ...services].forEach((s) => {
    const key = JSON.stringify([s.namespace, s.path]);
    if (s.namespace && !namespaceGroup(graph, s) && !namespaces.has(key)) {
      namespaces.set(key, {
        value: choiceOf({ id: s.id, namespace: true }),
        label: s.namespace,
        description: titles(s).join(' / '),
        groupLabel: 'service_namespace',
      });
    }
  });
  const own = services.map((s) => ({
    value: choiceOf({ id: s.id }),
    label: s.name,
    description: titles(s).join(' / '),
  }));
  const all: FocusChoice[] = [...groups, ...namespaces.values()];
  // A host without the outer labels has its namespace as the outer group, so the deepest group shows the order of a label.
  const depth = (label?: string) =>
    Math.max(...[...graph.groups.values()].filter((g) => g.label === label).map((g) => g.depth), 0);
  const labels = [...new Set(all.map((c) => c.groupLabel))].sort((a, b) => depth(a) - depth(b));
  const sorted = (list: FocusChoice[]) =>
    list.sort((a, b) => a.label.localeCompare(b.label) || (a.description ?? '').localeCompare(b.description ?? ''));
  return [...labels.flatMap((label) => sorted(all.filter((c) => c.groupLabel === label))), ...sorted(own)];
}

/** The labels of a group and its outer groups. */
export function labelsOf(graph: ServiceGraph, group: Group): Record<string, string> {
  const outer = group.parent ? labelsOf(graph, graph.groups.get(group.parent)!) : {};
  return { ...outer, [group.label]: group.title };
}

/** The searches for the traces of the services in the focus. */
export function searchesOf(
  graph: ServiceGraph,
  focus: Focus,
  { ids, center, group }: FocusTarget,
  peerAttributes: string[],
  attributes: Attributes
): string[] {
  const services = ids.map((id) => graph.services.get(id)!);
  if (group || focus.namespace) {
    const own = group
      ? anySpanInGroup(labelsOf(graph, group), attributes)
      : center
        ? anySpan(center, true, peerAttributes, attributes)
        : [];
    return own.length ? [...own, ...callsToHosts(services, peerAttributes)] : [];
  }
  if (!center) {
    return [];
  }
  // Without the labels of the groups, one search finds the service in all its clusters.
  const everywhere = { ...center, identities: center.identities.map((i) => ({ ...i, labels: {} })) };
  return anySpan(services.length > 1 ? everywhere : center, false, peerAttributes, attributes);
}

/** The services with their callers and their callers, and their callees and their callees. 0 steps do not have a limit. */
export function focusOn(
  graph: ServiceGraph,
  ids: string[],
  steps: number,
  direction: FocusDirection = 'both'
): ServiceGraph {
  const walk = (from: 'source' | 'target', to: 'source' | 'target') => {
    const seen = new Set(ids);
    const used = new Set<Call>();
    let edge = ids;
    for (let step = 0; edge.length && (!steps || step < steps); step++) {
      const next: string[] = [];
      graph.calls.forEach((c) => {
        if (edge.includes(c[from])) {
          used.add(c);
          if (!seen.has(c[to])) {
            seen.add(c[to]);
            next.push(c[to]);
          }
        }
      });
      edge = next;
    }
    return used;
  };
  const used = new Set([
    ...(direction === 'callers' ? [] : walk('source', 'target')),
    ...(direction === 'callees' ? [] : walk('target', 'source')),
  ]);
  return keep(
    graph,
    graph.calls.filter((c) => used.has(c)),
    ids.filter((id) => graph.services.has(id))
  );
}

/**
 * The metrics contain pairs of services. With "a calls b" and "b calls c", it is not clear that a request of a reaches c.
 * The traces show that. The spans of the callers contain the names of the hosts without spans. Without this list, all hosts
 * stay on the map.
 */
export function inTraces(
  graph: ServiceGraph,
  focus: string[],
  names: Set<string>,
  hosts?: ReadonlySet<string>
): ServiceGraph {
  // The search returns a part of the traces, so a rare caller can be absent. The direct relations are always correct.
  const direct = new Set(
    graph.calls.flatMap((c) => (focus.includes(c.source) || focus.includes(c.target) ? [c.source, c.target] : []))
  );
  const known = (id: string) => {
    const s = graph.services.get(id)!;
    if (direct.has(id) || s.kind === 'client' || (measuredByCallers(s) && !hosts)) {
      return true;
    }
    // Tempo uses the address only when the span does not have a name, so the list does not contain it.
    const isHost = measuredByCallers(s) && s.identities.some((i) => hosts!.has(i.name) || isAddress(i.name));
    return isHost || (s.kind === 'service' && names.has(s.name));
  };
  return { ...graph, calls: graph.calls.filter((c) => known(c.source) && known(c.target)) };
}

export const onlyProblems = (graph: ServiceGraph, limits: Limits) =>
  keep(
    graph,
    graph.calls.filter((c) => hasProblem(c, limits))
  );

export const matches = (names: string[], search: string) => {
  const wanted = search.trim().toLowerCase();
  return !!wanted && names.some((n) => n.toLowerCase().includes(wanted));
};

/** The search finds the name of a service and the names of its groups. */
export const searchNames = (graph: ServiceGraph, s: Service) => [
  s.name,
  ...s.path.map((id) => graph.groups.get(id)!.title),
];

/** The services that match the search, with their direct callers and callees. */
export function onlySearch(graph: ServiceGraph, search: string): ServiceGraph {
  const found = new Set(
    [...graph.services.values()].filter((s) => matches(searchNames(graph, s), search)).map((s) => s.id)
  );
  return keep(
    graph,
    graph.calls.filter((c) => found.has(c.source) || found.has(c.target)),
    [...found]
  );
}

/**
 * The result of a simple regular expression: names separated by "|", with an optional ".*" at the start or the end.
 * Another expression does not have a result, because JavaScript can need minutes for an expression that Prometheus runs
 * in no time, and the expression can come from a URL.
 */
export function simpleRegex(pattern: string, value: string): boolean | undefined {
  const parts = pattern.replace(/^\((.*)\)$/, '$1').split('|');
  if (!parts.every((p) => /^(\.\*)?([\w\-/: ]|\\\.)*(\.\*)?$/.test(p))) {
    return undefined;
  }
  return parts.some((p) => {
    const start = p.startsWith('.*');
    const rest = start ? p.slice(2) : p;
    const end = rest.endsWith('.*') && !rest.endsWith('\\.*');
    const text = (end ? rest.slice(0, -2) : rest).replaceAll('\\.', '.');
    return start && end
      ? value.includes(text)
      : start
        ? value.endsWith(text)
        : end
          ? value.startsWith(text)
          : value === text;
  });
}

/**
 * True when the service matches the filters of the query. The metrics of the map contain only the labels of the groups, so
 * a filter on another label does not have an answer. Then the service counts as a match. The metrics do not contain the
 * labels of a database, so its groups on the map count.
 */
export function matchesFilters(graph: ServiceGraph, s: Service, filters: Filter[]): boolean {
  const groups = new Map(s.path.map((id) => [graph.groups.get(id)!.label, graph.groups.get(id)!.title]));
  const place = (label: string) => groups.get(label) ?? (label === 'service_namespace' ? s.namespace : undefined);
  return filters
    .filter((f) => f.operator === '=' || f.operator === '=~')
    .every((f) =>
      s.identities.some((i) => {
        const own = i.labels[f.label];
        const value = f.label === 'service' ? i.name : own || (place(f.label) ?? own);
        if (value === undefined) {
          return true;
        }
        return f.operator === '=' ? value === f.value : (simpleRegex(f.value, value) ?? true);
      })
    );
}

/** The services that are on the map only because they call a match, or a match calls them. */
export const contextOf = (graph: ServiceGraph, filters: Filter[], search: string): string[] =>
  [...graph.services.values()]
    .filter((s) => !matchesFilters(graph, s, filters) || (!!search.trim() && !matches(searchNames(graph, s), search)))
    .map((s) => s.id);

/** With more relations, the lines of clients without spans hide the other lines. */
const MAX_CLIENT_LINES = 5;

export interface Folded {
  graph: ServiceGraph;
  /** The calls per second of the removed clients, by the ID of the callee. */
  entry: Map<string, number>;
  removed: number;
}

/**
 * Removes the cards of clients without spans that call many services, for example "user". The services keep a mark with
 * the number of these calls.
 */
export function foldClients(graph: ServiceGraph, always: string[]): Folded {
  const entry = new Map<string, number>();
  const folded = new Set(
    [...graph.services.values()]
      .filter(
        (s) =>
          s.kind === 'client' &&
          !always.includes(s.id) &&
          graph.calls.filter((c) => c.source === s.id).length > MAX_CLIENT_LINES
      )
      .map((s) => s.id)
  );
  if (!folded.size) {
    return { graph, entry, removed: 0 };
  }
  graph.calls.forEach((c) => {
    if (folded.has(c.source)) {
      entry.set(c.target, (entry.get(c.target) ?? 0) + (c.rate ?? 0));
    }
  });
  const others = [...graph.services.keys()].filter((id) => !folded.has(id));
  return {
    graph: keep(
      graph,
      graph.calls.filter((c) => !folded.has(c.source)),
      others
    ),
    entry,
    removed: folded.size,
  };
}

export function marksOf(
  graph: ServiceGraph,
  parts: {
    origins: Origin[];
    events: Map<string, NonNullable<Marks['events']>>;
    alerts: Map<string, NonNullable<Marks['alerts']>>;
    entry: Map<string, number>;
    context: string[];
  }
): Map<string, Marks> {
  const context = new Set(parts.context);
  // A problem that was there before is not the cause of a new problem, so it does not get a mark on the map.
  const marked = parts.origins.filter((o) => o.isNew !== false);
  const origins = new Map(
    marked.map(({ service, kind }, i) => [service.id, { kind, rank: marked.length > 1 ? i + 1 : undefined }])
  );
  return new Map(
    [...graph.services.keys()].map((id) => [
      id,
      {
        origin: origins.get(id),
        events: parts.events.get(id),
        alerts: parts.alerts.get(id),
        entry: parts.entry.get(id),
        context: context.has(id),
      },
    ])
  );
}
