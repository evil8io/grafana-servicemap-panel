import { Call, Filter, FocusDirection, Marks, Service, ServiceGraph } from '../types';
import { hasProblem, Limits } from './graph';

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
 * The traces show that. A service without spans stays on the map, because its name is not in the traces.
 */
export function inTraces(graph: ServiceGraph, focus: string[], names: Set<string>): ServiceGraph {
  // The search returns a part of the traces, so a rare caller can be absent. The direct relations are always correct.
  const direct = new Set(
    graph.calls.flatMap((c) => (focus.includes(c.source) || focus.includes(c.target) ? [c.source, c.target] : []))
  );
  const known = (id: string) => {
    const s = graph.services.get(id)!;
    return s.kind !== 'service' || direct.has(id) || names.has(s.name);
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
 * True when the service matches the filters of the query. The metrics of the map contain only the labels of the groups, so
 * a filter on another label does not have an answer. Then the service counts as a match.
 */
export function matchesFilters(s: Service, filters: Filter[]): boolean {
  return filters
    .filter((f) => f.operator === '=' || f.operator === '=~')
    .every((f) =>
      s.identities.some((i) => {
        const value = f.label === 'service' ? i.name : i.labels[f.label];
        if (value === undefined) {
          return true;
        }
        if (f.operator === '=') {
          return value === f.value;
        }
        try {
          return new RegExp(`^(?:${f.value})$`).test(value);
        } catch {
          return true;
        }
      })
    );
}

/** The services that are on the map only because they call a match, or a match calls them. */
export const contextOf = (graph: ServiceGraph, filters: Filter[], search: string): string[] =>
  [...graph.services.values()]
    .filter((s) => !matchesFilters(s, filters) || (!!search.trim() && !matches(searchNames(graph, s), search)))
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
    origins: Map<string, NonNullable<Marks['origin']>>;
    events: Map<string, NonNullable<Marks['events']>>;
    alerts: Map<string, NonNullable<Marks['alerts']>>;
    entry: Map<string, number>;
    context: string[];
  }
): Map<string, Marks> {
  const context = new Set(parts.context);
  return new Map(
    [...graph.services.keys()].map((id) => [
      id,
      {
        origin: parts.origins.get(id),
        events: parts.events.get(id),
        alerts: parts.alerts.get(id),
        entry: parts.entry.get(id),
        context: context.has(id),
      },
    ])
  );
}
