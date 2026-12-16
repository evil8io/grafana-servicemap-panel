import { Call, Service, ServiceGraph } from '../types';
import { Limits, severity } from './graph';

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
export function focusOn(graph: ServiceGraph, ids: string[], steps: number): ServiceGraph {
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
  const used = new Set([...walk('source', 'target'), ...walk('target', 'source')]);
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

export const onlyErrors = (graph: ServiceGraph, limits: Limits) =>
  keep(
    graph,
    graph.calls.filter((c) => severity(c, limits) > 1)
  );

export const matches = (names: string[], search: string) => {
  const wanted = search.trim().toLowerCase();
  return !!wanted && names.some((n) => n.toLowerCase().includes(wanted));
};
