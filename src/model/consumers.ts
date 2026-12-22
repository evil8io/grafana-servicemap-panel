import type { Series } from '../data/api';
import { Call, Service, ServiceGraph } from '../types';
import { buildServiceGraph, NO_TABLES } from './graph';
import { extend, NOTHING } from './requests';

/** A relation from a producer to a consumer in the last day. The times are in milliseconds. */
interface Consumer {
  graph: ServiceGraph;
  call: Call;
  /** Messages per second while they arrived. */
  rate: number;
  first: number;
  last: number;
}

const receiverOf = (x: Consumer) => x.graph.services.get(x.call.target)!.identities[0];
/** True when some labels are absent and the others are equal. */
const isPartOf = (part: Record<string, string>, all: Record<string, string>) =>
  Object.values(part).some((value) => !value) && Object.entries(part).every(([l, value]) => !value || value === all[l]);

function toConsumers(series: Series[], groupBy: string[]): Consumer[] {
  return series.flatMap(({ labels, times, values }) => {
    const points = times.map((time, i) => ({ time, value: values[i] ?? 0 })).filter((p) => p.value > 0);
    if (!points.length) {
      return [];
    }
    const rate = points.reduce((sum, p) => sum + p.value, 0) / points.length;
    const graph = buildServiceGraph({ ...NO_TABLES, total: [{ ...labels, value: rate }] }, groupBy);
    const [call] = graph.calls;
    return call?.messages ? [{ graph, call, rate, first: points[0].time, last: points[points.length - 1].time }] : [];
  });
}

/**
 * Adds the usual rate to the consumers that do not receive messages now, and adds the consumers that are not on the map.
 * The series contain the messages of the last day. A consumer that started when another one stopped is its replacement.
 */
export function withUsualMessages(
  graph: ServiceGraph,
  series: Series[],
  groupBy: string[],
  step: number
): ServiceGraph {
  const pair = (c: Call) => JSON.stringify([c.source, c.target]);
  const calls = new Map(graph.calls.map((c) => [pair(c), c]));
  const consumers = toConsumers(series, groupBy);
  const isActive = (x: Consumer) => !!calls.get(pair(x.call))?.rate;
  const start = Math.min(...consumers.map((x) => x.first));
  const isReplaced = (x: Consumer) =>
    consumers.some(
      (y) => isActive(y) && y.call.source === x.call.source && y.first > start && y.first >= x.last - 2 * step
    );
  // Spans can be without a namespace for a short time, for example after the start of a pod or a collector.
  const isIncomplete = (x: Consumer) => {
    const own = receiverOf(x);
    return consumers.some((y) => {
      const { name, labels } = receiverOf(y);
      return isActive(y) && name === own.name && isPartOf(own.labels, labels);
    });
  };
  const stopped = consumers.filter(
    (x) => !isActive(x) && graph.services.has(x.call.source) && !isReplaced(x) && !isIncomplete(x)
  );
  if (!stopped.length) {
    return graph;
  }
  const usual = new Map(stopped.map((x) => [pair(x.call), { rate: x.rate, last: x.last }]));
  const known = {
    ...graph,
    calls: graph.calls.map((c) => (usual.has(pair(c)) ? { ...c, usual: usual.get(pair(c)) } : c)),
  };
  return stopped
    .filter((x) => !calls.has(pair(x.call)))
    .reduce((result, x) => {
      const target = x.graph.services.get(x.call.target)!;
      const added: Service[] = result.services.has(target.id) ? [] : [{ ...target, ...NOTHING, out: 0 }];
      const call = { ...x.call, ...NOTHING, callerP95: null, usual: usual.get(pair(x.call)) };
      return extend(result, x.graph.groups, added, [call]);
    }, known);
}
